import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { snapshotConfig } from '../lib/config.js';
import { LiveSpeechQueue } from '../lib/live-speech.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';

function sessionFixture(t, provider = 'edge') {
  const config = snapshotConfig({ provider, autoPlay: true, liveReply: true });
  const session = { id: 'session' };
  const hooks = {}, routes = new Map(), calls = [];
  let cleanup;
  let hold;
  const ctx = {
    effect(f) { cleanup = f(); },
    sessions: new Map([[session.id, session]]),
    on(name, f) { hooks[name] = f; },
    connection: { fetch: { register(r) { routes.set(r.path, r); } } },
  };
  const tts = {
    prepareJob(text, _voice, _kind, _limit, config) { return { text, voice: 'test', config }; },
    cachedComplete(job) { return { audioUrl: job.text, duration: 1 }; },
    async *streamSegments(job, signal) {
      if (hold) await hold.promise;
      signal.throwIfAborted();
      yield { url: job.text, text: job.text, index: 0, duration: 1, total: 1 };
    },
  };
  registerPlaybackRoutes(ctx, { config: () => config, tts });
  t.after(() => { hold?.resolve(); cleanup(); });
  function frame(type, attemptId, text) {
    hooks['agent/assistant-stream']({ agent: { session }, frame: {
      type, attemptId, chunk: { type: 'text-delta', text }, outcome: { kind: 'abandoned' },
    } });
  }
  const send = (path, body, signal, headers) => {
    const route = routes.get('/api/dsh-gsv-tts/autoplay/' + path);
    if (path === 'speak') calls.push({ ...body, signal });
    return route.fetch(new Request('http://localhost' + route.path, {
      method: 'POST', body: JSON.stringify({ sessionId: session.id, ...body }), signal, headers,
    }));
  };
  return { session, config, calls, send, frame, hold() { return hold = Promise.withResolvers(); } };
}

test('长轮询在新句和撤销时立即返回，不返回正文，取消或超时释放监听器', async t => {
  const { frame, send } = sessionFixture(t);
  const poll = async (sinceSeq, revision, signal) =>
    (await send('poll', { sinceSeq, revision, waitMs: 1400 }, signal)).json();
  const initial = await poll();
  assert.deepEqual(initial, { seq: 0, revision: 0 });
  const waiting = poll(0, 0);
  await setImmediate();
  frame('start', 'a');
  frame('chunk', 'a', '第一句。');
  const next = await waiting;
  assert.equal(next.canPrepareNext, true);
  assert.equal(next.seq, 1);
  assert.ok(!JSON.stringify(next).includes('第一句'));
  const withdrawn = poll(1, next.revision);
  await setImmediate();
  frame('end', 'a');
  assert.deepEqual((await withdrawn).cancelled, ['a']);
  const queue = new LiveSpeechQueue();
  const active = new AbortController();
  const cancelled = queue.waitForChange(0, 1400, active.signal);
  active.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await queue.waitForChange(0, 5, new AbortController().signal);
  assert.equal(queue.listeners.size, 0);
});

test('快速生成长回答时，首句不会被后面 32 句挤掉', () => {
  const q = new LiveSpeechQueue();
  const config = snapshotConfig({ autoPlay: true, liveReply: true });
  q.accept({ type: 'start', attemptId: 'long' }, config);
  for (let n = 1; n <= 80; n++) {
    q.accept({ type: 'chunk', attemptId: 'long', chunk: { type: 'text-delta', text: '第' + n + '句。' } }, config);
  }
  assert.equal(q.items[0].text, '第1句。');
  assert.equal(q.items.length, 80);
});

function watcher(t, provider, interruptOnNew = true) {
  const fixture = sessionFixture(t, provider);
  fixture.config.interruptOnNew = interruptOnNew;
  const contexts = new Map();
  const scope = { getSnapshot: () => ({ value: fixture.config }), subscribe: () => () => {} };
  const document = { hidden: false, querySelector: () => null };
  class Audio extends EventTarget {
    constructor(src) { super(); this.src = src; this.duration = 1; this.currentTime = 0; }
    play() { this.dispatchEvent(new Event('playing')); return Promise.resolve(); }
    pause() { this.dispatchEvent(new Event('pause')); }
    removeAttribute() { this.src = ''; }
    load() {}
  }
  let now = 0, effect, interval, plugin;
  const runtime = { Component: class {}, useEffect(f) { effect = f; } };
  const window = { __ModuleLoader__: { load(entry) {
    plugin = entry.factory(name => name === 'react' ? runtime : {});
  } } };
  const fetch = (path, options) => {
    if (path.endsWith('/metrics')) return Promise.resolve(Response.json({}));
    const body = JSON.parse(options.body);
    if ('waitMs' in body) body.waitMs = 0;
    return fixture.send(path.split('/').at(-1), body, options.signal, options.headers);
  };
  const client = new Function('window', 'document', 'Audio', 'fetch', 'performance', 'setInterval', 'clearInterval',
    readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'));
  client(window, document, Audio, fetch, { now: () => now }, f => { interval = f; }, () => {});
  plugin.apply({
    effect() {}, locale: { bind: () => k => k }, configForms: { get: () => scope },
    slots: { inject: (_name, f) => f(), register(def, component) { contexts.set(def.name, component); return () => {}; } },
  });
  contexts.get('conversation.input.overlay')({ sessionId: fixture.session.id, scope });
  t.after(effect());
  async function tick() {
    await setImmediate();
    now += 300;
    await interval();
    await setImmediate();
  }
  return { ...fixture, player: plugin.player, tick, document };
}

for (const provider of ['edge', 'gsv']) {
  test(provider + ' 同回复只提前一条，暂停、续播、手动停止及下一条回复相互隔离', async t => {
    const { player, frame, tick, calls } = watcher(t, provider, false);
    await tick();
    frame('start', 'a');
    frame('chunk', 'a', '第一句。第二句。第三句。');
    await tick();
    assert.equal(player.audio.src, '第一句。');
    player.pause();
    await tick();
    assert.equal(calls.length, 1);
    player.resume();
    await tick();
    const ahead = player.preloaded.audio;
    assert.equal(ahead.src, '第二句。');
    await tick();
    assert.deepEqual(calls.map(x => x.ahead), [false, true]);
    player.audio.dispatchEvent(new Event('ended'));
    assert.equal(player.audio, ahead);
    await tick();
    assert.equal(player.preloaded.audio.src, '第三句。');
    const removed = player.preloaded.audio;
    player.stop();
    assert.equal(removed.src, '');
    frame('chunk', 'a', '不要重启。');
    await tick();
    assert.equal(player.state, 'idle');
    assert.equal(calls.length, 3);
    frame('start', 'b');
    frame('chunk', 'b', '新回复。');
    await tick();
    assert.equal(player.audio.src, '新回复。');
  });
}
test('等待下一句时撤销会中止预合成，过期结果不能覆盖新播放', async t => {
  const { player, frame, tick, calls, hold } = watcher(t, 'edge');
  await tick();
  frame('start', 'a');
  frame('chunk', 'a', '第一句。第二句。');
  await tick();
  const pending = hold();
  await tick();
  player.audio.dispatchEvent(new Event('ended'));
  assert.equal(player.state, 'loading');
  frame('end', 'a');
  await tick();
  assert.equal(player.state, 'idle');
  assert.equal(calls[1].signal.aborted, true);
  player.play('manual', [{ url: 'new' }]);
  pending.resolve();
  await tick();
  assert.equal(player.key, 'manual');
  assert.equal(player.backlog.length, 0);
});
for (const provider of ['deepseek', 'custom']) {
  test(provider + ' 播放期间不提前请求，服务端拒绝强制预取', async t => {
    const { player, frame, tick, calls, send } = watcher(t, provider);
    await tick();
    frame('start', 'paid');
    frame('chunk', 'paid', '第一句。第二句。');
    await tick();
    await tick();
    assert.equal(calls.length, 1);
    assert.equal((await send('speak', { seq: 2, messageId: 'paid:2', ahead: true })).status, 409);
    player.audio.dispatchEvent(new Event('ended'));
    await tick();
    assert.equal(player.audio.src, '第二句。');
  });
}

test('多次增量中的小数、行内代码、围栏、网页与表格不会拆开或漏出链接尾部', () => {
  const q = new LiveSpeechQueue();
  const config = snapshotConfig({ autoPlay: true, liveReply: true });
  q.accept({ type: 'start', attemptId: 'markup' }, config);
  const send = text => q.accept({ type:'chunk', attemptId:'markup', chunk:{type:'text-delta',text} }, config);
  send('圆周率约为3.');
  assert.equal(q.items.length, 0);
  send('14。 https://example.org/go?');
  send('private=secret。示例 `code! ');
  send('hidden` 见[使用说明](https://example.org/');
  send('guide)。\n|列名。');
  send('完整|\n~~~py\n秘密。\n~~');
  send('~\n结束。');
  q.accept({ type:'end', attemptId:'markup', outcome:{kind:'committed',eventType:'assistant/message'} }, config);
  assert.equal(q.items.map(item => item.text).join('').replace(/\s/g, ''), '圆周率约为3.14。示例见使用说明。结束。');
});
