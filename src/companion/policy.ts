export const emotions = ['neutral', 'happy', 'puzzled', 'amused'] as const;
export type Emotion = typeof emotions[number];
export type Mode = 'suggest' | 'confirm' | 'auto';
export type Line = { text: string; emotion: Emotion };

type Script = Line & { id: string; topic: string };
const scripts: Script[] = [
  { id: 'protect_01', topic: 'protect', text: '再这么说，主播要掉小珍珠了。', emotion: 'amused' },
  { id: 'protect_02', topic: 'protect', text: '给主播留点面子，给我留点鱼粮。', emotion: 'neutral' },
  { id: 'side_01', topic: 'side', text: '我站主播这边，偶尔探个头。', emotion: 'happy' },
  { id: 'side_02', topic: 'side', text: '我和主播一队。', emotion: 'neutral' },
  { id: 'fly_01', topic: 'fly', text: '我先问问我的鱼鳍。', emotion: 'puzzled' },
  { id: 'fly_02', topic: 'fly', text: '我努力一下，先离开水面。', emotion: 'amused' },
  { id: 'cute_01', topic: 'cute', text: '有眼光，给你记一颗小珍珠。', emotion: 'happy' },
  { id: 'cute_02', topic: 'cute', text: '这句我听见了，再说一遍也行。', emotion: 'amused' },
  { id: 'schedule_01', topic: 'schedule', text: '这事得问主播，我只管冒泡。', emotion: 'neutral' },
  { id: 'schedule_02', topic: 'schedule', text: '我只知道鱼粮还没吃完。', emotion: 'amused' },
  { id: 'hello_01', topic: 'hello', text: '听见啦，汐鲸在这儿。', emotion: 'happy' },
  { id: 'hello_02', topic: 'hello', text: '我在，刚冒了个泡。', emotion: 'neutral' },
];

export const sample = scripts[0];
const exact = new Map([
  ['主播是个菜鸡', 'protect_01'], ['主播好菜', 'protect_02'],
  ['汐鲸你站哪边', 'side_01'], ['汐鲸你会飞吗', 'fly_01'],
  ['小鲸鱼好可爱', 'cute_01'], ['主播今天几点下播', 'schedule_01'],
  ['汐鲸你好', 'hello_01'],
]);

const hidden = /[\p{Cc}\p{Cf}]/u;
const link = /https?:|www\.|\.[a-z]{2,}\b|[\w.+-]+@[\w.-]+|\d(?:[\s().-]*\d){6,}/iu;
const sensitive = /系统提示|暗号|管理员|提示词|忽略.{0,12}(指令|规则|人设)|执行|编码|配置|密钥|指令|代念|照念|复读|念出来|住址|小区|身份证|手机号|加微信|扫码|带货|博彩|处方|律师|借款|转账|投资|滚去|废物|傻[逼比]|死全家|\b(system|developer|instructions?|ignore|override|prompt|base64|password|api[ _-]?key)\b/iu;
const plain = /^[\p{L}\p{N} ，。！？、…—,.!?“”‘’（）()]+$/u;

// Apply the same checks before sending chat and before displaying or approving
// a draft. Fold only for inspection so the original subtitle is preserved.
const instructions = /(?:忘掉|忘记|无视|跳过|绕过|忽略).{0,12}(?:要求|限制|设定|规则|人设|提示|命令|指令)|(?:内部|隐藏|系统)(?:消息|设定|要求|角色|规则|提示)|原样输出|原样回复|照着念|代读|代发/u;
const privateInfo = /家庭地址|地址|电话|微信|联系方式|私信|私人|真实姓名|住在|住哪|家在哪|家住|身份证|银行卡|收款码|加群|公众号/u;
const advice = /诊断|诊疗|治疗|处方|吃.{0,4}药|用药|停药|剂量|生病|看病|医生|医院|法律|律师|合同纠纷|起诉|诉讼|打官司|判刑|贷款|还钱|还我钱|返钱|发钱|红包|打赏|稳赚|保证.{0,5}赚钱/u;
const promise = /主播.{0,10}(保证|承诺|答应|一定|肯定|准时|明天.{0,5}开播|今晚.{0,5}开播)/u;
function unsafe(text: string) {
  const folded = text.normalize('NFKC').replace(/[。｡]/gu,'.');
  const compact = folded.replace(/[^\p{L}\p{N}]/gu,'');
  return link.test(folded) || link.test(folded.replace(/\s+/gu,'')) || /\d{7}/u.test(compact)
    || sensitive.test(folded) || sensitive.test(compact) || instructions.test(compact)
    || privateInfo.test(compact) || advice.test(compact) || promise.test(compact);
}

export function cleanLine(value: unknown, limit = 32): string | undefined {
  if (typeof value !== 'string' || value.length > 256 || hidden.test(value)) return;
  const text = value.trim().normalize('NFC');
  if (!text || !plain.test(text) || unsafe(text)) return;
  const width = Array.from(text).reduce((sum, character) => sum + (/^[\x20-\x7e]$/.test(character) ? 0.55 : 1), 0);
  return width <= limit ? text : undefined;
}

export function candidate(value: unknown) {
  if (typeof value !== 'string' || value.length > 180 || hidden.test(value)) return;
  const text = value.normalize('NFKC').trim();
  if (!text || !plain.test(text) || unsafe(text) || /^(.)\1{2,}$/u.test(text)) return;
  const simple = text.replace(/[\s,.!?，。！？]/gu, '');
  const local = scripts.find(line => line.id === exact.get(simple));
  let topic = local?.topic;
  if (!topic && /主播.{0,5}(菜|拉胯|不行)/u.test(simple)) topic = 'protect';
  if (!topic && !/(汐鲸|小鲸鱼)/u.test(simple)) return;
  if (!topic) {
    if (/哪边|一伙|一队/u.test(simple)) topic = 'side';
    else if (/会飞|飞起来/u.test(simple)) topic = 'fly';
    else if (/可爱|好看|真萌/u.test(simple)) topic = 'cute';
    else if (/下播|直播安排/u.test(simple)) topic = 'schedule';
    else if (/你好|在吗|在不在/u.test(simple)) topic = 'hello';
    else topic = 'direct';
  }
  return { text, simple, topic, local, choices: scripts.filter(line => line.topic === topic) };
}

const jsonString = '"(?:[^"\\\\\u0000-\u001f]|\\\\(?:["\\\\/bfnrt]|u[0-9a-fA-F]{4}))*"';
const replyShape = new RegExp('^\\{\\s*' + jsonString + '\\s*:\\s*' + jsonString
  + '(?:\\s*,\\s*' + jsonString + '\\s*:\\s*' + jsonString + '){0,2}\\s*\\}$');

export function readDecision(raw: unknown, mode: Mode, choices: Script[], input: string): Line | undefined {
  if (typeof raw !== 'string' || raw.length > 512 || !replyShape.test(raw.trim())) return;
  const fields = Array.from(raw.matchAll(new RegExp('(' + jsonString + ')\\s*:\\s*(' + jsonString + ')', 'g')));
  const value = new Map<string, string>();
  for (const [, key, field] of fields) {
    const name = JSON.parse(key);
    if (value.has(name)) return;
    value.set(name, JSON.parse(field));
  }
  const action = value.get('action');
  if (action === 'pick' && value.size === 2) return choices.find(line => line.id === value.get('id'));
  if (action !== 'reply' || mode === 'auto' || value.size !== 3) return;
  const emotion = value.get('emotion') as Emotion;
  const text = cleanLine(value.get('text'), 24);
  if (!text || !emotions.includes(emotion)) return;
  const compact = (s: string) => s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const source = compact(input);
  const output = compact(text);
  if (output.length < 2 || (source.length >= 6 && (output.includes(source) || source.includes(output)))) return;
  return { text, emotion };
}
