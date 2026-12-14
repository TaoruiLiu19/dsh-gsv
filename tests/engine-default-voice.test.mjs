import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EngineManager } from '../lib/engine-manager.js';
import { apply } from '../lib/index.js';
import { TTSService } from '../lib/tts.service.js';

const voices = ['甲', '乙'].map(name => ({
  name, speakerAudioPath: name + '.wav', promptAudioPath: name + '-提示.wav', promptText: name + '的台词。',
}));

async function plugin(t, config) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-gsv-start-'));
  const routes = new Map();
  const cleanups = [];
  const starts = [];
  const warmed = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup?.();
    await rm(root, { recursive: true, force: true, maxRetries: 2 });
  });
  t.mock.method(EngineManager.prototype, 'start', async (_config, signal, options = {}) => {
    starts.push({ options, signal });
    return { ok: true, running: true, port: 9880, message: 'ready' };
  });
  t.mock.method(TTSService.prototype, 'warmupVoice', async voice => {
    warmed.push(voice.name);
    return true;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  apply({
    get: key => key === 'dshHomePath' ? (...parts) => join(root, ...parts) : undefined,
    tools: { register() {} },
    connection: { fetch: { register(route) { routes.set(route.path, route); } } },
    effect: callback => cleanups.push(callback()),
    on() {},
  }, config);
  t.mock.timers.tick(2000);
  await Promise.resolve();
  const post = async (path, data, expected = 200) => {
    const route = routes.get('/api/dsh-gsv-tts' + path);
    const response = await route.fetch(new Request('http://localhost' + route.path,
      { method: 'POST', body: JSON.stringify(data) }));
    assert.equal(response.status, expected);
    return response.json();
  };
  return { starts, warmed, post };
}

test('原文或整书预热遵循独立的 GSV 音色设置，无音色时不启动引擎', async t => {
  const config = { provider: 'edge', engineMode: 'eco', voices, defaultVoice: 'zh-CN-XiaoxiaoNeural',
    voiceByProvider: { gsv: '乙' } };
  const { starts, post } = await plugin(t, config);
  const prepared = [];
  t.mock.method(TTSService.prototype, 'warmupNarrationVoices', async (selected, snapshot, signal) => {
    assert.equal(snapshot.provider, 'edge');
    assert.ok(signal instanceof AbortSignal);
    prepared.push(selected.map(voice => voice.name));
    return selected.map(voice => ({ voice: voice.name, ok: true, elapsedMs: 12 }));
  });
  const route = '/narration/warmup';
  const automatic = { defaultVoice: true };
  assert.equal((await post(route, automatic)).results[0].voice, '乙');
  await post(route, { ...automatic, voices: ['甲'] }, 400);
  config.voiceByProvider.gsv = '已删除';
  assert.equal((await post(route, automatic)).results[0].voice, '甲');
  config.voices = [];
  assert.match((await post(route, automatic, 400)).message, /添加 GSV 音色/u);
  assert.deepEqual(prepared, [['乙'], ['甲']]);
  assert.equal(config.provider, 'edge');
  assert.equal(starts.length, 0);
});

test('常驻和手动启动按当前 GSV 默认音色预载，启动后继续预热', async t => {
  const config = { provider: 'gsv', engineMode: 'always', voices, defaultVoice: '甲', voiceByProvider: { gsv: '乙' } };
  const { starts, warmed, post } = await plugin(t, config);
  assert.deepEqual(starts.map(call => call.options), [{ prompt: { promptAudioPath: '乙-提示.wav', promptText: '乙的台词。' } }]);
  assert.deepEqual(warmed, ['乙']);
  config.voiceByProvider.gsv = '已删除';
  assert.equal((await post('/engine/start')).ok, true);
  assert.deepEqual(starts[1].options, { prompt: { promptAudioPath: '甲-提示.wav', promptText: '甲的台词。' } });
  assert.ok(starts[1].signal instanceof AbortSignal);
  assert.deepEqual(warmed, ['乙', '甲']);
});

test('节能模式不自启，小说预热优先使用指定音色，其他提供方不传 GSV 提示', async t => {
  const config = { provider: 'gsv', engineMode: 'eco', voices, defaultVoice: '乙' };
  const { starts, warmed, post } = await plugin(t, config);
  assert.equal(starts.length, 0);
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts === 1) {
      throw new TypeError('connection refused', { cause: Object.assign(new Error(), { code: 'ECONNREFUSED' }) });
    }
    return Response.json({ ok: true });
  });
  const { results } = await post('/narration/warmup', { voices: ['甲'] });
  assert.equal(results[0].ok, true);
  assert.equal(starts[0].options.prompt.promptAudioPath, '甲-提示.wav');
  config.provider = 'edge';
  await post('/engine/start');
  assert.equal(starts[1].options.prompt, undefined);
  config.provider = 'gsv';
  config.voices = [];
  await post('/engine/start');
  assert.equal(starts[2].options.prompt, undefined);
  assert.deepEqual(warmed, []);
});
