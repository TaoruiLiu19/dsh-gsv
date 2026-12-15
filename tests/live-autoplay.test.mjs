import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { snapshotConfig } from '../lib/config.js';
import { LiveSpeechQueue } from '../lib/live-speech.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { TextCleaner } from '../lib/text-cleaner.js';

function sessionFixture(t, provider = 'edge', live = false) {
  const config = snapshotConfig({ provider, autoPlay: true, liveReply: true });
  const session = { id: 'session' };
  const hooks = {}, routes = new Map(), calls = [];
  let cleanup;
  let hold, fail;
  const ctx = {
    effect(f) { cleanup = f(); },
    sessions: new Map([[session.id, session]]),
    on(name, f) { hooks[name] = f; },
    connection: { fetch: { register(r) { routes.set(r.path, r); } } },
  };
  const tts = {
    prepareJob(text, _voice, _kind, _limit, config) { return { text, voice: 'test', config }; },
    cachedComplete(job) { return live ? undefined : { audioUrl: job.text, duration: 1 }; },
    async *streamSegments(job, signal) {
      if (hold) await hold.promise;
      signal.throwIfAborted();
      if (fail) throw fail;
      yield { url: job.text, text: job.text, index: 0, duration: 1, total: 1 };
    },
  };
  registerPlaybackRoutes(ctx, { config: () => config, tts });
  t.after(() => { hold?.resolve(); cleanup(); });
  function frame(type, attemptId, text, outcome = { kind:'abandoned' }) {
    hooks['agent/assistant-stream']({ agent: { session }, frame: {
      type, attemptId, chunk: { type: 'text-delta', text }, outcome,
    } });
  }
  const send = (path, body, signal, headers) => {
    const route = routes.get('/api/dsh-gsv-tts/autoplay/' + path);
    if (path === 'speak') calls.push({ ...body, signal });
    return route.fetch(new Request('http://localhost' + route.path, {
      method: 'POST', body: JSON.stringify({ sessionId: session.id, ...body }), signal, headers,
    }));
  };
  return { session, config, calls, send, frame, failNext(error) { fail = error; }, hold() { return hold = Promise.withResolvers(); } };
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

function watcher(t, provider, interruptOnNew = true, live = false) {
  const fixture = sessionFixture(t, provider, live);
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

function liveText(provider) {
  const q = new LiveSpeechQueue();
  const config = snapshotConfig({provider, autoPlay:true, liveReply:true});
  const accept = frame => q.accept({attemptId:'live-test', ...frame}, config);
  accept({type:'start'});
  return {
    add: text => accept({type:'chunk', chunk:{type:'text-delta',text}}),
    finish: () => accept({type:'end',outcome:{kind:'committed',eventType:'assistant/message'}}),
    read: () => q.items.map(item => item.text),
  };
}

test('长句先在自然停顿处开口，只切一次，付费端维持完整句子', () => {
  const first = '为了让正在阅读这条消息的你听得更清楚，';
  const next = '我会把重要的事情放在前面讲，然后补充细节。';
  for (const provider of ['gsv','edge','deepseek','custom']) {
    const live = liveText(provider);
    const early = ['gsv','edge'].includes(provider);
    for (const char of first) live.add(char);
    assert.deepEqual(live.read(),early ? [first] : []);
    for (const char of next) live.add(char);
    live.finish();
    assert.deepEqual(live.read(),early ? [first,next] : [first+next]);
  }
});

test('实时 GSV 的单字短答随下一句合成，独立短答在提交时原样发出', () => {
  const live = liveText('gsv');
  live.add('“好！”');
  assert.deepEqual(live.read(),[]);
  live.add('我们现在就出发。');
  assert.deepEqual(live.read(),['“好！”我们现在就出发。']);
  live.add('嗯。');
  live.finish();
  assert.deepEqual(live.read(),['“好！”我们现在就出发。','嗯。']);
  const alone = liveText('gsv');
  alone.add('行。');
  alone.finish();
  assert.deepEqual(alone.read(),['行。']);
  const edge = liveText('edge');
  edge.add('好。');
  assert.deepEqual(edge.read(),['好。']);
});

test('开头的千位分隔、链接文字与短逗号不提前触发，附带代码不会漏出', () => {
  const live = liveText('edge');
  live.add('请注意，');
  live.add('这里是当前项目累计涉及的下载量统计数据 123,456');
  assert.deepEqual(live.read(),[]);
  live.add('。');
  const link = liveText('gsv');
  link.add('[这个中文链接里有一段很长很长的说明，');
  link.add('后面才是标题](https://example.org/private)');
  assert.deepEqual(link.read(),[]);
  link.add('。');
  link.finish();
  assert.equal(link.read().join('').replace(/\s/gu,''),'这个中文链接里有一段很长很长的说明，后面才是标题。');
});

test('实时朗读不拆开加粗标记，句后管道文本不被当成表格吞掉', () => {
  const bold = liveText('edge');
  const marked = '请记住**这个非常重要的注意事项，不要忘记**，好吗？';
  for (const char of marked) bold.add(char);
  bold.finish();
  const spoken = TextCleaner.clean(bold.read().join(''));
  assert.match(spoken, /请记住这个非常重要的注意事项，不要忘记，好吗？/u);
  assert.equal(spoken.includes('*'), false);

  const pipes = liveText('edge');
  pipes.add('结论如下。 | 方案一 | 方案二 |\n');
  pipes.finish();
  const tail = TextCleaner.clean(pipes.read().join(''));
  assert.match(tail, /结论如下/u);
  assert.match(tail, /方案一/u);
  assert.match(tail, /方案二/u);
});

test('实时朗读的跨行行内代码和链接不泄漏正文，行内 ~~~ 不会开启围栏', () => {
  const code = liveText('edge');
  code.add('运行 `npm install\n');
  assert.deepEqual(code.read(), []);
  code.add('npm test` 后再继续。');
  code.finish();
  assert.equal(code.read().join('').includes('npm'), false);
  assert.match(code.read().join(''), /后再继续/u);

  const link = liveText('edge');
  link.add('详见[非常长的\n');
  assert.deepEqual(link.read(), []);
  link.add('链接文字](https://example.com/a)后结束。');
  link.finish();
  const linked = link.read().join('');
  assert.equal(linked.includes('https://'), false);
  assert.match(linked, /非常长的/u);
  assert.match(linked, /链接文字/u);
  assert.match(linked, /后结束/u);

  const prose = liveText('edge');
  prose.add('前文~~~不是围栏~~~后文。');
  prose.finish();
  assert.match(prose.read().join(''), /不是围栏/u);
});

test('启用打断时接到新回复就停播，关闭打断时先播完旧回复再继续', async t => {
  for (const interrupt of [true,false]) {
    const {player,frame,tick,hold,calls} = watcher(t,'edge',interrupt);
    await tick();
    frame('start','previous');
    frame('chunk','previous','上一条回复。');
    await tick();
    const old = player.audio;
    assert.equal(old.src,'上一条回复。');
    frame('end','previous',undefined,{kind:'committed',eventType:'assistant/message'});
    frame('start','next');
    const slow = hold();
    frame('chunk','next','下一条回复。');
    await tick();
    if (interrupt) {
      assert.equal(player.state,'idle');
      assert.equal(old.src,'');
      assert.equal(calls.length,2);
    } else {
      assert.equal(player.audio,old);
      assert.equal(calls.length,1);
      old.dispatchEvent(new Event('ended'));
      await tick();
    }
    slow.resolve();
    await tick();
    assert.equal(player.audio.src,'下一条回复。');
    assert.equal(calls.length,2);
  }
});

test('本地流式下一句仅用一个音频元素领取票据，播放时复用，停止时释放', async t => {
  const {player,frame,tick,calls}=watcher(t,'gsv',true,true);
  await tick();
  frame('start','local');
  frame('chunk','local','这是第一句。这是第二句。这是第三句。');
  await tick();
  assert.match(player.audio.src,/speak\/stream\?token=/);
  await tick();
  const next=player.preloaded.audio;
  assert.match(next.src,/speak\/stream\?token=/);
  assert.notEqual(next.src,player.audio.src);
  await tick();
  assert.equal(calls.length,2);
  player.audio.dispatchEvent(new Event('ended'));
  assert.equal(player.audio,next);
  await tick();
  assert.equal(calls.length,3);
  const last=player.preloaded.audio;
  player.stop();
  assert.equal(last.src,'');
  assert.equal(player.preloaded,null);
});


test('已完成的 Edge 回复首句立即读，随后可将相邻短句合成一段，光标只前进一次', async t => {
  const { player, frame, tick, calls } = watcher(t, 'edge', false);
  await tick();
  frame('start', 'fast');
  frame('chunk', 'fast', '欢迎。今天晴。去公园吧。记得带伞。明天再见。');
  frame('end', 'fast', undefined, { kind: 'committed', eventType: 'assistant/message' });
  await tick();
  assert.equal(player.audio.src, '欢迎。');
  await tick();
  assert.equal(player.preloaded.audio.src, '今天晴。去公园吧。记得带伞。');
  player.audio.dispatchEvent(new Event('ended'));
  await tick();
  assert.equal(player.preloaded.audio.src, '明天再见。');
  assert.deepEqual(calls.map(call => call.seq), [1, 2, 5]);
  assert.deepEqual(calls.map(call => call.compact), [false, true, true]);
});

test('Edge 合并不改变跟读、老客户端或其他回复的分段，不等待还未写完的回复', async t => {
  const { frame, send } = sessionFixture(t);
  const request = (seq, compact = true, accept = 'audio/wav, application/x-ndjson') =>
    send('speak', { seq, messageId: 'a:' + seq, ahead: true, compact }, undefined, { accept });
  const check = async (response, text, through = null) => {
    assert.equal(response.headers.get('X-DSH-GSV-Through-Seq'), through);
    assert.equal(JSON.parse((await response.text()).split('\n')[1]).text, text);
  };
  frame('start', 'a');
  const long = '这是一个足够长的句子，超过了首段字符预算，所以不能与之前的短句拼接。';
  frame('chunk', 'a', '第一句。第二句。第三句。' + long + '本轮最后一句。');
  await check(await request(2), '第二句。');
  frame('end', 'a', undefined, { kind: 'committed', eventType: 'assistant/message' });
  frame('start', 'b');
  frame('chunk', 'b', '新话题。');
  await check(await request(2, true, 'application/x-ndjson'), '第二句。');
  await check(await request(2, false), '第二句。');
  await check(await request(2), '第二句。第三句。', '3');
  await check(await request(3), '第三句。');
  await check(await request(5), '本轮最后一句。');
});

test('Edge 预取遇到限流时，播完当前句后保留提示并停止该回复后续请求', async t => {
  const { player, frame, tick, calls, failNext } = watcher(t, 'edge', false);
  await tick();
  frame('start', 'limited');
  frame('chunk', 'limited', '第一句。第二句。第三句。');
  await tick();
  failNext(new Error('Edge 暂时限流（429）'));
  await tick();
  assert.equal(player.audio.src, '第一句。');
  player.audio.dispatchEvent(new Event('ended'));
  await tick();
  await tick();
  assert.equal(player.state, 'idle');
  assert.match(player.error, /429/u);
  assert.equal(calls.length, 2);
  failNext(null);
  frame('start', 'fresh');
  frame('chunk', 'fresh', '新的回复。');
  await tick();
  assert.equal(player.audio.src, '新的回复。');
  assert.equal(player.error, null);
});
