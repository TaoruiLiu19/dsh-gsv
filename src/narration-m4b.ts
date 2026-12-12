import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { lstat, mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { serveAudioBytes } from './audio-store.js';
import { HttpError } from './http.js';
import { bookAttachment, inspectBookChapter } from './narration-export.js';

interface ChapterAudio { path: string; rate: number; size: number; frames: number; title: string; }
interface BookAudio { chapters: ChapterAudio[]; rate: number; speed: number; title: string; cover?: string; }
type ExportState = { status: 'encoding' | 'ready' | 'failed'; error?: string };
const RETAINED_EXPORTS = 3;
const CHAPTERS_PER_CONVERSION = 16;
const MAX_CONVERSION_PATH_CHARS = 8000;
const FINISHED_EXPORT = /^\.book-[a-f0-9]{64}\.m4b$/u;
const PENDING_EXPORT = /^\.book-(\d+)-[a-f0-9-]{36}\.(?:pending|ffmeta)$/u;

function cachedFile(path: string): boolean {
  try {
    const file = lstatSync(path);
    return file.isFile() && file.size > 0;
  } catch { return false; }
}

async function cleanInterruptedExports(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const pending = entries.flatMap(entry => {
    const match = entry.isFile() ? PENDING_EXPORT.exec(entry.name) : undefined;
    if (!match) return [];
    try { process.kill(Number(match[1]), 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return [join(directory, entry.name)];
    }
    return [];
  });
  await Promise.allSettled(pending.map(path => unlink(path)));
}

async function pruneExports(directory: string, current: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const candidates = entries.filter(entry => entry.isFile() && FINISHED_EXPORT.test(entry.name))
    .map(entry => join(directory, entry.name)).filter(path => path !== current);
  const files = await Promise.allSettled(candidates.map(async path => ({ path, time: (await lstat(path)).mtimeMs })));
  const older = files.flatMap(file => file.status === 'fulfilled' ? [file.value] : [])
    .sort((a, b) => b.time - a.time).slice(RETAINED_EXPORTS - 1);
  await Promise.allSettled(older.map(({ path }) => unlink(path)));
}

export async function prepareM4bBook(paths: readonly string[], titles: readonly string[], signal: AbortSignal,
  speed = 1, title = titles[0], cover?: string): Promise<BookAudio> {
  const sources: Pick<ChapterAudio, 'path' | 'rate' | 'size'>[] = [];
  for (const path of paths) {
    signal.throwIfAborted();
    sources.push({ path, ...await inspectBookChapter(path, true) });
  }
  signal.throwIfAborted();
  const rate = sources.every(source => source.rate === sources[0].rate) ? sources[0].rate : 24000;
  return { rate, speed, title, cover, chapters: sources.map((source, index) => ({ ...source, title: titles[index],
    frames: Math.max(1, Math.round((source.size - 44) / 2 * rate / source.rate / speed)) })) };
}

function metadataValue(value: string): string {
  return value.replace(/[\r\n\0]/gu, ' ').replace(/[\\=;#]/gu, '\\$&');
}

function metadata(book: BookAudio): string {
  const title = metadataValue(book.title);
  const lines = [';FFMETADATA1', `title=${title}`, `album=${title}`, 'media_type=2'];
  let start = 0;
  for (const { frames, title } of book.chapters) {
    const end = start + frames;
    lines.push('[CHAPTER]', `TIMEBASE=1/${book.rate}`, `START=${start}`, `END=${end}`, `title=${metadataValue(title)}`);
    start = end;
  }
  return lines.join('\n') + '\n';
}

async function* convertChapters(chapters: readonly ChapterAudio[], rate: number, speed: number, signal: AbortSignal) {
  const inputs = chapters.flatMap(chapter => ['-i', chapter.path]);
  const labels = chapters.map((_chapter, index) => `[chapter${index}]`);
  const segments = chapters.map((chapter, index) => {
    const filters = [`aresample=${rate}`];
    if (speed !== 1) filters.push(`atempo=${speed}`);
    // Give each chapter its own duration and reset its timestamps before concatenating.
    filters.push(`apad=whole_len=${chapter.frames}`, `atrim=end_sample=${chapter.frames}`, 'asetpts=N/SR/TB');
    return `[${index}:a:0]${filters.join(',')}${labels[index]}`;
  });
  const graph = [...segments, `${labels.join('')}concat=n=${chapters.length}:v=0:a=1[book]`].join(';');
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...inputs, '-filter_complex_threads', '1',
    '-filter_complex', graph, '-map', '[book]', '-f', 's16le', 'pipe:1'],
  { signal, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let error: Error | undefined;
  ffmpeg.on('error', cause => { error = cause; });
  const finished = new Promise<number | null>(resolve => ffmpeg.once('close', resolve));
  try {
    let bytes = 0;
    for await (const chunk of ffmpeg.stdout) {
      bytes += chunk.length;
      yield chunk as Buffer;
    }
    const expected = chapters.reduce((frames, chapter) => frames + chapter.frames, 0) * 2;
    if (await finished !== 0 || error || bytes !== expected) {
      const first = chapters[0].title;
      const last = chapters.at(-1)!.title;
      const range = chapters.length === 1 ? `“${first}”` : `“${first}”到“${last}”`;
      throw new HttpError(422, `无法调整章节${range}的音频`);
    }
  } finally {
    if (ffmpeg.exitCode === null && ffmpeg.signalCode === null) ffmpeg.kill();
    await finished;
  }
}

async function* pcm(book: BookAudio, signal: AbortSignal) {
  for (let begin = 0; begin < book.chapters.length;) {
    signal.throwIfAborted();
    const limit = Math.min(begin + CHAPTERS_PER_CONVERSION, book.chapters.length);
    let end = begin + 1;
    let pathChars = book.chapters[begin].path.length;
    // Bound open inputs and leave room for the filtergraph in the Windows command line.
    while (end < limit && pathChars + book.chapters[end].path.length <= MAX_CONVERSION_PATH_CHARS) {
      pathChars += book.chapters[end++].path.length;
    }
    const chapters = book.chapters.slice(begin, end);
    if (book.speed !== 1 || chapters.some(chapter => chapter.rate !== book.rate)) {
      yield* convertChapters(chapters, book.rate, book.speed, signal);
    } else {
      for (const chapter of chapters) yield* createReadStream(chapter.path, { start: 44, end: chapter.size - 1, signal });
    }
    begin = end;
  }
}

function coverInput(path: string) {
  return ['-protocol_whitelist', 'file', '-f', 'image2', '-pattern_type', 'none', '-i', path];
}

async function readableCover(path: string, signal: AbortSignal) {
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-abort_on', 'empty_output',
    '-threads', '1', '-max_pixels', '16000000', ...coverInput(path), '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'],
  { signal, stdio: 'ignore', windowsHide: true });
  ffmpeg.on('error', () => {});
  const status = await new Promise<number | null>(resolve => ffmpeg.once('close', resolve));
  signal.throwIfAborted();
  return status === 0;
}

async function encode(book: BookAudio, directory: string, output: string, signal: AbortSignal) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await cleanInterruptedExports(directory).catch(() => {});
  signal.throwIfAborted();
  const base = join(directory, `.book-${process.pid}-${randomUUID()}`);
  const details = `${base}.ffmeta`;
  const pending = `${base}.pending`;
  try {
    const cover = book.cover && await readableCover(book.cover, signal) ? book.cover : undefined;
    await writeFile(details, metadata(book), { flag: 'wx', mode: 0o600, signal });
    const attackMs = 5;
    // Pad and trim the lookahead delay explicitly for older FFmpeg builds.
    const lookaheadFrames = Math.floor(book.rate * (attackMs / 1000)) - 1;
    const peakFilter = [`apad=pad_len=${lookaheadFrames}`,
      `alimiter=limit=0.794:attack=${attackMs}:release=35:level=false`,
      `atrim=start_sample=${lookaheadFrames}`, 'asetpts=PTS-STARTPTS'].join(',');
    const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-n', '-f', 's16le', '-ar', String(book.rate), '-ac', '1', '-i', 'pipe:0',
      '-f', 'ffmetadata', '-i', details, ...(cover ? coverInput(cover) : []), '-map', '0:a:0',
      ...(cover ? ['-map', '2:v:0', '-c:v', 'copy', '-disposition:v:0', 'attached_pic'] : []),
      '-map_metadata', '1', '-map_chapters', '1',
      '-af', peakFilter, '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-f', 'ipod', pending],
    { signal, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    let launchError: NodeJS.ErrnoException | undefined;
    ffmpeg.on('error', error => { launchError = error; });
    const finished = new Promise<number | null>(resolve => ffmpeg.once('close', resolve));
    const fed = pipeline(Readable.from(pcm(book, signal), { objectMode: false }), ffmpeg.stdin, { signal });
    const [, sent] = await Promise.allSettled([finished, fed]);
    signal.throwIfAborted();
    if (launchError?.code === 'ENOENT') throw new HttpError(503, '导出 M4B 需要安装 FFmpeg，并把 ffmpeg 加入 PATH');
    if (sent.status === 'rejected' && sent.reason instanceof HttpError) throw sent.reason;
    if (launchError || await finished !== 0 || sent.status === 'rejected' || !(await stat(pending)).size) {
      throw new HttpError(422, 'FFmpeg 未能生成 M4B，请检查输入音频或重试');
    }
    await rename(pending, output).catch(error => {
      if (!cachedFile(output)) throw error;
    });
  } finally {
    await Promise.allSettled([unlink(details), unlink(pending)]);
  }
}

export class NarrationM4bExports {
  private readonly failures = new Map<string, string>();
  private active?: { version: string; abort: AbortController; done: Promise<void> };

  constructor(private readonly directory: string) {}

  has(version: string) {
    return this.active?.version === version || cachedFile(this.path(version));
  }

  start(version: string, book: BookAudio) {
    if (this.has(version)) return;
    if (this.active) throw new HttpError(409, '已有一本有声书正在编码，请完成后再导出');
    const abort = new AbortController();
    this.failures.delete(version);
    const output = this.path(version);
    const done = encode(book, this.directory, output, abort.signal).then(async () => {
      await pruneExports(this.directory, output).catch(() => {});
    }, error => {
      if (!abort.signal.aborted) {
        this.failures.set(version, error instanceof HttpError ? error.message : '无法保存 M4B，请检查本地磁盘空间');
        for (const key of [...this.failures.keys()].slice(0, -RETAINED_EXPORTS)) this.failures.delete(key);
      }
    }).finally(() => {
      this.active = undefined;
    });
    this.active = { version, abort, done };
  }

  status(version: string): ExportState {
    if (this.active?.version === version) return { status: 'encoding' };
    if (cachedFile(this.path(version))) return { status: 'ready' };
    const error = this.failures.get(version);
    if (error) return { status: 'failed', error };
    throw new HttpError(404, '请先在小说工作台发起 M4B 导出');
  }

  async serve(version: string, title: string, request: Request): Promise<Response> {
    const state = this.status(version);
    if (state.status !== 'ready') throw new HttpError(409, state.error ?? 'M4B 仍在编码中');
    const path = this.path(version);
    const { size } = await stat(path);
    return serveAudioBytes(request, size, 'audio/mp4', (start, end) =>
      Readable.toWeb(createReadStream(path, { start, end, signal: request.signal })) as ReadableStream<Uint8Array>,
    bookAttachment(title, 'm4b'));
  }

  async dispose() {
    this.active?.abort.abort();
    await this.active?.done;
    this.failures.clear();
  }

  private path(version: string) { return join(this.directory, `.book-${version}.m4b`); }
}
