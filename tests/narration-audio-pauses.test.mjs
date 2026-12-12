import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { shortenGsvPauses } from '../lib/narration-pcm.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { parseWav } from '../lib/providers/deepseek.js';
import { TTSService } from '../lib/tts.service.js';

function samples(rate, ms, value) {
  const data = Buffer.alloc(Math.round(rate * ms / 1000) * 2);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE(value, i);
  return data;
}

test('GSV 只在长静音中间平滑拼接，不改字音、尾音、片段两端和原缓存', () => {
  for (const rate of [8000, 16000, 24000, 32000, 44100, 48000]) {
    const word = samples(rate, 200, 3500);
    const outside = samples(rate, 800, 0);
    const left = Buffer.concat([outside, word]);
    const right = Buffer.concat([word, outside]);
    const original = Buffer.concat([left, samples(rate, 600, 18), samples(rate, 600, -18),
      word, samples(rate, 720, 0), right]);
    const copy = Buffer.from(original);
    const output = shortenGsvPauses(original, rate, '门开了，天也亮了。');
    assert.deepEqual(original, copy);
    const first = left.length + Math.round(rate * 0.62) * 2;
    const second = first + word.length + Math.round(rate * 0.57) * 2;
    assert.equal(output.length, second + right.length);
    assert.deepEqual(output.subarray(0, left.length), left);
    assert.deepEqual(output.subarray(first, first + word.length), word);
    assert.deepEqual(output.subarray(second), right);
    for (let i = left.length + 2; i < first; i += 2) {
      assert.ok(Math.abs(output.readInt16LE(i) - output.readInt16LE(i - 2)) <= 1);
    }
  }
});

test('短停顿、轻微吸气和带省略号的迟疑都保留', () => {
  const pcm = (ms, value = 0) => samples(32000, ms, value);
  const word = pcm(200, 3000);
  const line = (...parts) => Buffer.concat([word, ...parts, word]);
  for (const pause of [line(pcm(520)), line(pcm(480), pcm(80, 48), pcm(460))]) {
    assert.equal(shortenGsvPauses(pause, 32000, '等等，先听。'), pause);
  }
  const faint = line(pcm(1000));
  faint.writeInt16LE(220, Math.round(0.7 * 32000) * 2);
  assert.equal(shortenGsvPauses(faint, 32000, '风停了。'), faint);
  const dramatic = line(pcm(840));
  for (const text of ['我……知道。', '你——回来了。', 'No... wait.']) {
    assert.equal(shortenGsvPauses(dramatic, 32000, text), dramatic);
  }
});

test('GSV 试听与成章命中同一片段，换角停顿独立，普通朗读与自定义 TTS 不压缩', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gsv-pauses-'));
  const audio = new AudioStore(undefined, 'gsv-pauses', home);
  const voices = ['风', '云'].map(name => ({ name, speakerAudioPath: name, promptAudioPath: name, promptText: name }));
  const config = snapshotConfig({ provider: 'gsv', voices });
  const signal = AbortSignal.timeout(15000);
  const rate = 24000;
  const word = samples(rate, 200, 4000);
  const raw = Buffer.concat([word, samples(rate, 1200, 0), word]);
  const floats = Buffer.alloc(raw.length * 2);
  for (let i = 0; i < raw.length; i += 2) floats.writeFloatLE(raw.readInt16LE(i) / 32768, i * 2);
  const calls = [];
  const gsv = { async *streamWithPreset(text, voice) {
    calls.push([text, voice.name]);
    for (const data of [floats.subarray(0, floats.length / 2), floats.subarray(floats.length / 2)]) {
      yield { mime: 'audio/pcm-f32', sampleRate: rate, data };
    }
  } };
  const custom = { async *stream() { yield { mime: 'audio/pcm-s16', sampleRate: rate, data: raw }; } };
  const tts = new TTSService(() => config, audio, { gsv, custom });
  const tasks = new NarrationTasks(() => config, tts, audio);
  const text = '山顶的雾散了。';
  const input = { script: '旁白｜' + text + '\n阿远｜快看天边。', cast: { 旁白: '风', 阿远: '云' }, pauseMs: 350 };
  const request = url => new Request(new URL(url, 'http://localhost'));
  try {
    const audition = await tasks.audition({ ...input, line: 1 }, signal);
    assert.equal(audition.duration, 1.02);
    assert.equal(audition.text, text);
    const clip = parseWav(Buffer.from(await audio.serve(request(audition.audioUrl)).arrayBuffer())).data;
    const { id } = tasks.start(input);
    let state = tasks.status(id);
    while (state.status === 'rendering') {
      await tasks.waitForProgress(id, state.ready, signal);
      state = tasks.status(id);
    }
    assert.equal(state.status, 'complete', state.error);
    assert.deepEqual(calls, [[text, '风'], ['快看天边。', '云']]);
    assert.equal(state.parts[0].url, audition.audioUrl);
    assert.deepEqual(state.parts.map(part => part.pauseBefore), [0, 0.35]);
    const chapter = parseWav(Buffer.from(await tasks.serveArchivedAudio(request(state.audioUrl)).arrayBuffer())).data;
    assert.deepEqual(chapter, Buffer.concat([clip, samples(rate, 350, 0), clip]));
    assert.equal(Math.round(state.duration * rate) * 2, chapter.length);
    const normal = await tts.synthesizeFullWav(text, voices[0], signal);
    assert.equal(normal.duration, 1.6);
    const other = await tts.synthesizeNarrationPart(text, 'voice-test', snapshotConfig({ provider: 'custom' }),
      signal, { masterAudio: true });
    assert.equal(other.duration, 1.6);
  } finally {
    await tasks.dispose();
    audio.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
