import { createHash } from 'node:crypto';
import { HttpError } from './http.js';
import { readEpubPublication, type EpubCover } from './narration-epub.js';
import { trackNarrationQuote } from './narration-plan.js';

export interface NovelFileRef { attachmentId: string; name: string; bytes: number; }
export interface ImportedChapter {
  title: string;
  source: string;
  section?: { chapter: { text: string }; start: number; end: number };
}
interface ImportedNovel { bookTitle: string; chapters: ImportedChapter[]; fingerprint: string; cover?: EpubCover; }
type ReadFile = (ref: NovelFileRef, signal: AbortSignal) => AsyncIterable<Uint8Array>;

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_EPUB_BYTES = 24 * 1024 * 1024;
const MAX_CHAPTER_TEXT = 12_000;
const MAX_CHAPTER_QUOTES = 80;
const CHAPTER_TITLE = /^(?:第\s*[0-9０-９〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟]+\s*[章节回卷部].*|(?:序章|引子|楔子|序言|前言|后记|尾声|终章|附录|番外)(?:$|[\s：:·-].*)|chapter\s+(?:[0-9]+|[ivxlcdm]+)\b.*)$/iu;

const TEXT_EXTENSIONS = /\.(?:txt|md|markdown)$/iu;
const EPUB_EXTENSION = /\.epub$/iu;

export function isNovelAttachment(name: string): boolean { return TEXT_EXTENSIONS.test(name) || EPUB_EXTENSION.test(name); }

function decode(data: Buffer): string {
  try {
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(data);
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(data);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { return new TextDecoder('gb18030', { fatal: true }).decode(data); }
  } catch {
    throw new HttpError(400, '附件编码无法识别，请将小说另存为 UTF-8 或 GB18030 文本');
  }
}

function chapterBreaks(text: string, markdown: boolean) {
  const headings: { start: number; title: string; level: number }[] = [];
  const chapters: typeof headings = [];
  let offset = 0;
  let fence = '';
  const closers: string[] = [];
  for (const line of text.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const marker = markdown ? /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1] : undefined;
    if (marker && !fence) { fence = marker; continue; }
    if (fence) {
      if (marker?.startsWith(fence) && !line.trim().slice(marker.length).trim()) fence = '';
      continue;
    }
    const insideQuote = closers.length > 0;
    if (/[“”‘’「」『』«»"]/u.test(line)) {
      for (let i = 0; i < line.length; i++) trackNarrationQuote(closers, line, i);
    }
    if (insideQuote) continue;
    const heading = markdown && line.length <= 150 ? /^ {0,3}(#{1,6})[ \t]+(.+)$/u.exec(line) : undefined;
    const title = (heading ? heading[2].replace(/[ \t]+#+[ \t]*$/u, '') : line).trim();
    if (!title || title.length > 120) continue;
    const entry = { start, title, level: heading?.[1].length ?? 0 };
    if (heading) headings.push(entry);
    if (CHAPTER_TITLE.test(title)) chapters.push(entry);
  }
  if (chapters.length || !headings.length) return chapters;
  const top = headings.reduce((level, heading) => Math.min(level, heading.level), 6);
  const topHeadings = headings.filter(heading => heading.level === top);
  if (top === 1 && topHeadings.length === 1 && headings[0].level === 1 && headings.length > 1) {
    const next = headings.slice(1).reduce((level, heading) => Math.min(level, heading.level), 6);
    return headings.filter(heading => heading.level === next);
  }
  return topHeadings;
}

/** Keep chapter text contiguous and prefer a paragraph or sentence boundary outside dialogue. */
function importedSections(text: string) {
  const ranges: { source: string; start: number; end: number }[] = [];
  for (let from = 0; from < text.length;) {
    const limit = Math.min(from + MAX_CHAPTER_TEXT, text.length);
    const closers: string[] = [];
    let quotes = 0;
    let natural = from;
    let paragraph = from;
    let end = limit;
    for (let i = from; i < limit; i++) {
      const character = text[i];
      const transition = trackNarrationQuote(closers, text, i);
      if (transition === 'opened' && closers.length === 1) quotes++;
      if (!closers.length && (transition === 'closed' || /[\n。！？!?；;]/u.test(character))) {
        natural = i + 1;
        if (character === '\n') paragraph = i + 1;
      }
      if (natural === i + 1 && quotes >= MAX_CHAPTER_QUOTES) { end = natural; break; }
    }
    if (end === limit && limit < text.length) {
      if (paragraph - from >= MAX_CHAPTER_TEXT * 0.7) end = paragraph;
      else if (natural - from >= MAX_CHAPTER_TEXT * 0.5) end = natural;
      else if ((text.codePointAt(limit - 1) ?? 0) > 0xffff) end--;
    }
    const raw = text.slice(from, end);
    const source = raw.trim();
    if (source) {
      const start = from + raw.length - raw.trimStart().length;
      ranges.push({ source, start, end: start + source.length });
    }
    from = end;
  }
  return ranges;
}

function splitChapter(title: string, source: string): ImportedChapter[] {
  const ranges = importedSections(source);
  if (ranges.length <= 1) return ranges.map(range => ({ title, source: range.source }));
  const chapter = { text: source };
  return ranges.map(({ source, start, end }, index) => ({
    source, title: `${title.slice(0, 100)}（${index + 1}/${ranges.length}）`,
    section: { chapter, start, end },
  }));
}

export function parseNovelAttachment(name: string, bytes: Buffer): ImportedChapter[] {
  if (!TEXT_EXTENSIONS.test(name)) throw new HttpError(400, '请选择 TXT 或 Markdown 文本附件');
  const source = decode(bytes).replace(/\r\n?/gu, '\n').trim();
  if (!source || /[\u0000-\u0008\u000b-\u000c\u000e-\u001f]/u.test(source)) throw new HttpError(400, '附件没有可导入的纯文本正文');
  const marks = chapterBreaks(source, !/\.txt$/iu.test(name));
  if (!marks.length) marks.push({ start: 0, title: name.replace(/\.[^.]+$/u, '').slice(0, 120) || '小说', level: 0 });
  return marks.flatMap((mark, index) => splitChapter(mark.title, source.slice(index ? mark.start : 0, marks[index + 1]?.start)));
}

export async function readNovelStream(name: string, stream: () => AsyncIterable<Uint8Array>, signal: AbortSignal,
  declaredBytes?: number): Promise<ImportedNovel> {
  signal.throwIfAborted();
  if (!isNovelAttachment(name)) throw new HttpError(400, '请选择 TXT、Markdown 或 EPUB 小说附件');
  const epub = EPUB_EXTENSION.test(name);
  const limit = epub ? MAX_EPUB_BYTES : MAX_FILE_BYTES;
  const tooLarge = () => new HttpError(413, epub ? 'EPUB 附件最多 24 MiB' : '文本附件最多 8 MiB，请分成几个文件上传');
  if (declaredBytes !== undefined && declaredBytes > limit) throw tooLarge();
  const data: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream()) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > limit) throw tooLarge();
    data.push(Buffer.from(chunk));
  }
  signal.throwIfAborted();
  if (declaredBytes !== undefined && bytes !== declaredBytes) throw new HttpError(400, '附件大小不符，请重新上传');
  const buffer = Buffer.concat(data, bytes);
  const publication = epub ? await readEpubPublication(buffer, signal) : undefined;
  const chapters = publication ? publication.chapters.flatMap(chapter => splitChapter(chapter.title, chapter.source))
    : parseNovelAttachment(name, buffer);
  const title = publication?.title || name.replace(/\.[^.]+$/u, '');
  const bookTitle = title.replace(/[\s\u0000-\u001f]+/gu, ' ').trim().slice(0, 120).replace(/\p{Surrogate}$/u, '') || '小说';
  const format = epub ? 'epub' : /\.txt$/iu.test(name) ? 'txt' : 'markdown';
  const fingerprint = createHash('sha256').update(format + '\0').update(buffer).digest('hex');
  return { bookTitle, chapters, fingerprint, ...(publication?.cover ? { cover: publication.cover } : {}) };
}

export class NovelAttachments {
  private readonly cache = new Map<string, ImportedNovel>();

  async read(ref: NovelFileRef, stream: ReadFile, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = JSON.stringify([ref.attachmentId, ref.name, ref.bytes]);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = await readNovelStream(ref.name, () => stream(ref, signal), signal, ref.bytes);
    this.cache.set(key, result);
    if (this.cache.size > 2) this.cache.delete(this.cache.keys().next().value!);
    return result;
  }
}
