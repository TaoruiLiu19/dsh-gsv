import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { snapshotConfig } from '../lib/config.js';
import { narrationPage, narrationScript, narrationStyle } from '../lib/narration-page.js';
import { planNarration, resolveNarrationInput } from '../lib/narration-plan.js';

const browser = process.env.DSH_GSV_TEST_BROWSER;

// Run the shipped workbench in a fresh browser profile with all requests answered in memory.
function installFixture(chapter) {
  window.sent = [];
  window.catalogReads = 0;
  window.voiceReads = 0;
  const send = window.fetch.bind(window);
  window.report = data => send('/report', { method: 'POST', body: JSON.stringify(data) });
  window.addEventListener('error', event => window.report({ failure: event.message }));
  window.fetch = async (url, options) => {
    if (url.endsWith('/library')) return Response.json(chapter?.library || []);
    if (url.includes('/status?')) return Response.json(chapter);
    if (url.endsWith('/provider/catalog')) {
      window.catalogReads++;
      return Response.json({ current: chapter?.current ?? 'edge' });
    }
    if (url.endsWith('/voices')) {
      window.voiceReads++;
      return Response.json({ provider: 'edge', voices: [] });
    }
    window.sent.push([url, JSON.parse(options.body)]);
    return Response.json({ viewUrl: '#updated' });
  };
}

function reviewDialogue() {
  const one = selector => document.querySelector(selector);
  const check = (condition, label) => { if (!condition) throw Error(label); };
  const click = selector => one(selector).click();
  const open = line => click('#reviewLines li[value="' + line + '"] .add-role');
  const name = value => {
    one('#roleName').value = value;
    one('#roleName').dispatchEvent(new Event('input', { bubbles: true }));
    click('#assignRole');
  };
  try {
    const original = one('#script').value;
    open(3);
    check(one('#roleDialog').open && document.activeElement === one('#roleName'), 'Dialog focus');
    name('男｜生');
    check(one('#roleDialog').open && !one('#roleName').validity.valid, 'Invalid separator');
    click('#cancelRole');
    check(one('#script').value === original, 'Cancel kept the original');
    open(3);
    name('男生');
    check(one('#script').value.split('\n')[0].startsWith('待确认｜'), 'Repeated text changed an earlier row');
    check(one('#script').value.split('\n')[2].startsWith('男生｜'), 'Selected row was not updated');
    const speaker = one('#reviewLines select');
    speaker.value = '男生';
    check(speaker.value === '男生', 'New name missing from choices');
    speaker.dispatchEvent(new Event('change', { bubbles: true }));
    open(2);
    name('女生');
    check(document.querySelectorAll('#cast input').length === 2, 'Incorrect cast');
    for (const selector of ['#chapterList a:not([aria-current])', '#nextReviewChapter', '#download', '#exportBook']) {
      click(selector);
      check(!one('#reviewNavigationStatus').hidden && document.activeElement === one('#keepEditing'), selector);
      click('#keepEditing');
      check(one('#reviewNavigationStatus').hidden, 'Edit prompt remained visible');
    }
    check(!window.sent.length && !location.hash, 'Unsaved edits caused a request or navigation');
    click('#generate');
    window.report({ calls: window.sent });
  } catch (error) {
    window.report({ failure: error.message });
  }
}

// The Edge launcher can return before its browser child starts. Close that test profile directly.
async function closeTestBrowser(profile) {
  const endpoint = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
  const [port, path] = endpoint.trim().split(/\r?\n/u);
  assert.match(port, /^\d+$/u);
  assert.match(path, /^\/devtools\/browser\/[\da-f-]+$/iu);
  const socket = new WebSocket('ws://127.0.0.1:' + port + path);
  try {
    const signal = AbortSignal.timeout(3000);
    await once(socket, 'open', { signal });
    const closed = once(socket, 'close', { signal });
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await closed;
  } finally { socket.close(); }
  await delay(300);
}

async function exerciseWorkbench(t, path, fixture, scenario) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-gsv-review-'));
  // Chromium's database utility can outlive the debugging socket on Windows.
  // Retry only against this test's private temporary profile.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }));
  const page = narrationPage.replace(/<link rel="stylesheet"[^>]*>/u, () => '<style>' + narrationStyle + '</style>')
    .replace(/<script src=[^>]+><\/script>/u, () => '<script>(' + installFixture + ')(' + JSON.stringify(fixture) + ');'
      + 'window.addEventListener("load", () => setTimeout(' + scenario + ', 0));</script>')
    .replace('</body>', () => '<script>' + narrationScript + '</script></body>');
  const result = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.url === path) return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    if (req.url !== '/report' || req.method !== 'POST') return res.writeHead(404).end();
    let body = '';
    req.setEncoding('utf8').on('data', chunk => { body += chunk; });
    req.on('end', () => {
      res.writeHead(204).end();
      result.resolve(body);
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = join(root, 'profile');
  const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--enable-automation',
    '--disable-sync', '--disable-background-networking', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port + path], { windowsHide: true, stdio: 'ignore', timeout: 20000 });
  child.once('error', result.reject);
  child.once('exit', code => { if (code) result.reject(Error('Browser exited with code ' + code)); });
  const timeout = setTimeout(() => result.reject(Error('Timed out waiting for the workbench')), 15000);
  let report;
  try {
    report = JSON.parse(await result.promise);
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
    if (child.pid) await closeTestBrowser(profile).catch(error => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      throw error;
    });
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await once(child, 'close', { signal: AbortSignal.timeout(10000) });
    }
  }
  assert.equal(report.failure, undefined, report.failure);
  return report;
}

test('浏览器校对无署名对白可新增和复用角色，切章与下载前保护未保存修改', { skip: !browser }, async t => {
  const source = '“到了吗？”\n“还没。”\n“到了吗？”';
  const { script } = resolveNarrationInput({ source, autoRoles: true }, () => undefined);
  const chapters = [1, 2].map(chapter => ({ id: String(chapter), chapter, title: '第' + chapter + '章',
    status: 'complete', viewUrl: '#chapter' + chapter, needsReview: true }));
  const fixture = { ...chapters[0], chapters, script, provider: 'edge', cast: { 待确认: 'zh-CN-YunyangNeural' },
    parts: [], ready: 1, total: 1, format: 'wav', audioUrl: '#audio', sharedVoices: [], unmapped: [] };
  const report = await exerciseWorkbench(t, '/?id=1', fixture, reviewDialogue);
  const { calls, failure } = report;
  assert.ok(calls, failure);
  assert.equal(calls.length, 1);
  const [[url, input]] = calls;
  assert.match(url, /\/narration\/start$/u);
  assert.equal(input.from, '1');
  assert.equal(input.script, '男生｜“到了吗？”\n女生｜“还没。”\n男生｜“到了吗？”');
  const { cast } = planNarration({ ...input, source }, snapshotConfig({ provider: 'edge' }));
  assert.match(cast.男生, /^zh-CN-Yun/u);
  assert.match(cast.女生, /^zh-CN-Xiao/u);
});

async function warmupBeforeGenerating() {
  const one = selector => document.querySelector(selector);
  const check = (condition, label) => { if (!condition) throw Error(label); };
  const choose = (selector, value) => {
    one(selector).value = value;
    one(selector).dispatchEvent(new Event('change', { bubbles: true }));
  };
  const until = async (check, message) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error(message);
  };
  const originalFetch = window.fetch;
  const warmups = [];
  let aborted = 0;
  let plays = 0;
  window.fetch = async (url, options) => {
    if (!url.endsWith('/warmup')) return originalFetch(url, options);
    warmups.push(JSON.parse(options.body));
    if (warmups.length === 1) {
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
        aborted++;
        reject(options.signal.reason);
      }, { once: true }));
    }
    return Response.json({ results: [{ voice: '本机旁白', ok: true }] });
  };
  try {
    one('#audio').play = async () => { plays++; };
    await until(() => !one('#warmupOption').hidden && !one('#bookWarmupOption').hidden, 'Default GSV unavailable');
    check(window.catalogReads === 1 && !window.voiceReads && !window.sent.length, 'Unexpected startup request');
    choose('#bookProvider', 'edge');
    check(!one('#warmupOption').hidden && one('#bookWarmupOption').hidden, 'Book provider leaked into editor');
    one('#script').value = '男生开口：“船快到了。”';
    one('#script').dispatchEvent(new Event('input', { bubbles: true }));
    check(!one('#cast input') && !warmups.length, 'Raw scene was prepared without an explicit click');
    one('#warmup').click();
    choose('#bookProvider', 'gsv');
    one('#bookWarmup').click();
    check(warmups.length === 1 && one('#bookWarmup').disabled && !one('#cancelBookWarmup').hidden, 'Duplicate warmup');
    choose('#provider', 'custom');
    check(one('#warmupOption').hidden && !one('#bookWarmupOption').hidden && !aborted, 'Editor interrupted book warmup');
    one('#cancelBookWarmup').click();
    check(aborted === 1 && !one('#bookWarmup').disabled && one('#bookWarmupStatus').textContent.includes('已取消'),
      'Shared warmup was not cancelled');
    choose('#provider', '');
    one('#warmup').click();
    await until(() => one('#warmupStatus').textContent.includes('本机旁白'), 'Missing default voice');
    check(one('#bookWarmupStatus').textContent === one('#warmupStatus').textContent, 'Inconsistent status');
    one('#generate').click();
    await until(() => location.hash === '#updated', 'Plain generation did not navigate');
    window.report({ warmups, aborted, plays, calls: window.sent, voiceReads: window.voiceReads });
  } catch (error) {
    window.report({ failure: error.message });
  }
}

test('浏览器原文与导入表单按各自提供方显示 GSV，共享预热与取消，普通生成仍不播放',
  { skip: !browser }, async t => {
    const report = await exerciseWorkbench(t, '/warm-default', { current: 'gsv' }, warmupBeforeGenerating);
    assert.deepEqual(report.warmups, [{ defaultVoice: true }, { defaultVoice: true }]);
    assert.equal(report.aborted, 1);
    assert.equal(report.plays, 0);
    assert.equal(report.voiceReads, 0);
    assert.equal(report.calls.length, 1);
    assert.match(report.calls[0][0], /\/narration\/start$/u);
    assert.equal(report.calls[0][1].source, '男生开口：“船快到了。”');
    assert.equal(report.calls[0][1].autoRoles, true);
  });

async function startListening() {
  const one = selector => document.querySelector(selector);
  const file = location.pathname === '/file';
  const check = (condition, label) => { if (!condition) throw Error(label); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (ready, label) => {
    for (let i = 0; i < 150; i++) {
      if (ready()) return;
      await wait(25);
    }
    throw Error(label);
  };
  const chapter = { id: '2', chapter: 1, title: '渡口', status: 'rendering', provider: 'gsv',
    format: 'wav', script: '男生｜到了吗？\n女生｜快了。', sharedVoices: [], unmapped: [],
    cast: { 男生: '甲', 女生: '乙' }, chapters: [], parts: [], ready: 0, total: 2, viewUrl: '?id=2' };
  const ready = Promise.withResolvers();
  const warmup = Promise.withResolvers();
  let polls = 0;
  let starts = 0;
  let plays = 0;
  let aborted = false;
  const warmed = [];
  window.fetch = async (url, options) => {
    if (url.endsWith('/voices')) return Response.json({ provider: 'gsv', voices: [] });
    if (url.endsWith('/warmup')) {
      warmed.push(JSON.parse(options.body));
      options.signal.addEventListener('abort', () => { aborted = true; });
      return warmup.promise;
    }
    if (url.includes('/status?')) {
      if (++polls === 1) return new Response('Gateway unavailable', { status: 502 });
      if (polls === 2) return Response.json(chapter);
      await ready.promise;
      return Response.json({ ...chapter, status: 'complete', ready: 2, audioUrl: '/chapter.wav', parts: [
        { role: '男生', voice: '甲', text: '到了吗？', url: '/a.wav', duration: 1 },
        { role: '女生', voice: '乙', text: '快了。', url: '/b.wav', duration: 1 },
      ] });
    }
    if (file ? url.includes('/book/upload?') : url.endsWith('/start')) {
      starts++;
      return Response.json(chapter);
    }
    throw Error('Unexpected URL ' + url);
  };
  try {
    one('#audio').play = async () => { plays++; throw new DOMException('Denied', 'NotAllowedError'); };
    check(one('#warmupOption').hidden && one('#bookWarmupOption').hidden, 'Unexpected GSV controls on Edge');
    if (file) {
      one('#bookProvider').value = 'gsv';
      one('#bookProvider').dispatchEvent(new Event('change', { bubbles: true }));
      check(one('#warmupOption').hidden && !one('#bookWarmupOption').hidden, 'GSV upload selection');
      one('#bookWarmup').click();
      check(!one('#cancelBookWarmup').hidden, 'Missing upload warmup');
      const files = new DataTransfer();
      files.items.add(new File([chapter.script], '渡口.txt'));
      one('#bookFile').files = files.files;
      one('#listenBookFile').click();
    } else {
      one('#provider').value = 'gsv';
      one('#script').value = chapter.script;
      one('#script').dispatchEvent(new Event('input', { bubbles: true }));
      one('#cast input').value = '甲';
      one('#cast input').dispatchEvent(new Event('input', { bubbles: true }));
      check(one('#warmup').textContent.includes('已选音色') && one('#bookWarmupOption').hidden, 'Script voice priority');
      one('#warmup').click();
      check(!one('#cancelWarmup').hidden, 'Missing pending warmup');
      one('#generateListen').click();
    }
    check(one('#editor').inert && one('#submitBookFile').disabled, 'Can still edit during submission');
    one('#generate').click();
    await until(() => polls === 3, 'Status did not recover after 502');
    check(!one('#cancelListenWait').hidden && !plays, 'Playback began without audio');
    check(one('#player #speechRate') && one('#editor #title') && !one('#player').hidden, 'Layout not restored');
    check(!one('#editor').inert && one('#generateListen').hidden && one('#listenBookFile').hidden
      && !one('#generate').disabled, 'Editor controls');
    if (file) one('#cancelListenWait').click();
    ready.resolve();
    await until(() => one('#status').textContent === '生成完成', 'Did not finish');
    warmup.resolve(Response.json({ results: [{ ok: true }] }));
    await wait(30);
    check(!aborted, 'Warmup interrupted');
    check(warmed.length === 1 && JSON.stringify(warmed[0]) === JSON.stringify(file ? { defaultVoice: true } : { voices: ['甲'] }),
      'Incorrect warmup selection');
    check(file || one('#listenState').textContent.includes('浏览器已阻止'), 'Missing playback instructions');
    const initialPlays = plays;
    document.querySelectorAll('#parts button')[1].click();
    one('#audio').dispatchEvent(new Event('timeupdate'));
    check(one('#reading').textContent.includes('快了。'), 'Chapter load briefly selected the first line');
    one('#script').value += '我回来了。';
    one('#script').dispatchEvent(new Event('input', { bubbles: true }));
    history.back();
    await until(() => !one('#reviewNavigationStatus').hidden, 'Missing warning on Back');
    one('#keepEditing').click();
    check(one('#script').value.endsWith('我回来了。'), 'Lost unsaved edits');
    window.report({ starts, plays: initialPlays, id: new URL(location.href).searchParams.get('id') });
  } catch (error) {
    window.report({ failure: error.message });
  }
}

for (const path of ['/editor', '/file']) {
  test('浏览器生成并收听可恢复进度连接且只提交一次，' +
    (path === '/file' ? '导入后可取消等待' : '首段不等待全部预热，播放受限时显示操作提示'), { skip: !browser }, async t => {
    const report = await exerciseWorkbench(t, path, null, startListening);
    assert.deepEqual(report, { starts: 1, plays: path === '/file' ? 0 : 1, id: '2' });
  });
}

async function previewAndSave() {
  const one = selector => document.querySelector(selector);
  const frame = () => new Promise(resolve => setTimeout(resolve, 20));
  const check = (condition, label) => { if (!condition) throw Error(label); };
  try {
    const originalFetch = window.fetch;
    const requests = [];
    window.fetch = async (url, options) => {
      if (!url.endsWith('/preview')) return originalFetch(url, options);
      requests.push(JSON.parse(options.body));
      return Response.json({ script: '旁白｜男生说：\n男生｜“到啦。”', total: 2, provider: 'edge',
        sharedVoices: [], cast: { 旁白: 'zh-CN-YunyangNeural', 男生: 'zh-CN-YunxiNeural' } });
    };
    const input = one('#script');
    input.value = '男生说：“到啦。”';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const source = input.value;
    one('#previewCast').click();
    await frame();
    check(!window.sent.length && requests[0].source === source, 'Preview started synthesis');
    check(one('#cast input').value === 'zh-CN-YunyangNeural', 'Missing automatic voice');
    one('#revertScript').click();
    check(input.value === source && !one('#cast input'), 'Could not restore the original');
    input.value = '【旁白】Night fell.\nAlice | Good night.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    check(document.querySelectorAll('#cast input').length === 2, 'Script parser mismatch');
    one('#draftScene').click();
    await frame();
    check(window.sent.length === 1 && window.sent[0][1].draft === true, 'Draft submitted for synthesis');
    window.report({ success: true });
  } catch (error) { window.report({ failure: error.message }); }
}

test('预览不启动生成，支持撤销自动分角、英文剧本和只存草稿', { skip: !browser }, async t => {
  assert.ok((await exerciseWorkbench(t, '/preview', null, previewAndSave)).success);
});

function switchStudioViews() {
  const one = selector => document.querySelector(selector);
  const click = selector => one(selector).click();
  const check = (value, name) => { if (!value) throw Error(name); };
  try {
    const input = one('#script');
    const script = '旁白｜船靠岸了，客人们都走了。\n小乔｜“嗯？”\n水手｜好，走吧！\n水手｜……\nLin | Right.';
    input.value = script;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    check(!one('#checkShort').hidden, 'GSV should offer short lines');
    click('#checkShort');
    check(one('#review').open && one('#reviewScope').value === 'short', 'Short scope not selected');
    check(Array.from(document.querySelectorAll('#reviewLines li'), item => item.value).join() === '2,3',
      'Incorrect short lines or numbering');
    click('#zoom');
    check(input.classList.contains('large'), 'Font size');
    click('button[aria-controls=bookUpload]');
    check(one('#editor').hidden && one('#sample').hidden && !one('#bookUpload').hidden, 'Import');
    click('#recentLink');
    check(one('#bookUpload').hidden && !one('#history').hidden, 'Library');
    const query = one('#findBook');
    for (const term of ['不存在', '渡口']) {
      query.value = term;
      query.dispatchEvent(new Event('input'));
      check(one('#books li').hidden === (term !== '渡口'), 'Search');
    }
    const checkPalette = () => {
      const style = selector => getComputedStyle(one(selector));
      const button = style('#generateListen');
      const accent = button.backgroundColor;
      check(style('nav [aria-current]').color === accent && style('.brand rect').fill === accent
        && style('#playSample').backgroundColor === accent, 'Studio accents diverged');
      check(style('.brand path').stroke === button.color && style('#playSample').color === button.color,
        'Studio foreground colors diverged');
      const luminance = color => color.match(/\d+/g).slice(0, 3).map(v => Number(v) / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const [low, high] = [luminance(accent), luminance(button.color)].sort((a, b) => a - b);
      check((high + 0.05) / (low + 0.05) >= 4.5, 'Primary button text contrast');
      return accent;
    };
    const dark = document.documentElement.classList.contains('dark');
    const before = checkPalette();
    click('#theme');
    check(dark !== document.documentElement.classList.contains('dark'), 'Theme did not change');
    check(checkPalette() !== before, 'Accent did not follow the theme');
    click('button[aria-controls=editor]');
    check(!one('#editor').hidden && one('#bookUpload').hidden && one('#history').hidden, 'Editor');
    check(input.value === script && one('#review').open, 'Lost script or review state');
    one('#provider').value = 'edge';
    one('#provider').dispatchEvent(new Event('change', { bubbles: true }));
    check(one('#checkShort').hidden && !window.sent.length, 'Unexpected action on provider change');
    window.report({ success: true });
  } catch (error) { window.report({ failure: error.message }); }
}

test('工作区切换保留稿件和校对状态，GSV 可定位短句，检索作品不触发合成', { skip: !browser }, async t => {
  const fixture = { current: 'gsv', library: [{ title: '渡口', chapter: 1, status: 'draft', viewUrl: '?id=1' }] };
  assert.ok((await exerciseWorkbench(t, '/studio', fixture, switchStudioViews)).success);
});

async function downloadCaptions() {
  try {
    const output = Promise.withResolvers();
    URL.createObjectURL = blob => { output.resolve(blob.text()); return 'blob:test'; };
    HTMLAnchorElement.prototype.click = function () { window.savedAs = this.download; };
    const button = document.querySelector('#subtitles');
    if (button.hidden) throw Error('No SRT export');
    button.click();
    window.report({ savedAs: window.savedAs, captions: await output.promise });
  } catch (error) { window.report({ failure: error.message }); }
}

test('字幕按原音频计算时间，保留换角停顿且不将台词当作字幕标记', { skip: !browser }, async t => {
  const fixture = { id: '1', chapter: 1, chapters: [], script: '甲｜晚安\n乙｜<i>再见', title: '夜航',
    provider: 'edge', status: 'complete', cast: { 甲: 'A', 乙: 'B' }, ready: 2, total: 2, audioUrl: '/fixture.wav',
    format: 'wav', sharedVoices: [], unmapped: [], speed: 1.5, parts: [
      { role: '甲', text: '晚安', voice: 'A', url: '/a.wav', duration: 1.1 },
      { role: '乙', text: '<i>再见', voice: 'B', url: '/b.wav', duration: 2, pauseBefore: 0.35 },
    ] };
  const report = await exerciseWorkbench(t, '/?id=1', fixture, downloadCaptions);
  assert.equal(report.savedAs, '夜航.srt');
  assert.equal(report.captions, '1\r\n00:00:00,000 --> 00:00:01,100\r\n甲：晚安\r\n\r\n2\r\n00:00:01,450 --> 00:00:03,450\r\n乙：&lt;i&gt;再见\r\n');
});

async function desktopLinksAndExit() {
  try {
    const one = selector => document.querySelector(selector);
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const host = 'http://127.0.0.1:44333';
    const view = '/api/dsh-gsv-tts/narration?id=1#listen';
    const sound = '/api/dsh-gsv-tts/audio?file=a.wav';
    const original = host + view;
    const record = localizeUrls({ viewUrl: original, audioUrl: host + sound, title: original, script: original,
      parts: [{ text: original, url: host + sound }], chapters: [{ viewUrl: original }],
      cast: { url: original, viewUrl: original }, listening: { viewUrl: original } });
    check([record.viewUrl, record.chapters[0].viewUrl, record.listening.viewUrl].every(v => v === view), 'Wrong view URL');
    check(record.parts[0].url === sound && record.audioUrl === sound, 'Wrong media URL');
    check([record.title, record.script, record.cast.url, record.cast.viewUrl, record.parts[0].text]
      .every(v => v === original), 'Non-link data was rewritten');
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    check(!cleanUnload.defaultPrevented, 'Clean page should close without a prompt');
    const input = one('#script');
    input.value = '旁白｜保留这段文字。';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    one('#backToDsh').click();
    check(one('#leaveStudio').open, 'Missing confirmation');
    one('#stayInStudio').click();
    check(!one('#leaveStudio').open && input.value.includes('保留'), 'Lost unsaved edits');
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    check(dirtyUnload.defaultPrevented, 'Browser navigation did not protect unsaved edits');
    window.report({ success: true });
  } catch (error) { window.report({ failure: error.message }); }
}
test('工作台仅转换媒体和导航地址，返回或离开浏览器页面时保护未保存的文稿', { skip: !browser }, async t => {
  assert.ok((await exerciseWorkbench(t, '/desktop', null, desktopLinksAndExit)).success);
});
