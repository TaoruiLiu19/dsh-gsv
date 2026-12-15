import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GsvProvider, gsvReading } from '../lib/providers/gsv.js';
import { snapshotConfig } from '../lib/config.js';

const text = '重庆的银行行长说，这条路很长，我们可以重新走一遍。';
const preset = { name: 'A', speakerAudioPath: 's.wav', promptAudioPath: 'p.wav', promptText: '提示' };
const legacy = "我们都是小怪兽，有一天会被正义的奥特曼杀死。我们都是小怪兽，有一天会被正义的奥特曼杀死。\\n今天能不能出去玩，知道了，我该睡觉了。晚安，过会儿我就要回家了，可以再陪我玩一会儿吗？能带我出去玩吗？迪士尼就好";

test('绘梨衣只修正市场原版，保留用户录音、改写、同名预设', () => {
  const manifest = JSON.parse(readFileSync(new URL('../docs/voices.json', import.meta.url), 'utf8'));
  const original = { ...preset, id: 'voice-5cadda94', source: 'registry', promptText: legacy };
  const other = [{ ...original, promptText: '自行修订' }, { ...original, id: 'user' }, { ...original, source: 'user' }];
  const voices = snapshotConfig({ voices: { get: () => [original, { ...original, promptText: legacy.replace('\\n', '\n') }, ...other] } }).voices;
  const promptText = manifest.voices.find(x => x.id === original.id).promptText;
  assert.equal(promptText.split('我们都是小怪兽').length, 2);
  assert.ok(!promptText.includes('\\n'));
  assert.deepEqual(voices.slice(0, 2), Array(2).fill({ ...original, promptText }));
  assert.deepEqual(voices.slice(2), other);
  assert.equal(original.promptText, legacy);
});

test('本地读音限定上下文，显式词典优先', () => {
  assert.equal(gsvReading(text), '重庆的银航航掌说，这条路很常，我们可以重新走一遍。');
  assert.equal(gsvReading('长大了，很长进，行长。'), '长大了，很长进，行长。');
  assert.equal(gsvReading('很长时间', '[edge]\n很长=很掌'), '很常时间');
  assert.equal(gsvReading(text, '[gsv]\n很长=很掌\n银行行长=银航航长'), text);
});

function engine(t, attempts, speed = 1) {
  const bodies = [];
  const provider = new GsvProvider({ getConfig: () => ({ apiUrl: 'http://localhost', timeout: 3000, gsvSpeed: speed }) });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    const durations = attempts[bodies.length];
    bodies.push(body);
    const audio = durations.map((seconds, index) => {
      const payload = {
        sample_rate: 8000, audio: Buffer.alloc(8000 * seconds * 4, bodies.length).toString('base64'),
        subtitles: [{ text: index ? '很常' : '银航航掌', start_s: index, end_s: index + 1 }],
      };
      return 'event: audio\ndata: ' + JSON.stringify(payload) + '\n\n';
    }).join('');
    return new Response(audio + 'event: done\ndata: {"total_duration":999}\n\n');
  });
  return { bodies, run: (input = text, opts, signal) => provider.streamWithPreset(input, preset, signal, opts) };
}

test('1.96 秒残句不泄漏到播放与字幕，按实际采样累计，仅重试同一音色一次', async t => {
  const { run, bodies } = engine(t, [[1.96], [1, 2, 3]]);
  const parts = await Array.fromAsync(run(text, { captions: true }));
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], { ...bodies[0], force_mandarin: true });
  assert.equal(bodies[0].text, gsvReading(text));
  assert.deepEqual(parts.map(p => p.data[0]), [2, 2, 2, undefined]);
  assert.deepEqual(parts.slice(0, 2).map(p => p.cues[0].text), ['银行行长', '很长']);
});

test('连续异常短的音频明确失败，无任何已放行的音频块', async t => {
  const { run, bodies } = engine(t, [[1], [1]]);
  await assert.rejects(run().next(), /漏读/);
  assert.equal(bodies.length, 2);
});

test('短句、中英混合、加速播放及主动取消', async t => {
  const { run, bodies } = engine(t, [[0.5], [1], [1.96]], 2);
  for (const input of ['好。', 'Welcome！' + text, text]) assert.equal((await Array.fromAsync(run(input))).length, 2);
  await assert.rejects(run(text, {}, AbortSignal.abort()).next(), { name: 'AbortError' });
  assert.equal(bodies.length, 3);
});

test('普通朗读与试听在拒绝连接时各自只启动一次，模型加载不占合成时限', async t => {
  const cfg = snapshotConfig({ provider:'gsv', voices:[preset] });
  const seen = [];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls % 2) throw new TypeError('fetch failed', { cause: Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }) });
    return new Response('event: audio\ndata: {"audio":"AAAAAA==","sample_rate":32000}\n\nevent: done\ndata: {"total_duration":1}\n\n');
  });
  const gsv = new GsvProvider({
    getConfig: () => cfg,
    async startNarrationEngine(config, signal, voice) {
      assert.equal(config, cfg);
      seen.push(voice);
      await new Promise(resolve => setTimeout(resolve, 65));
      signal.throwIfAborted();
      return true;
    },
  });
  for (const captions of [true, false]) {
    const items = await Array.fromAsync(gsv.streamWithPreset('你好', preset, t.signal, { timeoutMs: 45, captions }));
    assert.equal(items[0].data.length, 4);
  }
  assert.deepEqual(seen, [preset, preset]);
  assert.equal(calls, 4);
});
