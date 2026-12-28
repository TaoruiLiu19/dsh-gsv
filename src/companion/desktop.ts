import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HttpError } from '../http.js';
import type { CompanionSession } from './session.js';

const version = '45.8.2';
const digest = '995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3';
const url = 'https://github.com/electron/electron/releases/download/v' + version + '/electron-v' + version + '-win32-x64.zip';
const run = promisify(execFile);

// Only an explicit workbench action downloads this optional, versioned runtime.
async function install(root: string, signal: AbortSignal) {
  await mkdir(root, { recursive: true });
  const temp = await mkdtemp(join(root, 'install-'));
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error('download');
    const archive = join(temp, 'runtime.zip');
    const hash = createHash('sha256');
    const file = await open(archive, 'wx');
    try {
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 200 * 1024 * 1024) throw new Error('size');
        hash.update(chunk);
        await file.writeFile(chunk);
      }
    } finally { await file.close(); }
    if (hash.digest('hex') !== digest) throw new Error('checksum');
    const dest = join(temp, 'dist');
    await mkdir(dest);
    await run(join(process.env.SystemRoot!, 'System32', 'tar.exe'), ['-xf', archive, '-C', dest],
      { windowsHide: true, signal, timeout: 60000 });
    signal.throwIfAborted();
    await rename(dest, join(root, version));
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export class DesktopPet {
  private readonly root = join(process.env.LOCALAPPDATA || '', 'DSH-GSV', 'Xijing');
  private readonly exe = join(this.root, version, 'electron.exe');
  private readonly supported = process.platform === 'win32' && process.arch === 'x64' && !!process.env.LOCALAPPDATA;
  private child?: ChildProcess;
  private download?: AbortController;
  private error = '';
  private ready = false;
  private shortcut = false;
  private visible = false;
  private previous = '';
  private watchdog?: NodeJS.Timeout;

  constructor(private readonly session: CompanionSession) {}

  state() {
    return { supported: this.supported, installed: this.supported && existsSync(this.exe),
      installing: !!this.download, running: !!this.child, ready: this.ready, visible: this.visible,
      shortcut: this.shortcut, error: this.error };
  }

  prepare() {
    if (!this.supported) throw new HttpError(409, '桌宠需要 Windows x64');
    if (this.download || existsSync(this.exe)) return;
    this.error = '';
    const job = this.download = new AbortController();
    void install(this.root, AbortSignal.any([job.signal, AbortSignal.timeout(300000)])).catch(() => {
      if (!job.signal.aborted) this.error = '下载、校验或解压失败，请检查 GitHub 连接和磁盘空间后重试。';
    }).finally(() => { if (this.download === job) this.download = undefined; });
  }

  open(origin: string) {
    if (this.child) return;
    if (!this.state().installed) throw new HttpError(409, '请先准备桌宠运行库');
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'WINDIR']) {
      env[key] = process.env[key];
    }
    this.error = '';
    const script = fileURLToPath(new URL('../../scripts/xijing-desktop.cjs', import.meta.url));
    const child = this.child = spawn(this.exe, [script, origin], {
      env, cwd: this.root, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const timeout = setTimeout(() => failed(), 15000);
    timeout.unref();
    // A browser source can disappear without a final poll while the workbench is closed.
    this.watchdog = setInterval(() => this.sync(), 250);
    this.watchdog.unref();
    const failed = () => {
      if (this.child !== child) return;
      this.close();
      this.error = '桌宠启动或连接失败，请重试。';
    };
    child.on('error', failed);
    child.once('exit', code => {
      clearTimeout(timeout);
      if (this.child !== child) return;
      if (code || !this.ready) failed();
      else this.close();
    });
    child.on('message', (value: unknown) => {
      if (this.child !== child || !value || typeof value !== 'object' || !('type' in value)) return;
      if (value.type === 'mute') {
        this.session.stop('桌宠已闭麦');
        this.sync();
      } else if (value.type === 'ready') {
        clearTimeout(timeout);
        this.ready = true;
        this.shortcut = 'shortcut' in value && value.shortcut === true;
        this.visible = 'visible' in value && value.visible === true;
        this.previous = '';
        this.sync();
      }
    });
  }

  sync() {
    if (!this.ready || !this.child?.connected || !this.visible) return;
    const frame = this.session.preview();
    const stamp = JSON.stringify(frame);
    if (this.previous === stamp) return;
    this.previous = stamp;
    this.child.send(frame);
  }

  close() {
    clearInterval(this.watchdog);
    this.download?.abort();
    const child = this.child;
    this.child = undefined;
    this.ready = this.visible = this.shortcut = false;
    if (child?.connected) child.disconnect();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); }, 2000);
      timer.unref();
    }
  }
}

export const desktopPage = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>汐鲸 · 静音桌宠</title><link rel="stylesheet" href="/render.css"></head>
<body class="xj-output"><div id="stage" data-desktop></div>
<script src="/render.js"></script><script src="/desktop.js"></script></body></html>`;

export const desktopScript = String.raw`
(() => {
  const view = window.xijingRender(document.getElementById('stage'));
  let generation;
  let current;
  window.xijing?.receive(frame => {
    if (frame.pose) { view.audition(frame.pose); return; }
    if (generation !== frame.generation || (current && !frame.line)) {
      view.hide();
      current = undefined;
    }
    generation = frame.generation;
    view.layout(frame.layout);
    const line = frame.line;
    if (!line || (line.ending && current !== line.id)) return;
    current = line.id;
    view.show(line);
    if (line.ending) view.finish();
    else view.energy(line.energy);
  });
})();
`;
