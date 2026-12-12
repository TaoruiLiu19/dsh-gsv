import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
    return { tasks, post, finished, close: async () => { await tasks.dispose(); audio.dispose(); } };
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
