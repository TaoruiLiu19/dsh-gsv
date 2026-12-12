import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { enginePaths, managedPort, type EngineConfig, type EngineManager } from './engine-manager.js';
import { GSV_ENGINE } from './catalog.js';
import type { HealthCheckResult, SetupResult, SetupStep } from './types.js';

const command = promisify(execFile);
const GSV_REPO = 'https://github.com/chinokikiss/GSV-TTS-Lite.git';
// This revision declares gsv-tts-lite 0.4.7.
const GSV_COMMIT = '6c049397142f4c9147a85f86b6ba37546e93a188';
const REQUIREMENTS = fileURLToPath(new URL('../scripts/gsv-requirements.txt', import.meta.url));
const CONSTRAINTS = fileURLToPath(new URL('../scripts/gsv-constraints.txt', import.meta.url));
const LAZY_FEATURIZERS = fileURLToPath(new URL('../scripts/gsv-lazy-featurizers.patch', import.meta.url));
const PYPI_INDEX = 'https://pypi.org/simple';
const PYPI_MIRROR = 'https://pypi.tuna.tsinghua.edu.cn/simple';
const PYTHON_COMMANDS: [string, string[]][] = [['python', []], ['python3', []], ['py', ['-3']]];

function gitEnvironment(cwd: string) {
  // Inside a user repository, git apply can silently skip every path outside the cwd prefix.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|CEILING_DIRECTORIES)$/i.test(key)) delete env[key];
  }
  env.GIT_CEILING_DIRECTORIES = dirname(cwd);
  return env;
}

export async function applyEnginePatch(build: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await command('git', ['apply', '--ignore-space-change', LAZY_FEATURIZERS],
    { cwd: build, env: gitEnvironment(build), signal, timeout: 120000, windowsHide: true });
  if (!/^version = "0\.4\.7\+dsh\.1"$/mu.test(readFileSync(join(build, 'pyproject.toml'), 'utf8'))) {
    throw new Error('GSV 构建补丁未生效，已停止安装。');
  }
}

async function detectPython(signal?: AbortSignal) {
  for (const [bin, prefix] of PYTHON_COMMANDS) {
    signal?.throwIfAborted();
    try {
      const { stdout } = await command(bin, [...prefix, '-I', '-S', '-c',
        'import sys; assert sys.version_info >= (3, 10); print(sys.version.split()[0])'],
        { timeout: 5000, windowsHide: true, signal });
      if (/^\d+\.\d+\.\d+[a-z0-9]*$/i.test(stdout.trim())) return { bin, prefix, version: stdout.trim() };
    } catch { /* 尝试另一种 Python 启动方式 */ }
  }
  signal?.throwIfAborted();
  return undefined;
}

async function detectGit(signal?: AbortSignal): Promise<string> {
  try {
    const { stdout } = await command('git', ['--version'], { timeout: 4000, windowsHide: true, signal });
    return /^git version ([\d.]+)/i.exec(stdout)?.[1].replace(/\.$/, '') || '';
  } catch {
    signal?.throwIfAborted();
    return '';
  }
}

/** Return actionable reasons without embedding command lines, proxy URLs or package-manager logs. */
export function installationHint(stage: string, error: unknown): string {
  const e = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
  const detail = [e?.code, e?.message, e?.stderr].join('\n');
  if (/ENOSPC|No space left|WinError 112/i.test(detail))
    return '安装盘或临时目录空间不足，请释放磁盘空间后重试。';
  if (/EACCES|EPERM|WinError 5|permission denied|access is denied/i.test(detail))
    return '无法写入安装目录或临时目录。请检查目录权限，并确认没有引擎进程占用文件。';
  if (/certificate verify failed|SSL certificate problem|SSLError/i.test(detail))
    return '下载时证书验证失败。请检查系统时间、代理和证书配置后重试。';
  if (/could not resolve|unable to access|failed to connect|timed out|Network is unreachable|ConnectionError/i.test(detail))
    return '无法连接下载源。请检查网络和代理能否访问 ' + (stage.includes('源码') ? 'GitHub' : 'PyPI') + '，再尝试安装。';
  if (/No matching distribution|could not find a version|requires a different python/i.test(detail))
    return '未找到适配当前 Python 版本或系统架构的依赖包。请核对 Python 版本与架构，再检查依赖源。';
  if (/No module named (venv|ensurepip|pip)/i.test(detail))
    return '当前 Python 缺少隔离环境或 pip 支持，请补齐 venv 和 pip 后重试。';
  if (e?.killed) return '安装步骤超时。请检查网络与可用磁盘空间后重试。';
  if (e?.message === '托管引擎源码存在本地修改，请检查后重试。' || e?.message === 'GSV 构建补丁未生效，已停止安装。') return e.message;
  return stage + '失败。请在声音设置重新检查引擎环境，核对安装路径和依赖。';
}

export async function hasFile(path: string) {
  const item = await stat(path).catch(() => null);
  return Boolean(item?.isFile() && item.size);
}

export async function absentModels(models: string) {
  const required = GSV_ENGINE.models.filter(model => model.required);
  const present = await Promise.all(required.map(model => hasFile(join(models, model.file))));
  return required.filter((_, i) => !present[i]).map(model => model.file);
}

// Inspection must not execute the configured venv, its site hooks or a user-supplied .pth script.
async function packageMetadata(venv: string) {
  const list = (path: string) => readdir(path).catch(() => [] as string[]);
  const lib = join(venv, 'lib');
  const roots = process.platform === 'win32' ? [join(venv, 'Lib', 'site-packages')]
    : (await list(lib)).filter(name => /^python3\.\d+t?$/.test(name)).map(name => join(lib, name, 'site-packages'));
  const files = (await Promise.all(roots.map(async root => {
    const entries = await list(root);
    // A shared dependency directory can also be registered as a plain site-packages path.
    const extras = await Promise.all(entries.filter(name => name.endsWith('.pth')).slice(0, 16).map(async name => {
      const file = join(root, name);
      const metadata = await stat(file).catch(() => null);
      if (!metadata?.isFile() || metadata.size > 4096) return [];
      const text = await readFile(file, 'utf8').catch(() => '');
      const path = text.split(/\r?\n/).find(value => !/^(?:#|import\s|[\\/]{2})/.test(value) &&
        /[\\/]site-packages[\\/]?$/i.test(value));
      return path ? list(resolve(root, path)) : [];
    }));
    return entries.concat(...extras);
  }))).flat();
  return files.some(file => /^gsv_tts_lite-0\.4\.7(?:\+dsh\.1)?\.dist-info$/i.test(file)) &&
    ['torch', 'uvicorn', 'fastapi'].every(name => files.some(file => file.startsWith(name + '-') && file.endsWith('.dist-info')));
}

/** Installation prerequisites are distinct from packages needed for a previously installed engine. */
export async function inspectInstallation(paths: ReturnType<typeof enginePaths>, signal: AbortSignal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
  const [python, gitVersion, repoCloned, hasInterpreter, packages, locked] = await Promise.all([
    detectPython(limit).catch(() => undefined), detectGit(limit).catch(() => ''),
    hasFile(join(paths.source, 'pyproject.toml')), hasFile(paths.python), packageMetadata(paths.venv),
    stat(join(paths.root, '.setup-lock')).then(() => true, () => false),
  ]);
  signal.throwIfAborted();
  return { pythonVersion: python?.version ?? '', gitVersion, repoCloned, pipPackageInstalled: hasInterpreter && packages, locked };
}

export class EngineSetup {
  constructor(
    private readonly getConfig: () => EngineConfig,
    private readonly engine: EngineManager,
  ) {}

  async healthCheck(config = this.getConfig(), signal = new AbortController().signal): Promise<HealthCheckResult> {
    const paths = enginePaths(config.installDir);
    const [status, installed] = await Promise.all([this.engine.status(config, signal), inspectInstallation(paths, signal)]);
    signal.throwIfAborted();
    return {
      apiRunning: status.running,
      pythonInstalled: Boolean(installed.pythonVersion),
      pythonVersion: installed.pythonVersion,
      pipPackageInstalled: installed.pipPackageInstalled,
      repoCloned: installed.repoCloned,
      repoPath: paths.root,
      apiUrl: engineOrigin(config.apiUrl),
    };
  }

  async setup(config: EngineConfig, signal: AbortSignal): Promise<SetupResult> {
    signal.throwIfAborted();
    const steps: SetupStep[] = [];
    const { apiUrl } = config;
    const done = (success: boolean, message: string): SetupResult => ({ success, steps, apiUrl: engineOrigin(apiUrl), message });
    const paths = enginePaths(config.installDir);
    const lock = join(paths.root, '.setup-lock');
    let locked = false;
    let stage = '准备安装目录';
    try {
      try { managedPort(apiUrl); }
      catch { return done(false, '托管安装要求本机 HTTP 引擎地址。'); }
      const current = await this.engine.status(config, signal);
      if (current.unexpectedService) return done(false, current.message!);
      if (current.running) {
        if (this.engine.headers(config.apiUrl).Authorization) return done(true, '本地引擎已经就绪。');
        return done(false, '该地址已有独立运行的引擎。若要更新为托管引擎，请先停止旧进程。');
      }
      stage = '检测 Python 和 Git';
      const [python, git] = await Promise.all([detectPython(signal), detectGit(signal)]);
      if (!python || !git) {
        const missing = [!python && 'Python 3.10 或更新版本', !git && 'Git'].filter(Boolean).join('、');
        const message = '请先安装 ' + missing + '，重启 DSH 后重试。';
        steps.push({ step: stage, status: 'failed', message });
        return done(false, message);
      }
      steps.push({ step: stage, status: 'success', message: 'Python ' + python.version + ' · Git ' + git });
      stage = '准备安装目录';
      signal.throwIfAborted();
      mkdirSync(paths.root, { recursive: true });
      mkdirSync(lock);
      locked = true;
      const run = (bin: string, args: string[], cwd: string, timeout = 120000) => {
        signal.throwIfAborted();
        const env = bin === 'git' ? gitEnvironment(cwd) : process.env;
        return command(bin, args, { cwd, env, timeout, signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      };

      stage = '获取固定版本引擎源码';
      mkdirSync(paths.source, { recursive: true });
      if (!existsSync(join(paths.source, '.git'))) await run('git', ['init'], paths.source);
      let head = '';
      try { head = (await run('git', ['rev-parse', 'HEAD'], paths.source)).stdout.trim(); }
      catch { /* 新仓库尚无提交 */ }
      if (head !== GSV_COMMIT) {
        await run('git', ['fetch', '--depth=1', '--no-tags', GSV_REPO, GSV_COMMIT], paths.source);
        await run('git', ['checkout', '--detach', GSV_COMMIT], paths.source);
      }
      if ((await run('git', ['status', '--porcelain', '--untracked-files=no'], paths.source)).stdout.trim()) {
        throw new Error('托管引擎源码存在本地修改，请检查后重试。');
      }
      steps.push({ step: stage, status: 'success', message: GSV_COMMIT });

      stage = '安装隔离环境及依赖';
      if (!existsSync(paths.python)) await run(python.bin, [...python.prefix, '-I', '-m', 'venv', paths.venv], paths.root);
      // The pinned upstream checkout also contains API and WebUI directories.
      // Build from the Python package and its metadata to avoid flat-layout discovery.
      const build = mkdtempSync(join(paths.root, '.gsv-wheel-'));
      try {
        for (const name of ['gsv_tts', 'pyproject.toml', 'README.md']) {
          cpSync(join(paths.source, name), join(build, name), { recursive: true });
        }
        await applyEnginePatch(build, signal);
        const pip = ['-I', '-m', 'pip', '--isolated', 'install', '--disable-pip-version-check',
          '--progress-bar', 'off', '--retries', '1', '--timeout', '20'];
        const source = ['-c', CONSTRAINTS, '-r', REQUIREMENTS, build];
        try {
          await run(paths.python, [...pip, '--index-url', PYPI_INDEX, ...source], paths.root, 900000);
        } catch (error) {
          signal.throwIfAborted();
          const output = String((error as { stderr?: string }).stderr ?? '');
          if (!/SSLError|ConnectionError|NewConnectionError|ConnectTimeout|ReadTimeout|Failed to establish a new connection/i.test(output)) {
            throw error;
          }
          steps.push({ step: '切换依赖镜像', status: 'success', message: '官方 PyPI 连接失败，改用清华 PyPI 镜像。' });
          await run(paths.python, [...pip, '--index-url', PYPI_MIRROR, ...source], paths.root, 900000);
        }
      } finally {
        if (dirname(build) === paths.root) rmSync(build, { recursive: true, force: true, maxRetries: 2 });
      }
      await run(paths.python, ['-I', '-m', 'pip', '--isolated', 'check'], paths.root);
      steps.push({ step: stage, status: 'success', message: paths.venv });

      stage = '检查模型';
      const missing = await absentModels(paths.models);
      if (missing.length) {
        const message = '引擎依赖已装好。请将 ' + missing.join('、') + ' 放入 ' + paths.models + '，再到声音设置启动引擎，无需重新安装。';
        steps.push({ step: stage, status: 'failed', message });
        return done(false, message);
      }
      stage = '启动并验证引擎';
      const started = await this.engine.start(config, signal, { startupTrial: true });
      steps.push({ step: stage, status: started.ok ? 'success' : 'failed', message: started.message });
      return done(started.ok, started.message);
    } catch (error) {
      signal.throwIfAborted();
      const failure = error as NodeJS.ErrnoException;
      const message = !locked && failure.code === 'EEXIST'
        ? '此目录已有安装任务，或上次安装未正常结束。确认没有安装任务后再清理 .setup-lock。'
        : installationHint(stage, failure);
      steps.push({ step: stage, status: 'failed', message });
      return done(false, message);
    } finally {
      if (locked) rmdirSync(lock);
    }
  }
}

function engineOrigin(value: string): string {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch { return ''; }
}
