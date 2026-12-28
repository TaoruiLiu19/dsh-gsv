import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, glob, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { epub3Fixture, epubTestPng, zipFixture } from './fixtures/epub.mjs';
import { seedLongWavBook } from './fixtures/long-wav.mjs';

const entry = process.env.DSH_GSV_TEST_HARNESS;
const tarball = process.env.DSH_GSV_TEST_TARBALL;
// A cold profile can spend longer resolving and loading the host's own dependency graph.
const startupMs = Math.min(180000, Math.max(1000, Number(process.env.DSH_GSV_TEST_HOST_START_MS) || 40000));
const liveConfigPath = process.env.DSH_GSV_TEST_LIVE_LOCAL_CONFIG;
const liveSceneBenchmark = process.env.DSH_GSV_TEST_SCENE_BENCHMARK === '1';
const liveRecovery = process.env.DSH_GSV_TEST_LIVE_RECOVERY === '1';
const longAttachmentMode = process.env.DSH_GSV_TEST_LONG_ATTACHMENT;
const accountAuthEntry = process.env.DSH_GSV_TEST_ACCOUNT_AUTH;
const api = '/api/dsh-gsv-tts';

async function localServer(handler) {
  const server = createServer(handler);
  server.listen({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  return server;
}

test('真实 DSH Web 验证小说工具调用、续章、认证音频路由与本地有声书',
  { skip: !entry, timeout: (liveConfigPath ? 360_000 : tarball ? 240_000 : 75_000) + 2 * Math.max(0, startupMs - 40000) }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-gsv-host-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 2 }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/_KEY$|_TOKEN$|^DSH_HOME$/i.test(key)) delete env[key];
  env.DSH_HOME = join(root, 'home');
  if (tarball) {
    const install = promisify(execFile);
    try {
      await install(process.execPath, [resolve(entry), 'plugin', '--profile', 'web', 'add', resolve(tarball)],
        { cwd: root, env, timeout: 180_000, maxBuffer: 1024 * 1024, windowsHide: true });
    } catch (error) {
      throw new Error(`DSH package install failed: ${error.stdout}\n${error.stderr}`, { cause: error });
    }
  }
  const upstreamClosed = Promise.withResolvers();
  const firstNarrationStarted = Promise.withResolvers();
  const firstNarrationAllowed = Promise.withResolvers();
  const longChapterStarted = Promise.withResolvers();
  let holdLongChapter = false;
  const providerRequests = new Map();
  const deepseekAuthHeaders = [];
  const narrationVoices = new Map();
  const warmupRequests = [];
  const customRequests = [];
  let customCatalogueRequests = 0;
  const customVoices = {
    'fixture-a': await readFile(new URL('../docs/images/welcome-zh-cn.mp3', import.meta.url)),
    'fixture-b': await readFile(new URL('../docs/images/novel-three-voices.mp3', import.meta.url)),
  };
  const provider = await localServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/audio/voices') {
      customCatalogueRequests++;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ voices: ['zm_yunxi', { id: 'zf_xiaoxiao', name: '晓晓' }] }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (req.url === '/v1/audio/speech') {
      customRequests.push(input);
      const fixture = { zm_yunxi: 'fixture-a', zf_xiaoxiao: 'fixture-b' }[input.voice] ?? input.voice;
      const bytes = customVoices[fixture];
      if (!bytes || input.response_format !== 'mp3') { res.writeHead(400).end(); return; }
      res.setHeader('Content-Type', input.voice === 'fixture-a' ? 'audio/mpeg' : 'application/octet-stream');
      res.write(bytes.subarray(0, 701));
      res.end(bytes.subarray(701));
      return;
    }
    if (req.url === '/warmup') {
      warmupRequests.push(input);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/v1/tools/tts') {
      deepseekAuthHeaders.push(req.headers['x-dsh-auth-token'] ?? req.headers.authorization);
      if (accountAuthEntry && req.headers['x-dsh-auth-token'] !== 'test-account-only') {
        res.writeHead(401).end();
        return;
      }
    }
    const { text, voice_id: voice } = input;
    providerRequests.set(text, (providerRequests.get(text) ?? 0) + 1);
    if (text?.startsWith('novel fixture')) narrationVoices.set(text, voice);
    if (text === 'novel fixture one') {
      firstNarrationStarted.resolve();
      await firstNarrationAllowed.promise;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    if (/航标记录|港口航标/u.test(text ?? '')) {
      if (holdLongChapter && /^第 2 章 航标记录/u.test(text)) {
        longChapterStarted.resolve();
        await once(res, 'close');
      } else res.end(Buffer.alloc(12000, 1));
      return;
    }
    if (text === 'novel fixture three') { res.end(Buffer.from([5, 6, 7, 8])); return; }
    if (text === '模拟静音台词。') {
      const silent = providerRequests.get(text) === 1;
      res.end(Buffer.alloc(9600, silent ? 0 : 1));
      return;
    }
    res.write(Buffer.from([1, 2]));
    if (text === 'cancel fixture') {
      res.once('close', () => upstreamClosed.resolve());
      return;
    }
    res.end(Buffer.from([3, 4]));
  });
  const reservation = await localServer();
  const port = reservation.address().port;
  await new Promise(done => reservation.close(done));
  const origin = `http://127.0.0.1:${port}`;
  const patch = join(root, 'tts.patch.yml');
  const eventFixture = join(root, 'speech-events.mjs');
  await writeFile(eventFixture, `
    export const inject = ['connection', 'agents'];
    export function apply(ctx) {
      // Both 0.2 and 0.3 can open a live session through agents. The 0.3
      // session store no longer creates sessions. Keep the handle alive for
      // every frame and the subsequent poll, without sending a model request.
      let handle;
      ctx.effect(() => async () => (await handle)?.dispose());
      ctx.connection.fetch.register({ path: '/api/gsv-test/assistant', methods: ['POST'], requestBody: 'buffered',
        async fetch(request) {
          const frame = await request.json();
          handle ??= ctx.agents.create({
            sessionId: 'speech-fixture', meta: { cwd: process.cwd() },
            agentOptions: { provider: 'narration-fixture', model: 'narration-fixture' },
          });
          ctx.emit('agent/assistant-stream', { agent: (await handle).agent, frame });
          return Response.json({ ok: true });
        }
      });
    }
  `);
  const config = { provider: 'deepseek', defaultVoice: 'stella', deepseekApiKey: accountAuthEntry ? '' : 'fake-key-for-isolated-test',
    autoPlay: true, liveReply: true,
    apiUrl: 'http://127.0.0.1:' + provider.address().port,
    customBaseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', customFormat: 'mp3',
    voices: ['test-gsv-a', 'test-gsv-b'].map(name => ({ name, speakerAudioPath: name + '.wav',
      promptAudioPath: name + '.wav', promptText: name })) };
  const events = { id: 'speech-events', name: eventFixture.replaceAll('\\', '/') };
  // Keep all fixture plugins outside the project package. DSH 0.2.2 can
  // otherwise resolve this agent as a second copy of the installed client.
  const agentFixture = join(root, 'narration-agent.mjs');
  await copyFile(new URL('./fixtures/narration-agent.mjs', import.meta.url), agentFixture);
  const narrationAgent = { id: 'narration-fixture', name: agentFixture.replaceAll('\\', '/') };
  const fixtures = [events, narrationAgent];
  if (accountAuthEntry) {
    const accountFixture = join(root, 'account-fixture.mjs');
    env.DSH_GSV_ACCOUNT_ORIGIN = `http://127.0.0.1:${provider.address().port}`;
    await writeFile(accountFixture, `
      import { DeepSeekAuth } from ${JSON.stringify(pathToFileURL(resolve(accountAuthEntry)).href)};
      export function apply(ctx) {
        if (!ctx.get('deepseekAuth')) new DeepSeekAuth(ctx);
        const revoked = new AbortController();
        ctx.reflect.provide('deepseekAccount', {
          async resolveRequestCredential(endpoint) {
            if (endpoint !== process.env.DSH_GSV_ACCOUNT_ORIGIN + '/v1/tools/tts') return undefined;
            return { headers: { 'x-dsh-auth-token': 'test-account-only' }, revoked: revoked.signal,
              async reject() { revoked.abort(); } };
          },
        });
      }
    `);
    fixtures.push({ id: 'account-fixture', name: accountFixture.replaceAll('\\', '/') });
  }
  if (tarball) {
    await writeFile(join(env.DSH_HOME, 'profiles', 'web', 'cordis.patch.yml'),
      JSON.stringify([{ id: 'dsh-gsv-tts', config }]));
  }
  await writeFile(patch, JSON.stringify(tarball
    ? [{ insert: fixtures }]
    : [{ insert: [{ id: 'dsh-gsv-tts', name: resolve(import.meta.dirname, '../lib/index.js').replaceAll('\\', '/'), config }, ...fixtures] }]));
  env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${provider.address().port}`;
  let output = '';
  const startHost = () => {
    output = '';
    const host = spawn(process.execPath, [resolve(entry), 'web', '--patch', patch, '--no-open', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const record = chunk => { output = (output + chunk.toString()).slice(-18000); };
    host.stdout.on('data', record);
    host.stderr.on('data', record);
    return host;
  };
  const stopHost = async host => {
    if (host.exitCode !== null || host.signalCode !== null) return;
    const exit = once(host, 'exit');
    host.kill();
    await exit;
  };
  let child = startHost();
  const loginHost = async () => {
    let login;
    const booting = performance.now();
    while (performance.now() - booting < startupMs) {
      const match = output.match(/dsh web: (http:\/\/[^\s]+)/);
      if (match) { login = new URL(match[1]); break; }
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(500);
    }
    assert.ok(login, 'No DSH Web URL after ' + Math.round(performance.now() - booting) + ' ms (exit ' + child.exitCode + '). ' + output.replace(/([?&]token=)[^\s"'<>]+/g, '$1[REDACTED]'));
    t.diagnostic('DSH Web ready in ' + Math.round(performance.now() - booting) + ' ms');
    assert.equal(login.origin, origin);
    const redirect = await fetch(login, { redirect: 'manual' });
    const cookie = redirect.headers.get('set-cookie')?.split(';', 1)[0];
    assert.equal(redirect.status, 303);
    assert.ok(cookie);
    return cookie;
  };
  try {
    let cookie = await loginHost();
    const fetchRoute = (path, options = {}) => fetch(origin + path, { signal: AbortSignal.timeout(5000), ...options });
    if (tarball) {
      const page = await (await fetchRoute('/', { headers: { cookie } })).text();
      const boot = page.match(/globalThis\["__DSH_BOOT__"\] = (\{[^<]+\})<\/script>/);
      assert.ok(boot, 'DSH should serve a boot manifest for its installed client modules');
      const graph = JSON.parse(boot[1]);
      const browserPlugin = graph.entries.find(item => item.id === 'dsh-gsv-tts');
      assert.ok(browserPlugin, 'DSH should register the package client in its boot manifest');
      const asset = await fetch(new URL(browserPlugin.url, origin), { headers: { cookie }, signal: AbortSignal.timeout(5000) });
      assert.equal(asset.status, 200);
      assert.match(await asset.text(), /id: "dsh-gsv-tts"/);
    }
    const json = (path, body, headers = {}, timeoutMs = 5000) => fetchRoute(api + path, {
      method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    }).catch(error => {
      if (error.name === 'TimeoutError') throw new Error(`POST ${path} timed out after ${timeoutMs} ms`, { cause: error });
      throw error;
    });
    const voice = async (provider, voice) => {
      const started = performance.now();
      const selected = await json('/settings/voice', { provider, voice }, {},
        Math.min(60000, Number(process.env.DSH_GSV_TEST_SETTINGS_MS) || 5000));
      const elapsed = performance.now() - started;
      if (elapsed > 1000) t.diagnostic('DSH settings write took ' + Math.round(elapsed) + ' ms');
      assert.equal(selected.status, 200, await selected.clone().text());
      return selected.json();
    };
    assert.equal((await fetchRoute(api + '/engine/status')).status, 401);
    assert.equal((await fetchRoute(api + '/audio?file=missing.wav')).status, 401);
    const catalog = await json('/provider/catalog', {});
    assert.equal(catalog.status, 200, await catalog.clone().text());
    assert.equal((await catalog.json()).current, 'deepseek');
    // First-run playback and browsing the built-in catalog must not need the
    // optional workbench, an engine, or a network request to the marketplace.
    assert.equal((await fetchRoute(api + '/welcome.mp3')).status, 401);
    const welcome = await fetchRoute(api + '/welcome.mp3', { headers: { cookie, Range: 'bytes=0-127' } });
    assert.equal(welcome.status, 206);
    assert.equal(welcome.headers.get('content-type'), 'audio/mpeg');
    assert.match(welcome.headers.get('content-range'), /^bytes 0-127\/\d+$/);
    assert.equal((await welcome.arrayBuffer()).byteLength, 128);
    assert.equal((await fetchRoute(api + '/whalesong-ascii.gif')).status, 401);
    assert.equal((await fetchRoute(api + '/xijing/sing.webp')).status, 401);
    const pet = await fetchRoute(api + '/xijing/sing.webp', { headers: { cookie } });
    assert.equal(pet.status, 200);
    assert.equal(pet.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await pet.arrayBuffer()).toString('ascii', 8, 12), 'WEBP');
    const illustration = await fetchRoute(api + '/whalesong-ascii.gif', { headers: { cookie } });
    assert.equal(illustration.status, 200);
    assert.equal(illustration.headers.get('content-type'), 'image/gif');
    const image = Buffer.from(await illustration.arrayBuffer());
    assert.equal(image.toString('ascii', 0, 6), 'GIF89a');
    assert.equal(image.at(-1), 0x3b);
    const marketplace = await json('/registry/list', { bundledOnly: true });
    assert.equal(marketplace.status, 200);
    const listed = await marketplace.json();
    assert.equal(listed.source, 'bundled');
    assert.ok(listed.voices.length);
    for (const voice of listed.voices) assert.match(voice.revision, /^[a-f0-9]{64}$/);
    const invalid = await json('/registry/sample', { id: listed.voices[0].id, revision: 'stale', confirm: true });
    assert.equal(invalid.status, 400);
    t.diagnostic('已验证离线示例分段读取、内置市场清单与无效试听请求拦截。');
    assert.equal((await fetchRoute(api + '/narration')).status, 401);
    assert.equal((await fetchRoute(api + '/narration/demo.mp3')).status, 401);
    const demo = await fetchRoute(api + '/narration/demo.mp3', { headers: { cookie } });
    assert.equal(demo.status, 200);
    assert.equal(demo.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await demo.arrayBuffer()).byteLength > 20_000);
    const planned = await json('/narration/preview', { provider: 'edge', autoRoles: true,
      source: '男生开口：“船快到了。”女生反问，“你确定吗？”' });
    assert.equal(planned.status, 200);
    assert.equal(new Set(Object.values((await planned.json()).cast)).size, 3);
    assert.equal((await json('/narration/warmup', { voices: ['unknown'] })).status, 400);
    const warmedResponse = await json('/narration/warmup', { voices: ['test-gsv-a', 'test-gsv-a', 'test-gsv-b'] });
    assert.equal(warmedResponse.status, 200, await warmedResponse.clone().text());
    assert.deepEqual((await warmedResponse.json()).results.map(({ voice, ok }) => [voice, ok]),
      [['test-gsv-a', true], ['test-gsv-b', true]]);
    assert.deepEqual(warmupRequests.map(input => input.speaker_audio), ['test-gsv-a.wav', 'test-gsv-b.wav']);
    assert.equal(providerRequests.size, 0);
    const start = await json('/narration/start', { script: '甲｜novel fixture one\n乙｜novel fixture two' });
    assert.equal(start.status, 202, await start.clone().text());
    const created = await start.json();
    await firstNarrationStarted.promise;
    const progressRequest = fetchRoute(api + '/narration/status?id=' + created.id + '&wait=1', { headers: { cookie } });
    const held = await Promise.race([progressRequest.then(() => false), delay(75, true)]);
    firstNarrationAllowed.resolve();
    assert.equal(held, true);
    const progress = await progressRequest;
    assert.equal(progress.status, 200);
    assert.ok((await progress.json()).ready >= 1);
    const narrationPage = await fetch(created.viewUrl, { headers: { cookie } });
    const narrationHtml = await narrationPage.text();
    assert.match(narrationHtml, /小说朗读/u);
    assert.match(narrationHtml, /校对当前段/u);
    assert.match(narrationHtml, /填入示例/u);
    assert.match(narrationHtml, /id="roleDialog"/u);
    assert.match(narrationHtml, /id="proceedWithSaved"/u);
    assert.match((await fetchRoute(api + '/narration.js', { headers: { cookie } })).headers.get('content-type'), /javascript/u);
    const waitNarration = async (id, attempts = 50) => {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const status = await (await fetchRoute(api + '/narration/status?id=' + id, { headers: { cookie } })).json();
        if (status.status === 'rendering' || status.status === 'queued') { await delay(100); continue; }
        assert.equal(status.status, 'complete', status.error);
        return status;
      }
      assert.fail('Narration did not finish');
    };
    const loadNarrationWav = async (url, sampleRate) => {
      const response = await fetch(url, { headers: { cookie }, signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      const wav = Buffer.from(await response.arrayBuffer());
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(24), sampleRate);
      assert.equal(wav.readUInt32LE(40), wav.length - 44);
      assert.ok(wav.subarray(44).some(byte => byte !== 0));
      return wav;
    };
    const firstPlayable = async (id, sampleRate, started) => {
      const progressUrl = api + '/narration/status?id=' + id + '&wait=1&details=0';
      for (let attempt = 0; attempt < 20; attempt++) {
        const response = await fetchRoute(progressUrl, { headers: { cookie }, signal: AbortSignal.timeout(13000) });
        assert.equal(response.status, 200);
        const progress = await response.json();
        if (progress.parts[0]) {
          await loadNarrationWav(progress.parts[0].url, sampleRate);
          return Math.round(performance.now() - started);
        }
        assert.ok(progress.status === 'queued' || progress.status === 'rendering', progress.error);
        await delay(50);
      }
      assert.fail('The hosted player did not receive the first audio clip');
    };
    const auditionLine = async (chapter, quote, voice, cast) => {
      const line = chapter.script.split('\n').findIndex(row => row.includes(quote)) + 1;
      assert.ok(line > 0, 'The chapter should contain the selected line');
      const started = performance.now();
      // This synchronous route waits for actual audio. A short Edge request alone has a 7.5 s transport timeout.
      const online = chapter.provider === 'edge' && process.env.DSH_GSV_TEST_LIVE_EDGE === '1';
      const response = await json('/narration/audition', { from: chapter.id, line, cast }, {}, online ? 15000 : 5000);
      assert.equal(response.status, 200, await response.clone().text());
      const clip = await response.json();
      assert.ok(clip.text.includes(quote));
      assert.equal(clip.voice, voice);
      const audio = await fetch(clip.audioUrl, { headers: { cookie } });
      assert.equal(audio.status, 200);
      assert.equal(Buffer.from(await audio.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
      const elapsedMs = Math.round(performance.now() - started);
      if (online) t.diagnostic(JSON.stringify({ provider: 'edge', operation: 'audition', elapsedMs, withinFiveSeconds: elapsedMs <= 5000 }));
      return elapsedMs;
    };
    const reviseBookPronunciation = async (chapter, sampleRate) => {
      const started = performance.now();
      const pronunciation = '把灯=拿灯';
      const response = await json('/narration/book/pronunciation', { id: chapter.id, pronunciation });
      assert.equal(response.status, 202, await response.clone().text());
      const revision = await response.json();
      assert.equal(revision.chapterCount, 1);
      const updated = await waitNarration(revision.id, 650);
      assert.equal(updated.pronunciation, pronunciation);
      assert.equal(updated.script, chapter.script);
      assert.deepEqual(updated.cast, chapter.cast);
      assert.deepEqual(updated.chapters.slice(1).map(item => item.id), chapter.chapters.slice(1).map(item => item.id));
      const expected = chapter.parts.map(part => part.text.includes('把灯'));
      assert.ok(expected.includes(true) && expected.includes(false));
      assert.deepEqual(updated.parts.map((part, index) => part.url !== chapter.parts[index].url), expected);
      const clip = await fetch(updated.parts.find(part => part.text.includes('把灯')).url, { headers: { cookie } });
      assert.equal(clip.status, 200);
      const wav = Buffer.from(await clip.arrayBuffer());
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(24), sampleRate);
      assert.ok(wav.subarray(44).some(byte => byte !== 0));
      return { revisedClips: expected.filter(Boolean).length, reusedClips: expected.filter(change => !change).length,
        revisionMs: Math.round(performance.now() - started) };
    };
    const narration = await waitNarration(created.id);
    assert.deepEqual(narration.parts.map(part => part.role), ['甲', '乙']);
    assert.deepEqual([...narrationVoices.values()].sort(), ['stella', 'tide']);
    if (accountAuthEntry) {
      assert.deepEqual(deepseekAuthHeaders, ['test-account-only', 'test-account-only']);
      t.diagnostic('实际 Harness 账号授权服务为两种音色签发了本机请求凭据');
    }
    const narrationAudio = await fetch(narration.audioUrl, { headers: { cookie } });
    assert.equal(narrationAudio.status, 200);
    const joinedNarration = Buffer.from(await narrationAudio.arrayBuffer());
    assert.equal(joinedNarration.readUInt32LE(40), 8);
    const next = await json('/narration/start', { from: created.id, nextChapter: true, script: '乙｜novel fixture three' });
    assert.equal(next.status, 202);
    const second = await waitNarration((await next.json()).id);
    const bookmark = { id: second.id, seconds: second.duration / 2, seenAt: Date.now() };
    const unauthorizedBookmark = await fetchRoute(api + '/narration/listening', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(bookmark),
    });
    assert.equal(unauthorizedBookmark.status, 401);
    assert.deepEqual(await (await json('/narration/listening', bookmark)).json(), { saved: true });
    const withBookmark = await (await fetchRoute(api + '/narration/status?id=' + narration.id, { headers: { cookie } })).json();
    assert.equal(withBookmark.listening.id, second.id);
    assert.equal(withBookmark.listening.seconds, bookmark.seconds);
    const book = await json('/narration/book', { id: second.id });
    assert.equal(book.status, 200);
    const exported = await book.json();
    assert.equal(exported.chapters, 2);
    assert.equal((await fetch(exported.audioUrl)).status, 401);
    const partial = await fetch(exported.audioUrl, { headers: { cookie, Range: 'bytes=50-53' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 50-53/56');
    assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [3, 4, 5, 6]);
    const exportM4b = async (id, speed) => {
      const started = await json('/narration/book', { id, format: 'm4b', speed });
      assert.equal(started.status, 200, await started.clone().text());
      const book = await started.json();
      assert.equal(book.format, 'm4b');
      const statusPath = api + '/narration/book/encoding?' + new URLSearchParams({ id, version: book.version, speed: book.speed });
      assert.equal((await fetchRoute(statusPath)).status, 401);
      let state;
      for (let attempt = 0; attempt < 80; attempt++) {
        const status = await fetchRoute(statusPath, { headers: { cookie } });
        assert.equal(status.status, 200, await status.clone().text());
        state = await status.json();
        if (state.status !== 'encoding') break;
        await delay(50);
      }
      assert.equal(state.status, 'ready', state.error);
      assert.equal((await fetch(book.audioUrl)).status, 401);
      return book;
    };
    const verifyEpubCover = async path => {
      const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=codec_name,width,height:stream_disposition=attached_pic', '-of', 'json', path],
      { timeout: 15000, windowsHide: true });
      const [cover] = JSON.parse(stdout).streams;
      assert.equal(cover?.codec_name, 'png');
      assert.deepEqual([cover.width, cover.height, cover.disposition.attached_pic], [36, 48, 1]);
      const { stdout: picture } = await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', path,
        '-map', '0:v:0', '-c:v', 'copy', '-f', 'image2pipe', 'pipe:1'], { encoding: 'buffer', windowsHide: true });
      assert.deepEqual(picture, epubTestPng.data);
    };
    if (process.env.DSH_GSV_TEST_M4B === '1') {
      const book = await exportM4b(second.id);
      const header = await fetch(book.audioUrl, { headers: { cookie, Range: 'bytes=0-31' } });
      assert.equal(header.status, 206);
      assert.equal(header.headers.get('content-type'), 'audio/mp4');
      assert.match(header.headers.get('content-disposition'), /\.m4b$/u);
      assert.equal(Buffer.from(await header.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
    }
    const mp3Cast = { 甲: 'fixture-a', 乙: 'fixture-b' };
    const customOpening = await json('/narration/start', {
      provider: 'custom', bookTitle: '港口听书', title: 'MP3 试音', script: '甲｜First voice sample.\n乙｜Second voice sample.', cast: mp3Cast,
    });
    assert.equal(customOpening.status, 202, await customOpening.clone().text());
    const customFirst = await waitNarration((await customOpening.json()).id);
    const customNext = await json('/narration/start', { from: customFirst.id, nextChapter: true,
      title: 'MP3 续章', script: '乙｜Second voice sample.\n甲｜First voice sample.' });
    assert.equal(customNext.status, 202, await customNext.clone().text());
    const customSecond = await waitNarration((await customNext.json()).id);
    assert.deepEqual(customSecond.parts.map(part => part.voice), ['fixture-b', 'fixture-a']);
    for (const chapter of [customFirst, customSecond]) {
      const pcm = await fetch(chapter.audioUrl, { headers: { cookie } });
      assert.equal(pcm.status, 200);
      const joined = Buffer.from(await pcm.arrayBuffer());
      assert.equal(joined.toString('ascii', 0, 4), 'RIFF');
      assert.equal(joined.readUInt16LE(22), 1);
      assert.equal(joined.readUInt32LE(24), 24000);
      assert.equal(joined.readUInt32LE(40), Math.round(chapter.duration * 48000));
    }
    if (process.env.DSH_GSV_TEST_M4B === '1') await exportM4b(customSecond.id);
    assert.deepEqual(customRequests.map(({ voice, response_format }) => [voice, response_format]).sort(),
      [['fixture-a', 'mp3'], ['fixture-b', 'mp3']]);
    const archivedAudition = await json('/narration/audition', { from: customSecond.id, role: '乙' });
    assert.equal(archivedAudition.status, 200, await archivedAudition.clone().text());
    assert.equal((await archivedAudition.json()).voice, 'fixture-b');
    assert.equal(customRequests.length, 2, 'A matching archived clip should not synthesize again');
    const auditionDraft = await json('/narration/start', { provider: 'custom', draft: true, cast: mp3Cast,
      aliases: { 老甲: '甲' },
      script: '旁白｜船已经靠岸。\n甲｜' + '请先在原地等等，'.repeat(24) + '我走过去以后再告诉你。\n\n[老甲] 我从另一端绕回来。' });
    assert.equal(auditionDraft.status, 202, await auditionDraft.clone().text());
    const draftSample = await auditionDraft.json();
    const auditionInput = { from: draftSample.id, role: '甲', cast: { 甲: 'fixture-b' } };
    const unauthorizedAudition = await fetchRoute(api + '/narration/audition', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(auditionInput),
    });
    assert.equal(unauthorizedAudition.status, 401);
    assert.equal((await json('/narration/audition', { ...auditionInput, role: '不存在' })).status, 400);
    const editedAudition = await json('/narration/audition', auditionInput);
    assert.equal(editedAudition.status, 200, await editedAudition.clone().text());
    const sample = await editedAudition.json();
    assert.equal(sample.voice, 'fixture-b');
    assert.ok(sample.text.length <= 80 && sample.text.startsWith('请先在原地等等，'));
    assert.deepEqual(customRequests.slice(2).map(({ input, voice }) => [input, voice]), [[sample.text, 'fixture-b']]);
    const sound = await fetch(sample.audioUrl, { headers: { cookie } });
    assert.equal(sound.status, 200);
    assert.equal(Buffer.from(await sound.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
    for (const line of [0, 1.5, 3, 12, '4']) {
      assert.equal((await json('/narration/audition', { from: draftSample.id, line })).status, 400);
    }
    assert.equal(customRequests.length, 3, 'Invalid lines should never synthesize a clip');
    const draftStatus = await (await fetchRoute(api + '/narration/status?id=' + draftSample.id, { headers: { cookie } })).json();
    await auditionLine(draftStatus, '我从另一端绕回来。', 'fixture-b', { 甲: 'fixture-b' });
    assert.deepEqual(customRequests.slice(3).map(({ input, voice }) => [input, voice]),
      [['我从另一端绕回来。', 'fixture-b']]);
    const unchangedDraft = await (await fetchRoute(api + '/narration/status?id=' + draftSample.id, { headers: { cookie } })).json();
    assert.equal(unchangedDraft.status, 'draft');
    assert.equal(unchangedDraft.cast.甲, 'fixture-a');
    assert.equal(unchangedDraft.script, draftStatus.script);
    const recastPath = '/narration/book/recast';
    const recastInput = { id: second.id, cast: { 乙: second.cast.乙 === 'stella' ? 'tide' : 'stella' } };
    const unauthorizedRecast = await fetchRoute(api + recastPath, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(recastInput),
    });
    assert.equal(unauthorizedRecast.status, 401);
    assert.equal((await json(recastPath, { id: second.id, cast: { 乙: 'invalid' } })).status, 400);
    const recastResponse = await json(recastPath, recastInput);
    assert.equal(recastResponse.status, 202, await recastResponse.clone().text());
    const recast = await recastResponse.json();
    assert.equal(recast.chapterCount, 2);
    const recastFirst = await waitNarration(recast.id);
    const recastSecond = await waitNarration(recastFirst.chapters[1].id);
    assert.equal(recastFirst.cast.乙, recastInput.cast.乙);
    assert.equal(recastSecond.cast.乙, recastInput.cast.乙);
    assert.equal(recastFirst.cast.甲, narration.cast.甲);
    const ask = async input => {
      const response = await fetchRoute('/api/gsv-test/narrate', {
        method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        signal: AbortSignal.timeout(input.localMarking ? 45000 : 5000),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const data = await response.json();
      assert.deepEqual(data.turns, [{ kind: 'completed' }], JSON.stringify(data));
      assert.ok(data.exposed.includes('tts_narrate'), JSON.stringify(data));
      assert.ok(data.exposed.includes('tts_narration_status'), JSON.stringify(data));
      assert.ok(data.tools.every(tool => !tool.message.isError), JSON.stringify(data.tools));
      return data.tools;
    };
    const findTask = tool => JSON.stringify(tool).match(/\/narration\?id=([a-f0-9-]{36})/u)?.[1];
    const voiceCount = providerRequests.size;
    const catalogue = await ask({ prompt: '列出 DeepSeek 的男声和女声音色供我挑选。', listProvider: 'deepseek' });
    assert.equal(catalogue.length, 1);
    assert.match(JSON.stringify(catalogue[0]), /海星（女声）.*stella/u);
    assert.match(JSON.stringify(catalogue[0]), /暗潮（男声）.*tide/u);
    assert.equal(providerRequests.size, voiceCount, 'Listing voices must not start synthesis');
    const labelledScript = '旁白｜门口的灯亮了。\n陆川（男）｜我去敲门。\n林乔（女）｜我在这里等你。';
    const officialLabels = await json('/narration/start', { provider: 'deepseek', script: labelledScript });
    assert.equal(officialLabels.status, 202, await officialLabels.clone().text());
    const labelledOfficial = await waitNarration((await officialLabels.json()).id);
    assert.deepEqual(labelledOfficial.parts.filter(part => part.role !== '旁白').map(part => part.voice), ['tide', 'stella']);
    assert.deepEqual(labelledOfficial.sharedVoices, ['stella']);
    const authCount = deepseekAuthHeaders.length;
    await auditionLine(labelledOfficial, '我在这里等你。', 'tide', { '林乔（女）': 'tide' });
    if (accountAuthEntry) assert.deepEqual(deepseekAuthHeaders.slice(authCount), ['test-account-only']);
    const customBeforeListing = customRequests.length;
    const customCatalogue = await ask({ prompt: '查找兼容语音服务的中文男女声。', listProvider: 'custom' });
    assert.match(JSON.stringify(customCatalogue[0]), /zm_yunxi\*\*（男声）.*zh-CN/u);
    assert.match(JSON.stringify(customCatalogue[0]), /晓晓\*\*（女声）.*zf_xiaoxiao.*zh-CN/u);
    assert.equal(customRequests.length, customBeforeListing);
    const beforeAutoCast = customCatalogueRequests;
    const automaticResponse = await json('/narration/start', { provider: 'custom',
      script: '陆川｜先把绳子收回来。\n林乔｜我已经收好了。' });
    assert.equal(automaticResponse.status, 202, await automaticResponse.clone().text());
    const automatic = await waitNarration((await automaticResponse.json()).id);
    assert.deepEqual(automatic.parts.map(part => part.voice), ['zm_yunxi', 'zf_xiaoxiao']);
    assert.equal(customCatalogueRequests, beforeAutoCast + 1);
    const bookWithoutCast = await ask({
      prompt: '用兼容语音服务配音。\n\n第一章 开门\n陆川说：“我来推门。”\n\n第二章 过桥\n林乔说：“这边有条路。”陆川说：“我跟上你。”',
      sourceStart: '第一章 开门', sourceEnd: '我跟上你。”', useMessageId: true,
      chapters: [{ quoteRoles: ['陆川'] }, { start: '第二章 过桥', quoteRoles: ['林乔', '陆川'] }],
      settings: { provider: 'custom' },
    });
    const autoBook = await waitNarration(findTask(bookWithoutCast[0]));
    const autoTail = await waitNarration(autoBook.chapters[1].id);
    assert.equal(autoTail.cast.陆川, autoBook.cast.陆川);
    assert.equal(new Set(Object.values(autoTail.cast)).size, 2);
    assert.equal(customCatalogueRequests, beforeAutoCast + 2);
    const rawScene = '林乔低声对陆川说：“先别开门。”陆川问林乔：“里面有人吗？”\n“让我进去。”';
    const rawRequest = await json('/narration/start', { provider: 'custom', source: rawScene, autoRoles: true,
      cast: { 林乔: 'zf_xiaoxiao', 陆川: 'zm_yunxi' }, fallbackVoice: 'zf_xiaoxiao' });
    assert.equal(rawRequest.status, 202, await rawRequest.clone().text());
    const rawChapter = await waitNarration((await rawRequest.json()).id);
    assert.deepEqual(rawChapter.parts.filter(part => part.role !== '旁白').map(({ role, voice }) => [role, voice]),
      [['林乔', 'zf_xiaoxiao'], ['陆川', 'zm_yunxi'], ['待确认', 'zf_xiaoxiao']]);
    await loadNarrationWav(rawChapter.audioUrl, 24000);
    const rawTool = await ask({ prompt: '把这段小说原文直接分成不同的角色朗读。\n\n' + rawScene + '\n\n给我工作台。',
      sourceStart: '林乔低声对陆川说：', sourceEnd: '“让我进去。”', useMessageId: true,
      settings: { provider: 'deepseek', autoRoles: true, cast: { 林乔: 'stella', 陆川: 'tide' } } });
    assert.equal(rawTool.length, 1);
    const spokenRaw = await waitNarration(findTask(rawTool[0]));
    assert.deepEqual(spokenRaw.parts.filter(part => part.role !== '旁白').map(({ role }) => role),
      ['林乔', '陆川', '待确认']);
    assert.deepEqual([spokenRaw.cast.林乔, spokenRaw.cast.陆川], ['stella', 'tide']);
    assert.equal(spokenRaw.script.split('\n').map(line => line.slice(line.indexOf('｜') + 1)).join(''), rawScene.replaceAll('\n', ''));
    t.diagnostic('工作台和对话工具均可从小说原文直接生成，多角色音色和待确认标记保留。');
    const conversation = await ask({
      prompt: '用小说模式朗读这一段。\n\n雨停了。林乔说：“走吧。”陆川回答：“我来带路。”\n\n生成后给我工作台链接。',
      sourceStart: '雨停了。林乔说：', sourceEnd: '我来带路。”',
      turns: [['旁白', '林乔说：'], ['林乔', '走吧。”'], ['旁白', '陆川回答：'], ['陆川']],
      settings: { title: '雨停之后', cast: { 林乔: 'stella', 陆川: 'tide' }, aliases: { 小林: '林乔' } },
    });
    assert.equal(conversation.length, 1);
    assert.match(JSON.stringify(conversation[0]), /\[开始收听\]\([^)]*\/narration\?id=[a-f0-9-]{36}#listen\)/u);
    const chapterOne = await waitNarration(findTask(conversation[0]));
    assert.deepEqual(chapterOne.parts.map(part => part.role), ['旁白', '林乔', '旁白', '陆川']);
    assert.equal(chapterOne.script, '旁白｜雨停了。林乔说：\n林乔｜“走吧。”\n旁白｜陆川回答：\n陆川｜“我来带路。”');
    const correctionScript = '甲｜先收起船绳。\n乙｜我来抬一下船桨。\n甲｜把灯移到船头。';
    const originalCorrection = await json('/narration/start', { provider: 'deepseek', script: correctionScript });
    assert.equal(originalCorrection.status, 202, await originalCorrection.clone().text());
    const beforeCorrection = await waitNarration((await originalCorrection.json()).id);
    const requestsBeforeCorrection = [...providerRequests.values()].reduce((total, count) => total + count, 0);
    const corrected = await json('/narration/start', { from: beforeCorrection.id,
      script: correctionScript.replace('乙｜', '甲｜') });
    assert.equal(corrected.status, 202, await corrected.clone().text());
    const afterCorrection = await waitNarration((await corrected.json()).id);
    assert.deepEqual(afterCorrection.parts.map(part => part.text), beforeCorrection.parts.map(part => part.text));
    assert.deepEqual(afterCorrection.parts.map(part => part.role), ['甲', '甲', '甲']);
    assert.equal([...providerRequests.values()].reduce((total, count) => total + count, 0), requestsBeforeCorrection + 1);
    assert.equal(providerRequests.get('我来抬一下船桨。'), 2);
    const authBeforePronunciation = deepseekAuthHeaders.length;
    const pronunciationScript = '甲｜长乐有一座古桥。\n乙｜我们过河吧。';
    const pronunciationDraft = await json('/narration/start', { provider: 'deepseek', script: pronunciationScript,
      cast: { 甲: 'stella', 乙: 'tide' }, pronunciation: '长乐=常乐' });
    assert.equal(pronunciationDraft.status, 202, await pronunciationDraft.clone().text());
    const firstReading = await waitNarration((await pronunciationDraft.json()).id);
    assert.equal(firstReading.script, pronunciationScript);
    assert.equal(firstReading.pronunciation, '长乐=常乐');
    const pronunciationUpdate = await json('/narration/book/pronunciation', { id: firstReading.id, pronunciation: '长乐=昌乐' });
    assert.equal(pronunciationUpdate.status, 202, await pronunciationUpdate.clone().text());
    const updatedReading = await waitNarration((await pronunciationUpdate.json()).id);
    assert.equal(updatedReading.pronunciation, '长乐=昌乐');
    assert.deepEqual(updatedReading.cast, firstReading.cast);
    assert.deepEqual(['常乐有一座古桥。', '昌乐有一座古桥。', '我们过河吧。'].map(text => providerRequests.get(text)), [1, 1, 1]);
    if (accountAuthEntry) {
      assert.deepEqual(deepseekAuthHeaders.slice(authBeforePronunciation), Array(3).fill('test-account-only'));
      t.diagnostic('DeepSeek 本机模拟端验证了书内发音、音色和片段复用');
    }
    const continued = await ask({
      prompt: '接着用同一本书之前的音色读下一章。上章任务：' + chapterOne.id + '\n\n小林说：“我先过去。”',
      sourceStart: '小林说：', sourceEnd: '我先过去。”',
      quoteRoles: ['陆川'],
      useMessageId: true,
      from: chapterOne.id,
    });
    assert.equal(continued.length, 2);
    assert.match(JSON.stringify(continued[0]), /陆川.*tide/u);
    const chapterTwo = await waitNarration(findTask(continued[1]));
    assert.equal(chapterTwo.book, chapterOne.book);
    assert.equal(chapterTwo.title, '第 2 章');
    assert.equal(chapterTwo.cast.林乔, 'stella');
    assert.equal(chapterTwo.bookCast.陆川, 'tide');
    assert.deepEqual(chapterTwo.parts.map(part => part.role), ['旁白', '林乔']);
    assert.equal(chapterTwo.script, '旁白｜小林说：\n林乔｜“我先过去。”');
    const appended = await ask({
      prompt: '继续生成两章，用已有音色。\n\n第三章 水边\n“水比昨天深。”陆川说。\n\n第四章 渡口\n“我来扔绳子。”小林说。',
      sourceStart: '第三章 水边', sourceEnd: '小林说。', useMessageId: true, from: chapterOne.id,
      chapters: [{ quoteRoles: ['待确认'] }, { start: '第四章 渡口', quoteRoles: ['待确认'] }],
    });
    const third = await waitNarration(findTask(appended[1]));
    const fourth = await waitNarration(third.chapters[3].id);
    assert.deepEqual(third.chapters.map(chapter => chapter.title), ['雨停之后', '第 2 章', '第三章 水边', '第四章 渡口']);
    assert.deepEqual([third.parts.find(part => part.role === '陆川')?.voice,
      fourth.parts.find(part => part.role === '林乔')?.voice], ['tide', 'stella']);
    assert.deepEqual([third.uncertain, fourth.uncertain], [[], []]);
    const trailing = await ask({
      prompt: '按小说原文的说话人生成。\n\n“快把灯提起来。”陆川说。“我接着你呢”，小林答道。',
      sourceStart: '“快把灯提起来。”', sourceEnd: '小林答道。', quoteRoles: ['林乔', '陆川'],
      settings: { cast: { 林乔: 'stella', 陆川: 'tide' }, aliases: { 小林: '林乔' } },
    });
    const trailingChapter = await waitNarration(findTask(trailing[0]));
    assert.deepEqual(trailingChapter.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
      [['陆川', 'tide'], ['林乔', 'stella']]);
    assert.equal(trailingChapter.script, '陆川｜“快把灯提起来。”\n旁白｜陆川说。\n林乔｜“我接着你呢”\n旁白｜，小林答道。');
    const uncertain = await ask({
      prompt: '把这段读出来。\n\n门牌上写着“西仓”。“有人在里面。”不知是谁喊了一声。林乔喊：“先别开门。”',
      sourceStart: '门牌上写着', sourceEnd: '先别开门。”', quoteRoles: ['林乔', '林乔', '林乔'],
    });
    assert.match(JSON.stringify(uncertain[0]), /待确认的说话人/u);
    const flagged = await waitNarration(findTask(uncertain[0]));
    assert.deepEqual(flagged.uncertain, ['待确认']);
    assert.equal(flagged.chapters[0].needsReview, true);
    assert.match(flagged.script, /旁白｜门牌上写着“西仓”。\n待确认｜“有人在里面。”\n旁白｜不知是谁喊了一声。/u);
    const confirmed = await json('/narration/start', { from: flagged.id,
      script: flagged.script.replace('待确认｜', '林乔｜') });
    assert.equal(confirmed.status, 202, await confirmed.clone().text());
    const confirmedChapter = await waitNarration((await confirmed.json()).id);
    assert.equal(confirmedChapter.chapters[0].id, confirmedChapter.id);
    assert.equal(confirmedChapter.chapters[0].needsReview, undefined);
    const silenceScene = await json('/narration/start', { provider: 'deepseek', script: '甲｜先播放这一句。\n乙｜模拟静音台词。' });
    assert.equal(silenceScene.status, 202);
    const { id: silenceId } = await silenceScene.json();
    let silenceStatus;
    for (let attempt = 0; attempt < 50; attempt++) {
      silenceStatus = await (await fetchRoute(api + '/narration/status?id=' + silenceId, { headers: { cookie } })).json();
      if (silenceStatus.status !== 'rendering') break;
      await delay(100);
    }
    assert.equal(silenceStatus.status, 'failed');
    assert.match(silenceStatus.error, /第 2 段（乙）.*静音/u);
    assert.equal(silenceStatus.ready, 1);
    assert.ok(silenceStatus.previewUrl);
    const retrySilence = await json('/narration/start', { from: silenceId });
    assert.equal(retrySilence.status, 202, await retrySilence.clone().text());
    const audible = await waitNarration((await retrySilence.json()).id);
    assert.deepEqual(audible.parts.map(part => part.role), ['甲', '乙']);
    assert.equal(providerRequests.get('先播放这一句。'), 1);
    assert.equal(providerRequests.get('模拟静音台词。'), 2);
    t.diagnostic('本机模拟端的静音台词触发可重试错误，已生成的首段直接复用');
    const entire = await ask({
      prompt: '用同一套角色音色生成全书。\n\n第一章 窗边\n林乔说：“我开窗。”\n\n第二章 堤岸\n小林说：“我们出发。”\n\n第三章 河灯\n夜深了。\n\n完成后给我链接。',
      sourceStart: '第一章 窗边', sourceEnd: '夜深了。', useMessageId: true,
      chapters: [{ quoteRoles: ['林乔'] }, { start: '第二章 堤岸', quoteRoles: ['小林'] },
        { start: '第三章 河灯', turns: [['旁白']] }],
      settings: { cast: { 林乔: 'tide' }, aliases: { 小林: '林乔' } },
    });
    assert.equal(entire.length, 1);
    assert.match(JSON.stringify(entire[0]), /已提交 3 章/u);
    assert.match(JSON.stringify(entire[0]), /\[开始收听\]\([^)]*#listen\)/u);
    const firstBatch = await waitNarration(findTask(entire[0]));
    assert.deepEqual(firstBatch.chapters.map(part => part.title), ['第一章 窗边', '第二章 堤岸', '第三章 河灯']);
    const nextBatch = await waitNarration(firstBatch.chapters[1].id);
    assert.equal(nextBatch.cast.林乔, 'tide');
    assert.equal(nextBatch.script, '旁白｜第二章 堤岸\n旁白｜小林说：\n小林｜“我们出发。”');
    const finalBatch = await waitNarration(firstBatch.chapters[2].id);
    assert.equal(finalBatch.script, '旁白｜第三章 河灯\n旁白｜夜深了。');
    const entireExport = await json('/narration/book', { id: finalBatch.id });
    assert.equal(entireExport.status, 200);
    assert.equal((await entireExport.json()).chapters, 3);
    const countRequests = () => [...providerRequests.values()].reduce((total, count) => total + count, 0);
    const beforeDraft = countRequests();
    const storedDraft = await ask({
      prompt: '先校对，暂时别合成。\n\n第一章 菜篮\n何晴说：“拎稳了。”\n\n第二章 车站\n何晴答：“我们已经到了。”',
      sourceStart: '第一章 菜篮', sourceEnd: '我们已经到了。”', chapters: [{ quoteRoles: ['何晴'] },
        { start: '第二章 车站', quoteRoles: ['何晴'] }], settings: { draft: true, cast: { 何晴: 'stella' } },
    });
    assert.match(JSON.stringify(storedDraft[0]), /已保存 2 章草稿/u);
    assert.doesNotMatch(JSON.stringify(storedDraft[0]), /#listen/u);
    const draftId = findTask(storedDraft[0]);
    const statusResponse = await fetchRoute(api + '/narration/status?id=' + draftId, { headers: { cookie } });
    const draft = await statusResponse.json();
    assert.deepEqual(draft.chapters.map(chapter => chapter.status), ['draft', 'draft']);
    assert.equal(countRequests(), beforeDraft);
    const stale = await json('/narration/book/publish', { id: draftId, script: '一条没有角色的草稿。' });
    assert.equal(stale.status, 400);
    assert.equal(countRequests(), beforeDraft);
    const publishDraftReply = await ask({ prompt: '确认现在开始合成刚才保存的草稿。', publishId: draftId });
    assert.match(JSON.stringify(publishDraftReply[0]), /已提交 2 章合成/u);
    assert.match(JSON.stringify(publishDraftReply[0]), /\[开始收听\]\([^)]*#listen\)/u);
    const published = await waitNarration(findTask(publishDraftReply[0]));
    const publishedTail = await waitNarration(published.chapters[1].id);
    assert.equal(publishedTail.cast.何晴, 'stella');
    assert.ok(countRequests() > beforeDraft);
    const fromFile = await ask({
      prompt: '请把我附上的小说生成有声书。',
      attachments: [{ name: '风筝.txt', text: '第一章 屋檐\n程远说：“风大了。”\n\n第二章 风筝\n何晴答：“我已经收起来了。”' }],
      sourceOptions: { includeText: true, count: 2 }, chapters: [{ quoteRoles: ['何晴'] }, { quoteRoles: ['程远'] }],
      settings: { cast: { 程远: 'tide', 何晴: 'stella' }, fallbackVoice: 'tide' },
    });
    assert.equal(fromFile.length, 2);
    assert.match(JSON.stringify(fromFile[0]), /风筝\.txt.*屋檐.*风大了.*风筝.*我已经收起来了/u);
    assert.match(JSON.stringify(fromFile[1]), /旁白使用备用音色 tide/u);
    const imported = await waitNarration(findTask(fromFile[1]));
    assert.equal(imported.bookTitle, '风筝');
    assert.deepEqual(imported.chapters.map(chapter => chapter.title), ['第一章 屋檐', '第二章 风筝']);
    assert.equal(imported.script, '旁白｜第一章 屋檐\n旁白｜程远说：\n程远｜“风大了。”');
    const importedTail = await waitNarration(imported.chapters[1].id);
    assert.equal(importedTail.parts.find(part => part.role === '何晴').voice, 'stella');
    assert.equal(importedTail.cast.旁白, 'tide');
    assert.deepEqual(importedTail.unmapped, ['旁白']);
    assert.equal(importedTail.bookCast.旁白, undefined);
    assert.equal((await json('/narration/book', { id: imported.id })).status, 200);
    const manuallyCorrected = await json('/narration/start', {
      from: imported.id, script: imported.script.replace('程远｜“风大了。”', '何晴｜“风大了。”'),
    });
    assert.equal(manuallyCorrected.status, 202);
    const manualRevision = await waitNarration((await manuallyCorrected.json()).id);
    assert.match(manualRevision.script, /旁白｜程远说：\n何晴｜“风大了。”/u);
    assert.equal(manualRevision.parts.find(part => part.text.includes('风大了')).voice, 'stella');
    const requestCount = countRequests();
    const directoryOnly = await ask({ prompt: '只看附件的章标题，先别读正文。', sourceOnly: true,
      attachments: [{ name: '旧巷.md', text: '# 旧巷\n## 清晨\n还没有人提起雨水。\n## 傍晚\n街道仍然安静。' }],
      sourceOptions: { count: 1 } });
    assert.equal(directoryOnly.length, 1);
    const outlined = JSON.stringify(directoryOnly[0]);
    assert.match(outlined, /清晨/u);
    assert.match(outlined, /nextChapter[^2]*2/u);
    assert.doesNotMatch(outlined, /还没有人提起雨水|街道仍然安静/u);
    assert.equal(countRequests(), requestCount);
    const epub = [{ name: '夜航.epub', base64: epub3Fixture({ cover: epubTestPng }).toString('base64') }];
    const epubSource = await ask({ prompt: '看看 EPUB 小说的正文和章标题。', sourceOnly: true, attachments: epub,
      sourceOptions: { includeText: true, count: 2 } });
    assert.equal(epubSource.length, 1);
    const epubIndex = JSON.stringify(epubSource[0]);
    assert.match(epubIndex, /夜航\.epub.*灯笼.*林乔说.*码头.*陆川答/u);
    assert.doesNotMatch(epubIndex, /不可见注释|chuán|不属于正文/u);
    const epubDialogue = await ask({ prompt: '列出 EPUB 的引语，按顺序对应角色。', sourceOnly: true, attachments: epub,
      sourceOptions: { dialogueContext: true, count: 2, knownRoles: ['林乔', '陆川'] } });
    const dialogue = JSON.parse(epubDialogue[0].message.content[0].text);
    assert.equal(dialogue.fileName, '夜航.epub');
    assert.equal(dialogue.bookTitle, '渡口夜航');
    assert.deepEqual(dialogue.chapters.map(chapter => [chapter.title, chapter.quotes[0].text]),
      [['灯笼', '“我把灯带来了。”'], ['码头', '“船到了。”']]);
    assert.match(dialogue.chapters[0].quotes[0].before, /林乔说：$/u);
    assert.match(dialogue.chapters[1].quotes[0].after, /^陆川答。/u);
    assert.deepEqual(dialogue.chapters.map(chapter => chapter.quotes[0].role), ['林乔', '陆川']);
    assert.ok(dialogue.chapters.every(chapter => !Object.hasOwn(chapter, 'source')));
    const prose = await ask({ prompt: '取没有引号的章节来分角色。', sourceOnly: true,
      attachments: [{ name: '河岸.txt', text: '天晴了。船还在河岸。' }], sourceOptions: { dialogueContext: true } });
    assert.equal(JSON.parse(prose[0].message.content[0].text).chapters[0].source, '天晴了。船还在河岸。');
    const beforeAutoDraft = countRequests();
    const speakerScan = await ask({ prompt: '看看这份小说的说话提示，只列候选。', sourceOnly: true,
      attachments: epub, sourceOptions: { discoverSpeakers: true } });
    const preview = JSON.parse(speakerScan[0].message.content[0].text);
    assert.deepEqual(preview.speakerScan.candidates.map(({ name, chapter }) => [name, chapter]), [['林乔', 1], ['陆川', 2]]);
    assert.ok(preview.chapters.every(chapter => !Object.hasOwn(chapter, 'source')));
    assert.equal(countRequests(), beforeAutoDraft);
    const fastDraft = await ask({ prompt: '自动标注短附件，留草稿给我核对。', attachments: [
      { name: '纸船.txt', text: '第一章 雨\n小乔说：“纸船来了。”\n“慢一点。”' },
    ], settings: { provider: 'deepseek', autoRoles: true, draft: true, knownRoles: ['林乔'], aliases: { 小乔: '林乔' } } });
    assert.equal(fastDraft.length, 1);
    const quickDraft = await (await fetchRoute(api + '/narration/status?id=' + findTask(fastDraft[0]), { headers: { cookie } })).json();
    assert.equal(quickDraft.status, 'draft');
    assert.equal(quickDraft.chapters[0].needsReview, true);
    assert.match(quickDraft.script, /林乔｜“纸船来了。”\n待确认｜“慢一点。”/u);
    assert.equal(countRequests(), beforeAutoDraft);
    const splitDraft = await ask({ prompt: '给长章节自动分角并保存草稿。', attachments: [
      { name: '港外.txt', text: '陆川说：“晚安。”\n'.repeat(79) + '“我先去，”小乔说，“你等我。”\n远处传来了铃声。' },
    ], settings: { provider: 'deepseek', autoRoles: true, draft: true,
      knownRoles: ['陆川'], aliases: { 小乔: '林乔' }, cast: { 林乔: 'tide' } } });
    const split = await (await fetchRoute(api + '/narration/status?id=' + findTask(splitDraft[0]), { headers: { cookie } })).json();
    assert.equal(split.chapters.length, 2);
    assert.ok(split.chapters.every(chapter => chapter.status === 'draft' && !chapter.needsReview));
    const splitTail = await (await fetchRoute(api + '/narration/status?id=' + split.chapters[1].id, { headers: { cookie } })).json();
    assert.match(split.script, /林乔｜“我先去，”/u);
    assert.match(splitTail.script, /林乔｜“你等我。”/u);
    assert.equal(splitTail.cast.林乔, 'tide');
    assert.equal(countRequests(), beforeAutoDraft);
    const interrupted = [{ name: '晚钟.md', text: '# 晚钟\n## 青苔\n“沿着河走，”小林低声说，“别踩那边的青苔。”陆川回答：“我在前面等你。”\n“桥下有动静。”不知是谁喊了一声。' }];
    const interruptedOptions = { dialogueContext: true, knownRoles: ['林乔', '陆川'], aliases: { 小林: '林乔' } };
    const interruptedRoles = ['林乔', '林乔', '陆川', '待确认'];
    const interruptedSource = await ask({ prompt: '看晚钟中各段引语属于谁。', sourceOnly: true,
      attachments: interrupted, sourceOptions: interruptedOptions });
    assert.deepEqual(JSON.parse(interruptedSource[0].message.content[0].text).chapters[0].quotes.map(quote => quote.role),
      interruptedRoles);
    assert.equal(countRequests(), requestCount);
    if (process.env.DSH_GSV_TEST_LIVE_EDGE === '1') {
      const original = await json('/narration/start', { provider: 'edge', source: rawScene, autoRoles: true,
        cast: { 林乔: 'zh-CN-XiaoxiaoNeural', 陆川: 'zh-CN-YunxiNeural' }, fallbackVoice: 'zh-CN-YunyangNeural' });
      assert.equal(original.status, 202, await original.clone().text());
      const rawEdge = await waitNarration((await original.json()).id, 450);
      const dialogue = rawEdge.parts.filter(part => part.role !== '旁白').map(({ role, voice }) => [role, voice]);
      assert.deepEqual(dialogue, [['林乔', 'zh-CN-XiaoxiaoNeural'], ['陆川', 'zh-CN-YunxiNeural'], ['待确认', 'zh-CN-YunyangNeural']]);
      await loadNarrationWav(rawEdge.audioUrl, 24000);
      t.diagnostic(JSON.stringify({ provider: 'edge', rawScene: true, dialogue, firstAudioMs: rawEdge.firstAudioMs,
        elapsedMs: rawEdge.elapsedMs }));
      const unmarked = '男生开口：“船快到了。”女生反问，“你确定吗？”\n“听，”男生抬起手，压低声音说道，“是汽笛声。”';
      const autoEdge = await json('/narration/start', { provider: 'edge', source: unmarked, autoRoles: true });
      assert.equal(autoEdge.status, 202, await autoEdge.clone().text());
      const scene = await waitNarration((await autoEdge.json()).id, 450);
      assert.match(scene.cast.男生, /^zh-CN-Yun/u);
      assert.match(scene.cast.女生, /^zh-CN-Xiao/u);
      assert.equal(new Set(Object.values(scene.cast)).size, 3);
      assert.deepEqual(scene.parts.map(part => part.role), ['旁白', '男生', '旁白', '女生', '男生', '旁白', '男生']);
      assert.ok(scene.parts.every(part => part.voice === scene.cast[part.role]));
      const sample = await loadNarrationWav(scene.audioUrl, 24000);
      if (process.env.DSH_GSV_TEST_DIALOGUE_AUDIO) await writeFile(process.env.DSH_GSV_TEST_DIALOGUE_AUDIO, sample);
      t.diagnostic(JSON.stringify({ provider: 'edge', unmarked, cast: scene.cast, firstAudioMs: scene.firstAudioMs,
        elapsedMs: scene.elapsedMs, clips: scene.parts.map(({ role, text, duration }) => ({ role, text, duration })) }));
      const edgeLabels = await json('/narration/start', { provider: 'edge', script: labelledScript });
      assert.equal(edgeLabels.status, 202, await edgeLabels.clone().text());
      const labelledEdge = await waitNarration((await edgeLabels.json()).id, 450);
      assert.match(labelledEdge.cast['陆川（男）'], /^zh-CN-Yun/u);
      assert.match(labelledEdge.cast['林乔（女）'], /^zh-CN-Xiao/u);
      assert.equal(new Set(Object.values(labelledEdge.cast)).size, 3);
      const lineAuditionMs = await auditionLine(labelledEdge, '我在这里等你。', 'zh-CN-XiaoyiNeural',
        { '林乔（女）': 'zh-CN-XiaoyiNeural' });
      t.diagnostic(JSON.stringify({ provider: labelledEdge.provider, labelledCast: labelledEdge.cast,
        firstAudioMs: labelledEdge.firstAudioMs, elapsedMs: labelledEdge.elapsedMs, lineAuditionMs }));
      const scanStarted = performance.now();
      const spoken = await ask({
        prompt: '用 Edge 的不同音色把这个 EPUB 附件做成有声书。', attachments: epub, sourceOptions: { discoverSpeakers: true },
        discoveredVoices: ['zh-CN-XiaoxiaoNeural'],
        settings: { provider: 'edge', autoRoles: true, cast: { 旁白: 'zh-CN-YunyangNeural' },
          fallbackVoice: 'zh-CN-YunxiNeural', speed: 1.25 },
      });
      const submittedMs = Math.round(performance.now() - scanStarted);
      assert.equal(spoken.length, 2);
      const scan = JSON.parse(spoken[0].message.content[0].text).speakerScan;
      assert.deepEqual(scan.candidates.map(({ name }) => name), ['林乔', '陆川']);
      const live = await waitNarration(findTask(spoken[1]), 450);
      assert.deepEqual(live.chapters.map(chapter => chapter.title), ['灯笼', '码头']);
      assert.equal(live.bookTitle, '渡口夜航');
      const tail = await waitNarration(live.chapters[1].id, 450);
      assert.equal(live.speed, 1.25);
      assert.equal(tail.speed, 1.25);
      assert.equal(tail.bookTitle, '渡口夜航');
      assert.deepEqual(tail.unmapped, ['陆川']);
      assert.equal(tail.cast.陆川, 'zh-CN-YunxiNeural');
      assert.equal(new Set([...live.parts, ...tail.parts].map(part => part.voice)).size, 3);
      assert.equal(live.parts.find(part => part.text.includes('我把灯带来了'))?.role, '林乔');
      assert.equal(tail.parts.find(part => part.text.includes('船到了'))?.role, '陆川');
      const exported = await json('/narration/book', { id: live.id });
      assert.equal(exported.status, 200, await exported.clone().text());
      const audio = await exported.json();
      assert.equal(audio.title, '渡口夜航');
      const download = await fetch(audio.audioUrl, { headers: { cookie } });
      assert.equal(download.status, 200);
      assert.match(download.headers.get('content-type'), /audio\/wav/u);
      const wav = Buffer.from(await download.arrayBuffer());
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.readUInt32LE(40), wav.length - 44);
      if (process.env.DSH_GSV_TEST_ATTACHMENT_AUDIO) await writeFile(process.env.DSH_GSV_TEST_ATTACHMENT_AUDIO, wav);
      if (process.env.DSH_GSV_TEST_M4B === '1') {
        const m4b = await exportM4b(live.id);
        assert.equal(m4b.speed, 1.25);
        assert.equal(m4b.title, '渡口夜航');
        const downloadBook = await fetch(m4b.audioUrl, { headers: { cookie } });
        assert.equal(downloadBook.status, 200);
        const data = Buffer.from(await downloadBook.arrayBuffer());
        assert.equal(data.toString('ascii', 4, 8), 'ftyp');
        const path = process.env.DSH_GSV_TEST_ATTACHMENT_M4B || join(root, 'edge-epub.m4b');
        await writeFile(path, data);
        await verifyEpubCover(path);
      }
      const revised = await reviseBookPronunciation(live, wav.readUInt32LE(24));
      t.diagnostic(JSON.stringify({ provider: live.provider, autoRoles: true,
        detectedSpeakers: scan.candidates.map(({ name }) => name), submittedMs, firstAudioMs: live.firstAudioMs,
        elapsedMs: live.elapsedMs + tail.elapsedMs, chapters: live.chapters.length,
        duration: live.duration + tail.duration, sampleRate: wav.readUInt32LE(24), bytes: wav.length,
        coverPreserved: process.env.DSH_GSV_TEST_M4B === '1', ...revised }));
      const sequel = await ask({
        prompt: '续上这本有声书，沿用已有声音。\n\n“船上有长凳。”陆川说。林乔说：“那就靠窗坐吧。”',
        sourceStart: '“船上有长凳。”', sourceEnd: '那就靠窗坐吧。”', useMessageId: true, from: live.id,
        quoteRoles: ['待确认', '待确认'],
      });
      const resumed = await waitNarration(findTask(sequel[1]), 450);
      assert.equal(resumed.book, live.book);
      assert.equal(resumed.provider, 'edge');
      assert.equal(resumed.chapter, 3);
      assert.deepEqual(resumed.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
        [['陆川', tail.cast.陆川], ['林乔', live.cast.林乔]]);
      t.diagnostic(JSON.stringify({ resumedChapter: resumed.chapter, provider: resumed.provider,
        firstAudioMs: resumed.firstAudioMs, elapsedMs: resumed.elapsedMs, duration: resumed.duration }));
      const interruptedCast = { 旁白: 'zh-CN-YunyangNeural', 林乔: 'zh-CN-XiaoxiaoNeural', 陆川: 'zh-CN-YunxiNeural' };
      const interruptedBook = await ask({
        prompt: '把晚钟做成有声书，读完后列出需要校对的台词。', attachments: interrupted,
        sourceOptions: interruptedOptions, chapters: [{ quoteRoles: ['陆川', '陆川', '林乔', '林乔'] }],
        localMarking: Boolean(process.env.DSH_GSV_TEST_LOCAL_NOVEL_LLAMA && process.env.DSH_GSV_TEST_LOCAL_NOVEL_MODEL),
        settings: { provider: 'edge', cast: interruptedCast, aliases: interruptedOptions.aliases, fallbackVoice: interruptedCast.旁白 },
      });
      const interruptedChapter = await waitNarration(findTask(interruptedBook[1]), 450);
      assert.deepEqual(interruptedChapter.uncertain, ['待确认']);
      assert.deepEqual(interruptedChapter.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
        interruptedRoles.map(role => [role, interruptedCast[role] ?? interruptedCast.旁白]));
      const interruptedAudio = await fetch(interruptedChapter.audioUrl, { headers: { cookie } });
      assert.equal(interruptedAudio.status, 200);
      assert.ok(Buffer.from(await interruptedAudio.arrayBuffer()).subarray(44).some(byte => byte !== 0));
      t.diagnostic(JSON.stringify({ provider: interruptedChapter.provider, interruptedRoles, uncertain: interruptedChapter.uncertain,
        firstAudioMs: interruptedChapter.firstAudioMs, duration: interruptedChapter.duration }));

      const englishSource = 'The lamp flickered. Alice said, “Please wait. Then I will open the door.” '
        + '“I will stay. Call me if you need help,” replied Ben.';
      const englishCast = { 旁白: 'en-US-JennyNeural', Alice: 'en-US-AriaNeural', Ben: 'en-US-GuyNeural' };
      const english = await ask({ prompt: '用英文小说模式朗读。\n\n' + englishSource,
        sourceStart: 'The lamp flickered.', sourceEnd: 'replied Ben.', quoteRoles: ['Ben', 'Alice'],
        settings: { provider: 'edge', cast: englishCast } });
      const englishScene = await waitNarration(findTask(english[0]), 450);
      assert.deepEqual(englishScene.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
        [['Alice', englishCast.Alice], ['Ben', englishCast.Ben]]);
      assert.equal(englishScene.script, '旁白｜The lamp flickered. Alice said,\nAlice｜“Please wait. Then I will open the door.”'
        + '\nBen｜“I will stay. Call me if you need help,”\n旁白｜replied Ben.');
      const englishAudio = await fetch(englishScene.audioUrl, { headers: { cookie } });
      assert.equal(englishAudio.status, 200);
      assert.ok(Buffer.from(await englishAudio.arrayBuffer()).subarray(44).some(byte => byte !== 0));
      t.diagnostic(JSON.stringify({ provider: englishScene.provider, englishRoles: Object.keys(englishScene.cast), correctedEnglishAttribution: true,
        firstAudioMs: englishScene.firstAudioMs, duration: englishScene.duration }));
    }
    if (tarball) {
      assert.equal((await voice('edge', 'en-US-JennyNeural')).defaultVoice, 'en-US-JennyNeural');
      assert.equal((await voice('deepseek', 'tide')).defaultVoice, 'tide');
      assert.equal((await voice('edge')).defaultVoice, 'en-US-JennyNeural');
      const official = await voice('deepseek');
      assert.equal(official.defaultVoice, 'tide');
      assert.equal(official.voiceByProvider.edge, 'en-US-JennyNeural');
      await voice('deepseek', 'stella');
      assert.equal((await json('/settings/voice', { provider: 'deepseek', voice: 'en-US-JennyNeural' })).status, 400);
    }
    await access(join(env.DSH_HOME, 'gsv-tts', 'speech-usage.sqlite'));
    const publish = (frame) => fetchRoute('/api/gsv-test/assistant', {
      method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(frame),
    });
    const attemptId = 'speech-fixture:1';
    assert.equal((await publish({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })).status, 200);
    assert.equal((await publish({ type: 'chunk', attemptId, revision: 2, index: 0, time: Date.now(),
      chunk: { type: 'block-start', index: 0, blockType: 'text' } })).status, 200);
    assert.equal((await publish({ type: 'chunk', attemptId, revision: 3, index: 1, time: Date.now(),
      chunk: { type: 'text-delta', index: 0, text: '首句已经可以播了。' } })).status, 200);
    const liveReply = await (await json('/autoplay/poll', { sessionId: 'speech-fixture', sinceSeq: 0 })).json();
    assert.equal(liveReply.attemptId, attemptId, JSON.stringify(liveReply));
    const liveSpeech = await json('/autoplay/speak', { sessionId: 'speech-fixture',
      seq: liveReply.seq, messageId: liveReply.messageId }, { Accept: 'application/x-ndjson' });
    assert.equal(liveSpeech.status, 200);
    assert.match(await liveSpeech.text(), /首句已经可以播了/);
    assert.equal((await publish({ type: 'end', attemptId, revision: 4, index: 2, outcome: { kind: 'abandoned' } })).status, 200);
    const withdrawn = await (await json('/autoplay/poll', { sessionId: 'speech-fixture', sinceSeq: 0 })).json();
    assert.deepEqual(withdrawn.cancelled, [attemptId]);
    assert.equal(withdrawn.messageId, undefined);
    assert.equal((await json('/speak', { sessionId: 'missing', messageId: 'missing' })).status, 404);
    const prepared = await json('/speak', { text: 'isolated fixture' }, { Accept: 'audio/wav' });
    assert.equal(prepared.status, 200, await prepared.clone().text());
    const { streamUrl } = await prepared.json();
    const wav = Buffer.from(await (await fetchRoute(streamUrl, { headers: { cookie } })).arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
    const complete = await (await json('/speak/full', { text: 'isolated fixture' })).json();
    assert.ok(complete.audioUrl);
    assert.equal(providerRequests.get('isolated fixture'), 1);
    const audio = await fetch(complete.audioUrl, { headers: { cookie, Range: 'bytes=44-47' } });
    assert.equal(audio.status, 206);
    assert.deepEqual([...new Uint8Array(await audio.arrayBuffer())], [1, 2, 3, 4]);

    const englishText = 'The lamp is out. Wait here. Mr. Smith will take the next bridge.';
    const packedSpeech = await json('/speak', { text: englishText });
    assert.equal(packedSpeech.status, 200);
    assert.deepEqual((await packedSpeech.json()).segments.map(segment => segment.text),
      ['The lamp is out. Wait here.', 'Mr. Smith will take the next bridge.']);
    const englishSpeech = await json('/speak', { text: englishText }, { Accept: 'application/x-ndjson' });
    assert.equal(englishSpeech.status, 200);
    const rows = (await englishSpeech.text()).trim().split('\n').map(row => JSON.parse(row));
    assert.equal(rows.at(-1).type, 'done', JSON.stringify(rows));
    const spoken = rows.filter(row => row.type === 'segment').map(row => row.text);
    assert.deepEqual(spoken, ['The lamp is out.', 'Wait here.', 'Mr. Smith will take the next bridge.']);
    assert.ok(spoken.every(text => providerRequests.get(text) === 1));

    const cancellable = await json('/speak', { text: 'cancel fixture' }, { Accept: 'audio/wav' });
    const cancellableUrl = (await cancellable.json()).streamUrl;
    const controller = new AbortController();
    const stream = await fetchRoute(cancellableUrl, { headers: { cookie }, signal: controller.signal });
    const reader = stream.body.getReader();
    assert.equal((await reader.read()).done, false);
    controller.abort();
    await reader.cancel().catch(() => {});
    await Promise.race([upstreamClosed.promise, delay(3000, null, { ref: false }).then(() => {
      throw new Error('上游在客户端取消后未关闭');
    })]);
    if (tarball) {
      await voice('deepseek', 'tide');
      await voice('edge');
      const savedPosition = { id: customSecond.id, seconds: 1.25, seenAt: Date.now() };
      assert.ok(customSecond.duration > savedPosition.seconds);
      assert.deepEqual(await (await json('/narration/listening', savedPosition)).json(), { saved: true });
      const originalAudio = await fetch(customSecond.audioUrl, { headers: { cookie }, signal: AbortSignal.timeout(5000) });
      assert.equal(originalAudio.status, 200);
      const savedAudio = Buffer.from(await originalAudio.arrayBuffer());
      const beforeRestart = countRequests() + customRequests.length;

      await stopHost(child);
      let longWav;
      if (process.env.DSH_GSV_TEST_RF64 === '1') {
        const history = join(env.DSH_HOME, 'gsv-tts', 'narration');
        const [record] = await Array.fromAsync(glob(`*/${customSecond.id}.json`, { cwd: history }));
        assert.ok(record);
        longWav = await seedLongWavBook(dirname(join(history, record)));
      }
      child = startHost();
      cookie = await loginHost();

      assert.equal((await (await json('/provider/catalog', {})).json()).current, 'edge');
      assert.equal((await voice('edge')).defaultVoice, 'en-US-JennyNeural');
      assert.equal((await voice('deepseek')).defaultVoice, 'tide');
      const restored = await waitNarration(customFirst.id);
      assert.equal(restored.bookTitle, '港口听书');
      assert.deepEqual(restored.bookCast, mp3Cast);
      assert.deepEqual(restored.chapters.map(({ id, title }) => ({ id, title })),
        customSecond.chapters.map(({ id, title }) => ({ id, title })));
      assert.equal(restored.listening.id, savedPosition.id);
      assert.equal(restored.listening.seconds, savedPosition.seconds);
      const resumeChapter = await waitNarration(restored.listening.id);
      assert.deepEqual(resumeChapter.parts.map(part => part.voice), ['fixture-b', 'fixture-a']);
      const restoredAudio = await fetch(resumeChapter.audioUrl, { headers: { cookie }, signal: AbortSignal.timeout(5000) });
      assert.equal(restoredAudio.status, 200);
      assert.deepEqual(Buffer.from(await restoredAudio.arrayBuffer()), savedAudio);
      assert.equal(countRequests() + customRequests.length, beforeRestart, 'Restoring the audiobook must not synthesize audio');
      t.diagnostic('DSH 重启后保留提供方音色、全书角色表、收听位置和原始音频，未重新合成');
      if (longWav) {
        const initial = await json('/narration/book', { id: longWav.book });
        assert.equal(initial.status, 200, await initial.clone().text());
        const exported = await initial.json();
        assert.equal(exported.format, 'wav');
        assert.equal(exported.chapters, longWav.chapters);
        const bytes = 80 + longWav.chapterBytes * longWav.chapters;
        const head = await fetch(exported.audioUrl, { method: 'HEAD', headers: { cookie } });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('content-length'), String(bytes));
        assert.equal(decodeURIComponent(head.headers.get('content-disposition').split("UTF-8''")[1]), '长篇样书·全书.wav');
        const prefix = await fetch(exported.audioUrl, { headers: { cookie, Range: 'bytes=0-79' } });
        assert.equal(prefix.status, 206);
        assert.equal(Buffer.from(await prefix.arrayBuffer()).toString('ascii', 0, 4), 'RF64');
        await stopHost(child);
        child = startHost();
        cookie = await loginHost();
        const boundary = 80 + 256 * longWav.chapterBytes;
        const range = `bytes=${boundary - 2}-${boundary + 1}`;
        assert.equal((await fetch(exported.audioUrl, { headers: { Range: range } })).status, 401);
        const resumed = await fetch(exported.audioUrl, { headers: { cookie, Range: range } });
        assert.equal(resumed.status, 206);
        assert.equal(resumed.headers.get('content-range'), `bytes ${boundary - 2}-${boundary + 1}/${bytes}`);
        const data = Buffer.from(await resumed.arrayBuffer());
        assert.equal(data.readInt16LE(0), -5678);
        assert.equal(data.readInt16LE(2), 1234);
        assert.equal(countRequests() + customRequests.length, beforeRestart);
        t.diagnostic(`${longWav.chapters} 章、${bytes} 字节的 RF64 全书可下载，重启后同一链接能从 4 GiB 之后继续读取。`);
      }
    }
    if (longAttachmentMode === '1' || longAttachmentMode === 'stress' || longAttachmentMode === 'automatic') {
      assert.ok(tarball);
      const automatic = longAttachmentMode === 'automatic';
      const stress = longAttachmentMode !== '1';
      const total = stress ? 161 : 42;
      const titles = Array.from({ length: total }, (_, index) => `第 ${index + 1} 章 航标记录`);
      const publication = zipFixture([
        ['mimetype', 'application/epub+zip'],
        ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'],
        ['book.opf', '<package version="3.0"><metadata><title>港口航标</title></metadata><manifest>'
          + titles.map((_, index) => `<item id="c${index}" href="c${index}.xhtml" media-type="application/xhtml+xml"/>`).join('')
          + '</manifest><spine>' + titles.map((_, index) => `<itemref idref="c${index}"/>`).join('') + '</spine></package>'],
        ...titles.map((title, index) => [`c${index}.xhtml`,
          `<html><body><h1>${title}</h1><p>小林说：“港口航标记到第 ${index + 1} 个。”</p></body></html>`]),
      ]);
      const attachment = [{ name: '港口航标.epub', base64: publication.toString('base64') }];
      let id;
      if (automatic) {
        holdLongChapter = true;
        const uploaded = performance.now();
        const submission = await ask({ prompt: '直接把整本港口航标生成分角色有声书。', attachments: attachment,
          settings: { provider: 'deepseek', autoRoles: true, cast: { 旁白: 'stella', 林乔: 'tide' }, aliases: { 小林: '林乔' } } });
        assert.equal(submission.length, 1);
        id = findTask(submission[0]);
        assert.ok(id);
        assert.ok(JSON.stringify(submission[0]).includes(`已提交 ${total} 章`));
        const all = await (await fetchRoute(api + '/narration/status?id=' + id, { headers: { cookie } })).json();
        assert.deepEqual(all.chapters.map(chapter => chapter.title), titles);
        assert.equal(all.cast.林乔, 'tide');
        assert.equal(all.chapters.some(chapter => chapter.needsReview), false);
        t.diagnostic(`上传和自动分角提交 ${total} 章用时 ${Math.round(performance.now() - uploaded)} ms。`);
      } else {
        const first = await ask({ prompt: '先保存港口航标的前四十章草稿。', attachments: attachment,
          chapters: titles.slice(0, 40).map(() => ({ quoteRoles: ['陆川'] })),
          settings: { provider: 'deepseek', cast: { 旁白: 'stella', 林乔: 'tide' }, aliases: { 小林: '林乔' }, draft: true } });
        assert.ok(JSON.stringify(first[1]).includes(`附件还有 ${total - 40} 章，续做从第 41 章开始`));
        id = findTask(first[1]);
        assert.ok(id);
        const beforeRestart = countRequests();
        await stopHost(child);
        child = startHost();
        cookie = await loginHost();

        const next = await ask({ prompt: '接着处理港口航标剩下的章节。', from: id, attachments: attachment,
          sourceOptions: { dialogueContext: true, count: 2 },
          chapters: [{ quoteRoles: ['陆川'] }, { quoteRoles: ['陆川'] }] });
        const continuation = JSON.parse(next[0].message.content[0].text);
        assert.deepEqual(continuation.chapters.map(chapter => [chapter.chapter, chapter.title, chapter.quotes[0].role]),
          [[41, titles[40], '林乔'], [42, titles[41], '林乔']]);
        const tailId = findTask(next[1]);
        const draft = await (await fetchRoute(api + '/narration/status?id=' + tailId, { headers: { cookie } })).json();
        assert.equal(draft.chapter, 41);
        assert.equal(draft.cast.林乔, 'tide');
        assert.ok(draft.chapters.every(chapter => chapter.status === 'draft'));
        assert.deepEqual(draft.chapters.map(chapter => chapter.title), titles.slice(0, 42));
        for (let offset = 42; offset < total; offset += 40) {
          const count = Math.min(total - offset, 40);
          const remaining = await ask({ prompt: `继续保存港口航标第 ${offset + 1} 章起的下一批草稿。`, from: id,
            attachments: attachment, sourceOptions: { count },
            chapters: Array.from({ length: count }, () => ({ quoteRoles: ['陆川'] })) });
          const page = JSON.parse(remaining[0].message.content[0].text);
          assert.deepEqual(page.chapters.map(chapter => chapter.title), titles.slice(offset, offset + count));
        }
        assert.equal(countRequests(), beforeRestart);

        const end = await ask({ prompt: '查看港口航标还有哪些章节需要提交。', sourceOnly: true, from: id,
          attachments: attachment, sourceOptions: { dialogueContext: true } });
        assert.deepEqual(JSON.parse(end[0].message.content[0].text).chapters, []);
        holdLongChapter = stress;
        const publish = await json('/narration/book/publish', { id });
        assert.equal(publish.status, 202, await publish.clone().text());
        assert.equal((await publish.json()).chapterCount, total);
      }
      const published = await (await fetchRoute(api + '/narration/status?id=' + id, { headers: { cookie } })).json();
      const openingRequests = () => [...providerRequests.entries()].filter(([text]) => text?.includes('港口航标记到第 1 个。'))
        .reduce((sum, [, count]) => sum + count, 0);
      let openingBeforeRetry;
      if (stress) {
        await Promise.race([longChapterStarted.promise, delay(8000, undefined, { ref: false }).then(() =>
          assert.fail('The second chapter did not enter synthesis'))]);
        const stopped = await json('/narration/book/cancel', { id });
        assert.equal(stopped.status, 200, await stopped.clone().text());
        assert.equal((await stopped.json()).stopped, total - 1);
        const secondPath = api + '/narration/status?id=' + published.chapters[1].id;
        for (let attempt = 0; attempt < 80; attempt++) {
          const status = await (await fetchRoute(secondPath, { headers: { cookie } })).json();
          if (status.status === 'cancelled') break;
          await delay(50);
        }
        assert.ok([...providerRequests.keys()].every(text => !/^第 3 章 航标记录/u.test(text)));
        openingBeforeRetry = openingRequests();
        assert.equal(openingBeforeRetry, 1);
        holdLongChapter = false;
        const retry = await json('/narration/book/retry', { id });
        assert.equal(retry.status, 202, await retry.clone().text());
        assert.equal((await retry.json()).chapterCount, total - 1);
      }
      const current = await (await fetchRoute(api + '/narration/status?id=' + id, { headers: { cookie } })).json();
      const tail = await waitNarration(current.chapters.at(-1).id, 500);
      assert.deepEqual(tail.chapters.map(chapter => chapter.status), titles.map(() => 'complete'));
      assert.equal(tail.chapters[0].id, published.chapters[0].id);
      if (openingBeforeRetry !== undefined) assert.equal(openingRequests(), openingBeforeRetry);
      assert.equal(tail.parts.find(part => part.role === '林乔')?.voice, 'tide');
      if (process.env.DSH_GSV_TEST_M4B === '1') {
        const m4b = await exportM4b(tail.id, stress ? 1.25 : undefined);
        if (stress) assert.equal(m4b.speed, 1.25);
        const response = await fetch(m4b.audioUrl, { headers: { cookie } });
        assert.equal(response.status, 200);
        const file = join(root, 'long-attachment.m4b');
        const beforeRestart = Buffer.from(await response.arrayBuffer());
        await writeFile(file, beforeRestart);
        const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries',
          'chapter_tags=title', '-of', 'json', file], { timeout: 15000, windowsHide: true });
        assert.deepEqual(JSON.parse(stdout).chapters.map(chapter => chapter.tags.title), titles);
        const requestsBeforeRestart = countRequests();
        await stopHost(child);
        child = startHost();
        cookie = await loginHost();
        const statusPath = api + '/narration/book/encoding?' + new URLSearchParams({
          id: tail.id, version: m4b.version, speed: m4b.speed,
        });
        assert.deepEqual(await (await fetchRoute(statusPath, { headers: { cookie } })).json(), { status: 'ready' });
        assert.equal((await fetch(m4b.audioUrl, { headers: { Range: 'bytes=-64' } })).status, 401);
        const resumed = await fetch(m4b.audioUrl, { headers: { cookie, Range: 'bytes=-64' } });
        assert.equal(resumed.status, 206);
        assert.equal(resumed.headers.get('content-range'), `bytes ${beforeRestart.length - 64}-${beforeRestart.length - 1}/${beforeRestart.length}`);
        assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), beforeRestart.subarray(-64));
        assert.equal(countRequests(), requestsBeforeRestart);
        t.diagnostic(`${total} 章 M4B 重启后立即可下载，原下载链接可继续读取同一个文件`);
      }
      t.diagnostic(automatic ? `一次工具调用从原始 EPUB 自动分角并提交 ${total} 章，使用已知别名和指定音色。停止后仅重做未完成章节。`
        : `${total} 章附件从第 41 章接续，重启后保留角色别名、音色和章号。${stress ? '一次发布全部草稿，停止后仅重做未完成章节。' : ''}`);
    }
    if (tarball) {
      const file = epub3Fixture({ cover: epubTestPng });
      const provider = process.env.DSH_GSV_TEST_LIVE_EDGE === '1' ? 'edge' : 'deepseek';
      const path = api + '/narration/book/upload?' + new URLSearchParams({ name: '渡口夜航.epub', provider });
      const init = { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file };
      assert.equal((await fetchRoute(path, init)).status, 401);
      const started = performance.now();
      const uploaded = await fetchRoute(path, { ...init, headers: { ...init.headers, Origin: origin, cookie } });
      assert.equal(uploaded.status, 202, await uploaded.clone().text());
      const submittedMs = Math.round(performance.now() - started);
      const book = await uploaded.json();
      assert.equal(book.bookTitle, '渡口夜航');
      assert.equal(book.chapterCount, 2);
      assert.equal(book.remainingUploadChapters, 0);
      const firstPlayableMs = await firstPlayable(book.id, 24000, started);
      const first = await waitNarration(book.id, 250);
      const last = await waitNarration(first.chapters[1].id, 250);
      if (provider === 'edge') assert.match(first.cast.旁白, /^zh-CN-/u);
      assert.deepEqual(last.chapters.map(({ title }) => title), ['灯笼', '码头']);
      const actors = [first.parts.find(part => part.role === '林乔')?.voice, last.parts.find(part => part.role === '陆川')?.voice];
      assert.ok(actors.every(Boolean));
      assert.notEqual(actors[0], actors[1]);
      await loadNarrationWav(last.audioUrl, 24000);
      if (process.env.DSH_GSV_TEST_M4B === '1') {
        const m4b = await exportM4b(first.id);
        const response = await fetch(m4b.audioUrl, { headers: { cookie } });
        assert.equal(response.status, 200);
        const media = join(root, 'workbench-upload.m4b');
        await writeFile(media, Buffer.from(await response.arrayBuffer()));
        await verifyEpubCover(media);
        if (process.env.DSH_GSV_TEST_UPLOAD_OUTPUT) {
          await writeFile(process.env.DSH_GSV_TEST_UPLOAD_OUTPUT, await readFile(media));
        }
      }
      t.diagnostic(JSON.stringify({ source: 'workbench EPUB upload', provider, submittedMs, firstPlayableMs,
        chapters: last.chapters.map(({ title }) => title), actors, completedMs: Math.round(performance.now() - started) }));
    }
    if (liveConfigPath) {
      assert.ok(tarball && process.env.DSH_GSV_TEST_M4B === '1', 'Live local verification needs the packaged plugin and FFmpeg');
      const { installDir, gsvModelManifest, voices, gsvCast, customBaseUrl, customCast, outputDir } =
        JSON.parse(await readFile(liveConfigPath, 'utf8'));
      const compatible = new URL(customBaseUrl);
      assert.equal(compatible.protocol, 'http:');
      assert.equal(compatible.hostname, '127.0.0.1');
      assert.ok(!compatible.username && !compatible.password && !compatible.search && !compatible.hash);
      const service = await localServer();
      const gsvUrl = `http://127.0.0.1:${service.address().port}`;
      await new Promise(done => service.close(done));
      await stopHost(child);
      await writeFile(join(env.DSH_HOME, 'profiles', 'web', 'cordis.patch.yml'), JSON.stringify([{
        id: 'dsh-gsv-tts', config: { ...config, provider: 'gsv', defaultVoice: gsvCast.旁白, voices, engineMode: 'eco',
          apiUrl: gsvUrl, installDir, gsvModelManifest, customBaseUrl, customModel: 'kokoro', autoPlay: false, timeout: 90000 },
      }]));
      child = startHost();
      cookie = await loginHost();
      const engineStatusPath = api + '/engine/status';
      assert.equal((await (await fetchRoute(engineStatusPath, { headers: { cookie } })).json()).running, false);
      const output = outputDir || root;
      const automatic = process.env.DSH_GSV_TEST_LIVE_AUTO === '1';
      const localMarking = !automatic && Boolean(process.env.DSH_GSV_TEST_LOCAL_NOVEL_LLAMA && process.env.DSH_GSV_TEST_LOCAL_NOVEL_MODEL);
      const sourceOnly = await ask({ prompt: '只查看本地 GSV 的这本小说目录。', attachments: epub, sourceOnly: true });
      assert.match(JSON.stringify(sourceOnly[0]), /渡口夜航/u);
      assert.equal((await (await fetchRoute(engineStatusPath, { headers: { cookie } })).json()).running, false);
      try {
        for (const [kind, cast, sampleRate] of [['gsv', gsvCast, 32000], ['custom', customCast, 24000]]) {
          const begin = performance.now();
          const requestedAt = Date.now();
          const prepareGsv = kind === 'gsv' && process.env.DSH_GSV_TEST_GSV_BASELINE !== '1'
            && (!automatic || process.env.DSH_GSV_TEST_GSV_PREPARE === '1');
          const result = await ask({
            prompt: `请用 ${kind} 的男声和女声把附带的 EPUB 生成有声书。`, attachments: epub, localMarking,
            ...(automatic ? { sourceOptions: { discoverSpeakers: true, prepareGsv }, discoveredVoices: [cast.林乔, cast.陆川] }
              : { sourceOptions: { dialogueContext: true, count: 2, knownRoles: ['林乔', '陆川'], prepareGsv },
                chapters: [{ quoteRoles: ['陆川'] }, { quoteRoles: ['林乔'] }] }),
            settings: { provider: kind, pauseMs: 250,
              ...(automatic ? { autoRoles: true, cast: { 旁白: cast.旁白 } } : { cast }) },
          });
          assert.equal(result.length, 2);
          if (automatic) {
            const scan = JSON.parse(result[0].message.content[0].text).speakerScan;
            assert.deepEqual(scan.candidates.map(({ name }) => name), ['林乔', '陆川']);
          }
          const chapterId = findTask(result.at(-1));
          assert.ok(chapterId);
          const agentReplyMs = Math.round(performance.now() - begin);
          const firstPlayableMs = await firstPlayable(chapterId, sampleRate, begin);
          const first = await waitNarration(chapterId, 650);
          const second = await waitNarration(first.chapters[1].id, 650);
          const elapsedMs = Math.round(performance.now() - begin);
          const device = kind === 'gsv'
            ? (await (await fetchRoute(engineStatusPath, { headers: { cookie } })).json()).diagnostics?.device : undefined;
          if (kind === 'gsv' && process.env.DSH_GSV_TEST_GSV_DEVICE) {
            assert.equal(device, process.env.DSH_GSV_TEST_GSV_DEVICE);
          }
          assert.equal(first.provider, kind);
          assert.equal(second.provider, kind);
          assert.equal(first.bookTitle, '渡口夜航');
          assert.deepEqual([first.parts.find(part => part.text.includes('我把灯带来了'))?.voice,
            second.parts.find(part => part.text.includes('船到了'))?.voice], [cast.林乔, cast.陆川]);
          assert.ok([first, second].every(chapter => chapter.parts.every(part => part.voice === cast[part.role])));
          assert.equal(new Set([...first.parts, ...second.parts].map(part => part.voice)).size, 3);
          const raw = await json('/narration/book', { id: first.id });
          assert.equal(raw.status, 200, await raw.clone().text());
          const { audioUrl } = await raw.json();
          const wavResponse = await fetch(audioUrl, { headers: { cookie } });
          assert.equal(wavResponse.status, 200);
          const wav = Buffer.from(await wavResponse.arrayBuffer());
          assert.equal(wav.readUInt32LE(24), sampleRate);
          assert.equal(wav.readUInt32LE(40), wav.length - 44);
          assert.ok(wav.subarray(44).some(byte => byte !== 0));
          const m4b = await exportM4b(first.id);
          const download = await fetch(m4b.audioUrl, { headers: { cookie } });
          assert.equal(download.status, 200);
          const path = join(output, `novel-dsh-epub-${kind}.m4b`);
          await writeFile(path, Buffer.from(await download.arrayBuffer()));
          await verifyEpubCover(path);
          const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries',
            'format=duration:format_tags=title:chapter_tags=title', '-of', 'json', path], { timeout: 15000, windowsHide: true });
          const info = JSON.parse(stdout);
          assert.equal(info.format.tags.title, '渡口夜航');
          assert.deepEqual(info.chapters.map(chapter => chapter.tags.title), ['灯笼', '码头']);
          const sceneReply = await ask({
            prompt: `用 ${kind} 小说模式朗读。\n\n林乔说：“把信给我。”陆川回答：“我已经收好了。”`,
            sourceStart: '林乔说：', sourceEnd: '我已经收好了。”', quoteRoles: ['陆川', '林乔'],
            settings: { provider: kind, cast },
          });
          const scene = await waitNarration(findTask(sceneReply[0]), 350);
          assert.deepEqual(scene.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
            [['林乔', cast.林乔], ['陆川', cast.陆川]]);
          const lineAuditionMs = await auditionLine(scene, '我已经收好了。', cast.林乔, { 陆川: cast.林乔 });
          const revised = await reviseBookPronunciation(first, sampleRate);
          const history = join(env.DSH_HOME, 'gsv-tts', 'narration');
          const [record] = await Array.fromAsync(glob(`*/${first.id}.json`, { cwd: history }));
          const { renderStarted } = JSON.parse(await readFile(join(history, record), 'utf8'));
          assert.ok(Number.isFinite(renderStarted) && Number.isFinite(first.firstAudioMs));
          const report = { provider: kind, device, autoRoles: automatic, localMarking, prepareGsv, elapsedMs, firstAudioMs: first.firstAudioMs,
            firstAudioFromRequestMs: renderStarted + first.firstAudioMs - requestedAt, agentReplyMs, firstPlayableMs,
            chapters: first.chapters.map(chapter => chapter.title), voices: cast, duration: Number(info.format.duration),
            sceneFirstAudioMs: scene.firstAudioMs, lineAuditionMs, coverPreserved: true, ...revised };
          if (outputDir) await writeFile(join(output, `novel-dsh-epub-${kind}.json`), JSON.stringify(report, null, 2) + '\n');
          t.diagnostic(JSON.stringify(report));
          if (process.env.DSH_GSV_TEST_WORKBENCH_BACKENDS === '1') {
            const uploaded = await fetchRoute(api + '/narration/book/upload?'
              + new URLSearchParams({ name: '渡口夜航.epub', provider: kind }), {
              method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/octet-stream' },
              body: Buffer.from(epub[0].base64, 'base64'),
            });
            assert.equal(uploaded.status, 202, await uploaded.clone().text());
            const book = await uploaded.json();
            const chapter = await waitNarration(book.id, 720);
            const tail = await waitNarration(chapter.chapters[1].id, 720);
            assert.deepEqual(tail.chapters.map(({ title }) => title), ['灯笼', '码头']);
            const actors = [chapter.parts.find(part => part.role === '林乔')?.voice, tail.parts.find(part => part.role === '陆川')?.voice];
            assert.ok(actors.every(Boolean));
            assert.notEqual(actors[0], actors[1]);
            await loadNarrationWav(tail.audioUrl, sampleRate);
            t.diagnostic(JSON.stringify({ source: 'workbench EPUB upload', provider: kind, actors, chapters: book.chapterCount }));
          }
        }
        if (liveSceneBenchmark) {
          const script = (await readFile(new URL('./fixtures/narration-benchmark.txt', import.meta.url), 'utf8')).trim();
          const source = script.split(/\r?\n/u).map(row => row.slice(row.indexOf('｜') + 1)).join('\n');
          const chars = source.replaceAll('\n', '').length;
          const providers = [['gsv', gsvCast, 32000, 10000, 60000], ['custom', customCast, 24000]];
          if (process.env.DSH_GSV_TEST_LIVE_EDGE === '1') providers.push(['edge',
            { 旁白: 'zh-CN-YunyangNeural', 陆川: 'zh-CN-YunxiNeural', 林乔: 'zh-CN-XiaoxiaoNeural' }, 24000, 5000, 20000]);
          const runs = [];
          const engineStatus = async () => (await (await fetchRoute(engineStatusPath, { headers: { cookie } })).json());
          for (const [kind, cast, sampleRate, firstTargetMs, totalTargetMs] of providers) {
            if (kind === 'gsv') {
              const stopped = await json('/engine/stop', {});
              assert.equal(stopped.status, 200);
              assert.equal((await engineStatus()).running, false);
            }
            const submit = () => ask({ prompt: `用 ${kind} 朗读这段三角色小说。\n\n${source}`, script,
              settings: { provider: kind, cast } });
            const started = performance.now();
            const id = findTask((await submit())[0]);
            const firstPlayableMs = await firstPlayable(id, sampleRate, started);
            const scene = await waitNarration(id, 1200);
            const totalMs = Math.round(performance.now() - started);
            const wav = await loadNarrationWav(scene.audioUrl, sampleRate);
            assert.equal(scene.script.replace(/\r\n/gu, '\n'), script.replace(/\r\n/gu, '\n'));
            assert.equal(new Set(scene.parts.map(part => part.voice)).size, 3);
            assert.ok(scene.parts.every(part => part.voice === cast[part.role]));
            const device = kind === 'gsv' ? (await engineStatus()).diagnostics?.device : undefined;
            const run = { provider: kind, device, chars, roles: 3, parts: scene.parts.length, firstPlayableMs, totalMs,
              audioSeconds: scene.duration, firstTargetMs, totalTargetMs,
              ...(firstTargetMs ? { firstTargetMet: firstPlayableMs <= firstTargetMs, totalTargetMet: totalMs <= totalTargetMs } : {}) };
            if (kind === 'gsv') {
              assert.equal((await json('/engine/stop', {})).status, 200);
              const replayStart = performance.now();
              const replay = await waitNarration(findTask((await submit())[0]));
              const cached = await loadNarrationWav(replay.audioUrl, sampleRate);
              assert.deepEqual(cached, wav);
              assert.equal((await engineStatus()).running, false);
              run.cachedReplayMs = Math.round(performance.now() - replayStart);
            }
            if (outputDir) {
              let offset = 44;
              run.ranges = scene.parts.map(({ role, duration, pauseBefore }) => {
                offset += Math.round((pauseBefore ?? 0) * sampleRate) * 2;
                const length = Math.round(duration * sampleRate) * 2;
                const range = { role, offset, length, sampleRate };
                offset += length;
                return range;
              });
              assert.equal(offset, wav.length);
              run.file = 'novel-dsh-scene-' + kind + '.wav';
              await writeFile(join(output, run.file), wav);
            }
            runs.push(run);
            const { ranges, ...timing } = run;
            t.diagnostic(JSON.stringify(timing));
          }
          if (outputDir) await writeFile(join(output, 'novel-dsh-scene-benchmark.json'), JSON.stringify(runs, null, 2) + '\n');
        }
        if (liveRecovery) {
          const text = await readFile(new URL('./fixtures/narration-book.md', import.meta.url), 'utf8');
          const titles = ['石阶', '河埠', '船棚', '沙洲', '回程'];
          const begin = performance.now();
          const result = await ask({
            prompt: '请把这本小说用 GSV 生成有声书，男女主角和旁白分别使用不同音色。',
            attachments: [{ name: '渡口旧信.md', text }], localMarking,
            sourceOptions: { dialogueContext: true, count: titles.length, knownRoles: ['林乔', '陆川'], prepareGsv: true },
            chapters: titles.map(() => ({ quoteRoles: ['陆川', '林乔'] })),
            settings: { provider: 'gsv', cast: gsvCast, pauseMs: 250 },
          });
          const getChapter = async id => {
            const response = await fetchRoute(api + '/narration/status?id=' + id, { headers: { cookie } });
            assert.equal(response.status, 200);
            return response.json();
          };
          const getAudio = async url => {
            const response = await fetch(url, { headers: { cookie }, signal: AbortSignal.timeout(10000) });
            assert.equal(response.status, 200);
            return Buffer.from(await response.arrayBuffer());
          };
          const first = await waitNarration(findTask(result[1]), 650);
          assert.deepEqual(first.chapters.map(chapter => chapter.title), titles);
          const secondId = first.chapters[1].id;
          const original = await getAudio(first.audioUrl);
          let partial;
          for (let attempt = 0; attempt < 750; attempt++) {
            partial = await getChapter(secondId);
            if (partial.ready > 0 || partial.status === 'failed') break;
            await delay(40);
          }
          assert.equal(partial.status, 'rendering', partial.error);
          const clip = partial.parts[0];
          assert.ok(clip.duration > 2, 'The bookmark must be far enough into the chapter to show in the browser');
          const listenAt = clip.duration / 2;
          const playback = await getAudio(clip.url);
          assert.ok(playback.subarray(44).some(byte => byte !== 0));
          assert.deepEqual(await (await json('/narration/listening', {
            id: secondId, seconds: listenAt, seenAt: Date.now(),
          })).json(), { saved: true });
          const beforeRestartMs = Math.round(performance.now() - begin);

          await stopHost(child);
          child = startHost();
          cookie = await loginHost();

          const restored = await getChapter(secondId);
          assert.equal(restored.status, 'failed');
          assert.match(restored.error, /应用关闭中断/u);
          assert.equal(restored.chapters[0].id, first.id);
          assert.equal(restored.chapters[0].status, 'complete');
          assert.equal(restored.listening.seconds, listenAt);
          assert.deepEqual(await getAudio((await getChapter(first.id)).audioUrl), original);
          const preview = await getAudio(restored.previewUrl);
          assert.deepEqual(preview.subarray(44, playback.length), playback.subarray(44));

          const retry = await json('/narration/book/retry', { id: first.id });
          assert.equal(retry.status, 202, await retry.clone().text());
          const retried = await retry.json();
          assert.notEqual(retried.id, secondId);
          assert.equal(retried.chapterCount, titles.length - 1);
          const resumed = await waitNarration(retried.id, 650);
          assert.equal(resumed.listening.id, resumed.id);
          assert.equal(resumed.listening.seconds, listenAt);
          assert.equal(resumed.listening.revised, false);
          const audio = await getAudio(resumed.audioUrl);
          assert.deepEqual(audio.subarray(44, preview.length), preview.subarray(44));
          await waitNarration(resumed.chapters.at(-1).id, 950);
          const completed = (await getChapter(first.id)).chapters;
          for (const entry of completed) {
            const chapter = await getChapter(entry.id);
            assert.equal(chapter.status, 'complete');
            assert.deepEqual(chapter.parts.filter(part => part.role !== '旁白').map(part => [part.role, part.voice]),
              [['陆川', gsvCast.陆川], ['林乔', gsvCast.林乔]]);
          }
          assert.equal(completed[0].id, first.id);
          const m4b = await exportM4b(first.id);
          const path = join(output, 'novel-dsh-gsv-recovery.m4b');
          await writeFile(path, await getAudio(m4b.audioUrl));
          const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries',
            'format=duration:format_tags=title:chapter_tags=title', '-of', 'json', path], { timeout: 15000, windowsHide: true });
          const info = JSON.parse(stdout);
          assert.equal(info.format.tags.title, '渡口旧信');
          assert.deepEqual(info.chapters.map(chapter => chapter.tags.title), titles);
          const report = { provider: 'gsv', localMarking, chars: text.length, chapters: titles,
            openingFirstAudioMs: first.firstAudioMs, beforeRestartMs, elapsedMs: Math.round(performance.now() - begin),
            duration: Number(info.format.duration), reusedParts: restored.ready, preservedPositionSeconds: listenAt };
          if (outputDir) await writeFile(join(output, 'novel-dsh-gsv-recovery.json'), JSON.stringify(report, null, 2) + '\n');
          t.diagnostic(JSON.stringify(report));
        }
      } finally {
        const stop = await json('/engine/stop', {});
        assert.equal(stop.status, 200);
        assert.equal((await stop.json()).running, false);
      }
    }
  } finally {
    firstNarrationAllowed.resolve();
    await stopHost(child);
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
  }
});
