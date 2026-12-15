import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { alternateVoice, directedConfig, parseDirections } from '../lib/narration-delivery.js';
import { planNarration } from '../lib/narration-plan.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { TTSService } from '../lib/tts.service.js';

const cast = { 甲: '本声', 乙: '本声' };
const directions = { 甲: { pace: 'gentle', prompt: '轻声', singleVoice: '短答' } };
const scene = { script: '甲｜好。\n甲｜门开了。\n乙｜门开了。', cast, directions };
const config = () => snapshotConfig({
  provider: 'gsv', apiUrl: 'http://127.0.0.1:9880', defaultVoice: '本声',
  voices: ['本声', '轻声', '短答'].map((name, i) => ({
    name, speakerAudioPath: 'private/speaker-' + i + '.wav', promptAudioPath: 'private/prompt-' + i + '.wav',
    promptText: '私有录音文本' + i, noiseScale: 0.5 + i / 10,
  })),
});

test('默认节奏沿用原配置，删除的角色和非 GSV 提供方不带入语气', () => {
  const cfg = config();
  for (const value of [undefined, {}, { 甲: {} }, { 甲: { pace: 'natural', prompt: '', singleVoice: '' } },
    { 已删除: { prompt: '已不存在' } }]) {
    assert.equal(parseDirections(value, cfg, cast), undefined);
  }
  assert.equal(directedConfig(cfg, undefined, '甲', '本声', '好。'), cfg);
  assert.equal(directedConfig(cfg, directions, '乙', '本声', '好。'), cfg);
  for (const provider of ['edge', 'custom', 'deepseek']) {
    const other = snapshotConfig({ provider });
    assert.equal(parseDirections(directions, other, cast), undefined);
    assert.equal(directedConfig(other, directions, '甲', '本声', '好。'), other);
    assert.equal(planNarration({ script: scene.script, directions, provider }, cfg).directions, undefined);
  }
});

test('语气只接受受支持的字段和预设名，不能注入路径、临时文本或空的单字音色', () => {
  const cfg = config();
  cfg.voices.push({ ...cfg.voices[1], name: '无文本', promptText: '  ' },
    { ...cfg.voices[1], name: '无参考', promptAudioPath: '' },
    { ...cfg.voices[1], name: '缺声线', speakerAudioPath: '  ' });
  const invalid = value => assert.throws(() => parseDirections(value, cfg, cast), { status: 400 });
  for (const value of [null, false, [], 'gentle', Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, {}]))]) invalid(value);
  for (const choice of [null, [], true, { pace: 'constructor' }, { pace: 1 }, { pace: 'fast' },
    { prompt: 'private/prompt-1.wav' }, { prompt: '/tmp/reference.wav' }, { singleVoice: '../unknown.wav' },
    { promptAudioPath: 'private/prompt-1.wav' }, { promptText: '任意参考文本' }, { speakerAudioPath: 'input.wav' },
    { prompt: '无文本' }, { prompt: '无参考' }, { singleVoice: '缺声线' }, { singleVoice: '无参考' },
    { prompt: {} }, { singleVoice: 1 }, { prompt: '音'.repeat(129) }, { singleVoice: '音'.repeat(129) }]) {
    invalid({ 甲: choice });
  }
  assert.deepEqual(parseDirections({ 甲: { prompt: '轻声' } }, cfg, cast), { 甲: { pace: 'natural', prompt: '轻声' } });
});

test('借用语气仅替换提示音频与文本，保留说话人、混音和解码参数，节奏叠加后限幅', () => {
  const cfg = config();
  cfg.voices[0].speakerMix = { 'private/mix.wav': 1 };
  const original = structuredClone(cfg);
  const styled = directedConfig(cfg, directions, '甲', '本声', '她回来了。');
  assert.deepEqual(styled.voices[0], { ...original.voices[0],
    promptAudioPath: original.voices[1].promptAudioPath, promptText: original.voices[1].promptText });
  assert.deepEqual(styled.voices.slice(1), original.voices.slice(1));
  assert.deepEqual(cfg, original);
  for (const [pace, base, expected] of [['natural', 1.25, 1.25], ['gentle', 1.2, 1.068],
    ['lively', 1.2, 1.32], ['measured', 1.2, 1.14], ['gentle', 0.5, 0.5], ['lively', 2, 2]]) {
    const choices = parseDirections({ 甲: { pace } }, cfg, cast);
    assert.equal(directedConfig({ ...cfg, gsvSpeed: base }, choices, '甲', '本声', '她回来了。').gsvSpeed, expected);
  }
});

test('带标点的单个汉字独立换声，同角色相邻的普通台词仍合并，修订沿用原文', () => {
  const cfg = config();
  for (const text of ['嗯', '“好！”', ' 「𠀀」 ', '“啊……”']) {
    assert.equal(alternateVoice(directions, '甲', text), '短答');
    assert.equal(alternateVoice(directions, '乙', text), undefined);
  }
  for (const text of ['', '……', '嗯嗯。', '好。回来吧！', 'a', '2', '哎1']) {
    assert.equal(alternateVoice(directions, '甲', text), undefined);
  }
  const script = '甲｜风很大。\n甲｜“嗯！”\n甲｜好。\n甲｜回家吧。\n甲｜我来送你。\n乙｜嗯。';
  const plain = planNarration({ script, cast }, cfg);
  assert.equal(plain.parts.length, 2);
  const plan = planNarration({ script, cast, directions }, cfg, { previous: { script, parts: plain.parts } });
  assert.deepEqual(plan.cast, cast);
  assert.deepEqual(plan.parts.map(p => [p.role, p.voice, p.text]), [
    ['甲', '本声', '风很大。'], ['甲', '短答', '“嗯！”'], ['甲', '短答', '好。'],
    ['甲', '本声', '回家吧。\n我来送你。'], ['乙', '本声', '嗯。'],
  ]);
  const reset = planNarration({ script, cast, directions: {} }, cfg, { previous: { script, parts: plan.parts } });
  assert.ok(reset.parts.every(p => p.voice === '本声'));
  assert.equal(reset.parts.map(p => p.text).join('').replaceAll('\n', ''), '风很大。“嗯！”好。回家吧。我来送你。嗯。');
});

// Keep the real routes, GSV request serialization, WAV writer, cache and archive.
// Only the HTTP transport to the model is replaced by deterministic PCM.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'narration-delivery-'));
  const archive = join(root, 'chapters');
  const requests = [];
  const pcm = Buffer.alloc(3200 * 4);
  for (let i = 0; i < 3200; i++) pcm.writeFloatLE(0.12 * Math.sin(i / 8), i * 4);
  const payload = JSON.stringify({ audio: pcm.toString('base64'), sample_rate: 16000 });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:9880/tts/stream');
    requests.push(JSON.parse(options.body));
    return new Response('event: audio\ndata: ' + payload + '\n\nevent: done\ndata: {"total_duration":0.2}\n\n');
  });
  const cfg = config();
  const open = () => {
    const audio = new AudioStore(undefined, 'delivery', root);
    const tts = new TTSService(() => cfg, audio);
    const tasks = new NarrationTasks(() => cfg, tts, audio, undefined, archive);
    const routes = new Map();
    registerPlaybackRoutes({ effect() {}, on() {}, connection: { fetch: {
      register(route) { routes.set(route.path, route); },
    } } }, { config: () => cfg, tts, audio, narration: tasks });
    const post = async (name, body, expected = 202) => {
      const path = '/api/dsh-gsv-tts/narration/' + name;
      const response = await routes.get(path).fetch(new Request('http://localhost' + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }));
      const result = await response.json();
      assert.equal(response.status, expected, result.message);
      return result;
    };
    const finished = async id => {
      const signal = AbortSignal.timeout(20000);
      let state = tasks.status(id);
      while (state.status === 'rendering') {
        await tasks.waitForProgress(id, state.ready, signal);
        state = tasks.status(id);
      }
      assert.equal(state.status, 'complete', state.error);
      return state;
    };
    return { tasks, tts, post, finished, close: async () => { await tasks.dispose(); audio.dispose(); } };
  };
  let current = open();
  t.after(async () => { await current.close(); await rm(root, { recursive: true, force: true }); });
  return { cfg, requests, archive, current, async reopen() { await current.close(); current = open(); return current; } };
}

test('角色与逐行试听命中成章缓存，单字换整套预设，其他角色保持原音色和语速', async t => {
  const { requests, current: { post, finished } } = await fixture(t);
  const one = await post('audition', { ...scene, line: 1 }, 200);
  assert.equal(one.voice, '短答');
  assert.equal(one.text, '好。');
  assert.equal((await post('audition', { ...scene, role: '甲' }, 200)).audioUrl, one.audioUrl);
  const two = await post('audition', { ...scene, line: 2 }, 200);
  const state = await finished((await post('start', scene)).id);
  assert.deepEqual(state.parts.map(p => p.voice), ['短答', '本声', '本声']);
  assert.deepEqual(state.parts.map(p => p.text), ['好。', '门开了。', '门开了。']);
  assert.deepEqual(state.parts.slice(0, 2).map(p => p.url), [one.audioUrl, two.audioUrl]);
  assert.notEqual(state.parts[1].url, state.parts[2].url);
  assert.deepEqual(requests.map(r => [r.speaker_audio, r.prompt_audio, r.prompt_text, r.speed, r.noise_scale]), [
    ['private/speaker-2.wav', 'private/prompt-2.wav', '私有录音文本2', 0.89, 0.7],
    ['private/speaker-0.wav', 'private/prompt-1.wav', '私有录音文本1', 0.89, 0.5],
    ['private/speaker-0.wav', 'private/prompt-0.wav', '私有录音文本0', 1, 0.5],
  ]);
});

test('同一句同一音色分别修改语气和节奏会分开缓存，还原设置复用原片段', async t => {
  const { requests, current: { post } } = await fixture(t);
  const listen = choice => post('audition', { script: '甲｜风停了。', line: 1, cast, directions: { 甲: choice } }, 200);
  const plain = await listen({});
  const borrowed = await listen({ prompt: '轻声' });
  const paced = await listen({ prompt: '轻声', pace: 'lively' });
  assert.equal(new Set([plain.audioUrl, borrowed.audioUrl, paced.audioUrl]).size, 3);
  assert.equal((await listen({ prompt: '轻声' })).audioUrl, borrowed.audioUrl);
  assert.equal((await listen({ pace: 'natural' })).audioUrl, plain.audioUrl);
  assert.deepEqual(requests.map(r => [r.prompt_audio, r.speed]), [
    ['private/prompt-0.wav', 1], ['private/prompt-1.wav', 1], ['private/prompt-1.wav', 1.1],
  ]);
});

test('草稿发布保留最新语气，归档只存预设名，重启按当前参考重做受影响的台词', async t => {
  const run = await fixture(t);
  const { post, finished } = run.current;
  const draft = await post('start', { ...scene, directions: {}, draft: true });
  await post('book/publish', { id: draft.id, directions: { 甲: { prompt: '../forbidden.wav' } } }, 400);
  assert.equal(run.requests.length, 0);
  const chapter = await finished((await post('book/publish', { id: draft.id, directions })).id);
  assert.deepEqual(chapter.directions, directions);
  assert.equal(run.requests.length, 3);
  assert.doesNotMatch(await readFile(join(run.archive, chapter.id + '.json'), 'utf8'), /private\/|私有录音文本/u);
  const restored = await run.reopen();
  assert.deepEqual(restored.tasks.status(chapter.id).directions, directions);
  assert.equal(restored.tasks.status(chapter.id, 0, false).directions, undefined);
  run.cfg.voices[1].promptText = '更新后的录音文本';
  const edited = await restored.finished((await restored.post('start', { from: chapter.id })).id);
  assert.deepEqual(edited.directions, directions);
  assert.deepEqual(run.requests.slice(3).map(r => [r.text, r.prompt_text]), [['门开了。', '更新后的录音文本']]);
  const reset = await restored.finished((await restored.post('start', { from: edited.id, directions: {} })).id);
  assert.equal(reset.directions, undefined);
  assert.ok(reset.parts.every(p => p.voice === '本声'));
  assert.equal(reset.script, scene.script);
});

test('整书改读音前检查已删的预设，不回退默认声线，恢复预设后仍可从原版提交', async t => {
  const { cfg, requests, current: { post, finished, tasks } } = await fixture(t);
  const chapter = await finished((await post('start', scene)).id);
  const edits = { id: chapter.id, pronunciation: '好=号' };
  const initial = requests.length;
  for (const name of ['短答', '轻声']) {
    const index = cfg.voices.findIndex(voice => voice.name === name);
    const [removed] = cfg.voices.splice(index, 1);
    const error = await post('book/pronunciation', edits, 400);
    assert.ok(error.message.includes(name));
    assert.equal(requests.length, initial);
    assert.equal(tasks.status(chapter.id).chapters[0].id, chapter.id);
    cfg.voices.splice(index, 0, removed);
  }
  const updated = await finished((await post('book/pronunciation', edits)).id);
  assert.deepEqual(updated.directions, directions);
  assert.equal(updated.script, chapter.script);
  assert.deepEqual(requests.slice(initial).map(r => [r.text, r.speaker_audio]), [['号。', 'private/speaker-2.wav']]);
});

test('重启后整书改读音先检查每个受影响章节，后章缺失预设时不提交前章、不改原音频', async t => {
  for (const [label, settings, renamed] of [
    ['角色音色改名', { cast: { 乙: '轻声' } }, true],
    ['角色只说单字时也检查原声线', { cast: { 乙: '轻声' }, directions: { 乙: { singleVoice: '短答' } } }, false],
    ['卸载备用音色', { fallbackVoice: '轻声' }, false],
    ['备用音色仅存在于设置中', { cast: { 乙: '本声' }, fallbackVoice: '轻声' }, false],
    ['卸载语气参考', { cast: { 乙: '本声' }, directions: { 乙: { prompt: '轻声' } } }, false],
    ['单字音色改名', { cast: { 乙: '本声' }, directions: { 乙: { singleVoice: '轻声' } } }, true],
  ]) {
    await t.test(label, async t => {
      const run = await fixture(t);
      const { post, finished } = run.current;
      const first = await finished((await post('start', { script: '甲｜好天气。', cast: { 甲: '本声' } })).id);
      const second = await finished((await post('start', { from: first.id, nextChapter: true, script: '乙｜好。', ...settings })).id);
      const initial = run.requests.length;
      if (renamed) run.cfg.voices[1].name = '新名字';
      else run.cfg.voices.splice(1, 1);
      // Neither a valid replacement default nor a stale default resolving to the
      // first preset may change the chapter's original voice assignment.
      run.cfg.defaultVoice = renamed ? '短答' : '轻声';
      const restored = await run.reopen();
      const snapshot = async () => Promise.all((await readdir(run.archive)).sort().map(async name =>
        [name, await readFile(join(run.archive, name))]));
      const before = await snapshot();
      const result = await restored.post('book/pronunciation', { id: first.id, pronunciation: '好=号' }, 400);
      assert.match(result.message, /轻声/u);
      assert.doesNotMatch(result.message, /private\/|私有录音文本/u);
      const current = restored.tasks.status(first.id);
      assert.deepEqual(current.chapters.map(c => [c.id, c.status]), [[first.id, 'complete'], [second.id, 'complete']]);
      assert.equal(current.pronunciation, '');
      assert.equal(run.requests.length, initial);
      assert.deepEqual(await snapshot(), before);
    });
  }
});

test('归档中自动分配的默认声线按原名匹配，修改默认项后仍用原声，卸载后不回退', async t => {
  const run = await fixture(t);
  run.cfg.defaultVoice = '轻声';
  const first = await run.current.finished((await run.current.post('start', { script: '旁白｜门开了。' })).id);
  assert.equal(first.cast.旁白, '轻声');
  run.cfg.defaultVoice = '本声';
  const restored = await run.reopen();
  const updated = await restored.finished((await restored.post('book/pronunciation', {
    id: first.id, pronunciation: '门=们',
  })).id);
  assert.equal(updated.cast.旁白, '轻声');
  assert.deepEqual(run.requests.map(r => r.speaker_audio), ['private/speaker-1.wav', 'private/speaker-1.wav']);
  run.cfg.voices.splice(1, 1);
  await restored.post('book/pronunciation', { id: updated.id, pronunciation: '' }, 400);
  assert.equal(run.requests.length, 2);
  assert.equal(restored.tasks.status(first.id).chapters[0].id, updated.id);
});

test('不需要改读音的章节即使预设已卸载，也不影响其他章节的有效修订', async t => {
  const run = await fixture(t);
  const { post, finished } = run.current;
  const first = await finished((await post('start', { script: '甲｜门开了。', cast: { 甲: '轻声' } })).id);
  const second = await finished((await post('start', {
    from: first.id, nextChapter: true, script: '乙｜我知道。', cast: { 乙: '短答' },
  })).id);
  assert.equal(second.bookCast.甲, '轻声');
  run.cfg.voices.splice(1, 1);
  const restored = await run.reopen();
  const revision = await restored.post('book/pronunciation', { id: second.id, pronunciation: '知=之' });
  assert.equal(revision.chapterCount, 1);
  const updated = await restored.finished(revision.id);
  assert.deepEqual(updated.chapters.map(c => c.id), [first.id, updated.id]);
  assert.deepEqual(run.requests.slice(2).map(r => [r.text, r.speaker_audio]), [['我之道。', 'private/speaker-2.wav']]);
});

test('GSV 叙事片段先精确匹配预设，再查缓存；普通朗读仅在未指定音色时回退', async t => {
  const { cfg, requests, current: { tts } } = await fixture(t);
  const signal = AbortSignal.timeout(10000);
  for (const [preferred, expected] of [['轻声', '轻声'], ['已卸载', '本声'], ['', '本声']]) {
    cfg.defaultVoice = preferred;
    assert.throws(() => tts.prepareJob('你好。', '不存在'), { status: 400 });
    assert.equal(tts.prepareJob('你好。', '').voice.name, expected);
    assert.equal(tts.prepareJob('你好。').voice.name, expected);
    for (const name of ['不存在', '']) {
      await assert.rejects(tts.synthesizeNarrationPart('你好。', name, cfg, signal,
        { reuse: () => assert.fail('不能按其他音色查询归档缓存') }), { status: 400 });
    }
  }
  assert.equal(requests.length, 0);
});
