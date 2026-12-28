import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { registerPlaybackRoutes } from '../lib/playback-routes.js';
import { narrationStyle } from '../lib/narration-theme.js';
import { narrationScript } from '../lib/narration-page.js';
import { characterFiles } from '../lib/companion/atlas.js';

async function workbench(t) {
  const root = await mkdtemp(join(tmpdir(), 'gsv-preflight-'));
  const audio = new AudioStore(undefined, 'studio', root);
  const config = () => snapshotConfig({ provider: 'edge' });
  const narration = new NarrationTasks(config, {}, audio);
  const routes = new Map();
  const dispose = [];
  registerPlaybackRoutes({ effect(fn) { dispose.push(fn()); }, on() {}, connection: {
    fetch: { register(r) { routes.set(r.path, r); } }
  } }, { config, audio, narration });
  t.after(async () => {
    dispose.forEach(fn => fn());
    await narration.dispose();
    audio.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return async (path, data, init = {}) => {
    const url = new URL('http://localhost/api/dsh-gsv-tts/narration/' + path);
    const upload = typeof data === 'string';
    return routes.get(url.pathname).fetch(new Request(url, data === undefined ? init : {
      method: 'POST', headers: { 'Content-Type': upload ? 'application/octet-stream' : 'application/json' },
      body: upload ? data : JSON.stringify(data),
    }));
  };
}

test('预览与草稿分配相同三声，预览不会生成、写入书库或返回引擎配置', async t => {
  const request = await workbench(t);
  const data = { source: '男生开口：“船快到了。”女生反问，“你确定吗？”', autoRoles: true };
  const preview = await (await request('preview', data)).json();
  assert.deepEqual(Object.keys(preview).sort(), ['cast', 'provider', 'script', 'sharedVoices', 'total']);
  assert.equal(new Set(Object.values(preview.cast)).size, 3);
  assert.deepEqual(await (await request('library')).json(), []);
  const draft = await (await request('start', { ...data, draft: true })).json();
  assert.deepEqual(preview.cast, draft.cast);
  assert.equal(preview.total, draft.total);
  assert.equal(draft.status, 'draft');
  assert.equal((await (await request('library')).json()).length, 1);
  const failed = await request('preview', { script: 'A | Hi\nB | ' });
  assert.equal(failed.status, 400);
  assert.match((await failed.json()).message, /第 2 行/u);
});

test('导入书籍可以只建草稿，所有章节等待用户确认', async t => {
  const request = await workbench(t);
  const book = await request('book/upload?name=test.txt&draft=1', '第一章 抵达\n船靠岸了。\n\n第二章 清晨\n雨停了。');
  assert.equal(book.status, 202);
  const created = await book.json();
  const detail = await (await request('status?id=' + created.id)).json();
  assert.deepEqual(detail.chapters.map(c => c.status), ['draft', 'draft']);
  assert.equal(detail.ready, 0);
});

test('工作台脚本可解析，安装包内三声样片可直接播放', async t => {
  assert.doesNotThrow(() => new Function(narrationScript));
  const request = await workbench(t);
  const sample = await request('demo.mp3');
  assert.equal(sample.headers.get('content-type'), 'audio/mpeg');
  const full = Buffer.from(await sample.arrayBuffer());
  assert.ok(full.byteLength > 20000);
  const seek = await request('demo.mp3', undefined, { headers: { Range: 'bytes=345-567' } });
  assert.equal(seek.status, 206);
  assert.equal(seek.headers.get('content-range'), 'bytes 345-567/' + full.length);
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()), full.subarray(345, 568));
  assert.equal((await request('mark.svg')).headers.get('content-type'), 'image/svg+xml');
});

test('离线扬声器示例独立于配音工作台，支持播放器 Range 请求', async t => {
  const request = await workbench(t);
  const res = await request('../welcome.mp3', undefined, { headers: { Range: 'bytes=0-127' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.equal((await res.arrayBuffer()).byteLength, 128);
});

test('工作台与设置共用随包 GIF，支持 HEAD、私有缓存和系统减少动态效果', async t => {
  const request = await workbench(t);
  const asset = 'whalesong-ascii.gif';
  const original = await readFile(new URL('../docs/images/' + asset, import.meta.url));
  const head = await request('../' + asset, undefined, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-length'), String(original.length));
  const res = await request('../' + asset);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/gif');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('cache-control'), /private/);
  assert.equal(original.toString('ascii', 0, 6), 'GIF89a');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(original));
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const template of [narrationStyle, client]) {
    assert.ok(template.includes('/api/dsh-gsv-tts/' + asset));
    assert.match(template, /prefers-reduced-motion:\s*no-preference/);
    assert.doesNotMatch(template, /narration-ferry|narration\/cover\.webp/);
  }
});

test('形象卡片可独立加载五张静态 PNG，无需请求动作图集', async t => {
  const request = await workbench(t);
  for (const id of ['xijing','dafeiyu','dragon','claude','gemini']) {
    const result = await request('../xijing/thumbs/' + id + '.png');
    assert.equal(result.headers.get('content-type'),'image/png');
    const png = Buffer.from(await result.arrayBuffer());
    assert.equal(png.readUInt32BE(16),400);
    assert.equal(png.readUInt32BE(20),400);
    assert.ok(!png.includes('acTL'));
  }
});

test('五套桌宠的本地 PNG 和 WebP 素材，HEAD 和 GET 类型和长度一致', async t => {
  const request = await workbench(t);
  assert.equal(new Set(characterFiles).size, 25);
  for (const asset of characterFiles) {
    const file = 'xijing/' + asset;
    const original = await readFile(new URL('../docs/images/' + file, import.meta.url));
    const head = await request('../' + file, undefined, { method: 'HEAD' });
    assert.equal(head.body, null);
    assert.equal(head.headers.get('content-length'), String(original.length));
    const res = await request('../' + file);
    const png = asset.startsWith('claude/');
    const mime = png ? 'image/png' : 'image/webp';
    assert.equal(head.headers.get('content-type'), mime);
    assert.equal(res.headers.get('content-type'), mime);
    assert.match(res.headers.get('cache-control'), /private/);
    if (png) {
      assert.equal(original.toString('hex', 0, 8), '89504e470d0a1a0a');
      const width = original.readUInt32BE(16), height = original.readUInt32BE(20);
      assert.equal(Math.max(width,height), 480);
      assert.ok(Math.min(width,height)>0);
    } else assert.equal(original.toString('ascii', 8, 12), 'WEBP');
    if (!asset.includes('/')) assert.ok(original.includes('ANIM'));
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(original));
  }
});
