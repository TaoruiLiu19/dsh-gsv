// 设置面板三模式 UI 渲染冒烟：官方语音（deepseek）路径必须能渲染出 Tab / Key 输入，
// 且 Edge/GSV 模式不应受新模式影响（hook 顺序与本地字段仍在）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let current = null;
const fibers = new Map();

const react = {
  Component: class { constructor(props) { this.props = props; } },
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: Symbol('Fragment'),
  useState(init) {
    const fiber = current;
    const idx = fiber.index++;
    if (fiber.hooks[idx] === undefined) fiber.hooks[idx] = typeof init === 'function' ? init() : init;
    return [fiber.hooks[idx], (v) => { fiber.hooks[idx] = typeof v === 'function' ? v(fiber.hooks[idx]) : v; }];
  },
  useEffect(cb) { current.index++; current.effects.push(cb); },
  useCallback(fn) { current.index++; return fn; },
  useRef(init) { const f = current; const idx = f.index++; if (f.hooks[idx] === undefined) f.hooks[idx] = { current: init }; return f.hooks[idx]; },
  useSyncExternalStore(subscribe, getSnapshot) {
    const f = current; const idx = f.index++;
    if (f.hooks[idx] === undefined) { f.hooks[idx] = getSnapshot(); subscribe(() => {}); }
    return f.hooks[idx];
  },
};
const jsxRuntime = { jsx: (t, p) => ({ type: t, props: p || {} }), jsxs: (t, p, k) => ({ type: t, props: p || {}, key: k }) };
const primitives = { Tooltip: (p) => p.children };

function renderAt(Comp, props, path) {
  if (typeof Comp === 'function' && Comp.prototype && typeof Comp.prototype.render === 'function') {
    const inst = new Comp(props);
    inst.props = props;
    return inst.render();
  }
  let fiber = fibers.get(path.join('/'));
  if (!fiber) { fiber = { hooks: [], index: 0, effects: [], cleanups: [], hookCount: 0 }; fibers.set(path.join('/'), fiber); }
  current = fiber;
  fiber.index = 0;
  fiber.effects = [];
  const out = Comp(props);
  fiber.hookCount = fiber.index;
  current = null;
  return out;
}

let nodes = [];
function walk(node, path) {
  if (node == null || typeof node === 'boolean') return;
  if (typeof node === 'string' || typeof node === 'number') return;
  if (Array.isArray(node)) { node.forEach((n, i) => walk(n, [...path, i])); return; }
  const { type, props } = node;
  nodes.push(node);
  if (typeof type === 'function') walk(renderAt(type, props, path), path);
  else if (type === react.Fragment) walk(props.children, path);
  else walk(props.children, path);
}

function runEffects() {
  for (const fiber of fibers.values()) {
    for (const cb of fiber.effects) {
      try {
        const cleanup = cb();
        if (typeof cleanup === 'function') fiber.cleanups.push(cleanup);
      } catch { /* 渲染期 effect 失败不影响断言 */ }
    }
  }
}

function renderSection({ provider, deepseekApiKey = '', voices = [], ...settings }, view = "reading") {
  fibers.clear();
  const value = {
    apiUrl: '',
    voices,
    defaultVoice: '',
    autoPlay: false,
    engineMode: 'eco',
    interruptOnNew: true,
    timeout: 30000,
    installDir: './x',
    voiceRegistryUrl: '',
    schemaVersion: 1,
    provider,
    deepseekApiKey,
    quotaDaily: null,
    ...settings,
  };
  const scope = {
    getSnapshot: () => ({ status: 'ready', value, writable: true, base: value }),
    subscribe: () => () => {},
    set: async () => true,
    unset: async () => true,
  };
  const registrations = [];
  const disposers = [];
  const ctx = {
    locale: { bind: () => (key) => key, register: () => {} },
    configForms: { get: () => scope },
    slots: { inject: (n, fn) => fn(), register: (def, Comp) => { registrations.push({ def, Comp }); return () => {}; } },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
  };
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let exportsObj = null;
  globalThis.window = {
    __ModuleLoader__: {
      load: (e) => {
        exportsObj = e.factory((name) => ({
          react,
          'react/jsx-runtime': jsxRuntime,
          '@deepseek-ai/dsh-client-ui-primitives': primitives,
        })[name]);
      },
    },
  };
  globalThis.Audio = class { constructor() {} play() { return Promise.resolve(); } pause() {} addEventListener() {} load() {} };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  new Function('window', 'globalThis', src)(globalThis.window, globalThis);
  exportsObj.apply(ctx);
  const section = registrations.find((r) => r.def.name === 'settings.section');
  assert.ok(section, 'settings.section 已注册');

  const render = () => {
    nodes = [];
    walk(renderAt(section.Comp, { scope, t: (k) => k }, ['root']), ['root']);
    return nodes;
  };
  render();            // 第一遍：draft=null，提前 return
  runEffects();        // 跑 effect：draft 同步为快照值
  const initial = render();
  const tabs = initial.filter(n => n.props['data-view']);
  assert.deepEqual(tabs.map(n => n.props['data-view']), ['reading', 'pets', 'voice', 'engine', 'extras']);
  assert.equal(tabs[0].props['aria-pressed'], true);
  tabs.find(n => n.props['data-view'] === view).props.onClick();
  const out = render();

  // 清理：设置 effect 返回的 cleanup（例如云端音色轮询）+ apply() 注册的定时器
  for (const fiber of fibers.values()) for (const c of fiber.cleanups) { try { c(); } catch { /* 忽略 */ } }
  for (const d of disposers) { try { d(); } catch { /* 忽略 */ } }
  return out;
}

const hasText = (list, text) => list.some((n) => n.props && n.props.children === text);
const passwordInput = (list) => list.find((n) => n.type === 'input' && n.props && n.props.type === 'password');
const lexiconBox = (list) => list.find((n) => n.type === 'textarea');
const optionIds = (list) => {
  const select = list.find((n) => n.type === 'select');
  if (!select || !Array.isArray(select.props.children)) return [];
  return select.props.children.filter(Boolean).map((o) => o.props && o.props.value);
};

test('deepseek 模式：渲染出官方 Tab、Key 输入与官方音色说明', () => {
  const list = renderSection({ provider: 'deepseek', deepseekApiKey: 'sk-abc' }, 'engine');
  assert.ok(hasText(list, 'mode.official'), '模式 Tab 含“官方语音”');
  assert.ok(hasText(list, 'mode.officialDesc'), '展示官方语音说明');
  assert.ok(hasText(list, 'field.apiKey'), '展示 Key 标签');
  assert.ok(lexiconBox(renderSection({ provider: 'deepseek' }, 'voice')), '官方语音也可编辑词典');
  assert.ok(hasText(list, 'field.apiKeyReuse'), '提示默认复用 Harness 凭据');
  assert.ok(hasText(list, 'field.apiKeyRef'), '展示凭据名称字段');
  const key = passwordInput(list);
  assert.ok(key, 'Key 用 password 输入框');
  assert.equal(key.props.value, 'sk-abc');
});

test('gsv 模式：不出现官方 Key 输入，本地字段仍渲染', () => {
  const list = renderSection({ provider: 'gsv', voices: [{ name: 'v', speakerAudioPath: 'a.wav', promptAudioPath: 'p.wav', promptText: '' }] }, 'voice');
  assert.equal(passwordInput(list), undefined);
  assert.ok(hasText(renderSection({ provider: 'gsv' }, 'engine'), 'field.apiUrl'));
  assert.ok(hasText(list, 'voice.advanced'), '音色行有高级参数入口');
  assert.ok(hasText(list, 'field.voices'));
});

test('edge 模式：不出现官方 Key 输入，云端音色标签可见', () => {
  const list = renderSection({ provider: 'edge' });
  assert.equal(passwordInput(list), undefined);
  assert.ok(hasText(list, 'field.cloudVoice'));
});

test('自定义模式使用自己的地址、音色和凭据引用', () => {
  const config = { provider: 'custom', customBaseUrl: 'http://127.0.0.1:8880/v1',
    customKeyRef: 'CUSTOM_SPEECH', defaultVoice: 'af_sarah' };
  const list = renderSection(config, 'engine');
  assert.ok(hasText(list, 'mode.custom'));
  const values = list.filter(node => node.type === 'input').map(node => node.props.value);
  assert.ok(values.includes('http://127.0.0.1:8880/v1'));
  assert.ok(values.includes('CUSTOM_SPEECH'));
  assert.ok(renderSection(config).some(n => n.props.id === '_gs_default' && n.props.value === 'af_sarah'));
  assert.equal(passwordInput(list), undefined);
});

test('桌宠和附加功能有独立入口，浏览声音中心不需要切换引擎', () => {
  for (const provider of ['edge', 'gsv', 'deepseek', 'custom']) {
    const reading = renderSection({ provider });
    const voice = reading.findIndex(n => n.props.id === '_gs_default');
    const playback = reading.findIndex(n => n.props.className === '_gs_save' || n.props.children === 'field.interruptOnNewHint');
    assert.ok(voice >= 0 && playback > voice);
    assert.ok(!reading.some(n => n.props.className === '_gs_studio_link'));
    const extras = renderSection({ provider }, 'extras');
    assert.equal(extras.filter(n => n.props.className === '_gs_studio_link').length, 1);
    const pets = renderSection({ provider }, 'pets');
    const cards = pets.filter(n => n.props.className === '_gs_char');
    assert.deepEqual(cards.map(n => n.props['data-id']), ['xijing','dafeiyu','dragon','claude','gemini']);
    assert.equal(cards.filter(n => n.props['aria-pressed']).length, 1);
    assert.equal(pets.filter(n => n.type === 'canvas').length, 1);
    assert.equal(pets.filter(n => n.type === 'img' && n.props.src.includes('/thumbs/')).length, 5);
    assert.ok(!reading.some(n => n.type === 'iframe' || n.props.className === '_gs_banner'));
    assert.equal(lexiconBox(reading), undefined);
    assert.equal(passwordInput(reading), undefined);
    const center = renderSection({ provider }, 'voice');
    assert.ok(lexiconBox(center));
    assert.ok(center.some(n => n.props.href === 'https://taoruiliu19.github.io/gsv-market/'));
    assert.ok(!hasText(center, 'field.interruptOnNewHint'));
    assert.equal(hasText(center, 'market.local'), provider !== 'gsv');
  }
});
