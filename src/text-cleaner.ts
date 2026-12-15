/** 单次合成（tts_speak 工具 / 短文本）的清洗后长度上限。 */
export const MAX_TEXT_LENGTH = 6000;
/** 分段合成（朗读按钮 / 自动朗读）的清洗后长度上限（分段本身按句切分）。 */
export const MAX_SEGMENTED_TEXT_LENGTH = 30000;
/** 首段最大字符数：更短以便尽快出声（约 3–5 秒音频）。 */
export const FIRST_SEGMENT_MAX_CHARS = 30;
/** 后续单段最大字符数：兼顾引擎单请求超时（默认 30 秒）与逐段请求开销。 */
export const SEGMENT_MAX_CHARS = 150;

// Preserve every UTF-16 offset so the stream reader can slice the original
// (possibly incomplete) Markdown at a sentence boundary without rereading it.
const blank = (value: string) => ' '.repeat(value.length);
const link = /\[([^\]]+)\]\([^)]*\)/gu;
const webAddress = /https?:\/\/[^\s，。！？；、）”》」』]+/giu;
const inlineCode = /`[^`]*`/gu;

function stripFencedCode(text: string): string {
  const lines = text.split('\n');
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/.exec(lines[i]);
      if (closing && closing[1][0] === fence[0] && closing[1].length >= fence.length) fence = undefined;
      lines[i] = '';
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
      if (opening) {
        fence = opening[1];
        lines[i] = '';
      }
    }
  }
  return lines.join('\n');
}

function blankTableLines(surface: string, midLine: boolean): string {
  let head = '';
  let body = surface;
  if (midLine) {
    const newline = surface.indexOf('\n');
    if (newline < 0) return surface;
    head = surface.slice(0, newline + 1);
    body = surface.slice(newline + 1);
  }
  return head + body.replace(/^[ \t]*\|[^\n]*\|[ \t]*\r?$/gmu, blank);
}

function pendingMarkupStart(surface: string, midLine: boolean): number {
  let pending = surface.length;
  const tick = surface.indexOf('`');
  if (tick >= 0) pending = Math.min(pending, tick);
  const bracket = /\[[^\[\]]*(?:\](?:\([^)]*\)?)?)?$/u.exec(surface);
  if (bracket) pending = Math.min(pending, bracket.index);
  let lineStart = 0;
  if (midLine) {
    const newline = surface.indexOf('\n');
    if (newline < 0) return pending;
    lineStart = newline + 1;
  }
  const table = /^[ \t]*\|/mu.exec(surface.slice(lineStart));
  if (table) pending = Math.min(pending, lineStart + table.index);
  return pending;
}

export function speechSurface(input: string, partial: boolean, midLine = false): string {
  // If an unfinished URL follows a complete sentence, padding it with
  // spaces would let the segmenter consume only its prefix.
  if (partial) input = input.replace(/https?:\/\/[^\s，。！？；、）”》」』]*$/iu, '');
  let surface = input.replace(inlineCode, blank)
    .replace(link, (match, label) => ' ' + label + ' '.repeat(match.length - label.length - 1))
    .replace(webAddress, blank);
  surface = blankTableLines(surface, midLine);
  if (partial) {
    // Do not expose the inside of an unfinished inline span, link or table
    // while the model streams a URL, code or punctuation one token at a time.
    const pending = pendingMarkupStart(surface, midLine);
    if (pending < surface.length) surface = surface.slice(0, pending);
  }
  return surface;
}

export class TextCleaner {
  static clean(text: string): string {
    // Keep adjacent Chinese text when a link has no trailing whitespace.
    let cleaned = text.replace(link, '$1').replace(webAddress, '');
    // 围栏代码块只从行首开始，正文里的 ~~~ 装饰不当作代码块。
    cleaned = stripFencedCode(cleaned);
    return cleaned
      .replace(inlineCode, '')
      // markdown 结构标记：标题、引用、无序/有序列表
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^>\s?/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '')
      // 表格：先删数据行（| a | b |），再兜底删分隔行（|---|:--|）——
      // 顺序不能反：分隔行也会被数据行正则命中，反过来会漏掉无前导竖线的分隔行
      .replace(/^\s*\|.*\|\s*$/gm, '')
      .replace(/^\s*\|?[\s\-|:]+\|?\s*$/gm, '')
      // 强调 / 删除线（TTS 会把星号读成 "星号"）
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, '$1$2')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, '$1$2')
      // 表情符号：用 Unicode 属性转义覆盖全部（含 🤖✨🎉、旗帜、ZWJ 组合等）
      .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{200D}]/gu, '')
      // 折叠空白
      .replace(/\s+/g, ' ')
      .trim();
  }
}
