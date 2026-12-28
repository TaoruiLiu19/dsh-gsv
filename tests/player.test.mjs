// lib/client.js 全局播放器单测：分段队列顺序播放、暂停/继续、停止、barge-in 打断、进度计算
// 以假 Audio/document 环境加载真实 bundle，驱动 exports.player 单例。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

class FakeAudio {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.currentTime = 0;
    this.duration = 10;
    this.paused = true;
    this._src = url;
    this._handlers = {};
    FakeAudio.instances.push(this);
  }
  addEventListener(name, fn) {
    (this._handlers[name] = this._handlers[name] || []).push(fn);
  }
  emit(name) {
    for (const fn of this._handlers[name] || []) fn.call(this);
  }
  play() {
    this.paused = false;
    queueMicrotask(() => this.emit('play'));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.emit('pause');
  }
  load() {}
  set src(v) { this._src = v; }
  get src() { return this._src; }
}

let player;

async function loadPlayer(preferences = {}, reactHooks = {}) {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const requireStub = (name) => {
    const map = {
      // react.Component/createElement 供 GsvErrorBoundary 类定义在模块加载时使用
      'react': { Component: class {}, createElement: () => null, ...reactHooks },
      'react/jsx-runtime': {},
      '@deepseek-ai/dsh-client-ui-primitives': {},
    };
    if (!map[name]) throw new Error('unexpected require: ' + name);
    return map[name];
  };
  let exportsObj = null;
  globalThis.window = { __ModuleLoader__: { load: (e) => { exportsObj = e.factory(requireStub); } } };
  globalThis.Audio = FakeAudio;
  FakeAudio.instances = [];
  // bundle 顶层直接调用 window.__ModuleLoader__.load(...)
  new Function('window', 'globalThis', 'localStorage', src)(globalThis.window, globalThis, {
    getItem: () => JSON.stringify(preferences), setItem() {},
  });
  player = exportsObj.player;
  assert.ok(player, 'player 应被导出');
  return exportsObj;
}

test('加载 bundle 并导出 player（初始 idle）', async () => {
  await loadPlayer();
  assert.equal(player.state, 'idle');
});

test('桌面 dsh-app 协议下，播放器把插件绝对音频地址改为同源相对路径', async t => {
  globalThis.location = { protocol: 'dsh-app:', href: 'dsh-app://app/' };
  t.after(() => { delete globalThis.location; });
  await loadPlayer();
  player.play('desktop', [
    { url: 'http://127.0.0.1:55383/api/dsh-gsv-tts/audio?file=speech_a.wav', duration: 1 },
    { url: 'https://127.0.0.1:55383/api/dsh-gsv-tts/speak/stream?token=abc', duration: 1 },
    { url: 'https://example.com/other.mp3', duration: 1 },
    { url: 'relative.wav', duration: 1 },
  ]);
  assert.equal(FakeAudio.instances[0].url, '/api/dsh-gsv-tts/audio?file=speech_a.wav');
  FakeAudio.instances[0].emit('ended');
  assert.equal(FakeAudio.instances[1].url, '/api/dsh-gsv-tts/speak/stream?token=abc');
  FakeAudio.instances[1].emit('ended');
  assert.equal(FakeAudio.instances[2].url, 'https://example.com/other.mp3');
  FakeAudio.instances[2].emit('ended');
  assert.equal(FakeAudio.instances[3].url, 'relative.wav');
});

function playerDocument() {
  class Node extends EventTarget {
    children = [];
    dataset = {};
    style = {};
    append(...children) { children.filter(child => typeof child !== 'string').forEach(child => this.appendChild(child)); }
    appendChild(child) { child.parent = this; this.children.push(child); }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute() {}
    removeAttribute(attr) { delete this[attr]; }
    getBoundingClientRect() { return { left: 880, right: 1260, top: 600, bottom: 800 }; }
    closest() { return null; }
  }
  const document = new Node();
  document.createElement = () => new Node();
  document.head = new Node();
  document.body = new Node();
  document.querySelector = () => null;
  return document;
}

async function mountCompanion(t, prefs = {}) {
  const plugin = await loadPlayer(prefs);
  const browser = new EventTarget();
  const media = new EventTarget();
  Object.assign(globalThis.window, {
    innerHeight: 820, innerWidth: 1280, matchMedia: () => media,
    addEventListener: browser.addEventListener.bind(browser),
    removeEventListener: browser.removeEventListener.bind(browser),
  });
  const effects = [];
  globalThis.document = playerDocument();
  t.after(() => {
    effects.reverse().forEach(dispose => dispose());
    delete globalThis.document;
  });
  plugin.apply({
    locale: { bind: () => key => key, register() {} }, slots: { inject() {} },
    effect(fn) { const dispose = fn(); if (dispose) effects.push(dispose); },
  });
  const panel = document.body.children[0];
  const face = panel.children[0].children.find(el => el.className === '_gsv_pet');
  const close = panel.children[0].children.find(el => el.dataset.icon === 'close');
  const status = panel.children[0].children.find(el => el.className === '_gsv_panel_state');
  return { panel, face, image: face.children[0], close, status, media };
}

test('汐鲸默认可常驻，跟随实际出声、暂停和结束，关闭后下次朗读恢复', async t => {
  const { panel, face, image, close, status } = await mountCompanion(t);
  assert.equal(panel.style.display, 'block');
  assert.equal(panel.dataset.pet, 'yes');
  assert.equal(panel.dataset.compact, 'yes');
  assert.equal(panel.dataset.idle, 'yes');
  assert.equal(status.textContent, '汐鲸待命');
  assert.match(image.src, /idle\.webp$/);
  player.prepare('hello');
  assert.equal(panel.dataset.compact, 'yes');
  assert.match(image.src, /idle\.webp$/);
  player.play('hello', [{ url: 'hello.wav' }]);
  await delay(0);
  assert.match(image.src, /idle\.webp$/);
  player.audio.emit('playing');
  assert.match(image.src, /sing\.webp$/);
  face.dispatchEvent(new Event('click'));
  assert.equal(panel.dataset.compact, 'no');
  player.pause();
  assert.match(image.src, /sleep\.webp$/);
  face.dispatchEvent(new Event('click'));
  player.resume();
  await delay(0);
  player.audio.emit('ended');
  assert.match(image.src, /wave\.webp$/);
  player.prepare('next');
  assert.match(image.src, /idle\.webp$/);
  player.stop();
  assert.equal(panel.style.display, 'block');
  assert.equal(panel.dataset.idle, 'yes');
  assert.equal(status.textContent, '汐鲸待命');
  assert.match(image.src, /idle\.webp$/);
  close.dispatchEvent(new Event('click'));
  assert.equal(panel.style.display, 'none');
  assert.equal(image.src, undefined);
  player.prepare('return');
  assert.equal(panel.style.display, 'block');
  assert.match(image.src, /idle\.webp$/);
});

test('朗读气泡只在出声后显示，按时间戳换页，暂停保留，跳句和停止不留旧字', async t => {
  const { panel, close } = await mountCompanion(t);
  const bubble = panel.children.find(el => el.className === '_gsv_bubble');
  bubble.style.setProperty = (name,value) => { bubble.style[name]=value; };
  window.getComputedStyle = () => ({font:'15px sans-serif',getPropertyValue:()=>''});
  document.createElement = () => ({getContext:()=>({measureText:s=>({width:[...s].length*15})})});
  const first = '你好，欢迎使用语音朗读插件。';
  const second = '点一下朗读按钮，就能听到助手的回复。';
  const segments = [
    {url:'a.wav',bubbleText:first+second,cues:[{text:first,start:0},{text:second,start:7}]},
    {url:'b.wav',bubbleText:'第二段。'},
  ];
  player.play('two',segments);
  await delay(0);
  const a = player.audio;
  assert.equal(bubble.hidden,true);
  a.emit('playing');
  assert.equal(bubble.hidden,false);
  assert.equal(bubble.textContent.replaceAll('\n',''),first);
  a.currentTime=6.5;
  a.emit('timeupdate');
  assert.equal(bubble.textContent.replaceAll('\n',''),first);
  a.currentTime=7;
  a.emit('timeupdate');
  player.pause();
  assert.equal(bubble.textContent.replaceAll('\n',''),second);
  assert.equal(bubble.hidden,false);
  player.resume();
  await delay(0);
  a.emit('ended');
  assert.equal(bubble.hidden,true);
  player.audio.emit('playing');
  assert.equal(bubble.textContent,'第二段。');
  close.dispatchEvent(new Event('click'));
  assert.equal(bubble.hidden,true);
});

test('中英混排、长链接和表情逐页完整展示，每行满足宽度且每页不超过两行', async t => {
  const { panel } = await mountCompanion(t,{petFont:16});
  const bubble = panel.children.find(el => el.className === '_gsv_bubble');
  bubble.style.setProperty = () => {};
  window.innerWidth=198;
  window.getComputedStyle = () => ({font:'16px sans-serif',getPropertyValue:()=>''});
  const width = s => [...s].reduce((sum,c)=>sum+(c.codePointAt(0)>127 ? 16 : 9),0);
  document.createElement = () => ({getContext:()=>({measureText:s=>({width:width(s)})})});
  const text = '气泡测试，今天用 TypeScript 和 Python 处理 https://example.com/verylongpath/1234567890123456789 ，完成啦！🌟👩‍💻';
  player.play('long',[{url:'long.wav',bubbleText:text}]);
  await delay(0);
  const a=player.audio;
  a.emit('playing');
  const frames=[];
  for (let i=0;i<100;i++) {
    a.currentTime=i/10;
    a.emit('timeupdate');
    if (bubble.textContent !== frames.at(-1)) frames.push(bubble.textContent);
  }
  assert.ok(frames.length>=3);
  for (const page of frames) {
    assert.ok(page.split('\n').length<=2);
    for (const line of page.split('\n')) assert.ok(width(line)<=window.innerWidth-54,line);
  }
  assert.equal(frames.join('').replace(/\s/g,''),text.replace(/\s/g,''));
  assert.ok(frames.some(f=>f.includes('👩‍💻')));
  a.emit('ended');
  assert.equal(bubble.hidden,false);
  await delay(1050);
  assert.equal(bubble.hidden,true);
});

test('常驻和气泡可以独立关闭，朗读时仍显示角色', async t => {
  const {panel} = await mountCompanion(t,{petResident:false,bubbles:false});
  assert.equal(panel.style.display,'none');
  player.play('quiet',[{url:'a.wav',bubbleText:'这句不显示。'}]);
  await delay(0);
  player.audio.emit('playing');
  assert.equal(panel.style.display,'block');
  assert.equal(panel.children.find(el=>el.className==='_gsv_bubble').hidden,true);
  player.stop();
  assert.equal(panel.style.display,'none');
});

test('朗读中点 × 会停止并隐藏汐鲸，下一次播放重新显示', async t => {
  const { panel, image, close } = await mountCompanion(t);
  player.play('first', [{ url: 'first.wav' }]);
  const audio = FakeAudio.instances.at(-1);
  assert.equal(audio.paused, false);
  close.dispatchEvent(new Event('click'));
  assert.equal(player.state, 'idle');
  assert.equal(audio.paused, true);
  assert.equal(audio.src, '');
  assert.equal(panel.style.display, 'none');
  assert.equal(image.src, undefined);
  player.play('second', [{ url: 'second.wav' }]);
  assert.equal(panel.style.display, 'block');
  assert.equal(panel.dataset.pet, 'yes');
  assert.match(image.src, /idle\.webp$/);
});

test('减少动态效果或图片加载失败时保留普通播放器，不打断音频', async t => {
  const { panel, image, media } = await mountCompanion(t);
  player.play('hello', [{ url: 'hello.wav' }]);
  const audio = player.audio;
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(panel.dataset.pet, 'no');
  assert.equal(panel.dataset.compact, 'no');
  assert.equal(image.src, undefined);
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  assert.equal(panel.dataset.pet, 'yes');
  image.dispatchEvent(new Event('error'));
  assert.equal(panel.dataset.pet, 'no');
  assert.equal(panel.dataset.compact, 'no');
  assert.equal(audio, player.audio);
  assert.equal(audio.paused, false);
});

test('关闭汐鲸后不加载动画', async t => {
  const { panel, image } = await mountCompanion(t, { pet: false });
  assert.equal(panel.style.display, 'none');
  player.prepare('silent');
  assert.equal(panel.dataset.pet, 'no');
  assert.equal(panel.dataset.compact, 'no');
  assert.equal(image.src, undefined);
});

test('卸载取消在途请求和播放，并释放 DOM 和订阅，可再次挂载', async t => {
  const document = playerDocument();
  let top = 680, left = 400;
  const composer = { getBoundingClientRect: () => ({ left, right: left + 700, top, bottom: 780, height: 780 - top }) };
  document.querySelector = selector => selector === '[data-composer-card]' ? composer : null;
  const reactEffects = [];
  const plugin = await loadPlayer({}, { useEffect: effect => reactEffects.push(effect) });
  const browser = new EventTarget();
  Object.assign(globalThis.window, {
    innerHeight: 820,
    addEventListener: browser.addEventListener.bind(browser),
    removeEventListener: browser.removeEventListener.bind(browser),
    getSelection: () => ({ toString: () => 'selected text', anchorNode: { nodeType: 1, closest: () => null } }),
  });
  let resize;
  const targets = new Set();
  const originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(fn) { resize = fn; }
    observe(node) { targets.add(node); }
    unobserve(node) { targets.delete(node); }
    disconnect() { targets.clear(); }
  };
  const originalFetch = globalThis.fetch;
  globalThis.document = document;
  const started = Promise.withResolvers();
  globalThis.fetch = (_url, options) => {
    started.resolve(options.signal);
    return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  };
  const effects = [];
  t.after(() => {
    effects.splice(0).forEach(dispose => dispose());
    delete globalThis.document;
    if (originalObserver) globalThis.ResizeObserver = originalObserver;
    else delete globalThis.ResizeObserver;
    globalThis.fetch = originalFetch;
  });
  let unsubscribe = 0;
  const scope = {
    getSnapshot: () => ({ value: { autoPlay: true } }),
    subscribe: () => () => { unsubscribe++; },
  };
  const slots = new Map();
  const ids = new Set(['read-aloud']); // Optional DSH read-aloud plugin already mounted.
  const ctx = {
    locale: { bind: () => key => key, register() {} },
    configForms: { get: () => scope },
    effect: fn => { const dispose = fn(); if (dispose) effects.push(dispose); },
    slots: {
      inject: (_name, register) => register(),
      register: (def, component) => {
        assert.ok(!ids.has(def.id), 'slot collision: ' + def.id);
        slots.set(def.name, component);
        return () => slots.delete(def.name);
      },
    },
  };
  plugin.apply(ctx);
  assert.equal(document.head.children.length, 2);
  assert.equal(document.body.children.length, 1);
  document.dispatchEvent(new Event('mouseup'));
  await delay(10);
  assert.equal(document.body.children.length, 2);
  slots.get('conversation.input.overlay')({ sessionId: 'test', scope });
  const disposeObserver = reactEffects.pop()();
  const signal = await started.promise;
  const panel = document.body.children[0];
  panel.getBoundingClientRect = () => ({ left: 880, right: 1260 });
  panel.style.setProperty = (name, value) => { panel.style[name] = value; };
  panel.gsvPosition('');
  player.play('test:reply', [{ url: 'playing.wav' }]);
  assert.equal(panel.style['--composer-gap'], '150px');
  assert.ok(targets.has(composer));
  top = 530;
  resize();
  assert.equal(panel.style['--composer-gap'], '300px');
  left = 80;
  browser.dispatchEvent(new Event('resize'));
  assert.equal(panel.style['--composer-gap'], '0px');
  left = 400;
  player.play('preview:welcome', [{ url: 'preview.wav' }]);
  resize();
  assert.equal(panel.style['--composer-gap'], '0px');
  assert.ok(!targets.has(composer));
  const audio = FakeAudio.instances.at(-1);
  assert.equal(audio.paused, false);
  effects.pop()();
  disposeObserver();
  assert.equal(unsubscribe, 1);
  assert.equal(signal.aborted, true);
  assert.equal(audio.paused, true);
  assert.equal(audio.src, '');
  assert.equal(player.state, 'idle');
  assert.equal(player.listeners.size, 0);
  assert.equal(targets.size, 0);
  assert.equal(document.head.children.length, 0);
  assert.equal(document.body.children.length, 0);
  document.dispatchEvent(new Event('mouseup'));
  await delay(10);
  assert.equal(document.body.children.length, 0);
  plugin.apply(ctx);
  assert.equal(document.head.children.length, 2);
  assert.equal(document.body.children.length, 1);
});

test('各分段继承浏览器保存的倍速和音量', async () => {
  await loadPlayer({ speed: 1.5, volume: 0.35, follow: true });
  player.play('rate', [{ url: 'one' }, { url: 'two' }]);
  assert.equal(FakeAudio.instances[0].playbackRate, 1.5);
  assert.equal(FakeAudio.instances[0].volume, .35);
  FakeAudio.instances[0].emit('ended');
  assert.equal(FakeAudio.instances[1].playbackRate, 1.5);
  assert.equal(FakeAudio.instances[1].volume, .35);
});

test('分段已播完但服务端稍后发完毕信号时，播放器退出等待', async () => {
  await loadPlayer();
  player.play('live', [{ url: 'first', duration: 2 }]);
  player.beginStream('live');
  FakeAudio.instances[0].emit('ended');
  assert.equal(player.state, 'loading');
  player.endStream('live');
  assert.equal(player.state, 'idle');
});

test('实时播放等待数据时提示缓冲，继续出声或暂停后清除', async () => {
  await loadPlayer();
  player.play('live', [{ url: 'first', live: true }]);
  const audio = FakeAudio.instances[0];
  audio.emit('waiting');
  assert.equal(player.buffering, true);
  assert.equal(player.state, 'playing');
  audio.emit('playing');
  assert.equal(player.buffering, false);
  audio.emit('waiting');
  player.pause();
  assert.equal(player.buffering, false);
  audio.emit('waiting');
  assert.equal(player.buffering, false);
});

test('分段队列顺序播放 + 自动续播 + 播完回到 idle + 停止', async () => {
  await loadPlayer();
  player.play('k1', [{ url: 'a1', duration: 10 }, { url: 'a2', duration: 20 }, { url: 'a3', duration: 30 }]);
  assert.equal(player.state, 'playing');
  assert.equal(player.isActive('k1'), true);
  assert.equal(player.index, 0);
  assert.equal(FakeAudio.instances.length, 1);
  // 播完第一段 → 自动续播第二段
  FakeAudio.instances[0].emit('ended');
  assert.equal(player.index, 1);
  assert.equal(FakeAudio.instances.length, 2);
  assert.equal(FakeAudio.instances[1].url, 'a2');
  // 播完最后一段 → 回到 idle
  FakeAudio.instances[1].emit('ended');
  assert.equal(player.index, 2);
  FakeAudio.instances[2].emit('ended');
  assert.equal(player.state, 'idle');
  assert.equal(player.isActive('k1'), false);
  // 停止
  player.play('k2', [{ url: 'b1', duration: 5 }]);
  assert.equal(player.isActive('k2'), true);
  player.stop();
  assert.equal(player.state, 'idle');
});

test('暂停/继续作用于整个队列，恢复后从原处续播', async () => {
  await loadPlayer();
  player.play('k', [{ url: 'a1', duration: 10 }, { url: 'a2', duration: 20 }]);
  const a0 = FakeAudio.instances[0];
  a0.currentTime = 6;
  player.pause();
  assert.equal(player.state, 'paused');
  assert.equal(a0.paused, true);
  player.resume();
  assert.equal(player.state, 'playing');
  assert.equal(a0.paused, false);
  // 暂停时进度保持（含已播段时长累计）
  a0.currentTime = 8;
  const p = player.progress();
  assert.equal(p.elapsed, 8);
  assert.equal(p.total, 30);
  assert.equal(p.index, 0);
  assert.equal(p.count, 2);
});

test('barge-in：新队列打断旧队列', async () => {
  await loadPlayer();
  player.play('old', [{ url: 'a1', duration: 10 }]);
  const oldAudio = FakeAudio.instances[0];
  player.play('new', [{ url: 'b1', duration: 5 }]);
  assert.equal(oldAudio.paused, true, '旧音频应被停止');
  assert.equal(player.isActive('old'), false);
  assert.equal(player.isActive('new'), true);
  assert.equal(player.index, 0);
  assert.equal(FakeAudio.instances[1].url, 'b1');
});

test('loop：队列播完自动从头循环，stop 后退出循环', async () => {
  await loadPlayer();
  player.play('loop', [{ url: 'a1', duration: 10 }, { url: 'a2', duration: 20 }], { loop: true });
  FakeAudio.instances[0].emit('ended');
  assert.equal(player.index, 1, '第一段播完进入第二段');
  FakeAudio.instances[1].emit('ended');
  assert.equal(player.index, 0, '第二段播完循环回第一段');
  assert.equal(FakeAudio.instances.length, 3);
  assert.equal(player.state, 'playing');
  assert.equal(player.loop, true);
  player.stop();
  assert.equal(player.loop, false);
  assert.equal(player.state, 'idle');
});

test('空队列与停止后的进度防御', async () => {
  await loadPlayer();
  player.play('empty', []);
  assert.equal(player.state, 'idle');
  player.play('k', [{ url: 'a1', duration: 10 }]);
  const a0 = FakeAudio.instances[0];
  a0.currentTime = 4;
  const p = player.progress();
  assert.equal(p.elapsed, 4);
  assert.equal(p.total, 10);
  player.stop();
  const idle = player.progress();
  assert.equal(idle.elapsed, 0);
  assert.equal(idle.total, 0);
});

test('backlog：不打断时新回复入队，当前队列播完自动补读', async () => {
  await loadPlayer();
  player.play('m1', [{ url: 'a1', duration: 10 }]);
  player.enqueue('m2', [{ url: 'b1', duration: 5 }]);
  assert.equal(player.isActive('m1'), true);
  assert.equal(player.isActive('m2'), false, 'm2 应先排队');
  FakeAudio.instances[0].emit('ended');
  assert.equal(player.isActive('m2'), true, 'm1 播完应自动补读 m2');
  assert.equal(FakeAudio.instances[1].url, 'b1');
});

test('play（barge-in）会清空 backlog', async () => {
  await loadPlayer();
  player.play('m1', [{ url: 'a1', duration: 10 }]);
  player.enqueue('m2', [{ url: 'b1', duration: 5 }]);
  player.play('m3', [{ url: 'c1', duration: 4 }]); // 打断并清空 backlog
  FakeAudio.instances[0].emit('ended'); // 旧音频的 ended 应被忽略
  assert.equal(player.isActive('m1'), false);
  assert.equal(player.isActive('m2'), false, 'backlog 应被清空');
  assert.equal(player.isActive('m3'), true);
});

test('桌面音频时长为 Infinity 时用已合成片段时长，直播仍显示未知', async () => {
  await loadPlayer();
  player.play('preview:1', [{ url: 'clip.wav', duration: 9.7 }]);
  const audio = FakeAudio.instances[0];
  audio.duration = Infinity;
  audio.currentTime = 2;
  assert.equal(player.progress().total, 9.7);
  assert.equal(player.progress().elapsed, 2);
  audio.duration = 9.9;
  assert.equal(player.progress().total, 9.9);
  player.stop();
  player.play('stream', [{ url: 'speech', duration: 0, live: true }]);
  FakeAudio.instances.at(-1).duration = Infinity;
  assert.equal(player.progress().live, true);
  assert.equal(player.progress().total, 0);
  player.stop();
});
