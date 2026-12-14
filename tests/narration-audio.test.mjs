import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { hasNarrationSignal, masterNarrationPcm } from '../lib/narration-pcm.js';
import { buildWav16 } from '../lib/providers/deepseek.js';
import { TTSService } from '../lib/tts.service.js';

function measure(data, from = 0, to = data.length / 2) {
  let squares = 0;
  let peak = 0;
  for (let i = from; i < to; i++) {
    const sample = data.readInt16LE(i * 2);
    peak = Math.max(peak, Math.abs(sample));
    squares += sample ** 2;
  }
  return { rms: Math.sqrt(squares / (to - from)), peak };
}

test('换角时个别瞬态峰值只触发局部限幅，前后平稳台词保持音量', () => {
  for (const rate of [8000, 22050, 24000, 32000, 44100, 48000]) {
    const voice = Buffer.alloc(rate * 2);
    const second = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++) {
      const sample = Math.sin(2 * Math.PI * 400 * i / rate);
      voice.writeInt16LE(Math.round(1800 * sample), i * 2);
      second.writeInt16LE(Math.round(15000 * sample), i * 2);
    }
    // A 4 ms burst straddles two analysis windows and covers both signs.
    const span = Math.round(rate * 0.002);
    for (let i = rate / 2 - span; i < rate / 2 + span; i++) {
      voice.writeInt16LE(i % 2 ? 32767 : -32768, i * 2);
    }
    const processed = masterNarrationPcm(voice, rate);
    const reference = masterNarrationPcm(second, rate);
    assert.equal(processed.length, voice.length);
    assert.equal(measure(processed).peak, Math.round(32768 * 0.94));
    assert.equal(processed.readInt16LE(0), 0);
    assert.equal(processed.readInt16LE(-2 + processed.length), 0);
    for (const start of [0.1, 0.8]) {
      const from = Math.round(rate * start);
      const to = from + Math.round(rate * 0.1);
      const difference = 20 * Math.log10(measure(processed, from, to).rms / measure(reference, from, to).rms);
      assert.ok(Math.abs(difference) < 1, `${rate} Hz, ${start} s, ${difference} dB`);
    }
  }
});

test('短答首尾削弱跳变，不增加停顿或改写缓存输入', () => {
  const fragment = Buffer.from([1, 2, 3, 4]);
  assert.deepEqual(masterNarrationPcm(fragment, 24000), fragment);
  const voice = Buffer.alloc(2400);
  for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(i < 1200 ? 16000 : -16000, i);
  const processed = masterNarrationPcm(voice, 24000);
  assert.equal(processed.length, voice.length);
  assert.ok(Math.abs(processed.readInt16LE(0) - processed.readInt16LE(processed.length - 2)) < 500);
  assert.equal(processed.readInt16LE(400), 16000);
  assert.equal(voice.readInt16LE(0), 16000);
  assert.equal(voice.readInt16LE(voice.length - 2), -16000);
});

test('量化底噪不能冒充说出的台词，归档和重试使用同一检测，保留标点停顿', async () => {
  const home = await mkdtemp(join(tmpdir(), 'narration-dither-'));
  const audio = new AudioStore(undefined, 'narration-dither', home);
  const config = snapshotConfig({ provider: 'custom' });
  const dither = Buffer.alloc(9600);
  for (let i = 0; i < dither.length; i += 2) dither.writeInt16LE(i % 7 - 3, i);
  assert.equal(hasNarrationSignal(dither), false);
  const calls = [];
  let recovered = false;
  const custom = { async *stream(text) {
    calls.push(text);
    const data = recovered && text !== '……' ? Buffer.alloc(dither.length, 7) : dither;
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: data.subarray(0, 413) };
    yield { mime: 'audio/pcm-s16', sampleRate: 24000, data: data.subarray(413) };
  } };
  try {
    const tts = new TTSService(() => config, audio, { custom });
    const render = text => tts.synthesizeNarrationPart(text, 'test-voice', config, AbortSignal.timeout(5000), {
      masterAudio: true, reuse: async () => ({ data: buildWav16(dither, 24000), duration: 0.2 }),
    });
    await assert.rejects(render('几点了？'), /静音/u);
    recovered = true;
    const good = await render('几点了？');
    assert.equal(good.duration, 0.2);
    assert.equal((await render('几点了？')).filename, good.filename);
    assert.equal((await render('……')).duration, 0.2);
    assert.deepEqual(calls, ['几点了？', '几点了？']);
  } finally {
    audio.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
