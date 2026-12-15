/**
 * 长文本按句切分（渐进分段播放的基础）。
 *
 * 规则：
 * - 中文按句末标点（。！？…；;、）切分，标点保留在本段末尾（保证合成语调自然）；
 * - 英文句点后有空白或到达行尾时切分，保留小数与常见缩写；
 * - 打包保留句间空白，长句优先在标点或空格处切分。
 */

/** 常见英文缩写：其后的句点需要和后续语句一起处理。 */
const ABBR = /\b(?:e\.g|i\.e|Mr|Mrs|Ms|Dr|St|Mt|Sr|Jr|vs|etc|approx|Fig|No|Dept|Jan|Feb|Mar|Apr|Aug|Sept|Sep|Oct|Nov|Dec)\.(?=[\s,;:)]|$)/g;
const SENTENCE_END = /[。！？…；;!?、]+[”’」』»"）)】\]]*|\.[”’」』»"）)】\]]*(?=\s|$)/gu;
const NATURAL_CUT = /[。！？…；;!?，,、]+[”’」』»"）)】\]]*/gu;
const sentenceSegmenter = new Intl.Segmenter('zh', { granularity: 'sentence' });
const completeSentence = /[.!?。！？…][」』”’"'）)\]]*\s*$/u;

function abbreviationDots(text: string) {
  return new Set(Array.from(text.matchAll(ABBR), match => match.index + match[0].length - 1));
}

export function* speechSentences(text: string, partial = false) {
  const abbreviations = abbreviationDots(text);
  let start = 0;
  for (const { segment, index } of sentenceSegmenter.segment(text)) {
    const end = index + segment.length;
    if (abbreviations.has(index + segment.trimEnd().length - 1)) continue;
    // A delta ending in "3." can still become "3.14" or a numbered item.
    if (partial && end === text.length && (!completeSentence.test(segment) || /\d\.$/u.test(segment))) return;
    yield text.slice(start, end);
    start = end;
  }
  if (!partial && start < text.length) yield text.slice(start);
}

function sentenceAtoms(text: string) {
  const abbreviations = abbreviationDots(text);
  const atoms: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    if (abbreviations.has(match.index)) continue;
    const end = match.index + match[0].length;
    atoms.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) atoms.push(text.slice(start));
  return atoms;
}

export function splitIntoSegments(text: string, maxChars = 800, firstMaxChars = 0): string[] {
  const t = (text ?? '').trim();
  if (!t) return [];

  if (t.length <= maxChars && (firstMaxChars <= 0 || t.length <= firstMaxChars)) return [t];
  const atoms = sentenceAtoms(t);

  const segments: string[] = [];
  let buf = '';

  const flush = () => {
    if (buf) {
      segments.push(buf);
      buf = '';
    }
  };

  // 首段单独处理：更短、尽量落在逗号/分号等自然停顿处，降低首次出声延迟。
  if (firstMaxChars > 0 && atoms.length > 0) {
    let head = atoms.shift()!;
    if (head.length > firstMaxChars) {
      const cut = findNaturalCut(head, firstMaxChars);
      const rest = head.slice(cut).trimStart();
      head = head.slice(0, cut).trimEnd();
      if (rest) atoms.unshift(rest);
    } else {
      while (atoms.length > 0 && head.length + atoms[0].length <= firstMaxChars) {
        head += atoms.shift()!;
      }
    }
    if (head) segments.push(head);
  }

  for (const atom of atoms) {
    const sentence = atom.trimStart();
    if (!sentence) continue;
    if (sentence.length > maxChars) {
      flush();
      let remaining = sentence;
      while (remaining.length > maxChars) {
        const end = findNaturalCut(remaining, maxChars);
        segments.push(remaining.slice(0, end).trimEnd());
        remaining = remaining.slice(end).trimStart();
      }
      if (remaining) segments.push(remaining);
      continue;
    }
    if (buf && buf.length + atom.length > maxChars) {
      flush();
    }
    buf += buf ? atom : sentence;
  }
  flush();
  return segments;
}

function findNaturalCut(text: string, limit: number): number {
  const window = text.slice(0, Math.max(1, limit));
  const punctuation = Array.from(window.matchAll(NATURAL_CUT)).at(-1);
  const cut = punctuation ? punctuation.index + punctuation[0].length : 0;
  if (cut >= 8) return cut;
  const whitespace = /\s+\S*$/u.exec(window)?.index ?? 0;
  if (whitespace >= Math.ceil(window.length * 0.6)) return whitespace;
  // The size limit counts UTF-16 units. Keep a supplementary character whole at a hard boundary.
  if (/\p{Surrogate}$/u.test(window) && /^[\uDC00-\uDFFF]/u.test(text.slice(window.length))) {
    return window.length === 1 ? 2 : window.length - 1;
  }
  return window.length;
}
