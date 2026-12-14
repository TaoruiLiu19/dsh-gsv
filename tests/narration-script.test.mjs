import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotConfig } from '../lib/config.js';
import { parseNovelAttachment } from '../lib/narration-import.js';
import {
  narrationDialogueContext, narrationLineAt, needsNarrationVoices, planNarration,
  resolveAttachmentBook, resolveNarrationInput, resolveUploadedBook,
} from '../lib/narration-plan.js';

const edge = snapshotConfig({ provider: 'edge' });
const custom = snapshotConfig({ provider: 'custom' });

test('脚本和试听使用相同的中英文标记、别名和换行，台词内的竖线不改变角色', () => {
  const script = ' Narrator | 那天。\r\n\r\n【老张】 你好｜船长。\r[Ben] Hi | there.\u2028张三｜走吧！\u2029旁白 | 雨停了。';
  const aliases = { ' 老张 ': ' 张三 ' };
  const cast = { 旁白: 'a', 张三: 'b', Ben: 'c' };
  const plan = planNarration({ script, aliases, cast }, custom);
  assert.deepEqual(plan.cast, cast);
  assert.deepEqual(plan.parts.map(({ role, text }) => [role, text]), [
    ['旁白', '那天。'], ['张三', '你好｜船长。'], ['Ben', 'Hi | there.'], ['张三', '走吧！'], ['旁白', '雨停了。'],
  ]);
  assert.deepEqual(narrationLineAt(script, 3, aliases), { role: '张三', text: '你好｜船长。' });
  assert.deepEqual(narrationLineAt(script, 4, aliases), { role: 'Ben', text: 'Hi | there.' });
  assert.deepEqual(narrationLineAt(script, 6, aliases), { role: '旁白', text: '雨停了。' });
  assert.equal(needsNarrationVoices(script, cast, aliases), false);
  assert.equal(needsNarrationVoices(script, { 旁白: 'a', 张三: 'b' }, aliases), true);
  assert.deepEqual(narrationLineAt('[A]｜B｜C | D', 1, {}), { role: '[A]', text: 'B｜C | D' });
});

test('脚本校对报出原始行号，区分角色、台词、别名和正文错误', () => {
  const input = { script: '旁白｜灯亮了。\n\n小林｜走吧。' };
  const invalid = (overrides, pattern) => assert.throws(() => planNarration({ ...input, ...overrides }, edge),
    error => error.status === 400 && pattern.test(error.message));
  invalid({ script: '\n\n【小林】  ' }, /第 3 行.*台词为空/u);
  invalid({ script: '\r\n[  ] Hello' }, /第 2 行.*角色名称/u);
  invalid({ script: '甲｜好。\n' + 'a'.repeat(33) + ' | hi' }, /第 2 行.*角色名称/u);
  invalid({ script: '\u2028小林走吧。' }, /第 2 行需要/u);
  invalid({ aliases: { 小林: '林乔|台词' } }, /分隔符/u);
  invalid({ aliases: { 小林: '林乔', 林乔: '小林' } }, /小林.*直接指向.*林乔/u);
  invalid({ source: '灯亮了。别走。' }, /第 3 行与原文不一致/u);
  invalid({ source: '灯亮了。走吧。雨停了。' }, /第 3 行之后遗漏/u);
  invalid({ script: '\n' + Array.from({ length: 21 }, (_, i) => 'R' + i + '|Hi').join('\n') }, /第 22 行.*R20.*20 个角色/u);
});

test('中英文剧本在跨章识别和改角时复用同一套角色和片段边界', () => {
  const script = 'Ada | Stay.\n【Ada】Wait.\n[Ben] I will.';
  const old = planNarration({ script }, edge);
  const revision = planNarration({ script: script.replace('【Ada】', 'Ben｜') }, edge,
    { previous: { script, parts: old.parts } });
  assert.deepEqual(revision.parts.map(({ role, text }) => [role, text]), [
    ['Ada', 'Stay.'], ['Ben', 'Wait.'], ['Ben', 'I will.'],
  ]);
  const chapters = resolveAttachmentBook({ chapters: [{ script }, { quoteRoles: ['待确认'] }] },
    [{ title: 'Intro', source: 'Stay. Wait. I will.' }, { title: 'End', source: 'Ada asked Ben, “Ready?”' }]);
  assert.match(chapters[1].script, /\nAda｜“Ready\?”$/u);
});

test('英文定向发言不把听者当作说话人，弯单引号兼容缩写、所有格和中途插话', () => {
  const source = 'The sailors’ boat is here. Jo said to Ben, ‘I’m ready.’\n'
    + '‘It’s late,’ Ben told Jo, ‘but we’ll go.’\n‘Don’t go,’ she said to Ben.';
  const aliases = { Jo: 'Ada' };
  const roles = narrationDialogueContext(source, ['Ada', 'Ben'], aliases);
  assert.deepEqual(roles.map(({ role }) => role), ['Ada', 'Ben', 'Ben', undefined]);
  const input = resolveNarrationInput({ source, aliases, autoRoles: true }, () => undefined);
  const result = planNarration(input, edge);
  assert.deepEqual(result.parts.filter(row => row.role !== '旁白').map(row => row.role), ['Ada', 'Ben', 'Ben', '待确认']);
  assert.deepEqual(result.sharedVoices, []);
  assert.equal(narrationDialogueContext('I’m reading the students’ notes.'), undefined);
  assert.equal(narrationDialogueContext('‘Is it time?’ Alice asked Bob.', ['Bob'])[0].role, undefined);
  assert.equal(narrationDialogueContext('D’Artagnan asked him, ‘Shall we?’', ['D’Artagnan'])[0].role, 'D’Artagnan');
  const previous = { roles: ['Ada'], aliases: { ' Jo ': ' Ada ' } };
  const [line] = narrationDialogueContext('‘That’s my parents’ house,’ Jo explained.', [], undefined, previous);
  assert.equal(line.text, '‘That’s my parents’ house,’');
  assert.equal(line.role, 'Ada');
});

test('弯单引号内的章节名保持在原章，导入和自动分角的边界一致', () => {
  const text = 'Chapter I\nAlice said, ‘I’m reading\nChapter II\nbefore supper.’\nChapter III\nThe end.';
  const chapters = parseNovelAttachment('book.txt', Buffer.from(text));
  assert.deepEqual(chapters.map(chapter => chapter.title), ['Chapter I', 'Chapter III']);
  const [first] = resolveUploadedBook(chapters, 1);
  assert.match(first.script, /Alice｜‘I’m reading\nAlice｜Chapter II\nAlice｜before supper.’/u);
  assert.doesNotThrow(() => planNarration(first, edge));
});

test('英语三人对白与旁白使用四种同地区的 Edge 音色，保留显式配音', () => {
  const script = 'Narrator | Morning.\n[A] Hi.\n[B] Hello!\n[C] Good day!';
  for (const defaultVoice of ['en-GB-SoniaNeural', 'en-US-JennyNeural']) {
    const config = snapshotConfig({ provider: 'edge', defaultVoice });
    const plan = planNarration({ script }, config);
    assert.equal(plan.cast.旁白, defaultVoice);
    assert.equal(new Set(Object.values(plan.cast)).size, 4);
    assert.ok(Object.values(plan.cast).every(voice => voice.startsWith(defaultVoice.slice(0, 6))));
    assert.equal(planNarration({ script, cast: { A: defaultVoice } }, config).cast.A, defaultVoice);
  }
});
