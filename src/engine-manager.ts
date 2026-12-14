import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { closeSync, createWriteStream, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { GSV_ENGINE } from './catalog.js';
import { absentModels, hasFile, verifyModelManifest } from './model-manifest.js';
import { SharedWork, waitWithSignal } from './shared-work.js';
import type { GsvPromptReference } from './types.js';

export interface EngineConfig {
  apiUrl: string;
  installDir: string;
  gsvModelManifest?: string;
}

export interface EngineStatus {
  running: boolean;
  port: number;
  /** HTTP answered, but the service was not a usable DSH stream endpoint. */
  unexpectedService?: boolean;
  message?: string;
  missingModels?: string[];
  diagnostics?: {
    device: string;
    cudaAvailable: boolean;
    cudaVersion: string;
    trial: 'pending' | 'passed' | 'failed';
    trialMessage: string;
  };
}

export interface EngineActionResult extends EngineStatus {
  ok: boolean;
  message: string;
}

interface EngineStartOptions { startupTrial?: boolean; prompt?: GsvPromptReference; }

const SCRIPT = fileURLToPath(new URL(`../${GSV_ENGINE.startScript}`, import.meta.url));
const READY_LINE = 'DSH_GSV_READY';
// Cold imports, manifest verification and loading both models can exceed two
// minutes on Windows. Keep this budget separate from synthesis and health checks.
const ENGINE_START_TIMEOUT_MS = 300_000;

export function enginePaths(directory: string) {
  const root = resolve(directory);
  const source = join(root, 'engine-source');
  const venv = join(root, '.venv');
  const modelDirs = [join(root, 'models'), join(root, 'API', 'models'), join(source, 'models')];
  return {
    root,
    source,
    venv,
    python: process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python'),
    models: modelDirs.find(path => existsSync(path)) ?? modelDirs[0],
    log: join(root, 'logs', 'engine.log'),
  };
}

export function managedPort(value: string): number {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port === '0') {
    throw new Error('托管引擎只支持本机 HTTP 端口。外部引擎请独立管理。');
  }
  return url.port ? Number(url.port) : 80;
}

export class EngineManager {
  private child: { process: ChildProcess; port: number; token: string } | undefined;
  private operation: { work: SharedWork<EngineActionResult>; cancel: AbortController; apiUrl: string } | undefined;
  private readonly lifetime = new AbortController();

  constructor(private readonly getConfig: () => EngineConfig, private readonly script = SCRIPT) {}

  headers(apiUrl: string): Record<string, string> {
    const child = this.child;
    if (child) {
      try {
        if (managedPort(apiUrl) === child.port) return { Authorization: `Bearer ${child.token}` };
      } catch { /* 外部引擎不接收托管进程的凭据 */ }
    }
    return {};
  }

  async status(config = this.getConfig(), signal?: AbortSignal): Promise<EngineStatus> {
    let port = 0;
    let responded = false;
    try {
      const url = new URL(config.apiUrl);
      port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      const timeout = AbortSignal.timeout(2000);
      const response = await fetch(url, {
        headers: this.headers(config.apiUrl), redirect: 'error',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      responded = true;
      const info = response.ok ? await response.json() : undefined;
      if (info?.message === 'DSH-GSV-TTS Stream API') {
        const status: EngineStatus = { running: true, port };
        const infoStatus = info.diagnostics;
        if (['pending', 'passed', 'failed'].includes(infoStatus?.trial) && typeof infoStatus?.device === 'string') {
          status.diagnostics = {
            device: infoStatus.device.slice(0, 40), cudaAvailable: infoStatus.cudaAvailable === true,
            cudaVersion: typeof infoStatus.cudaVersion === 'string' ? infoStatus.cudaVersion.slice(0, 20) : '',
            trial: infoStatus.trial, trialMessage: String(infoStatus.trialMessage ?? '').slice(0, 200),
          };
        }
        return status;
      }
    } catch { /* 未就绪 */ }
    const missingModels = await absentModels(enginePaths(config.installDir).models);
    if (responded) return { running: false, port, unexpectedService: true, missingModels,
      message: '当前地址已响应，但未识别到可用的 GSV 服务。请核对端口与访问权限。' };
    return { running: false, port, missingModels, message: '未检测到 GSV 流式引擎' };
  }

  async start(config = this.getConfig(), signal = this.lifetime.signal, options: EngineStartOptions = {}): Promise<EngineActionResult> {
    this.lifetime.signal.throwIfAborted();
    signal.throwIfAborted();
    const pending = this.operation;
    if (pending) {
      if (pending.work.signal.aborted || pending.cancel.signal.aborted) {
        await waitWithSignal(pending.work.result.catch(() => {}), signal);
        return this.start(config, signal, options);
      }
      if (pending.apiUrl !== config.apiUrl) {
        return { ok: false, running: false, port: 0, message: '已有 GSV 引擎正在启动，请等它完成后再切换地址。' };
      }
      return pending.work.wait(signal);
    }
    const cancel = new AbortController();
    const work = new SharedWork(active => this.startManaged(config,
      AbortSignal.any([active, this.lifetime.signal, cancel.signal]), options));
    const operation = { work, cancel, apiUrl: config.apiUrl };
    this.operation = operation;
    const clear = () => { if (this.operation === operation) this.operation = undefined; };
    void work.result.then(clear, clear);
    return work.wait(signal);
  }

  async startForNarration(config: EngineConfig, signal: AbortSignal, prompt?: GsvPromptReference) {
    try { managedPort(config.apiUrl); }
    catch { return false; }
    const started = await this.start(config, signal, { prompt });
    if (!started.ok) throw new Error(started.message);
    return true;
  }

  private async startManaged(config: EngineConfig, signal: AbortSignal,
    { startupTrial = false, prompt }: EngineStartOptions): Promise<EngineActionResult> {
    signal.throwIfAborted();
    const current = await this.status(config, signal);
    if (current.running) return { ...current, ok: true, message: '引擎已在运行' };
    if (current.unexpectedService) return { ...current, ok: false, message: current.message! };
    let port: number;
    try {
      port = managedPort(config.apiUrl);
    } catch (error) {
      return { ...current, ok: false, message: (error as Error).message };
    }
    if (this.child && this.child.port !== port) {
      return { ...current, ok: false, message: '请先停止现有引擎，再切换端口。' };
    }

    const paths = enginePaths(config.installDir);
    if (!(await Promise.all([paths.python, join(paths.source, 'pyproject.toml'), this.script].map(hasFile))).every(Boolean)) {
      return { ...current, ok: false, message: '本地引擎尚未安装，请先运行 tts_setup_engine。' };
    }
    const missing = await absentModels(paths.models);
    if (config.gsvModelManifest?.trim() && !await hasFile(config.gsvModelManifest.trim())) {
      return { ...current, ok: false, message: '未找到已配置的校验清单，请检查清单路径。' };
    }
    if (missing.length) {
      return { ...current, ok: false, running: false, port, missingModels: missing,
        message: '缺少模型文件：' + missing.join('、') };
    }

    const deadline = AbortSignal.timeout(ENGINE_START_TIMEOUT_MS);
    const waiting = AbortSignal.any([signal, deadline]);
    const readyHint = new AbortController();
    const polling = AbortSignal.any([waiting, readyHint.signal]);
    let launchError = '';
    try {
      waiting.throwIfAborted();
      if (!this.child) {
        const manifest = config.gsvModelManifest ?? '';
        const verifyModels = Boolean(manifest.trim());
        mkdirSync(dirname(paths.log), { recursive: true });
        const fd = openSync(paths.log, 'a');
        const token = randomUUID();
        try {
          const args = ['-I', this.script, '--models_dir', paths.models, '--port', String(port)];
          if (!startupTrial) args.push('--skip-startup-trial');
          if (verifyModels) args.push('--wait-for-model-verification');
          const initialPrompt = prompt?.promptAudioPath && prompt.promptText
            ? JSON.stringify([prompt.promptAudioPath, prompt.promptText]) : '';
          const child = spawn(paths.python, args, {
            cwd: paths.source,
            env: { ...process.env, DSH_GSV_ENGINE_TOKEN: token, DSH_GSV_PARENT_PIPE: '1',
              DSH_GSV_INITIAL_PROMPT: initialPrompt.length <= 8192 ? initialPrompt : '',
              DSH_GSV_REFERENCE_CACHE: join(paths.root, 'cache', 'reference-features') },
            stdio: ['pipe', 'pipe', fd],
            windowsHide: true,
          });
          this.child = { process: child, port, token };
          const clearChild = () => {
            if (this.child?.process === child) this.child = undefined;
            readyHint.abort();
          };
          child.on('error', error => { launchError ||= error.message; if (!child.pid) clearChild(); });
          child.once('exit', code => { launchError ||= `退出码 ${code}`; clearChild(); });
          child.stdin?.on('error', error => { launchError ||= error.message; });
          const stdout = child.stdout!;
          const log = createWriteStream(paths.log, { flags: 'a' });
          log.once('error', () => stdout.unpipe(log));
          stdout.pipe(log);
          const lines = createInterface({ input: stdout, crlfDelay: Infinity });
          const onLine = (line: string) => {
            if (line !== READY_LINE) return;
            readyHint.abort();
            lines.off('line', onLine);
          };
          lines.on('line', onLine);
          lines.on('error', () => readyHint.abort());
        } finally {
          closeSync(fd);
        }
        if (verifyModels) {
          // Let Python import its dependencies while checking the model files.
          await verifyModelManifest(paths.models, manifest, waiting);
          waiting.throwIfAborted();
          this.child?.process.stdin?.write('1');
        }
      }
      while (this.child) {
        waiting.throwIfAborted();
        const waitSignal = readyHint.signal.aborted ? waiting : polling;
        const status = await this.status(config, waiting);
        if (status.running) return { ...status, ok: true, message: '引擎已启动' };
        // A new engine notifies us as soon as its socket is listening. Older
        // scripts still work through polling, and every start checks HTTP health.
        await delay(200, undefined, { signal: waitSignal }).catch(error => {
          if (!readyHint.signal.aborted || waiting.aborted) throw error;
        });
      }
    } catch (error) {
      if (signal.aborted) {
        await this.terminate();
        signal.throwIfAborted();
      }
      launchError = deadline.aborted
        ? `等待引擎就绪超时，已等待 ${ENGINE_START_TIMEOUT_MS / 1000} 秒`
        : (error as Error).message;
      await this.terminate();
    }
    return { ok: false, running: false, port, message: `引擎启动失败（${launchError || '进程退出'}），日志：${paths.log}` };
  }

  private async terminate(): Promise<void> {
    const child = this.child?.process;
    if (!child) return;
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    const stop = async (signal: NodeJS.Signals, timeout: number) => {
      if (exited()) return;
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(timeout) }).catch(() => {});
      child.kill(signal);
      await exit;
    };
    // Only signal the handle we spawned. Never trust a PID found on disk or a port owner.
    await stop('SIGTERM', 5000);
    if (!exited()) {
      child.stdin?.destroy();
      await stop('SIGKILL', 2000);
    }
    if (!exited()) throw new Error('托管引擎未能退出，请检查引擎日志后重试。');
  }

  async stop(): Promise<EngineActionResult> {
    const operation = this.operation;
    operation?.cancel.abort();
    await operation?.work.result.catch(() => {});
    await this.terminate();
    const current = await this.status();
    return {
      ...current,
      ok: !current.running,
      message: current.running ? '引擎仍在运行，请检查是否由外部托管。' : '引擎已停止',
    };
  }

  async dispose(): Promise<void> {
    this.lifetime.abort();
    await this.operation?.work.result.catch(() => {});
    await this.terminate();
  }
}
