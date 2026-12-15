// Exercise the client registered with DSH, including EngineSection's real callbacks.
// Only the settings section and its wizard need hooks. Other tabs have their own tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const client = new Function('window', 'fetch', 'navigator', readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'));
const jsx = { jsx: (type, props) => ({ type, props }) };
jsx.jsxs = jsx.jsx;
const flatten = node => Array.isArray(node) ? node.flatMap(flatten)
  : node?.props ? [node, ...flatten(node.props.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join(' ')
  : typeof node === 'string' ? node : node?.props ? text(node.props.children) : '';

function hooks() {
  let current, index;
  const mounted = new Map();
  const react = {
    Component: class {},
    Fragment: Symbol('Fragment'),
    useState(init) {
      const state = current[index++] ??= { value: typeof init === 'function' ? init() : init };
      return [state.value, next => { state.value = typeof next === 'function' ? next(state.value) : next; }];
    },
    useRef(init) { return current[index++] ??= { current: init }; },
    useCallback(fn) { return current[index++] ??= fn; },
    useEffect(run, deps) {
      const effect = current[index++] ??= {};
      if (effect.deps && deps.every((dep, i) => Object.is(dep, effect.deps[i]))) return;
      effect.cleanup?.();
      effect.deps = deps;
      effect.cleanup = run();
    },
  };
  function render(component, props) {
    current = mounted.get(component) ?? [];
    mounted.set(component, current);
    index = 0;
    return component(props);
  }
  function unmount(component) {
    for (const hook of mounted.get(component) ?? []) hook.cleanup?.();
    mounted.delete(component);
  }
  return { react, render, unmount, dispose: () => mounted.forEach((_, component) => unmount(component)) };
}

async function setup(t, { language = 'zh', writable = true, apiUrl = 'http://localhost:9880', running = false } = {}) {
  const report = {
    next: 'install', summary: '可安装本机引擎', action: '请确认安装目录并授权。',
    external: false, running, installed: false, canStart: false, pythonVersion: '3.12', gitVersion: '2.53',
    missingModels: ['s1v3.ckpt', 's2Gv2ProPlus.pth'], modelsDir: 'D:/GSV/models', installDir: 'D:/GSV',
    checks: [{ id: 'models', label: '模型文件', status: 'fail', detail: '缺失权重' }],
    hardware: {
      gpus: [{ name: 'RTX 2080 Ti', driver: '555.02', freeMiB: 8192, totalMiB: 11264 }],
      cpu: 'Intel i7', threads: 20, memoryMiB: 32768, freeMemoryMiB: 12345, freeDiskMiB: 24576, platform: 'win32', arch: 'x64',
    },
  };
  const calls = [], writes = [], copied = [], listeners = new Set(), cleanups = [];
  const nav = { clipboard: { writeText: async value => { copied.push(value); } } };
  const api = { status: 200 };
  async function fetch(url, options = {}) {
    const action = url.replace(/^api\/dsh-gsv-tts\/engine\//, '');
    calls.push((options.method ?? 'GET') + ' ' + action);
    if (action === 'diagnostics') {
      api.signal = options.signal;
      return Response.json(report, { status: api.status });
    }
    if (action === 'start' || action === 'stop') {
      report.running = action === 'start';
      report.canStart = !report.running;
      report.next = report.running ? 'voices' : 'start';
    }
    return Response.json({ ok: true, running: report.running });
  }
  let snap = { status: 'ready', writable, value: { apiUrl, provider: 'gsv', engineMode: 'eco' } };
  function update(patch) {
    snap = { ...snap, value: { ...snap.value, ...patch } };
    listeners.forEach(fn => fn());
  }
  const scope = {
    getSnapshot: () => snap,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async set(field, value) {
      writes.push([field, value]);
      if (!snap.writable) return false;
      update({ [field]: value });
      return true;
    },
  };

  const runtime = hooks();
  let section, plugin, strings, wizard;
  client({ __ModuleLoader__: { load(entry) {
    plugin = entry.factory(name => ({ react: runtime.react, 'react/jsx-runtime': jsx, '@deepseek-ai/dsh-client-ui-primitives': {} })[name]);
  } } }, fetch, nav);
  plugin.apply({
    locale: { register(_, locales) { strings = locales[language]; }, bind: () => key => strings[key] ?? key },
    configForms: { get: () => scope },
    slots: {
      inject: (_, run) => run(),
      register(def, component) {
        if (def.name === 'settings.section') section = { component, props: def.inject() };
        return () => {};
      },
    },
    effect(run) { const dispose = run(); if (typeof dispose === 'function') cleanups.push(dispose); },
  });
  t.after(() => { runtime.dispose(); cleanups.forEach(fn => fn()); });

  function render() {
    const root = runtime.render(section.component, section.props);
    const nodes = flatten(root);
    const child = nodes.find(node => node.type?.name === 'EngineWizard');
    if (!child && wizard) runtime.unmount(wizard);
    wizard = child?.type;
    const panel = child && runtime.render(child.type, child.props);
    return { nodes: flatten(panel), text: text(panel), tabs: nodes.filter(node => node.props['data-view']) };
  }
  const tab = view => render().tabs.find(node => node.props['data-view'] === view);
  const button = label => render().nodes.find(node => node.type === 'button' && text(node).trim() === label);
  async function click(label) {
    const target = button(label);
    assert.ok(target, label + ' missing · ' + render().text);
    assert.ok(!target.props.disabled, label + ' should be enabled');
    await target.props.onClick();
    render();
  }
  render();
  await setImmediate(); // Let the initial /engine/status callback settle.
  tab('engine').props.onClick();
  assert.ok(render().nodes.length);
  return { render, tab, button, click, report, nav, api, calls, copied, writes, update };
}

test('向导仅在点击后检测硬件，复制请求和模型目录不会启动安装', async t => {
  const ui = await setup(t);
  assert.deepEqual(ui.calls, ['GET status']);
  await ui.click('开始检测');
  for (const part of ['RTX 2080 Ti', '11.0 GiB', '32.0 GiB', '24.0 GiB', 's1v3.ckpt', 's2Gv2ProPlus.pth']) {
    assert.ok(ui.render().text.includes(part), part);
  }
  assert.equal(ui.button('启动引擎'), undefined);
  await ui.click('复制模型目录');
  await ui.click('复制安装请求');
  assert.equal(ui.copied[0], ui.report.modelsDir);
  assert.match(ui.copied[1], /tts_setup_engine.*授权/);
  ui.nav.clipboard = undefined;
  await ui.click('复制模型目录');
  assert.equal(ui.render().nodes.find(node => node.type === 'textarea').props.value, ui.report.modelsDir);
  assert.deepEqual(ui.calls, ['GET status', 'GET diagnostics']);
  assert.deepEqual(ui.writes, []);
});

test('缺模型时禁止启动，重测后可以启动、切换常驻并跳转市场和试听', async t => {
  const ui = await setup(t);
  Object.assign(ui.report, { next: 'models', installed: true });
  await ui.click('开始检测');
  assert.equal(ui.button('启动引擎'), undefined);
  assert.equal(ui.button('复制安装请求'), undefined);
  Object.assign(ui.report, { next: 'start', canStart: true, missingModels: [], checks: [] });
  await ui.click('重新检测');
  await ui.click('启动引擎');
  assert.equal(ui.button('外部服务').props.disabled, true);
  await ui.click('去音色市场');
  assert.equal(ui.tab('voice').props['aria-pressed'], true);
  ui.tab('engine').props.onClick();
  await ui.click('开始检测');
  await ui.click('停止引擎');
  await ui.click('常驻');
  assert.ok(ui.button('停止引擎'));
  assert.deepEqual(ui.writes, [['engineMode', 'always']]);
  assert.deepEqual(ui.calls.filter(call => call.startsWith('POST')), ['POST start', 'POST stop', 'POST start']);
  ui.report.next = 'test';
  await ui.click('重新检测');
  await ui.click('去试听');
  assert.equal(ui.tab('reading').props['aria-pressed'], true);
});

test('外部引擎地址拒绝凭据，检测时不展示托管模型或启停按钮，允许切回本机', async t => {
  const ui = await setup(t, { apiUrl: 'https://user:secret@host/path?token=other' });
  assert.doesNotMatch(ui.render().text, /secret|token=other/);
  await ui.click('外部服务');
  const enter = value => ui.render().nodes.find(node => node.type === 'input').props.onChange({ target: { value } });
  for (const url of ['https://user:secret@host', 'https://host?token=other', 'file:///path', 'https://host#key']) {
    enter(url);
    assert.equal(ui.button('保存地址').props.disabled, true);
  }
  enter('https://example.com:3000');
  assert.deepEqual(ui.calls, ['GET status']);
  Object.assign(ui.report, { external: true, running: true, next: 'test' });
  await ui.click('保存地址');
  assert.deepEqual(ui.writes, [['apiUrl', 'https://example.com:3000']]);
  await ui.click('检测连接');
  assert.ok(ui.button('去试听'));
  for (const label of ['启动引擎', '停止引擎', '复制安装请求', '复制模型目录', '常驻']) assert.equal(ui.button(label), undefined);
  await ui.click('本机托管');
  await ui.click('保存地址');
  assert.deepEqual(ui.writes.at(-1), ['apiUrl', 'http://localhost:9880']);
  assert.ok(ui.calls.every(call => call.startsWith('GET')));
});

test('英文只读向导可在超时后重试，配置变化时清除旧结论', async t => {
  const ui = await setup(t, { language: 'en', writable: false });
  assert.equal(ui.button('External').props.disabled, true);
  ui.api.status = 504;
  await ui.click('Run checks');
  assert.match(ui.render().text, /timed out/);
  ui.api.status = 200;
  await ui.click('Check again');
  assert.match(ui.render().text, /Copy setup request/);
  assert.doesNotMatch(ui.render().text, /[\u3400-\u9fff]/u);
  ui.update({ installDir: 'E:/next' });
  ui.render();
  assert.equal(ui.button('Copy setup request'), undefined);
  const checking = ui.click('Run checks');
  assert.equal(ui.api.signal.aborted, false);
  ui.update({ provider: 'edge' });
  assert.equal(ui.render().nodes.length, 0);
  assert.equal(ui.api.signal.aborted, true);
  await checking;
  ui.update({ provider: 'gsv' });
  assert.ok(ui.button('Run checks'));
  assert.equal(ui.button('Copy setup request'), undefined);
});

test('独立运行的本机服务显示实际推理设备，隐藏托管安装和停止操作', async t => {
  const ui = await setup(t, { language: 'en', running: true });
  Object.assign(ui.report, { external: true, next: 'voices', hardware: { gpus: [], device: 'cuda:0', cudaVersion: '12.6' } });
  await ui.click('Run checks');
  assert.match(ui.render().text, /independent local engine/i);
  assert.match(ui.render().text, /CUDA 12.6/);
  assert.equal(ui.button('Stop engine'), undefined);
  assert.equal(ui.button('Copy setup request'), undefined);
  assert.deepEqual(ui.calls, ['GET status', 'GET diagnostics']);
});
