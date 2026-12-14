import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { appendFile, open, mkdir, readFile, readdir, rename, unlink, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioStore } from './audio-store.js';
import type { EpubCover } from './narration-epub.js';
import { serveNarrationPart, serveNarrationPrefix, type NarrationAudioRange } from './narration-export.js';
import { wavHeader } from './wav-stream.js';

export const NARRATION_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const NARRATION_FILE = /^novel_(.+)\.(mp3|wav)$/u;
const MAX_REUSABLE_PART_BYTES = 16 * 1024 * 1024;

// Only enumerate names to validate a clean snapshot. Never open chapter JSON
// files on the fast path. Importing a backup while DSH is closed invalidates it.
function recordDigest(names: Iterable<string>) {
  return createHash('sha256').update([...names].sort().join('\n')).digest('hex');
}

function isRecord(name: string) {
  return name.endsWith('.json') && NARRATION_ID.test(name.slice(0, -5));
}

export class NarrationArchive {
  readonly directory: string;

  constructor(private readonly audio: AudioStore, directory = join(audio.profileDirectory, 'narration')) { this.directory = directory; }

  read<T>(id: string): T | undefined {
    if (!NARRATION_ID.test(id)) return undefined;
    try { return JSON.parse(readFileSync(join(this.directory, `${id}.json`), 'utf8')) as T; }
    catch { return undefined; }
  }

  // Disposable summary only. Old installations and interrupted sessions rebuild
  // asynchronously from the authoritative chapter records.
  private get catalog() { return join(this.directory, 'library-v1.index'); }
  private dirty = false;

  private invalidate() {
    if (this.dirty) return;
    try { unlinkSync(this.catalog); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.dirty = true;
  }

  private readonly records = new Set<string>();

  private validateCatalog(text: string, names: string[]) {
    const records = names.filter(isRecord);
    if (!text.startsWith(recordDigest(records) + '\n')) return;
    for (const name of records) this.records.add(name);
    return text.slice(65);
  }

  readCatalog(): string | undefined {
    try { return this.validateCatalog(readFileSync(this.catalog, 'utf8'), readdirSync(this.directory)); }
    catch { return undefined; }
  }

  async catalogText() {
    const text = await readFile(this.catalog, 'utf8').catch(() => undefined);
    if (text) return this.validateCatalog(text, await readdir(this.directory));
  }

  async saveCatalog(text: string) {
    if (text.length > 16 * 1024 * 1024) return;
    await this.writeAsync('library-v1.index', recordDigest(this.records) + '\n' + text);
    this.dirty = false;
  }

  async *history<T extends { id: string; started: number }>(index = false): AsyncIterable<T> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = entries.filter(file => file.isFile() && isRecord(file.name));
    for (let i = 0; i < files.length; i += 8) {
      const group = await Promise.all(files.slice(i, i + 8).map(async file => {
        try {
          const value = JSON.parse(await readFile(join(this.directory, file.name), 'utf8')) as T;
          if (value.id + '.json' === file.name && Number.isFinite(value.started)) return value;
        } catch { /* A damaged record cannot invalidate the rest of the shelf. */ }
      }));
      for (const item of group) if (item) {
        if (index) this.records.add(item.id + '.json');
        yield item;
      }
    }
  }

  private async writeAsync(filename: string, data: string | Buffer) {
    if (!this.initialized) {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      this.initialized = true;
    }
    const pending = join(this.directory, '.' + filename + '-' + randomUUID() + '.tmp');
    try {
      await writeFile(pending, data, { flag: 'wx', mode: 0o600 });
      await rename(pending, join(this.directory, filename));
    } catch (error) {
      this.initialized = false;
      await unlink(pending).catch(() => {});
      throw error;
    }
  }

  async recordAsync(id: string, value: object) {
    if (!NARRATION_ID.test(id)) throw new Error('无效的小说记录编号');
    this.invalidate();
    await this.writeAsync(id + '.json', JSON.stringify(value));
    this.records.add(id + '.json');
  }

  async rollback(ids: readonly string[]) {
    for (const id of ids) this.records.delete(id + '.json');
    for (let i = 0; i < ids.length; i += 8) {
      await Promise.all(ids.slice(i, i + 8).filter(id => NARRATION_ID.test(id))
        .map(id => unlink(join(this.directory, id + '.json')).catch(() => {})));
    }
  }

  async recordArtwork(book: string, cover: EpubCover) {
    if (!NARRATION_ID.test(book) || this.cover(book)) return;
    await this.writeAsync('cover-' + book + '.' + cover.extension, cover.data);
  }

  record(id: string, value: object): void {
    if (!NARRATION_ID.test(id)) throw new Error('无效的小说记录编号');
    this.invalidate();
    this.writeRecord(`${id}.json`, value);
    this.records.add(id + '.json');
  }

  readProgress<T>(book: string): T | undefined {
    if (!NARRATION_ID.test(book)) return undefined;
    try { return JSON.parse(readFileSync(join(this.directory, `listening-${book}.json`), 'utf8')) as T; }
    catch { return undefined; }
  }

  recordProgress(book: string, value: object): void {
    if (!NARRATION_ID.test(book)) throw new Error('无效的小说记录编号');
    this.writeRecord(`listening-${book}.json`, value);
  }

  cover(book: string) {
    if (!NARRATION_ID.test(book)) return undefined;
    for (const extension of ['jpg', 'png']) {
      const path = join(this.directory, `cover-${book}.${extension}`);
      try {
        const stat = lstatSync(path);
        if (stat.isFile() && stat.size) return { path, version: [extension, stat.size, stat.mtimeMs] };
      } catch { /* Books may have no cover. */ }
    }
  }

  recordCover(book: string, cover: EpubCover): void {
    if (!NARRATION_ID.test(book) || this.cover(book)) return;
    this.writeRecord(`cover-${book}.${cover.extension}`, cover.data);
  }

  private initialized = false;

  private writeRecord(filename: string, value: object): void {
    if (!this.initialized) {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.initialized = true;
    }
    const pending = join(this.directory, `.${filename}-${randomUUID()}.tmp`);
    try {
      writeFileSync(pending, Buffer.isBuffer(value) ? value : JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      renameSync(pending, join(this.directory, filename));
    } catch (error) {
      this.initialized = false;
      try { unlinkSync(pending); } catch { /* Failed before the temporary file was created. */ }
      throw error;
    }
  }

  async hasReplacement(id: string, format: 'mp3' | 'wav') {
    if (!NARRATION_ID.test(id) || !['mp3', 'wav'].includes(format)) return false;
    const filename = 'novel_' + id + '.' + format;
    try {
      const info = await lstat(join(this.directory, filename));
      const record = JSON.parse(await readFile(join(this.directory, id + '.json'), 'utf8'));
      return info.isFile() && info.size > (format === 'wav' ? 44 : 0)
        && record.id === id && record.status === 'complete' && record.filename === filename;
    } catch { return false; }
  }

  // Paths come exclusively from a validated record id, never from the request
  // or a filename embedded in a legacy JSON record. Do not follow symlinks.
  async revisionFiles(id: string, format: 'mp3' | 'wav', before: number) {
    if (!NARRATION_ID.test(id) || !['mp3', 'wav'].includes(format)) return [];
    const paths = [id + '.json', id + '.parts.ndjson', 'novel_' + id + '.' + format];
    const files: { path: string; bytes: number; modified: number }[] = [];
    for (const name of paths) {
      const path = join(this.directory, name);
      const info = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!info) {
        if (name === paths[0]) return [];
        continue;
      }
      if (!info.isFile() || info.mtimeMs >= before) return [];
      files.push({ path, bytes: info.size, modified: info.mtimeMs });
    }
    return files;
  }

  async removeRevision(id: string, format: 'mp3' | 'wav', before: number, expected: string) {
    const files = await this.revisionFiles(id, format, before);
    if (!files.length || JSON.stringify(files) !== expected) return false;
    this.invalidate();
    for (const { path } of files.reverse()) await unlink(path);
    this.records.delete(id + '.json');
    return true;
  }

  discard(id: string): void {
    this.records.delete(id + '.json');
    if (!NARRATION_ID.test(id)) return;
    try { unlinkSync(join(this.directory, `${id}.json`)); } catch { /* 可能尚未写入 */ }
  }

  async checkpoint(id: string, part: object) {
    await appendFile(join(this.directory, `${id}.parts.ndjson`), JSON.stringify(part) + '\n', { mode: 0o600 });
  }

  *checkpoints<T>(id: string): Iterable<T> {
    let lines: string[];
    try { lines = readFileSync(join(this.directory, `${id}.parts.ndjson`), 'utf8').split('\n'); }
    catch { return; }
    lines.pop(); // An interrupted write may leave a partial final line.
    for (const line of lines) {
      try { yield JSON.parse(line) as T; }
      catch { return; }
    }
  }

  discardCheckpoint(id: string) {
    try { unlinkSync(join(this.directory, `${id}.parts.ndjson`)); } catch { /* 文件可能尚未写入 */ }
  }

  audioSize(filename: string): number {
    try {
      const stat = lstatSync(join(this.directory, filename));
      return stat.isFile() ? stat.size : 0;
    } catch { return 0; }
  }

  discardAudio(filename: string) {
    try { unlinkSync(join(this.directory, filename)); } catch { /* 文件可能尚未写入 */ }
  }

  async readPart(filename: string, range: NarrationAudioRange, signal: AbortSignal): Promise<Buffer | undefined> {
    const match = NARRATION_FILE.exec(filename);
    const { offset, length, sampleRate } = range;
    if (!match || !NARRATION_ID.test(match[1]) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
      || length <= 0 || length > MAX_REUSABLE_PART_BYTES || offset < 0 || !Number.isSafeInteger(offset + length)) return undefined;
    const wav = match[2] === 'wav';
    if (wav && (!Number.isInteger(sampleRate) || sampleRate < 1000 || sampleRate > 384000 || offset < 44 || length % 2)) return undefined;
    signal.throwIfAborted();
    try {
      const file = await open(join(this.directory, filename), 'r');
      try {
        const data = Buffer.alloc(length);
        const { bytesRead } = await file.read(data, 0, length, offset);
        signal.throwIfAborted();
        if (bytesRead !== length) return undefined;
        if (!wav) return data;
        const header = wavHeader(sampleRate);
        header.writeUInt32LE(36 + length, 4);
        header.writeUInt32LE(length, 40);
        return Buffer.concat([header, data]);
      } finally { await file.close(); }
    } catch { signal.throwIfAborted(); return undefined; }
  }

  servePart(request: Request, filename: string, part: NarrationAudioRange) {
    const match = NARRATION_FILE.exec(filename);
    if (!match || !NARRATION_ID.test(match[1]) || !Number.isSafeInteger(part.offset) || part.offset < 0
      || !Number.isSafeInteger(part.length) || part.length < 1 || part.offset + part.length > this.audioSize(filename)) return;
    return serveNarrationPart(request, join(this.directory, filename), match[2] === 'wav' ? 'wav' : 'mp3', part);
  }

  serve(request: Request, filename: string, prefix?: NarrationAudioRange): Response {
    const match = NARRATION_FILE.exec(filename);
    if (!match || !NARRATION_ID.test(match[1])) return new Response(null, { status: 404 });
    if (prefix) {
      if (prefix.offset + prefix.length > this.audioSize(filename)) return new Response(null, { status: 404 });
      return serveNarrationPrefix(request, join(this.directory, filename), match[2] === 'wav' ? 'wav' : 'mp3', prefix);
    }
    return this.audio.serve(request, { directory: this.directory, maxAge: Number.POSITIVE_INFINITY });
  }
}
