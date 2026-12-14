import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open, stat, statfs } from 'node:fs/promises';
import { availableParallelism, cpus, freemem, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { enginePaths, managedPort, type EngineManager, type EngineStatus } from './engine-manager.js';
import { absentModels, hasFile, inspectInstallation } from './setup.js';
import { defaultGsvVoice } from './voice-manager.js';
import type { Config } from './types.js';

const command = promisify(execFile);
const MiB = 1024 * 1024;

interface Adapter { name: string; totalMiB: number | null; freeMiB: number | null; driver: string }
interface Check { id: string; label: string; status: 'ok' | 'warn' | 'fail' | 'info'; detail: string }
type Step = 'settings' | 'install' | 'models' | 'start' | 'voices' | 'test' | 'retry' | 'wait';
type Address = 'local' | 'external' | 'invalid';
type VoiceState = 'none' | 'incomplete' | 'files' | 'transcript' | 'configured';

export function parseAdapters(output: string): Adapter[] {
  const amount = (value: string) => /^\d+$/.test(value) ? Number(value) : null;
  const adapters: Adapter[] = [];
  for (const line of output.trim().split(/\r?\n/)) {
    const [name, total, free, driver, ...rest] = line.split(',').map(item => item.trim());
    if (!name || rest.length || !/^\d+(?:\.\d+)+$/.test(driver)) continue;
    adapters.push({ name: name.slice(0, 100), totalMiB: amount(total), freeMiB: amount(free), driver });
  }
  return adapters;
}

async function detectAdapters(signal: AbortSignal): Promise<Adapter[]> {
  try {
    const { stdout } = await command('nvidia-smi', ['--query-gpu=name,memory.total,memory.free,driver_version',
      '--format=csv,noheader,nounits'], { signal, timeout: 4000, windowsHide: true, maxBuffer: 16384 });
    return parseAdapters(stdout);
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

// New installs have no root yet. Inspect the nearest existing parent without creating a test file.
async function diskState(path: string) {
  for (;;) {
    const entry = await stat(path).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined);
    if (entry?.isDirectory()) {
      const [writable, disk] = await Promise.all([
        access(path, constants.W_OK).then(() => true, () => false), statfs(path).catch(() => null),
      ]);
      return { writable, freeDiskMiB: disk ? Math.floor(disk.bavail * disk.bsize / MiB) : null };
    }
    const parent = dirname(path);
    if (entry !== null || parent === path) return { writable: false, freeDiskMiB: null };
    path = parent;
  }
}

function addressType(api: string): Address {
  try {
    const url = new URL(api);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
        || url.port === '0') return 'invalid';
    try { managedPort(api); return 'local'; }
    catch { return 'external'; }
  } catch { return 'invalid'; }
}

async function checkVoice(config: Config, remote: boolean): Promise<VoiceState> {
  const voice = defaultGsvVoice(config);
  if (!voice) return 'none';
  if (!voice.name?.trim() || !voice.promptAudioPath?.trim() || !voice.speakerAudioPath?.trim()) return 'incomplete';
  if (!remote) {
    const mix = Object.entries(voice.speakerMix ?? {}).filter(([file, weight]) => file.trim() && Number.isFinite(weight) && weight > 0);
    const speakers = mix.length ? mix.map(([file]) => file) : [voice.speakerAudioPath];
    const files = new Set([voice.promptAudioPath, ...speakers]);
    if (!(await Promise.all(Array.from(files, hasFile))).every(Boolean)) return 'files';
  }
  return voice.promptText?.trim() ? 'configured' : 'transcript';
}

// Do not expose model inputs, paths, tokens, tracebacks or subprocess output in a diagnostic.
export function explainFailure(text: string): string {
  if (/CUDA out of memory|torch\.OutOfMemory|CUBLAS_STATUS_ALLOC_FAILED/i.test(text))
    return '显存不足。关闭占用显存的任务，重新启动引擎后先试播一句。';
  if (/WinError 1455|MemoryError|Cannot allocate memory/i.test(text)) return '内存不足，请释放内存并检查系统虚拟内存。';
  if (/EADDRINUSE|WinError 10048|address already in use/i.test(text)) return '端口正被使用，请核对引擎地址或改用空闲端口。';
  if (/No module named|ModuleNotFoundError|DLL load failed|ImportError/i.test(text))
    return '引擎依赖加载失败。停止引擎后请用 tts_setup_engine 修复隔离环境。';
  if (/No space left|ENOSPC|WinError 112/i.test(text)) return '磁盘空间不足，请释放安装盘和临时目录所在盘的空间。';
  if (/EACCES|PermissionError|Access is denied|WinError 5/i.test(text)) return '无法访问文件，请检查安装目录和音色文件权限。';
  if (/SHA-256|checksum/i.test(text)) return '文件校验未通过。请核对模型版本、清单和音色文件来源。';
  if (/no valid segments|静音|未返回有效音频/i.test(text)) return '合成未返回有效语音。请核对提示音频与文本，换一句完整台词试听。';
  if (/timeout|超时|timed out/i.test(text)) return '请求超时。请核对服务地址、运行状态及网络连接。';
  if (/ECONNREFUSED|fetch failed|connection refused/i.test(text)) return '无法连接服务，请核对地址和运行状态。';
  if (/\b(401|403)\b/.test(text)) return '服务拒绝访问，请检查凭据和访问权限。';
  if (/\b429\b/.test(text)) return '请求受限，请稍后再试。';
  return '';
}

async function recentFinding(path: string) {
  const handle = await open(path, 'r').catch(() => undefined);
  if (!handle) return '';
  try {
    const file = await handle.stat();
    if (!file.isFile() || Date.now() - file.mtimeMs > 30 * 60_000) return '';
    const buffer = Buffer.alloc(Math.min(file.size, 32 * 1024));
    await handle.read(buffer, 0, buffer.length, file.size - buffer.length);
    for (const line of buffer.toString('utf8').split(/\r?\n/).reverse()) {
      if (/Application startup complete|Starting Stream inference for text/.test(line)) break;
      const finding = explainFailure(line);
      if (finding) return finding;
    }
  } catch { /* A log is optional. */ }
  finally { await handle.close(); }
  return '';
}

interface Facts extends Awaited<ReturnType<typeof inspectInstallation>> {
  status: EngineStatus;
  address: Address;
  external: boolean;
  missingModels: string[];
  voice: VoiceState;
  writable: boolean;
  freeDiskMiB: number | null;
  gpus: Adapter[];
  finding: string;
  missingManifest: boolean;
}

export function diagnose(facts: Facts) {
  const { address, status, external, gitVersion, pythonVersion, missingModels, voice, finding, gpus } = facts;
  const { running, diagnostics } = status;
  const installed = facts.repoCloned && facts.pipPackageInstalled;
  const managed = address === 'local' && !external;
  const needsSetup = managed && !running && !installed;
  const missingTools = !pythonVersion || !gitVersion;
  const missingFiles = missingModels.length > 0 || facts.missingManifest;
  const canStart = managed && installed && !running && !missingFiles && !facts.locked && !status.unexpectedService;
  const checks: Check[] = [];
  function check(id: string, label: string, status: Check['status'], detail: string) {
    checks.push({ id, label, status, detail });
  }
  if (managed) {
    check('python', 'Python', pythonVersion ? 'ok' : needsSetup ? 'fail' : 'info',
      pythonVersion || (needsSetup ? '未检测到 Python 3.10 或更高版本。安装后重启 DSH。' : '未检测到系统 Python，启动使用隔离环境。'));
    check('git', 'Git', gitVersion ? 'ok' : needsSetup ? 'fail' : 'info',
      gitVersion || (needsSetup ? '未检测到 Git。安装后重启 DSH。' : '安装或更新时需要 Git。'));
    const diskLow = facts.freeDiskMiB !== null && facts.freeDiskMiB < 1024;
    check('disk', '安装目录', !facts.writable ? (needsSetup ? 'fail' : 'warn') : diskLow ? 'warn' : 'ok',
      !facts.writable ? '目录或其上级目录不可写，请检查路径和权限。'
        : diskLow ? '可用空间低于 1 GiB，建议释放磁盘空间。' : '已找到可写目录。');
    check('engine', '隔离环境', installed ? 'ok' : needsSetup ? 'fail' : 'info',
      installed ? '已检测到引擎源码、Python 和依赖包元数据。' : !facts.repoCloned ? '未找到托管引擎源码。' : '隔离环境或依赖不完整。');
    check('models', '模型文件', missingFiles ? running ? 'warn' : 'fail' : 'ok',
      missingModels.length ? '缺失或为空的权重文件：' + missingModels.join('、')
        : facts.missingManifest ? '未找到已配置的校验清单，请检查清单路径。' : '两份权重文件均存在。完整性可单独校验。');
  }
  const hasCuda = diagnostics?.cudaAvailable;
  check('gpu', '计算设备', hasCuda === false && gpus.length ? 'warn' : hasCuda || gpus.length ? 'ok' : 'info',
    hasCuda === false && gpus.length ? '检测到 NVIDIA 显卡，当前引擎未启用 CUDA。请检查驱动与 PyTorch 版本。'
      : hasCuda ? '运行中的引擎报告 CUDA 可用。' : gpus.length ? '已识别 NVIDIA 显卡。启动后可确认实际推理设备。'
        : '未读取到 NVIDIA 设备信息，实际推理设备以启动结果为准。');
  const failedTrial = diagnostics?.trial === 'failed';
  check('service', '引擎服务', running ? failedTrial ? 'warn' : 'ok' : managed && !status.unexpectedService ? 'info' : 'fail',
    running ? failedTrial ? '已连接，最近试音失败。' : diagnostics?.trial === 'passed' ? '已连接，试音通过。' : '已连接，等待首次试音。'
      : address === 'invalid' ? '地址无效，请使用不带凭据、查询参数和锚点的 HTTP 地址。'
        : status.unexpectedService ? '当前地址有响应，但未识别到可用的 GSV 服务。'
          : external ? '外部引擎未连接，请在服务端检查运行状态。' : '引擎未运行。');
  check('voice', '默认音色', voice === 'configured' ? 'ok' : 'warn', {
    none: '还没有可用音色。可到音色市场安装，或添加自己的参考音频。',
    incomplete: '请填写音色名、参考音频和提示音频路径。',
    files: '找不到参考音频、融合音频或提示音频，或文件为空。请核对路径。',
    transcript: '提示文本留空，需引擎支持自动转写。建议填写与提示音频一致的原文。',
    configured: external ? '已配置音色，文件需在外部服务端可用。' : '默认音色的参考音频和提示文本已就绪。',
  }[voice]);
  if (finding) check('recent', '近期故障', 'warn', finding);
  function answer(state: 'ready' | 'attention' | 'blocked', summary: string, next: Step, action: string) {
    return { state, summary, next, action, checks, running, installed, canStart, external, pythonVersion, gitVersion,
      repoCloned: facts.repoCloned, pipPackageInstalled: facts.pipPackageInstalled, missingModels };
  }
  if (address === 'invalid') return answer('blocked', '请修正引擎地址', 'settings', '托管安装请使用 http://127.0.0.1:9880 等本机地址。');
  if (running) {
    if (voice === 'none' || voice === 'files' || voice === 'incomplete')
      return answer('attention', '引擎已连接，请准备音色', 'voices', '在音色市场安装音色，或检查自定义音色的音频路径。');
    if (failedTrial) return answer('attention', '引擎已连接，试音未通过', 'test', '核对参考音频和提示原文，再试听一句。');
    return answer(checks.some(c => c.status === 'warn') ? 'attention' : 'ready',
      external ? '外部引擎已连接' : '本机引擎已连接', 'test', '试听默认音色，确认读音和音量。');
  }
  if (status.unexpectedService) return answer('blocked', '请核对端口和权限', 'settings', '检查端口是否被其他服务占用，或选择可用的 GSV 地址。');
  if (external) return answer('blocked', '外部引擎未连接', 'settings', '核对外部地址并在服务端启动引擎。');
  if (facts.locked) return answer('attention', '安装目录已锁定', 'wait', '等待安装完成后重新检查。若始终存在，请先确认上次安装是否中断。');
  if (needsSetup && !facts.writable) return answer('blocked', '安装目录不可写', 'settings', '改用可写的本机目录，再检查。');
  if (needsSetup && missingTools) return answer('blocked', '安装前还需准备工具', 'retry', '按下方提示准备 Python 和 Git，重启 DSH 后重新检查。');
  if (needsSetup) return answer('attention', '可安装本机引擎', 'install', '在 DSH 对话中请求运行 tts_setup_engine，确认目录后授权安装。模型权重需另行准备。');
  if (missingFiles) return answer('blocked', '引擎已安装，模型文件待补齐', 'models',
    missingModels.length ? '将缺失的权重放入模型目录，再检查并启动引擎。' : '检查模型清单路径，再进行完整性校验。');
  return answer('attention', '引擎已安装，尚未启动', 'start', '启动本机引擎。首次载入模型可能需要几分钟。');
}

export async function engineDiagnostics(config: Config, engine: EngineManager, signal: AbortSignal) {
  signal.throwIfAborted();
  const paths = enginePaths(config.installDir);
  const address = addressType(config.apiUrl);
  const local = address === 'local';
  const [status, setup, disk, gpus, missingModels, missingManifest, finding] = await Promise.all([
    address !== 'invalid' ? engine.status(config, signal) : Promise.resolve<EngineStatus>({ running: false, port: 0 }),
    local ? inspectInstallation(paths, signal) :
      { pythonVersion: '', gitVersion: '', repoCloned: false, pipPackageInstalled: false, locked: false },
    local ? diskState(paths.root) : { writable: false, freeDiskMiB: null },
    detectAdapters(signal), local ? absentModels(paths.models) : [],
    local && config.gsvModelManifest.trim() ? hasFile(config.gsvModelManifest).then(ok => !ok) : false,
    local ? recentFinding(paths.log) : '',
  ]);
  const external = address === 'external' || (status.running && !engine.headers(config.apiUrl).Authorization);
  const voice = await checkVoice(config, external);
  signal.throwIfAborted();
  const report = diagnose({ ...setup, ...disk, status, address, external, gpus, voice, missingModels, missingManifest,
    finding: external || (status.running && status.diagnostics?.trial !== 'failed') ? '' : finding });
  const { device = '', cudaVersion = '' } = status.diagnostics ?? {};
  return { ...report, checkedAt: Date.now(), installDir: paths.root, modelsDir: paths.models, hardware: {
    platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model.trim() ?? '', threads: availableParallelism(),
    memoryMiB: Math.round(totalmem() / MiB), freeMemoryMiB: Math.round(freemem() / MiB), freeDiskMiB: disk.freeDiskMiB,
    gpus, device: /^(?:cpu|cuda(:\d+)?|mps|xpu(:\d+)?)$/i.test(device) ? device : '',
    cudaVersion: /^\d+(?:\.\d+){1,2}$/.test(cudaVersion) ? cudaVersion : '',
  } };
}

export type EngineDiagnostics = Awaited<ReturnType<typeof engineDiagnostics>>;
