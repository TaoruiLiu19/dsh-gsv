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
const link = /\[([^\[\]\n]+)\]\([^\n)]*\)/gu;
const webAddress = /https?:\/\/[^\s，。！？；、）”》」』]+/giu;
const inlineCode = /`[^`\n]*`/gu;

export function speechSurface(input: string, partial: boolean): string {
  // If an unfinished URL follows a complete sentence, padding it with
  // spaces would let the segmenter consume only its prefix.
  if (partial) input = input.replace(/https?:\/\/[^\s，。！？；、）”》」』]*$/iu, '');
  let surface = input.replace(inlineCode, blank)
    .replace(link, (match, label) => ' ' + label + ' '.repeat(match.length - label.length - 1))
    .replace(webAddress, blank)
    .replace(/^[ \t]*\|[^\n]*\|[ \t]*$/gmu, blank);
  if (partial) {
    // Do not expose the inside of an unfinished inline span, link or table
    // while the model streams a URL, code or punctuation one token at a time.
    const line = surface.lastIndexOf('\n') + 1;
    const pending = surface.slice(line).search(/`|\[[^\[\]\n]*(?:\](?:\([^)\n]*)?)?$|^[ \t]*\|/u);
    if (pending >= 0) surface = surface.slice(0, line + pending);
  }
  return surface;
}

export class TextCleaner {
  static clean(text: string): string {
    return text
      // Keep adjacent Chinese text when a link has no trailing whitespace.
      .replace(link, '$1')
      .replace(webAddress, '')
      // 代码块 / 行内代码
      .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '')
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
