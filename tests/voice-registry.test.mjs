// 音色注册表核心单测（3.0.0 契约 G）：
// 清单校验 / 信任边界（bundled+trusted 免确认，远端必确认且不下载）/ 两阶段 / 原子写 /
// 卸载护栏（user 拒删、defaultVoice 清理、路径限定）/ 大小与后缀白名单
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { copyFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateManifest, VoiceRegistryManager, fetchRetry, MAX_FILE_BYTES, MAX_MANIFEST_BYTES } from '../lib/voice-registry.js';
import { AudioStore } from '../lib/audio-store.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { VoiceManager } from '../lib/voice-manager.js';
import { mergeVoiceManifests } from '../scripts/merge-voices.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const speakerData = Buffer.from('fake-speaker-wav-bytes-0123456789');
const promptData = Buffer.from('fake-prompt-ogg-bytes-0123456789');

const makePkg = (over = {}) => ({
  id: 'test-voice',
  name: 'Test Voice',
  author: 'tester',
  license: 'MIT',
  speaker: 'https://example.com/s.wav',
  prompt: 'https://example.com/p.ogg',
  promptText: 'hello',
  sizeBytes: speakerData.length + promptData.length,
  sha256: { speaker: sha(speakerData), prompt: sha(promptData) },
  trusted: true,
  ...over,
});

const makeManifest = (voices, over = {}) => ({ schema: 1, version: '1.0.0', trusted: true, voices, ...over });

function oversizedResponse(limit) {
  const chunk = new Uint8Array(128 * 1024);
  const state = { pulled: 0, cancelled: false };
  const response = new Response(new ReadableStream({
    pull(controller) {
      state.pulled += chunk.length;
      if (state.pulled > limit * 2) controller.close();
      else controller.enqueue(chunk);
    },
    cancel() { state.cancelled = true; },
  }));
  return { response, state };
}

function makeBaseConfig(installDir) {
  return {
    provider: 'gsv',
    apiUrl: 'http://localhost:9880',
    voices: [],
    defaultVoice: '',
    autoPlay: false,
    interruptOnNew: true,
    timeout: 30000,
    installDir,
    voiceRegistryUrl: '',
  };
}

function makeManager({ config, fetchers, writeLog }) {
  return new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async (patch) => { writeLog.push(patch); Object.assign(config, patch); },
    fetchers,
  });
}

async function listedRevision(manager, id) {
  const entry = (await manager.list()).voices.find(voice => voice.id === id);
  assert.ok(entry, '清单中缺少测试音色 ' + id);
  return entry.revision;
}

async function installPinned(manager, id, confirm = false) {
  return manager.install(id, confirm, await listedRevision(manager, id));
}

let tmpRoot;
function freshInstallDir() {
  if (!tmpRoot) {
    tmpRoot = join(tmpdir(), 'dsh-gsv-registry-test-' + Math.random().toString(36).slice(2));
    mkdirSync(tmpRoot, { recursive: true });
  }
  return join(tmpRoot, 'install-' + Math.random().toString(36).slice(2));
}

test.after(() => {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
});

// ─── 清单校验 ───
test('validateManifest：合法清单通过', () => {
  const m = makeManifest([makePkg()]);
  assert.equal(validateManifest(m).schema, 1);
});

test('validateManifest：id 白名单（斜杠/大写/空）拒绝', () => {
  for (const bad of ['../evil', 'a/b', 'HasUpper', 'a b', '']) {
    assert.throws(() => validateManifest(makeManifest([makePkg({ id: bad })])), new RegExp('id'));
  }
});

test('validateManifest：id/name 唯一性', () => {
  assert.throws(() => validateManifest(makeManifest([makePkg(), makePkg()])), /id 重复/);
  assert.throws(
    () => validateManifest(makeManifest([makePkg({ id: 'a' }), makePkg({ id: 'b', name: 'Test Voice' })])),
    /name 重复/,
  );
});

test('validateManifest：非 https 直链 / 非法 sha256 拒绝', () => {
  assert.throws(() => validateManifest(makeManifest([makePkg({ speaker: 'http://x.com/s.wav' })])), /https/);
  assert.throws(() => validateManifest(makeManifest([makePkg({ prompt: 'ftp://x' })])), /https/);
  assert.throws(() => validateManifest(makeManifest([makePkg({ sha256: { speaker: 'xyz', prompt: sha(promptData) } })])), /sha256/);
  assert.throws(() => validateManifest(makeManifest([makePkg({ sha256: { speaker: sha(speakerData), prompt: 'nope' } })])), /sha256/);
});

test('validateManifest：trusted 必须是布尔值', () => {
  assert.throws(() => validateManifest(makeManifest([makePkg({ trusted: 'yes' })])), /trusted 必须为布尔值/u);
});

// ─── 信任边界 ───
test('信任：远端清单（即使自报 trusted:true）阶段1 必返回 needsConfirm 且不下载', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json'; // 安装/卸载只认配置源
  let binaryCalls = 0;
  const mgr = makeManager({
    config,
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg()], { trusted: true })),
      fetchBinary: async () => { binaryCalls++; return speakerData; },
    },
    writeLog: [],
  });
  const r = await installPinned(mgr, 'test-voice', false);
  assert.equal(r.ok, false);
  assert.equal(r.needsConfirm, true);
  assert.equal(binaryCalls, 0, '信任边界外不得下载任何字节');
  assert.deepEqual(config.voices, []);
});

test('信任：远端清单 confirm 后完成安装并写回 id/source', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json';
  const writeLog = [];
  const mgr = makeManager({
    config,
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg()])),
      fetchBinary: async (url) => (url.endsWith('s.wav') ? speakerData : promptData),
    },
    writeLog,
  });
  const r = await installPinned(mgr, 'test-voice', true);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.voice.id, 'test-voice');
  assert.equal(r.voice.source, 'registry');
  assert.equal(writeLog.length, 1);
  assert.equal(config.voices.length, 1);
  assert.equal(config.voices[0].source, 'registry');
  // 文件确实落盘
  assert.ok(existsSync(config.voices[0].speakerAudioPath), 'speaker 文件应存在');
  assert.ok(existsSync(config.voices[0].promptAudioPath), 'prompt 文件应存在');
  // VoiceManager 立即可用
  const vm = new VoiceManager(() => config);
  assert.equal(vm.get('Test Voice').name, 'Test Voice');
  assert.equal(vm.get('Test Voice').source, 'registry');
});

// Exercise the compiled registry against a disposable catalog. Neither the
// release archive nor the source zip needs to redistribute the speaker recordings.
async function registryFixture(local, manifest = makeManifest([makePkg()])) {
  const dir = freshInstallDir();
  const lib = join(dir, 'lib');
  const voices = join(dir, 'docs', 'voices');
  mkdirSync(lib, { recursive: true });
  mkdirSync(voices, { recursive: true });
  const fixture = join(lib, 'voice-registry.mjs');
  copyFileSync(new URL('../lib/voice-registry.js', import.meta.url), fixture);
  writeFileSync(join(dir, 'docs', 'voices.json'), JSON.stringify(manifest));
  if (local) {
    writeFileSync(join(voices, 's.wav'), speakerData);
    writeFileSync(join(voices, 'p.ogg'), promptData);
  }
  return import(pathToFileURL(fixture).href);
}

test('信任：随包清单缺少本地录音时按需获取并按清单校验，不重复确认', async () => {
  const { VoiceRegistryManager, resolveBundledFile } = await registryFixture(false);
  assert.equal(resolveBundledFile(makePkg().speaker), null);
  const config = makeBaseConfig(freshInstallDir());
  const calls = [];
  let corrupt = true;
  const mgr = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetchers: { fetchBinary: async url => {
      calls.push(url);
      return corrupt ? Buffer.from('corrupted') : url === makePkg().speaker ? speakerData : promptData;
    } },
  });
  const failed = await mgr.install('test-voice', false);
  assert.match(failed.message, /sha256/);
  assert.equal(config.voices.length, 0);
  corrupt = false;
  const r = await mgr.install('test-voice', false);
  assert.equal(r.needsConfirm, undefined);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(calls, [makePkg().speaker, makePkg().speaker, makePkg().prompt]);
  assert.equal(config.voices.length, 1);
});

test('信任：随包清单中未显式 trusted 的音色仍需确认', async () => {
  const { VoiceRegistryManager } = await registryFixture(false,
    makeManifest([makePkg({ trusted: false })]));
  const config = makeBaseConfig(freshInstallDir());
  let downloads = 0;
  const manager = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetchers: { fetchBinary: async url => { downloads++; return url === makePkg().prompt ? promptData : speakerData; } },
  });
  const refused = await installPinned(manager, 'test-voice', false);
  assert.equal(refused.needsConfirm, true);
  assert.equal(downloads, 0);
  assert.deepEqual(config.voices, []);
  const installed = await installPinned(manager, 'test-voice', true);
  assert.equal(installed.ok, true, installed.message);
  assert.equal(downloads, 2);
});

test('安装必须绑定清单 revision，确认后换包或省略版本都拒绝', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json';
  const speaker2 = Buffer.from('updated-speaker-bytes');
  const prompt2 = Buffer.from('updated-prompt-bytes');
  let version = 1;
  let downloads = 0;
  const manifest = () => makeManifest([makePkg({
    license: version === 1 ? 'CC-BY' : 'All rights reserved',
    sha256: version === 1
      ? { speaker: sha(speakerData), prompt: sha(promptData) }
      : { speaker: sha(speaker2), prompt: sha(prompt2) },
  })], { version: '1.0.' + version });
  const manager = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetchers: {
      fetchText: async () => JSON.stringify(manifest()),
      fetchBinary: async url => {
        downloads++;
        return url.endsWith('/s.wav')
          ? (version === 1 ? speakerData : speaker2)
          : (version === 1 ? promptData : prompt2);
      },
    },
  });
  const listed = (await manager.list()).voices.find(voice => voice.id === 'test-voice');
  assert.equal(listed.license, 'CC-BY');
  const first = await manager.install(listed.id, false, listed.revision);
  assert.equal(first.needsConfirm, true);
  assert.equal(downloads, 0);

  const omitted = await manager.install(listed.id, true);
  assert.equal(omitted.ok, false);
  assert.match(omitted.message, /revision|版本凭据/u);
  assert.equal(downloads, 0);
  assert.deepEqual(config.voices, []);

  version = 2;
  const changed = await manager.install(listed.id, true, listed.revision);
  assert.equal(changed.ok, false);
  assert.match(changed.message, /变化|刷新/u);
  assert.equal(downloads, 0);
  assert.deepEqual(config.voices, []);

  const fresh = (await manager.list()).voices.find(voice => voice.id === 'test-voice');
  assert.equal(fresh.license, 'All rights reserved');
  assert.notEqual(fresh.revision, listed.revision);
  const installed = await manager.install(fresh.id, true, fresh.revision);
  assert.equal(installed.ok, true, installed.message);
  assert.deepEqual(readFileSync(installed.voice.speakerAudioPath), speaker2);
  assert.deepEqual(readFileSync(installed.voice.promptAudioPath), prompt2);
  assert.equal(downloads, 2);
});

test('list：标注已安装状态，来源 bundled', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../docs/voices.json', import.meta.url), 'utf8'));
  const firstId = manifest.voices[0].id;
  const config = makeBaseConfig(freshInstallDir());
  config.voices = [{ name: 'x', speakerAudioPath: 'a', promptAudioPath: 'b', promptText: '', id: firstId, source: 'registry' }];
  const mgr = makeManager({ config, fetchers: {}, writeLog: [] });
  const r = await mgr.list();
  assert.equal(r.source, 'bundled');
  assert.equal(r.trusted, false, '清单收录本身不再授予整体信任');
  assert.ok(r.voices.length >= 1);
  const entry = r.voices.find((v) => v.id === firstId);
  assert.equal(entry.installed, true);
  assert.equal(entry.trusted, false, '授权未确认的随包音色不得免确认');
  assert.equal(r.voices.find((v) => v.id === 'voice-5cadda94').trusted, true);
});

// ─── 失败路径：不写配置、不落盘 ───
test('安装失败：sha256 不匹配 → 不写配置', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json';
  const writeLog = [];
  const mgr = makeManager({
    config,
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg()])),
      fetchBinary: async () => Buffer.from('tampered-bytes'),
    },
    writeLog,
  });
  const r = await installPinned(mgr, 'test-voice', true);
  assert.equal(r.ok, false);
  assert.match(r.message, /sha256/);
  assert.equal(writeLog.length, 0);
  assert.deepEqual(config.voices, []);
  assert.ok(!existsSync(join(config.installDir, 'voices', 'test-voice')), '校验失败不得落盘');
});

test('安装失败：文件超硬上限 → 拒绝', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json';
  const writeLog = [];
  const mgr = makeManager({
    config,
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg()])),
      fetchBinary: async () => Buffer.alloc(MAX_FILE_BYTES + 1),
    },
    writeLog,
  });
  const r = await installPinned(mgr, 'test-voice', true);
  assert.equal(r.ok, false);
  assert.match(r.message, /超限|上限/);
  assert.equal(writeLog.length, 0);
});

test('安装失败：后缀不在白名单 → 不下载', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/registry.json';
  let binaryCalls = 0;
  const mgr = makeManager({
    config,
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg({ speaker: 'https://example.com/s.exe' })])),
      fetchBinary: async () => { binaryCalls++; return speakerData; },
    },
    writeLog: [],
  });
  const r = await installPinned(mgr, 'test-voice', true);
  assert.equal(r.ok, false);
  assert.match(r.message, /后缀/);
  assert.equal(binaryCalls, 0);
});

// ─── 卸载 ───
test('无 Content-Length 的超大清单和音频在读到上限时取消下载', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/voices.json';
  const manifest = oversizedResponse(MAX_MANIFEST_BYTES);
  const audio = oversizedResponse(MAX_FILE_BYTES);
  let requestCount = 0;
  const manager = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async () => assert.fail('超限数据不应写入设置'),
    fetch: async url => {
      if (url === config.voiceRegistryUrl) {
        if (requestCount++ === 0) return manifest.response;
        return Response.json(makeManifest([makePkg()]));
      }
      assert.ok(url.endsWith('s.wav'));
      return audio.response;
    },
  });
  await assert.rejects(manager.list(), /清单超限/);
  const revision = await listedRevision(manager, 'test-voice');
  assert.match((await manager.install('test-voice', true, revision)).message, /speaker 文件超限/);
  for (const fixture of [manifest, audio]) assert.equal(fixture.state.cancelled, true);
  assert.ok(manifest.state.pulled < 2 * MAX_MANIFEST_BYTES);
  assert.ok(audio.state.pulled < 2 * MAX_FILE_BYTES);
  assert.deepEqual(readdirSync(join(config.installDir, 'voices')), []);
});

test('替换音色时设置保存失败，旧音色文件和引用仍可用', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voiceRegistryUrl = 'https://example.com/voices.json';
  let refuseWrite = false;
  const manager = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => {
      if (refuseWrite) throw new Error('settings write failed');
      Object.assign(config, patch);
    },
    fetch: async url => url === config.voiceRegistryUrl ? Response.json(makeManifest([makePkg()]))
      : new Response(url.endsWith('s.wav') ? speakerData : promptData),
  });
  const revision = await listedRevision(manager, 'test-voice');
  const first = await manager.install('test-voice', true, revision);
  assert.equal(first.ok, true, first.message);
  refuseWrite = true;
  assert.match((await manager.install('test-voice', true, revision)).message, /settings write failed/);
  assert.deepEqual(config.voices, [first.voice]);
  assert.deepEqual(readFileSync(first.voice.speakerAudioPath), speakerData);
  assert.deepEqual(readFileSync(first.voice.promptAudioPath), promptData);
  assert.equal(readdirSync(join(config.installDir, 'voices', 'test-voice')).length, 1);
});

test('卸载：source=user 拒绝删（即使 id 命中）', async () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voices = [{ name: 'my', speakerAudioPath: 'a', promptAudioPath: 'b', promptText: '', id: 'my-voice', source: 'user' }];
  const writeLog = [];
  const mgr = makeManager({ config, fetchers: {}, writeLog });
  const r = await mgr.remove('my-voice', true);
  assert.equal(r.ok, false);
  assert.match(r.message, /自定义/);
  assert.equal(writeLog.length, 0);
});

test('卸载：registry 音色按 id 删 + defaultVoice 一并清空 + deleteFiles 可控', async () => {
  const config = makeBaseConfig(freshInstallDir());
  const voiceDir = join(config.installDir, 'voices', 'test-voice');
  mkdirSync(voiceDir, { recursive: true });
  config.voices = [
    { name: 'Test Voice', speakerAudioPath: join(voiceDir, 'speaker.wav'), promptAudioPath: join(voiceDir, 'prompt.ogg'), promptText: '', id: 'test-voice', source: 'registry' },
    { name: 'keep', speakerAudioPath: 'k', promptAudioPath: 'k', promptText: '', id: '', source: 'user' },
  ];
  config.defaultVoice = 'Test Voice';
  config.voiceByProvider = { gsv: 'Test Voice', edge: 'en-US-JennyNeural' };
  const writeLog = [];
  const mgr = makeManager({ config, fetchers: {}, writeLog });

  // deleteFiles=false：保留文件
  let r = await mgr.remove('test-voice', false);
  assert.equal(r.ok, true);
  assert.ok(existsSync(voiceDir), 'deleteFiles=false 应保留文件');
  assert.equal(config.defaultVoice, '', 'defaultVoice 应清空');
  assert.deepEqual(config.voiceByProvider, { gsv: '', edge: 'en-US-JennyNeural' });
  assert.deepEqual(config.voices.map((v) => v.name), ['keep']);

  // 重新装回再删，deleteFiles=true：文件删除
  config.voices = [{ name: 'Test Voice', speakerAudioPath: join(voiceDir, 'speaker.wav'), promptAudioPath: join(voiceDir, 'prompt.ogg'), promptText: '', id: 'test-voice', source: 'registry' }];
  r = await mgr.remove('test-voice', true);
  assert.equal(r.ok, true);
  assert.ok(!existsSync(voiceDir), 'deleteFiles=true 应删除目录');
});

test('卸载：未知 id 返回 ok:false（不抛异常）', async () => {
  const config = makeBaseConfig(freshInstallDir());
  const mgr = makeManager({ config, fetchers: {}, writeLog: [] });
  const r = await mgr.remove('no-such-id', true);
  assert.equal(r.ok, false);
  assert.match(r.message, /未安装/);
});

test('fetchRetry：网络抖动重试后成功（换边缘节点自愈）', async () => {
  let calls = 0;
  const ok = { ok: true, text: async () => '{}', status: 200 };
  const impl = async () => {
    calls += 1;
    if (calls < 3) throw new Error('fetch failed');
    return ok;
  };
  const resp = await fetchRetry(impl, 'https://x/y');
  assert.equal(calls, 3);
  assert.equal(resp.ok, true);
});

test('fetchRetry：连续失败抛回原错误；HTTP 4xx 不重试', async () => {
  let calls = 0;
  const failing = async () => { calls += 1; throw new Error('ECONNRESET'); };
  await assert.rejects(() => fetchRetry(failing, 'https://x/y', 3), /ECONNRESET/);
  assert.equal(calls, 3);
  let httpCalls = 0;
  const http404 = async () => { httpCalls += 1; return { ok: false, status: 404, text: async () => '' }; };
  const r = await fetchRetry(http404, 'https://x/y', 3);
  assert.equal(httpCalls, 1, 'HTTP 404 应立即返回不重试');
  assert.equal(r.ok, false);
});

test('resolveBundledFile：本地素材解析到包内文件，其他名称不匹配', async () => {
  const { resolveBundledFile } = await registryFixture(true);
  const p = resolveBundledFile(makePkg().speaker);
  assert.ok(p && existsSync(p));
  assert.equal(resolveBundledFile('https://example.com/nonexistent.mp3'), null);
});

test('包内素材离线安装不触发下载，保留两个预设文件', async () => {
  const { VoiceRegistryManager } = await registryFixture(true);
  const config = makeBaseConfig(freshInstallDir());
  const writeLog = [];
  let downloadCalls = 0;
  const mgr = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => { writeLog.push(patch); Object.assign(config, patch); },
    fetchers: { fetchBinary: async () => { downloadCalls++; throw Error('不应走网络下载'); } },
  });
  const r = await mgr.install('test-voice', false);
  assert.equal(r.ok, true, r.message);
  assert.equal(downloadCalls, 0);
  assert.equal(writeLog.length, 1);
  const voice = config.voices[0];
  assert.deepEqual(readFileSync(voice.speakerAudioPath), speakerData);
  assert.deepEqual(readFileSync(voice.promptAudioPath), promptData);
});

test('VoiceManager：显式查找不回落到默认音色', () => {
  const config = makeBaseConfig(freshInstallDir());
  config.voices = [
    { name: '默认', speakerAudioPath: 'a', promptAudioPath: 'b', promptText: '' },
    { name: '其他', speakerAudioPath: 'c', promptAudioPath: 'd', promptText: '' },
  ];
  config.defaultVoice = '默认';
  const vm = new VoiceManager(() => config);
  assert.equal(vm.get().name, '默认');
  assert.equal(vm.get('不存在的音色').name, '默认');
  assert.equal(vm.find('不存在的音色'), undefined);
  assert.equal(vm.find('其他').name, '其他');
});

test('同步清单：只保留未改动音色的 trusted 标记', () => {
  const current = makeManifest([
    makePkg({ id: 'voice-a', name: 'A' }),
    makePkg({ id: 'voice-b', name: 'B' }),
    makePkg({ id: 'voice-c', name: 'C' }),
  ]);
  const remote = makeManifest([
    makePkg({ id: 'voice-a', name: 'A' }),
    makePkg({ id: 'voice-b', name: 'B', speaker: 'https://example.com/changed.wav' }),
    makePkg({ id: 'voice-d', name: 'D' }),
  ]);
  const { manifest, added, removed } = mergeVoiceManifests(current, remote);
  const byId = new Map(manifest.voices.map((voice) => [voice.id, voice]));
  assert.equal(byId.get('voice-a').trusted, true, '未改动条目保留审核结果');
  assert.equal(byId.get('voice-b').trusted, false, '内容改动后必须重新审核');
  assert.equal(byId.get('voice-d').trusted, false, '远端新增条目不得自动可信');
  assert.equal(byId.has('voice-c'), false, '远端移除的条目不再随包提供');
  assert.equal(added, 1);
  assert.equal(removed, 1);
  assert.equal(manifest.trusted, undefined, '远端清单级 trusted 不得进入随包清单');
});

test('同源且哈希一致时只下载一次，仍保留两个独立文件', async () => {
  const pkg = makePkg({ prompt: makePkg().speaker, sha256: { speaker: sha(speakerData), prompt: sha(speakerData) } });
  const { VoiceRegistryManager } = await registryFixture(false, makeManifest([pkg]));
  const config = { ...makeBaseConfig(freshInstallDir()), voiceRegistryUrl: 'https://example.com/404.json' };
  const calls = [];
  const registry = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetchers: {
      fetchText: async () => assert.fail('随包音色安装不需要远端清单'),
      fetchBinary: async url => { calls.push(url); return speakerData; },
    },
  });
  const result = await registry.install(pkg.id, false);
  assert.ok(result.ok, result.message);
  assert.deepEqual(calls, [pkg.speaker]);
  assert.deepEqual(readFileSync(result.voice.promptAudioPath), speakerData);
  writeFileSync(result.voice.speakerAudioPath, 'changed');
  assert.deepEqual(readFileSync(result.voice.promptAudioPath), speakerData);
});

test('同源不同哈希不跳过提示音校验', async () => {
  const pkg = makePkg({ prompt: makePkg().speaker });
  const { VoiceRegistryManager } = await registryFixture(false, makeManifest([pkg]));
  const config = makeBaseConfig(freshInstallDir());
  const registry = new VoiceRegistryManager({
    getConfig: () => config, writeConfig: async () => assert.fail('校验失败不应写入设置'),
    fetchers: { fetchBinary: async () => speakerData },
  });
  assert.match((await registry.install(pkg.id, false)).message, /sha256/);
});

test('网关临时出错后重试', async () => {
  let calls = 0;
  const response = await fetchRetry(async () => new Response('', { status: ++calls === 1 ? 503 : 200 }), 'https://example.com');
  assert.equal(calls, 2);
  assert.equal(response.status, 200);
});

test('过期镜像不能覆盖新版随包音色清单', () => {
  const old = makeManifest([makePkg()], { version: '1.0.5' });
  const recent = makeManifest([makePkg()], { version: '1.0.10' });
  assert.throws(() => mergeVoiceManifests(recent, old), /回退/);
  assert.equal(mergeVoiceManifests(old, recent).manifest.version, '1.0.10');
});

test('接收文件中途超时，重新下载时丢弃部分数据并从头计算哈希', async () => {
  const pkg = makePkg({ prompt: makePkg().speaker, sha256: { speaker: sha(speakerData), prompt: sha(speakerData) } });
  const { VoiceRegistryManager } = await registryFixture(false, makeManifest([pkg]));
  const config = makeBaseConfig(freshInstallDir());
  let attempts = 0;
  const registry = new VoiceRegistryManager({
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetch: async () => ++attempts === 1 ? new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array([1, 2, 3])); },
      pull(c) { c.error(new DOMException('timed out', 'TimeoutError')); },
    })) : new Response(speakerData),
  });
  const result = await registry.install(pkg.id, false);
  assert.ok(result.ok, result.message);
  assert.equal(attempts, 2);
  assert.deepEqual(readFileSync(result.voice.promptAudioPath), speakerData);
});

function marketRoutes(registry, audio) {
  const routes = new Map();
  registerPlaybackRoutes({
    effect() {}, on() {}, connection: { fetch: { register(route) { routes.set(route.path, route); } } },
  }, { registry, audio });
  return (path, body, signal) => {
    const url = '/api/dsh-gsv-tts/registry/' + path;
    return routes.get(url).fetch(new Request('http://127.0.0.1' + url, {
      method: 'POST', body: JSON.stringify(body), signal, headers: { 'content-type': 'application/json' },
    }));
  };
}

test('市场原音不依赖语音引擎。只用清单地址，绑定音频与许可，缓存命中仍需确认，安装复核并复用下载', async t => {
  const config = { ...makeBaseConfig(freshInstallDir()), provider: 'edge', defaultVoice: 'zh-CN-XiaoxiaoNeural',
    voiceRegistryUrl: 'https://example.com/registry.json' };
  const audio = new AudioStore(undefined, 'sample', freshInstallDir());
  t.after(() => audio.dispose());
  const urls = [], writes = [];
  const pkg = makePkg({ speaker: 'https://example.com/test.m4a', prompt: 'https://example.com/test.m4a',
    sha256: { speaker: sha(speakerData), prompt: sha(speakerData) } });
  const registry = new VoiceRegistryManager({
    audio, getConfig: () => config, writeConfig: async patch => { writes.push(patch); Object.assign(config, patch); },
    fetch: async url => {
      urls.push(url);
      return url === config.voiceRegistryUrl ? Response.json(makeManifest([pkg])) : new Response(speakerData);
    },
  });
  const post = marketRoutes(registry, audio);
  assert.equal((await (await post('list', { bundledOnly: true })).json()).source, 'bundled');
  assert.deepEqual(urls, []);
  const listing = await (await post('list', {})).json();
  const { id, trusted, revision } = listing.voices.find(v => v.id === pkg.id);
  assert.equal(trusted, false);
  const form = { id, revision, speaker: 'https://other.example.com/unlisted.mp3', confirm: true };
  assert.equal((await post('sample', { id })).status, 400);
  assert.match((await (await post('sample', { id, revision, confirm: 'true' })).json()).message, /确认/);
  const missingRevision = await (await post('install', { id, confirm: true })).json();
  assert.equal(missingRevision.ok, false);
  assert.match(missingRevision.message, /revision|版本凭据/u);
  assert.equal((await post('install', { id, confirm: true, revision: 'stale' })).status, 400);
  pkg.license = 'new';
  assert.match((await (await post('sample', form)).json()).message, /变化/);
  assert.match((await (await post('install', form)).json()).message, /变化/);
  assert.ok(urls.every(url => url === config.voiceRegistryUrl));
  pkg.license = 'MIT';
  const first = await (await post('sample', form)).json();
  assert.match(first.audioUrl, /market_[0-9a-f]{64}\.m4a/);
  const sample = audio.serve(new Request(new URL(first.audioUrl, 'http://127.0.0.1'), { headers: { range: 'bytes=0-3' } }));
  assert.equal(sample.status, 206);
  assert.equal(sample.headers.get('content-type'), 'audio/mp4');
  assert.deepEqual(Buffer.from(await sample.arrayBuffer()), speakerData.subarray(0, 4));
  assert.match((await (await post('sample', { id, revision })).json()).message, /确认/);
  assert.deepEqual(await (await post('sample', form)).json(), first);
  assert.deepEqual(writes, []);
  const installed = await (await post('install', form)).json();
  assert.equal(installed.ok, true);
  assert.deepEqual(installed.voices, config.voices);
  assert.deepEqual(urls.filter(url => url !== config.voiceRegistryUrl), [pkg.speaker]);
  assert.equal(config.provider, 'edge');
  assert.equal(config.defaultVoice, 'zh-CN-XiaoxiaoNeural');
  assert.equal(writes.length, 1);
  assert.deepEqual(readFileSync(config.voices[0].speakerAudioPath), speakerData);
  // A fresh audio cache must still play the installed speaker without fetching the audio again.
  const coldAudio = new AudioStore(undefined, 'new-session', freshInstallDir());
  t.after(() => coldAudio.dispose());
  const coldRegistry = new VoiceRegistryManager({ audio:coldAudio, getConfig:()=>config,
    writeConfig:async()=>assert.fail(), fetch: async url => {
      assert.equal(url,config.voiceRegistryUrl);
      return Response.json(makeManifest([pkg]));
    } });
  assert.ok((await coldRegistry.sample(id,revision,true,new AbortController().signal)).audioUrl);
  const removal = await (await post('remove', { id })).json();
  assert.equal(removal.ok, true);
  assert.deepEqual(removal.voices, []);
});

test('市场更新录音后，原音试听忽略旧安装文件并下载新版；损坏的试听缓存会重新获取', async t => {
  const { VoiceRegistryManager } = await registryFixture(false, makeManifest([]));
  const config = { ...makeBaseConfig(freshInstallDir()), voiceRegistryUrl: 'https://example.com/registry.json' };
  const audio = new AudioStore(undefined, 'preview-update', freshInstallDir());
  t.after(() => audio.dispose());
  const speaker2 = Buffer.from('new-market-speaker-bytes');
  const prompt2 = Buffer.from('new-market-prompt-bytes');
  let version = 1;
  let downloads = 0;
  const manager = new VoiceRegistryManager({
    audio,
    getConfig: () => config,
    writeConfig: async patch => Object.assign(config, patch),
    fetchers: {
      fetchText: async () => JSON.stringify(makeManifest([makePkg({
        sha256: version === 1
          ? { speaker: sha(speakerData), prompt: sha(promptData) }
          : { speaker: sha(speaker2), prompt: sha(prompt2) },
      })], { version: '1.0.' + version })),
      fetchBinary: async url => {
        downloads++;
        return url.endsWith('/s.wav')
          ? (version === 1 ? speakerData : speaker2)
          : (version === 1 ? promptData : prompt2);
      },
    },
  });
  const first = (await manager.list()).voices[0];
  const installed = await manager.install(first.id, true, first.revision);
  assert.equal(installed.ok, true, installed.message);
  assert.equal(downloads, 2);
  const oldSpeakerPath = installed.voice.speakerAudioPath;

  version = 2;
  const updated = (await manager.list()).voices[0];
  assert.notEqual(updated.revision, first.revision);
  const sampled = await manager.sample(updated.id, updated.revision, true, new AbortController().signal);
  const filename = new URL(sampled.audioUrl, 'http://127.0.0.1').searchParams.get('file');
  assert.deepEqual(readFileSync(join(audio.directory, filename)), speaker2);
  assert.equal(downloads, 3, '只应重新下载更新后的参考录音');
  assert.deepEqual(readFileSync(oldSpeakerPath), speakerData, '旧安装版本应保持不变');

  writeFileSync(join(audio.directory, filename), promptData);
  const repaired = await manager.sample(updated.id, updated.revision, true, new AbortController().signal);
  assert.equal(repaired.audioUrl, sampled.audioUrl);
  assert.equal(downloads, 4);
  assert.deepEqual(readFileSync(join(audio.directory, filename)), speaker2);
});

test('随包可信原音支持离线试听，缓存被替换则阻止安装，拒绝覆盖自建同名预设', async t => {
  const { VoiceRegistryManager } = await registryFixture(true);
  const config = makeBaseConfig(freshInstallDir());
  const audio = new AudioStore(undefined, '', freshInstallDir());
  t.after(() => audio.dispose());
  const registry = new VoiceRegistryManager({ audio, getConfig: () => config,
    writeConfig: async () => assert.fail(), fetch: async () => assert.fail() });
  const { id, revision } = (await registry.list()).voices[0];
  const sampled = await registry.sample(id, revision, false, new AbortController().signal);
  const filename = new URL(sampled.audioUrl, 'http://127.0.0.1').searchParams.get('file');
  assert.deepEqual(readFileSync(join(audio.directory, filename)), speakerData);
  writeFileSync(join(audio.directory, filename), promptData);
  assert.match((await registry.install(id, false)).message, /sha256/);
  config.voices.push({ name: 'Test Voice', source: 'user' });
  assert.match((await registry.install(id, false)).message, /同名/);
  assert.equal(config.voices.length, 1);
});

test('原音下载取消或哈希不符时不发布缓存，取消后不重试且队列可继续使用', async t => {
  const { VoiceRegistryManager } = await registryFixture(false);
  const config = makeBaseConfig(freshInstallDir());
  const audio = new AudioStore(undefined, '', freshInstallDir());
  t.after(() => audio.dispose());
  const started = Promise.withResolvers();
  let calls = 0;
  const registry = new VoiceRegistryManager({
    audio, getConfig: () => config, writeConfig: async () => assert.fail(),
    fetch: async (_url, opts) => {
      calls++;
      if (calls === 1) return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
        started.resolve();
      });
      return new Response(calls === 2 ? promptData : speakerData);
    },
  });
  const { id, revision } = (await registry.list()).voices[0];
  const abort = new AbortController();
  const request = registry.sample(id, revision, false, abort.signal);
  await started.promise;
  abort.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(calls, 1);
  const signal = new AbortController().signal;
  await assert.rejects(registry.sample(id, revision, false, signal), /sha256/);
  assert.deepEqual(readdirSync(audio.directory), []);
  assert.ok((await registry.sample(id, revision, false, signal)).audioUrl);
  assert.equal(calls, 3);
});

test('只有内置的已知公开录音在连接失败时改用镜像，摘要不符和资源缺失直接停止', async t => {
  const url = 'https://raw.githubusercontent.com/TaoruiLiu19/gsv-market/main/voices/cn-yujie.mp3';
  const cdn = 'https://cdn.jsdelivr.net/gh/TaoruiLiu19/gsv-market@main/voices/cn-yujie.mp3';
  const pkg = makePkg({ speaker:url, prompt:url, sha256:{ speaker:sha(speakerData), prompt:sha(speakerData) } });
  const fixture = await registryFixture(false, makeManifest([pkg]));
  const audio = new AudioStore(undefined, '', freshInstallDir());
  t.after(() => audio.dispose());
  const config = makeBaseConfig(freshInstallDir());
  const requests = [];
  let mode = 'digest';
  const registry = new fixture.VoiceRegistryManager({ audio, getConfig: () => config, writeConfig:async()=>assert.fail(),
    fetch: async (address, opts) => {
      requests.push(address);
      if (mode === 'dual' && address === cdn) throw new DOMException('timeout','TimeoutError');
      if (address.startsWith('https://api.github.com/')) assert.equal(opts.headers.Accept, 'application/vnd.github.raw+json');
      if (mode === 'digest') return new Response(promptData);
      if (mode === 'missing') return new Response('', {status:404});
      if (address === url) throw new TypeError('fetch failed');
      return new Response(speakerData);
    } });
  const info = (await registry.list()).voices[0];
  assert.deepEqual(info.mirrors, ['cdn.jsdelivr.net', 'api.github.com']);
  const sample = () => registry.sample(pkg.id, info.revision, false, new AbortController().signal);
  await assert.rejects(sample(), /sha256/);
  mode = 'missing';
  await assert.rejects(sample(), /HTTP 404/);
  mode = 'timeout';
  assert.match((await sample()).audioUrl,/market_/);
  assert.deepEqual(requests, [url, url, url, cdn]);
  rmSync(join(audio.directory,readdirSync(audio.directory)[0]));
  mode = 'dual';
  assert.match((await sample()).audioUrl,/market_/);
  assert.deepEqual(requests.slice(-3), [url, cdn,
    'https://api.github.com/repos/TaoruiLiu19/gsv-market/contents/voices/cn-yujie.mp3?ref=main']);
  const remote = new VoiceRegistryManager({ getConfig: () => config, writeConfig:async()=>assert.fail(),
    fetchers: { fetchText: async () => JSON.stringify(makeManifest([{ ...pkg, mirrors:['untrusted.example'] }])) } });
  const remoteInfo = (await remote.list('https://example.com/list')).voices.find(v=>v.id===pkg.id);
  assert.deepEqual(remoteInfo.mirrors, []);
  assert.equal(remoteInfo.trusted,false);
});
