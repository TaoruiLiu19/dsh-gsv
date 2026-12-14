import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { EngineManager, enginePaths } from '../lib/engine-manager.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { GsvProvider } from '../lib/providers/gsv.js';
import { TTSService } from '../lib/tts.service.js';

const fakeEngine = String.raw`
import argparse
import base64
import json
import os
import struct
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--models_dir', required=True, type=Path)
parser.add_argument('--port', required=True, type=int)
parser.add_argument('--skip-startup-trial', action='store_true')
parser.add_argument('--wait-for-model-verification', action='store_true')
args = parser.parse_args()
if args.wait_for_model_verification and sys.stdin.buffer.read(1) != b'1':
    raise SystemExit('Missing model verification')
assert args.models_dir.is_absolute() and args.models_dir.is_dir()
assert Path('pyproject.toml').is_file()
with Path('launches.txt').open('a') as f:
    print('launch', file=f)
    if hint := os.environ.get('DSH_GSV_INITIAL_PROMPT'):
        Path('startup-prompt.json').write_text(hint, encoding='utf-8')
time.sleep(0.4)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get('Authorization') != 'Bearer ' + os.environ['DSH_GSV_ENGINE_TOKEN']:
            self.send_error(401)
            return
        if args.wait_for_model_verification:
            print('Logging continues after startup', flush=True)
        content = json.dumps({'message': 'DSH-GSV-TTS Stream API', 'diagnostics': {
            'device': 'cuda:0', 'cudaAvailable': True, 'cudaVersion': '12.6',
            'trial': 'pending' if args.skip_startup_trial else 'passed', 'trialMessage': '',
        }}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        if self.headers.get('Authorization') != 'Bearer ' + os.environ['DSH_GSV_ENGINE_TOKEN']:
            self.send_error(401)
            return
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/warmup':
            with Path('warmups.txt').open('a', encoding='utf-8') as f:
                print(request['prompt_text'], file=f)
            payload = b'{"ok":true}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if self.path != '/tts/stream':
            self.send_error(404)
            return
        audio = base64.b64encode(struct.pack('<f', .1) * 3200).decode()
        payload = ('event: audio\ndata: ' + json.dumps({'audio': audio, 'sample_rate': 32000}) +
                   '\n\nevent: done\ndata: {"total_duration":0.1}\n\n').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

server = HTTPServer(('127.0.0.1', args.port), Handler)
if args.wait_for_model_verification:
    print('DSH_GSV_READY', flush=True)
server.serve_forever()
`;

test('统一启动器在含空格的目录启动，拒绝无凭据请求并停止子进程', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh gsv engine '));
  const paths = enginePaths(root);
  let engine;
  let audio;
  let tasks;
  try {
    await mkdir(paths.source, { recursive: true });
    await mkdir(paths.models, { recursive: true });
    await writeFile(join(paths.source, 'pyproject.toml'), '[project]\nname = "fake-engine"\n');
    const script = join(root, 'fake engine.py');
    await writeFile(script, fakeEngine);
    execFileSync('python', ['-m', 'venv', '--without-pip', paths.venv], { timeout: 12_000, windowsHide: true });
    const reservation = createServer();
    reservation.listen({ host: '127.0.0.1', port: 0 });
    await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise(done => reservation.close(done));
    const apiUrl = `http://127.0.0.1:${port}`;
    engine = new EngineManager(() => ({ apiUrl, installDir: root }), script);
    const missing = await engine.start(undefined, t.signal);
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.missingModels, ['s1v3.ckpt', 's2Gv2ProPlus.pth']);
    await writeFile(join(paths.models, missing.missingModels[0]), '');
    assert.deepEqual((await engine.start()).missingModels, missing.missingModels);
    await Promise.all(missing.missingModels.map(file => writeFile(join(paths.models, file), 'stub model')));
    const first = engine.start(undefined, t.signal);
    const [started, joined] = await Promise.all([first, engine.start()]);
    assert.deepEqual(joined, started);
    assert.equal(started.ok, true, started.message);
    assert.deepEqual(started.diagnostics, { device: 'cuda:0', cudaAvailable: true, cudaVersion: '12.6', trial: 'pending', trialMessage: '' });
    assert.equal((await fetch(apiUrl)).status, 401);
    assert.equal((await engine.stop()).running, false);

    const config = snapshotConfig({ provider: 'gsv', apiUrl, installDir: root, voices: [{
      name: 'actor', speakerAudioPath: 'reference.wav', promptAudioPath: 'reference.wav', promptText: '试音。',
    }] });
    const log = join(paths.source, 'launches.txt');
    const launches = async () => (await readFile(log, 'utf8')).trim().split(/\r?\n/u).length;
    assert.equal(await launches(), 1);
    assert.equal(await engine.startForNarration({ ...config, apiUrl: 'https://example.invalid/gsv' }, t.signal), false);
    audio = new AudioStore(undefined, 'narration-demand-start', root);
    const boots = [];
    const gsv = new GsvProvider({
      getConfig: () => config,
      headers: url => engine.headers(url),
      startNarrationEngine(cfg, signal, prompt) {
        boots.push(signal);
        return engine.startForNarration(cfg, signal, prompt);
      },
    });
    const tts = new TTSService(() => config, audio, { gsv });
    tasks = new NarrationTasks(() => config, tts, audio);
    const waitFor = async (check, message) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const value = await check();
        if (value) return value;
        await delay(20);
      }
      assert.fail(message);
    };
    const draft = tasks.start({ draft: true, script: '甲｜草稿先保存。' });
    assert.equal(tasks.status(draft.id).status, 'draft');
    assert.equal(boots.length, 0);
    const abandoned = tasks.start({ script: '甲｜取消这章。' }).id;
    const active = tasks.start({ script: '甲｜保留这章。\n乙｜另一角色' }).id;
    await waitFor(() => boots.length === 2, 'Both callers should share the cold start');
    tasks.cancel(abandoned);
    await waitFor(() => tasks.status(active).status !== 'rendering', 'The other chapter did not finish');
    assert.equal(tasks.status(active).status, 'complete', tasks.status(active).error);
    assert.equal(tasks.status(active).ready, 2);
    assert.equal(tasks.status(abandoned).status, 'cancelled');
    assert.equal(await launches(), 2);
    assert.deepEqual(JSON.parse(await readFile(join(paths.source, 'startup-prompt.json'), 'utf8')), ['reference.wav', '试音。']);

    assert.equal((await engine.stop()).running, false);
    const replay = tasks.start({ from: active }).id;
    await waitFor(() => tasks.status(replay).status !== 'rendering', 'The cached chapter did not finish');
    assert.equal(tasks.status(replay).status, 'complete', tasks.status(replay).error);
    assert.equal(boots.length, 2);
    assert.equal(await launches(), 2);

    const cancelled = tasks.start({ script: '甲｜冷启动期间停止。' }).id;
    await waitFor(async () => await launches() === 3, 'The child did not launch for the last caller');
    tasks.cancel(cancelled);
    await waitFor(() => tasks.status(cancelled).status === 'cancelled', 'The cancelled task did not finish');
    const checked = await engine.start(undefined, t.signal, { startupTrial: true });
    assert.equal(checked.diagnostics?.trial, 'passed');
    assert.equal(await launches(), 4);
    assert.equal((await engine.stop()).running, false);

    const warmer = new AbortController();
    const prewarm = tts.warmupNarrationVoices(config.voices, config, warmer.signal);
    const ready = assert.rejects(prewarm, { name: 'AbortError' });
    await waitFor(async () => await launches() === 5, 'The cold warmup did not start the engine');
    const chapter = tasks.start({ script: '甲｜预热还在进行时开始生成。' }).id;
    await waitFor(() => boots.length === 5, 'Synthesis did not join the warmup startup');
    warmer.abort();
    await ready;
    await waitFor(() => tasks.status(chapter).status !== 'rendering', 'Synthesis did not survive cancelling warmup');
    assert.equal(tasks.status(chapter).status, 'complete', tasks.status(chapter).error);
    assert.equal(await launches(), 5);
    assert.equal((await engine.stop()).running, false);

    const warmed = await tts.warmupNarrationVoices(config.voices, config, t.signal);
    assert.deepEqual(warmed.map(({ voice, ok }) => [voice, ok]), [['actor', true]]);
    assert.equal((await readFile(join(paths.source, 'warmups.txt'), 'utf8')).trim(), '试音。');
    assert.equal(await launches(), 6);
    assert.equal((await engine.stop()).running, false);

    const manifest = join(root, 'model-manifest.json');
    const hash = createHash('sha256').update('stub model').digest('hex');
    const hashes = Object.fromEntries(missing.missingModels.map(file => [file, hash]));
    const writeManifest = files => writeFile(manifest, JSON.stringify({ version: 'fixture', files }));
    const verified = { ...config, gsvModelManifest: manifest };
    await writeManifest({ ...hashes, 's1v3.ckpt': '0'.repeat(64) });
    const rejected = await engine.start(verified, t.signal);
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /SHA-256 不匹配/u);
    assert.equal(await launches(), 6);
    assert.equal((await engine.status(verified)).running, false);
    await writeManifest(hashes);
    const accepted = await engine.start(verified, t.signal);
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(await launches(), 7);
    assert.equal((await engine.stop()).running, false);
    assert.match(await readFile(paths.log, 'utf8'), /Logging continues after startup/u);

    await t.test('冷启动允许五分钟，超时后清理托管进程和凭据', async t => {
      const deadline = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      // Advance only the cold-start deadline. Keep HTTP and cleanup timers real.
      t.mock.method(AbortSignal, 'timeout', ms => ms === 300_000 ? deadline.signal : timeout(ms));
      const pending = engine.start({ ...config, timeout: 1 }, t.signal);
      await waitFor(() => Boolean(engine.headers(apiUrl).Authorization), 'No child was launched');
      deadline.abort();
      const result = await pending;
      assert.equal(result.ok, false);
      assert.match(result.message, /等待引擎就绪超时.*300 秒/u);
      assert.equal(Boolean(engine.headers(apiUrl).Authorization), false);
      assert.equal((await engine.status()).running, false);
    });

    await writeFile(script, "print('DSH_GSV_READY', flush=True)\nraise SystemExit(1)\n");
    const unready = await engine.start(undefined, t.signal);
    assert.equal(unready.ok, false);
    assert.match(unready.message, /退出码 1/u);
    assert.match(await readFile(paths.log, 'utf8'), /DSH_GSV_READY/u);
  } finally {
    await tasks?.dispose();
    audio?.dispose();
    await engine?.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 2 });
  }
});

test('托管子进程拒绝正常退出时强制终止并等待退出确认', async () => {
  const { EventEmitter } = await import('node:events');
  const engine = new EngineManager(() => ({}));
  const signals = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null,
    kill(signal) {
      signals.push(signal);
      if (signal === 'SIGTERM') this.emit('error', new Error('ignored'));
      else { this.signalCode = signal; this.emit('exit', null, signal); }
    },
  });
  engine.child = { process: child };
  await engine.terminate();
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});
