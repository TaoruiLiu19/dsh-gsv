import { TTS_API_PATH } from './audio-store.js';
import { studioSample, uploadField, icon, studioScript } from './narration-studio.js';
import { UNCERTAIN_NARRATION_ROLE, NARRATION_SCRIPT_LINE } from './narration-plan.js';

export const NARRATION_LISTEN_FRAGMENT = '#listen';
const providerOptions = `<option value="">沿用插件设置</option><option value="edge">Edge</option>
  <option value="gsv">GSV 本地克隆</option><option value="deepseek">DeepSeek 官方</option><option value="custom">自定义 TTS</option>`;

export const studioMark = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <rect width="36" height="36" rx="11" fill="#265cc4"/>
        <path d="M7 16v5m5-10v14m6-18v22m6-17v12m5-9v6" stroke="white" stroke-width="2.6" stroke-linecap="round"/>
      </svg>`;

export const narrationPage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>小说朗读 · DSH 配音工作台</title>
  <link rel="icon" href="${TTS_API_PATH}/narration/mark.svg" type="image/svg+xml"><link rel="stylesheet" href="${TTS_API_PATH}/narration.css">
  <script src="${TTS_API_PATH}/narration.js" defer></script>
</head>
<body><main>
  <header><div class="bar">
    <div class="brand">
      ${studioMark}<h1>DSH <span>配音工作台</span></h1>
    </div>
    <nav id="newBookLinks" hidden aria-label="工作区">
      <button type="button" aria-controls="editor" aria-current="page">${icon('write')}创作台</button>
      <button type="button" aria-controls="bookUpload">${icon('upload')}整书导入</button>
      <button type="button" aria-controls="history" id="recentLink">${icon('library')}作品库</button>
    </nav>
    <div class="tools"><button id="backToDsh" type="button" aria-label="返回 DSH">← 返回 DSH</button>
      <a id="newSession" href="${TTS_API_PATH}/narration">${icon('plus')}新建朗读</a>
      <button id="theme" type="button" aria-label="切换明暗模式">${icon('moon')}${icon('sun')}</button>
    </div>
  </div></header>
  <p id="book"></p>
  ${studioSample}
  <div class="playback">
  <section aria-label="播放" id="player" tabindex="-1">
    <p id="status" role="status">正在读取任务…</p>
    <button id="reconnect" type="button" hidden>重新连接</button>
    <progress id="progress" value="0" max="1" aria-label="生成进度"></progress>
    <p id="reading"></p><audio id="audio" controls preload="none"></audio>
    <div class="actions"><button id="play" type="button" disabled>从头播放</button>
    <button id="reviewPlayback" type="button" hidden>校对当前段</button><button id="stop" type="button" hidden>停止生成</button>
    <label id="speedOption">播放语速 <select id="speechRate">
      <option value="0.5">0.5×</option><option value="0.75">0.75×</option>
      <option value="1" selected>1×</option><option value="1.25">1.25×</option>
      <option value="1.5">1.5×</option><option value="1.75">1.75×</option><option value="2">2×</option>
    </select></label>
    <button id="resumeListen" type="button" hidden>继续收听</button>
    <label id="continuousOption" hidden><input id="continuous" type="checkbox" checked> 自动播放下一章</label>
    <button id="cancelListenWait" type="button" hidden>取消等待播放</button>
    <button id="retry" type="button" hidden>重试未完成部分</button>
    <a id="download" hidden download>下载完整音频</a>
    <button type="button" id="subtitles" hidden title="按本章原速音频时间轴导出">角色字幕 SRT</button></div>
    <p id="listenState" role="status" hidden></p>
    <details id="chapters" hidden><summary>跳到某段</summary><ol id="parts"></ol></details>
  </section>
  <section id="collection" hidden aria-label="章节与导出"><h2>${icon('library')}<span id="chapterHeading">章节与导出</span></h2>
    <div id="chapterSearchControls" class="actions" hidden>
      <label>查找章节 <input id="chapterSearch" type="search" maxlength="120" placeholder="输入章号或标题"></label>
      <label>筛选章节 <select id="chapterScope"><option value="all">全部章节</option>
        <option value="complete">已生成</option><option value="unfinished">未完成</option>
        <option id="chapterReviewOption" value="review">待确认对白</option></select></label>
      <button type="button" id="locateChapter" hidden>定位当前章</button>
    </div>
    <p id="chapterMatches" role="status" hidden></p>
    <div class="actions" id="chapterPages" hidden>
      <button type="button" id="chapterPrevious">上一页</button><button type="button" id="chapterNext">下一页</button>
    </div>
    <ol id="chapterList"></ol>
    <div class="actions"><label>格式 <select id="bookFormat"><option value="">原始音频</option>
      <option value="m4b">M4B 有声书</option></select></label>
    <span id="bookExportRate" hidden></span>
    <button type="button" id="exportBook" disabled>下载全书</button>
    <button type="button" id="retryBook" hidden>继续未完成章节</button>
    <button type="button" id="publishBook" hidden>开始生成</button>
    <button type="button" id="stopBook" hidden>停止整书生成</button></div>
    <p id="exportState" role="status" hidden></p></section>
  </div>
  <section id="history" hidden aria-label="作品库">
    <div class="editor-title"><h2>${icon('library')}作品库</h2>
      <input id="findBook" aria-label="查找作品" type="search" placeholder="搜索书名或章节" maxlength="120" hidden>
    </div>
    <button type="button" id="cleanHistory">检查可清理的旧版本</button>
    <p id="cleanState" role="status"></p>
    <ul id="books"></ul><p id="libraryState" role="status">正在读取作品…</p>
  </section>
  <form id="bookUpload" hidden>
    <h2 id="bookUploadTitle">导入整书</h2>
    <p id="bookUploadHint">自动分章、分配音色，支持连续播放和全书导出。</p>
    <div class="actions">
      ${uploadField}
      <label id="bookProviderOption">语音引擎 <select id="bookProvider">${providerOptions}</select></label>
    </div>
    <div id="bookWarmupOption" class="actions" hidden>
      <button id="bookWarmup" type="button">预热本机 GSV</button>
      <button id="cancelBookWarmup" type="button" hidden>取消预热</button>
      <span id="bookWarmupStatus" role="status"></span>
    </div>
    <div class="actions submit">
      <button id="draftBook" type="submit" hidden>${icon('save')}存草稿</button>
      <button id="submitBookFile" type="submit">仅生成</button>
      <button id="listenBookFile" type="submit" hidden>${icon('voice')}生成并收听</button>
    </div>
    <p id="bookUploadStatus" role="status" hidden></p>
  </form>
  <form id="editor" hidden>
    <div class="manuscript">
      <div class="editor-title">
        <h2>${icon('script')}<span id="editorTitle">角色与台词</span></h2>
        <div class="tools">
          <button id="saveScript" type="button" hidden>下载文稿</button>
          <button id="example" type="button" hidden>${icon('pen')}填入示例</button>
          <button id="zoom" aria-pressed="false" aria-label="大字号编辑" title="大字号编辑" type="button">${icon('zoom')}</button>
        </div>
      </div>
      <p id="notice"></p>
      <label id="titleOption"><span class="sr">章节标题</span><input type="text" id="title" maxlength="120" placeholder="章节标题（选填）"></label>
      <label for="script" id="scriptHint" class="sr">粘贴带引号的原文，或每行填写「角色｜台词」。</label>
      <textarea id="script" rows="9" required spellcheck="false" aria-describedby="scriptStats" placeholder="在这里输入或粘贴正文…&#10;&#10;带引号的对白可自动分角，也可以每行写「角色｜台词」。"></textarea>
    <div class="script-tools" id="scriptTools">
      <span id="scriptStats">0 / 30,000 字</span>
      <button type="button" id="revertScript" hidden>恢复原文</button>
      <button type="button" id="previewCast" hidden>预览分角</button>
    </div>
    <p id="checkResult" role="status" hidden></p>
    <div id="reviewNavigationStatus" hidden>
      <p id="pendingMessage" role="status"></p>
      <div class="actions"><button id="keepEditing" type="button">继续编辑</button>
        <button id="proceedWithSaved" type="button"></button></div>
    </div>
    <button id="checkShort" type="button" hidden aria-controls="review">${icon('headphones')}<span id="shortLabel"></span></button>
    <details id="review" hidden><summary id="reviewCount">校对台词</summary>
      <div class="actions">
        <label>范围 <select id="reviewScope"><option value="pending">待确认</option>
          <option value="dialogue">角色台词</option><option value="short">短句（1–4 字）</option><option value="all">全部台词</option></select></label>
        <label>查找台词 <input type="search" id="reviewSearch" maxlength="100" placeholder="原文或角色名"></label>
      </div>
      <p id="reviewStatus" role="status"></p><ol id="reviewLines"></ol>
      <div class="actions" id="reviewPages" hidden>
        <button id="reviewPrevious" type="button">上一页</button><button id="reviewNext" type="button">下一页</button>
      </div>
      <a id="nextReviewChapter" hidden>跳到待确认章节</a>
    </details>
    </div>
    <div class="console">
    <h2>${icon('adjust')}配音设置</h2>
    <div class="actions" id="settings">
      <label>语音引擎 <select id="provider">${providerOptions}</select></label>
      <label id="pauseOption">换角停顿 <select id="pause"><option value="0">原样</option><option value="250">250 毫秒</option>
        <option value="350">350 毫秒</option><option value="500">500 毫秒</option></select></label>
    </div>
    <div id="warmupOption" class="actions" hidden><button id="warmup" type="button">预热本机 GSV</button>
      <button id="cancelWarmup" type="button" hidden>取消预热</button>
      <span id="warmupStatus" role="status"></span></div>
    <details id="pronunciationOptions">
      <summary>${icon('book')}发音词典<span id="suggestionCount"></span></summary>
      <div id="soundHints" hidden><p>按需点选同音写法。保存后本书词典优先于同名全局规则，原文和字幕保持不变。</p><div id="soundWords"></div></div>
      <label for="pronunciation">每行填写「词语=读法」，试听可以预听修改后的读音。</label>
      <textarea id="pronunciation" rows="4" maxlength="4000" spellcheck="false" placeholder="长乐=常乐"></textarea>
      <button id="applyBookPronunciation" type="button" hidden>应用读音到全书</button>
      <p id="pronunciationState" role="status" hidden></p>
    </details>
    <label class="fallback" id="fallbackOption">备用音色 <input id="fallbackVoice" list="voiceOptions" maxlength="128" placeholder="留空则自动分配"></label>
    <details id="moreOptions" hidden><summary>${icon('voice')}备用音色</summary><div class="actions" id="extraSettings"></div></details>
    <h3 id="castTitle" hidden>${icon('people')}角色音色</h3>
    <div id="cast" aria-label="角色音色"></div><datalist id="voiceOptions"></datalist>
    <div id="rolePreview" hidden><p id="rolePreviewStatus" role="status"></p>
      <audio id="rolePreviewAudio" aria-label="角色试听" controls preload="none" hidden></audio>
      <button id="stopRolePreview" type="button">关闭试听</button></div>
    <p id="voiceState" role="status" hidden>音色列表暂时无法加载，可手动输入音色 ID。</p>
    <div class="actions submit"><label id="nextOption" hidden><input id="nextChapter" type="checkbox"> 保存为下一章</label>
      <button id="draftScene" type="submit" hidden>${icon('save')}存草稿</button>
      <button id="generate" type="submit">仅生成</button>
      <button id="generateListen" type="submit" hidden>${icon('voice')}生成并收听</button>
      <button id="applyBookCast" type="button" hidden>将音色修改应用到全书</button></div>
    <p id="bookCastState" role="status" hidden></p>
    </div>
  </form>
  <dialog id="leaveStudio" aria-labelledby="leaveHeading" aria-describedby="leaveWarning">
    <form method="dialog">
      <h2 id="leaveHeading">要离开配音工作台吗？</h2>
      <p id="leaveWarning">当前文稿有未保存的修改。离开后，这些修改将丢失。</p>
      <div class="actions">
        <button type="submit" id="stayInStudio" autofocus>继续编辑</button>
        <button type="button" id="discardStudioEdits">放弃修改并离开</button>
      </div>
    </form>
  </dialog>
  <dialog id="roleDialog" aria-labelledby="roleHeading">
    <form method="dialog" id="roleForm">
      <h2 id="roleHeading">新增角色</h2>
      <p id="roleExcerpt"></p>
      <label for="roleName">角色名称</label>
      <input type="text" id="roleName" required autofocus maxlength="32" aria-describedby="roleHint" autocomplete="off">
      <p id="roleHint">可以填「男生」「女生」或「林乔（女）」。同名角色沿用原来的音色。</p>
      <div class="actions"><button id="assignRole" type="submit">指定为说话人</button>
        <button id="cancelRole" type="button">取消</button></div>
    </form>
  </dialog>
</main></body></html>`;

export { narrationStyle } from './narration-theme.js';

export const narrationScript = String.raw`
const fields = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), el => [el.id, el]));
const api = '${TTS_API_PATH}/narration';
const initialUrl = new URL(location.href);
let id = initialUrl.searchParams.get('id');
const queue = [];
const offsets = [];
const castDrafts = new Map();
const directions = new Map();
let hadDirections = false;
const fallbackDrafts = new Map();
const voiceChoices = new Map();
const uncertainRole = ${UNCERTAIN_NARRATION_ROLE};
const scriptLine = ${NARRATION_SCRIPT_LINE};
let current = -1;
let waitingSince;
let pauseTimer;
let announced = false;
let playbackInitialized = false;
let finished = false;
let completePlaying = false;
let length = 0;
let task;
let chapterListKey = '';
const chapterPageSize = 20;
let chapterPage;
let castKey = '';
let defaultProvider;
let warming;
let restoreEditorLayout;
let audition;
let bookCast = new Map();
const reviewPageSize = 20;
let reviewPage = 0;
let reviewRows = [];
let reviewChoices = [];
let reviewInitialized = false;
let playbackReview;
let playbackReviewMatches = false;
let reviewedRange;
let exporting = false;
let recasting = false;
let originalChapter;
let originalEditor;
let originalPronunciation = '';
let editorDirty = false;
let currentLoad = 0;
let nextPoll;
let statusRequest;
let audioVersion = 0;
let pendingStart = id && initialUrl.hash === '${NARRATION_LISTEN_FRAGMENT}' ? { seconds: 0 } : undefined;
let focusReview = initialUrl.hash === '#review';
function exitStudio() {
  if (window.parent !== window) {
    window.parent.postMessage({ type: 'dsh-gsv-close-studio' }, '*');
    return;
  }
  if (history.length > 1) history.back();
  else location.assign('/');
}
function requestStudioExit() {
  if (fields.leaveStudio.open) { fields.stayInStudio.focus(); return; }
  if (fields.roleDialog.open) { fields.roleDialog.close(); return; }
  if (editorDirty) { fields.leaveStudio.showModal(); return; }
  exitStudio();
}
fields.backToDsh.addEventListener('click', requestStudioExit);
fields.discardStudioEdits.addEventListener('click', () => {
  fields.leaveStudio.close();
  editorDirty = false;
  exitStudio();
});
window.addEventListener('beforeunload', event => {
  if (!editorDirty) return;
  event.preventDefault();
  event.returnValue = '';
});
if (window.parent !== window) {
  window.addEventListener('message', event => {
    if (event.source === window.parent && event.data?.type === 'dsh-gsv-request-close') requestStudioExit();
  });
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat
      || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    requestStudioExit();
  });
  window.parent.postMessage({ type: 'dsh-gsv-studio-ready' }, '*');
}
if (focusReview) fields.chapterScope.value = 'review';
if (pendingStart) {
  initialUrl.hash = '';
  history.replaceState(null, '', initialUrl);
}
let listening = false;
let bookmark;
let progressStamp = 0;
const pendingChapter = chapter => chapter.status === 'queued' || chapter.status === 'rendering';
async function request(path, input, signal) {
  const response = await fetch(api + path, input === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(Error(data?.message || response.statusText || '请求失败'), { status: response.status });
  }
  return localizeUrls(await response.json());
}
// Media and links come back with the Host's absolute http origin. Inside the
// desktop app the studio is served from dsh-app://app, so keep same-service
// URLs relative: they then use the authenticated protocol proxy instead of a
// cross-origin http request that the page CSP and session cookie reject.
function pluginPath(value) {
  if (typeof value !== 'string') return value;
  try {
    const url = new URL(value, location.href);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.pathname.startsWith('/api/dsh-gsv-tts/')) {
      return url.pathname + url.search + url.hash;
    }
  } catch { /* Leave unrecognized URLs unchanged. */ }
  return value;
}
// Never rewrite free-form script, title, pronunciation or cast values.
function localizeUrls(value) {
  if (Array.isArray(value)) return value.map(localizeUrls);
  if (!value || typeof value !== 'object') return value;
  for (const key of ['viewUrl', 'audioUrl', 'previewUrl']) {
    if (typeof value[key] === 'string') value[key] = pluginPath(value[key]);
  }
  if (Array.isArray(value.parts)) for (const part of value.parts) {
    if (typeof part?.url === 'string') part.url = pluginPath(part.url);
  }
  if (Array.isArray(value.chapters)) value.chapters.forEach(localizeUrls);
  if (value.listening) localizeUrls(value.listening);
  return value;
}
fields.cleanHistory.addEventListener('click', async () => {
  fields.cleanHistory.disabled = true;
  fields.cleanState.textContent = '正在检查历史版本…';
  try {
    const check = await request('/library/cleanup', {});
    if (!check.count) {
      fields.cleanState.textContent = '没有可以清理的历史版本。';
      return;
    }
    const summary = check.count + ' 个旧版本，约 ' + (check.bytes / 1048576).toFixed(1) + ' MiB';
    fields.cleanState.textContent = summary;
    if (!confirm('永久删除已被完整新章节替代且超过 30 天的记录和音频？共 ' + summary + '。旧链接将失效，当前章节保留。')) return;
    const result = await request('/library/cleanup', { confirm: check.token });
    fields.cleanState.textContent = '已清理 ' + result.removed + ' 个历史版本。';
  } catch (error) { fields.cleanState.textContent = error.message; }
  finally { fields.cleanHistory.disabled = false; }
});
const selectedProvider = () => fields.provider.value || task?.provider || '';
function supportsPause() { return task?.format !== 'mp3' || selectedProvider() !== task.provider; }
function roleKey(provider, role) { return provider + '\0' + role; }
function selectedWarmupVoices() {
  const fallback = fields.fallbackVoice.value.trim();
  const inputs = castInputs();
  return [...new Set((inputs.length ? inputs.map(([, voice]) => voice || fallback) : [fallback]).filter(Boolean))];
}
function updateWarmup() {
  updateShortReview();
  fields.warmupOption.hidden = (selectedProvider() || defaultProvider) !== 'gsv';
  fields.cast.classList.toggle('local', !fields.warmupOption.hidden);
  fields.bookWarmupOption.hidden = Boolean(id) || (fields.bookProvider.value || defaultProvider) !== 'gsv';
  if (!fields.warmupOption.hidden) {
    fields.warmup.textContent = selectedWarmupVoices().length ? '预热已选音色' : '预热本机 GSV';
  }
}
function showWarmup(message) {
  fields.warmup.disabled = Boolean(warming);
  fields.bookWarmup.disabled = fields.editor.inert || Boolean(warming);
  fields.cancelWarmup.hidden = fields.cancelBookWarmup.hidden = !warming;
  fields.warmupStatus.textContent = fields.bookWarmupStatus.textContent = message;
}
function cancelWarmup(message = '') {
  warming?.abort();
  warming = undefined;
  showWarmup(message);
}
function warmupProviderChanged() {
  updateWarmup();
  if (fields.warmupOption.hidden && fields.bookWarmupOption.hidden) cancelWarmup();
}
function setCreationBusy(busy) {
  if (busy) stopPreview();
  if (id) return;
  // The accepted task will replace the form with its submitted script.
  fields.editor.inert = fields.newBookLinks.inert = busy;
  fields.bookFile.disabled = fields.bookProvider.disabled = busy;
  fields.bookWarmup.disabled = busy || Boolean(warming);
  fields.generate.disabled = fields.generateListen.disabled = busy;
  fields.draftScene.disabled = fields.draftBook.disabled = busy;
  fields.submitBookFile.disabled = fields.listenBookFile.disabled = busy;
}
function openGeneratedChapter(chapter, listen = false) {
  // Keep the actual click and audio element in the same document. A manual
  // warmup can finish in the background without blocking the first clip.
  fields.sampleAudio.pause();
  if (!listen && !warming) return location.assign(chapter.viewUrl);
  setCreationBusy(false);
  restoreEditorLayout?.();
  restoreEditorLayout = undefined;
  fields.generate.disabled = fields.publishBook.disabled = false;
  fields.nextChapter.checked = false;
  fields.bookFile.value = '';
  fields.bookUploadStatus.hidden = true;
  fields.bookFile.disabled = fields.bookProvider.disabled = fields.submitBookFile.disabled = false;
  playbackInitialized = false;
  switchPlayback(chapter, 0, { generated: true, listen });
  fields.player.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
function castInputs() {
  return Array.from(fields.cast.querySelectorAll('input'), input => [input.dataset.role, input.value.trim()]);
}
function populateVoices() {
  const provider = selectedProvider();
  let choices = voiceChoices.get(provider);
  if (!choices) {
    choices = fetch('${TTS_API_PATH}/provider/voices', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: provider || undefined }), signal: AbortSignal.timeout(7000),
    }).then(async response => {
      if (!response.ok) throw Error(response.statusText);
      return response.json();
    });
    voiceChoices.set(provider, choices);
  }
  choices.then(data => {
    if (selectedProvider() !== provider) return;
    if (!provider) defaultProvider = data.provider;
    updateWarmup();
    fields.voiceState.hidden = true;
    fields.voiceOptions.replaceChildren(...data.voices.map(voice => {
      const option = document.createElement('option');
      option.value = voice.id;
      option.label = [voice.name, voice.locale].filter(Boolean).join(' · ');
      return option;
    }));
    for (const choice of fields.cast.querySelectorAll('.reference')) fillReferences(choice);
  }).catch(() => {
    voiceChoices.delete(provider);
    if (selectedProvider() === provider) fields.voiceState.hidden = false;
  });
}
function isShortLine(text) {
  const letters = text.replace(/[\p{P}\p{Z}\s]/gu, '');
  return /^[\p{Script=Han}]{1,4}$/u.test(letters);
}
function updateShortReview() {
  const gsv = (selectedProvider() || defaultProvider) === 'gsv';
  const count = gsv ? reviewRows.filter(row => isShortLine(row.text)).length : 0;
  fields.checkShort.hidden = !count;
  fields.shortLabel.textContent = count ? '检查 ' + count + ' 条短句' : '';
}
fields.checkShort.addEventListener('click', () => {
  fields.reviewScope.value = 'short';
  fields.reviewSearch.value = '';
  fields.review.open = true;
  filterReview();
  fields.reviewScope.focus({ preventScroll: true });
  fields.review.scrollIntoView({ block: 'nearest' });
});
function updateReview(rows, roles) {
  const pending = rows.filter(row => uncertainRole.test(row.role)).length;
  fields.review.hidden = !rows.length;
  fields.reviewCount.textContent = pending ? pending + ' 句说话人待确认' : '校对台词';
  if (rows.length && !reviewInitialized) {
    reviewInitialized = true;
    fields.reviewScope.value = pending || focusReview ? 'pending' : roles.some(role => role !== '旁白') ? 'dialogue' : 'all';
    fields.review.open = pending > 0 || focusReview;
  }
  reviewRows = rows;
  updateShortReview();
  reviewChoices = [...new Set(['旁白', ...roles, ...bookCast.keys()])].filter(role => !uncertainRole.test(role));
  playbackReviewMatches = playbackReview?.texts.length === rows.length
    && rows.every((row, index) => reviewText(row.text) === playbackReview.texts[index]);
  if (!playbackReviewMatches) reviewedRange = undefined;
  updateReviewPlayback();
  renderReview();
}
function assignSpeaker(row, role) {
  fields.script.setRangeText(role + '｜' + row.text, row.start, row.end, 'select');
  fields.script.dispatchEvent(new Event('input', { bubbles: true }));
  const remaining = fields.reviewLines.querySelector('li[value="' + row.line + '"] select');
  (remaining || fields.reviewLines.querySelector('select') || fields.reviewScope).focus({ preventScroll: true });
}
fields.cancelRole.addEventListener('click', () => fields.roleDialog.close());
fields.roleName.addEventListener('input', () => fields.roleName.setCustomValidity(''));
function addSpeaker(row, excerpt) {
  fields.roleHeading.textContent = '为第 ' + row.line + ' 行新增角色';
  fields.roleExcerpt.textContent = excerpt;
  fields.roleName.value = '';
  fields.roleName.setCustomValidity('');
  fields.roleForm.onsubmit = event => {
    event.preventDefault();
    const name = fields.roleName.value.trim();
    const role = reviewRole(name, reviewAliases());
    if (!name || name.length > 32 || /[|｜\u2028\u2029\u0000-\u001f\p{Surrogate}]/u.test(name + role) || uncertainRole.test(role)) {
      fields.roleName.setCustomValidity('请填写 1–32 个字符的明确角色名，不能包含分隔符「｜」或「|」。');
      fields.roleName.reportValidity();
      return;
    }
    fields.roleDialog.close();
    assignSpeaker(row, role);
  };
  fields.roleDialog.showModal();
}
function renderReview() {
  if (!fields.review.open) return;
  const scope = fields.reviewScope.value;
  const search = fields.reviewSearch.value.trim().toLowerCase();
  const rows = reviewRows.filter(({ role, text }) =>
    (scope === 'all' || (scope === 'pending' && uncertainRole.test(role))
      || (scope === 'dialogue' && role !== '旁白') || (scope === 'short' && isShortLine(text)))
    && (!search || role.toLowerCase().includes(search) || text.toLowerCase().includes(search)));
  const pages = Math.max(1, Math.ceil(rows.length / reviewPageSize));
  reviewPage = Math.min(reviewPage, pages - 1);
  const first = reviewPage * reviewPageSize;
  const last = Math.min(first + reviewPageSize, rows.length);
  fields.reviewStatus.textContent = rows.length ? '显示第 ' + (first + 1) + '–' + last + ' 条，共 ' + rows.length + ' 条'
    : scope === 'pending' && !search ? '本章没有待确认的台词。' : '没有符合条件的台词';
  if (scope === 'short' && rows.length) fields.reviewStatus.textContent += '。单字和语气词容易读偏，建议先逐行试听。';
  if (reviewedRange) {
    const [start, end] = reviewedRange.map(index => reviewRows[index].line);
    fields.reviewStatus.textContent += start === end ? ' · 所听片段对应第 ' + start + ' 行'
      : ' · 所听片段对应第 ' + start + '–' + end + ' 行';
  }
  fields.reviewPages.hidden = pages === 1;
  fields.reviewPrevious.disabled = reviewPage === 0;
  fields.reviewNext.disabled = reviewPage + 1 === pages;
  fields.reviewLines.replaceChildren(...rows.slice(first, last).map(row => {
    const item = document.createElement('li');
    const snippet = document.createElement('span');
    const select = document.createElement('select');
    const edit = document.createElement('button');
    const listen = document.createElement('button');
    const add = document.createElement('button');
    const text = row.text.trim();
    item.value = row.line;
    if (reviewedRange && row.line >= reviewRows[reviewedRange[0]].line && row.line <= reviewRows[reviewedRange[1]].line) {
      item.classList.add('playing-range');
    }
    snippet.textContent = text.length <= 120 ? text : text.slice(0, 119).replace(/\p{Surrogate}$/u, '') + '…';
    snippet.dataset.line = '第 ' + row.line + ' 行';
    select.setAttribute('aria-label', '第 ' + row.line + ' 行说话人');
    if (uncertainRole.test(row.role)) {
      const prompt = new Option('待确认', '', true, true);
      prompt.disabled = true;
      select.append(prompt);
    }
    select.append(...reviewChoices.map(role => new Option(role, role)));
    select.value = uncertainRole.test(row.role) ? '' : row.role;
    edit.type = 'button';
    edit.textContent = '定位台词';
    edit.setAttribute('aria-label', '定位第 ' + row.line + ' 行台词');
    edit.addEventListener('click', () => {
      fields.script.focus();
      fields.script.setSelectionRange(row.start, row.end);
    });
    listen.type = 'button';
    listen.textContent = '试听此行';
    listen.setAttribute('aria-label', '试听第 ' + row.line + ' 行台词');
    listen.addEventListener('click', () => playRolePreview(row.role, row.line));
    add.type = 'button';
    add.className = 'add-role';
    add.textContent = '新增角色';
    add.setAttribute('aria-label', '为第 ' + row.line + ' 行新增角色');
    add.setAttribute('aria-haspopup', 'dialog');
    add.addEventListener('click', () => addSpeaker(row, snippet.textContent));
    select.addEventListener('change', () => assignSpeaker(row, select.value));
    item.append(select, edit, listen, add, snippet);
    return item;
  }));
}
function reviewText(text) { return text.replace(/\s+/gu, ''); }
function preparePlaybackReview() {
  const texts = reviewRows.map(row => reviewText(row.text));
  const ends = [];
  let total = 0;
  for (const text of texts) {
    total += text.length;
    ends.push(total);
  }
  playbackReview = { texts, ends, text: texts.join(''), offset: 0, row: 0 };
  playbackReviewMatches = true;
}
function mapPlaybackPart(part) {
  const source = playbackReview;
  if (source?.offset === undefined) return;
  const text = reviewText(part.text);
  // Follow script order so repeated dialogue maps to its own occurrence.
  if (!text || !source.text.startsWith(text, source.offset)) {
    source.offset = undefined;
    return;
  }
  const from = source.row;
  const end = source.offset + text.length;
  while (source.ends[source.row] < end) source.row++;
  const to = source.row;
  if (source.ends[source.row] === end) source.row++;
  source.offset = end;
  return [from, to];
}
function updateReviewPlayback() {
  fields.reviewPlayback.hidden = !playbackReviewMatches || !queue[current]?.reviewRange;
}
fields.reviewPlayback.addEventListener('click', () => {
  const playing = completePlaying && fields.audio.readyState > 0
    ? Math.max(0, offsets.findLastIndex(offset => offset <= fields.audio.currentTime)) : current;
  const range = queue[playing]?.reviewRange;
  if (!playbackReviewMatches || !range) return;
  clearPauseTimer();
  waitingSince = pendingStart = undefined;
  fields.audio.pause();
  showListeningState();
  reviewedRange = range;
  fields.reviewScope.value = 'all';
  fields.reviewSearch.value = '';
  fields.review.open = true;
  reviewPage = Math.floor(range[0] / reviewPageSize);
  renderReview();
  const line = reviewRows[range[0]].line;
  const entry = fields.reviewLines.querySelector('li[value="' + line + '"]');
  entry?.querySelector('select')?.focus({ preventScroll: true });
  entry?.scrollIntoView({ block: 'center' });
});
function reviewAliases() {
  return new Map(Object.entries(task?.aliases || {}).map(([alias, name]) => [alias.trim(), name]));
}
function reviewRole(raw, aliases) {
  const name = (aliases.get(raw) || raw).trim();
  return /^(?:旁白|narrator)$/iu.test(name) ? '旁白' : name;
}
function suggestReadings() {
  const used = fields.pronunciation.value.split(/\n/).map(s => s.split('=')[0].trim()).filter(Boolean);
  const text = fields.script.value;
  const words = Object.entries({
    银行行长:'银航航掌', 银行:'银航', 行长:'航掌', 一行字:'一杭字', 内行:'内航',
    很长很长:'很常很常', 长大:'掌大', 长辈:'掌辈', 长安:'常安', 长江:'常江',
    重庆:'崇庆', 重新:'崇新', 重复:'崇复', 重逢:'崇逢', 重重叠叠:'崇崇叠叠',
    还钱:'环钱', 归还:'归环', 还给:'环给', 还书:'环书', 弹开:'谈开', 弹琴:'谈琴',
    音乐:'音月', 乐器:'月器', 乐队:'月队', 角色:'决色', 主角:'主决',
    西藏:'西葬', 调整:'条整', 调查:'掉查', 曲折:'屈折', 弯曲:'弯屈'
  }).filter(([word]) => text.includes(word) && !used.some(item => item.includes(word) || word.includes(item)));
  fields.soundHints.hidden = !words.length;
  fields.suggestionCount.textContent = words.length ? words.length + ' 条读音建议' : '';
  fields.soundWords.replaceChildren(...words.map(([word, reading]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = word + ' → ' + reading;
    const value = [fields.pronunciation.value.trimEnd(), word + '=' + reading].filter(Boolean).join('\n');
    button.disabled = value.length > fields.pronunciation.maxLength;
    if (button.disabled) button.title = '词典长度已达上限';
    button.onclick = () => {
      fields.pronunciation.value = value;
      fields.pronunciation.dispatchEvent(new Event('input', { bubbles: true }));
      fields.pronunciation.focus();
      fields.pronunciation.scrollTop = fields.pronunciation.scrollHeight;
    };
    return button;
  }));
}
fields.pronunciation.addEventListener('input', suggestReadings);
function fillReferences(select) {
  const value = directions.get(select.dataset.role)?.[select.dataset.field] || '';
  const options = Array.from(fields.voiceOptions.options, item => new Option(item.value, item.value));
  if (value && !options.some(item => item.value === value)) options.push(new Option(value, value));
  select.replaceChildren(new Option(select.dataset.field === 'singleVoice' ? '跟随角色' : '沿用原音色', ''), ...options);
  select.value = value;
}
function directionRow(role) {
  const row = document.createElement('details');
  row.className = 'direction';
  const summary = document.createElement('summary');
  const note = document.createElement('p');
  note.textContent = '单字音色仅用于单个汉字的台词，会替换整套声音。建议选同声线的另一段录音，先试听。';
  row.append(summary);
  function control(title, options) {
    const label = document.createElement('label');
    const select = document.createElement('select');
    for (const [value, text] of Object.entries(options)) select.append(new Option(text, value));
    label.append(title, select);
    row.append(label);
    return select;
  }
  const active = directions.get(role);
  const pace = control('节奏', {natural:'自然', gentle:'舒缓', lively:'轻快', measured:'沉稳'});
  pace.value = active?.pace || 'natural';
  const reference = control('语气参考', {});
  const single = control('单字音色', {});
  for (const select of [reference, single]) {
    select.className = 'reference';
    select.dataset.role = role;
    select.dataset.field = select === reference ? 'prompt' : 'singleVoice';
    fillReferences(select);
  }
  row.append(note);
  function describe() {
    summary.textContent = '语气 · ' + pace.selectedOptions[0].text
      + (reference.value ? ' · ' + reference.value : '')
      + (single.value ? ' · 单字 ' + single.value : '');
  }
  function changed() {
    if (pace.value === 'natural' && !reference.value && !single.value) directions.delete(role);
    else directions.set(role, {pace:pace.value, prompt:reference.value, ...(single.value ? {singleVoice:single.value} : {})});
    describe();
  }
  row.addEventListener('input', changed);
  row.addEventListener('change', changed);
  describe();
  return row;
}
function syncCast(event) {
  suggestReadings();
  const provider = selectedProvider();
  const aliases = reviewAliases();
  const rows = [];
  let offset = 0;
  for (const [index, line] of fields.script.value.split(/[\n\u2028\u2029]/u).entries()) {
    const start = offset;
    offset += line.length + 1;
    const tagged = scriptLine.exec(line.trimStart());
    if (!tagged?.[4].trim()) continue;
    const raw = (tagged[1] ?? tagged[2] ?? tagged[3]).trim();
    if (!raw) continue;
    rows.push({ role: reviewRole(raw, aliases), text: tagged[4],
      start, end: start + line.length, line: index + 1 });
  }
  const roles = [...new Set(rows.map(row => row.role))].slice(0, 100);
  updateReview(rows, roles);
  updateScriptInfo(roles, rows);
  const key = JSON.stringify([provider, roles]);
  if (castKey === key) return;
  castKey = key;
  fields.cast.replaceChildren(...roles.map(role => {
    const row = document.createElement('div');
    row.className = 'cast-row';
    const label = document.createElement('label');
    const input = document.createElement('input');
    const listen = document.createElement('button');
    const draftKey = roleKey(provider, role);
    const assigned = provider === task?.provider ? assignedVoice(role) : '';
    const fallback = provider === task?.provider && usesFallback(role);
    input.value = castDrafts.get(draftKey) ?? (fallback ? '' : assigned || '');
    input.placeholder = fallback ? '使用备用音色' : assigned || '自动分配';
    input.maxLength = 128;
    input.dataset.role = role;
    input.setAttribute('list', 'voiceOptions');
    input.addEventListener('input', () => castDrafts.set(draftKey, input.value));
    input.addEventListener('focus', populateVoices);
    listen.type = 'button';
    listen.innerHTML = '${icon('headphones')}';
    listen.title = '试听' + role + '的台词';
    listen.setAttribute('aria-label', '试听' + role + '的台词');
    listen.addEventListener('click', () => playRolePreview(role));
    const badge = document.createElement('span');
    badge.className = 'avatar';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = Array.from(role)[0];
    label.append(badge, role, input);
    row.append(label, listen, directionRow(role));
    return row;
  }));
  updateWarmup();
  // Don't contact a remote voice directory just because a chapter was opened.
  if (roles.length && (event || provider === 'gsv')) populateVoices();
}
function assignedVoice(role) {
  if (task?.status === 'draft' && bookCast.has(role)) return bookCast.get(role);
  return task && Object.hasOwn(task.cast, role) ? task.cast[role] : bookCast.get(role);
}
function usesFallback(role) {
  return Boolean(task?.fallbackVoice && task.unmapped.includes(role) && !bookCast.has(role));
}
function cancelRolePreview() {
  if (!audition) return;
  audition.abort();
  audition = undefined;
  fields.rolePreviewAudio.pause();
  fields.rolePreviewAudio.removeAttribute('src');
  fields.rolePreviewAudio.load();
  fields.rolePreviewAudio.hidden = true;
  fields.rolePreview.hidden = true;
}
async function playRolePreview(role, line) {
  cancelRolePreview();
  fields.audio.pause();
  if (pendingStart || waitingSince !== undefined) fields.cancelListenWait.click();
  const controller = new AbortController();
  audition = controller;
  if (line === undefined) fields.cast.after(fields.rolePreview);
  else fields.reviewStatus.before(fields.rolePreview);
  fields.rolePreview.hidden = false;
  fields.rolePreviewStatus.textContent = line === undefined ? '正在准备' + role + '的试听…' : '正在准备第 ' + line + ' 行的试听…';
  if (line !== undefined) fields.rolePreview.scrollIntoView({ block: 'nearest' });
  try {
    const clip = await request('/audition', { from: task?.id, ...editorValues(false), role, line }, controller.signal);
    if (audition !== controller) return;
    const caption = role + ' · ' + clip.voice + ' · ' + clip.text;
    fields.rolePreviewStatus.textContent = caption;
    fields.rolePreviewAudio.src = clip.audioUrl;
    fields.rolePreviewAudio.hidden = false;
    await fields.rolePreviewAudio.play().catch(() => {
      if (audition === controller) fields.rolePreviewStatus.textContent = caption + '。点击播放器试听。';
    });
  } catch (error) {
    if (audition === controller) fields.rolePreviewStatus.textContent = error.message;
  }
}
function bookCastChanges() {
  return Object.fromEntries(castInputs().filter(([role, voice]) =>
    voice && Object.hasOwn(task.cast, role) && voice !== task.cast[role]));
}
function updateBookCastAction() {
  const available = task?.status === 'complete' && task.chapters.some(chapter => chapter.id === task.id)
    && task.chapters.filter(chapter => chapter.provider === task.provider && chapter.status === 'complete').length > 1;
  fields.applyBookCast.hidden = !available;
  fields.applyBookCast.disabled = !available || recasting || task.chapters.some(pendingChapter)
    || selectedProvider() !== task.provider || !Object.keys(bookCastChanges()).length;
  const canApply = task?.status === 'complete' && task.chapters.some(chapter => chapter.id === task.id);
  fields.applyBookPronunciation.hidden = !canApply;
  fields.applyBookPronunciation.disabled = !canApply || recasting || task.chapters.some(pendingChapter);
}
function clearPauseTimer() {
  if (pauseTimer !== undefined) clearTimeout(pauseTimer);
  pauseTimer = undefined;
}
function continuePlayback() {
  if (waitingSince === undefined || completePlaying) return;
  const next = queue[current + 1];
  if (!next) {
    if (finished) {
      waitingSince = undefined;
      chapterEnded();
    } else showListeningState('等待本章下一段生成', true);
    return;
  }
  showListeningState();
  clearPauseTimer();
  const remaining = (next.pauseBefore || 0) * 1000 / fields.audio.playbackRate - (performance.now() - waitingSince);
  if (remaining > 0) pauseTimer = setTimeout(continuePlayback, Math.ceil(remaining));
  else playPart(current + 1);
}
function showPart(part) {
  const speaker = document.createElement('strong');
  const voice = document.createElement('small');
  voice.textContent = ' · ' + part.voice + ' · 第 ' + (current + 1) + ' 段';
  speaker.append(part.role, voice);
  fields.reading.replaceChildren(speaker, part.text);
  fields.parts.querySelector('[aria-current]')?.removeAttribute('aria-current');
  fields.parts.children[current]?.querySelector('button')?.setAttribute('aria-current', 'true');
  updateReviewPlayback();
}
function showListeningState(message = '', waiting = false) {
  fields.listenState.textContent = message;
  fields.listenState.hidden = !message;
  fields.cancelListenWait.hidden = !waiting;
}
function showBookmark(saved) {
  bookmark = saved;
  fields.resumeListen.disabled = saved?.pending === true;
  fields.resumeListen.hidden = !saved || saved.finished || (saved.id === id && !saved.revised && saved.seconds < 1);
  if (fields.resumeListen.hidden) return;
  if (saved.pending) {
    fields.resumeListen.textContent = '等待校对后的台词生成';
    return;
  }
  const minute = Math.floor(saved.seconds / 60);
  const second = Math.floor(saved.seconds % 60);
  fields.resumeListen.textContent = '继续第 ' + saved.chapter + ' 章 · ' + minute + ':' + String(second).padStart(2, '0');
}
function remember(chapterId, seconds, ended = false, force = false) {
  if (!chapterId || !Number.isFinite(seconds)) return;
  const now = Date.now();
  if (!force && now - progressStamp < 4000) return;
  progressStamp = Math.max(now, progressStamp + 1);
  return fetch(api + '/listening', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: chapterId, seconds, finished: ended, seenAt: progressStamp }) }).catch(() => {});
}
function rememberCurrent(force) {
  if (!listening || !task || current < 0 || !queue.length || !fields.audio.readyState || fields.audio.seeking) return;
  const position = fields.audio.currentTime + (completePlaying ? 0 : offsets[current]);
  return remember(id, Math.max(0, Math.min(length, position)), false, force);
}
function setTrack(source, seek = 0) {
  const audio = fields.audio;
  const version = ++audioVersion;
  const sameSource = audio.src === new URL(source, location.href).href;
  if (!sameSource) {
    audio.defaultPlaybackRate = audio.playbackRate;
    audio.src = source;
  }
  const apply = () => {
    if (version === audioVersion) audio.currentTime = Math.max(0, Math.min(seek, audio.duration || seek));
  };
  if (sameSource && audio.readyState > 0) apply();
  else audio.addEventListener('loadedmetadata', apply, { once: true });
  return version;
}
function playPart(index, position = offsets[index]) {
  if (!queue[index]) return;
  pendingStart = undefined;
  clearPauseTimer();
  waitingSince = undefined;
  current = index;
  const part = queue[index];
  showPart(part);
  const chapterFile = task.audioUrl || task.previewUrl;
  completePlaying = Boolean(chapterFile);
  const version = setTrack(chapterFile || part.url, completePlaying ? position
    : Math.min(position - offsets[index], Math.max(0, part.duration - 0.02)));
  fields.audio.play().catch(error => {
    if (version !== audioVersion || error.name === 'AbortError') return;
    showListeningState(error.name === 'NotAllowedError'
      ? '浏览器已阻止自动播放，请点击播放器的播放键。' : '播放中断，请点击播放器重试。');
  });
}
function playWhenReady() {
  if (!pendingStart) return;
  if (!queue.length) {
    if (finished) { pendingStart = undefined; showListeningState('本章暂无可播放的音频'); }
    else showListeningState('等待本章的首段音频', true);
    return;
  }
  if (!finished && pendingStart.seconds > length) {
    showListeningState('等待续听位置的音频生成', true);
    return;
  }
  const seconds = Math.min(pendingStart.seconds, Math.max(0, length - 0.05));
  showListeningState();
  playPart(Math.max(0, offsets.findLastIndex(offset => offset <= seconds)), seconds);
}
function switchPlayback(chapter, seconds = 0, { generated = false, listen = true } = {}) {
  currentLoad++;
  clearTimeout(nextPoll);
  statusRequest?.abort();
  clearPauseTimer();
  cancelRolePreview();
  audioVersion++;
  listening = false;
  fields.audio.defaultPlaybackRate = fields.audio.playbackRate;
  fields.audio.pause();
  fields.audio.removeAttribute('src');
  fields.audio.load();
  id = chapter.id;
  const url = new URL(location.href);
  url.searchParams.set('id', id);
  if (generated) {
    url.hash = '';
    history.pushState(null, '', url);
    window.addEventListener('popstate', returnFromPlayback);
  } else history.replaceState(null, '', url);
  task = undefined;
  current = -1;
  queue.length = 0;
  offsets.length = 0;
  length = 0;
  waitingSince = undefined;
  completePlaying = false;
  announced = false;
  finished = false;
  editorDirty = false;
  reviewInitialized = false;
  reviewPage = 0;
  playbackReview = reviewedRange = undefined;
  playbackReviewMatches = false;
  updateReviewPlayback();
  fields.reviewSearch.value = '';
  fields.review.open = false;
  chapterListKey = '';
  chapterPage = undefined;
  castKey = '';
  castDrafts.clear();
  directions.clear();
  hadDirections = false;
  fallbackDrafts.clear();
  if (!generated) cancelWarmup();
  fields.parts.replaceChildren();
  fields.play.disabled = true;
  fields.reconnect.hidden = true;
  fields.stop.hidden = true;
  fields.retry.hidden = true;
  fields.subtitles.hidden = fields.download.hidden = true;
  fields.chapters.hidden = true;
  fields.editor.hidden = true;
  fields.bookUpload.hidden = true;
  fields.collection.hidden = true;
  fields.bookCastState.hidden = true;
  fields.reading.textContent = '';
  fields.status.textContent = '正在读取第 ' + chapter.chapter + ' 章…';
  pendingStart = listen ? { seconds } : undefined;
  showBookmark();
  showListeningState(listen ? '等待本章的首段音频' : '', listen);
  void refresh(currentLoad);
}
function returnFromPlayback() {
  const target = new URL(location.href);
  if (target.searchParams.get('id') === id) return;
  if (!editorDirty) return location.reload();
  // A same-document Back has already moved the URL. Restore the edited
  // chapter before prompting, so Keep editing also keeps its shareable link.
  const editing = new URL(target);
  editing.hash = '';
  editing.searchParams.set('id', id);
  history.pushState(null, '', editing);
  requestSavedVersion(true, () => {
    editorDirty = false;
    history.back();
  });
}
function chapterEnded() {
  if (!task) return;
  const wasListening = listening;
  listening = false;
  const next = task.chapters.find(chapter => chapter.chapter === task.chapter + 1);
  if (!wasListening) return;
  if (task.status === 'complete' && next && fields.continuous.checked) {
    if (editorDirty || fields.roleDialog.open) showListeningState('本章正在编辑，自动续播已暂停');
    else if (next.status === 'complete' || pendingChapter(next)) {
      remember(next.id, 0, false, true);
      switchPlayback(next);
      return;
    } else showListeningState('下一章尚不可播放，可在章节列表查看');
  }
  remember(id, length, !next && task.status === 'complete', true);
}
fields.audio.addEventListener('ended', () => {
  if (!completePlaying) { waitingSince = performance.now(); continuePlayback(); }
  else chapterEnded();
});
fields.audio.addEventListener('play', () => {
  cancelRolePreview();
  clearPauseTimer();
  waitingSince = undefined;
  listening = true;
  showBookmark();
  showListeningState();
});
fields.audio.addEventListener('pause', () => { if (!fields.audio.ended) rememberCurrent(true); });
fields.audio.addEventListener('seeked', () => rememberCurrent(true));
window.addEventListener('pagehide', () => rememberCurrent(true));
function syncPlaybackRate() {
  const speed = String(fields.audio.playbackRate);
  fields.speechRate.querySelector('option[data-custom]')?.remove();
  if (![...fields.speechRate.options].some(option => option.value === speed)) {
    const option = new Option(speed + '×', speed);
    option.dataset.custom = '';
    fields.speechRate.append(option);
  }
  fields.speechRate.value = speed;
  fields.bookExportRate.hidden = task?.status === 'draft' || fields.bookFormat.value !== 'm4b';
  fields.bookExportRate.textContent = '按 ' + speed + '× 导出';
}
function setPlaybackRate(speed) {
  fields.audio.defaultPlaybackRate = speed;
  fields.audio.playbackRate = speed;
  syncPlaybackRate();
}
fields.speechRate.addEventListener('change', () => {
  playbackInitialized = true;
  setPlaybackRate(Number(fields.speechRate.value));
});
fields.bookFormat.addEventListener('change', syncPlaybackRate);
fields.audio.addEventListener('ratechange', () => {
  syncPlaybackRate();
  continuePlayback();
});
fields.audio.addEventListener('timeupdate', () => {
  // Replacing a clip with the chapter emits a timeupdate at zero before
  // loadedmetadata applies the target offset. Keep the current line until then.
  if (!fields.audio.readyState || fields.audio.seeking) return;
  rememberCurrent(false);
  if (!completePlaying) return;
  const index = offsets.findLastIndex(offset => offset <= fields.audio.currentTime);
  if (index < 0 || index === current) return;
  current = index;
  showPart(queue[index]);
});
fields.play.addEventListener('click', () => {
  pendingStart = { seconds: 0 };
  playWhenReady();
});
fields.resumeListen.addEventListener('click', () => {
  if (!bookmark || bookmark.pending) return;
  if (bookmark.id !== id) {
    if (editorDirty) { showListeningState('本章有未保存的修改，请保存后再切换'); return; }
    switchPlayback(bookmark, bookmark.seconds);
  }
  else { pendingStart = { seconds: bookmark.seconds }; playWhenReady(); }
});
fields.cancelListenWait.addEventListener('click', () => {
  pendingStart = undefined;
  waitingSince = undefined;
  clearPauseTimer();
  rememberCurrent(true);
  listening = false;
  showListeningState();
});
fields.stop.addEventListener('click', async () => {
  try { await request('/cancel', { id }); } catch (error) { fields.status.textContent = error.message; }
});
fields.retry.addEventListener('click', async () => {
  fields.retry.disabled = true;
  try {
    const data = await request('/start', { from: id });
    location.assign(data.viewUrl);
  } catch (error) {
    fields.status.textContent = error.message;
    fields.retry.disabled = false;
  }
});
function requestSavedVersion(leaving, proceed) {
  fields.pendingMessage.textContent = leaving
    ? '本章有未保存的修改。离开会丢失这些修改，请先生成本章。'
    : '本章的修改尚未生成，下载的音频将不包含这些修改。';
  fields.proceedWithSaved.textContent = leaving ? '放弃修改并离开' : '下载已生成版本';
  fields.proceedWithSaved.onclick = () => {
    fields.reviewNavigationStatus.hidden = true;
    proceed();
  };
  fields.reviewNavigationStatus.hidden = false;
  fields.keepEditing.focus({ preventScroll: true });
  fields.reviewNavigationStatus.scrollIntoView({ block: 'nearest' });
}
fields.keepEditing.addEventListener('click', () => {
  fields.reviewNavigationStatus.hidden = true;
  fields.script.focus();
});
function downloadFile(href, name) {
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  link.click();
}
fields.download.addEventListener('click', event => {
  if (!editorDirty) return;
  event.preventDefault();
  requestSavedVersion(false, () => downloadFile(fields.download.href, fields.download.download));
});
fields.exportBook.addEventListener('click', () => {
  if (editorDirty) requestSavedVersion(false, exportBook);
  else void exportBook();
});
async function exportBook() {
  if (!task || fields.exportBook.disabled) return;
  const chapterId = id;
  const format = fields.bookFormat.value || undefined;
  const speed = format === 'm4b' ? fields.audio.playbackRate : undefined;
  exporting = true;
  fields.exportBook.disabled = true;
  fields.bookFormat.disabled = true;
  fields.exportState.hidden = true;
  try {
    const data = await request('/book', { id: chapterId, format, speed });
    if (data.format === 'm4b') {
      fields.exportState.hidden = false;
      fields.exportState.textContent = '正在编码 M4B…';
      const path = '/book/encoding?' + new URLSearchParams({ id: chapterId, version: data.version, speed: data.speed });
      for (;;) {
        const state = await request(path);
        if (state.status === 'ready') break;
        if (state.status === 'failed') throw Error(state.error);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      fields.exportState.hidden = true;
    }
    downloadFile(data.audioUrl, data.title + '·全书.' + data.format);
  } catch (error) {
    fields.exportState.hidden = false;
    fields.exportState.textContent = error.message;
  } finally {
    exporting = false;
    fields.bookFormat.disabled = false;
    fields.exportBook.disabled = !task || task.remainingUploadChapters > 0 || task.chapters.some(chapter => chapter.status !== 'complete');
  }
}
fields.stopBook.addEventListener('click', async () => {
  fields.stopBook.disabled = true;
  try { await request('/book/cancel', { id }); }
  catch (error) { fields.status.textContent = error.message; }
  finally { fields.stopBook.disabled = false; }
});
fields.retryBook.addEventListener('click', async () => {
  fields.retryBook.disabled = true;
  try {
    const data = await request('/book/retry', { id });
    location.assign(data.viewUrl);
  } catch (error) {
    fields.status.textContent = error.message;
    fields.retryBook.disabled = false;
  }
});
fields.publishBook.addEventListener('click', async () => {
  if (recasting) return;
  if (task?.status === 'draft' && !fields.editor.reportValidity()) return;
  cancelRolePreview();
  fields.publishBook.disabled = true;
  fields.generate.disabled = true;
  try {
    const rate = fields.audio.playbackRate;
    const edits = task?.status === 'draft' && (editorDirty || (rate >= 0.5 && rate <= 2 && rate !== task.speed))
      ? editorValues(false) : {};
    const data = await request('/book/publish', { id, ...edits });
    editorDirty = false;
    openGeneratedChapter(data);
  } catch (error) {
    fields.status.textContent = error.message;
    fields.publishBook.disabled = false;
    fields.generate.disabled = task?.status === 'queued';
  }
});
fields.applyBookCast.addEventListener('click', async () => {
  if (!task || fields.applyBookCast.disabled) return;
  const chapter = chapterValues();
  fields.bookCastState.hidden = false;
  if (fields.nextChapter.checked || JSON.stringify(chapter) !== originalChapter) {
    fields.bookCastState.textContent = '请先保存本章的台词、标题、语气、停顿或备用音色修改，再同步角色音色。';
    return;
  }
  if (fields.pronunciation.value.trim() !== originalPronunciation) {
    fields.bookCastState.textContent = '请先应用本书发音词典的修改，再同步角色音色。';
    return;
  }
  recasting = true;
  updateBookCastAction();
  fields.generate.disabled = true;
  fields.bookCastState.textContent = '正在更新同一提供方已生成的章节…';
  try {
    const data = await request('/book/recast', { id, cast: bookCastChanges() });
    editorDirty = false;
    location.assign(data.viewUrl);
  } catch (error) {
    fields.bookCastState.textContent = error.message;
    recasting = false;
    fields.generate.disabled = false;
    updateBookCastAction();
  }
});
fields.applyBookPronunciation.addEventListener('click', async () => {
  if (!task || fields.applyBookPronunciation.disabled) return;
  fields.pronunciationState.hidden = false;
  if (fields.nextChapter.checked || JSON.stringify(chapterValues()) !== originalChapter
    || Object.keys(editorValues(false).cast).length) {
    fields.pronunciationState.textContent = '请先保存本章的台词、语气或音色修改，再应用本书发音词典。';
    return;
  }
  cancelRolePreview();
  recasting = true;
  fields.generate.disabled = true;
  updateBookCastAction();
  fields.pronunciationState.textContent = '正在查找需要更新读音的章节…';
  try {
    const data = await request('/book/pronunciation', { id, pronunciation: fields.pronunciation.value.trim() });
    editorDirty = false;
    if (data.chapterCount) {
      location.assign(data.viewUrl);
      return;
    }
    fields.pronunciation.value = originalPronunciation = data.pronunciation;
    originalEditor = editorSnapshot();
    fields.pronunciationState.textContent = '发音词典已保存。本书已生成的音频可继续使用。';
  } catch (error) {
    fields.pronunciationState.textContent = error.message;
  }
  recasting = false;
  fields.generate.disabled = false;
  updateBookCastAction();
});
function addPart(part) {
  const index = queue.push({ ...part, reviewRange: mapPlaybackPart(part) }) - 1;
  length += part.pauseBefore || 0;
  offsets.push(length);
  length += part.duration;
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = part.role + ' · ' + part.text.slice(0, 45);
  button.addEventListener('click', () => playPart(index));
  item.append(button);
  fields.parts.append(item);
}
function supersededDraft(data) {
  return data.status === 'draft' && data.chapters.some(chapter => chapter.chapter === data.chapter && chapter.id !== data.id);
}
async function openChapterLink(event) {
  const link = event.currentTarget;
  if (!task || supersededDraft(task) || !editorDirty
    || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (task.status !== 'draft') {
    requestSavedVersion(true, () => location.assign(link.href));
    return;
  }
  if (fields.generate.disabled || !fields.editor.reportValidity()) return;
  fields.generate.disabled = true;
  fields.publishBook.disabled = true;
  try {
    const saved = await request('/start', { from: task.id, ...editorValues(false) });
    editorDirty = false;
    location.assign(link.dataset.chapterId === task.id ? saved.viewUrl + link.hash : link.href);
  } catch (error) {
    fields.status.textContent = error.message;
    fields.status.scrollIntoView({ block: 'nearest' });
    fields.generate.disabled = false;
    fields.publishBook.disabled = false;
  }
}
fields.nextReviewChapter.addEventListener('click', openChapterLink);
function renderBookChapters() {
  if (!task) return;
  const multiple = task.chapters.length > 1;
  fields.chapterSearchControls.hidden = !multiple;
  fields.chapterList.hidden = !multiple && !supersededDraft(task);
  const query = multiple ? fields.chapterSearch.value.trim().normalize('NFKC').toLowerCase() : '';
  const scope = multiple ? fields.chapterScope.value : 'all';
  const needsReview = task.chapters.filter(chapter => chapter.needsReview);
  const reviewLabel = needsReview.length ? '待确认对白（' + needsReview.length + ' 章）' : '待确认对白';
  if (fields.chapterReviewOption.textContent !== reviewLabel) fields.chapterReviewOption.textContent = reviewLabel;
  const nextReview = needsReview.find(chapter => chapter.chapter > task.chapter)
    ?? needsReview.find(chapter => chapter.chapter < task.chapter);
  fields.nextReviewChapter.hidden = !nextReview;
  if (nextReview) {
    fields.nextReviewChapter.href = nextReview.viewUrl + '#review';
    fields.nextReviewChapter.dataset.chapterId = nextReview.id;
    fields.nextReviewChapter.textContent = '校对第 ' + nextReview.chapter + ' 章 · ' + nextReview.title;
  }
  const chapterNumber = Number(/^(?:第\s*)?(\d+)(?:\s*[章节回])?$/u.exec(query)?.[1]);
  const chapters = task.chapters.filter(chapter => {
    if (scope === 'complete' && chapter.status !== 'complete') return false;
    if (scope === 'unfinished' && chapter.status === 'complete') return false;
    if (scope === 'review' && !chapter.needsReview) return false;
    if (!query) return true;
    return Number.isNaN(chapterNumber) ? chapter.title.normalize('NFKC').toLowerCase().includes(query)
      : chapter.chapter === chapterNumber;
  });
  const currentIndex = chapters.findIndex(chapter => chapter.chapter === task.chapter);
  const pages = Math.max(1, Math.ceil(chapters.length / chapterPageSize));
  chapterPage = Math.min(chapterPage ?? Math.max(0, Math.floor(currentIndex / chapterPageSize)), pages - 1);
  const first = chapterPage * chapterPageSize;
  const visible = chapters.slice(first, first + chapterPageSize);
  const summary = chapters.length ? '显示 ' + (first + 1) + '–' + (first + visible.length) + '，共 ' + chapters.length + ' 章'
    : '没有符合条件的章节';
  fields.chapterMatches.hidden = !multiple || (!query && scope === 'all' && pages === 1);
  if (!fields.chapterMatches.hidden && fields.chapterMatches.textContent !== summary) fields.chapterMatches.textContent = summary;
  fields.locateChapter.hidden = !multiple || (pages === 1 && visible.some(chapter => chapter.chapter === task.chapter));
  fields.chapterPages.hidden = pages === 1;
  fields.chapterPrevious.disabled = chapterPage === 0;
  fields.chapterNext.disabled = chapterPage + 1 === pages;

  const key = JSON.stringify([task.chapter, scope, visible]);
  if (key === chapterListKey) return;
  chapterListKey = key;
  const focused = fields.chapterList.contains(document.activeElement) ? document.activeElement.dataset.chapterId : undefined;
  fields.chapterList.replaceChildren(...visible.map(chapter => {
    const item = document.createElement('li');
    item.value = chapter.chapter;
    const link = document.createElement('a');
    link.href = chapter.viewUrl + (scope === 'review' ? '#review' : '');
    link.dataset.chapterId = chapter.id;
    if (chapter.chapter === task.chapter) link.setAttribute('aria-current', 'page');
    const status = { draft: '草稿', queued: '排队中', rendering: '生成中', failed: '生成失败', cancelled: '已停止' }[chapter.status];
    link.textContent = [chapter.title, status, chapter.needsReview ? '待确认对白' : ''].filter(Boolean).join(' · ');
    link.addEventListener('click', openChapterLink);
    item.append(link);
    return item;
  }));
  if (focused) {
    const link = [...fields.chapterList.querySelectorAll('a')].find(link => link.dataset.chapterId === focused);
    link?.focus({ preventScroll: true });
  }
}
function filterBookChapters() {
  chapterPage = fields.chapterScope.value === 'all' && !fields.chapterSearch.value.trim() ? undefined : 0;
  renderBookChapters();
}
fields.chapterSearch.addEventListener('input', filterBookChapters);
fields.chapterScope.addEventListener('change', filterBookChapters);
fields.chapterPrevious.addEventListener('click', () => { chapterPage--; renderBookChapters(); });
fields.chapterNext.addEventListener('click', () => { chapterPage++; renderBookChapters(); });
fields.locateChapter.addEventListener('click', () => {
  fields.chapterSearch.value = '';
  fields.chapterScope.value = 'all';
  filterBookChapters();
  fields.chapterList.querySelector('[aria-current]')?.focus();
});
function update(data) {
  task = data;
  const oldDraft = supersededDraft(data);
  finished = !pendingChapter(data);
  const drafting = data.status === 'draft';
  fields.progress.hidden = fields.audio.hidden = fields.play.hidden = drafting;
  fields.bookFormat.parentElement.hidden = fields.exportBook.hidden = drafting;
  fields.progress.max = data.total;
  fields.progress.value = data.ready;
  const engine = { gsv: 'GSV 本地', edge: 'Edge', deepseek: 'DeepSeek', custom: '自定义 TTS' }[data.provider];
  fields.book.textContent = [...new Set([data.bookTitle, data.title, engine].filter(Boolean))].join(' · ');
  fields.chapterHeading.textContent = drafting ? '草稿生成' : '章节与导出';
  fields.status.textContent = oldDraft ? '这份草稿已有更新，请从章节列表打开新版'
    : data.status === 'complete' ? '生成完成'
    : data.status === 'cancelled' ? '已停止生成'
      : data.status === 'failed' ? data.error : data.status === 'draft' ? '草稿已保存，校对后可开始生成'
        : data.status === 'queued' ? '等前面的章节完成后开始生成' : '已生成 ' + data.ready + ' / ' + data.total + ' 段';
  fields.stop.hidden = finished;
  fields.retry.hidden = data.status !== 'failed' && data.status !== 'cancelled';
  if (oldDraft || data.status === 'queued' || fields.generate.dataset.queued) {
    fields.generate.disabled = oldDraft || data.status === 'queued';
    fields.generate.dataset.queued = data.status === 'queued' ? '1' : '';
  }
  if (!announced) {
    announced = true;
    if (!playbackInitialized) {
      playbackInitialized = true;
      setPlaybackRate(data.speed ?? 1);
    }
    bookCast = new Map(Object.entries(data.bookCast || {}));
    fields.editor.hidden = false;
    fields.script.value = data.script || '';
    fields.editorTitle.textContent = drafting ? '校对草稿' : '角色与台词';
    fields.title.value = data.title;
    fields.provider.value = data.provider;
    fields.pause.value = String(data.pauseMs ?? 0);
    directions.clear();
    hadDirections = Boolean(data.directions);
    for (const [role, choice] of Object.entries(data.directions || {})) directions.set(role, choice);
    fields.fallbackVoice.value = data.fallbackVoice || '';
    fields.pronunciation.value = originalPronunciation = data.pronunciation ?? '';
    originalChapter = JSON.stringify(chapterValues());
    fields.pauseOption.hidden = !supportsPause();
    fields.nextOption.hidden = data.status === 'draft';
    fields.generate.textContent = data.status === 'draft' ? '保存草稿' : '生成';
    fields.notice.textContent = data.fallbackVoice && data.unmapped.length
      ? data.unmapped.join('、') + '使用备用音色。'
      : data.sharedVoices.length ? '部分角色共用音色，可在下方调整。' : '';
    if (!pendingStart) showBookmark(data.listening);
    syncCast();
    originalEditor = editorSnapshot();
    preparePlaybackReview();
  } else if ((bookmark?.revised || bookmark?.pending) && data.listening && !listening && !pendingStart) {
    showBookmark(data.listening);
  }
  data.parts.forEach(addPart);
  if (queue.length && current === -1) {
    current = 0;
    completePlaying = Boolean(data.audioUrl || data.previewUrl);
    setTrack(data.audioUrl || data.previewUrl || queue[0].url);
    showPart(queue[0]);
  } else continuePlayback();
  if (task !== data) return;
  playWhenReady();
  fields.play.disabled = !queue.length && finished;
  fields.play.textContent = !queue.length && !finished ? '首段生成后播放' : '从头播放';
  fields.chapters.hidden = !queue.length;
  if (data.audioUrl || data.previewUrl) {
    fields.download.href = data.audioUrl || data.previewUrl;
    fields.download.textContent = data.audioUrl ? '下载完整音频' : '下载已生成部分';
    fields.download.download = data.title + (data.audioUrl ? '' : '·已生成') + '.' + data.format;
    fields.download.hidden = false;
  }
  fields.subtitles.hidden = !data.audioUrl || !queue.length;
  fields.collection.hidden = !data.chapters.length;
  fields.continuousOption.hidden = drafting || data.chapters.length < 2;
  const working = data.chapters.some(pendingChapter);
  updateBookCastAction();
  const draftCount = data.chapters.filter(chapter => chapter.status === 'draft').length;
  fields.publishBook.hidden = !draftCount || oldDraft;
  fields.publishBook.textContent = draftCount > 1 ? '生成 ' + draftCount + ' 章草稿' : '开始生成';
  fields.stopBook.hidden = data.chapters.length < 2 || !working;
  fields.retryBook.hidden = data.chapters.length < 2 || working
    || !data.chapters.some(chapter => chapter.status === 'failed' || chapter.status === 'cancelled');
  fields.exportBook.disabled = exporting || data.remainingUploadChapters > 0 || data.chapters.some(chapter => chapter.status !== 'complete');
  fields.bookUpload.hidden = !data.remainingUploadChapters;
  fields.bookProviderOption.hidden = true;
  if (data.remainingUploadChapters) {
    fields.bookUploadTitle.textContent = '续导同一小说文件';
    fields.bookUploadHint.textContent = '还有 ' + data.remainingUploadChapters + ' 章未导入。请选择同一文件，沿用已有角色和音色。';
    fields.submitBookFile.textContent = '生成后续章节';
  }
  renderBookChapters();
  if (focusReview) {
    focusReview = false;
    fields.reviewCount.focus({ preventScroll: true });
    fields.review.scrollIntoView({ block: 'start' });
  }
}
fields.bookProvider.addEventListener('change', warmupProviderChanged);
fields.provider.addEventListener('change', event => {
  const provider = selectedProvider();
  fields.fallbackVoice.value = fallbackDrafts.get(provider) ?? (provider === task?.provider ? task.fallbackVoice || '' : '');
  fields.voiceOptions.replaceChildren();
  fields.voiceState.hidden = true;
  fields.pauseOption.hidden = !supportsPause();
  syncCast(event);
  warmupProviderChanged();
});
fields.stopRolePreview.addEventListener('click', cancelRolePreview);
fields.fallbackVoice.addEventListener('input', () => fallbackDrafts.set(selectedProvider(), fields.fallbackVoice.value));
fields.fallbackVoice.addEventListener('focus', populateVoices);
function editorChanged(event) {
  if (fields.review.contains(event.target)) return;
  if (event.target.matches('#fallbackVoice, #cast input')) updateWarmup();
  if (event.target.matches('#provider, #script, #pronunciation, #fallbackVoice, #cast input, #cast select')) cancelRolePreview();
  editorDirty = !task || editorSnapshot() !== originalEditor;
  fields.bookCastState.hidden = true;
  fields.pronunciationState.hidden = true;
  fields.reviewNavigationStatus.hidden = true;
  updateBookCastAction();
}
fields.editor.addEventListener('input', editorChanged);
fields.editor.addEventListener('change', editorChanged);
fields.script.addEventListener('input', syncCast);
fields.review.addEventListener('toggle', () => {
  if (fields.review.open) {
    if (!fields.reviewLines.contains(document.activeElement)) renderReview();
  }
  else if (fields.review.contains(fields.rolePreview)) cancelRolePreview();
});
function filterReview() {
  reviewPage = 0;
  renderReview();
}
fields.reviewSearch.addEventListener('input', filterReview);
fields.reviewSearch.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
fields.reviewScope.addEventListener('change', filterReview);
fields.reviewPrevious.addEventListener('click', () => {
  reviewPage--;
  renderReview();
});
fields.reviewNext.addEventListener('click', () => {
  reviewPage++;
  renderReview();
});
for (const button of [fields.cancelWarmup, fields.cancelBookWarmup]) {
  button.addEventListener('click', () => cancelWarmup('已取消预热。'));
}
fields.warmup.addEventListener('click', () => startWarmup(selectedWarmupVoices()));
fields.bookWarmup.addEventListener('click', () => startWarmup([]));
async function startWarmup(voices) {
  if (warming) return;
  const controller = new AbortController();
  warming = controller;
  const started = Date.now();
  showWarmup('正在预热本机 GSV，首次载入可能需要几分钟。可以直接开始生成。');
  const clock = setInterval(() => {
    if (warming !== controller) return;
    const time = Math.floor((Date.now() - started) / 1000);
    showWarmup('已等待 ' + time + ' 秒，正在加载模型或音色。可以直接开始生成。');
  }, 10000);
  try {
    const { results } = await request('/warmup', voices.length ? { voices } : { defaultVoice: true }, controller.signal);
    if (warming !== controller) return;
    const ready = results.filter(voice => voice.ok).length;
    warming = undefined;
    showWarmup(ready === 0 ? '暂未预热，可检查 GSV 引擎状态和参考音频。'
      : !voices.length && results[0].voice ? '已预热默认音色「' + results[0].voice + '」。'
        : '已预热 ' + ready + ' / ' + results.length + ' 个音色。');
  } catch (error) {
    if (warming !== controller) return;
    warming = undefined;
    showWarmup(error.message);
  } finally {
    clearInterval(clock);
  }
}
function chapterValues() {
  return { directions: (selectedProvider() || defaultProvider) === 'gsv' && (directions.size || hadDirections)
      ? Object.fromEntries(directions) : undefined,
    pauseMs: supportsPause() ? Number(fields.pause.value) : 0,
    provider: fields.provider.value || undefined, script: fields.script.value, title: fields.title.value,
    fallbackVoice: fields.fallbackVoice.value.trim() };
}
function editorSnapshot() {
  return JSON.stringify([chapterValues(), fields.nextChapter.checked, fields.pronunciation.value.trim(), castInputs()]);
}
function editorValues(nextChapter) {
  const provider = selectedProvider();
  const sameProvider = provider === task?.provider;
  const cast = Object.fromEntries(castInputs().filter(([role, voice]) => voice
    && (!sameProvider || voice !== assignedVoice(role) || (usesFallback(role) && castDrafts.has(roleKey(provider, role))))));
  const chapter = chapterValues();
  const speed = fields.audio.playbackRate;
  const pronunciation = fields.pronunciation.value.trim();
  return { ...chapter, cast, title: nextChapter && chapter.title === task?.title ? undefined : chapter.title,
    fallbackVoice: sameProvider || fallbackDrafts.has(provider) ? chapter.fallbackVoice : undefined,
    pronunciation: pronunciation === originalPronunciation ? undefined : pronunciation,
    speed: speed >= 0.5 && speed <= 2 && speed !== (task?.speed ?? 1) ? speed : undefined };
}
fields.editor.addEventListener('submit', async event => {
  event.preventDefault();
  if (fields.generate.disabled) return;
  const listen = !id && event.submitter === fields.generateListen;
  const draft = !id && event.submitter === fields.draftScene ? true : undefined;
  cancelRolePreview();
  fields.generate.disabled = true;
  setCreationBusy(true);
  fields.publishBook.disabled = true;
  try {
    const nextChapter = task?.status !== 'draft' && fields.nextChapter.checked;
    if (task && !nextChapter && listening) {
      fields.audio.pause();
      await rememberCurrent(true);
    }
    const { script, ...settings } = editorValues(nextChapter);
    const passage = sceneInput(script);
    const data = await request('/start', { from: task?.id, ...settings, ...passage, nextChapter, draft });
    editorDirty = false;
    openGeneratedChapter(data, listen);
  } catch (error) {
    fields.status.textContent = error.message;
    fields.generate.disabled = false;
    setCreationBusy(false);
    fields.status.scrollIntoView({ block: 'nearest' });
    fields.publishBook.disabled = false;
  }
});
fields.bookFile.addEventListener('change', () => {
  fields.fileLabel.textContent = fields.bookFile.files[0]?.name || '选择文件或拖到这里';
  fields.bookUploadStatus.hidden = true;
  fields.bookUploadStatus.textContent = '';
});
fields.bookUpload.addEventListener('submit', async event => {
  event.preventDefault();
  const file = fields.bookFile.files[0];
  if (!file || fields.submitBookFile.disabled) return;
  if (editorDirty && fields.script.value.trim() && !confirm('导入将离开当前编辑页，未保存的修改会丢失。继续导入吗？')) return;
  const listen = !id && event.submitter === fields.listenBookFile;
  const query = new URLSearchParams({ name: file.name });
  if (!id && event.submitter === fields.draftBook) query.set('draft', '1');
  if (id && task?.remainingUploadChapters) query.set('from', id);
  else if (fields.bookProvider.value) query.set('provider', fields.bookProvider.value);
  fields.bookFile.disabled = fields.bookProvider.disabled = fields.submitBookFile.disabled = true;
  setCreationBusy(true);
  fields.bookUploadStatus.hidden = false;
  fields.bookUploadStatus.textContent = '正在上传并提取章节…';
  try {
    const response = await fetch(api + '/book/upload?' + query, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
    });
    const book = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(book.message || (response.status === 413 ? '文件超过上传大小上限' : response.statusText));
    if (!book.viewUrl) throw Error('没有取得有声书任务，请重试');
    editorDirty = false;
    openGeneratedChapter(localizeUrls(book), listen);
  } catch (error) {
    fields.bookUploadStatus.textContent = error.message;
    fields.bookUploadStatus.scrollIntoView({ block: 'nearest' });
    fields.bookFile.disabled = fields.bookProvider.disabled = fields.submitBookFile.disabled = false;
    setCreationBusy(false);
  }
});
fields.reconnect.addEventListener('click', () => {
  fields.reconnect.hidden = true;
  fields.status.textContent = '正在重新连接…';
  void refresh();
});
async function refresh(load = currentLoad, failures = 0) {
  const controller = new AbortController();
  statusRequest = controller;
  const waitForProgress = announced && task?.status === 'rendering';
  const timeout = setTimeout(() => controller.abort(new DOMException('读取进度超时', 'TimeoutError')), 20000);
  let data;
  try {
    data = await request('/status?id=' + encodeURIComponent(id) + '&after=' + queue.length
      + (announced ? '&details=0' : '') + (waitForProgress ? '&wait=1' : ''), undefined, controller.signal);
  } catch (error) {
    if (load !== currentLoad) return;
    // Only retry the read, never repeat a synthesis or book upload.
    const transient = !error.status || error.status === 408 || error.status >= 500;
    if (transient && failures < 3) {
      fields.status.textContent = '暂时无法读取进度，正在重新连接…';
      nextPoll = setTimeout(() => refresh(load, failures + 1), 500 * 2 ** failures);
    } else {
      fields.status.textContent = transient ? '未能读取进度。重新连接可继续查看本次任务。' : error.message;
      fields.reconnect.hidden = false;
    }
    return;
  } finally {
    clearTimeout(timeout);
    if (statusRequest === controller) statusRequest = undefined;
  }
  if (load !== currentLoad) return;
  update(data);
  if (load !== currentLoad) return;
  const wait = !finished ? (task.status === 'queued' ? 600 : 0)
    : task.chapters.some(pendingChapter) ? 1000 : undefined;
  if (wait !== undefined) nextPoll = setTimeout(() => refresh(load), wait);
}
${studioScript}
if (id) refresh();
else {
  // The local catalogue identifies the configured provider without listing voices or starting an engine.
  fetch('${TTS_API_PATH}/provider/catalog', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(7000),
  }).then(response => response.ok ? response.json() : undefined).then(catalog => {
    if (id || !catalog?.current) return;
    defaultProvider = catalog.current;
    const name = { edge: 'Edge', gsv: 'GSV', deepseek: 'DeepSeek', custom: '自定义 TTS' }[defaultProvider];
    if (name) for (const field of [fields.provider, fields.bookProvider]) {
      field.options[0].textContent = name + '（默认）';
    }
    updateWarmup();
  }).catch(() => { /* Manual GSV selection still works. */ });
  window.addEventListener('pageshow', event => {
    if (!event.persisted || id) return;
    fields.bookUploadStatus.hidden = true;
    setCreationBusy(false);
  });
  const positions = [fields.status, fields.speedOption, fields.fallbackOption].map(node => {
    const marker = document.createComment(node.id);
    node.before(marker);
    return [marker, node];
  });
  restoreEditorLayout = () => {
    for (const [marker, node] of positions) marker.replaceWith(node);
    fields.editor.closest('main').classList.remove('creating');
    fields.player.hidden = false;
    fields.newBookLinks.hidden = fields.history.hidden = fields.moreOptions.hidden = fields.example.hidden = true;
    fields.sample.hidden = fields.draftScene.hidden = fields.draftBook.hidden = true;
    fields.previewCast.hidden = fields.revertScript.hidden = fields.checkResult.hidden = true;
    fields.newSession.hidden = false;
    fields.generate.textContent = '生成';
    fields.fileLabel.textContent = '选择文件或拖到这里';
    fields.generateListen.hidden = fields.listenBookFile.hidden = true;
    fields.editorTitle.textContent = '角色与台词';
    fields.book.textContent = '';
  };
  fields.sample.hidden = fields.draftScene.hidden = fields.draftBook.hidden = false;
  fields.newSession.hidden = true;
  fields.generateListen.hidden = fields.listenBookFile.hidden = false;
  fields.editor.closest('main').classList.add('creating');
  fields.player.hidden = true;
  fields.status.textContent = '';
  fields.generateListen.parentElement.after(fields.status);
  fields.status.setAttribute('aria-live', 'polite');
  fields.pauseOption.before(fields.speedOption);
  fields.moreOptions.hidden = false;
  fields.extraSettings.append(fields.fallbackOption);
  fields.editorTitle.textContent = '正文编辑';
  syncCast();
  fields.newBookLinks.hidden = false;
  fields.example.hidden = Boolean(fields.script.value);
  fields.script.addEventListener('input', () => { fields.example.hidden = Boolean(id || fields.script.value); });
  fields.example.addEventListener('click', () => {
    if (fields.script.value) return;
    if (!fields.title.value.trim()) fields.title.value = '渡口';
    fields.script.value = '男生开口：“船快到了。”女生反问，“你确定吗？”\n“听，”男生抬起手，压低声音说道，“是汽笛声。”';
    fields.script.dispatchEvent(new Event('input', { bubbles: true }));
    fields.script.focus();
  });
  showWorkspace(initialUrl.hash === '#history' ? 'history' : initialUrl.hash === '#bookUpload' ? 'bookUpload' : 'editor');
  request('/library').then(books => {
    if (id) return;
    fields.findBook.hidden = !books.length;
    for (const book of books) {
      const link = document.createElement('a');
      const item = document.createElement('li');
      link.href = book.viewUrl;
      link.addEventListener('click', event => {
        if (editorDirty && fields.script.value.trim() && !event.ctrlKey && !event.metaKey && !event.shiftKey
          && !confirm('打开其他小说会丢失尚未保存的文稿。继续打开吗？')) event.preventDefault();
      });
      link.textContent = (book.bookTitle || book.title) + ' · 第 ' + book.chapter + ' 章' + (book.status === 'draft' ? ' · 草稿' : '');
      item.append(link);
      fields.books.append(item);
    }
    filterLibrary();
  }).catch(error => { if (!id) fields.libraryState.textContent = error.message; });
}
`;
