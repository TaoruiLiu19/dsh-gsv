import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { appendFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioStore } from './audio-store.js';
import type { EpubCover } from './narration-epub.js';
import { serveNarrationPrefix, type NarrationAudioRange } from './narration-export.js';
import { wavHeader } from './wav-stream.js';

export const NARRATION_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const NARRATION_FILE = /^novel_(.+)\.(mp3|wav)$/u;
const MAX_REUSABLE_PART_BYTES = 16 * 1024 * 1024;

export class NarrationArchive {
  readonly directory: string;

  constructor(private readonly audio: AudioStore, directory = join(audio.profileDirectory, 'narration')) { this.directory = directory; }

  read<T>(id: string): T | undefined {
    if (!NARRATION_ID.test(id)) return undefined;
    try { return JSON.parse(readFileSync(join(this.directory, `${id}.json`), 'utf8')) as T; }
    catch { return undefined; }
  }

  *history<T extends { started: number }>(): Iterable<T> {
    try {
      const files = readdirSync(this.directory, { withFileTypes: true })
        .filter(file => file.isFile() && file.name.endsWith('.json') && NARRATION_ID.test(file.name.slice(0, -5)))
        .flatMap(file => {
          try { return [{ id: file.name.slice(0, -5), time: statSync(join(this.directory, file.name)).mtimeMs }]; }
          catch { return []; }
        })
        .sort((first, second) => second.time - first.time);
      for (const file of files) {
        const item = this.read<T>(file.id);
        if (item && Number.isFinite(item.started)) yield item;
      }
    } catch { /* A new profile may not have an archive yet. */ }
  }

  record(id: string, value: object): void {
    if (!NARRATION_ID.test(id)) throw new Error('无效的小说记录编号');
    this.writeRecord(`${id}.json`, value);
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

  discard(id: string): void {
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
