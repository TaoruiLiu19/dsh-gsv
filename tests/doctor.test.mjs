// tts_doctor 诊断核心：结论分级与建议是否对得上事实
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotConfig } from '../lib/config.js';
import { diagnose, engineDiagnostics, explainFailure, parseAdapters } from '../lib/engine-diagnostics.js';
import { EngineManager, enginePaths } from '../lib/engine-manager.js';
import { EngineSetup, installationHint } from '../lib/setup.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { buildDoctorReport, describeCredentialSource } from '../lib/doctor.js';
import { getProviderDescriptor } from '../lib/catalog.js';

const audio = { directory: '/tmp/x', fileCount: 3 };

function base(patch = {}) {
  return {
    provider: 'gsv',
    descriptor: getProviderDescriptor('gsv'),
    credential: { configured: false, source: 'none' },
    engine: {
      running: true,
      apiUrl: 'http://localhost:9880',
      startScriptExists: true,
      models: [
        { file: 's1v3.ckpt', label: 'GPT', required: true, present: true },
        { file: 's2Gv2ProPlus.pth', label: 'SoVITS', required: true, present: true },
      ],
    },
    audio,
    lexiconRules: 2,
    lastFailure: null,
    now: 1_000_000,
    ...patch,
  };
}

test('doctor：本地链路齐全 → ok', () => {
  const report = buildDoctorReport(base());
  assert.equal(report.verdict, 'ok');
  assert.equal(report.mode.includes('GSV'), true);
  assert.equal(report.hints.length, 1, 'ok 时给出一次加载提示');
});

test('doctor：引擎未装 / 未运行 / 缺模型 → broken 且建议具体', () => {
  const notInstalled = buildDoctorReport(base({ engine: { ...base().engine, startScriptExists: false, running: false } }));
  assert.equal(notInstalled.verdict, 'broken');
  assert.match(notInstalled.hints.join('\n'), /tts_setup_engine/);

  const notRunning = buildDoctorReport(base({ engine: { ...base().engine, running: false } }));
  assert.equal(notRunning.verdict, 'broken');
  assert.match(notRunning.hints.join('\n'), /引擎未运行/);

  const missing = buildDoctorReport(
    base({
      engine: {
        ...base().engine,
        models: [
          { file: 's1v3.ckpt', label: 'GPT', required: true, present: false },
          { file: 's2Gv2ProPlus.pth', label: 'SoVITS', required: true, present: true },
        ],
      },
    }),
  );
  assert.equal(missing.verdict, 'broken');
  assert.match(missing.hints.join('\n'), /s1v3\.ckpt/);
});

test('doctor：官方语音缺凭据 → broken；有凭据并最近失败 → degraded', () => {
  const noKey = buildDoctorReport({
    ...base(),
    provider: 'deepseek',
    descriptor: getProviderDescriptor('deepseek'),
    engine: undefined,
    credential: { configured: false, source: 'none' },
  });
  assert.equal(noKey.verdict, 'broken');
  assert.match(noKey.hints.join('\n'), /DEEPSEEK_API_KEY/);

  const degraded = buildDoctorReport({
    ...base(),
    provider: 'deepseek',
    descriptor: getProviderDescriptor('deepseek'),
    engine: undefined,
    credential: { configured: true, source: 'credentials' },
    lastFailure: { at: 990_000, provider: 'deepseek', message: 'HTTP 401' },
  });
  assert.equal(degraded.verdict, 'degraded');
  assert.equal(degraded.lastFailure.agoSeconds, 10);
  assert.match(degraded.hints.join('\n'), /HTTP 401/);

  const old = buildDoctorReport({
    ...base(),
    provider: 'deepseek',
    descriptor: getProviderDescriptor('deepseek'),
    engine: undefined,
    credential: { configured: true, source: 'env' },
    lastFailure: { at: 0, provider: 'deepseek', message: '旧错误' },
  });
  assert.equal(old.verdict, 'ok', '超过 10 分钟的旧失败不算当前问题');
  assert.equal(old.lastFailure, null);
});

test('doctor：凭据来源文案', () => {
  assert.equal(describeCredentialSource('credentials'), 'Harness 凭据服务');
  assert.equal(describeCredentialSource('env'), '环境变量');
  assert.equal(describeCredentialSource('none'), '未配置');
  assert.equal(describeCredentialSource('config'), '插件设置里手填的 Key');
});

test('doctor：deep 探活失败 → broken；通过不改变结论', () => {
  const failed = buildDoctorReport({
    ...base(),
    provider: 'deepseek',
    descriptor: getProviderDescriptor('deepseek'),
    engine: undefined,
    credential: { configured: true, source: 'credentials' },
    probe: { checked: true, ok: false, message: 'HTTP 401' },
  });
  assert.equal(failed.verdict, 'broken');
  assert.match(failed.hints.join('\n'), /探活失败/);

  const passed = buildDoctorReport({
    ...base(),
    provider: 'deepseek',
    descriptor: getProviderDescriptor('deepseek'),
    engine: undefined,
    credential: { configured: true, source: 'credentials' },
    probe: { checked: true, ok: true },
  });
  assert.equal(passed.verdict, 'ok');
  assert.equal(passed.probe.ok, true);
});

test('doctor：引擎未运行且前置条件缺失 → broken 并给出安装建议', () => {
  const report = buildDoctorReport(
    base({
      engine: { ...base().engine, running: false },
      setup: { pythonInstalled: false, pythonVersion: '', pipPackageInstalled: false, repoCloned: false },
      engineLog: ['Traceback ... ModuleNotFoundError: gsv_tts'],
    }),
  );
  assert.equal(report.verdict, 'broken');
  const hints = report.hints.join('\n');
  assert.match(hints, /Python/);
  assert.match(hints, /tts_setup_engine/);
  assert.deepEqual(report.engineLog, ['Traceback ... ModuleNotFoundError: gsv_tts']);
});

function installed(patch = {}) {
  return {
    status: { running: false, port: 9880 }, address: 'local', external: false, missingModels: [], voice: 'configured',
    writable: true, freeDiskMiB: 15000, gpus: [], finding: '', missingManifest: false, pythonVersion: '3.11.1',
    gitVersion: '2.44', repoCloned: true, pipPackageInstalled: true, locked: false, ...patch,
  };
}

test('硬件检测区分可用显存、总显存及无数据，不从显卡型号推断 CUDA 已在运行', () => {
  const gpus = parseAdapters('NVIDIA GeForce RTX 2080 Ti, 11264, 7800, 610.88\r\nGPU B, 8128, [N/A], 610.88\nNVIDIA-SMI has failed.');
  assert.deepEqual(gpus, [
    { name: 'NVIDIA GeForce RTX 2080 Ti', totalMiB: 11264, freeMiB: 7800, driver: '610.88' },
    { name: 'GPU B', totalMiB: 8128, freeMiB: null, driver: '610.88' },
  ]);
  assert.deepEqual(parseAdapters('No devices were found'), []);
  const local = diagnose(installed({ gpus, status: { running: true, diagnostics: { trial: 'passed', cudaAvailable: false } } }));
  assert.equal(local.state, 'attention');
  assert.match(local.checks.find(c => c.id === 'gpu').detail, /未启用 CUDA/);
});

test('安装向导区分系统工具、安装锁、缺模型、已装未启、端口冲突、试音和音色缺失', () => {
  const empty = { repoCloned: false, pipPackageInstalled: false };
  const running = { running: true };
  for (const [patch, next, canStart = false] of [
    [{ ...empty, pythonVersion: '', gitVersion: '' }, 'retry'],
    [{ ...empty, writable: false }, 'settings'],
    [{ ...empty, missingModels: ['s1v3.ckpt'] }, 'install'],
    [{ locked: true }, 'wait'],
    [{ missingModels: ['s1v3.ckpt'] }, 'models'],
    [{ missingManifest: true }, 'models'],
    [{ pythonVersion: '', gitVersion: '' }, 'start', true],
    [{ status: { running: false, unexpectedService: true } }, 'settings'],
    [{ status: running, voice: 'files' }, 'voices'],
    [{ status: running, voice: 'none' }, 'voices'],
    [{ status: { running: true, diagnostics: { trial: 'failed' } } }, 'test'],
  ]) {
    const report = diagnose(installed(patch));
    assert.equal(report.next, next);
    assert.equal(report.canStart, canStart);
  }
  const external = diagnose(installed({ ...empty, address: 'external', status: running, external: true }));
  assert.equal(external.state, 'ready');
  assert.equal(external.installed, false);
  assert.ok(!external.checks.some(c => ['engine', 'models', 'python', 'git'].includes(c.id)));
  const offline = diagnose(installed({ ...empty, address: 'external', external: true }));
  assert.equal(offline.next, 'settings');
  assert.equal(offline.state, 'blocked');
});

test('只读诊断通过工作台路由运行，不执行隔离环境脚本，不输出凭据、音频名称或原始日志', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-doctor-check-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const settings = snapshotConfig({ provider: 'gsv', installDir: root, deepseekApiKey: 'private-token',
    voices: [{ name: 'private-speaker', promptAudioPath: 'private.wav', speakerAudioPath: 'voice.wav', promptText: 'private-text' }] });
  const paths = enginePaths(root);
  const pkg = process.platform === 'win32' ? join(paths.venv, 'Lib', 'site-packages') : join(paths.venv, 'lib', 'python3.10', 'site-packages');
  await Promise.all([pkg, join(paths.python, '..'), paths.source, paths.models, join(paths.log, '..')].map(dir => mkdir(dir, { recursive: true })));
  for (const name of ['gsv_tts_lite-0.4.7+dsh.1', 'torch-2.10.0', 'uvicorn-0.41.0', 'fastapi-0.135.1']) {
    await mkdir(join(pkg, name + '.dist-info'));
  }
  await writeFile(paths.python, 'not a real interpreter');
  await writeFile(join(pkg, 'trap.pth'), 'import invalid_module_do_not_execute');
  await writeFile(join(paths.source, 'pyproject.toml'), 'name="gsv_tts_lite"');
  await writeFile(join(paths.models, 's1v3.ckpt'), 'sample');
  await writeFile(join(paths.models, 's2Gv2ProPlus.pth'), '');
  await writeFile(paths.log, 'Authorization: Bearer private-token\nCUDA out of memory: private-text');
  const routes = new Map();
  const engine = { async status() { return { running: false, port: 9880 }; } };
  registerPlaybackRoutes({ effect() {}, on() {}, connection: { fetch: { register(r) { routes.set(r.path, r); } } } },
    { config: () => settings, engine });
  const path = '/api/dsh-gsv-tts/engine/diagnostics';
  const route = routes.get(path);
  assert.deepEqual(route.methods, ['GET']);
  const call = () => route.fetch(new Request('http://localhost' + path));
  const pending = call();
  assert.equal((await call()).status, 429);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  const result = await response.json();
  assert.equal(result.installed, true);
  assert.equal(result.next, 'models');
  assert.deepEqual(result.missingModels, ['s2Gv2ProPlus.pth']);
  assert.ok(result.hardware.memoryMiB > 0);
  assert.equal(result.hardware.cudaVersion, '');
  assert.match(result.checks.find(c => c.id === 'recent').detail, /显存不足/);
  assert.equal(result.checks.find(c => c.id === 'voice').status, 'warn');
  assert.doesNotMatch(JSON.stringify(result), /private|Bearer|voice\.wav/);
  await assert.rejects(access(join(paths.root, '.setup-lock')), { code: 'ENOENT' });
  const report = buildDoctorReport(base({ engine: { ...base().engine, diagnosis: result } }));
  assert.equal(report.verdict, 'broken');
  assert.match(report.hints.join(' '), /s2Gv2ProPlus\.pth/);
  await assert.rejects(engineDiagnostics(settings, engine, AbortSignal.abort()), /aborted/i);
});

test('错误按类别给出修复建议，不回显服务返回内容或用户文本', () => {
  assert.match(explainFailure('GPU CUDA out of memory'), /显存/);
  assert.match(explainFailure('ModuleNotFoundError: private_module'), /依赖/);
  assert.doesNotMatch(explainFailure('error 401 Authorization: Bearer private-token'), /private/);
  assert.equal(explainFailure('private-text'), '');
});

test('安装失败定位到工具、网络、存储或版本，隐藏命令行、代理凭据和完整日志', () => {
  const hint = stderr => installationHint('安装隔离环境及依赖', { message: 'pip install https://secret@proxy', stderr });
  assert.match(hint('No matching distribution found'), /Python/);
  assert.match(hint('SSL certificate problem'), /证书/);
  assert.match(hint('failed to connect'), /PyPI/);
  assert.match(hint('ENOSPC'), /空间/);
  assert.match(hint('No module named venv'), /venv/);
  assert.doesNotMatch(hint('secret'), /secret/);
});

test('安装向导拒绝外部服务地址，端口已有其他服务时不再启动托管进程', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-doctor-install-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const config = { installDir: join(root, 'not-created'), apiUrl: 'https://token:secret@example.org/?key=private' };
  const engine = new EngineManager(() => config);
  t.after(() => engine.dispose());
  const setup = new EngineSetup(() => config, engine);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('Another HTTP service'));
  const external = await setup.setup(config, t.signal);
  assert.equal(external.success, false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(external), /token|secret|private/);
  config.apiUrl = 'http://127.0.0.1:9880';
  const busy = await setup.setup(config, t.signal);
  assert.equal(busy.success, false);
  assert.match(busy.message, /端口/);
  assert.equal((await engine.start(config, t.signal)).unexpectedService, true);
  await assert.rejects(access(config.installDir), { code: 'ENOENT' });
});
