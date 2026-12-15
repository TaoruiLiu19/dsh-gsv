// 4.0.0 Provider 单测：EdgeProvider（MP3 透传/精选音色/分层健康退避）+ TTSService 分发（.mp3/.wav 落盘）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { EdgeTTS } from 'node-edge-tts';
import { EdgeProvider } from '../lib/providers/edge.js';
import { TTSService } from '../lib/tts.service.js';
import { AudioStore } from '../lib/audio-store.js';
import { GsvProvider } from '../lib/providers/gsv.js';
import { VoiceManager } from '../lib/voice-manager.js';

const FAKE_VOICES = [
  { ShortName: 'zh-CN-XiaoxiaoNeural', FriendlyName: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)', Gender: 'Female', Locale: 'zh-CN' },
  { ShortName: 'en-US-AriaNeural', FriendlyName: 'Microsoft Aria Online (Natural) - English (United States)', Gender: 'Female', Locale: 'en-US' },
  { ShortName: 'ja-JP-NanamiNeural', FriendlyName: 'Microsoft Nanami Online (Natural) - Japanese', Gender: 'Female', Locale: 'ja-JP' },
  { ShortName: 'zh-CN-shaanxi-XiaoniNeural', FriendlyName: 'Xiaoni', Gender: 'Female', Locale: 'zh-CN-shaanxi' },
];

function okCommunicate() {
  return class {
    stream() {
      return (async function* () {
        yield { type: 'audio', data: Buffer.from('MP3DATA') };
        yield { type: 'WordBoundary', offset: 1n, duration: 1n, text: 'hi' };
      })();
    }
  };
}

test('EdgeProvider.stream：MP3 块透传 + MIME audio/mpeg，WordBoundary 忽略', async () => {
  const ep = new EdgeProvider({ Communicate: okCommunicate(), listVoices: async () => [] });
  const chunks = [];
  for await (const c of ep.stream('你好', 'zh-CN-XiaoxiaoNeural')) chunks.push(c);
  assert.equal(chunks.length, 1, '只透传 audio 块');
  assert.equal(chunks[0].mime, 'audio/mpeg');
  assert.equal(Buffer.from(chunks[0].data).toString(), 'MP3DATA');
});

test('EdgeProvider.stream：provider=edge 但默认音色是本地预设名时回退到晓晓', async () => {
  let usedVoice = '';
  const Capturing = class {
    constructor(_text, options) { usedVoice = options.voice; }
    stream() {
      return (async function* () {
        yield { type: 'audio', data: Buffer.from('MP3') };
      })();
    }
  };
  const ep = new EdgeProvider({ Communicate: Capturing, listVoices: async () => [] });
  for await (const _ of ep.stream('你好', '拉菲')) { /* consume */ }
  assert.equal(usedVoice, 'zh-CN-XiaoxiaoNeural');
});

test('EdgeProvider.stream：连接无音频进度时按单次限时关闭连接', { timeout: 2000 }, async t => {
  let closed = 0;
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    send() {},
    terminate() { closed++; this.emit('close'); },
  });
  t.mock.method(EdgeTTS.prototype, '_connectWebSocket', async () => socket);
  const provider = new EdgeProvider();
  await assert.rejects(async () => {
    for await (const _ of provider.stream('先等一下。', 'zh-CN-YunxiNeural', undefined, 80)) assert.fail('The stalled socket should not yield audio');
  }, /Timed out waiting for Edge TTS/u);
  assert.equal(closed, 1);
});

test('EdgeProvider.listVoices：精选序优先 + zh-CN/en 兜底，日/韩等小众被过滤；中文音色显示官方中文名', async () => {
  const ep = new EdgeProvider({ Communicate: okCommunicate(), listVoices: async () => FAKE_VOICES });
  const voices = await ep.listVoices();
  const ids = voices.map((v) => v.id);
  assert.equal(ids[0], 'zh-CN-XiaoxiaoNeural', '精选序优先');
  assert.ok(ids.includes('en-US-AriaNeural'));
  assert.ok(ids.includes('zh-CN-shaanxi-XiaoniNeural'), 'zh-CN 方言兜底保留');
  assert.ok(!ids.includes('ja-JP-NanamiNeural'), '日/韩应被过滤');
  assert.equal(voices.find((v) => v.id === 'zh-CN-XiaoxiaoNeural').name, '晓晓', '中文音色应显示中文名');
  assert.equal(voices.find((v) => v.id === 'en-US-AriaNeural').name, 'Aria', '英文音色应显示简写名');
  // 未映射的英文音色：从 FriendlyName 截短（去 "Microsoft … Online" 前缀）
  const ep2 = new EdgeProvider({
    Communicate: okCommunicate(),
    listVoices: async () => [{ ShortName: 'en-GB-RyanNeural', FriendlyName: 'Microsoft Ryan Online (Natural) - English (United Kingdom)', Gender: 'Male', Locale: 'en-GB' }],
  });
  assert.equal((await ep2.listVoices())[0].name, 'Ryan');
});

test('EdgeProvider.health：失败→rateLimited 标记 + 退避期内不重复试合成', async () => {
  let constructed = 0;
  const FailCom = class { constructor() { constructed++; } stream() { return (async function* () { throw new Error('HTTP 429 rate limit exceeded'); })(); } };
  let now = 0;
  const ep = new EdgeProvider({ Communicate: FailCom, listVoices: async () => [] }, () => now);
  const h1 = await ep.health();
  assert.equal(h1.available, false);
  assert.equal(h1.rateLimited, true);
  assert.equal(constructed, 1);
  const h2 = await ep.health(); // 退避期内：缓存，不重试
  assert.equal(constructed, 1);
  assert.equal(h2.available, false);
});

test('EdgeProvider.health：连续失败退避 60s → 120s（行为验证）', async () => {
  let constructed = 0;
  const FailCom = class { constructor() { constructed++; } stream() { return (async function* () { throw new Error('boom'); })(); } };
  let now = 0;
  const ep = new EdgeProvider({ Communicate: FailCom, listVoices: async () => [] }, () => now);
  await ep.health(); // 第 1 次失败 → backoff 60s
  assert.equal(constructed, 1);
  now += 59000;
  await ep.health(); // 60s 内 → 缓存
  assert.equal(constructed, 1);
  now += 2000; // 共 61s → 超时 → 重试
  await ep.health(); // 第 2 次失败 → backoff 120s
  assert.equal(constructed, 2);
  now += 119000;
  await ep.health(); // 120s 内 → 缓存
  assert.equal(constructed, 2);
  now += 2000; // 共 121s → 重试
  await ep.health(); // 第 3 次失败
  assert.equal(constructed, 3);
});

test('EdgeProvider.health：成功→available + 重置退避', async () => {
  let constructed = 0;
  const OkCom = class { constructor() { constructed++; } stream() { return (async function* () { yield { type: 'audio', data: Buffer.from('x') }; })(); } };
  let now = 0;
  const ep = new EdgeProvider({ Communicate: OkCom, listVoices: async () => [] }, () => now);
  const h = await ep.health();
  assert.equal(h.available, true);
  assert.equal(h.rateLimited, undefined);
  const h2 = await ep.health(); // 缓存
  assert.equal(constructed, 1);
});

// ─── TTSService 分发：edge → .mp3（MIME 透传）；gsv → .wav（PCM 装配） ───
const baseConfig = {
  apiUrl: 'http://localhost:9880',
  voices: [],
  defaultVoice: '',
  autoPlay: false,
  interruptOnNew: true,
  timeout: 30000,
  installDir: './x',
  voiceRegistryUrl: '',
  schemaVersion: 1,
  provider: 'gsv',
  quotaDaily: null,
};

test('TTSService：edge provider 合成保存 .mp3，audioLen=0（时长由浏览器解码）', async () => {
  const store = new AudioStore('http://host');
  const FakeEdge = {
    kind: 'edge',
    listVoices: async () => [{ id: 'v1', name: 'V1', gender: 'F', locale: 'zh-CN' }],
    stream: async function* () { yield { mime: 'audio/mpeg', data: Buffer.from('MP3BYTES') }; },
    health: async () => ({ available: true }),
  };
  const tts = new TTSService(() => ({ ...baseConfig, provider: 'edge', defaultVoice: 'v1' }), store, { edge: FakeEdge });
  const r = await tts.synthesize('你好');
  assert.ok(r.filename.endsWith('.mp3'));
  assert.equal(r.audioLen, 0);
  assert.ok(r.audioUrl.includes(r.filename));
});

test('TTSService：gsv provider 合成保存 .wav 并携带总时长', async () => {
  const store = new AudioStore('http://host');
  const FakeGsv = {
    kind: 'gsv',
    streamWithPreset: async function* () {
      yield { mime: 'audio/pcm-f32', data: Buffer.from([1, 2, 3, 4]), sampleRate: 32000 };
      yield { mime: 'audio/meta', data: new Uint8Array(0), totalDuration: 3.5 };
    },
    listVoices: async () => [],
    health: async () => ({ available: true }),
  };
  const tts = new TTSService(() => baseConfig, store, { gsv: FakeGsv });
  const r = await tts.synthesize('你好', { name: 'v', speakerAudioPath: 'a', promptAudioPath: 'b', promptText: '' });
  assert.ok(r.filename.endsWith('.wav'));
  assert.equal(r.audioLen, 3.5);
});

test('TTSService：edge 模式拒绝本地预设对象（清晰报错）', async () => {
  const store = new AudioStore('http://host');
  const tts = new TTSService(() => ({ ...baseConfig, provider: 'edge' }), store, { edge: { kind: 'edge', listVoices: async () => [], stream: async function* () {}, health: async () => ({ available: true }) } });
  await assert.rejects(
    () => tts.synthesize('你好', { name: 'v', speakerAudioPath: 'a', promptAudioPath: 'b', promptText: '' }),
    /Edge（云端简单）模式不支持本地音色预设/,
  );
});

// ─── GsvProvider 请求体：多说话人融合（speakerMix）与 noise_scale 透传 ───
/** 拦截 fetch，返回一段最小 SSE（event: done），并把请求体收集起来。 */
function stubFetchCapture(sseBody = 'event: done\ndata: {"total_duration":1}\n\n') {
  const captured = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseBody));
          controller.close();
        },
      }),
    };
  };
  return {
    captured,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test('GsvProvider：speakerMix 以对象下发（多说话人融合），noiseScale 随请求透传', async () => {
  const stub = stubFetchCapture();
  try {
    const provider = new GsvProvider({ getConfig: () => ({ ...baseConfig }) });
    const voice = {
      name: 'mix',
      speakerAudioPath: 'a.wav',
      promptAudioPath: 'p.wav',
      promptText: 't',
      speakerMix: { 'a.wav': 0.7, 'b.wav': 0.3 },
      noiseScale: 0.5,
    };
    for await (const _chunk of provider.streamWithPreset('你好', voice)) {
      // 排空：只关心请求体
    }
    assert.deepEqual(stub.captured[0].speaker_audio, { 'a.wav': 0.7, 'b.wav': 0.3 }, '应下发融合对象而非单路径');
    assert.equal(stub.captured[0].noise_scale, 0.5);
    assert.equal(stub.captured[0].speed, 1, '未配置 gsvSpeed 时默认 1');
  } finally {
    stub.restore();
  }
});

test('GsvProvider：无 speakerMix / noiseScale 时保持旧行为（单路径且不发 noise_scale）', async () => {
  const stub = stubFetchCapture();
  try {
    const provider = new GsvProvider({ getConfig: () => ({ ...baseConfig }) });
    const voice = { name: 'solo', speakerAudioPath: 'a.wav', promptAudioPath: 'p.wav', promptText: 't' };
    for await (const _chunk of provider.streamWithPreset('你好', voice)) {
      // 排空
    }
    assert.equal(stub.captured[0].speaker_audio, 'a.wav');
    assert.ok(!('noise_scale' in stub.captured[0]), '未配置时不应发送该字段，避免改变既有用户行为');
    assert.equal(stub.captured[0].stream_chunk, 25);
    assert.equal(stub.captured[0].boost_first_chunk, undefined);
    for await (const _chunk of provider.streamWithPreset('小说台词。', voice, undefined, { narration: true })) {
      // 排空
    }
    assert.equal(stub.captured[1].stream_chunk, 75);
    assert.equal(stub.captured[1].boost_first_chunk, false);
  } finally {
    stub.restore();
  }
});

test('GSV 角色预热串行准备参考音频，不发起合成', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines = t.mock.method(AbortSignal, 'timeout', timeout);
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return Response.json({ ok: calls.length === 1 });
  };
  const audio = new AudioStore(undefined, 'gsv-cast-warmup-test');
  const config = { ...baseConfig, provider: 'gsv', apiUrl: 'http://127.0.0.1:18880' };
  const tts = new TTSService(() => config, audio);
  const voices = ['first', 'second'].map(name => ({
    name, speakerAudioPath: name + '.wav', promptAudioPath: name + '.wav', promptText: name,
  }));
  try {
    const warmed = await tts.warmupNarrationVoices(voices, config, new AbortController().signal);
    assert.ok(deadlines.mock.calls.some(call => call.arguments[0] === 60_000));
    assert.deepEqual(warmed.map(({ voice, ok }) => [voice, ok]), [['first', true], ['second', false]]);
    assert.deepEqual(calls.map(({ url, body }) => [url, body.speaker_audio, body.prompt_text]),
      [['http://127.0.0.1:18880/warmup', 'first.wav', 'first'], ['http://127.0.0.1:18880/warmup', 'second.wav', 'second']]);
    assert.ok(calls.every(({ body }) => !('text' in body)));
    await assert.rejects(tts.warmupNarrationVoices(voices, config, AbortSignal.abort()), /aborted/i);
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = original; audio.dispose(); }
});

test('GsvProvider：融合权重归一化，非法权重与越界 noiseScale 被丢弃', async () => {
  const stub = stubFetchCapture();
  try {
    const provider = new GsvProvider({ getConfig: () => ({ ...baseConfig }) });
    const voice = {
      name: 'mix', speakerAudioPath: 'a.wav', promptAudioPath: 'p.wav', promptText: 't',
      speakerMix: { 'a.wav': 2, 'b.wav': 2, 'bad.wav': -1 },
      noiseScale: 3,
    };
    for await (const _chunk of provider.streamWithPreset('你好', voice)) { /* drain */ }
    assert.deepEqual(stub.captured[0].speaker_audio, { 'a.wav': 0.5, 'b.wav': 0.5 });
    assert.ok(!('noise_scale' in stub.captured[0]), '越界值不应下发');
  } finally {
    stub.restore();
  }
});

test('GsvProvider：未知音色名称报错而不是回退到默认预设', async () => {
  const stub = stubFetchCapture();
  try {
    const config = {
      ...baseConfig,
      voices: [{ name: '默认', speakerAudioPath: 'a.wav', promptAudioPath: 'p.wav', promptText: 't' }],
      defaultVoice: '默认',
    };
    const provider = new GsvProvider({
      getConfig: () => config,
      voiceManager: new VoiceManager(() => config),
    });
    await assert.rejects(async () => {
      for await (const _chunk of provider.stream('你好', '不存在的音色')) { /* drain */ }
    }, /未找到音色/u);
    assert.equal(stub.captured.length, 0, '不应向默认音色发请求');
  } finally {
    stub.restore();
  }
});

test('GSV 试听与通用合成拒绝不存在的显式预设，省略音色仍可使用默认值', async () => {
  const { registerPlaybackRoutes } = await import('../lib/playback-routes.js');
  const config = () => ({ ...baseConfig, defaultVoice: '旁白', voices: [
    { name: '旁白', speakerAudioPath: 'a.wav', promptAudioPath: 'p.wav', promptText: '示例' },
  ] });
  const tts = new TTSService(config, {});
  const jobs = [];
  tts.synthesizePart = async job => {
    jobs.push(job.voice.name);
    return { audioUrl: '/preview.wav', audioLen: 1 };
  };
  assert.equal(tts.prepareJob('早上好。').voice.name, '旁白');
  await assert.rejects(tts.synthesize('早上好。', '已移除'), { status: 400 });
  const routes = new Map();
  registerPlaybackRoutes({ effect() {}, on() {}, connection: { fetch: {
    register(route) { routes.set(route.path, route); },
  } } }, { config, tts, previewText: '早上好。' });
  const path = '/api/dsh-gsv-tts/provider/preview';
  const preview = voice => routes.get(path).fetch(new Request('http://localhost' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'gsv', voice }),
  }));
  const missing = await preview('已移除');
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).message, /已移除/u);
  assert.deepEqual(jobs, []);
  assert.equal((await (await preview('旁白')).json()).voiceUsed, '旁白');
  assert.deepEqual(jobs, ['旁白']);
});

test('Edge 预连接只握手一次，未被使用的连接随请求撤销关闭', async t => {
  const sockets = [];
  t.mock.method(EdgeTTS.prototype, '_connectWebSocket', async () => {
    const socket = Object.assign(new EventEmitter(), {
      sent: [], readyState: 1, send(data) {
        this.sent.push(data);
        if (this.sent.length === 2) queueMicrotask(() => this.emit('message', 'Path:turn.end', false));
      },
      terminate() { this.readyState = 3; this.emit('close'); },
      close() { this.terminate(); },
    });
    sockets.push(socket);
    return socket;
  });
  const provider = new EdgeProvider();
  const abort = new AbortController();
  provider.prepareLive(abort.signal);
  provider.prepareLive(abort.signal);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].sent.length, 0);
  await Array.fromAsync(provider.stream('首句。', 'zh-CN-YunxiNeural', abort.signal, 2000, true));
  assert.equal(sockets.length, 1);
  assert.match(sockets[0].sent[1], /zh-CN-YunxiNeural/);
  provider.prepareLive(abort.signal);
  abort.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets[1].readyState, 3);
  assert.deepEqual(sockets[1].sent, []);
});

test('Edge 在线语音限流时不改用另一个人，不重复请求', async t => {
  const calls = [];
  const audio = new AudioStore();
  t.after(() => audio.dispose());
  const tts = new TTSService(() => ({ ...baseConfig, provider: 'edge' }), audio, {
    edge: { async *stream(text, voice) {
      calls.push(voice);
      throw new Error('HTTP 429');
    } },
  });
  await assert.rejects(tts.synthesize('我来读。', 'zh-CN-YunxiNeural'), /429/);
  assert.deepEqual(calls, ['zh-CN-YunxiNeural']);
});

test('用户试听句只传给本地 GSV，保留混音和噪声参数，云端使用固定问候', async () => {
  const { registerPlaybackRoutes } = await import('../lib/playback-routes.js');
  const routes = new Map(), calls = [];
  const tts = { async synthesize(text, voice, _signal, provider) {
    calls.push({text,voice,provider});
    return {audioUrl:'/clip',audioLen:0.8};
  } };
  registerPlaybackRoutes({ effect() {}, on() {}, connection: { fetch: {
    register(route) { routes.set(route.path, route); },
  } } }, { config:()=>({provider:'edge'}), tts, previewText:'你好，欢迎回来。' });
  const post = (name, body) => {
    const path = '/api/dsh-gsv-tts/' + name;
    return routes.get(path).fetch(new Request('http://localhost' + path, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    }));
  };
  const voice = {name:'测试', speakerAudioPath:'a.wav', promptAudioPath:'b.wav', promptText:'你好。',
    noiseScale:0, speakerMix:{'v.wav':0.6,'z.wav':0.4}};
  assert.equal((await post('preview',{voice,sample:'你回来啦？'})).status,200);
  assert.deepEqual(calls[0],{text:'你回来啦？',voice,provider:'gsv'});
  await post('preview',{voice,language:'en'});
  assert.match(calls[1].text,/welcome back/i);
  await post('preview',{voice,sample:' '});
  assert.equal(calls[2].text,'你好，欢迎回来。');
  await post('provider/preview',{provider:'edge',voice:'zh-CN-XiaoxiaoNeural',sample:'本地试听句'});
  assert.deepEqual(calls[3],{provider:'edge',voice:'zh-CN-XiaoxiaoNeural',text:'你好，欢迎回来。'});
  for(const sample of [true,[],{},'a'.repeat(121)]) assert.equal((await post('preview',{voice,sample})).status,400);
  assert.equal(calls.length,4);
});

test('并发 Edge 自诊断共享一次真实结果，不能在首个检查完成前误报就绪', async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  class SlowCheck {
    async *stream() {
      calls++;
      await pending.promise;
      throw new Error('HTTP 429');
    }
  }
  const ep = new EdgeProvider({Communicate:SlowCheck});
  const first = ep.health(), second = ep.health();
  assert.equal(calls,1);
  pending.resolve();
  const results = await Promise.all([first,second]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[1].available,false);
  assert.ok(results[1].rateLimited);
  assert.deepEqual(await ep.health(),results[0]);
  assert.equal(calls,1);
});

test('握手进行中点停止会立刻结束 Edge 请求并释放晚到的连接，不发正文', {timeout:2500}, async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.mock.method(EdgeTTS.prototype,'_connectWebSocket',async () => {
    started.resolve();
    return pending.promise;
  });
  const ep = new EdgeProvider(), abort = new AbortController();
  ep.prepareLive(abort.signal);
  const task = ep.stream('尚未开始的朗读。','zh-CN-XiaoxiaoNeural',abort.signal,2000,true).next();
  await started.promise;
  await new Promise(resolve=>setImmediate(resolve));
  abort.abort();
  await assert.rejects(task,{name:'AbortError'});
  let closed = 0, sent = 0;
  pending.resolve({readyState:1, terminate(){closed++;},send(){sent++;}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(closed,1);
  assert.equal(sent,0);
});

test('常驻启动与手动预热复用同一份参考，独立取消，完成后不复用旧结果', async t => {
  const config = { ...baseConfig, apiUrl: 'http://127.0.0.1:19056' };
  const gsv = new GsvProvider({ getConfig: () => config });
  const voice = { name: '甲', speakerAudioPath: 'a.wav', promptAudioPath: 'b.wav', promptText: '你好。' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal, body }) => {
    const gate = Promise.withResolvers();
    requests.push({ url, signal, body, gate });
    signal.addEventListener('abort', () => gate.reject(signal.reason), { once: true });
    await gate.promise;
    return Response.json({ ok: true });
  });
  const controller = new AbortController();
  const manual = gsv.warmup(voice, { signal: controller.signal, startEngine: true });
  const background = gsv.warmup({ ...voice });
  const changed = gsv.warmup({ ...voice, promptText: '新逐字稿。' });
  await Promise.resolve();
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].body).prompt_text, '新逐字稿。');
  controller.abort();
  await assert.rejects(manual, { name: 'AbortError' });
  assert.ok(!requests[0].signal.aborted);
  for (const request of requests) request.gate.resolve();
  assert.deepEqual(await Promise.all([background, changed]), [true, true]);
  const next = new AbortController();
  const retry = gsv.warmup(voice, { signal: next.signal });
  await Promise.resolve();
  assert.equal(requests.length, 3);
  next.abort();
  await assert.rejects(retry, { name: 'AbortError' });
  assert.ok(requests[2].signal.aborted);
});
