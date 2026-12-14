import { alternateVoice, parseDirections } from './narration-delivery.js';
import { defaultVoiceFor, getProviderDescriptor, isValidVoiceId } from './catalog.js';
import { HttpError } from './http.js';
import type { ImportedChapter } from './narration-import.js';
import { DEEPSEEK_VOICES } from './providers/deepseek.js';
import { splitIntoSegments } from './segmenter.js';
import type { Config, ProviderKind, VoiceInfo } from './types.js';

const MAX_TEXT = 30_000;
const MAX_ROLES = 20;
const MAX_UPLOAD_CHAPTER_ROLES = 100;
const MAX_BOOK_ROLES = 500;
const MAX_ROLE_NAME = 32;
const EDGE_MANDARIN_CAST = [
  ['zh-CN-YunyangNeural', 'Male'], ['zh-CN-YunxiNeural', 'Male'], ['zh-CN-XiaoxiaoNeural', 'Female'],
  ['zh-CN-YunjianNeural', 'Male'], ['zh-CN-XiaoyiNeural', 'Female'], ['zh-CN-YunyeNeural', 'Male'],
  ['zh-CN-XiaomengNeural', 'Female'],
] as const;
const EDGE_ENGLISH_CAST = [
  ['en-US-AriaNeural', 'Female'], ['en-US-GuyNeural', 'Male'],
  ['en-US-JennyNeural', 'Female'], ['en-US-AndrewNeural', 'Male'],
  ['en-GB-SoniaNeural', 'Female'], ['en-GB-RyanNeural', 'Male'],
  ['en-GB-LibbyNeural', 'Female'], ['en-GB-ThomasNeural', 'Male'],
] as const;
const NARRATOR = '旁白';
const UNKNOWN_SPEAKER = '待确认';
const PRINTED_QUOTE_CUE = /(?:(?:指着|盯着|看着|看向|瞥向|看到|看见|读到)(?:了)?(?:门牌|路牌|招牌|匾额|书名|标题)|(?:门牌|路牌|招牌|匾额|封面|标签)(?:上)?(?:写着|刻着|印着))\s*[：:]?\s*$/u;
const ENGLISH_PRINTED_QUOTE_CUE = /\b(?:sign|notice|label|plaque)\s+(?:read|said)\s*[:,]?\s*$/iu;
// Keep action beats attached to an explicit speech verb. A nod alone does not identify a speaker.
const SPEECH_ACTION = '(?:点了点头|摇了摇头|笑了笑|顿了顿|清了清嗓子|抬起[头手]|低下头|抬了抬头)';
const SPEECH_MANNER = '(?:低声|轻声|小声|高声|大声|沉声|突然|连忙|接着|笑着|悄悄|压低了?声音)';
const SPEECH_DELIVERY = '(?:(?:' + SPEECH_ACTION + '|' + SPEECH_MANNER + ')(?:\\s*[,，])?\\s*){0,2}';
const SPEECH_VERB = '(?:开口(?:说|问|喊)?|接话|接过话头|插话|插了一句|回答|答复|反问|追问|答|问|说|喊|叫|道|笑道|叹道|解释道|提醒道|应道)';
const SPEECH_SUFFIX = '(?:道|了句|了一句|了一声)?';
const UNKNOWN_SPEECH_TAG = new RegExp('(?:不知(?:道)?(?:是)?谁|没(?:看清|听清)(?:是)?谁)' + SPEECH_DELIVERY
  + SPEECH_VERB + SPEECH_SUFFIX + '$', 'u');
const NAMED_SPEECH_TAG = new RegExp('^\\s*' + SPEECH_DELIVERY + SPEECH_VERB + SPEECH_SUFFIX + '$', 'u');
const ADDRESSED_SPEECH_TAG = new RegExp('^\\s*' + SPEECH_DELIVERY
  + '(?:对|向|朝着?|冲着?)\\s*[\\p{Script=Han}]{1,4}\\s*' + SPEECH_DELIVERY + SPEECH_VERB + SPEECH_SUFFIX + '$', 'u');
const QUESTION_TO_RECIPIENT = new RegExp('^\\s*' + SPEECH_DELIVERY
  + '(?:反问|追问|问|回答|答复)(?:了)?\\s*[\\p{Script=Han}]{1,4}$', 'u');
const ENGLISH_SPEECH_VERB = '(?:said|asked|answered|replied|added|whispered|shouted|murmured|cried|exclaimed|continued|called|responded|insisted|warned|explained)';
const ENGLISH_SPEECH_ADVERB = '(?:quietly|softly|loudly|firmly|sharply|gently|calmly|aloud)';
const ENGLISH_NAME_TAG = new RegExp('^(.+?)\\s+(?:' + ENGLISH_SPEECH_ADVERB + '\\s+)?' + ENGLISH_SPEECH_VERB
  + '(?:\\s+' + ENGLISH_SPEECH_ADVERB + ')?$', 'iu');
const ENGLISH_TAG_NAME = new RegExp('^' + ENGLISH_SPEECH_VERB + '\\s+(.+)$', 'iu');
const ENGLISH_DIRECT_ADDRESS = /^(.+?)\s+(?:asked|told|answered|warned|reminded)\s+(.+)$/iu;
const ENGLISH_NAME = /^\p{Lu}[\p{L}\p{M}’'-]*(?:[. ]+\p{Lu}[\p{L}\p{M}’'-]*){0,2}$/u;
const ENGLISH_UNKNOWN = /^(?:someone|somebody|a voice|an unknown voice)$/iu;
const UNSPECIFIC_SPEAKER = /^(?:[他她它我你]们?|那人|这人|那个人|这个人|另一个人|有人|谁|i|you|he|she|it|we|they)$/iu;
export const NARRATION_QUOTE_PAIRS: ReadonlyMap<string, string> = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['«', '»'], ['"', '"']]);
const CLOSING_QUOTES = new Set(NARRATION_QUOTE_PAIRS.values());

/** Import limits and attribution must agree about where the outer dialogue ends. */
export function trackNarrationQuote(closers: string[], text: string, index: number) {
  const mark = text[index];
  if (mark === '‘' || mark === '’') {
    // Apostrophes in contractions and names are not quote boundaries. A standalone ’
    // is also common in possessives and initial elisions (e.g. ’Twas).
    if (mark === '’' && closers.at(-1) !== '’') return;
    const before = text[index - 1] ?? '';
    const after = text[index + 1] ?? '';
    if (/[\p{Script=Latin}\p{N}]/u.test(after)
      && (/[\p{Script=Latin}\p{N}]/u.test(before) || (mark === '’' && /\s/u.test(before)))) return;
    // In ‘my parents’ house,’ the possessive is followed by a noun and the actual
    // closing quote. Keep the look-ahead inside the same short clause.
    if (mark === '’' && /s/iu.test(before)
      && /^[ \t]+\p{Ll}[^‘’\r\n]{0,80}[,.!?]’/u.test(text.slice(index + 1, index + 90))) return;
  }
  if (mark === closers.at(-1)) {
    closers.pop();
    return 'closed';
  }
  const closer = NARRATION_QUOTE_PAIRS.get(mark);
  if (closer) {
    closers.push(closer);
    return 'opened';
  }
  if (CLOSING_QUOTES.has(mark)) return 'unmatched';
}
export const UNCERTAIN_NARRATION_ROLE = /待确认|未确认|unknown|unconfirmed/iu;
// Shared with the workbench. Bracketed dialogue may itself contain either pipe.
// Keep an immediately following pipe as the delimiter of a literal role like [A]｜hello.
export const NARRATION_SCRIPT_LINE = /^(?:\[([^\]]*)\](?![｜|])|【([^】]*)】(?![｜|])|([^｜|]*)[｜|])\s*(.*)$/u;
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/u;

export interface NarrationPart { role: string; voice: string; text: string; }

interface NarrationRevision {
  script: string;
  parts: readonly NarrationPart[];
}

export interface NarrationSpeakerHistory {
  roles: readonly string[];
  aliases: Readonly<Record<string, string>>;
}

export interface NarrationPlan {
  config: Config;
  title: string;
  cast: Record<string, string>;
  parts: NarrationPart[];
  uncertain: string[];
  sharedVoices: string[];
  unmapped: string[];
  fallbackVoice?: string;
}

function invalid(message: string): never { throw new HttpError(400, message); }

export function narrationSpeed(value: unknown): number {
  if (value === undefined) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.5 || value > 2) {
    invalid('语速须在 0.5–2 倍之间');
  }
  return value;
}

function normalizedRoleName(value: string): string | undefined {
  const name = value.trim();
  if (!name || name.length > MAX_ROLE_NAME || /[｜|\u0000-\u001f\u2028\u2029\p{Surrogate}]/u.test(name)) return;
  return /^(?:narrator|旁白)$/iu.test(name) ? NARRATOR : name;
}

function roleName(value: string, prefix = ''): string {
  return normalizedRoleName(value) ?? invalid(prefix + '角色名称须为 1–32 个字符，不能包含换行、控制符或分隔符「｜」「|」');
}

function scriptLine(line: string) {
  const match = NARRATION_SCRIPT_LINE.exec(line.trimStart());
  if (match) return { role: match[1] ?? match[2] ?? match[3], text: match[4].trim() };
}

function parseScriptLine(line: string | undefined, index: number, aliases: ReadonlyMap<string, string>) {
  if (!line?.trim()) return undefined;
  const match = scriptLine(line);
  const label = '第 ' + (index + 1) + ' 行';
  if (!match) invalid(label + '需要“角色｜原文”，也可用“角色 | 原文”、“[角色] 原文”或“【角色】原文”');
  const role = roleName(match.role, label + '的');
  if (!match.text) invalid(label + '的台词为空，请补上原文或删除这一行');
  return { role: aliases.get(role) ?? role, text: match.text };
}

export function narrationLineAt(script: string, line: number, aliases: unknown) {
  const row = parseScriptLine(script.split(LINE_BREAK)[line - 1], line - 1, narrationAliases(aliases));
  if (!row) invalid('当前脚本没有这行台词');
  return row;
}

export function needsNarrationVoices(script: unknown, cast: Record<string, unknown>, aliases: Record<string, unknown>) {
  if (typeof script !== 'string' || script.length > MAX_TEXT * 3) return false;
  const names = narrationAliases(aliases);
  const canonical = (name: string) => names.get(name) ?? name;
  const assigned = new Set(Object.entries(cast).filter(([, voice]) => typeof voice === 'string' && voice.trim())
    .map(([name]) => canonical(normalizedRoleName(name) ?? name)));
  return script.split(LINE_BREAK).some(line => {
    const match = scriptLine(line);
    const role = match?.text ? normalizedRoleName(match.role) : undefined;
    return role !== undefined && !assigned.has(canonical(role));
  });
}

function customVoiceOrder(text: string, voices: readonly VoiceInfo[], preferred: string) {
  const language = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja'
    : /\p{Script=Han}/u.test(text) ? 'zh' : voices.find(voice => voice.id === preferred)?.locale.split('-')[0];
  const matches = language ? voices.filter(voice => voice.locale.toLowerCase().split('-')[0] === language.toLowerCase()) : [];
  const pool = matches.length ? matches : voices;
  const first = pool.find(voice => voice.id === preferred) ?? pool[0];
  if (!first) return [];
  const contrasting = first.gender === 'Male' ? 'Female' : first.gender === 'Female' ? 'Male' : '';
  const second = contrasting ? pool.find(voice => voice.gender === contrasting) : undefined;
  return [first.id, ...(second ? [second.id] : []), ...pool.map(voice => voice.id)];
}

function explicitRoleGender(role: string) {
  const tag = /(?:（([^（）]+)）|\(([^()]+)\)|\[([^\[\]]+)\])$/u.exec(role)?.slice(1).find(Boolean);
  const label = (tag ?? role).trim();
  if (/^(?:女(?:声|生|主|性)?|female(?: voice)?|woman)$/iu.test(label)) return 'Female';
  if (/^(?:男(?:声|生|主|性)?|male(?: voice)?|man)$/iu.test(label)) return 'Male';
  return '';
}

function edgeNarrationCast(text: string, preferred: string) {
  if (/\p{Script=Latin}/u.test(text) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) {
    const locale = preferred.startsWith('en-GB-') ? 'en-GB' : 'en-US';
    return EDGE_ENGLISH_CAST.filter(([id]) => id.startsWith(locale));
  }
  return EDGE_MANDARIN_CAST;
}

function stringMap(value: unknown, label: string): Map<string, string> {
  if (value === undefined) return new Map();
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label}必须是键值对象`);
  const entries = Object.entries(value);
  if (entries.length > MAX_BOOK_ROLES) invalid(`${label}最多可包含 ${MAX_BOOK_ROLES} 项`);
  return new Map(entries.map(([role, val]) => {
    if (typeof val !== 'string' || !val.trim() || val.length > 128) invalid(`${label}中“${role}”的值无效`);
    return [roleName(role), val.trim()];
  }));
}

function narrationAliases(value: unknown) {
  const aliases = stringMap(value, '角色别名');
  for (const [alias, name] of aliases) {
    const target = roleName(name);
    if (alias === NARRATOR) invalid('“旁白”和 Narrator 是保留角色名，不能用作别名');
    if (aliases.has(target)) invalid('别名“' + alias + '”只能直接指向规范角色名，“' + target + '”也是别名');
    aliases.set(alias, target);
  }
  return aliases;
}

function sourceText(text: string): string {
  // Quotation marks may be omitted from the spoken script. Keep word spaces and contractions.
  return text.replace(/(?<=\p{Script=Latin})[’‘](?=\p{Script=Latin})/gu, "'")
    .replace(/[“”‘’「」『』«»"]/gu, '')
    .replace(/\s+/gu, ' ').trim()
    .replace(/(?<![\p{Script=Latin}\p{N}]) | (?![\p{Script=Latin}\p{N}])/gu, '');
}

function verifySource(source: string, lines: readonly { text: string; number: number }[]) {
  const expected = sourceText(source);
  let offset = 0;
  for (const line of lines) {
    if (expected[offset] === ' ') offset++;
    const spoken = sourceText(line.text);
    if (!expected.startsWith(spoken, offset)) invalid('脚本第 ' + line.number + ' 行与原文不一致，请按原文顺序核对台词和叙述');
    offset += spoken.length;
  }
  if (offset !== expected.length) invalid('脚本与原文不一致，请补齐第 ' + lines.at(-1)!.number + ' 行之后遗漏的原文');
}

function uniqueAnchor(text: string, value: unknown, offset: number, label: string): { start: number; end: number } {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /\p{Surrogate}/u.test(value)) {
    invalid(`${label}需要 1–120 个字符的原文`);
  }
  const start = text.indexOf(value, offset);
  if (start < 0) invalid(`原文中找不到${label}，请直接复制原文中的文字`);
  if (text.indexOf(value, start + 1) >= 0) invalid(`${label}在待标注的原文中重复，请用更长的原文定位`);
  return { start, end: start + value.length };
}

function sourcePassage(input: Record<string, unknown>, readUserMessage: (id?: string) => string | undefined): string {
  const { source, sourceMessageId, sourceStart, sourceEnd } = input;
  if (sourceMessageId !== undefined && (typeof sourceMessageId !== 'string' || !sourceMessageId.trim() || sourceMessageId.length > 128)) {
    invalid('原文消息编号无效');
  }
  if (source !== undefined && (typeof source !== 'string' || !source.trim() || sourceMessageId !== undefined)) {
    invalid('请通过 source 提交原文，或通过 sourceMessageId 从当前会话取字');
  }
  if (source === undefined && (sourceStart === undefined || sourceEnd === undefined)) {
    invalid('从会话取字时，需要用 sourceStart 和 sourceEnd 标出小说原文的首尾');
  }
  const message = typeof source === 'string' ? source : readUserMessage(sourceMessageId);
  if (!message?.trim()) invalid('当前会话中找不到指定的原文，请通过 source 提交原文');
  const start = sourceStart === undefined ? { start: 0, end: 0 } : uniqueAnchor(message, sourceStart, 0, '原文开头');
  const end = sourceEnd === undefined ? message.length : uniqueAnchor(message, sourceEnd, start.start, '原文结尾').end;
  if (end < start.end) invalid('原文结尾须在开头之后');
  return message.slice(start.start, end).trim();
}

function quoteSpeakerNames(roles: readonly string[], cast?: unknown, aliases?: unknown, history?: NarrationSpeakerHistory) {
  const aliasMap = new Map([...narrationAliases(history?.aliases), ...narrationAliases(aliases)]);
  const names = new Map<string, string>();
  for (const name of [...roles, ...(history?.roles ?? []), ...stringMap(cast, '角色音色表').keys(), ...aliasMap.keys()]) {
    const canonical = roleName(aliasMap.get(name) ?? name);
    if (canonical !== NARRATOR && !UNCERTAIN_NARRATION_ROLE.test(canonical) && !UNSPECIFIC_SPEAKER.test(canonical)) {
      names.set(name, canonical);
      names.set(canonical, canonical);
    }
  }
  return names;
}

function isChineseSpeechTag(text: string) {
  return NAMED_SPEECH_TAG.test(text) || ADDRESSED_SPEECH_TAG.test(text) || QUESTION_TO_RECIPIENT.test(text);
}

function namedQuoteSpeaker(clause: string, names: ReadonlyMap<string, string>) {
  if (!names.size) return;
  let role;
  const limit = Math.min(MAX_ROLE_NAME, clause.length - 1);
  for (let end = 1; end <= limit; end++) {
    const canonical = names.get(clause.slice(0, end));
    if (!canonical || !isChineseSpeechTag(clause.slice(end))) continue;
    if (role && role !== canonical) return;
    role = canonical;
  }
  return role;
}

type SpeakerLookup = (text: string) => string | undefined;
interface QuoteSpeakers { chinese: SpeakerLookup; english: SpeakerLookup; }

function quoteSpeakers(names: ReadonlyMap<string, string>): QuoteSpeakers {
  return { chinese: clause => namedQuoteSpeaker(clause, names), english: name => names.get(name) };
}

const candidateSpeakers: QuoteSpeakers = {
  chinese(clause) {
    if (isChineseSpeechTag(clause)) return;
    for (let length = 2; length <= 4; length++) {
      const name = clause.slice(0, length);
      if (!/^[\p{Script=Han}]{2,4}$/u.test(name) || UNSPECIFIC_SPEAKER.test(name)
        || /^(?:[他她我你它]|有人|一个|另一|不知|没看|没听|那位|这位|那名|这名|然后|后来|最后|只听|接着|突然)/u.test(name)) continue;
      if (isChineseSpeechTag(clause.slice(length))) return name;
    }
  },
  english(name) {
    if (/^(?:The|A|An)\b/u.test(name) || UNSPECIFIC_SPEAKER.test(name) || name.length > MAX_ROLE_NAME) return;
    if (ENGLISH_NAME.test(name)) return name;
  },
};

function englishQuoteSpeaker(clause: string, lookup: SpeakerLookup) {
  let phrase = clause.trim();
  const addressed = (target: string) => ENGLISH_NAME.test(target) || /^(?:me|you|him|her|us|them)$/iu.test(target);
  const to = /\s+to\s+(.+)$/iu.exec(phrase);
  if (to && addressed(to[1])) phrase = phrase.slice(0, to.index);
  const direct = ENGLISH_DIRECT_ADDRESS.exec(phrase);
  const name = ENGLISH_NAME_TAG.exec(phrase)?.[1] ?? ENGLISH_TAG_NAME.exec(phrase)?.[1]
    ?? (direct && addressed(direct[2]) ? direct[1] : undefined);
  if (!name) return;
  return ENGLISH_UNKNOWN.test(name) ? UNKNOWN_SPEAKER : lookup(name);
}

function englishQuoteOpening(context: string, lookup: SpeakerLookup) {
  const punctuation = /[,:]\s*$/u.exec(context);
  if (!punctuation) return;
  const text = context.slice(0, punctuation.index);
  // Try the complete name before shortening the context at a possible sentence boundary.
  const offsets = [0, ...Array.from(text.matchAll(/[.!?;]\s+|[。！？；\r\n\u2028\u2029]+/gu),
    boundary => boundary.index + boundary[0].length)];
  for (const offset of offsets) {
    const role = englishQuoteSpeaker(text.slice(offset), lookup);
    if (role) return { role, offset };
  }
}

function chineseQuoteOpening(context: string, lookup: SpeakerLookup) {
  const punctuation = /[：:]\s*$|[，,][ \t\u3000]*$/u.exec(context);
  if (!punctuation) return;
  const text = context.slice(0, punctuation.index);
  const clause = text.split(/[。！？!?；;\n\r\u2028\u2029]/u).at(-1)!;
  // The speaker and verb can be separated by an action and a comma, even after other narration.
  const offsets = [0, ...Array.from(clause.matchAll(/[，,]/gu), mark => mark.index + 1)].slice(-3);
  for (const offset of offsets) {
    const tag = clause.slice(offset).trim();
    const role = UNKNOWN_SPEECH_TAG.test(tag) ? UNKNOWN_SPEAKER : lookup(tag);
    if (role) return { role, offset: text.length - clause.length + offset };
  }
}

const QUOTE_SENTENCE_END = /[。！？!?…]$/u;

function trailingQuoteCue(passage: string, end: number, speakers: QuoteSpeakers, content: string) {
  const limit = Math.min(end + 80, passage.length);
  const tail = passage.slice(end, limit);
  const match = /^[ \t\u3000]*[，,]?[ \t\u3000]*([^：:。！？!?；;\r\n\u2028\u2029“”‘「」『』«»"]+?)([，,](?=[ \t\u3000]*[“‘「『«"])|[。！？!?；;]|$)/u.exec(tail);
  if (match && (match[2] || limit === passage.length)) {
    const continues = /[，,]/u.test(match[2]);
    // After a complete sentence, the next speaker's introduction belongs only to the next quote.
    if (!continues || !QUOTE_SENTENCE_END.test(content)) {
      const tag = match[1].trim();
      const role = UNKNOWN_SPEECH_TAG.test(tag) ? UNKNOWN_SPEAKER : speakers.chinese(tag);
      if (role) return { role, continues };
    }
  }
  const english = tail.replace(/^[ \t\u3000]*,?[ \t\u3000]*/u, '');
  const clause = english.split(/[\r\n\u2028\u2029“”‘「」『』«»"]/u, 1)[0];
  for (const mark of clause.matchAll(/[.,!?;]/gu)) {
    const role = englishQuoteSpeaker(clause.slice(0, mark.index), speakers.english);
    if (!role) continue;
    const rest = english.slice(mark.index + 1).replace(/^[ \t]+/u, '');
    const continues = mark[0] === ',' && NARRATION_QUOTE_PAIRS.has(rest[0]);
    // After a complete quote, “Bob said,” introduces the next one.
    if (continues && !content.endsWith(',')) return;
    return { role, continues };
  }
  if (limit === passage.length && clause.length === english.length) {
    const role = englishQuoteSpeaker(clause, speakers.english);
    if (role) return { role, continues: false };
  }
}

function* outerQuotes(passage: string, speakers: QuoteSpeakers, through = passage.length) {
  const expectedClosers: string[] = [];
  let cursor = 0;
  let start = 0;
  let continuedSpeaker: string | undefined;
  for (let index = 0; index < passage.length && (index < through || expectedClosers.length); index++) {
    const transition = trackNarrationQuote(expectedClosers, passage, index);
    if (transition === 'closed') {
      if (expectedClosers.length) continue;
      const content = passage.slice(start + 1, index).trim();
      if (!content) invalid('原文含空引语，请改用 turns 指定角色段落');
      const context = passage.slice(Math.max(cursor, start - 80), start);
      const trailing = trailingQuoteCue(passage, index + 1, speakers, content);
      const role = PRINTED_QUOTE_CUE.test(context) || ENGLISH_PRINTED_QUOTE_CUE.test(context) ? NARRATOR
        : chineseQuoteOpening(context, speakers.chinese)?.role ?? englishQuoteOpening(context, speakers.english)?.role
          ?? continuedSpeaker ?? trailing?.role;
      continuedSpeaker = trailing?.continues ? trailing.role : undefined;
      yield { start, end: index + 1, role };
      cursor = index + 1;
      continue;
    }
    if (transition === 'opened' && expectedClosers.length === 1) {
      start = index;
    } else if (transition === 'unmatched') {
      invalid('原文的引号未能成对，请改用 turns 指定角色段落');
    }
  }
  if (expectedClosers.length) invalid('原文的引号未能成对，请改用 turns 指定角色段落');
}

function knownSpeakerNames(knownRoles?: unknown): string[] {
  const roles = knownRoles === undefined ? [] : knownRoles;
  if (!Array.isArray(roles) || roles.length > MAX_BOOK_ROLES || roles.some(role => typeof role !== 'string')) {
    invalid(`已知角色须为最多 ${MAX_BOOK_ROLES} 个角色名的数组`);
  }
  return roles.map(role => roleName(role));
}

export function narrationDialogueContext(passage: string, knownRoles?: unknown, aliases?: unknown, history?: NarrationSpeakerHistory) {
  const speakers = quoteSpeakers(quoteSpeakerNames(knownSpeakerNames(knownRoles), undefined, aliases, history));
  try {
    const quotes = [...outerQuotes(passage, speakers)];
    if (!quotes.length) return undefined;
    return quotes.map(({ start, end, role }, index) => {
      const before = passage.slice(Math.max(quotes[index - 1]?.end ?? 0, start - 72), start).trim().replace(/^\p{Surrogate}/u, '');
      const next = quotes[index + 1];
      let after = passage.slice(end, Math.min(next?.start ?? passage.length, end + 56));
      if (next && next.start <= end + 56) {
        const english = englishQuoteOpening(after, speakers.english);
        if (english) {
          const continuation = after.trimEnd().endsWith(',') && passage.slice(start + 1, end - 1).trimEnd().endsWith(',');
          if (!continuation) after = after.slice(0, english.offset);
        } else if (/[，,][ \t\u3000]*$/u.test(after) && QUOTE_SENTENCE_END.test(passage.slice(start + 1, end - 1).trimEnd())) {
          const opening = chineseQuoteOpening(after, speakers.chinese);
          if (opening) after = after.slice(0, opening.offset);
        } else {
          // A clause ending in a colon introduces the following quote.
          after = after.replace(/[^\n。！？!?；;]*[：:]\s*$/u, '');
        }
      }
      after = after.trim().replace(/\p{Surrogate}$/u, '');
      const text = end - start <= 144 ? passage.slice(start, end)
        : passage.slice(start, start + 96).replace(/\p{Surrogate}$/u, '') + '…' + passage.slice(end - 32, end).replace(/^\p{Surrogate}/u, '');
      return { text, ...(before ? { before } : {}), ...(after ? { after } : {}), ...(role ? { role } : {}) };
    });
  } catch (error) {
    if (error instanceof HttpError) return undefined;
    throw error;
  }
}

export function narrationSpeakerCandidates(chapters: readonly ImportedChapter[], first: number,
  knownRoles?: unknown, aliases?: unknown, history?: NarrationSpeakerHistory) {
  return scanNarrationSpeakers(chapters, first, quoteSpeakerNames(knownSpeakerNames(knownRoles), undefined, aliases, history), MAX_ROLES);
}

function scanNarrationSpeakers(chapters: readonly ImportedChapter[], first: number, names: ReadonlyMap<string, string>, limit: number) {
  const known = quoteSpeakers(names);
  const speakers: QuoteSpeakers = {
    chinese: clause => known.chinese(clause) ?? candidateSpeakers.chinese(clause),
    english: name => known.english(name) ?? candidateSpeakers.english(name),
  };
  const candidates = new Map<string, { name: string; mentions: number; chapter: number; excerpt: string }>();
  let quoted = 0;
  let unresolved = 0;
  let malformed = 0;
  for (let index = 0; index < chapters.length;) {
    const { source, section } = chapters[index];
    const text = section?.chapter.text ?? source;
    const start = section?.start ?? 0;
    let last = index;
    let through = section?.end ?? text.length;
    if (section) {
      while (chapters[last + 1]?.section?.chapter === section.chapter) through = chapters[++last].section!.end;
    }
    let chapter = index;
    try {
      for (const quote of outerQuotes(text, speakers, through)) {
        if (quote.end <= start || quote.role === NARRATOR) continue;
        quoted++;
        const name = quote.role;
        if (!name || name === UNKNOWN_SPEAKER) { unresolved++; continue; }
        while (chapter < last && quote.start >= chapters[chapter].section!.end) chapter++;
        const existing = candidates.get(name);
        if (existing) { existing.mentions++; continue; }
        const from = Math.max(0, quote.start - 36);
        const excerpt = quote.end - quote.start <= 56 ? text.slice(from, quote.end + 36)
          : text.slice(from, quote.start + 28).replace(/\p{Surrogate}$/u, '') + '…'
            + text.slice(quote.end - 16, quote.end + 36).replace(/^\p{Surrogate}/u, '');
        const context = excerpt
          .trim().replace(/[\r\n\u2028\u2029\t]+/gu, ' ').replace(/^\p{Surrogate}|\p{Surrogate}$/gu, '');
        candidates.set(name, { name, mentions: 1, chapter: first + chapter, excerpt: context });
      }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      malformed++;
    }
    index = last + 1;
  }
  return { quoted, unresolved, malformed,
    candidates: [...candidates.values()].sort((first, second) => second.mentions - first.mentions).slice(0, limit) };
}

function quotedPassage(passage: string, roles: readonly string[] | undefined, names: ReadonlyMap<string, string>,
  through = passage.length) {
  const result: { role: string; start: number; end: number }[] = [];
  const append = (role: string, start: number, end: number) => {
    if (start >= end) return;
    const previous = result.at(-1);
    if (role === NARRATOR && previous?.role === NARRATOR) previous.end = end;
    else result.push({ role, start, end });
  };
  let cursor = 0;
  let dialogue = 0;
  for (const { start, end, role } of outerQuotes(passage, quoteSpeakers(names), through)) {
    const requestedRole = roles?.[dialogue++];
    if (roles && !requestedRole) invalid(`原文引语多于填写的 ${roles.length} 个角色，请按顺序补齐 quoteRoles`);
    append(NARRATOR, cursor, start);
    append(requestedRole && names.get(requestedRole) === role ? requestedRole : role ?? requestedRole ?? UNKNOWN_SPEAKER,
      start, end);
    cursor = end;
  }
  if (roles && dialogue !== roles.length) invalid(`原文含 ${dialogue} 段外层引语，请提供相同数量的 quoteRoles`);
  append(NARRATOR, cursor, through);
  return result;
}

function appendScriptLines(lines: string[], role: string, fragment: string) {
  for (const text of fragment.split(LINE_BREAK)) if (text.trim()) lines.push(`${role}｜${text.trim()}`);
}

/** Turn exact passage boundaries into the same editable script used by the workbench. */
export function resolveNarrationInput(input: Record<string, unknown>, readUserMessage: (id?: string) => string | undefined,
  history?: NarrationSpeakerHistory) {
  if (input.autoRoles === true) {
    if (input.script !== undefined || input.turns !== undefined || input.quoteRoles !== undefined) {
      invalid('自动分角与 script、turns、quoteRoles 请选择一种');
    }
    const source = sourcePassage(input, readUserMessage);
    if (source.length > MAX_TEXT) invalid(`小说文本每次最多 ${MAX_TEXT} 字，请按章提交`);
    const known = knownSpeakerNames(input.knownRoles);
    const found = narrationSpeakerCandidates([{ title: '', source }], 1, known, input.aliases, history);
    const discovered = found.candidates.slice(0, MAX_ROLES - 2).map(({ name }) => name);
    const names = quoteSpeakerNames([...known, ...discovered], input.cast, input.aliases, history);
    const ranges = automaticQuoteRanges(source, names) ?? [{ role: UNKNOWN_SPEAKER, start: 0, end: source.length }];
    const lines: string[] = [];
    for (const { role, start, end } of ranges) appendScriptLines(lines, role, source.slice(start, end));
    return { ...input, source, script: lines.join('\n') };
  }
  return resolvePassage(input, readUserMessage, roles =>
    quoteSpeakerNames([...roles, ...knownSpeakerNames(input.knownRoles)], input.cast, input.aliases, history));
}

function resolvePassage(input: Record<string, unknown>, readUserMessage: (id?: string) => string | undefined,
  speakerNames: (roles: readonly string[]) => ReadonlyMap<string, string>) {
  const { script, sourceMessageId, sourceStart, sourceEnd, turns, quoteRoles } = input;
  if (turns === undefined && quoteRoles === undefined) {
    if (sourceMessageId !== undefined || sourceStart !== undefined || sourceEnd !== undefined) {
      invalid('使用原文定位时，请提供 turns 或 quoteRoles');
    }
    return input;
  }
  if (script !== undefined || (turns !== undefined && quoteRoles !== undefined)) {
    invalid('请在 script、turns 和 quoteRoles 中选择一种标注方式');
  }
  const marking = turns === undefined ? quoteRoles : turns;
  if (!Array.isArray(marking) || !marking.length || marking.length > 350) invalid('请提供 1–350 个角色段落');
  const passage = sourcePassage(input, readUserMessage);
  if (passage.length > MAX_TEXT) invalid(`小说文本每次最多 ${MAX_TEXT} 字，请按章提交`);

  const lines: string[] = [];
  if (quoteRoles !== undefined) {
    const roles = marking.map(role => {
      if (typeof role !== 'string') invalid('quoteRoles 中每一项须为角色名称');
      return roleName(role);
    });
    const names = speakerNames(roles);
    for (const { role, start, end } of quotedPassage(passage, roles, names)) appendScriptLines(lines, role, passage.slice(start, end));
    return { ...input, source: passage, script: lines.join('\n') };
  }
  let cursor = 0;
  for (const [index, turn] of marking.entries()) {
    const last = index === marking.length - 1;
    if (!Array.isArray(turn) || (turn.length !== 2 && !(last && turn.length === 1)) || typeof turn[0] !== 'string') {
      invalid(`第 ${index + 1} 段须为 [角色, 原文末尾标记]，最后一段可只写角色`);
    }
    const role = roleName(turn[0]);
    const stop = turn.length === 1 ? passage.length : uniqueAnchor(passage, turn[1], cursor, `第 ${index + 1} 段末尾`).end;
    const fragment = passage.slice(cursor, stop).trim();
    if (!fragment) invalid(`第 ${index + 1} 段没有原文内容`);
    appendScriptLines(lines, role, fragment);
    cursor = stop;
  }
  if (passage.slice(cursor).trim()) invalid('原文末尾仍有未标注内容，请补上最后一段');
  return { ...input, source: passage, script: lines.join('\n') };
}

export const MAX_BOOK_BATCH_CHAPTERS = 40;
export const MAX_AUTOMATIC_BOOK_CHAPTERS = 300;
export const MAX_WORKBENCH_UPLOAD_CHAPTERS = 1200;

function bookMarkings(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_BOOK_BATCH_CHAPTERS) {
    invalid(`请提供 1–${MAX_BOOK_BATCH_CHAPTERS} 章小说标注`);
  }
  return value.map((chapter, index) => {
    if (!chapter || typeof chapter !== 'object' || Array.isArray(chapter)) invalid(`第 ${index + 1} 章标注无效`);
    const { start, title, script, turns, quoteRoles } = chapter as Record<string, unknown>;
    if (!script && !turns && !quoteRoles) invalid(`第 ${index + 1} 章缺少角色标注`);
    return { start, title, script, turns, quoteRoles };
  });
}

function bookSpeakerNames(markings: ReturnType<typeof bookMarkings>, { cast, aliases, knownRoles }: Record<string, unknown>,
  history?: NarrationSpeakerHistory) {
  if (!markings.some(marking => Array.isArray(marking.quoteRoles))) return;
  const roles = new Set(knownSpeakerNames(knownRoles));
  for (const { quoteRoles, turns, script } of markings) {
    const labels: unknown[] = Array.isArray(quoteRoles) ? quoteRoles.slice(0, 350)
      : Array.isArray(turns) ? turns.slice(0, 350).map(turn => Array.isArray(turn) ? turn[0] : undefined)
      : typeof script === 'string' && script.length <= MAX_TEXT * 3
        ? script.split(LINE_BREAK).map(line => scriptLine(line)?.role) : [];
    for (const label of labels) {
      const role = typeof label === 'string' ? normalizedRoleName(label) : undefined;
      if (role) roles.add(role);
    }
  }
  return quoteSpeakerNames([...roles], cast, aliases, history);
}

function resolveBookChapter(marking: ReturnType<typeof bookMarkings>[number], source: string, defaultTitle: string,
  chapter: number, bookNames: ReadonlyMap<string, string> | undefined) {
  if (!source || source.length > MAX_TEXT) invalid(`第 ${chapter} 章需要 1–${MAX_TEXT} 字原文`);
  const { title, script, turns, quoteRoles } = marking;
  const chapterTitle = typeof title === 'string' && title.trim() ? title : defaultTitle;
  try {
    return resolvePassage({ title: chapterTitle, source, script, turns, quoteRoles }, () => undefined,
      roles => bookNames ?? quoteSpeakerNames(roles));
  } catch (error) {
    if (error instanceof HttpError) invalid(`第 ${chapter} 章：${error.message}`);
    throw error;
  }
}

function automaticQuoteRanges(text: string, names: ReadonlyMap<string, string>, through?: number) {
  try { return quotedPassage(text, undefined, names, through); }
  catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return undefined;
  }
}

function automaticallyMarkedChapters(chapters: readonly ImportedChapter[], names: ReadonlyMap<string, string>) {
  let previous: NonNullable<ImportedChapter['section']>['chapter'] | undefined;
  let ranges: ReturnType<typeof automaticQuoteRanges>;
  let cursor = 0;
  return chapters.map(({ title, source, section }, index) => {
    if (section && section.chapter !== previous) {
      previous = section.chapter;
      let through = section.end;
      for (let next = index + 1; next < chapters.length; next++) {
        const following = chapters[next].section;
        if (following?.chapter !== previous) break;
        through = following.end;
      }
      // Attribute the original chapter before slicing into the existing chapter numbers.
      ranges = automaticQuoteRanges(previous.text, names, through);
      cursor = 0;
    }
    const lines: string[] = [];
    if (section && ranges) {
      while (cursor < ranges.length && ranges[cursor].end <= section.start) cursor++;
      for (let i = cursor; i < ranges.length && ranges[i].start < section.end; i++) {
        const { role, start, end } = ranges[i];
        appendScriptLines(lines, role, section.chapter.text.slice(Math.max(start, section.start), Math.min(end, section.end)));
      }
    } else {
      // A malformed quote in the original chapter can still leave other sections readable.
      const local = automaticQuoteRanges(source, names) ?? [{ role: UNKNOWN_SPEAKER, start: 0, end: source.length }];
      for (const { role, start, end } of local) appendScriptLines(lines, role, source.slice(start, end));
    }
    return { title, source, script: lines.join('\n') };
  });
}

export function resolveAttachmentBook(input: Record<string, unknown>, chapters: readonly ImportedChapter[],
  history?: NarrationSpeakerHistory) {
  const first = input.firstChapter === undefined ? 1 : input.firstChapter;
  if (typeof first !== 'number' || !Number.isSafeInteger(first) || first < 1 || first > chapters.length) {
    invalid('章节范围超出附件目录，请重新查看章号');
  }
  if (input.autoRoles === true) {
    if (input.chapters !== undefined) invalid('自动标注与手动章节标注请选择一种');
    const names = quoteSpeakerNames(knownSpeakerNames(input.knownRoles), input.cast, input.aliases, history);
    return automaticallyMarkedChapters(chapters.slice(first - 1, first - 1 + MAX_AUTOMATIC_BOOK_CHAPTERS), names);
  }
  const markings = bookMarkings(input.chapters);
  if (first + markings.length - 1 > chapters.length) invalid('章节范围超出附件目录，请重新查看章号');
  const names = bookSpeakerNames(markings, input, history);
  return markings.map((marking, index) => {
    const chapter = chapters[first + index - 1];
    return resolveBookChapter(marking, chapter.source, chapter.title, first + index, names);
  });
}

export function resolveUploadedBook(chapters: readonly ImportedChapter[], first: number, history?: NarrationSpeakerHistory) {
  const batch = chapters.slice(first - 1, first - 1 + MAX_WORKBENCH_UPLOAD_CHAPTERS);
  const names = quoteSpeakerNames([], undefined, undefined, history);
  // Reserve two entries for narration and unattributed dialogue.
  const remaining = Math.max(0, MAX_BOOK_ROLES - 2 - new Set(names.values()).size);
  if (remaining) {
    const { candidates } = scanNarrationSpeakers(batch, first, names, MAX_BOOK_ROLES);
    const discovered = candidates.filter(({ name }) => !names.has(name)).slice(0, remaining).map(({ name }) => name);
    for (const [name, role] of quoteSpeakerNames(discovered)) names.set(name, role);
  }
  return automaticallyMarkedChapters(batch, names);
}

export function resolveNarrationBook(input: Record<string, unknown>, readUserMessage: (id?: string) => string | undefined,
  history?: NarrationSpeakerHistory) {
  const chapters = bookMarkings(input.chapters);
  const text = sourcePassage(input, readUserMessage);
  let last = 0;
  const starts = chapters.map((chapter, index) => {
    if (index === 0 && chapter.start === undefined) return 0;
    const label = `第 ${index + 1} 章开头`;
    const found = uniqueAnchor(text, chapter.start, last, label).start;
    if (index === 0 ? found !== 0 : found <= last || !/[\r\n]/u.test(text[found - 1])) {
      invalid(`${label}需要按章顺序从一行开头定位`);
    }
    last = found;
    return found;
  });
  const names = bookSpeakerNames(chapters, input, history);
  return chapters.map((marking, index) => {
    const source = text.slice(starts[index], starts[index + 1]).trim();
    return resolveBookChapter(marking, source, source.split(/\r?\n/u, 1)[0].slice(0, 120), index + 1, names);
  });
}

// Keep split chapters together so dialogue attribution can cross a section.
export async function resolveUploadInBatches(chapters: readonly ImportedChapter[], first: number,
  signal: AbortSignal, history?: NarrationSpeakerHistory) {
  const batch = chapters.slice(first - 1, first - 1 + MAX_WORKBENCH_UPLOAD_CHAPTERS);
  if (batch.length <= 24) return resolveUploadedBook(chapters, first, history);
  const groups: ImportedChapter[][] = [];
  for (let i = 0; i < batch.length;) {
    let end = Math.min(i + 24, batch.length);
    const section = batch[end - 1].section;
    if (section) while (end < batch.length && batch[end].section?.chapter === section.chapter) end++;
    groups.push(batch.slice(i, end));
    i = end;
  }
  const names = quoteSpeakerNames([], undefined, undefined, history);
  const counts = new Map<string, number>();
  let position = first;
  for (const group of groups) {
    await new Promise<void>(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    for (const { name, mentions } of scanNarrationSpeakers(group, position, names, MAX_BOOK_ROLES).candidates) {
      if (!names.has(name)) counts.set(name, (counts.get(name) ?? 0) + mentions);
    }
    position += group.length;
  }
  const remaining = Math.max(0, MAX_BOOK_ROLES - 2 - new Set(names.values()).size);
  const discovered = [...counts].sort((a, b) => b[1] - a[1]).slice(0, remaining).map(([name]) => name);
  for (const [name, role] of quoteSpeakerNames(discovered)) names.set(name, role);
  const marked: ReturnType<typeof automaticallyMarkedChapters> = [];
  for (const group of groups) {
    await new Promise<void>(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    marked.push(...automaticallyMarkedChapters(group, names));
  }
  return marked;
}

function preserveClipBoundaries(lines: readonly { role: string; text: string }[], text: string,
  cast: ReadonlyMap<string, string>, previous: NarrationRevision) {
  const oldText = previous.script.split(LINE_BREAK).map(line => scriptLine(line)?.text ?? '').join('');
  if (text !== oldText || previous.parts.some(part => typeof part?.text !== 'string')) return;
  const withoutWhitespace = (value: string) => value.replace(/\s+/gu, '');
  // Segmentation can trim spaces between sentences. Compare in reading order before reusing any boundaries.
  if (withoutWhitespace(text) !== previous.parts.map(part => withoutWhitespace(part.text)).join('')) return;
  const roles = lines.flatMap(line => Array<string>(withoutWhitespace(line.text).length).fill(line.role));
  const result: NarrationPart[] = [];
  let offset = 0;
  for (const part of previous.parts) {
    let start = 0;
    let role = roles[offset];
    for (let end = 0; end < part.text.length; end++) {
      if (/\s/u.test(part.text[end])) continue;
      const nextRole = roles[offset++];
      if (nextRole === role) continue;
      result.push({ role, voice: cast.get(role)!, text: part.text.slice(start, end).trim() });
      start = end;
      role = nextRole;
    }
    const tail = part.text.slice(start).trim();
    if (tail) result.push({ role, voice: cast.get(role)!, text: tail });
  }
  return result.length && result.length <= 350 ? result : undefined;
}

function splitNarrationLines(lines: readonly { role: string; text: string }[], cast: ReadonlyMap<string, string>,
  provider: ProviderKind, shortGsvOpening: boolean, directions?: ReturnType<typeof parseDirections>) {
  const grouped: NarrationPart[] = [];
  for (const line of lines) {
    const previous = grouped.at(-1);
    const alternate = alternateVoice(directions, line.role, line.text);
    if (!alternate && previous?.role === line.role && !alternateVoice(directions, previous.role, previous.text)
      && previous.text.length + line.text.length + 1 <= 360) {
      previous.text += '\n' + line.text;
    } else grouped.push({ text: line.text, role: line.role, voice: alternate || cast.get(line.role)! });
  }
  const opening = grouped[0].text;
  const shortOpening = provider === 'edge' || (provider === 'gsv' && shortGsvOpening)
    || (provider === 'custom' && opening.length > 34);
  const earlyPunctuation = shortOpening
    ? Array.from(opening.slice(0, 34).matchAll(/[，。！？；、!?;,]+[”’」』»"）)】\]]*/gu)).at(-1) : undefined;
  const earlyCut = earlyPunctuation ? earlyPunctuation.index + earlyPunctuation[0].length : 0;
  const firstLimit = earlyCut >= 12 ? earlyCut : 60;
  return grouped.flatMap((part, index) => splitIntoSegments(part.text, 360, index === 0 ? firstLimit : 0)
    .map(segment => ({ ...part, text: segment })));
}

export function planNarration(input: Record<string, unknown>, snapshot: Config,
  { shortGsvOpening = true, customVoices = [], previous, uploadedBook = false }: {
    shortGsvOpening?: boolean; customVoices?: readonly VoiceInfo[]; previous?: NarrationRevision; uploadedBook?: boolean;
  } = {}):
  NarrationPlan & { bookCast: Record<string, string>; directions?: ReturnType<typeof parseDirections> } {
  if (typeof input.script !== 'string' || !input.script.trim()) invalid('请提供分角色脚本，每行格式为“角色｜原文”');
  if (input.script.length > MAX_TEXT * 3) invalid(`小说文本每次最多 ${MAX_TEXT} 字，请按章提交`);
  const override = input.provider === undefined ? undefined
    : typeof input.provider === 'string' ? getProviderDescriptor(input.provider)?.id : undefined;
  if (input.provider !== undefined && !override) invalid('语音提供方无效');
  const config = { ...snapshot, provider: override ?? snapshot.provider };
  if (override && override !== snapshot.provider) config.defaultVoice = config.voiceByProvider?.[override] ?? '';
  const aliases = narrationAliases(input.aliases);
  const rawCast = stringMap(input.cast, '角色音色表');
  const requested = new Map<string, string>();
  for (const [role, voice] of rawCast) {
    const name = aliases.get(role) ?? role;
    requested.set(name, voice);
  }
  const maxRoles = uploadedBook ? MAX_UPLOAD_CHAPTER_ROLES : MAX_ROLES;
  const roleSet = new Set<string>();
  const lines = input.script.split(LINE_BREAK).flatMap((line, index) => {
    const row = parseScriptLine(line, index, aliases);
    if (!row) return [];
    roleSet.add(row.role);
    if (roleSet.size > maxRoles) invalid('第 ' + (index + 1) + ' 行的“' + row.role + '”超出上限，同时支持最多 ' + maxRoles + ' 个角色，请合并别名或分章提交');
    return [{ ...row, number: index + 1 }];
  });
  const text = lines.map(line => line.text).join('');
  if (text.length > MAX_TEXT) invalid(`小说文本每次最多 ${MAX_TEXT} 字，请按章提交`);
  if (input.source !== undefined) {
    if (typeof input.source !== 'string' || input.source.length > MAX_TEXT * 3) invalid('校对原文无效或过长，请分章提交');
    verifySource(input.source, lines);
  }
  const roles = [...roleSet];

  const { provider } = config;
  const custom = provider === 'custom' ? customVoiceOrder(text, customVoices, config.defaultVoice) : [];
  const edge = provider === 'edge' ? edgeNarrationCast(text, config.defaultVoice) : [];
  const available = provider === 'gsv' ? config.voices.map(voice => voice.name)
    : provider === 'edge' ? edge.map(([id]) => id)
      : provider === 'deepseek' ? DEEPSEEK_VOICES.map(voice => voice.id) : custom.length ? custom : [defaultVoiceFor(provider)];
  const playable = (voice: string) => voice.length <= 128 && (provider === 'gsv'
    ? available.includes(voice) : isValidVoiceId(provider, voice));
  const preferred = config.defaultVoice.trim();
  const edgeLocale = edge[0]?.[0].match(/^[^-]+-[^-]+-/u)?.[0];
  // A saved monolingual Edge voice may belong to a different language than this passage.
  const matchingDefault = !edgeLocale || preferred.startsWith(edgeLocale) || /MultilingualNeural$/u.test(preferred);
  const candidates = [...new Set((custom.length ? custom : [matchingDefault ? preferred : '', ...available]).filter(playable))];
  if (!candidates.length) invalid('请先为当前提供方配置可用的音色');
  const voiceHint = provider === 'custom' ? '。请填写兼容端支持的音色 ID'
    : '。可用音色包括 ' + candidates.slice(0, 8).join('、');
  const fallbackInput = input.fallbackVoice;
  if (fallbackInput !== undefined && (typeof fallbackInput !== 'string' || fallbackInput.length > 128)) {
    invalid('备用音色必须是长度不超过 128 的音色 ID');
  }
  const fallbackVoice = fallbackInput?.trim() || undefined;
  if (fallbackVoice && !playable(fallbackVoice)) invalid(`备用音色“${fallbackVoice}”在当前提供方不可用${voiceHint}`);
  for (const [role, voice] of requested) {
    if (!playable(voice)) invalid(`角色“${role}”的音色“${voice}”在当前提供方不可用${voiceHint}`);
  }
  const cast = new Map<string, string>();
  const used = new Set(requested.values());
  const isCharacter = (role: string) => role !== NARRATOR && !UNCERTAIN_NARRATION_ROLE.test(role);
  const usedForDialogue = new Set([...requested].filter(([role]) => isCharacter(role)).map(([, voice]) => voice));
  const usedInChapter = new Set(roles.flatMap(role => {
    const voice = requested.get(role);
    return voice === undefined ? [] : [voice];
  }));
  const unusedVoice = (choices: readonly string[], role: string) => choices.find(voice => !used.has(voice))
    // With a small voice catalogue, keep named characters distinct before separating them from the narrator.
    ?? (isCharacter(role) ? choices.find(voice => !usedForDialogue.has(voice)) : undefined)
    ?? choices.find(voice => !usedInChapter.has(voice));
  const markVoiceUsed = (role: string, voice: string) => {
    used.add(voice);
    usedInChapter.add(voice);
    if (isCharacter(role)) usedForDialogue.add(voice);
  };
  const voiceGender = new Map<string, string>(provider === 'edge' ? edge : provider === 'gsv'
    ? available.map(id => [id, explicitRoleGender(id)])
    : (provider === 'deepseek' ? DEEPSEEK_VOICES : customVoices).map(voice => [voice.id, voice.gender]));
  const matched = new Map<string, string>();
  if (!fallbackVoice) {
    for (const role of roles) {
      if (requested.has(role)) continue;
      const gender = explicitRoleGender(role);
      if (!gender) continue;
      const choices = candidates.filter(voice => voiceGender.get(voice) === gender);
      const voice = unusedVoice(choices, role) ?? choices[0];
      if (voice) {
        matched.set(role, voice);
        markVoiceUsed(role, voice);
      }
    }
  }
  let nextShared = 0;
  for (const role of roles) {
    const voice = requested.get(role) ?? fallbackVoice ?? matched.get(role)
      ?? unusedVoice(candidates, role) ?? candidates[nextShared++ % candidates.length];
    cast.set(role, voice);
    markVoiceUsed(role, voice);
  }

  const directions = parseDirections(input.directions, config, Object.fromEntries(cast));
  // A previous render may have joined a short reply to the adjacent dialogue.
  const splitSingles = Object.values(directions ?? {}).some(d => d.singleVoice);
  const parts = (previous && !splitSingles ? preserveClipBoundaries(lines, text, cast, previous) : undefined)
    ?? splitNarrationLines(lines, cast, provider, shortGsvOpening, directions);
  if (parts.length > 350) invalid('单次最多 350 个合成段，请分章或拆分较长场景');
  const sharedVoices = [...cast.values()].filter((voice, index, voices) => voices.indexOf(voice) !== index);
  return {
    config, title: typeof input.title === 'string' ? input.title.trim().slice(0, 120) || '分角色朗读' : '分角色朗读',
    ...(directions ? { directions } : {}),
    cast: Object.fromEntries(cast), bookCast: Object.fromEntries(fallbackVoice ? requested : [...requested, ...cast]),
    parts, uncertain: roles.filter(role => UNCERTAIN_NARRATION_ROLE.test(role)),
    sharedVoices: [...new Set(sharedVoices)], unmapped: roles.filter(role => !requested.has(role)), fallbackVoice,
  };
}
