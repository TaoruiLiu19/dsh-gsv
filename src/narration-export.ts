import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { MAX_AUDIO_BYTES, serveAudioBytes } from './audio-store.js';
import { HttpError } from './http.js';
import { wavHeader } from './wav-stream.js';

export interface NarrationAudioRange {
  offset: number;
  length: number;
  sampleRate: number;
}

async function clipSize(input: FileHandle, pcm: boolean, expectedRate: number): Promise<{ size: number; rate: number }> {
  const { size } = await input.stat();
  if (size <= (pcm ? 44 : 0)) throw new HttpError(409, '音频为空，请重新生成该章节');
  if (!pcm) return { size, rate: 0 };
  const header = Buffer.alloc(44);
  const { bytesRead } = await input.read(header, 0, header.length, 0);
  const rate = header.readUInt32LE(24);
  if (bytesRead !== 44 || header.toString('ascii', 0, 4) !== 'RIFF'
    || header.toString('ascii', 8, 16) !== 'WAVEfmt ' || header.toString('ascii', 36, 40) !== 'data'
    || header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1 || header.readUInt16LE(34) !== 16
    || !rate || (expectedRate && expectedRate !== rate) || size % 2 || header.readUInt32LE(40) !== size - 44) {
    throw new HttpError(409, '音频编码或采样率与其他段落不一致');
  }
  return { size, rate };
}

function sizedHeader(rate: number, bytes: number): Buffer {
  const header = wavHeader(rate);
  header.writeUInt32LE(36 + bytes, 4);
  header.writeUInt32LE(bytes, 40);
  return header;
}

function bookWavHeader(rate: number, bytes: number): Buffer {
  if (bytes + 36 <= 0xffffffff) return sizedHeader(rate, bytes);
  const standard = wavHeader(rate);
  const header = Buffer.alloc(80);
  standard.copy(header, 0, 0, 12);
  header.write('RF64', 0);
  // ds64 replaces the RIFF and data size sentinels with the actual 64-bit sizes.
  header.write('ds64', 12);
  header.writeUInt32LE(28, 16);
  header.writeBigUInt64LE(BigInt(bytes + header.length - 8), 20);
  header.writeBigUInt64LE(BigInt(bytes), 28);
  header.writeBigUInt64LE(BigInt(bytes / 2), 36);
  standard.copy(header, 48, 12);
  return header;
}

export function bookAttachment(title: string, format: string): string {
  const filename = Buffer.from(title + '·全书.' + format).toString('utf8');
  return "attachment; filename*=UTF-8''" + encodeURIComponent(filename).replace(/['()]/g, char => '%' + char.charCodeAt(0).toString(16));
}

export async function writeNarrationAudio(
  path: string, signal: AbortSignal,
  write: (append: (path: string, pauseMs?: number) => Promise<NarrationAudioRange>) => Promise<void>,
) {
  const mp3 = path.endsWith('.mp3');
  const firstByte = mp3 ? 0 : 44;
  let rate = 0;
  let bytes = 0;
  const output = await open(path, 'wx', 0o600);
  try {
    if (!mp3) await output.writeFile(Buffer.alloc(firstByte));
    await write(async (clipPath, pauseMs = 0) => {
      signal.throwIfAborted();
      const input = await open(clipPath, 'r');
      try {
        const clip = await clipSize(input, !mp3, rate);
        const { size } = clip;
        rate = clip.rate;
        const padding = Math.round(pauseMs * rate / 1000) * 2;
        if (bytes + size + padding > MAX_AUDIO_BYTES) throw new Error('音频超过单章容量');
        if (padding) {
          await output.writeFile(Buffer.alloc(padding));
          bytes += padding;
        }
        const range = { offset: firstByte + bytes, length: size - firstByte, sampleRate: rate };
        signal.throwIfAborted();
        if (range.length <= 128 * 1024) {
          // Most short dialogue fits in one read. Avoid allocating a stream for each line.
          const data = Buffer.allocUnsafe(range.length + 1);
          const { bytesRead } = await input.read(data, 0, data.length, firstByte);
          if (bytesRead !== range.length) throw new Error('拼接时音频文件大小发生变化');
          await output.writeFile(data.subarray(0, bytesRead));
          bytes += bytesRead;
        } else {
          for await (const chunk of createReadStream('', { fd: input.fd, start: firstByte, autoClose: false, signal })) {
            await output.writeFile(chunk);
            bytes += chunk.length;
          }
        }
        if (bytes + firstByte !== range.offset + range.length) throw new Error('拼接时音频文件大小发生变化');
        return range;
      } finally { await input.close(); }
    });
    signal.throwIfAborted();
    if (!bytes) throw new Error('没有可导出的音频');
    if (!mp3) {
      const header = sizedHeader(rate, bytes);
      await output.write(header, 0, header.length, 0);
    }
  } finally { await output.close(); }
  signal.throwIfAborted();
}

export async function inspectBookChapter(path: string, wav: boolean, expectedRate = 0) {
  const input = await open(path, 'r').catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(409, '有章节音频已丢失，请重新生成后再导出');
    throw error;
  });
  try { return await clipSize(input, wav, expectedRate); }
  finally { await input.close(); }
}

export function serveNarrationPrefix(request: Request, path: string, format: 'mp3' | 'wav', last: NarrationAudioRange): Response {
  const bytes = last.offset + last.length - (format === 'wav' ? 44 : 0);
  return narrationAudio([{ path, begin: 0, end: bytes }], bytes, format, last.sampleRate).serve(request);
}

/** Describe a virtual file backed by archived chapters. The archive never mutates a completed revision. */
export async function prepareNarrationBook(paths: readonly string[], format: 'mp3' | 'wav', signal: AbortSignal) {
  const firstByte = format === 'wav' ? 44 : 0;
  const sections: { path: string; begin: number; end: number }[] = [];
  let bytes = 0;
  let rate = 0;
  // Inspect a bounded group of headers concurrently, always commit sections in book order.
  const window = 8;
  for (let i = 0; i < paths.length; i += window) {
    signal.throwIfAborted();
    const batch = paths.slice(i, i + window);
    const clips = await Promise.all(batch.map(path => inspectBookChapter(path, firstByte !== 0, rate)));
    for (const [index, clip] of clips.entries()) {
      if (rate && rate !== clip.rate) throw new HttpError(409, '音频编码或采样率与其他段落不一致');
      rate = clip.rate;
      const end = bytes + clip.size - firstByte;
      sections.push({ path: batch[index], begin: bytes, end });
      bytes = end;
    }
  }
  signal.throwIfAborted();
  return narrationAudio(sections, bytes, format, rate);
}

export function serveNarrationPart(request: Request, path: string, format: 'wav' | 'mp3', part: NarrationAudioRange) {
  return narrationAudio([{ path, begin: 0, end: part.length, offset: part.offset }],
    part.length, format, part.sampleRate).serve(request);
}

function narrationAudio(sections: { path: string; begin: number; end: number; offset?: number }[], bytes: number, format: 'mp3' | 'wav', rate: number) {
  const sourceHeader = format === 'wav' ? 44 : 0;
  const header = sourceHeader ? bookWavHeader(rate, bytes) : Buffer.alloc(0);
  async function* read(start: number, end: number, signal: AbortSignal) {
    if (start < header.length) yield header.subarray(start, end + 1);
    const payloadStart = start - header.length;
    const payloadEnd = end - header.length;
    for (const section of sections) {
      if (payloadEnd < section.begin) break;
      if (payloadStart >= section.end) continue;
      yield* createReadStream(section.path, {
        start: (section.offset ?? sourceHeader) + Math.max(0, payloadStart - section.begin),
        end: (section.offset ?? sourceHeader) + Math.min(section.end - 1, payloadEnd) - section.begin,
        signal,
      });
    }
  }
  return {
    serve(request: Request, title?: string) {
      const mime = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
      return serveAudioBytes(request, header.length + bytes, mime, (start, end) =>
        Readable.toWeb(Readable.from(read(start, end, request.signal), { objectMode: false }), {
          strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
        }) as ReadableStream<Uint8Array>, title === undefined ? undefined : bookAttachment(title, format));
    },
  };
}
