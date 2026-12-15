import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, utimes, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { edgeNarrationCuts } from '../lib/edge-narration-audio.js';
import { NovelAttachments, parseNovelAttachment } from '../lib/narration-import.js';
import { NarrationM4bExports, prepareM4bBook } from '../lib/narration-m4b.js';
import { masterNarrationPcm } from '../lib/narration-pcm.js';
import { MAX_AUTOMATIC_BOOK_CHAPTERS, MAX_WORKBENCH_UPLOAD_CHAPTERS, narrationDialogueContext, narrationSpeakerCandidates, planNarration,
  resolveAttachmentBook, resolveNarrationBook, resolveNarrationInput, resolveUploadedBook } from '../lib/narration-plan.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { CustomSpeechProvider } from '../lib/providers/custom.js';
import { buildWav16, parseWav } from '../lib/providers/deepseek.js';
import { TTSService } from '../lib/tts.service.js';
import { epub2Fixture, epub3Fixture, epubTestJpeg, epubTestPng, zipFixture } from './fixtures/epub.mjs';
import { seedLongWavBook } from './fixtures/long-wav.mjs';

const fixture = '旁白｜雨停了。\n阿青｜走吧。\n老青｜我来带路。\n小李｜等一下。';

function workbenchBookRoutes(services) {
  const routes = new Map();
  registerPlaybackRoutes({ effect() {}, on() {}, connection: { fetch: {
    register(route) { routes.set(route.path, route); },
  } } }, services);
  const root = 'http://localhost/api/dsh-gsv-tts/narration/book/';
  return {
    upload(body, from, contentLength) {
      const url = new URL('upload', root);
      url.search = new URLSearchParams({ name: '河边.txt', ...(from ? { from } : {}) });
      const route = routes.get(url.pathname);
      assert.equal(route.requestBody, 'streaming');
      return route.fetch(new Request(url, {
        method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream',
          ...(contentLength ? { 'Content-Length': String(contentLength) } : {}) },
      }));
    },
    retry(id) {
      const url = new URL('retry', root);
      return routes.get(url.pathname).fetch(new Request(url, {
        method: 'POST', body: JSON.stringify({ id }), headers: { 'Content-Type': 'application/json' },
      }));
    },
  };
}

test('工作台一次上传超过 300 章，重启后按原顺序继续未完成章节', { timeout: 40_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'narration-upload-long-'));
  const audio = new AudioStore(undefined, 'narration-upload-long', home);
  const config = () => snapshotConfig({ provider: 'deepseek' });
  const count = MAX_AUTOMATIC_BOOK_CHAPTERS + 21;
  const lines = Array.from({ length: count }, (_, i) => `灯塔编号${i + 1}。`);
  const source = lines.map((line, i) => `第${i + 1}章 河边\n${line}`).join('\n\n');
  const expected = lines.map((line, i) => `第${i + 1}章 河边 ${line}`);
  const requests = [];
  let stop = true;
  const deepseek = { async *stream(text, _voice, signal) {
    requests.push(text);
    if (stop && text === expected[1]) await delay(90000, undefined, { signal });
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.alloc(4800, 3) };
  } };
  const tts = new TTSService(config, audio, { deepseek });
  let narration = new NarrationTasks(config, tts, audio);
  try {
    const upload = await workbenchBookRoutes({ config, tts, audio, narration }).upload(source);
    assert.equal(upload.status, 202, await upload.clone().text());
    const initial = await upload.json();
    assert.equal(initial.chapterCount, count);
    assert.equal(initial.remainingUploadChapters, 0);
    const deadline = AbortSignal.timeout(30000);
    while (requests.length < 2) await delay(10, undefined, { signal: deadline });
    assert.deepEqual(requests, expected.slice(0, 2));
    const before = narration.status(initial.id).chapters;
    assert.equal(before[0].status, 'complete');
    assert.equal(before.at(-1).status, 'queued');
    await narration.dispose();

    stop = false;
    narration = new NarrationTasks(config, tts, audio);
    const restored = narration.status(initial.id).chapters;
    assert.equal(restored.length, count);
    assert.equal(restored[0].status, 'complete');
    assert.equal(restored.at(-1).status, 'failed');
    const retry = await workbenchBookRoutes({ config, tts, audio, narration }).retry(initial.id);
    assert.equal(retry.status, 202, await retry.clone().text());
    assert.equal((await retry.json()).chapterCount, count - 1);
    let chapters = narration.status(initial.id).chapters;
    while (chapters.at(-1).status !== 'complete') {
      await delay(25, undefined, { signal: deadline });
      chapters = narration.status(initial.id).chapters;
      assert.ok(!chapters.some(chapter => chapter.status === 'failed' || chapter.status === 'cancelled'));
    }
    assert.deepEqual(chapters.map(chapter => chapter.status), Array(count).fill('complete'));
    assert.equal(chapters[0].id, before[0].id);
    assert.deepEqual(requests, [...expected.slice(0, 2), ...expected.slice(1)]);
    assert.equal((await narration.exportBook(initial.id, deadline)).chapters, count);
  } finally {
    await narration.dispose();
    audio.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test('工作台大文件续导校验原文件，重启后保留剩余章数', { timeout: 25_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'narration-upload-resume-'));
  const audio = new AudioStore(undefined, 'narration-upload-resume', home);
  const config = () => snapshotConfig({ provider: 'deepseek' });
  const deepseek = { async *stream(_text, _voice, signal) { await delay(90000, undefined, { signal }); } };
  const tts = new TTSService(config, audio, { deepseek });
  let narration = new NarrationTasks(config, tts, audio);
  const chapterCount = MAX_WORKBENCH_UPLOAD_CHAPTERS + 1;
  const source = Array.from({ length: chapterCount }, (_, i) => `第${i + 1}章 河边\n林乔说：“把灯提起来。”`).join('\n\n');
  try {
    const workbench = workbenchBookRoutes({ config, tts, audio, narration });
    assert.equal((await workbench.upload('只需验证大小限制', undefined, 8 * 1024 * 1024 + 1)).status, 413);
    const initial = await workbench.upload(source);
    assert.equal(initial.status, 202, await initial.clone().text());
    const result = await initial.json();
    assert.equal(result.chapterCount, MAX_WORKBENCH_UPLOAD_CHAPTERS);
    assert.equal(result.remainingUploadChapters, 1);
    assert.equal(narration.status(result.id).cast.林乔, 'tide');
    await assert.rejects(narration.exportBook(result.id, AbortSignal.timeout(3000)), /还有章节未导入/u);
    await narration.dispose();
    narration = new NarrationTasks(config, tts, audio);
    assert.equal(narration.status(result.id).remainingUploadChapters, 1);
    const restored = workbenchBookRoutes({ config, tts, audio, narration });
    assert.equal((await restored.upload(source + '另一份正文。', result.id)).status, 409);
    const resume = await restored.upload(source, result.id);
    assert.equal(resume.status, 202, await resume.clone().text());
    const last = await resume.json();
    assert.equal(last.book, result.book);
    assert.equal(last.chapter, chapterCount);
    assert.equal(last.remainingUploadChapters, 0);
    assert.equal(narration.status(last.id).cast.林乔, 'tide');
    assert.equal((await restored.upload(source, last.id)).status, 409);
  } finally {
    await narration.dispose();
    audio.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test('工作台整书识别后出场人物，并在同章分配不同音色', async () => {
  const home = await mkdtemp(join(tmpdir(), 'narration-book-cast-'));
  const audio = new AudioStore(undefined, 'narration-book-cast', home);
  const config = () => snapshotConfig({ provider: 'deepseek' });
  const deepseek = { async *stream(_text, _voice, signal) { await delay(90000, undefined, { signal }); } };
  const tts = new TTSService(config, audio, { deepseek });
  const narration = new NarrationTasks(config, tts, audio);
  const names = [...'乔川晴曦明洋宇云溪忆杉楠芸晓晴欢航舟恒温朗洛言辰礼景'].map((name, i) =>
    (i < 12 ? '林' : '陆') + name);
  const passages = names.map(name => name + '说：“带好随身的信。”');
  const source = [...passages, passages.at(-1) + '\n“没听清是谁在说话。”', passages.join('\n')]
    .map((passage, i) => `第${i + 1}章 河边\n${passage}`).join('\n\n');
  try {
    const response = await workbenchBookRoutes({ config, tts, audio, narration }).upload(source);
    assert.equal(response.status, 202, await response.clone().text());
    const book = await response.json();
    const chapters = narration.status(book.id).chapters;
    assert.equal(chapters.length, names.length + 2);
    const firstNamed = narration.status(chapters[0].id).cast[names[0]];
    const secondNamed = narration.status(chapters[1].id).cast[names[1]];
    assert.notEqual(firstNamed, secondNamed, '两种音色优先用于区分两位明确角色');
    for (const [i, name] of names.entries()) {
      const chapter = narration.status(chapters[i].id);
      assert.ok(chapter.cast[name], `第 ${i + 1} 章缺少角色 ${name}`);
      if (i >= 2) assert.notEqual(chapter.cast[name], chapter.cast.旁白);
    }
    const lastName = names.at(-1);
    const previous = narration.status(chapters.at(-3).id);
    const repeated = narration.status(chapters.at(-2).id);
    assert.equal(repeated.cast[lastName], previous.cast[lastName]);
    assert.deepEqual(repeated.uncertain, ['待确认']);
    const reunion = narration.status(chapters.at(-1).id);
    assert.deepEqual(Object.keys(reunion.cast), ['旁白', ...names]);
    assert.equal(reunion.cast[lastName], previous.cast[lastName]);
  } finally {
    await narration.dispose();
    audio.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test('自定义目录自动配音优先匹配正文语言和明确标出的男女声，手动指定优先', () => {
  const voice = (id, gender, locale) => ({ id, name: id, gender, locale });
  const config = snapshotConfig({ provider: 'custom', defaultVoice: 'english-female' });
  const customVoices = [
    voice('english-female', 'Female', 'en-US'), voice('zh-female', 'Female', 'zh-CN'), voice('zh-male', 'Male', 'zh-CN'),
  ];
  const script = '男生｜我来开门。\n女生｜我先看看。';
  const automatic = planNarration({ script }, config, { customVoices });
  assert.deepEqual(automatic.cast, { 男生: 'zh-male', 女生: 'zh-female' });
  assert.deepEqual(planNarration({ script, cast: { 男生: 'manual' } }, config, { customVoices }).cast,
    { 男生: 'manual', 女生: 'zh-female' });
});

test('Edge 小说自动配音选用与正文语言匹配的默认音色，保留手动指定', () => {
  const voice = 'en-US-JennyNeural';
  const config = snapshotConfig({ provider: 'edge', defaultVoice: voice });
  const chinese = { script: '旁白｜雨停了。\n甲｜走吧。' };
  assert.equal(planNarration(chinese, config).cast.旁白, 'zh-CN-YunyangNeural');
  assert.equal(planNarration({ ...chinese, cast: { 旁白: voice } }, config).cast.旁白, voice);
  assert.equal(planNarration({ script: '旁白｜The rain stopped.\n甲｜Let’s go.' }, config).cast.旁白, voice);
  const bilingual = snapshotConfig({ provider: 'edge', defaultVoice: 'en-US-EmmaMultilingualNeural' });
  assert.equal(planNarration(chinese, bilingual).cast.旁白, bilingual.defaultVoice);
});

test('Edge、DeepSeek 和明确标注的 GSV 预设优先给指定角色保留对应男女声', () => {
  const script = '旁白｜窗外安静了。\n林乔（女）｜我带着灯。\n陆川（男声）｜我先开门。';
  const edge = snapshotConfig({ provider: 'edge', defaultVoice: 'zh-CN-XiaoxiaoNeural' });
  assert.deepEqual(planNarration({ script }, edge).cast, {
    旁白: 'zh-CN-YunxiNeural', '林乔（女）': 'zh-CN-XiaoxiaoNeural', '陆川（男声）': 'zh-CN-YunyangNeural',
  });
  const english = snapshotConfig({ provider: 'edge', defaultVoice: 'en-GB-SoniaNeural' });
  const labelled = planNarration({ script: 'Irene (female)｜I have a lamp.\nSimon [male]｜I will open the door.' }, english);
  assert.deepEqual(labelled.cast, { 'Irene (female)': 'en-GB-SoniaNeural', 'Simon [male]': 'en-GB-RyanNeural' });
  const deepseek = snapshotConfig({ provider: 'deepseek' });
  assert.deepEqual(planNarration({ script }, deepseek).cast, {
    旁白: 'stella', '林乔（女）': 'stella', '陆川（男声）': 'tide',
  });
  const local = snapshotConfig({ provider: 'gsv', voices: [{ name: '预设甲（男）' }, { name: '预设乙（女声）' }, { name: '叙述' }] });
  assert.deepEqual(planNarration({ script }, local).cast, {
    旁白: '叙述', '林乔（女）': '预设乙（女声）', '陆川（男声）': '预设甲（男）',
  });
  assert.equal(planNarration({ script, fallbackVoice: 'tide', cast: { '陆川（男声）': 'stella' } }, deepseek)
    .cast['陆川（男声）'], 'stella');
});

test('小说模式从消息范围取原文，保留中文引语和英文词间空格', () => {
  const prompt = '读下面的小说。\n\n幕布升起来。林乔说：“I’m now here. Please wait.”\n陆川回头：“等一下。”\n\n用两种音色。';
  let requestedId;
  const input = resolveNarrationInput({
    sourceMessageId: 'current-user-message',
    sourceStart: '幕布升起来。',
    sourceEnd: '等一下。”',
    turns: [['旁白', '林乔说：'], ['林乔', 'wait.”'], ['旁白', '陆川回头：'], ['陆川']],
  }, id => { requestedId = id; return prompt; });
  assert.equal(requestedId, 'current-user-message');
  assert.equal(input.source, '幕布升起来。林乔说：“I’m now here. Please wait.”\n陆川回头：“等一下。”');
  assert.equal(input.script, '旁白｜幕布升起来。林乔说：\n林乔｜“I’m now here. Please wait.”\n旁白｜陆川回头：\n陆川｜“等一下。”');
  const plan = planNarration(input, snapshotConfig({ provider: 'edge' }));
  assert.deepEqual(plan.parts.map(part => part.role), ['旁白', '林乔', '旁白', '陆川']);
  assert.equal(plan.parts[1].text, '“I’m now here. Please wait.”');
});

test('改角时只拆开确实改变归属的旧片段，并保留邻段与词间空格', () => {
  const config = snapshotConfig({ provider: 'custom' });
  const cast = { 旁白: 'narrator', 甲: 'first', 乙: 'second' };
  const script = '旁白｜灯亮了。\n甲｜Mr. Li is waiting.\n甲｜我去开门。\n乙｜请稍等。';
  const old = planNarration({ script, cast }, config);
  assert.deepEqual(old.parts.map(part => part.text), ['灯亮了。', 'Mr. Li is waiting.\n我去开门。', '请稍等。']);
  const edit = script.replace('甲｜我去开门。', '乙｜我去开门。');
  const revision = planNarration({ script: edit, cast }, config, { previous: { script, parts: old.parts } });
  assert.deepEqual(revision.parts.map(({ role, text }) => [role, text]), [
    ['旁白', '灯亮了。'], ['甲', 'Mr. Li is waiting.'], ['乙', '我去开门。'], ['乙', '请稍等。'],
  ]);
  const changedText = edit.replace('开门', '开窗');
  const newContent = planNarration({ script: changedText, cast }, config, { previous: { script, parts: old.parts } });
  assert.deepEqual(newContent.parts.map(part => part.text), ['灯亮了。', 'Mr. Li is waiting.', '我去开窗。\n请稍等。']);
});

test('小说原文定位拒绝重复标记、漏标末尾和丢失消息', () => {
  const noLookup = () => assert.fail('An explicit source must not read chat history');
  assert.throws(() => resolveNarrationInput({ source: '说吧。等一下。说吧。', turns: [['甲', '说吧。'], ['乙']] }, noLookup), /重复/u);
  assert.throws(() => resolveNarrationInput({ source: '先走。后面有人。', turns: [['甲', '先走。']] }, noLookup), /未标注/u);
  assert.throws(() => resolveNarrationInput({ source: '先走。后面有人。', turns: [['甲', '我先走。'], ['乙']] }, noLookup), /找不到/u);
  assert.throws(() => resolveNarrationInput({ turns: [['旁白']], sourceStart: '开头', sourceEnd: '末尾' }, () => undefined), /找不到指定的原文/u);
  assert.throws(() => resolveNarrationInput({ turns: [['旁白']] }, () => '一段小说'), /需要用 sourceStart 和 sourceEnd/u);
  const explicit = resolveNarrationInput({ source: '有人来啦。\n下雨了。', turns: [['旁白']] }, noLookup);
  assert.equal(explicit.script, '旁白｜有人来啦。\n旁白｜下雨了。');
});

test('小说引语顺序标注保留原文与嵌套引号，支持书名归旁白', () => {
  const source = '他合上「夜航」。\n阿青说：「别跟着喊『回来』。」小林答："知道了。"天亮了。';
  const input = resolveNarrationInput({ source, quoteRoles: ['旁白', '阿青', '小林'] },
    () => assert.fail('An explicit source must not read chat history'));
  assert.equal(input.source, source);
  assert.equal(input.script, ['旁白｜他合上「夜航」。', '旁白｜阿青说：',
    '阿青｜「别跟着喊『回来』。」', '旁白｜小林答：', '小林｜"知道了。"', '旁白｜天亮了。'].join('\n'));
  const plan = planNarration(input, snapshotConfig({ provider: 'edge' }));
  assert.deepEqual(plan.parts.filter(part => part.role !== '旁白').map(part => part.role), ['阿青', '小林']);
});

test('小说引语校验拒绝错配、空引语与混用输入方式', () => {
  const noLookup = () => assert.fail('An explicit source must not read chat history');
  assert.throws(() => resolveNarrationInput({ source: '“走了。”她说：“等等！”', quoteRoles: ['甲'] }, noLookup), /多于填写/u);
  assert.throws(() => resolveNarrationInput({ source: '“走了。”', quoteRoles: ['甲', '乙'] }, noLookup), /相同数量/u);
  assert.throws(() => resolveNarrationInput({ source: '“走了。』', quoteRoles: ['甲'] }, noLookup), /未能成对/u);
  assert.throws(() => resolveNarrationInput({ source: '“走了。', quoteRoles: ['甲'] }, noLookup), /未能成对/u);
  assert.throws(() => resolveNarrationInput({ source: '说：“ ”', quoteRoles: ['甲'] }, noLookup), /空引语/u);
  assert.throws(() => resolveNarrationInput({ source: '“走了。”', quoteRoles: [42] }, noLookup), /角色名称/u);
  assert.throws(() => resolveNarrationInput({ source: '“走了。”', quoteRoles: ['甲'], turns: [['甲']] }, noLookup), /选择一种/u);
});

test('小说引语将明确的门牌文字放进旁白，并标记明确未知的声音', () => {
  const source = '门牌上写着“西仓”。不知是谁轻声说：“有人在里面。”林乔在门牌下喊：“先别开门。”';
  const input = resolveNarrationInput({ source, quoteRoles: ['林乔', '林乔', '林乔'] }, () => undefined);
  assert.equal(input.source, source);
  assert.equal(input.script, ['旁白｜门牌上写着“西仓”。不知是谁轻声说：',
    '待确认｜“有人在里面。”', '旁白｜林乔在门牌下喊：', '林乔｜“先别开门。”'].join('\n'));
  assert.deepEqual(planNarration(input, snapshotConfig({ provider: 'edge' })).uncertain, ['待确认']);
  assert.equal(resolveNarrationInput({ source, script: input.script.replace('待确认｜', '林乔｜') }, () => undefined).script,
    input.script.replace('待确认｜', '林乔｜'));
});

test('整书原文从会话一次取字，按唯一行首切章且不遗漏章间内容', () => {
  const source = '读下面这本书。\n第一章 草地\n小河说：“过来。”\n风吹过草地。\n第二章 桥边\n天亮了。\n请给我作品链接。';
  let reads = 0;
  const input = { sourceMessageId: 'message-from-this-chat', sourceStart: '第一章 草地', sourceEnd: '天亮了。',
    chapters: [{ quoteRoles: ['小河'] }, { start: '第二章 桥边', turns: [['旁白']] }] };
  const chapters = resolveNarrationBook(input, id => { reads++; assert.equal(id, 'message-from-this-chat'); return source; });
  assert.equal(reads, 1);
  assert.deepEqual(chapters.map(chapter => chapter.title), ['第一章 草地', '第二章 桥边']);
  assert.equal(chapters[0].source, '第一章 草地\n小河说：“过来。”\n风吹过草地。');
  assert.equal(chapters[1].source, '第二章 桥边\n天亮了。');
  assert.throws(() => resolveNarrationBook({ ...input, chapters: [input.chapters[0], { start: '桥边', turns: [['旁白']] }] },
    () => source), /行开头/u);
  assert.throws(() => resolveNarrationBook({ ...input, chapters: [input.chapters[0], { start: '第二章 桥边', quoteRoles: ['小河'] }] },
    () => source), /第 2 章/u);
});

test('整份附件按明确说话提示快速分角，保留所有正文并标记无法确定的引语', () => {
  const chapters = [
    { title: '窗边', source: '小乔说：“等雨停。”\n“我先走。”\n招牌上写着“码头”。' },
    { title: '门外', source: 'Alice said, “Wait,” and stepped back.\n“I can stay,” replied Ben.' },
    { title: '旧纸', source: '小乔说：“这句少了右引号。\n原文也要留下。' },
    { title: '收尾', source: '船已经到了。' },
  ];
  const settings = { autoRoles: true, knownRoles: ['Alice', 'Ben'], aliases: { 小乔: '林乔' } };
  const plans = resolveAttachmentBook(settings, chapters);
  assert.deepEqual(plans.map(chapter => chapter.source), chapters.map(chapter => chapter.source));
  assert.match(plans[0].script, /林乔｜“等雨停。”\n待确认｜“我先走。”\n旁白｜招牌上写着“码头”。/u);
  assert.match(plans[1].script, /Alice｜“Wait,”/u);
  assert.match(plans[1].script, /Ben｜“I can stay,”/u);
  assert.equal(plans[2].script, '待确认｜小乔说：“这句少了右引号。\n待确认｜原文也要留下。');
  assert.equal(plans[3].script, '旁白｜船已经到了。');
  const config = snapshotConfig({ provider: 'edge' });
  for (const chapter of plans) assert.ok(planNarration(chapter, config).parts.length);
  assert.throws(() => resolveAttachmentBook({ ...settings, chapters: [{ quoteRoles: ['林乔'] }] }, chapters),
    /自动标注与手动章节标注/u);
  const long = Array.from({ length: MAX_AUTOMATIC_BOOK_CHAPTERS + 2 }, (_, n) => ({ title: String(n + 1), source: '还在下雨。' }));
  assert.equal(resolveAttachmentBook(settings, long).length, MAX_AUTOMATIC_BOOK_CHAPTERS);
  assert.deepEqual(resolveAttachmentBook({ ...settings, firstChapter: MAX_AUTOMATIC_BOOK_CHAPTERS + 1 }, long)
    .map(chapter => chapter.title), long.slice(-2).map(chapter => chapter.title));
});

test('未提供角色名单时只推荐有原文说话提示的候选，保留疑问与中英文证据', () => {
  const chapters = [
    { title: '窗边', source: '林乔低声说：“开灯。”\n“现在走吗？”陆川问。\n他轻声说：“再等等。”\n招牌上写着“码头”。\n“这一声是谁？”\n“听见了吗？”低声问。' },
    { title: '门外', source: '小乔说：“去吧。”\nAlice said, “Careful.”\n“' + 'Very long line. '.repeat(15) + '” replied Ben.\nSomeone said, “Wait.”' },
    { title: '残页', source: '“缺少闭合符号。' },
  ];
  const found = narrationSpeakerCandidates(chapters, 4, undefined, { 小乔: '林乔' });
  assert.deepEqual(found.candidates.map(({ name, mentions, chapter }) => [name, mentions, chapter]),
    [['林乔', 2, 4], ['陆川', 1, 4], ['Alice', 1, 5], ['Ben', 1, 5]]);
  assert.equal(found.quoted, 9);
  assert.equal(found.unresolved, 4);
  assert.equal(found.malformed, 1);
  assert.match(found.candidates[0].excerpt, /林乔低声说/u);
  assert.match(found.candidates.at(-1).excerpt, /….*replied Ben/u);
  const plans = resolveAttachmentBook({ autoRoles: true, knownRoles: found.candidates.map(({ name }) => name), aliases: { 小乔: '林乔' } }, chapters);
  assert.match(plans[0].script, /待确认｜“再等等。”/u);
  assert.match(plans[1].script, /Ben｜“Very long line/u);

  const split = parseNovelAttachment('长对白.txt', Buffer.from('陆川说：“晚安。”\n'.repeat(79)
    + '“我先去，”小乔说，“你等我。”\n远处传来了铃声。'));
  const [lateSpeaker] = narrationSpeakerCandidates(split, 1).candidates.filter(({ name }) => name === '小乔');
  assert.equal(lateSpeaker.mentions, 2);
});

test('同一批章节共享角色姓名，明确提示可借用其他章节的标注', () => {
  const source = '第一章 开场\n“灯给我。”陆川说。“我留在这里。”林乔说。“谁还有火柴？”何晴问。'
    + '\n第二章 出发\n“我带路。”\n第三章 岸边\n船就在岸边。';
  const compiled = resolveNarrationBook({ source, chapters: [
    { quoteRoles: ['林乔', '待确认', '待确认'] },
    { start: '第二章 出发', turns: [['旁白', '第二章 出发'], ['陆川']] },
    { start: '第三章 岸边', script: '旁白｜第三章 岸边\n[何晴] 船就在岸边。' },
  ] }, () => assert.fail('The source is already supplied'));
  assert.match(compiled[0].script, /^旁白｜第一章 开场\n陆川｜“灯给我。”\n旁白｜陆川说。\n林乔｜“我留在这里。”\n旁白｜林乔说。\n何晴｜“谁还有火柴？”/u);
  assert.match(compiled[1].script, /陆川｜“我带路。”/u);
  assert.match(compiled[2].script, /^旁白｜第三章 岸边\n\[何晴\] 船就在岸边。$/u);
  const plan = snapshotConfig({ provider: 'edge' });
  const first = planNarration(compiled[0], plan);
  const second = planNarration({ ...compiled[1], cast: first.bookCast }, plan);
  assert.equal(first.cast.陆川, second.cast.陆川);
});

test('小说附件识别中文 TXT 编码和 Markdown 章标题，并保留附件原文', async () => {
  const gbk = Buffer.from('b5dad2bbd5c220410d0a6f6e650d0ab5dab6fed5c220420d0a74776f', 'hex');
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('第一章 A\none\n第二章 B\ntwo', 'utf16le')]);
  assert.deepEqual(parseNovelAttachment('小说.txt', gbk).map(chapter => chapter.title), ['第一章 A', '第二章 B']);
  assert.deepEqual(parseNovelAttachment('小说.txt', gbk), parseNovelAttachment('小说.txt', utf16));
  const source = '# 夜航\n\n## 船头\n林乔说：“等一下。”\n~~~\n## 代码示例\n~~~\n## 渡口\n陆川说：“到了。”';
  const data = Buffer.from(source);
  const cache = new NovelAttachments();
  const ref = { attachmentId: 'opaque-ref', name: '夜航.md', bytes: data.byteLength };
  let reads = 0;
  async function* stream() { reads++; yield data.subarray(0, 8); yield data.subarray(8); }
  const { chapters, bookTitle, fingerprint } = await cache.read(ref, stream, new AbortController().signal);
  assert.equal(bookTitle, '夜航');
  assert.deepEqual(chapters.map(chapter => chapter.title), ['船头', '渡口']);
  assert.deepEqual(parseNovelAttachment('编号.txt', Buffer.from('第 1 章 开始\n出发。\n第　２　章 渡口\n到了。'))
    .map(chapter => chapter.title), ['第 1 章 开始', '第　２　章 渡口']);
  const quoted = parseNovelAttachment('旧稿.txt', Buffer.from('第一章 排练\n林乔念：“\n第九章 旧稿\n这不是本文的章标题。”\n第二章 夜路\n接着走。'));
  assert.deepEqual(quoted.map(chapter => chapter.title), ['第一章 排练', '第二章 夜路']);
  assert.match(quoted[0].source, /第九章 旧稿/u);
  assert.equal(chapters.map(chapter => chapter.source).join('\n'), source);
  assert.deepEqual(await cache.read(ref, stream, new AbortController().signal), { chapters, bookTitle, fingerprint });
  assert.equal(reads, 1);
  const [second] = resolveAttachmentBook({ firstChapter: 2, chapters: [{ quoteRoles: ['陆川'] }] }, chapters);
  assert.equal(second.script, '旁白｜## 渡口\n旁白｜陆川说：\n陆川｜“到了。”');
  assert.throws(() => resolveAttachmentBook({ firstChapter: 3, chapters: [{ quoteRoles: ['陆川'] }] }, chapters), /超出附件目录/u);
  await assert.rejects(cache.read({ ...ref, bytes: 9 * 1024 * 1024 }, stream, new AbortController().signal), /8 MiB/u);
  assert.throws(() => parseNovelAttachment('影像.txt', Buffer.from([80, 75, 3, 4, 0])), /纯文本/u);
});

test('小说附件拆开超长章节时保留文本，不截断常见引号内的对白', () => {
  const dialogue = '林乔问：“还要走多远？”陆川说：“就到前面的路口。”';
  const withDialogue = '第一章 山路\n' + `${dialogue}\n`.repeat(90) + '后面还有一段叙述。';
  const chapters = parseNovelAttachment('长章.txt', Buffer.from(withDialogue));
  assert.ok(chapters.length > 1);
  assert.equal(chapters.map(chapter => chapter.source).join('').replace(/\n/gu, ''), withDialogue.replace(/\n/gu, ''));
  assert.ok(chapters.every(chapter => (chapter.source.match(/“/gu) ?? []).length === (chapter.source.match(/”/gu) ?? []).length));
  const unbroken = '好'.repeat(11_999) + '𠀋' + '字'.repeat(14_000);
  const large = parseNovelAttachment('长段.txt', Buffer.from(unbroken));
  assert.equal(large.map(chapter => chapter.source).join(''), unbroken);
  assert.ok(large.every(chapter => chapter.source.length <= 12_000 && !/\p{Surrogate}/u.test(chapter.source)));
});

test('自动分角沿用长章拆分前的说话提示，切在引号前后或引语中间都保留角色与正文', () => {
  const settings = { autoRoles: true, knownRoles: ['林乔', '陆川'], aliases: { 小乔: '林乔' } };
  const afterQuote = '陆川说：“晚安。”\n'.repeat(79) + '“到了。”林乔说。\n远处传来了铃声。';
  const interrupted = '陆川说：“晚安。”\n'.repeat(79) + '“我先去，”小乔说，“你等我。”\n远处传来了铃声。';
  const middleOfQuote = '沙'.repeat(11_995) + '“' + '沿着左边的小路往回走'.repeat(5) + '。”林乔说。\n远处传来了铃声。';
  for (const [source, expected] of [
    [afterQuote, [/林乔｜“到了。”/u]],
    [interrupted, [/林乔｜“我先去，”/u, /林乔｜“你等我。”/u]],
    [middleOfQuote, [/林乔｜“沿着左边/u, /林乔｜[^\n]+。”/u]],
  ]) {
    const chapters = parseNovelAttachment('长对白.txt', Buffer.from(source));
    assert.equal(chapters.length, 2);
    assert.equal(chapters.map(chapter => chapter.source).join('').replace(/\n/gu, ''), source.replace(/\n/gu, ''));
    const plans = resolveAttachmentBook(settings, chapters);
    const script = plans.map(chapter => chapter.script).join('\n');
    for (const pattern of expected) assert.ok(pattern.test(script), String(pattern));
    assert.equal(script.includes('待确认'), false);
    for (const chapter of plans) assert.ok(planNarration(chapter, snapshotConfig({ provider: 'edge' })).parts.length);
    const resumed = resolveAttachmentBook({ ...settings, firstChapter: 2 }, chapters);
    assert.equal(resumed[0].script, plans[1].script);
  }
});

test('EPUB 3 按阅读顺序和目录锚点分章，保留正文并忽略隐藏内容', async () => {
  const bytes = epub3Fixture({ cover: epubTestPng });
  const ref = { attachmentId: 'epub3-test', name: '夜航.epub', bytes: bytes.length };
  const { chapters, bookTitle, cover } = await new NovelAttachments().read(ref, async function* () { yield bytes; }, AbortSignal.timeout(3000));
  assert.equal(bookTitle, '渡口夜航');
  assert.deepEqual(cover, epubTestPng);
  assert.deepEqual(chapters.map(chapter => chapter.title), ['灯笼', '码头']);
  assert.match(chapters[0].source, /^雨停了。\n掌灯\n林乔说：“我把灯带来了。”$/u);
  assert.match(chapters[1].source, /^船边\n“船到了。”陆川答。\n\n灯火倒映在水里。A&B 上了船。$/u);
  const compiled = resolveAttachmentBook({ chapters: [{ quoteRoles: ['陆川'] }, { quoteRoles: ['林乔'] }] }, chapters);
  assert.match(compiled[0].script, /林乔｜“我把灯带来了。”/u);
  assert.match(compiled[1].script, /陆川｜“船到了。”/u);
});

test('EPUB 2 识别 NCX 和正文回退项，明确拒绝加密或损坏的书', async () => {
  async function importEpub(bytes) {
    const ref = { attachmentId: 'epub-test', name: '样书.EPUB', bytes: bytes.length };
    return new NovelAttachments().read(ref, async function* () { yield bytes; }, AbortSignal.timeout(3000));
  }
  const { fingerprint, ...imported } = await importEpub(epub2Fixture());
  assert.match(fingerprint, /^[a-f0-9]{64}$/u);
  assert.deepEqual(imported, { bookTitle: '样书',
    chapters: [{ title: '桥头', source: '过桥\n风渐渐停了。' }, { title: '对岸', source: '我看见了对岸。' }] });
  assert.deepEqual((await importEpub(epub2Fixture({ cover: epubTestJpeg }))).cover, epubTestJpeg);
  const encryptedCover = await importEpub(epub3Fixture({ cover: epubTestPng, encryptedCover: true }));
  assert.equal(encryptedCover.cover, undefined);
  assert.equal(encryptedCover.chapters.length, 2);
  const damagedCover = await importEpub(epub3Fixture({ cover: { extension: 'png', data: Buffer.from('not an image') } }));
  assert.equal(damagedCover.cover, undefined);
  assert.equal(damagedCover.chapters.length, 2);
  await assert.rejects(importEpub(epub3Fixture({ encrypted: true })), /正文已加密/u);
  await assert.rejects(importEpub(zipFixture([['poem.txt', '一段小诗']])), /目录引用的文件不存在/u);
});

test('已知角色名单可从对白预览沿用到生成，校正未指定音色的角色', () => {
  const source = '船边\n“船到了。”陆川答。\nA&B 上了船。';
  const knownRoles = ['陆川'];
  assert.equal(narrationDialogueContext(source, knownRoles)[0].role, '陆川');
  const marked = { knownRoles, quoteRoles: ['A&B'] };
  const expected = '旁白｜船边\n陆川｜“船到了。”\n旁白｜陆川答。\n旁白｜A&B 上了船。';
  assert.equal(resolveNarrationInput({ ...marked, source }, () => undefined).script, expected);
  const [chapter] = resolveAttachmentBook({ knownRoles, chapters: [{ quoteRoles: ['A&B'] }] }, [{ title: '码头', source }]);
  assert.equal(chapter.script, expected);
});

test('引语上下文沿用合成的外层引语顺序，复杂语句可回退到原文', () => {
  const narration = '窗外的雨沿着屋檐滴下来。'.repeat(130);
  const source = narration + '林乔说：“招牌写着「早点铺」。”她把门拉开。陆川问：“到了吗？”不知是谁喊：“再等等。”';
  const quotes = narrationDialogueContext(source);
  assert.deepEqual(quotes.map(({ text, role }) => [text, role]), [
    ['“招牌写着「早点铺」。”', undefined], ['“到了吗？”', undefined], ['“再等等。”', '待确认'],
  ]);
  assert.match(quotes[0].before, /林乔说：$/u);
  assert.equal(quotes[0].after, '她把门拉开。');
  assert.ok(JSON.stringify(quotes).length < source.length / 4);
  const resolved = resolveNarrationInput({ source, quoteRoles: ['林乔', '陆川', '待确认'] }, () => {});
  assert.ok(resolved.script.startsWith('旁白｜' + narration));
  assert.match(resolved.script, /林乔｜“招牌写着「早点铺」。”/u);
  assert.equal(narrationDialogueContext('那人指着门牌“西仓”。')[0].role, '旁白');
  assert.equal(narrationDialogueContext('一声招呼传来。'), undefined);
  assert.equal(narrationDialogueContext('她说：“请进。'), undefined);
  const extended = narrationDialogueContext('她说：“' + '𠀋'.repeat(90) + '。”')[0];
  assert.match(extended.text, /…/u);
  assert.doesNotMatch(extended.text, /\p{Surrogate}/u);
});

test('明确姓名校正错位标注，保留别名、代词和需要人工判断的对白', () => {
  const source = '林乔低声说：“等。”陆川回答：“好。”她说：“走吧。”\n陆川对林乔问：“去哪？”\n小乔反问：“还是上次那里？”';
  const cast = { 林乔: 'voice-first', 陆川: 'voice-second' };
  const aliases = { 小乔: '林乔' };
  const result = resolveNarrationInput({ source, cast, aliases,
    quoteRoles: ['陆川', '林乔', '林乔', '她', '小乔'] }, () => undefined);
  const dialogue = result.script.split('\n').filter(line => !line.startsWith('旁白｜'));
  assert.deepEqual(dialogue, ['林乔｜“等。”', '陆川｜“好。”', '林乔｜“走吧。”', '陆川｜“去哪？”', '小乔｜“还是上次那里？”']);
  assert.equal(result.source, source);
  const hints = narrationDialogueContext(source, ['林乔', '陆川', '她', '小乔']);
  assert.deepEqual(hints.map(row => row.role), ['林乔', '陆川', undefined, '陆川', '小乔']);
  assert.throws(() => narrationDialogueContext(source, ['林乔', 2]), /已知角色/u);

  const unspecified = '小岸说：“名字只在这一句出现。”';
  assert.match(resolveNarrationInput({ source: unspecified, quoteRoles: ['待确认'] }, () => undefined).script, /待确认｜/u);
  const [chapter] = resolveAttachmentBook({ cast, aliases, chapters: [{ quoteRoles: ['陆川'] }] },
    [{ title: '开场', source: '小乔说：“等一下。”' }]);
  assert.match(chapter.script, /林乔｜“等一下。”/u);
  const edited = { source: unspecified, script: '旁白｜小岸说：\n自选角色｜“名字只在这一句出现。”' };
  assert.equal(resolveNarrationInput(edited, () => undefined).script, edited.script);
});

test('引语后的明确姓名可校正标注，下一句引导语留给下一段对白', () => {
  const source = '“先收好伞。”陆川低声说。“我在这里等你”，小乔回答。';
  const cast = { 林乔: 'zh-CN-XiaoxiaoNeural', 陆川: 'zh-CN-YunxiNeural' };
  const result = resolveNarrationInput({ source, cast, aliases: { 小乔: '林乔' },
    quoteRoles: ['林乔', '陆川'] }, () => undefined);
  assert.equal(result.source, source);
  assert.equal(result.script, '陆川｜“先收好伞。”\n旁白｜陆川低声说。\n林乔｜“我在这里等你”\n旁白｜，小乔回答。');
  assert.deepEqual(narrationDialogueContext(source, ['陆川', '小乔']).map(({ role }) => role), ['陆川', '小乔']);

  const ambiguous = '“谁先去？”陆川说：“我先。”\n“好。”\n林乔说。\n“等一下。”她说。\n林乔说：“我也去。”陆川问。\n“到时候见。”林乔说';
  const context = narrationDialogueContext(ambiguous, ['陆川', '林乔', '她']);
  assert.deepEqual(context.map(({ role }) => role), [undefined, '陆川', undefined, undefined, '林乔', '林乔']);
});

test('直接提交原文自动识别姓名，区分说话人、听话人和未署名对白', () => {
  const source = '门牌上刻着“渡口”。林乔低声对陆川说：“门没锁。”\n'
    + '陆川反问林乔：“你看清了吗？”林乔低头，陆川叹道：“我去看看。”\n'
    + '“先等一下。”小乔向陆川说道。那人看向林乔。“让我过去。”';
  const aliases = { 小乔: '林乔' };
  const expected = ['旁白', '林乔', '陆川', '陆川', '林乔', '待确认'];
  const result = resolveNarrationInput({ source, aliases, autoRoles: true }, () => undefined);
  const lines = result.script.split('\n');
  const attributed = lines.filter(line => /｜“/u.test(line)).map(line => line.split('｜')[0]);
  assert.deepEqual(attributed, expected.slice(1));
  assert.match(lines[0], /^旁白｜门牌上刻着“渡口”。/u);
  assert.equal(lines.map(line => line.slice(line.indexOf('｜') + 1)).join(''), source.replaceAll('\n', ''));
  assert.deepEqual(narrationDialogueContext(source, ['林乔', '陆川'], aliases).map(quote => quote.role),
    [...expected.slice(0, -1), undefined]);
  assert.match(resolveNarrationInput({ source: '“别动。”', autoRoles: true }, () => undefined).script, /^待确认｜/u);
  assert.match(resolveNarrationInput({ source: '她问：“走吗？', autoRoles: true }, () => undefined).script, /^待确认｜/u);
  assert.equal(resolveNarrationInput({ source: '雨停了。', autoRoles: true }, () => undefined).script, '旁白｜雨停了。');
  const gendered = resolveNarrationInput({ source: '男生问女生：“现在走吗？”女生回答：“等一下。”', autoRoles: true }, () => undefined);
  const cast = planNarration(gendered, snapshotConfig({ provider: 'edge' })).cast;
  assert.match(cast.男生, /^zh-CN-Yun/u);
  assert.match(cast.女生, /^zh-CN-Xiao/u);
  assert.throws(() => resolveNarrationInput({ source, autoRoles: true, quoteRoles: ['林乔'] }, () => undefined),
    /请选择一种/u);
});

test('中文开口、接话和带动作的提示在原文和整书中分到同一角色，保留每句旁白', () => {
  const source = '男生开口：“该走了。”女生反问，“你确定？”\n'
    + '男生点了点头，低声对女生说：“沿河走吧。”女生接过话头：“再等一会。”\n'
    + '“那就，”男生抬起手，压低声音说道，“等这班船。”\n'
    + '女生插了一句：“你听！”男生开口问：“是汽笛吗？”';
  const expected = [
    '旁白｜男生开口：', '男生｜“该走了。”', '旁白｜女生反问，', '女生｜“你确定？”',
    '旁白｜男生点了点头，低声对女生说：', '男生｜“沿河走吧。”', '旁白｜女生接过话头：', '女生｜“再等一会。”',
    '男生｜“那就，”', '旁白｜男生抬起手，压低声音说道，', '男生｜“等这班船。”',
    '旁白｜女生插了一句：', '女生｜“你听！”', '旁白｜男生开口问：', '男生｜“是汽笛吗？”',
  ];
  const input = resolveNarrationInput({ source, autoRoles: true }, () => undefined);
  assert.deepEqual(input.script.split('\n'), expected);
  const chapters = [{ title: '渡口', source }];
  assert.deepEqual(narrationSpeakerCandidates(chapters, 1).candidates.map(({ name, mentions }) => [name, mentions]),
    [['男生', 5], ['女生', 3]]);
  assert.equal(resolveUploadedBook(chapters, 1)[0].script, input.script);
  const { cast, uncertain } = planNarration(input, snapshotConfig({ provider: 'edge' }));
  assert.deepEqual(uncertain, []);
  assert.match(cast.男生, /^zh-CN-Yun/u);
  assert.match(cast.女生, /^zh-CN-Xiao/u);
  assert.equal(new Set(Object.values(cast)).size, 3);
});

test('逗号引出的新对白不倒推给前一句，代词、仅有动作和跨行对白仍待确认', () => {
  const source = '“到家了。”陆川笑着说，“还有两站。”\n“谁在那？”小乔接话， 「是我。」\n'
    + '“快走，”小乔笑了笑，轻声说，“车来了。”\n陆川点了点头，“还有时间。”\n'
    + '她抬起头，开口说：“走吧。”\n“风太大，”陆川说，\n“把帆收起来。”\n'
    + '灯亮了，林乔清了清嗓子，问：“谁先来？”\n“我来。”陆川顿了顿，答道。';
  const aliases = { 小乔: '林乔' };
  const rows = narrationDialogueContext(source, ['林乔', '陆川'], aliases);
  const expected = [undefined, '陆川', undefined, '林乔', '林乔', '林乔', undefined, undefined,
    undefined, undefined, '林乔', '陆川'];
  assert.deepEqual(rows.map(row => row.role), expected);
  assert.equal(rows[0].after, undefined);
  assert.equal(rows[1].before, '陆川笑着说，');
  assert.equal(rows[4].after, '小乔笑了笑，轻声说，');
  const { script, source: preserved } = resolveNarrationInput({ source, aliases, autoRoles: true }, () => undefined);
  assert.equal(preserved, source);
  assert.deepEqual(script.split('\n').filter(line => !line.startsWith('旁白｜')).map(line => line.split('｜')[0]),
    expected.map(name => name ?? '待确认'));
  assert.equal(script.split('\n').map(line => line.slice(line.indexOf('｜') + 1)).join(''), source.replace(/\s/gu, ''));
});

test('英文引语使用已知姓名和别名校正说话人，保留插话、代词和原文', () => {
  const source = 'The ferry bell rang. Dr. Ada asked, “Are we late?” “A little,” Ben answered quietly, “but the ferry waits.” '
    + '“There is a spare lantern.” Jo said, “Take it.” “I will go,” whispered Ben.\n'
    + '"All clear," someone shouted.\n“Not yet,” she said.\nThe sign read “WAIT HERE”.';
  const knownRoles = ['Dr. Ada', 'Ben', 'she'];
  const aliases = { Jo: 'Dr. Ada' };
  const expected = ['Dr. Ada', 'Ben', 'Ben', undefined, 'Dr. Ada', 'Ben', '待确认', undefined, '旁白'];
  const hints = narrationDialogueContext(source, knownRoles, aliases);
  assert.deepEqual(hints.map(({ role }) => role), expected);
  assert.equal(hints[3].after, undefined);
  assert.equal(hints[4].before, 'Jo said,');
  const result = resolveNarrationInput({ source, knownRoles, aliases,
    quoteRoles: ['Ben', 'Dr. Ada', 'Dr. Ada', 'Ben', 'Ben', 'Dr. Ada', 'Ben', 'Dr. Ada', 'Ben'] }, () => undefined);
  const lines = result.script.split('\n');
  assert.equal(result.source, source);
  assert.deepEqual(lines.filter(line => !line.startsWith('旁白｜')).map(line => line.split('｜')[0]),
    ['Dr. Ada', 'Ben', 'Ben', 'Ben', 'Dr. Ada', 'Ben', '待确认', 'Dr. Ada']);
  assert.equal(lines.map(line => line.slice(line.indexOf('｜') + 1)).join('').replace(/\s/gu, ''), source.replace(/\s/gu, ''));
  assert.equal(narrationDialogueContext('“Not today,” Joyce said to Ben.', knownRoles, aliases)[0].role, undefined);
  const [sequel] = resolveAttachmentBook({ chapters: [{ quoteRoles: ['待确认'] }] },
    [{ title: 'Second chapter', source: '"We are ready," Jo whispered.' }],
    { roles: knownRoles, aliases });
  assert.equal(sequel.script, 'Dr. Ada｜"We are ready,"\n旁白｜Jo whispered.');
});

test('夹在两段引语之间的说话提示连接同一角色，并保留不明身份或独立对白', () => {
  const source = '“沿岸走，”小乔低声说，“别踩青苔。”陆川问：“要等到几点？”\n“天亮以前。”不知是谁喊了一声。';
  const knownRoles = ['林乔', '陆川'];
  const aliases = { 小乔: '林乔' };
  const expected = ['林乔', '林乔', '陆川', '待确认'];
  assert.deepEqual(narrationDialogueContext(source, knownRoles, aliases).map(quote => quote.role), expected);
  const resolved = resolveNarrationInput({ source, knownRoles, aliases, quoteRoles: ['陆川', '陆川', '林乔', '陆川'] }, () => undefined);
  assert.deepEqual(resolved.script.split('\n').filter(line => !line.startsWith('旁白｜')).map(line => line.split('｜')[0]), expected);
  assert.equal(resolved.script.split('\n').map(line => line.slice(line.indexOf('｜') + 1)).join(''), source.replace('\n', ''));
  assert.deepEqual(planNarration(resolved, snapshotConfig({ provider: 'edge' })).uncertain, ['待确认']);

  const transition = '林乔说：“我已经到了。”陆川笑着说，“那就上船。”\n“走水路。”陆川说，随后他走上船。\n“灯呢？”陆川问：“你带了吗？”';
  assert.deepEqual(narrationDialogueContext(transition, knownRoles).map(quote => quote.role), ['林乔', '陆川', undefined, undefined, '陆川']);
  assert.deepEqual(narrationDialogueContext('“风太大，”陆川说，\n“把帆收起来。”', knownRoles).map(quote => quote.role),
    [undefined, undefined]);
  assert.equal(narrationDialogueContext('“往回走。”没听清是谁说。')[0].role, '待确认');
  assert.throws(() => narrationDialogueContext(source, knownRoles, { 小乔: '阿乔', 阿乔: '林乔' }), /直接指向/u);
});

test('附件续章经重新打开和修改草稿仍保留位置，并发重复提交只保存一次', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-attachment-progress-'));
  const config = snapshotConfig({ provider: 'custom' });
  const audio = new AudioStore(undefined, 'attachment-progress', temp);
  const tts = new TTSService(() => config, audio);
  const createTasks = () => new NarrationTasks(() => config, tts, audio);
  let tasks = createTasks();
  try {
    const fingerprint = 'a'.repeat(64);
    const first = tasks.startBook([{ script: '甲｜开场。' }, { script: '甲｜入场。' }],
      { draft: true, cast: { 甲: 'test-voice' } }, undefined, { fingerprint, chapter: 8 });
    const second = tasks.status(first.id).chapters[1];
    tasks.start({ from: second.id, script: '甲｜入场更新。' });
    await tasks.dispose();
    tasks = createTasks();
    assert.equal(tasks.nextAttachmentChapter(first.id, fingerprint), 10);
    assert.equal(tasks.nextAttachmentChapter(first.id, 'b'.repeat(64)), undefined);
    await assert.rejects(tasks.submitBook([{ script: '甲｜另一份文件。' }], { from: first.id },
      AbortSignal.timeout(2000), { fingerprint: 'b'.repeat(64), chapter: 1 }), /同一份小说文件/u);
    assert.throws(() => tasks.startBook([{ script: '甲｜跳章。' }], { from: first.id },
      undefined, { fingerprint, chapter: 11 }), /从第 10 章开始/u);

    const retry = () => tasks.submitBook([{ script: '甲｜下一章。' }], { from: first.id }, AbortSignal.timeout(2000),
      { fingerprint, chapter: 10 });
    const submitted = await Promise.allSettled([retry(), retry()]);
    assert.equal(submitted.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(String(submitted.find(result => result.status === 'rejected').reason), /从第 11 章开始/u);
    assert.equal(tasks.nextAttachmentChapter(first.id, fingerprint), 11);
    assert.equal(tasks.status(first.id).chapters.length, 3);
    assert.ok(tasks.status(first.id).chapters.every(chapter => chapter.status === 'draft'));
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('小说草稿可保存和重开，确认时才按最新角色音色生成全书', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-book-draft-'));
  const config = snapshotConfig({ provider: 'custom' });
  const calls = [];
  const custom = { async *stream(text, voice) {
    calls.push([text, voice]);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.1, 3500, 400) };
  } };
  const open = () => {
    const audio = new AudioStore(undefined, 'narration-book-draft', temp);
    return { audio, tasks: new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio) };
  };
  let { audio, tasks } = open();
  try {
    const initial = tasks.startBook([{ script: '待确认｜开窗。' }, { script: '甲｜关灯。\n[待确认] 好的。' }],
      { draft: true, cast: { 甲: 'voice-first', 乙: 'voice-other' } });
    const chapterTwo = tasks.status(initial.id).chapters[1];
    assert.equal(chapterTwo.needsReview, true);
    const edited = tasks.start({ from: chapterTwo.id, title: '第二章 离场', script: '甲｜关灯。\n乙｜好的。',
      cast: { 甲: 'voice-review' }, draft: false });
    assert.equal(edited.status, 'draft');
    assert.throws(() => tasks.start({ from: chapterTwo.id, title: '过期修改' }), /草稿已有更新/u);
    assert.equal(calls.length, 0);
    await tasks.dispose();
    audio.dispose();
    ({ audio, tasks } = open());
    const draft = tasks.status(initial.id);
    assert.deepEqual(draft.chapters.map(chapter => chapter.status), ['draft', 'draft']);
    assert.deepEqual(draft.chapters.map(chapter => Boolean(chapter.needsReview)), [true, false]);
    assert.equal(tasks.context(initial.id).chapters[0].needsReview, true);
    assert.equal(draft.bookCast.甲, 'voice-review');
    assert.equal(draft.chapters[1].title, '第二章 离场');
    assert.throws(() => tasks.publishBook(initial.id, { script: '缺少角色名' }), /角色｜原文/u);
    assert.equal(tasks.status(initial.id).chapters[0].id, initial.id);
    assert.equal(calls.length, 0);
    const started = tasks.publishBook(initial.id, { script: '甲｜打开窗户。', cast: { 甲: 'voice-final' } });
    assert.equal(started.chapterCount, 2);
    assert.throws(() => tasks.publishBook(initial.id), /草稿已有更新/u);
    for (let attempt = 0; attempt < 100 && tasks.status(started.id).chapters.some(chapter => chapter.status !== 'complete'); attempt++) {
      await delay(10);
    }
    const finished = tasks.status(started.id);
    assert.deepEqual(finished.chapters.map(chapter => chapter.status), ['complete', 'complete']);
    assert.ok(finished.chapters.every(chapter => !chapter.needsReview));
    assert.equal(finished.script, '甲｜打开窗户。');
    assert.deepEqual(calls, [['打开窗户。', 'voice-final'], ['关灯。', 'voice-final'], ['好的。', 'voice-other']]);
    assert.equal((await tasks.exportBook(started.id, AbortSignal.timeout(2000))).chapters, 2);
  } finally {
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('整书换声只重合成变更的台词，并保留其他音色、章节版本和提供方', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-recast-'));
  const audio = new AudioStore(undefined, 'narration-recast', temp);
  const config = snapshotConfig({ provider: 'custom' });
  const calls = [];
  const provider = name => ({ async *stream(text, voice) {
    calls.push([name, text, voice]);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.2, 3500, 400) };
  } });
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio,
    { custom: provider('custom'), deepseek: provider('deepseek') }), audio);
  const complete = async id => {
    for (let attempt = 0; attempt < 100 && tasks.status(id).chapters.some(chapter => chapter.status !== 'complete'); attempt++) {
      await delay(10);
    }
    const chapters = tasks.status(id).chapters;
    assert.ok(chapters.every(chapter => chapter.status === 'complete'), JSON.stringify(chapters));
    return chapters;
  };
  try {
    const book = tasks.startBook([
      { title: '开场', script: '小乔｜先出发。\n旁白｜天亮了。', cast: { 小乔: 'voice-old', 旁白: 'voice-first' }, pauseMs: 350 },
      { title: '过渡', script: '旁白｜路上有雾。', cast: { 旁白: 'voice-second' } },
      { title: '会合', script: '林乔｜已经到了。\n旁白｜火车进站。' },
      { title: '尾声', provider: 'deepseek', script: '林乔｜这就回家。', cast: { 林乔: 'stella' } },
    ], { aliases: { 小乔: '林乔' } });
    const before = await complete(book.id);
    const originalCalls = calls.length;
    assert.equal(originalCalls, 6);
    assert.throws(() => tasks.recastBook(book.id, { 无此角色: 'anything' }), /本章的角色/u);
    const result = tasks.recastBook(book.id, { 林乔: 'voice-new' });
    assert.equal(result.chapterCount, 2);
    assert.throws(() => tasks.recastBook(before[1].id, { 旁白: 'another' }), /正在生成的章节/u);
    const after = await complete(result.id);
    assert.deepEqual(after.map(({ id }, index) => id === before[index].id), [false, true, false, true]);
    assert.deepEqual(calls.slice(originalCalls), [
      ['custom', '先出发。', 'voice-new'],
      ['custom', '已经到了。', 'voice-new'],
    ]);
    const [opening, , reunion] = after.map(chapter => tasks.status(chapter.id));
    assert.equal(opening.script, '小乔｜先出发。\n旁白｜天亮了。');
    assert.equal(opening.title, '开场');
    assert.equal(opening.pauseMs, 350);
    assert.equal(opening.cast.旁白, 'voice-first');
    assert.equal(reunion.cast.旁白, 'voice-second');
    assert.equal(reunion.bookCast.林乔, 'voice-new');
    assert.equal(tasks.status(book.id).cast.林乔, 'voice-old');
    assert.throws(() => tasks.recastBook(book.id, { 林乔: 'older' }), /当前版本/u);
    assert.throws(() => tasks.recastBook(result.id, { 林乔: 'voice-new' }), /没有需要更换/u);
    const next = tasks.start({ from: result.id, nextChapter: true, script: '小乔｜后记。' });
    assert.equal(next.cast.林乔, 'voice-new');
    await complete(next.id);
  } finally {
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('修改旧章直接复用原章音频，即使跨章公用的缓存副本丢失', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-chapter-reuse-'));
  const archive = join(temp, 'archive');
  const config = snapshotConfig({ provider: 'custom' });
  const calls = [];
  const custom = { async *stream(text) {
    calls.push(text);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.2, 3500, 400) };
  } };
  const open = () => {
    const audio = new AudioStore(undefined, 'narration-chapter-reuse', temp);
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio, undefined, archive);
    return { tasks, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  let runtime = open();
  const complete = async id => {
    const { tasks } = runtime;
    for (let attempt = 0; attempt < 100 && tasks.status(id).status === 'rendering'; attempt++) await delay(10);
    const result = tasks.status(id);
    assert.equal(result.status, 'complete', result.error);
    return result;
  };
  try {
    const first = runtime.tasks.start({ script: '旁白｜门外下着雨。\n林乔｜明天再走。' });
    const original = await complete(first.id);
    const second = runtime.tasks.start({ from: first.id, nextChapter: true,
      script: '旁白｜门外下着雨。\n林乔｜今天就走。' });
    await complete(second.id);
    assert.equal(calls.filter(text => text === '门外下着雨。').length, 1);
    await runtime.close();
    await rename(join(archive, `novel_${second.id}.wav`), join(temp, 'unavailable-chapter.wav'));
    calls.length = 0;
    runtime = open();

    const revised = await complete(runtime.tasks.start({ from: first.id, script: '旁白｜门外下着雨。\n林乔｜等雨停。' }).id);
    assert.deepEqual(calls, ['等雨停。']);
    const oldWav = parseWav(await readFile(join(archive, `novel_${first.id}.wav`)));
    const newWav = parseWav(await readFile(join(archive, `novel_${revised.id}.wav`)));
    const openingBytes = Math.round(original.parts[0].duration * oldWav.sampleRate) * 2;
    assert.deepEqual(newWav.data.subarray(0, openingBytes), oldWav.data.subarray(0, openingBytes));
  } finally {
    await runtime.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('书内发音用于试听和整书，跨提供方只重做读音变化的片段', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-pronunciation-'));
  const config = snapshotConfig({ provider: 'custom', lexicon: '长乐=长喜\n常乐=其他\n[deepseek]\n长乐=长平\n' });
  const calls = [];
  let failText;
  const provider = name => ({ async *stream(text, voice) {
    calls.push([name, text, voice]);
    if (text === failText) throw new Error('temporary provider failure');
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.2, 3500, 400) };
  } });
  const audio = new AudioStore(undefined, 'narration-pronunciation', temp);
  const open = () => new NarrationTasks(() => config, new TTSService(() => config, audio,
    { custom: provider('custom'), deepseek: provider('deepseek') }), audio);
  let tasks = open();
  const completed = async id => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { chapters } = tasks.status(id);
      if (chapters.every(chapter => chapter.status === 'complete')) return chapters;
      await delay(10);
    }
    assert.fail(JSON.stringify(tasks.status(id).chapters));
  };
  try {
    const book = tasks.startBook([
      { title: '开场', script: '甲｜长乐到了。\n旁白｜灯亮了。', cast: { 甲: 'first', 旁白: 'narrator' } },
      { title: '过渡', script: '甲｜休息一晚。', cast: { 甲: 'later' } },
      { title: '下一站', provider: 'deepseek', script: '甲｜前往长乐。', cast: { 甲: 'stella' } },
    ], { draft: true });
    const signal = new AbortController().signal;
    await tasks.audition({ from: book.id, script: '甲｜长乐，试读。', pronunciation: '长乐=常乐', line: 1 }, signal);
    assert.deepEqual(calls.shift(), ['custom', '常乐，试读。', 'later']);
    assert.equal(tasks.status(book.id).pronunciation, '');
    assert.throws(() => tasks.start({ from: book.id, pronunciation: '长乐= ' }), /第 1 行/u);
    const first = tasks.publishBook(book.id, { pronunciation: '长乐=常乐', cast: { 甲: 'first' } });
    const before = await completed(first.id);
    assert.ok(calls.some(([name, text]) => name === 'deepseek' && text === '前往常乐。'), JSON.stringify(calls));
    assert.ok(calls.some(([name, text]) => name === 'custom' && text === '常乐到了。'), JSON.stringify(calls));
    const originalCalls = calls.length;
    const edit = tasks.pronounceBook(first.id, '长乐=昌乐');
    assert.equal(edit.chapterCount, 2);
    assert.throws(() => tasks.pronounceBook(before[1].id, ''), /正在生成/u);
    const after = await completed(edit.id);
    assert.deepEqual(after.map(({ id }, index) => id === before[index].id), [false, true, false]);
    assert.deepEqual(calls.slice(originalCalls), [
      ['custom', '昌乐到了。', 'first'],
      ['deepseek', '前往昌乐。', 'stella'],
    ]);
    assert.equal(tasks.status(edit.id).script, '甲｜长乐到了。\n旁白｜灯亮了。');
    const unchanged = tasks.pronounceBook(edit.id, '长乐=昌乐\n洛北=洛倍');
    assert.equal(unchanged.chapterCount, 0);
    assert.deepEqual(unchanged.id, edit.id);
    assert.equal(calls.length, originalCalls + 2);
    await tasks.dispose();
    tasks = open();
    assert.equal(tasks.status(edit.id).pronunciation, '长乐=昌乐\n洛北=洛倍');
    const next = tasks.start({ from: edit.id, nextChapter: true, script: '甲｜洛北到了。' });
    await completed(next.id);
    assert.deepEqual(calls.at(-1), ['custom', '洛倍到了。', 'first']);
    const cleared = tasks.pronounceBook(edit.id, '');
    assert.equal(cleared.chapterCount, 3);
    await completed(cleared.id);
    assert.ok(calls.some(([name, text]) => name === 'deepseek' && text === '前往长平。'));
    assert.ok(calls.some(([name, text]) => name === 'custom' && text === '长喜到了。'));
    assert.equal(tasks.status(cleared.id).pronunciation, '');
    const otherVoice = tasks.start({ from: after[1].id, cast: { 甲: 'next-cast' } });
    await completed(otherVoice.id);
    failText = '长欢到了。';
    const failed = tasks.pronounceBook(cleared.id, '长乐=长欢');
    for (let attempt = 0; attempt < 100 && tasks.status(failed.id).chapters
      .some(({ status }) => status === 'queued' || status === 'rendering'); attempt++) await delay(10);
    assert.equal(tasks.status(failed.id).status, 'failed');
    failText = undefined;
    const retried = tasks.retryBook(failed.id);
    await completed(retried.id);
    assert.deepEqual(calls.at(-1), ['custom', '长欢到了。', 'first']);
    assert.equal(tasks.status(retried.id).bookCast.甲, 'next-cast');
  } finally {
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('备用音色跨章和草稿保存，调整后只重做仍未指定音色的角色', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-fallback-'));
  const config = snapshotConfig({ provider: 'custom' });
  const calls = [];
  const speech = { async *stream(text, voice) {
    calls.push([text, voice]);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.2, 3500, 400) };
  } };
  const open = () => {
    const audio = new AudioStore(undefined, 'narration-fallback', temp);
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom: speech, deepseek: speech }), audio);
    return { tasks, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  const finished = async (tasks, id) => {
    for (let count = 0; count < 100; count++) {
      const state = tasks.status(id);
      if (state.chapters.every(chapter => chapter.status === 'complete')) return state;
      assert.ok(state.chapters.every(chapter => ['complete', 'queued', 'rendering'].includes(chapter.status)), JSON.stringify(state));
      await delay(10);
    }
    assert.fail('A chapter did not complete');
  };
  let current = open();
  try {
    assert.throws(() => planNarration({ script: '甲｜你好。', fallbackVoice: 'tide' },
      snapshotConfig({ provider: 'gsv', voices: [{ name: '本机音色' }] })), /备用音色.*可用音色包括 本机音色/u);
    assert.throws(() => planNarration({ script: '甲｜你好。', fallbackVoice: 'x' }, snapshotConfig({ provider: 'deepseek' })),
      /备用音色.*stella.*tide/u);
    const draft = current.tasks.startBook([
      { script: '旁白｜天亮了。\n小乔｜我带来了灯。\n旅客｜多谢。' },
      { script: '路人｜往东走。\n林乔｜我知道那里。' },
    ], { draft: true, cast: { 旁白: 'default-narrator', 林乔: 'fixed-actor' }, aliases: { 小乔: '林乔' }, fallbackVoice: 'initial-spare' });
    assert.deepEqual(draft.unmapped, ['旅客', '路人']);
    assert.deepEqual(calls, []);
    await current.close();
    current = open();
    const restored = current.tasks.status(draft.id);
    assert.equal(restored.fallbackVoice, 'initial-spare');
    const history = current.tasks.speakerHistory(restored.chapters[1].id);
    const [continued] = resolveAttachmentBook({ chapters: [{ quoteRoles: ['待确认'] }] },
      [{ title: '再会', source: '“又见面了。”旅客说。' }], history);
    assert.match(continued.script, /^旅客｜“又见面了。”/u);
    const renamed = resolveNarrationInput({ source: '小乔说：“你好。”', quoteRoles: ['待确认'], aliases: { 小乔: '何晴' } },
      () => assert.fail('The source is already supplied'), history);
    assert.match(renamed.script, /何晴｜“你好。”$/u);
    const queued = current.tasks.publishBook(draft.id, { fallbackVoice: 'published-spare' });
    const published = await finished(current.tasks, queued.id);
    assert.equal(published.cast.林乔, 'fixed-actor');
    assert.equal(published.cast.旅客, 'published-spare');
    const second = current.tasks.status(published.chapters[1].id);
    assert.equal(second.cast.路人, 'published-spare');
    assert.deepEqual(second.unmapped, ['路人']);
    assert.equal(second.bookCast.路人, undefined);
    const before = calls.length;
    const revision = current.tasks.start({ from: queued.id, fallbackVoice: 'new-spare' });
    await finished(current.tasks, revision.id);
    assert.deepEqual(calls.slice(before), [['多谢。', 'new-spare']]);
    const next = current.tasks.start({ from: revision.id, nextChapter: true, script: '店员｜这边请。' });
    assert.equal(next.cast.店员, 'new-spare');
    await finished(current.tasks, next.id);
    const external = current.tasks.start({ from: next.id, nextChapter: true, provider: 'deepseek',
      script: '店员｜再见。' });
    assert.equal(external.fallbackVoice, undefined);
    assert.match(external.cast.店员, /^(?:stella|tide)$/u);
    await finished(current.tasks, external.id);
    const cleared = current.tasks.start({ from: next.id, fallbackVoice: '', script: '新客人｜回见。' });
    assert.equal(cleared.fallbackVoice, undefined);
    assert.notEqual(cleared.cast.新客人, 'new-spare');
    await finished(current.tasks, cleared.id);
  } finally {
    await current.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('校对重复对白后继续收听同一次出现，音频变长时仍可续听后面的原位置', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-review-bookmark-'));
  const audio = new AudioStore(undefined, 'narration-review-bookmark', temp);
  const config = () => snapshotConfig({ provider: 'custom' });
  const regenerating = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const custom = { async *stream(text, voice) {
    calls.push({ text, voice });
    if (voice === 'voice-c') {
      regenerating.resolve();
      await release.promise;
    }
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, voice === 'voice-c' ? 2 : 1, 3500, 400) };
  } };
  const tts = new TTSService(config, audio, { custom });
  let tasks = new NarrationTasks(config, tts, audio);
  const waitComplete = async id => {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const state = tasks.status(id);
      if (state.status === 'complete') return state;
      assert.equal(state.status, 'rendering', state.error);
      await delay(10, undefined, { signal });
    }
  };
  const speechStart = (state, index) => state.parts.slice(0, index)
    .reduce((seconds, part) => seconds + part.duration + (part.pauseBefore ?? 0), state.parts[index].pauseBefore ?? 0);
  const script = '甲｜河水涨了。\n乙｜门外还在下雨。\n甲｜请递一盏灯。\n乙｜门外还在下雨。\n甲｜船靠岸了。';
  try {
    const initial = await waitComplete(tasks.start({ script, pauseMs: 250,
      cast: { 甲: 'voice-a', 乙: 'voice-b', 丙: 'voice-c' } }).id);
    const target = speechStart(initial, 3);
    tasks.saveListeningProgress({ id: initial.id, seconds: target + 0.25, seenAt: Date.now() });
    calls.length = 0;
    const corrected = script.replace('乙｜门外还在下雨。\n甲｜船靠岸了。', '丙｜门外还在下雨。\n甲｜船靠岸了。');
    const revision = tasks.start({ from: initial.id, script: corrected });
    await Promise.race([regenerating.promise, delay(4000, undefined, { ref: false }).then(() => assert.fail('修正台词未开始合成'))]);
    assert.equal(tasks.status(revision.id).listening.pending, true);
    release.resolve();
    const updated = await waitComplete(revision.id);
    assert.equal(updated.listening.seconds, target);
    assert.equal(updated.listening.revised, false);
    assert.equal(updated.listening.pending, undefined);
    assert.deepEqual(calls, [{ text: '门外还在下雨。', voice: 'voice-c' }]);
    assert.equal(updated.parts[1].voice, 'voice-b');
    assert.equal(updated.parts[3].voice, 'voice-c');

    await tasks.dispose();
    tasks = new NarrationTasks(config, tts, audio);
    assert.equal(tasks.status(revision.id).listening.seconds, target);
    tasks.saveListeningProgress({ id: revision.id, seconds: speechStart(updated, 4) + 0.25, seenAt: Date.now() + 1 });
    const restored = await waitComplete(tasks.start({ from: revision.id, script }).id);
    assert.equal(restored.listening.seconds, speechStart(restored, 4) + 0.25);
    assert.equal(restored.listening.revised, false);
    assert.equal(calls.length, 1);
  } finally {
    release.resolve();
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('小说收听位置跨重开保存，较早上报和旧章版本不会覆盖最新位置', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-listening-'));
  const config = snapshotConfig({ provider: 'custom' });
  const custom = { async *stream() {
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 2, 3500, 400) };
  } };
  const open = () => {
    const audio = new AudioStore(undefined, 'narration-listening', temp);
    return { audio, tasks: new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio) };
  };
  let { audio, tasks } = open();
  try {
    const book = tasks.startBook([{ script: '甲｜前章。' }, { script: '甲｜后章。' }], {});
    const second = tasks.status(book.id).chapters[1].id;
    for (let count = 0; count < 100 && tasks.status(second).status !== 'complete'; count++) await delay(10);
    assert.equal(tasks.status(second).status, 'complete');
    const now = Date.now();
    assert.equal(tasks.saveListeningProgress({ id: second, seconds: 1.25, seenAt: now }).saved, true);
    assert.equal(tasks.saveListeningProgress({ id: book.id, seconds: 1.5, seenAt: now - 1 }).saved, false);
    assert.equal(tasks.status(book.id).listening.seconds, 1.25);
    await tasks.dispose();
    audio.dispose();
    ({ audio, tasks } = open());
    assert.deepEqual(tasks.status(book.id).listening, { id: second, chapter: 2, title: '第 2 章',
      viewUrl: tasks.status(second).viewUrl, seconds: 1.25, revised: false, finished: false });
    const update = tasks.start({ from: second, script: '甲｜改了本章。' });
    const revised = tasks.status(book.id).listening;
    assert.equal(revised.id, update.id);
    assert.equal(revised.seconds, 0);
    assert.equal(revised.revised, true);
    assert.equal(tasks.saveListeningProgress({ id: second, seconds: 1.75, seenAt: now + 1 }).saved, false);
    for (let count = 0; count < 100 && tasks.status(update.id).status !== 'complete'; count++) await delay(10);
    const duration = tasks.status(update.id).duration;
    assert.equal(tasks.saveListeningProgress({ id: update.id, seconds: duration + 100, seenAt: now + 2, finished: true }).saved, true);
    assert.equal(tasks.status(update.id).listening.seconds, duration);
    assert.equal(tasks.status(update.id).listening.finished, true);
  } finally {
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('整书预先校验每章并保持顺序，停止后不会发出排队章节的请求', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-book-queue-'));
  const audio = new AudioStore(undefined, 'narration-book-queue', temp);
  const config = snapshotConfig({ provider: 'custom' });
  const arrived = Promise.withResolvers();
  const calls = [];
  let blockSecond = true;
  const custom = { async *stream(text, voice, signal) {
    calls.push([text, voice]);
    if (blockSecond && text === '第二章。') {
      arrived.resolve();
      await delay(3000, undefined, { signal });
    }
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.1, 3500, 400) };
  } };
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
  try {
    assert.throws(() => tasks.startBook([{ script: '甲｜第一章。' }, { script: '非法章节' }], {}), /第 2 章/u);
    assert.equal(tasks.library().length, 0);
    assert.equal(calls.length, 0);
    const started = tasks.startBook([{ script: '甲｜第一章。' }, { script: '小甲｜第二章。' }, { script: '甲｜第三章。' }],
      { cast: { 甲: 'voice-a' }, aliases: { 小甲: '甲' } });
    assert.equal(started.chapterCount, 3);
    assert.deepEqual(tasks.status(started.id).chapters.map(chapter => chapter.status), ['rendering', 'queued', 'queued']);
    await arrived.promise;
    assert.deepEqual(calls, [['第一章。', 'voice-a'], ['第二章。', 'voice-a']]);
    assert.deepEqual(tasks.status(started.id).chapters.map(chapter => chapter.status), ['complete', 'rendering', 'queued']);
    await assert.rejects(tasks.exportBook(started.id, AbortSignal.timeout(200)), /请完成/u);
    assert.equal(tasks.cancelBook(started.id).stopped, 2);
    assert.equal(tasks.status(started.id).chapters.at(-1).status, 'cancelled');
    for (let count = 0; count < 80 && tasks.status(started.id).chapters[1].status === 'rendering'; count++) await delay(10);
    assert.equal(calls.length, 2);
    blockSecond = false;
    const resumed = tasks.retryBook(started.id);
    assert.equal(resumed.chapterCount, 2);
    for (let count = 0; count < 80 && tasks.status(resumed.id).chapters.some(chapter => chapter.status !== 'complete'); count++) {
      await delay(10);
    }
    const finished = tasks.status(resumed.id).chapters;
    assert.equal(finished[0].id, started.id);
    assert.deepEqual(finished.map(chapter => chapter.status), ['complete', 'complete', 'complete']);
    assert.deepEqual(calls, [['第一章。', 'voice-a'], ['第二章。', 'voice-a'], ['第二章。', 'voice-a'], ['第三章。', 'voice-a']]);
  } finally {
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

test('超过缓存容量的长书按章恢复排队，重启后可一次重试全部未完成章节', { timeout: 60_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-large-queue-'));
  const audio = new AudioStore(undefined, 'narration-large-queue', temp);
  let config = snapshotConfig({ provider: 'custom', customModel: 'submitted-model' });
  const startedFirst = Promise.withResolvers();
  const allowFirst = Promise.withResolvers();
  const startedSecond = Promise.withResolvers();
  const calls = [];
  let hold = true;
  const lines = Array.from({ length: 321 }, (_, index) => '航标编号 ' + (index + 1) + '。');
  const custom = { async *stream(text, voice, signal, settings) {
    calls.push({ text, voice, model: settings.customModel });
    if (hold && text === lines[0]) {
      startedFirst.resolve();
      await allowFirst.promise;
    }
    if (hold && text === lines[1]) {
      startedSecond.resolve();
      await delay(15_000, undefined, { signal });
    }
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.alloc(4800, 1) };
  } };
  const tts = new TTSService(() => config, audio, { custom });
  const create = () => new NarrationTasks(() => config, tts, audio);
  let tasks = create();
  try {
    const book = tasks.startBook(lines.slice(0, 40).map(line => ({ script: '甲｜' + line })),
      { draft: true, cast: { 甲: 'voice-a' } });
    for (let offset = 40; offset < lines.length; offset += 40) {
      tasks.startBook(lines.slice(offset, offset + 40).map(line => ({ script: '甲｜' + line })), { from: book.id });
    }
    const queued = tasks.publishBook(book.id);
    assert.equal(queued.chapterCount, lines.length);
    const chapters = tasks.status(queued.id).chapters;
    assert.equal(tasks.status(chapters[1].id).status, 'queued');
    assert.equal(tasks.status(chapters.at(-1).id).status, 'queued');
    assert.equal(tasks.cancel(chapters[10].id).status, 'cancelled');
    await startedFirst.promise;
    config = snapshotConfig({ provider: 'custom', customModel: 'post-restart-model' });
    allowFirst.resolve();
    await startedSecond.promise;
    assert.deepEqual(calls.map(call => call.model), ['submitted-model', 'submitted-model']);

    await tasks.dispose();
    hold = false;
    tasks = create();
    assert.equal(tasks.status(chapters[0].id).status, 'complete');
    assert.equal(tasks.status(chapters[2].id).status, 'failed');
    assert.equal(tasks.status(chapters[10].id).status, 'cancelled');
    const resumed = tasks.retryBook(queued.id);
    assert.equal(resumed.chapterCount, lines.length - 1);
    const tail = tasks.status(resumed.id).chapters.at(-1).id;
    // This test creates three revisions per chapter. Diagnose a stuck queue
    // separately from the wall time for a thousand local filesystem updates.
    let completed = 1;
    let advanced = performance.now();
    while (completed < lines.length) {
      const { chapters: current } = tasks.status(tail, 0, false);
      assert.equal(current.length, lines.length);
      const count = current.filter(chapter => chapter.status === 'complete').length;
      assert.ok(count >= completed, 'A completed chapter reverted to pending');
      assert.deepEqual(current.filter(chapter => ['failed', 'cancelled'].includes(chapter.status)), []);
      if (count > completed) {
        completed = count;
        advanced = performance.now();
      }
      assert.ok(performance.now() - advanced < 5000, 'Queue stalled after ' + completed + ' chapters');
      if (completed < lines.length) await delay(40);
    }
    const finished = tasks.status(resumed.id).chapters;
    assert.equal(finished.length, lines.length);
    assert.ok(finished.every(chapter => chapter.status === 'complete'));
    assert.equal(finished[0].id, queued.id);
    assert.deepEqual(calls.slice(2).map(call => call.text), lines.slice(1));
    assert.ok(calls.every(call => call.voice === 'voice-a'));
  } finally {
    allowFirst.resolve();
    await tasks.dispose();
    audio.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 开场的三个短旁白合批，超过开场预算的旁白保持独立', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-opening-batch-'));
  const audio = new AudioStore(undefined, 'narration-opening-batch', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const groups = [];
  const tasks = new NarrationTasks(() => config, { async synthesizeEdgeNarration(lines) {
    groups.push(lines);
    throw new Error('test abort after grouping');
  } }, audio);
  try {
    const endings = ['小李答：', '外面传来一阵细密的雨声，年轻的船工把河灯一一放进水里，潮水托着纸船缓缓往桥洞下漂去。'];
    for (const ending of endings) {
      const task = tasks.start({ script: `旁白｜雨停了。\n甲｜“走吧。”\n旁白｜小周回头：\n乙｜“好。”\n旁白｜${ending}` });
      for (let count = 0; count < 80 && tasks.status(task.id).status === 'rendering'; count++) await delay(10);
    }
    const openings = groups.filter(lines => lines[0] === '雨停了。');
    assert.deepEqual(openings, [['雨停了。', '小周回头：', '小李答：'], ['雨停了。', '小周回头：']]);
    assert.ok(groups.some(lines => lines.includes(endings[1])));
    for (const [opening, extra, together] of [['风'.repeat(24), '水'.repeat(20), true],
      ['风'.repeat(24), '水'.repeat(21), false], ['风'.repeat(25), '水', false]]) {
      groups.length = 0;
      const task = tasks.start({ script: `旁白｜${opening}\n甲｜“走吧。”\n旁白｜${extra}` });
      await tasks.waitForProgress(task.id, 0, AbortSignal.timeout(3000));
      assert.deepEqual(groups[0], together ? [opening, extra] : [opening]);
    }
  } finally {
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

async function edgeBatchFixture(calls) {
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  return { async *stream(text, voice) {
    const lines = text.split('\n\n');
    calls.push({ voice, lines });
    // Use pauses in the local MP3 at 0.70 s and 4.00 s to exercise the real decoder and splitter.
    const spans = [[0.13, 0.52], [0.88, 3.70], [4.30, 7.38]];
    const cues = lines.map((line, i) => ({ text: line, start: spans[i][0], end: spans[i][1] }));
    yield { mime: 'audio/mpeg', data: mp3, cues };
  } };
}

test('Edge 工作台示例的七段原文按音色合为三次请求，播放仍按原文顺序', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-example-'));
  const audio = new AudioStore(undefined, 'narration-edge-example', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const source = '男生开口：“船快到了。”女生反问，“你确定吗？”\n“听，”男生抬起手，压低声音说道，“是汽笛声。”';
  const input = resolveNarrationInput({ source, autoRoles: true }, () => undefined);
  const calls = [];
  const edge = await edgeBatchFixture(calls);
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { edge }), audio);
  try {
    const { id, cast } = tasks.start(input);
    const deadline = AbortSignal.timeout(10_000);
    let result = tasks.status(id);
    while (result.status === 'rendering') {
      await tasks.waitForProgress(id, result.ready, deadline);
      result = tasks.status(id);
    }
    assert.equal(result.status, 'complete', result.error);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].voice, cast.旁白);
    assert.deepEqual(Object.fromEntries(calls.map(({ voice, lines }) => [voice, lines])), {
      [cast.旁白]: ['男生开口：', '女生反问，', '男生抬起手，压低声音说道，'],
      [cast.男生]: ['“船快到了。”', '“听，”', '“是汽笛声。”'],
      [cast.女生]: ['“你确定吗？”'],
    });
    assert.deepEqual(result.parts.map(part => part.role), ['旁白', '男生', '旁白', '女生', '男生', '旁白', '男生']);
    assert.equal(result.parts.map(part => part.text).join(''), source.replace('\n', ''));
    assert.ok(result.parts.every(part => part.duration > 0 && part.voice === cast[part.role]));
  } finally {
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 同一窗口的重复台词只按音色请求一次，后续失败时已播的每次出现都保留', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-repetitions-'));
  const audio = new AudioStore(undefined, 'narration-edge-repetitions', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const cast = { 甲: 'zh-CN-YunyangNeural', 乙: 'zh-CN-XiaoxiaoNeural', 丙: 'zh-CN-YunyangNeural' };
  const script = '甲｜这里。\n乙｜这里。\n丙｜这里。\n乙｜等我。\n甲｜天黑了。\n乙｜这里。\n丙｜小心。\n甲｜这里。\n丙｜再见。';
  const calls = [];
  const saved = audio.saveRaw('echo.wav', buildWav16(tone(24000, 0.1, 500, 350), 24000));
  const clip = { filename: saved.name, audioUrl: saved.url, duration: 0.1 };
  const tasks = new NarrationTasks(() => config, { async synthesizeEdgeNarration(lines, voice, _config, _signal, { opening, onClip }) {
    calls.push({ voice, lines, opening });
    if (opening) {
      onClip(0, clip);
      throw new Error('开场合批的第二句失败');
    }
    return lines.map(() => clip);
  } }, audio);
  try {
    const { id } = tasks.start({ script, cast, pauseMs: 250 });
    const deadline = AbortSignal.timeout(5000);
    let result = tasks.status(id);
    while (result.status === 'rendering') {
      await tasks.waitForProgress(id, result.ready, deadline);
      result = tasks.status(id);
    }
    assert.deepEqual(calls, [
      { voice: cast.甲, lines: ['这里。', '天黑了。', '小心。'], opening: true },
      { voice: cast.乙, lines: ['这里。', '等我。'], opening: false },
      { voice: cast.甲, lines: ['再见。'], opening: false },
    ]);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /第 5 段（甲）.*第二句失败/u);
    assert.deepEqual(result.parts.map(part => part.role), ['甲', '乙', '丙', '乙']);
    assert.deepEqual(result.parts.map(part => part.pauseBefore), [0, 0.25, 0.25, 0.25]);
    const preview = tasks.serveArchivedAudio(new Request(new URL(result.previewUrl, 'http://localhost')));
    assert.equal(parseWav(Buffer.from(await preview.arrayBuffer())).data.length, 4 * 4800 + 3 * 12000);
  } finally {
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 重复台词的临时缓存被清理后，直接从本章已写入的音频恢复', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-eviction-'));
  const audio = new AudioStore(undefined, 'narration-edge-eviction', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const second = Promise.withResolvers();
  const calls = [];
  const tasks = new NarrationTasks(() => config, {
    async synthesizeEdgeNarration(lines, voice, _config, _signal, { opening }) {
      calls.push(...lines);
      if (!opening) await second.promise;
      const file = audio.saveRaw(opening ? 'first.wav' : 'second.wav',
        buildWav16(tone(24000, 0.1, 500, opening ? 350 : 550), 24000));
      return [{ filename: file.name, audioUrl: file.url, duration: 0.1 }];
    },
  }, audio);
  try {
    const { id } = tasks.start({ script: '甲｜到了。\n乙｜哪里？\n甲｜到了。', pauseMs: 250,
      cast: { 甲: 'zh-CN-YunyangNeural', 乙: 'zh-CN-XiaoxiaoNeural' } });
    const signal = AbortSignal.timeout(5000);
    await tasks.waitForProgress(id, 0, signal);
    const path = join(audio.directory, 'first.wav');
    const original = await readFile(path);
    await rm(path);
    second.resolve();
    let result = tasks.status(id);
    while (result.status === 'rendering') {
      await tasks.waitForProgress(id, result.ready, signal);
      result = tasks.status(id);
    }
    assert.equal(result.status, 'complete', result.error);
    assert.deepEqual(result.parts.map(part => part.pauseBefore), [0, 0.25, 0.25]);
    assert.deepEqual(await readFile(path), original);
    assert.deepEqual(calls, ['到了。', '哪里？']);
  } finally {
    second.resolve();
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 重启后改整书读音，后章先复用原音频，不提前合成未改的台词', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-archive-'));
  const archive = join(temp, 'archive');
  const config = snapshotConfig({ provider: 'edge' });
  const calls = [];
  const edge = await edgeBatchFixture(calls);
  const open = () => {
    const audio = new AudioStore(undefined, 'narration-edge-archive', temp);
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { edge }), audio, undefined, archive);
    return { tasks, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  let runtime = open();
  const secondChapter = async id => {
    const { tasks } = runtime;
    const deadline = AbortSignal.timeout(10_000);
    for (const chapter of tasks.status(id).chapters) {
      let result = tasks.status(chapter.id);
      while (result.status === 'queued' || result.status === 'rendering') {
        if (result.status === 'queued') await delay(10, undefined, { signal: deadline });
        else await tasks.waitForProgress(chapter.id, result.ready, deadline);
        result = tasks.status(chapter.id);
      }
      assert.equal(result.status, 'complete', result.error);
      if (chapter.chapter === 2) return result;
    }
    assert.fail('缺少第二章');
  };
  try {
    const cast = { 旁白: 'zh-CN-YunyangNeural', 甲: 'zh-CN-XiaoxiaoNeural' };
    const book = runtime.tasks.startBook([{ script: '旁白｜落雨了。\n甲｜前往长乐。' },
      { script: '甲｜灯还亮着。\n旁白｜走近了。\n甲｜长乐到了。' }], { cast });
    const original = await secondChapter(book.id);
    assert.deepEqual(calls.filter(call => call.voice === cast.甲).map(call => call.lines),
      [['前往长乐。', '灯还亮着。', '长乐到了。']]);
    await runtime.close();
    calls.length = 0;
    runtime = open();
    const edit = runtime.tasks.pronounceBook(book.id, '长乐=昌乐');
    assert.equal(edit.chapterCount, 2);
    const revised = await secondChapter(edit.id);
    assert.deepEqual(calls.flatMap(call => call.lines), ['前往昌乐。', '昌乐到了。']);
    const firstClip = async chapter => {
      const wav = parseWav(await readFile(join(archive, 'novel_' + chapter.id + '.wav')));
      return wav.data.subarray(0, Math.round(chapter.parts[0].duration * wav.sampleRate) * 2);
    };
    assert.deepEqual(await firstClip(revised), await firstClip(original));
  } finally {
    await runtime.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 跨章只预合成相同音色，跳过已停止的章节并复用提前生成的台词', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-book-lookahead-'));
  const audio = new AudioStore(undefined, 'narration-edge-book-lookahead', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const { name, url } = audio.saveRaw('book_fixture.wav', buildWav16(Buffer.alloc(4800), 24000));
  const clip = { filename: name, audioUrl: url, audioLen: 0.1, duration: 0.1 };
  const nonOpeningReady = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requested = [];
  const seen = new Set();
  const tts = { async synthesizeEdgeNarration(lines, voice, _config, _signal, { opening, lookahead }) {
    if (opening) assert.deepEqual(lookahead, []);
    if (lines[0] === '出发吧。') {
      nonOpeningReady.resolve(lookahead.map(part => part.text));
      await release.promise;
    }
    const fresh = [...lines, ...lookahead.filter(part => part.wanted()).map(part => part.text)].filter(text => {
      const key = voice + ':' + text;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length) requested.push({ voice, fresh });
    return lines.map(() => clip);
  } };
  const tasks = new NarrationTasks(() => config, tts, audio);
  try {
    const { id } = tasks.startBook([{ script: '旁白｜夜深了。\n甲｜出发吧。' },
      { script: '旁白｜天亮了。\n甲｜从这里走。\n旁白｜桥上。\n甲｜再见。\n旁白｜回头。\n甲｜出发吧。' },
      { script: '旁白｜到了。\n甲｜再见。' }], {});
    const chapters = tasks.status(id).chapters;
    assert.deepEqual(await nonOpeningReady.promise, ['从这里走。', '再见。']);
    tasks.cancel(chapters[1].id);
    release.resolve();
    for (let count = 0; count < 80 && tasks.status(chapters[2].id).status !== 'complete'; count++) await delay(10);
    assert.deepEqual(tasks.status(id).chapters.map(chapter => chapter.status), ['complete', 'cancelled', 'complete']);
    const actorVoice = tasks.status(id).cast.甲;
    assert.deepEqual(requested.filter(request => request.voice === actorVoice).map(request => request.fresh), [['出发吧。', '再见。']]);
    assert.deepEqual(tasks.status(chapters[2].id).parts.map(part => part.text), ['到了。', '再见。']);
  } finally {
    release.resolve();
    await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

function tone(rate, seconds, level, hz, edgeSilence = 0) {
  const data = Buffer.alloc(Math.round(rate * (seconds + edgeSilence * 2)) * 2);
  const start = Math.round(rate * edgeSilence);
  for (let n = 0; n < seconds * rate; n++) {
    data.writeInt16LE(Math.round(level * Math.sin(2 * Math.PI * hz * n / rate)), (start + n) * 2);
  }
  return data;
}

function peak(data) {
  let level = 0;
  for (let n = 0; n < data.length; n += 2) level = Math.max(level, Math.abs(data.readInt16LE(n)));
  return level;
}

test('小说音频处理拉近音量、修剪长静音，并在降采样时衰减超出目标频带的成分', () => {
  const quiet = masterNarrationPcm(tone(24000, 0.3, 2400, 500, 0.5), 24000);
  const loud = masterNarrationPcm(tone(24000, 0.3, 16000, 500, 0.5), 24000);
  assert.equal(quiet.length, Math.round(0.6 * 48000));
  assert.equal(quiet.length, loud.length);
  assert.ok(Math.abs(20 * Math.log10(peak(quiet) / peak(loud))) < 0.1);
  const inBand = masterNarrationPcm(tone(48000, 0.1, 16000, 500), 48000, 24000);
  const outOfBand = masterNarrationPcm(tone(48000, 0.1, 16000, 18000), 48000, 24000);
  assert.equal(inBand.length, 4800);
  assert.ok(peak(inBand) > 15000);
  // Disregard the filter's transient at the artificially abrupt start of the test tone.
  assert.ok(peak(outOfBand.subarray(96, -96)) < 1100);
});

test('小说为低噪声的安静音色补足响度，并平滑已有的片段边界', () => {
  const rate = 24000;
  const quiet = masterNarrationPcm(tone(rate, 0.36, 480, 500, 0.2), rate);
  const loud = masterNarrationPcm(tone(rate, 0.36, 16000, 500, 0.2), rate);
  assert.ok(Math.abs(20 * Math.log10(peak(quiet) / peak(loud))) < 3);

  const stationary = Buffer.alloc(rate * 2 / 5);
  for (let offset = 0; offset < stationary.length; offset += 2) stationary.writeInt16LE(480, offset);
  const faded = masterNarrationPcm(stationary, rate);
  assert.equal(faded.length, stationary.length);
  assert.equal(faded.readInt16LE(0), 0);
  assert.equal(faded.readInt16LE(faded.length - 2), 0);
  assert.ok(peak(faded) <= 480 * 2.6);
});

test('自定义 TTS 的 16 kHz 和 48 kHz WAV 音色可合成到同一个章节', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-mixed-rate-'));
  const audio = new AudioStore(undefined, 'narration-mixed-rate', temp);
  const config = snapshotConfig({ provider: 'custom', customBaseUrl: 'http://127.0.0.1:39999/v1', customFormat: 'wav' });
  const requests = [];
  const custom = new CustomSpeechProvider(() => config, undefined, async (url, request) => {
    assert.equal(url.pathname, '/v1/audio/speech');
    const { voice, response_format: format } = JSON.parse(request.body);
    const rate = voice === 'voice-1' ? 16000 : 48000;
    assert.equal(format, 'wav');
    requests.push({ voice, rate });
    return new Response(buildWav16(tone(rate, 0.28, 9000, 500, 0.5), rate), { headers: { 'Content-Type': 'audio/wav' } });
  });
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
  try {
    const { id } = tasks.start({ script: '甲｜第一句。\n乙｜第二句。', cast: { 甲: 'voice-1', 乙: 'voice-2' } });
    for (let attempt = 0; attempt < 200 && tasks.status(id).status === 'rendering'; attempt++) await delay(10);
    const status = tasks.status(id);
    assert.equal(status.status, 'complete', status.error);
    assert.deepEqual(requests.map(request => request.rate).sort(), [16000, 48000]);
    for (const part of status.parts) {
      const file = await audio.serve(new Request(new URL(part.url, 'http://localhost'))).arrayBuffer();
      assert.equal(parseWav(Buffer.from(file)).sampleRate, 24000);
    }
    const file = await tasks.serveArchivedAudio(new Request(new URL(status.audioUrl, 'http://localhost'))).arrayBuffer();
    const wav = parseWav(Buffer.from(file));
    assert.equal(wav.sampleRate, 24000);
    assert.equal(wav.data.length, Math.round(status.duration * 48000));
    assert.ok(status.duration >= 1.15 && status.duration <= 1.26, String(status.duration));
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

for (const concurrency of [1, 2, 4]) {
  test(`自定义 TTS 保持 ${concurrency} 路并发限制，按原文顺序发布音频`, { timeout: 5000 }, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'narration-custom-lookahead-'));
    const audio = new AudioStore(undefined, 'narration-custom-lookahead', temp);
    let config = snapshotConfig({ provider: 'custom', customNarrationConcurrency: concurrency === 2 ? undefined : concurrency });
    const lines = ['开场。', '第二句。', '第三句。', '第四句。', '第五句。', '最后一句。'];
    const cast = { 甲: 'voice-1', 乙: 'voice-2' };
    const releaseOpening = Promise.withResolvers();
    const openingStarted = Promise.withResolvers();
    const buffered = Promise.withResolvers();
    const calls = [];
    let inFlight = 0;
    let peakRequests = 0;
    const custom = { async *stream(text, voice) {
      calls.push([text, voice]);
      peakRequests = Math.max(peakRequests, ++inFlight);
      try {
        if (text === lines[0]) {
          openingStarted.resolve();
          await releaseOpening.promise;
        }
        yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 0.24, 4000, 400) };
      } finally {
        inFlight--;
        if (text === lines[concurrency]) buffered.resolve();
      }
    } };
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
    try {
      const script = lines.map((text, index) => (index % 2 ? '乙｜' : '甲｜') + text).join('\n');
      const { id } = tasks.start({ script, cast });
      if (concurrency === 1) {
        await openingStarted.promise;
        await delay(50);
      } else {
        assert.equal(await Promise.race([buffered.promise.then(() => true), delay(2000, false, { ref: false })]), true);
      }
      assert.equal(tasks.status(id).ready, 0);
      assert.equal(calls.length, concurrency === 1 ? 1 : concurrency + 1);
      releaseOpening.resolve();
      for (let attempt = 0; attempt < 150 && tasks.status(id).status === 'rendering'; attempt++) await delay(10);
      const status = tasks.status(id);
      assert.equal(status.status, 'complete', status.error);
      const expected = lines.map((text, index) => [text, index % 2 ? cast.乙 : cast.甲]);
      assert.deepEqual(calls, expected);
      assert.deepEqual(status.parts.map(part => [part.text, part.voice]), expected);
      assert.equal(peakRequests, concurrency);
      const before = calls.length;
      config = snapshotConfig({ provider: 'custom', customNarrationConcurrency: concurrency === 1 ? 4 : 1 });
      const replay = tasks.start({ from: id }).id;
      for (let attempt = 0; attempt < 150 && tasks.status(replay).status === 'rendering'; attempt++) await delay(10);
      assert.equal(tasks.status(replay).status, 'complete');
      assert.equal(calls.length, before);
    } finally {
      releaseOpening.resolve();
      await tasks.dispose();
      audio.dispose();
      await rm(temp, { recursive: true, force: true });
    }
  });
}

test('Edge 合批仅在词时间戳覆盖原台词且中间有停顿时切分', () => {
  const lines = ['风停了。', '上船吧。'];
  const cues = [{ text: '风停', start: 0.02, end: 0.25 }, { text: '了', start: 0.25, end: 0.5 },
    { text: '上船', start: 0.8, end: 1 }, { text: '吧', start: 1, end: 1.2 }];
  assert.deepEqual(edgeNarrationCuts(lines, cues), [0.65]);
  assert.equal(edgeNarrationCuts(['风变了。', lines[1]], cues), undefined);
  assert.equal(edgeNarrationCuts(lines, cues.map((cue, index) => index === 2 ? { ...cue, start: 0.55 } : cue)), undefined);
});

test('Edge 合批时间戳对不上时按原文逐段生成', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-retry-'));
  const audio = new AudioStore(undefined, 'narration-edge-retry', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const requests = [];
  const edge = { async *stream(text, voice) {
    requests.push([text, voice]);
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  const tts = new TTSService(() => config, audio, { edge });
  const voice = 'zh-CN-XiaoxiaoNeural';
  try {
    const results = await tts.synthesizeEdgeNarration(['风停了。', '水退了。'], voice, config, AbortSignal.timeout(5000));
    assert.deepEqual(requests, [['风停了。\n\n水退了。', voice], ['风停了。', voice], ['水退了。', voice]]);
    assert.equal(results.length, 2);
    assert.ok(results.every(part => part.duration > 1 && part.filename.endsWith('.wav')));
    await tts.synthesizeEdgeNarration(['有人走来。'], voice, config, AbortSignal.timeout(5000), {
      lookahead: [{ text: '后章的台词。', wanted: () => true }],
    });
    assert.deepEqual(requests.slice(3), [['有人走来。\n\n后章的台词。', voice], ['有人走来。', voice]]);
    let wanted = true;
    const waiting = tts.synthesizeEdgeNarration(['马上出发。'], voice, config, AbortSignal.timeout(5000), {
      lookahead: [{ text: '已经停止的台词。', wanted: () => wanted }],
    });
    await delay(20);
    wanted = false;
    await waiting;
    assert.deepEqual(requests.slice(5), [['马上出发。', voice]]);
  } finally { audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('Edge 合批返回静音台词时只补做缺失的那一句',
  { skip: process.env.DSH_GSV_TEST_M4B !== '1' }, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'narration-edge-silence-'));
    const audio = new AudioStore(undefined, 'narration-edge-silence', temp);
    const config = snapshotConfig({ provider: 'edge' });
    try {
      const wav = join(temp, 'batch.wav');
      const mp3 = join(temp, 'batch.mp3');
      const pcm = Buffer.alloc(24000 * 2 * 2);
      tone(24000, 0.4, 3500, 400).copy(pcm);
      await writeFile(wav, buildWav16(pcm, 24000));
      await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', wav, '-c:a', 'libmp3lame', mp3]);
      const batch = await readFile(mp3);
      const recovered = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
      const lines = ['风停了。', '水退了。'];
      const requests = [];
      const edge = { async *stream(text) {
        requests.push(text);
        if (text === lines.join('\n\n')) {
          yield { mime: 'audio/mpeg', data: batch, cues: [
            { text: '风停了', start: 0.04, end: 0.4 }, { text: '水退了', start: 1.4, end: 1.75 },
          ] };
        } else yield { mime: 'audio/mpeg', data: recovered };
      } };
      const tts = new TTSService(() => config, audio, { edge });
      const results = await tts.synthesizeEdgeNarration(lines, 'zh-CN-XiaoxiaoNeural', config, AbortSignal.timeout(5000));
      assert.deepEqual(requests, [lines.join('\n\n'), lines[1]]);
      assert.equal(results.length, 2);
      assert.ok(results[0].duration < 1 && results[1].duration > 1);
    } finally { audio.dispose(); await rm(temp, { recursive: true, force: true }); }
  });

test('Edge 首段响应完成前不会并发请求其他角色', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-opening-exclusive-'));
  const audio = new AudioStore(undefined, 'narration-edge-opening-exclusive', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const opened = Promise.withResolvers();
  const release = Promise.withResolvers();
  const abort = new AbortController();
  const calls = [];
  const edge = { async *stream(text) {
    calls.push(text);
    if (text === '开场。') {
      opened.resolve();
      await release.promise;
    }
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  const tts = new TTSService(() => config, audio, { edge });
  const opening = tts.synthesizeEdgeNarration(['开场。'], 'zh-CN-YunyangNeural', config, abort.signal, { opening: true });
  const following = opened.promise.then(() =>
    tts.synthesizeEdgeNarration(['请看这里。'], 'zh-CN-XiaoxiaoNeural', config, abort.signal));
  const complete = Promise.all([opening, following]);
  try {
    await opened.promise;
    await delay(750);
    assert.deepEqual(calls, ['开场。']);
    release.resolve();
    await complete;
    assert.deepEqual(calls, ['开场。', '请看这里。']);
  } finally {
    release.resolve(); abort.abort(); await complete.catch(() => {});
    audio.dispose(); await rm(temp, { recursive: true, force: true });
  }
});

test('Edge 限流退避结束后先发首段，恢复期间不同音色依次请求', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-priority-'));
  const audio = new AudioStore(undefined, 'narration-edge-priority', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const calls = [];
  let openingFinished;
  const throttled = Promise.withResolvers();
  const abort = new AbortController();
  const edge = { async *stream(text) {
    calls.push({ text, at: Date.now() });
    if (calls.length === 1) {
      throttled.resolve();
      throw new Error('Unexpected server response: 429');
    }
    if (text === '开场。') {
      await delay(800);
      openingFinished = Date.now();
    }
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  const tts = new TTSService(() => config, audio, { edge });
  const voice = 'zh-CN-XiaoxiaoNeural';
  try {
    const background = tts.synthesizeEdgeNarration(['后续。'], voice, config, abort.signal);
    await throttled.promise;
    await delay(30);
    const opening = tts.synthesizeEdgeNarration(['开场。'], 'zh-CN-YunxiNeural', config, abort.signal, { opening: true });
    await Promise.all([background, opening]);
    assert.deepEqual(calls.map(call => call.text), ['后续。', '开场。', '后续。']);
    assert.ok(calls[1].at - calls[0].at >= 3450, 'The opening must respect the shared cooldown');
    assert.ok(calls[2].at - openingFinished >= 600, 'The next voice must wait for completion and recovery pacing');
    await assert.rejects(tts.synthesizeEdgeNarration(['还在限流。'], voice, { ...config, timeout: 150 }, abort.signal),
      /Edge 限流（429），等待语音超时/u);
    assert.equal(calls.length, 3);
  } finally { abort.abort(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('Edge 合批两次遇到 429 后遵守退避拆分请求，并提前发布可播片段', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-batch-limited-'));
  const audio = new AudioStore(undefined, 'narration-edge-batch-limited', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const calls = [];
  const order = [];
  const edge = { async *stream(text) {
    calls.push({ text, at: Date.now() });
    order.push(text);
    if (text.includes('\n')) throw new Error('Unexpected server response: 429');
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  const tts = new TTSService(() => config, audio, { edge });
  try {
    const results = await tts.synthesizeEdgeNarration(['前段。', '后段。'], 'zh-CN-XiaoxiaoNeural', config,
      AbortSignal.timeout(25000), { onClip: (index, clip) => {
        assert.ok(clip.duration > 0);
        order.push('ready ' + index);
      } });
    assert.equal(results.length, 2);
    assert.deepEqual(order, ['前段。\n\n后段。', '前段。\n\n后段。', '前段。', 'ready 0', '后段。', 'ready 1']);
    assert.ok(calls[1].at - calls[0].at >= 3450);
    assert.ok(calls[2].at - calls[1].at >= 6950);
  } finally { audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('Edge 合批遇空音频和超时后拆为原音色的单句请求', { timeout: 12_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-empty-batch-'));
  const audio = new AudioStore(undefined, 'narration-edge-empty-batch', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const voice = 'zh-CN-YunxiNeural';
  const both = '先收好伞。\n\n马上出发。';
  const calls = [];
  const ready = [];
  const edge = { async *stream(text, requested, _signal, timeoutMs) {
    calls.push([text, requested, timeoutMs]);
    if (text === both) {
      if (calls.length === 1) return;
      yield { mime: 'audio/mpeg', data: mp3.subarray(0, 192) };
      throw new Error('Timed out waiting for Edge TTS');
    }
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  try {
    const tts = new TTSService(() => config, audio, { edge });
    const clips = await tts.synthesizeEdgeNarration(['先收好伞。', '马上出发。'], voice, config,
      AbortSignal.timeout(10_000), { onClip: index => ready.push(index) });
    assert.deepEqual(ready, [0, 1]);
    assert.ok(clips.every(clip => clip.duration > 0));
    assert.deepEqual(calls, [both, both, '先收好伞。', '马上出发。'].map(text => [text, voice, 7500]));
  } finally { audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('Edge 持续空音频时保留已播片段，续做只用原音色补缺失台词', { timeout: 16_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-edge-empty-resume-'));
  const audio = new AudioStore(undefined, 'narration-edge-empty-resume', temp);
  const config = snapshotConfig({ provider: 'edge' });
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const cast = { 旁白: 'zh-CN-YunyangNeural', 甲: 'zh-CN-XiaoxiaoNeural' };
  const calls = [];
  let empty = true;
  const edge = { async *stream(text, voice) {
    calls.push([text, voice]);
    if (empty && text === '后续。') return;
    yield { mime: 'audio/mpeg', data: mp3 };
  } };
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { edge }), audio);
  const wait = async id => {
    for (let n = 0; n < 200; n++) {
      const status = tasks.status(id);
      if (status.status !== 'rendering') return status;
      await delay(50);
    }
    assert.fail('Narration did not finish');
  };
  try {
    const id = tasks.start({ script: '旁白｜开头。\n甲｜后续。', cast }).id;
    const partial = await wait(id);
    assert.equal(partial.status, 'failed');
    assert.equal(partial.ready, 1);
    assert.match(partial.error, /第 2 段.*未返回音频/u);
    const audioBytes = async url => Buffer.from(await (await tasks.serveArchivedAudio(new Request(new URL(url, 'http://localhost')))).arrayBuffer());
    const prefix = parseWav(await audioBytes(partial.previewUrl)).data;
    assert.ok(prefix.length > 0);
    assert.deepEqual(calls.slice(1), Array.from({ length: 4 }, () => ['后续。', cast.甲]));
    empty = false;
    const beforeRetry = calls.length;
    const finished = await wait(tasks.start({ from: id }).id);
    assert.equal(finished.status, 'complete');
    assert.deepEqual(calls.slice(beforeRetry), [['后续。', cast.甲]]);
    const complete = parseWav(await audioBytes(finished.audioUrl)).data;
    assert.deepEqual(complete.subarray(0, prefix.length), prefix);
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('小说规划保持正文、合并角色别名，并拒绝遗漏和不适用音色', () => {
  const config = snapshotConfig({ provider: 'edge' });
  const input = { script: fixture, aliases: { 老青: '阿青' }, source: '雨停了。“走吧。我来带路。” “等一下。”' };
  const plan = planNarration(input, config);
  assert.deepEqual(plan.parts.map(part => part.role), ['旁白', '阿青', '小李']);
  assert.equal(new Set(plan.parts.map(part => part.voice)).size, 3);
  assert.throws(() => planNarration({ ...input, source: '雨停了。走吧。' }, config), /与原文不一致/u);
  assert.throws(() => planNarration({ ...input, cast: { 小李: 'stella' } }, config), /当前提供方不可用/u);
  const aliasVoice = planNarration({ ...input, cast: { 老青: 'zh-CN-YunxiNeural' } }, config);
  assert.equal(aliasVoice.cast.阿青, 'zh-CN-YunxiNeural');
  assert.equal(aliasVoice.bookCast.老青, undefined);
  assert.doesNotThrow(() => planNarration({ script: "旁白｜He said\n阿青｜I'm now here.\n旁白｜她说：\n小李｜走吧。\n旁白｜说完转身。",
    source: 'He said “I’m now here.” 她说：‘走吧。’说完转身。' }, config));
  assert.throws(() => planNarration({ script: '阿青｜Come nowhere.',
    source: '“Come now here.”' }, config), /与原文不一致/u);
  const intro = '夜里的街上只剩一盏灯，远处的店主还在捡散落的书。门口豁然多出一辆老式自行车，旧车筐里躺着一张车票。';
  assert.equal(planNarration({ script: '旁白｜' + intro }, config).parts[0].text, '夜里的街上只剩一盏灯，远处的店主还在捡散落的书。');
  const custom = snapshotConfig({ provider: 'custom' });
  const customOpening = planNarration({ script: '旁白｜' + intro }, custom).parts;
  assert.equal(customOpening[0].text, '夜里的街上只剩一盏灯，远处的店主还在捡散落的书。');
  assert.equal(customOpening.map(({ text }) => text).join(''), intro);
  const short = '桌上还有一封信，旁边搁着一双旧手套。';
  assert.equal(planNarration({ script: '旁白｜' + short }, custom).parts.length, 1);
  const local = snapshotConfig({ provider: 'gsv', voices: [{ name: '旁白', speakerAudioPath: 'a.wav', promptAudioPath: 'a.wav' }] });
  assert.ok(planNarration({ script: '旁白｜' + intro }, local).parts[0].text.length <= 34);
  assert.ok(planNarration({ script: '旁白｜' + intro }, local, { shortGsvOpening: false }).parts[0].text.length > 34);
});

test('从旧章节续写仍沿用全书最近的角色音色与别名', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-book-cast-'));
  const audio = new AudioStore(undefined, 'narration-book-cast', temp);
  const config = snapshotConfig({ provider: 'custom' });
  const custom = { async *stream() {
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: tone(24000, 1 / 120, 3500, 400) };
  } };
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
  const wait = async id => {
    for (let n = 0; n < 100; n++) {
      const current = tasks.status(id);
      if (current.status === 'complete') return current;
      assert.equal(current.status, 'rendering', current.error);
      await delay(10);
    }
    assert.fail('Narration did not finish');
  };
  try {
    assert.throws(() => tasks.start({ script: '旁白｜开场。', nextChapter: true }), /已有章节/u);
    const first = await wait(tasks.start({ title: '开场', script: '林乔｜开场。', cast: { 林乔: 'voice-first' },
      aliases: { 小林: '林乔' } }).id);
    assert.throws(() => tasks.start({ from: first.id, nextChapter: true }), /下一章/u);
    const second = await wait(tasks.start({ from: first.id, nextChapter: true, script: '小林｜接着说。\n陆川｜我来了。',
      cast: { 小林: 'voice-new', 陆川: 'voice-lu' }, aliases: { 川哥: '陆川' } }).id);
    assert.equal(second.title, '第 2 章');
    assert.equal(second.cast.林乔, 'voice-new');
    const third = await wait(tasks.start({ from: first.id, nextChapter: true,
      script: '川哥｜别急。\n小林｜我知道。' }).id);
    assert.equal(third.title, '第 3 章');
    assert.deepEqual(third.cast, { 陆川: 'voice-lu', 林乔: 'voice-new' });
    const context = tasks.context(first.id);
    assert.deepEqual(context.cast, { 林乔: 'voice-first' });
    assert.deepEqual(context.bookCast, { 林乔: 'voice-new', 陆川: 'voice-lu' });
    assert.deepEqual(context.aliases, { 小林: '林乔', 川哥: '陆川' });
    assert.deepEqual(context.chapters.map(chapter => chapter.id), [first.id, second.id, third.id]);
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('从归档恢复超过 300 章的目录，全书可续写并按章序导出', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-long-book-'));
  const archive = join(temp, 'archive');
  const config = snapshotConfig({ provider: 'custom' });
  const audio = new AudioStore(undefined, 'long-book', temp);
  const custom = { async *stream() {
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.from([8, 0]) };
  } };
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio, undefined, archive);
  try {
    await mkdir(archive);
    const book = randomUUID();
    const count = 307;
    let previous;
    async function save(id, chapter, started, sample) {
      const filename = 'novel_' + id + '.wav';
      const data = Buffer.alloc(2);
      data.writeInt16LE(sample);
      await writeFile(join(archive, filename), buildWav16(data, 24000));
      const cast = { 旁白: 'voice-long-book' };
      const value = { id, chapter, started, filename, book, provider: 'custom', format: 'wav', status: 'complete',
        input: { provider: 'custom', cast, script: '旁白｜小节。' }, parts: [],
        plan: { parts: [], cast, title: '第 ' + chapter + ' 章' } };
      await writeFile(join(archive, id + '.json'), JSON.stringify(value));
    }
    for (let chapter = 1; chapter <= count; chapter++) {
      previous = chapter === 1 ? book : randomUUID();
      await save(previous, chapter, chapter + 10, chapter);
    }
    // A revision that finished writing late must not replace a newer chapter start.
    await save(randomUUID(), count, 1, -5);
    await tasks.ready();
    const listing = tasks.status(previous).chapters;
    assert.equal(listing.length, count);
    assert.equal(listing[0].id, book);
    assert.equal(listing.at(-1).id, previous);
    assert.equal(tasks.library()[0].id, previous);
    const { id } = tasks.start({ from: book, nextChapter: true, script: '旁白｜继续。' });
    for (let attempt = 0; attempt < 100 && tasks.status(id).status === 'rendering'; attempt++) await delay(10);
    const status = tasks.status(id);
    assert.equal(status.chapter, count + 1);
    assert.equal(status.status, 'complete', status.error);
    assert.equal(status.chapters.length, count + 1);
    const exported = await tasks.exportBook(id, AbortSignal.timeout(5000));
    const file = await tasks.serveBook(new Request(new URL(exported.audioUrl, 'http://localhost')));
    const wav = parseWav(Buffer.from(await file.arrayBuffer()));
    assert.equal(wav.data.length, (count + 1) * 2);
    for (let index = 0; index < count; index++) assert.equal(wav.data.readInt16LE(index * 2), index + 1);
    assert.equal(wav.data.readInt16LE(count * 2), 8);
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('超过 4 GiB 的全书按 RF64 下载，重启后同一地址可从 4 GiB 之后继续读取', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-long-wav-'));
  const archive = join(temp, 'archive');
  const config = snapshotConfig({ provider: 'custom' });
  const headerBytes = 80;
  let audio;
  let tasks;
  const reopen = () => {
    audio = new AudioStore(undefined, 'long-wav', temp);
    tasks = new NarrationTasks(() => config, new TTSService(() => config, audio), audio, undefined, archive);
  };
  try {
    const { book, sampleRate, chapterBytes, chapters } = await seedLongWavBook(archive);
    const dataBytes = chapterBytes * chapters;
    const total = dataBytes + headerBytes;
    reopen();
    const exported = await tasks.exportBook(book, AbortSignal.timeout(5000));
    assert.equal(exported.chapters, chapters);
    assert.equal(exported.format, 'wav');
    const url = new URL(exported.audioUrl, 'http://localhost');
    const info = await tasks.serveBook(new Request(url, { method: 'HEAD' }));
    assert.equal(info.headers.get('content-length'), String(total));
    assert.equal(info.body, null);
    const headerResponse = await tasks.serveBook(new Request(url, { headers: { Range: 'bytes=0-81' } }));
    assert.equal(headerResponse.status, 206);
    const header = Buffer.from(await headerResponse.arrayBuffer());
    assert.equal(header.toString('ascii', 0, 4), 'RF64');
    assert.equal(header.toString('ascii', 8, 16), 'WAVEds64');
    assert.equal(header.readUInt32LE(4), 0xffffffff);
    assert.equal(header.readUInt32LE(16), 28);
    assert.equal(header.readBigUInt64LE(20), BigInt(total - 8));
    assert.equal(header.readBigUInt64LE(28), BigInt(dataBytes));
    assert.equal(header.readBigUInt64LE(36), BigInt(dataBytes / 2));
    assert.equal(header.readUInt32LE(44), 0);
    assert.equal(header.toString('ascii', 48, 52), 'fmt ');
    assert.equal(header.readUInt32LE(60), sampleRate);
    assert.equal(header.toString('ascii', 72, 76), 'data');
    assert.equal(header.readUInt32LE(76), 0xffffffff);
    assert.equal(header.readInt16LE(headerBytes), 1234);

    await tasks.dispose();
    audio.dispose();
    reopen();
    const boundary = 256 * chapterBytes + headerBytes;
    const resumed = await tasks.serveBook(new Request(url, { headers: { Range: `bytes=${boundary - 2}-${boundary + 1}` } }));
    assert.equal(resumed.status, 206);
    assert.equal(resumed.headers.get('content-range'), `bytes ${boundary - 2}-${boundary + 1}/${total}`);
    const bridge = Buffer.from(await resumed.arrayBuffer());
    assert.equal(bridge.readInt16LE(0), -5678);
    assert.equal(bridge.readInt16LE(2), 1234);
    const tail = await tasks.serveBook(new Request(url, { headers: { Range: 'bytes=-2' } }));
    assert.equal(Buffer.from(await tail.arrayBuffer()).readInt16LE(), -5678);
  } finally {
    await tasks?.dispose();
    audio?.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('四个提供方各按角色选音色，按序导出且修正时复用其他段', async t => {
  const mp3 = await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url));
  const presets = ['说话人甲', '说话人乙'].map(name => ({ name, speakerAudioPath: name, promptAudioPath: name, promptText: name }));
  for (const provider of ['edge', 'gsv', 'deepseek', 'custom']) {
    await t.test(provider, async () => {
      const temp = await mkdtemp(join(tmpdir(), 'narration-test-'));
      const audio = new AudioStore(undefined, 'narration-test', temp);
      const config = snapshotConfig({ provider, voices: presets });
      const actual = [];
      const pcm = async function* (text, voice) {
        actual.push([text, typeof voice === 'string' ? voice : voice.name]);
        if (text === '首先。') await delay(55);
        const data = Buffer.alloc(3200);
        if (provider === 'gsv') data.writeFloatLE(0.125);
        else data.writeInt16LE(1000);
        yield { mime: 'audio/pcm-f32', data, sampleRate: 16000 };
      };
      const edge = { async *stream(text, voice) {
        actual.push([text, voice]);
        if (text === '首先。') await delay(55);
        yield { mime: 'audio/mpeg', data: mp3 };
      } };
      const providers = { edge, gsv: { streamWithPreset: pcm }, deepseek: { stream: pcm }, custom: { stream: pcm } };
      const tts = new TTSService(() => config, audio, providers);
      const tasks = new NarrationTasks(() => config, tts, audio);
      try {
        const script = '甲｜首先。\n乙｜之后。';
        const cast = provider === 'custom' ? { 甲: 'voice-1', 乙: 'voice-2' } : undefined;
        const first = tasks.start({ script, cast });
        const wait = async (id, controller = tasks) => {
          for (let attempt = 0; attempt < 200; attempt++) {
            const current = controller.status(id);
            if (current.status !== 'rendering') return current;
            await delay(10);
          }
          assert.fail('Task did not complete');
        };
        const finished = await wait(first.id);
        assert.equal(finished.status, 'complete', finished.error);
        assert.deepEqual(finished.parts.map(part => part.role), ['甲', '乙']);
        assert.equal(new Set(actual.map(([, voice]) => voice)).size, 2);
        const downloaded = tasks.serveArchivedAudio(new Request(new URL(finished.audioUrl, 'http://localhost')));
        const file = Buffer.from(await downloaded.arrayBuffer());
        if (provider === 'edge') {
          const decoded = parseWav(file);
          assert.equal(decoded.sampleRate, 24000);
          assert.equal(decoded.data.length, Math.round(finished.duration * 48000));
        } else assert.equal(parseWav(file).data.length, { gsv: 3200, deepseek: 6400, custom: 9600 }[provider]);
        const revision = await wait(tasks.start({ from: first.id, script: script.replace('之后', '接着') }).id);
        assert.equal(revision.status, 'complete');
        assert.equal(actual.length, 3);
        const next = await wait(tasks.start({ from: revision.id, nextChapter: true, title: '第二章', script: '乙｜第二章。' }).id);
        assert.equal(next.status, 'complete');
        assert.deepEqual(next.chapters.map(chapter => chapter.id), [revision.id, next.id]);
        assert.equal(next.parts[0].voice, finished.parts[1].voice);
        const book = await tasks.exportBook(next.id, AbortSignal.timeout(3000));
        assert.equal(book.chapters, 2);
        const bookUrl = new URL(book.audioUrl, 'http://localhost');
        const download = await tasks.serveBook(new Request(bookUrl));
        assert.match(download.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
        const bookFile = Buffer.from(await download.arrayBuffer());
        if (provider === 'edge') assert.equal(parseWav(bookFile).data.length, Math.round((revision.duration + next.duration) * 48000));
        else assert.equal(parseWav(bookFile).data.length, { gsv: 4800, deepseek: 9600, custom: 14400 }[provider]);
        const head = await tasks.serveBook(new Request(bookUrl, { method: 'HEAD' }));
        assert.equal(head.headers.get('content-length'), String(bookFile.length));
        assert.equal(head.body, null);
        const boundary = Math.round(revision.duration * parseWav(bookFile).sampleRate) * 2 + 44;
        const across = await tasks.serveBook(new Request(bookUrl, { headers: { Range: 'bytes=' + (boundary - 8) + '-' + (boundary + 7) } }));
        assert.equal(across.status, 206);
        assert.deepEqual(Buffer.from(await across.arrayBuffer()), bookFile.subarray(boundary - 8, boundary + 8));
        await tasks.dispose();
        audio.dispose();
        const reopenedAudio = new AudioStore(undefined, 'narration-test', temp);
        const reopened = new NarrationTasks(() => config, new TTSService(() => config, reopenedAudio, providers), reopenedAudio);
        try {
          assert.equal(reopened.status(next.id).status, 'complete');
          assert.equal(reopened.status(next.id).chapters.length, 2);
          assert.equal(reopened.library()[0].id, next.id);
          const restored = await reopened.exportBook(next.id, AbortSignal.timeout(3000));
          assert.equal(restored.chapters, 2);
          assert.equal(restored.audioUrl, book.audioUrl);
          const restoredDownload = await reopened.serveBook(new Request(bookUrl));
          const restoredFile = Buffer.from(await restoredDownload.arrayBuffer());
          assert.deepEqual(restoredFile, bookFile);
          const countBeforeEdit = actual.length;
          const updated = await wait(reopened.start({ from: revision.id, script: '甲｜首先。\n乙｜后来。' }).id, reopened);
          assert.equal(updated.status, 'complete', updated.error);
          assert.deepEqual(actual.slice(countBeforeEdit).map(([text]) => text), ['后来。']);
          assert.equal(updated.parts[0].duration, finished.parts[0].duration);
          const countBeforeReassignment = actual.length;
          const reassigned = await wait(reopened.start({ from: updated.id, script: '甲｜首先。\n甲｜后来。' }).id, reopened);
          assert.equal(reassigned.status, 'complete', reassigned.error);
          assert.deepEqual(reassigned.parts.map(({ role, text }) => [role, text]), [['甲', '首先。'], ['甲', '后来。']]);
          assert.deepEqual(actual.slice(countBeforeReassignment), [['后来。', finished.parts[0].voice]]);
          const afterPauseEdit = await wait(reopened.start({ from: reassigned.id, pauseMs: 350 }).id, reopened);
          assert.equal(afterPauseEdit.status, 'complete', afterPauseEdit.error);
          assert.equal(actual.length, countBeforeReassignment + 1);
          await assert.rejects(reopened.serveBook(new Request(bookUrl)), /章节有更新/u);
        } finally { await reopened.dispose(); reopenedAudio.dispose(); }
      } finally {
        await tasks.dispose();
        audio.dispose();
        await rm(temp, { recursive: true, force: true });
      }
    });
  }
});

test('M4B 编码保留书名、Unicode 章标题和音频边界，并复用已有音频',
  { skip: process.env.DSH_GSV_TEST_M4B !== '1' }, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'narration-m4b-'));
    const config = snapshotConfig({ provider: 'custom' });
    const calls = [];
    const voice = { async *stream(text, id) {
      calls.push([text, id]);
      const first = text.startsWith('检查');
      const sampleRate = first ? 24000 : 32000;
      const data = tone(sampleRate, first ? 1 : 0.8, first ? 3000 : 12000, 400);
      if (first) {
        for (let sample = 0; sample < 20; sample++) {
          data.writeInt16LE(Math.round(32200 * Math.sin(2 * Math.PI * 930 * sample / sampleRate)), (12399 + sample) * 2);
        }
      }
      yield { mime: 'audio/pcm-s16', sampleRate, data };
    } };
    const open = () => {
      const audio = new AudioStore(undefined, 'narration-m4b', temp);
      const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom: voice, deepseek: voice }), audio);
      return { audio, tasks };
    };
    let { audio, tasks } = open();
    const waitChapter = async id => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const status = tasks.status(id);
        if (status.status === 'complete') return status;
        assert.equal(status.status, 'rendering', status.error);
        await delay(10);
      }
      assert.fail('Chapter did not complete');
    };
    try {
      const bookTitle = '渡口 #1 = 冬;风 \\ 雪';
      const titles = ['长河 #1 = 冬;风 \\ 雪', '第二章 · 灯光'];
      const first = await waitChapter(tasks.startBook([{ title: titles[0], script: '甲｜检查声音。' }], { bookTitle },
        undefined, { fingerprint: 'c'.repeat(64), chapter: 1, cover: epubTestJpeg }).id);
      const next = await waitChapter(tasks.start({ from: first.id, nextChapter: true, provider: 'deepseek',
        title: titles[1], script: '甲｜点亮河灯。' }).id);
      assert.equal(next.bookTitle, bookTitle);
      const firstAudio = tasks.serveArchivedAudio(new Request(new URL(first.audioUrl, 'http://localhost')));
      assert.ok(peak(parseWav(Buffer.from(await firstAudio.arrayBuffer())).data) >= 30_000,
        'The source must contain a peak high enough to exercise the export limiter');
      const secondAudio = tasks.serveArchivedAudio(new Request(new URL(next.audioUrl, 'http://localhost')));
      assert.equal(parseWav(Buffer.from(await secondAudio.arrayBuffer())).sampleRate, 32000);
      const before = calls.length;
      const exported = await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b');
      assert.equal(exported.format, 'm4b');
      assert.equal(exported.title, bookTitle);
      assert.equal(exported.chapters, titles.length);
      assert.deepEqual(await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b'), exported);
      let state;
      for (let attempt = 0; attempt < 200; attempt++) {
        state = tasks.bookEncoding(next.id, exported.version);
        if (state.status !== 'encoding') break;
        await delay(25);
      }
      assert.equal(state.status, 'ready', state.error);
      assert.equal(calls.length, before, 'Export must reuse the archived chapters');
      const url = new URL(exported.audioUrl, 'http://localhost');
      const response = await tasks.serveBook(new Request(url));
      assert.equal(response.headers.get('content-type'), 'audio/mp4');
      assert.equal(decodeURIComponent(response.headers.get('content-disposition').split("UTF-8''")[1]), bookTitle + '·全书.m4b');
      const full = Buffer.from(await response.arrayBuffer());
      const partial = await tasks.serveBook(new Request(url, { headers: { Range: 'bytes=4-11' } }));
      assert.equal(partial.status, 206);
      assert.deepEqual(Buffer.from(await partial.arrayBuffer()), full.subarray(4, 12));
      const artifact = join(temp, 'check.m4b');
      await writeFile(artifact, full);
      const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_chapters', '-show_format',
        '-show_streams', '-of', 'json', artifact], { encoding: 'utf8', windowsHide: true });
      const report = JSON.parse(stdout);
      const encoded = report.streams.find(stream => stream.codec_type === 'audio');
      const cover = report.streams.find(stream => stream.codec_type === 'video');
      assert.equal(encoded.codec_name, 'aac');
      assert.equal(cover?.codec_name, 'mjpeg');
      assert.equal(cover.disposition.attached_pic, 1);
      const jpeg = await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', artifact,
        '-map', '0:v:0', '-c:v', 'copy', '-f', 'image2pipe', 'pipe:1'], { encoding: 'buffer', windowsHide: true });
      assert.deepEqual(jpeg.stdout, epubTestJpeg.data);
      assert.ok(Math.abs(Number(encoded.duration) - first.duration - next.duration) <= 0.002);
      assert.equal(report.format.tags.title, bookTitle);
      assert.equal(report.format.tags.album, bookTitle);
      assert.equal(report.format.tags.media_type, '2');
      assert.deepEqual(report.chapters.map(chapter => chapter.tags.title), titles);
      assert.ok(Math.abs(Number(report.chapters[1].start_time) - first.duration) <= 0.001);
      assert.ok(Math.abs(Number(report.chapters[1].end_time) - first.duration - next.duration) <= 0.001);
      const { stderr } = await promisify(execFile)('ffmpeg', ['-hide_banner', '-nostats', '-i', artifact,
        '-af', 'ebur128=framelog=verbose:peak=true', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
      const truePeak = /True peak:\s*Peak:\s*(-?[\d.]+)\s*dBFS/u.exec(stderr.split('Summary:').at(-1))?.[1];
      assert.ok(truePeak !== undefined && Number(truePeak) <= -0.8, `Expected codec headroom, measured ${truePeak} dBTP`);
      await assert.rejects(tasks.exportBook(next.id, AbortSignal.timeout(3000), undefined, 1.5), /请选择 M4B/u);
      await assert.rejects(tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b', 0.2), /0.5–2 倍/u);
      const fast = await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b', 1.5);
      assert.equal(fast.speed, 1.5);
      assert.notEqual(fast.version, exported.version);
      assert.throws(() => tasks.bookEncoding(next.id, fast.version, '1.25'), /章节有更新/u);
      for (let attempt = 0; attempt < 200; attempt++) {
        state = tasks.bookEncoding(next.id, fast.version, '1.5');
        if (state.status !== 'encoding') break;
        await delay(25);
      }
      assert.equal(state.status, 'ready', state.error);
      const fastUrl = new URL(fast.audioUrl, 'http://localhost');
      assert.equal(fastUrl.searchParams.get('speed'), '1.5');
      const fastFile = join(temp, 'fast.m4b');
      await writeFile(fastFile, Buffer.from(await (await tasks.serveBook(new Request(fastUrl))).arrayBuffer()));
      const fastMeta = JSON.parse((await promisify(execFile)('ffprobe', ['-v', 'error', '-show_chapters', '-of', 'json', fastFile],
        { encoding: 'utf8', windowsHide: true })).stdout);
      assert.deepEqual(fastMeta.chapters.map(chapter => chapter.tags.title), titles);
      assert.ok(Math.abs(Number(fastMeta.chapters[1].start_time) - first.duration / 1.5) <= 0.001);
      assert.ok(Math.abs(Number(fastMeta.chapters[1].end_time) - (first.duration + next.duration) / 1.5) <= 0.001);
      const accelerated = (await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', fastFile, '-map', '0:a:0',
        '-ar', '24000', '-ac', '1', '-f', 's16le', 'pipe:1'], { encoding: 'buffer', windowsHide: true })).stdout;
      let crossings = 0;
      for (let frame = 1200; frame < 6000; frame++) {
        if (accelerated.readInt16LE((frame - 1) * 2) < 0 && accelerated.readInt16LE(frame * 2) >= 0) crossings++;
      }
      assert.ok(crossings >= 78 && crossings <= 82, `Expected ~400 Hz, got ${crossings * 5} Hz`);
      assert.equal(calls.length, before, 'Encoding at a different speed must reuse archived speech');
      const interrupted = await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b', 1.25);
      assert.equal(tasks.bookEncoding(next.id, interrupted.version, '1.25').status, 'encoding');
      await tasks.dispose();
      audio.dispose();
      ({ audio, tasks } = open());
      assert.equal(tasks.bookEncoding(next.id, exported.version).status, 'ready');
      await assert.rejects(tasks.exportBook(next.id, AbortSignal.abort(), 'm4b'), { name: 'AbortError' });
      const resumed = await tasks.serveBook(new Request(url, { headers: { Range: 'bytes=4-11' } }));
      assert.equal(resumed.status, 206);
      assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), full.subarray(4, 12));
      assert.deepEqual(await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b'), exported);
      assert.deepEqual(Buffer.from(await (await tasks.serveBook(new Request(url))).arrayBuffer()), full);
      assert.equal(tasks.bookEncoding(next.id, fast.version, '1.5').status, 'ready');
      assert.throws(() => tasks.bookEncoding(next.id, interrupted.version, '1.25'), /请先.*发起 M4B/u);
      assert.deepEqual(await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b', 1.25), interrupted);
      for (let attempt = 0; attempt < 200; attempt++) {
        state = tasks.bookEncoding(next.id, interrupted.version, '1.25');
        if (state.status !== 'encoding') break;
        await delay(25);
      }
      assert.equal(state.status, 'ready', state.error);
      assert.equal(calls.length, before, 'Restarting an interrupted export must use previously generated speech');
      const exited = spawn(process.execPath, ['-e', ''], { windowsHide: true });
      await once(exited, 'exit');
      const directory = join(audio.profileDirectory, 'narration', 'exports');
      const abandoned = join(directory, `.book-${exited.pid}-${randomUUID()}.pending`);
      await writeFile(abandoned, 'interrupted output');
      const fourth = await tasks.exportBook(next.id, AbortSignal.timeout(3000), 'm4b', 1.75);
      for (let attempt = 0; attempt < 200; attempt++) {
        state = tasks.bookEncoding(next.id, fourth.version, '1.75');
        if (state.status !== 'encoding') break;
        await delay(25);
      }
      assert.equal(state.status, 'ready', state.error);
      await assert.rejects(readFile(abandoned), { code: 'ENOENT' });
      assert.throws(() => tasks.bookEncoding(next.id, exported.version), /请先.*发起 M4B/u);
      assert.equal(tasks.bookEncoding(next.id, fast.version, '1.5').status, 'ready');
      assert.equal(tasks.bookEncoding(next.id, interrupted.version, '1.25').status, 'ready');
      assert.equal(calls.length, before);
      const revised = await waitChapter(tasks.start({ from: first.id, title: '新版第一章' }).id);
      assert.equal(revised.chapter, 1);
      assert.equal(revised.bookTitle, bookTitle);
      await assert.rejects(tasks.serveBook(new Request(url)), /章节有更新/u);
    } finally {
      await tasks.dispose();
      audio.dispose();
      await rm(temp, { recursive: true, force: true });
    }
  });

test('分组调速导出跨批保留混合采样率章节的位置、顺序和音高',
  { skip: process.env.DSH_GSV_TEST_M4B !== '1' }, async () => {
    const temp = await mkdtemp(join(tmpdir(), 'narration-m4b-group-'));
    const exports = new NarrationM4bExports(join(temp, 'exports'));
    const run = promisify(execFile);
    try {
      const rate = 24000;
      const speed = 1.5;
      const chapters = Array.from({ length: 25 }, (_, index) => {
        const title = '章 ' + (index + 1) + ' 渡口';
        return { title, path: join(temp, title + '.wav'), frequency: 300 + index % 3 * 200,
          sampleRate: index % 2 ? 32000 : rate, length: [0.875, 1, 1.125][index % 3] };
      });
      for (const chapter of chapters) {
        await writeFile(chapter.path, buildWav16(tone(chapter.sampleRate, chapter.length, 4500, chapter.frequency), chapter.sampleRate));
      }
      const damagedCover = join(temp, '不完整的封面.png');
      await writeFile(damagedCover, epubTestPng.data.subarray(0, 16));
      const book = await prepareM4bBook(chapters.map(chapter => chapter.path), chapters.map(chapter => chapter.title),
        AbortSignal.timeout(3000), speed, undefined, damagedCover);
      assert.equal(book.rate, rate);
      const version = 'a'.repeat(64);
      exports.start(version, book);
      for (let attempt = 0; attempt < 200 && exports.status(version).status === 'encoding'; attempt++) await delay(25);
      assert.deepEqual(exports.status(version), { status: 'ready' });
      const m4b = join(temp, 'exports', `.book-${version}.m4b`);
      const { stdout } = await run('ffprobe', ['-v', 'error', '-show_chapters', '-show_streams', '-of', 'json', m4b],
        { encoding: 'utf8' });
      const { chapters: markers, streams } = JSON.parse(stdout);
      assert.ok(streams.every(stream => stream.codec_type !== 'video'));
      assert.deepEqual(markers.map(marker => marker.tags.title), chapters.map(chapter => chapter.title));
      const { stdout: pcm } = await run('ffmpeg', ['-v', 'error', '-i', m4b, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
        { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 });
      let position = 0;
      for (const [index, chapter] of chapters.entries()) {
        const marker = markers[index];
        const frames = Math.round(chapter.length * rate / speed);
        assert.ok(Math.abs(Number(marker.start_time) * rate - position) <= rate * 0.001);
        assert.ok(Math.abs(Number(marker.end_time) * rate - (position + frames)) <= rate * 0.001);
        let crossings = 0;
        const start = position + Math.round(rate * 0.12);
        for (let frame = start; frame < start + rate * 0.2; frame++) {
          if (pcm.readInt16LE((frame - 1) * 2) < 0 && pcm.readInt16LE(frame * 2) >= 0) crossings++;
        }
        assert.ok(Math.abs(crossings * 5 - chapter.frequency) <= 10, chapter.title);
        position += frames;
      }
    } finally { await exports.dispose(); await rm(temp, { recursive: true, force: true }); }
  });

test('第一段可在后续段尚未完成时播放，取消同时终止在途片段', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-stream-'));
  const audio = new AudioStore(undefined, 'narration-stream', temp);
  const config = snapshotConfig({ provider: 'custom' });
  const opening = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const upstreamCancelled = Promise.withResolvers();
  const custom = { async *stream(text, _voice, signal) {
    if (text === '开头。') await opening.promise;
    if (text === '后续。') {
      blocked.resolve();
      try { await delay(5000, undefined, { signal }); } finally { upstreamCancelled.resolve(); }
    }
    const data = Buffer.alloc(1024);
    data.writeInt16LE(1200);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data };
  } };
  const tts = new TTSService(() => config, audio, { custom });
  const tasks = new NarrationTasks(() => config, tts, audio);
  try {
    const { id } = tasks.start({ script: '旁白｜开头。\n甲｜后续。' });
    const watcher = new AbortController();
    const disconnected = new AbortController();
    const firstReady = tasks.waitForProgress(id, 0, watcher.signal);
    const abandoned = assert.rejects(tasks.waitForProgress(id, 0, disconnected.signal), { name: 'AbortError' });
    disconnected.abort();
    await abandoned;
    await blocked.promise;
    assert.equal(tasks.status(id).ready, 0);
    opening.resolve();
    await firstReady;
    const current = tasks.status(id);
    assert.equal(current.status, 'rendering');
    assert.equal(current.ready, 1);
    const playable = audio.serve(new Request(new URL(current.parts[0].url, 'http://localhost')));
    assert.equal(playable.status, 200);
    const original = Buffer.from(await playable.arrayBuffer());
    assert.ok(original.length > 44);
    const src = new URL(current.parts[0].url, 'http://localhost');
    const pinned = audio.serve(new Request(src));
    for (let i = 0; i < 205; i++) audio.saveRaw('other_' + i + '.wav', original);
    assert.ok(audio.has(src.searchParams.get('file')));
    assert.deepEqual(Buffer.from(await pinned.arrayBuffer()), original);
    await delay(30);
    for (let i = 0; i < 8; i++) audio.saveRaw('tail_' + i + '.wav', original);
    assert.ok(!audio.has(src.searchParams.get('file')));
    for (const [start, end] of [[0, 49], [50, 120]]) {
      const resumed = audio.serve(new Request(src, { headers: { Range: 'bytes=' + start + '-' + end } }));
      assert.equal(resumed.status, 206);
      assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), original.subarray(start, end + 1));
    }
    assert.equal(current.audioUrl, undefined);
    const terminal = tasks.waitForProgress(id, current.ready, watcher.signal);
    tasks.cancel(id);
    await upstreamCancelled.promise;
    await terminal;
    assert.equal(tasks.status(id).status, 'cancelled');
  } finally { opening.resolve(); await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('合成失败时保留试听前缀，重启后重试只请求缺失片段', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-resume-'));
  const config = snapshotConfig({ provider: 'custom' });
  const requests = [];
  let limited = true;
  const custom = { async *stream(text) {
    requests.push(text);
    if (limited && text === '后续。') throw new Error('HTTP 429');
    const data = Buffer.alloc(4800);
    data.writeInt16LE(text === '开头。' ? 2400 : 1200);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data };
  } };
  const runtime = () => {
    const audio = new AudioStore(undefined, 'narration-resume', temp);
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
    return { tasks, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  const wait = async (tasks, id) => {
    for (let n = 0; n < 100; n++) {
      const status = tasks.status(id);
      if (status.status !== 'rendering') return status;
      await delay(10);
    }
    assert.fail('Narration did not finish');
  };
  const first = runtime();
  const id = first.tasks.start({ script: '旁白｜开头。\n甲｜后续。' }).id;
  try {
    const status = await wait(first.tasks, id);
    assert.equal(status.status, 'failed');
    assert.match(status.error, /第 2 段.*429/u);
    assert.equal(status.audioUrl, undefined);
    assert.ok(status.previewUrl);
    const position = status.duration / 2;
    assert.ok(position > 0);
    assert.deepEqual(first.tasks.saveListeningProgress({ id, seconds: position, seenAt: Date.now() }), { saved: true });
    await first.close();
    const second = runtime();
    try {
      const restored = second.tasks.status(id);
      assert.equal(restored.ready, 1);
      assert.equal(restored.previewUrl, status.previewUrl);
      const clip = await second.tasks.serveArchivedAudio(new Request(new URL(restored.previewUrl, 'http://localhost'))).arrayBuffer();
      const prefix = parseWav(Buffer.from(clip)).data;
      assert.equal(prefix.length, 4800);
      limited = false;
      const beforeRetry = requests.length;
      const final = await wait(second.tasks, second.tasks.start({ from: id }).id);
      assert.equal(final.status, 'complete', final.error);
      assert.equal(final.previewUrl, undefined);
      const { listening } = second.tasks.status(final.id, 1);
      assert.equal(listening.id, final.id);
      assert.equal(listening.seconds, position);
      assert.equal(listening.revised, false);
      assert.deepEqual(requests.slice(beforeRetry), ['后续。']);
      const file = await second.tasks.serveArchivedAudio(new Request(new URL(final.audioUrl, 'http://localhost'))).arrayBuffer();
      const wav = parseWav(Buffer.from(file));
      assert.equal(wav.data.length, 9600);
      assert.deepEqual(wav.data.subarray(0, prefix.length), prefix);
    } finally { await second.close(); }
  } finally { await first.close(); await rm(temp, { recursive: true, force: true }); }
});

test('强制关闭后仅恢复已保存的台词，整书续做保留已完成章节', { timeout: 12_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-crash-'));
  const archive = join(temp, 'archive');
  const child = spawn(process.execPath, ['--input-type=module', '-e', String.raw`
    import { join } from 'node:path';
    import { setTimeout as delay } from 'node:timers/promises';
    import { AudioStore } from './lib/audio-store.js';
    import { snapshotConfig } from './lib/config.js';
    import { NarrationTasks } from './lib/narration-tasks.js';
    import { TTSService } from './lib/tts.service.js';
    const temp = process.argv[1];
    const config = snapshotConfig({ provider: 'custom' });
    const audio = new AudioStore(undefined, 'narration-crash', temp);
    const custom = { async *stream(text) {
      if (text === '还未生成。') await delay(30_000);
      yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.alloc(4800, 2) };
    } };
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio,
      undefined, join(temp, 'archive'));
    const book = tasks.startBook([
      { title: '开场', script: '旁白｜第一章已完成。' },
      { title: '中章', script: '甲｜第一段已保存。\n乙｜第二段已保存。\n甲｜还未生成。' },
      { title: '收尾', script: '乙｜尾声还未开始。' },
    ], { pauseMs: 350 });
    const [first, second, third] = tasks.status(book.id).chapters;
    while (tasks.status(second.id).ready < 2) await delay(10);
    process.send({ first: first.id, second: second.id, third: third.id });
  `, temp], { cwd: new URL('..', import.meta.url), stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  let audio;
  let tasks;
  const exited = once(child, 'exit');
  try {
    const [{ first, second, third }] = await once(child, 'message', { signal: AbortSignal.timeout(8000) });
    child.kill('SIGKILL');
    await exited;
    await appendFile(join(archive, `novel_${second}.wav`), Buffer.alloc(500, 255));
    await appendFile(join(archive, `${second}.parts.ndjson`), '{"duration":');
    const config = snapshotConfig({ provider: 'custom' });
    const requests = [];
    const custom = { async *stream(text) {
      requests.push(text);
      yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.alloc(4800, 3) };
    } };
    audio = new AudioStore(undefined, 'narration-crash', temp);
    tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio, undefined, archive);
    await tasks.ready();
    const middle = tasks.status(second);
    assert.equal(middle.status, 'failed');
    assert.equal(tasks.status(third).status, 'failed');
    assert.equal(middle.ready, 2);
    assert.equal(middle.duration, 0.55);
    const previewUrl = new URL(middle.previewUrl, 'http://localhost');
    const preview = tasks.serveArchivedAudio(new Request(previewUrl));
    const prefix = Buffer.from(await preview.arrayBuffer());
    assert.equal(prefix.length, 44 + 2 * 4800 + 16800);
    assert.equal(parseWav(prefix).data.length, prefix.length - 44);
    const range = tasks.serveArchivedAudio(new Request(previewUrl, { headers: { Range: 'bytes=40-48' } }));
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), prefix.subarray(40, 49));

    const result = tasks.retryBook(first);
    assert.equal(result.chapterCount, 2);
    for (let pass = 0; pass < 100 && tasks.status(first).chapters.some(chapter => chapter.status !== 'complete'); pass++) {
      await delay(10);
    }
    const chapters = tasks.status(first).chapters;
    assert.deepEqual(chapters.map(chapter => chapter.status), ['complete', 'complete', 'complete']);
    assert.equal(chapters[0].id, first);
    assert.notEqual(chapters[1].id, second);
    assert.deepEqual(requests, ['还未生成。', '尾声还未开始。']);
    const final = tasks.serveArchivedAudio(new Request(new URL(tasks.status(chapters[1].id).audioUrl, 'http://localhost')));
    assert.deepEqual(parseWav(Buffer.from(await final.arrayBuffer())).data.subarray(0, prefix.length - 44), prefix.subarray(44));
    const book = await tasks.exportBook(first, AbortSignal.timeout(1000));
    assert.equal(book.chapters, 3);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited.catch(() => {});
    await tasks?.dispose();
    audio?.dispose();
    await rm(temp, { recursive: true, force: true });
  }
});

test('换角停顿进入整章 WAV 并保留原片段范围，重启后可零合成调整', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-pause-'));
  const config = snapshotConfig({ provider: 'custom' });
  const requests = [];
  const custom = { async *stream(text) {
    requests.push(text);
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: Buffer.alloc(4800, 2) };
  } };
  const runtime = () => {
    const audio = new AudioStore(undefined, 'narration-pause', temp);
    const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { custom }), audio);
    return { tasks, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  const waitForWav = async (tasks, id) => {
    for (let n = 0; n < 100; n++) {
      const status = tasks.status(id);
      if (status.status === 'rendering') { await delay(10); continue; }
      assert.equal(status.status, 'complete', status.error);
      const response = tasks.serveArchivedAudio(new Request(new URL(status.audioUrl, 'http://localhost')));
      return { status, data: parseWav(Buffer.from(await response.arrayBuffer())).data };
    }
    assert.fail('Narration did not finish');
  };
  const first = runtime();
  const script = '旁白｜' + '景色'.repeat(40) + '。\n甲｜下一句。';
  try {
    assert.throws(() => first.tasks.start({ script, pauseMs: 501 }), /换角停顿/u);
    const started = first.tasks.start({ script, title: '停顿测试', pauseMs: 250 });
    const initial = await waitForWav(first.tasks, started.id);
    assert.deepEqual(initial.status.parts.map(({ role, pauseBefore }) => [role, pauseBefore]),
      [['旁白', 0], ['旁白', 0], ['甲', 0.25]]);
    assert.deepEqual(initial.data.subarray(9600, 21600), Buffer.alloc(12000));
    assert.equal(initial.data.length, 26400);
    const originalRequests = requests.length;
    await first.close();
    const second = runtime();
    try {
      assert.equal(second.tasks.status(started.id).pauseMs, 250);
      const revised = second.tasks.start({ from: started.id, pauseMs: 500 });
      const current = await waitForWav(second.tasks, revised.id);
      assert.equal(current.status.pauseMs, 500);
      assert.equal(current.status.parts[2].pauseBefore, 0.5);
      assert.equal(requests.length, originalRequests);
      assert.equal(current.data.length, initial.data.length + 12000);
      assert.deepEqual(current.data.subarray(0, 9600), initial.data.subarray(0, 9600));
      assert.deepEqual(current.data.subarray(9600, 33600), Buffer.alloc(24000));
      assert.deepEqual(current.data.subarray(33600), initial.data.subarray(21600));
    } finally { await second.close(); }
  } finally { await first.close(); await rm(temp, { recursive: true, force: true }); }
});

test('有台词的数字静音不能作为成品，重试时保留之前的正常片段', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-silent-'));
  const audio = new AudioStore(undefined, 'narration-silent', temp);
  const config = snapshotConfig({ provider: 'custom' });
  const calls = [];
  let silent = true;
  const custom = { async *stream(text) {
    calls.push(text);
    const isSilent = text === '……' || (silent && text === '我去开门。');
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: isSilent ? Buffer.alloc(9600) : tone(24000, 0.2, 3500, 400) };
  } };
  const tts = new TTSService(() => config, audio, { custom });
  const tasks = new NarrationTasks(() => config, tts, audio);
  const settled = async id => {
    for (let i = 0; i < 80; i++) {
      const status = tasks.status(id);
      if (!['queued', 'rendering'].includes(status.status)) return status;
      await delay(10);
    }
    assert.fail('The scene did not finish');
  };
  try {
    const script = '甲｜厨房亮起了灯。\n乙｜我去开门。\n旁白｜……';
    const first = await settled(tasks.start({ script }).id);
    assert.equal(first.status, 'failed');
    assert.match(first.error, /第 2 段（乙）.*静音/u);
    assert.ok(first.previewUrl);
    assert.equal(first.ready, 1);
    silent = false;
    const requestCount = calls.length;
    const revised = await settled(tasks.start({ from: first.id }).id);
    assert.equal(revised.status, 'complete', revised.error);
    assert.equal(revised.parts[0].url, first.parts[0].url);
    assert.equal(revised.parts.at(-1).text, '……');
    assert.ok(calls.slice(requestCount).includes('我去开门。'));
    assert.ok(!calls.slice(requestCount).includes('厨房亮起了灯。'));
    const archivedSilence = buildWav16(Buffer.alloc(9600), 24000);
    const old = '之前存下的片段是静音。';
    await tts.synthesizeNarrationPart(old, 'voice-archive', config, AbortSignal.timeout(3000), {
      reuse: async () => ({ data: archivedSilence, duration: 0.2 }), masterAudio: true,
    });
    assert.equal(calls.at(-1), old);
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('GSV 分句误判时以同一角色重试原文，成品不重复已合成音频', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'narration-fallback-'));
  const audio = new AudioStore(undefined, 'narration-fallback', temp);
  const config = snapshotConfig({ provider: 'gsv', voices: [{ name: '旁白', speakerAudioPath: 'a.wav', promptAudioPath: 'a.wav' }] });
  const calls = [];
  const gsv = { async *streamWithPreset(text, voice, _signal, options) {
    calls.push([text, voice.name, options.forceMandarin]);
    const data = Buffer.alloc(1024);
    data.writeFloatLE(0.125);
    yield { mime: 'audio/pcm-f32', sampleRate: 32000, data };
    if (!options.forceMandarin) throw new Error('Text processing produced no valid segments for input');
  } };
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, { gsv }), audio);
  try {
    const { id } = tasks.start({ script: '旁白｜河里那团暗影靠近岸边，终于露出一小截船头。' });
    for (let attempt = 0; attempt < 80 && tasks.status(id).status === 'rendering'; attempt++) await delay(10);
    const result = tasks.status(id);
    assert.equal(result.status, 'complete', result.error);
    assert.deepEqual(calls, [[result.parts[0].text, '旁白', undefined], [result.parts[0].text, '旁白', true]]);
    const file = await tasks.serveArchivedAudio(new Request(new URL(result.audioUrl, 'http://localhost'))).arrayBuffer();
    assert.equal(parseWav(Buffer.from(file)).data.length, 512);
  } finally { await tasks.dispose(); audio.dispose(); await rm(temp, { recursive: true, force: true }); }
});

test('清理只删除已被成品替代的旧版本，并保护收听、未完成和近期版本', async () => {
  const root = await mkdtemp(join(tmpdir(), 'book-retention-'));
  const audio = new AudioStore(undefined, 'retention', root);
  const config = snapshotConfig({ provider: 'custom' });
  const tasks = new NarrationTasks(() => config, new TTSService(() => config, audio, {}), audio, undefined, root);
  const book = randomUUID();
  const old = new Date(Date.now() - 40 * 86400_000);
  async function add(offset, status = 'complete', recent = false) {
    const id = randomUUID();
    const filename = 'novel_' + id + '.wav';
    const cast = { 旁白: 'test' };
    const data = { id, chapter: 1, started: +old + offset, filename, book, provider: 'custom', format: 'wav', status,
      input: { provider: 'custom', cast, script: '旁白｜小节。' }, parts: [], plan: { parts: [], cast, title: '第一章' } };
    await writeFile(join(root, filename), buildWav16(Buffer.alloc(64), 24000));
    await writeFile(join(root, id + '.json'), JSON.stringify(data));
    if (!recent) for (const name of [filename, id + '.json']) await utimes(join(root, name), old, old);
    return id;
  }
  try {
    const stale = await add(1);
    const playing = await add(2);
    const failed = await add(3, 'failed');
    const recent = await add(4, 'complete', true);
    const current = await add(5);
    const signal = AbortSignal.timeout(10000);
    const preview = await tasks.cleanHistory(undefined, signal);
    assert.equal(preview.count, 2);
    tasks.status(playing);
    await assert.rejects(tasks.cleanHistory(preview.token, signal), { status: 409 });
    const next = await tasks.cleanHistory(undefined, signal);
    assert.equal(next.count, 1);
    assert.deepEqual(await tasks.cleanHistory(next.token, signal), { removed: 1 });
    for (const name of [stale + '.json', 'novel_' + stale + '.wav']) await assert.rejects(readFile(join(root, name)), { code: 'ENOENT' });
    for (const id of [playing, failed, recent, current]) assert.ok((await readFile(join(root, id + '.json'))).length);
    assert.equal(tasks.library()[0].id, current);
  } finally { await tasks.dispose(); audio.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('关闭后补入和移除的章节使旧目录失效，未变化时仍可使用摘要', async () => {
  const root = await mkdtemp(join(tmpdir(), 'book-index-'));
  const audio = new AudioStore(undefined, 'book-index', root);
  const config = () => snapshotConfig({ provider: 'custom' });
  const open = () => new NarrationTasks(config, new TTSService(config, audio, {}), audio, undefined, root);
  const book = randomUUID();
  const second = randomUUID();
  const chapter = (id, chapter) => writeFile(join(root, id + '.json'), JSON.stringify({
    id, book, chapter, started: chapter, provider: 'custom', format: 'wav', status: 'draft',
    input: { script: '旁白｜测试。' }, parts: [], plan: { parts: [], cast: {}, title: '第' + chapter + '章' },
  }));
  let tasks = open();
  try {
    await chapter(book, 1);
    await tasks.ready();
    await tasks.dispose();
    await chapter(second, 2);
    tasks = open();
    await tasks.ready();
    assert.equal(tasks.status(book).chapters.length, 2);
    await tasks.dispose();
    tasks = open();
    tasks.archive.history = async function* () { throw Error('unexpected scan'); };
    await tasks.ready();
    assert.equal(tasks.status(book).chapters.length, 2);
    await tasks.dispose();
    await rm(join(root, second + '.json'));
    tasks = open();
    await tasks.ready();
    assert.equal(tasks.status(book).chapters.length, 1);
  } finally { await tasks.dispose(); audio.dispose(); await rm(root, { recursive: true, force: true }); }
});
