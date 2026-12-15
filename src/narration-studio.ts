// Workbench assets are served with the plugin. Nothing here depends on a CDN.
const paths = {
  write: 'M14 5l5 5M4 20l4-1L21 6l-3-3L5 16zM12 20h8',
  upload: 'M12 16V3M7 8l5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4',
  library: 'M4 4v16M8 4v16M12 4v16M16 5l4 14',
  moon: 'M20.5 14A9 9 0 0 1 10 3.5a9 9 0 1 0 10.5 10.5Z',
  sun: 'M17 12a5 5 0 1 0-10 0a5 5 0 1 0 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  script: 'M5 3h10l4 4v14H5zM9 9h3m-3 4h6m-6 4h4',
  adjust: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m-6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  headphones: 'M3 16v-4a9 9 0 1 1 18 0v4M3 14h4v6H5q-2 0-2-2zM21 14h-4v6h2q2 0 2-2z',
  voice: 'M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4',
  pen: 'M3 21l4-1 12-12-3-3L4 17zM13 8l3 3M20 2v4m-2-2h4M6 3v6M3 6h6',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14',
  zoom: 'M4 9V5h16v4M12 5v14m-4 0h8',
  people: 'M15 21v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4a4 4 0 0 1 0 7m0 3q4 1 4 7',
  save: 'M5 3h11l5 5v13H3V3zM8 3v6h8V3M7 21v-7h10v7',
  plus: 'M12 4v16m-8-8h16',
};
export function icon(name: keyof typeof paths) {
  return `<svg class="icon ${name}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

// Equal-duration RMS windows of the bundled 8.56 s clip, scaled to 30 units.
const waveform = [
  4,23,22,22,15,26,11,8,5,3,4,15,20,18,22,24,12,5,3,4,28,20,26,13,15,13,15,4,3,12,28,10,21,20,16,23,19,4,3,
  5,21,22,5,3,4,30,23,26,14,23,21,16,15,7,4,4,4,19,27,17,17,20,17,16,18,11,4,3,6,24,22,19,22,16,20,21,6,3,
].map((h, i) => `<rect x="${i * 4}" y="${16 - h / 2}" width="2.5" height="${h}" rx="1.25"/>`).join('');
export const studioSample = `
<aside id="sample" hidden aria-label="三声样片">
  <div class="eyebrow">${icon('headphones')} 试听样片 <span>Edge · 三人演绎</span></div>
  <h2>渡口</h2>
  <div class="transport">
    <button type="button" id="playSample" aria-label="试听渡口" aria-pressed="false">
      <svg viewBox="0 0 18 18" width="18" height="18" fill="currentColor" aria-hidden="true">
        <path d="M4 2L16 9 4 16Z"/><path d="M4 3h3v12H4zm7 0h3v12h-3z"/>
      </svg><span id="sampleAction" class="sr">试听</span>
    </button>
    <div class="waveform">
      <svg viewBox="0 0 312 32" preserveAspectRatio="none" aria-hidden="true">
        <defs><g id="peaks">${waveform}</g><clipPath id="played"><rect id="playedWidth" width="0" height="32"/></clipPath></defs>
        <use href="#peaks" opacity=".4"/><use href="#peaks" clip-path="url(#played)" fill="var(--accent)"/>
      </svg>
      <input id="sampleSeek" aria-label="样片进度" type="range" min="0" max="8.56" step="0.01" value="0">
    </div>
    <span id="sampleTime">0:00 / 0:09</span>
  </div>
  <span id="sampleStatus" role="status"></span>
  <audio id="sampleAudio" preload="none"></audio>
</aside>`;

export const uploadField = `
<label id="fileDrop">
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 16V3M7 8l5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4"/>
  </svg>
  <span id="fileLabel">选择文件或拖到这里</span>
  <small>EPUB ≤ 24 MB · TXT / Markdown ≤ 8 MB</small>
  <input id="bookFile" type="file" aria-label="小说文件" accept=".epub,.txt,.md,.markdown" required>
</label>`;

export const studioScript = String.raw`
// Marked-but-empty lines still go through script validation, so the narrator
// never accidentally speaks a role label when a line is missing its dialogue.
function sceneInput(script) {
  return reviewRows.length || script.split(/[\n\u2028\u2029]/u).some(line => scriptLine.test(line.trimStart()))
    ? { script } : { source: script, autoRoles: true };
}
let previewRequest;
let originalSource;
let lastPreview;
function stopPreview() {
  previewRequest?.abort();
  previewRequest = undefined;
  fields.previewCast.disabled = !fields.script.value.trim();
  fields.previewCast.textContent = '预览分角';
}
function updateScriptInfo(roles, rows) {
  const text = fields.script.value;
  const nonblank = text.split(/[\n\u2028\u2029]/u).filter(line => line.trim()).length;
  const chars = rows.length && nonblank === rows.length
    ? rows.reduce((n, row) => n + row.text.trim().length, 0) : text.trim().length;
  fields.scriptStats.textContent = chars.toLocaleString('en-US') + ' / 30,000 字'
    + (roles.length ? ' · ' + roles.length + ' 个角色 · ' + rows.length + ' 行' : '');
  fields.scriptStats.classList.toggle('over', chars > 30000);
  fields.castTitle.hidden = !roles.length;
  fields.saveScript.hidden = !chars;
  fields.script.setCustomValidity(text && !chars ? '请填写原文或角色脚本。' : '');
  fields.saveScript.textContent = rows.length ? '下载脚本' : '下载原文';
  fields.previewCast.hidden = Boolean(id);
  fields.previewCast.disabled = !chars || Boolean(previewRequest);
}
function changedPlan(event) {
  if (id || !event.target.matches('#script, #provider, #cast input, #cast select, #fallbackVoice, #pronunciation')) return;
  stopPreview();
  fields.checkResult.hidden = true;
  if (!fields.script.value.trim()) originalSource = undefined;
  fields.revertScript.hidden = !originalSource;
}
fields.editor.addEventListener('input', changedPlan);
fields.editor.addEventListener('change', changedPlan);
fields.revertScript.addEventListener('click', () => {
  if (!originalSource) return;
  if (lastPreview !== fields.script.value && !confirm('恢复原文会替换当前脚本，继续吗？')) return;
  fields.script.value = originalSource;
  originalSource = undefined;
  fields.script.dispatchEvent(new Event('input', { bubbles: true }));
  fields.script.focus();
});
fields.previewCast.addEventListener('click', async () => {
  if (id || previewRequest || !fields.script.reportValidity()) return;
  cancelRolePreview();
  const controller = previewRequest = new AbortController();
  const { script, ...settings } = editorValues(false);
  const passage = sceneInput(script);
  const raw = Boolean(passage.autoRoles);
  fields.previewCast.disabled = true;
  fields.previewCast.textContent = '正在分角…';
  fields.checkResult.hidden = true;
  try {
    const plan = await request('/preview', { ...settings, ...passage },
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
    if (previewRequest !== controller) return;
    if (raw) {
      originalSource = script;
      lastPreview = fields.script.value = plan.script;
      fields.revertScript.hidden = false;
      fields.example.hidden = true;
      reviewInitialized = false;
      syncCast();
    }
    for (const input of fields.cast.querySelectorAll('input')) {
      const role = input.dataset.role;
      if (!input.value.trim() && !fields.fallbackVoice.value.trim() && Object.hasOwn(plan.cast, role)) {
        input.value = plan.cast[role];
        castDrafts.set(roleKey(selectedProvider(), role), input.value);
      }
    }
    updateWarmup();
    const pending = reviewRows.filter(row => uncertainRole.test(row.role)).length;
    const warning = (pending ? ' · ' + pending + ' 句待确认' : '')
      + (plan.sharedVoices.length ? ' · 部分角色共用音色' : '');
    const providerLabel = { edge: 'Edge', gsv: 'GSV', deepseek: 'DeepSeek', custom: '自定义 TTS' }[plan.provider];
    fields.checkResult.textContent = providerLabel + ' · 预计合成 ' + plan.total + ' 段' + warning + '。可先试听台词或修改音色。';
    fields.checkResult.classList.toggle('warn', Boolean(warning));
    fields.checkResult.hidden = false;
  } catch (error) {
    if (previewRequest !== controller) return;
    fields.checkResult.textContent = error.name === 'TimeoutError' ? '分角超时，请检查语音提供方后重试。' : error.message;
    fields.checkResult.classList.add('warn');
    fields.checkResult.hidden = false;
  } finally {
    if (previewRequest === controller) stopPreview();
  }
});
function saveText(name, text) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }));
  downloadFile(url, name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_'));
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
fields.saveScript.addEventListener('click', () => {
  saveText((fields.title.value.trim() || '配音稿') + '.txt', fields.script.value);
});
function subtitleTime(seconds) {
  const ms = Math.round(1000 * seconds);
  const pad = n => String(Math.floor(n)).padStart(2, '0');
  return pad(ms / 3600000) + ':' + pad(ms / 60000 % 60) + ':' + pad(ms / 1000 % 60) + ',' + String(ms % 1000).padStart(3, '0');
}
function exportSubtitles() {
  const safe = s => s.replace(/[\r\n]+/gu, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const cues = queue.map((part, index) => [
    index + 1, subtitleTime(offsets[index]) + ' --> ' + subtitleTime(offsets[index] + part.duration),
    safe(part.role) + '：' + safe(part.text), ''
  ].join('\r\n'));
  saveText(task.title + '.srt', cues.join('\r\n'));
}
fields.subtitles.addEventListener('click', () => {
  if (editorDirty) requestSavedVersion(false, exportSubtitles);
  else exportSubtitles();
});
const sample = fields.sampleAudio;
const themeKey = 'dsh-gsv-studio-theme';
const root = document.documentElement;
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
function updateTheme() {
  const dark = (root.dataset.theme || (darkMedia.matches ? 'dark' : 'light')) === 'dark';
  root.classList.toggle('dark', dark);
  if (window.parent !== window) window.parent.postMessage({ type: 'dsh-gsv-studio-theme', dark }, '*');
  fields.theme.title = dark ? '切换至浅色' : '切换至深色';
  fields.theme.setAttribute('aria-label', fields.theme.title);
}
try {
  const theme = localStorage.getItem(themeKey);
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
} catch { /* Storage may be unavailable in a private window. */ }
updateTheme();
darkMedia.addEventListener('change', updateTheme);
fields.theme.addEventListener('click', () => {
  root.dataset.theme = root.classList.contains('dark') ? 'light' : 'dark';
  updateTheme();
  try { localStorage.setItem(themeKey, root.dataset.theme); } catch { /* Tab only. */ }
});
fields.zoom.addEventListener('click', () => {
  fields.zoom.setAttribute('aria-pressed', String(fields.script.classList.toggle('large')));
  fields.script.focus();
});
function showWorkspace(target) {
  if (id || fields.newBookLinks.inert) return;
  for (const tab of fields.newBookLinks.querySelectorAll('button')) {
    const panel = tab.getAttribute('aria-controls');
    fields[panel].hidden = panel !== target;
    if (panel === target) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (target !== 'editor') {
    sample.pause();
    cancelRolePreview();
  }
  fields.sample.hidden = target !== 'editor';
  const url = new URL(location.href);
  url.hash = target === 'editor' ? '' : target;
  if (url.href !== location.href) history.replaceState(null, '', url);
}
fields.newBookLinks.addEventListener('click', event => {
  const tab = event.target.closest('button[aria-controls]');
  if (tab) showWorkspace(tab.getAttribute('aria-controls'));
});
function filterLibrary() {
  const term = fields.findBook.value.trim().toLowerCase();
  let count = 0;
  for (const row of fields.books.children) {
    row.hidden = !row.textContent.toLowerCase().includes(term);
    if (!row.hidden) count++;
  }
  fields.libraryState.textContent = count ? '' : term ? '没有匹配的作品，请换个关键词。' : '还没有作品。在创作台存下草稿，或导入一本书，就能在这里继续编辑。';
}
fields.findBook.addEventListener('input', filterLibrary);
function samplePlaying(playing) {
  fields.playSample.setAttribute('aria-pressed', String(playing));
  fields.sampleAction.textContent = playing ? '暂停' : sample.currentTime && !sample.ended ? '继续' : '试听';
  fields.playSample.setAttribute('aria-label', fields.sampleAction.textContent + '渡口');
}
fields.playSample.addEventListener('click', async () => {
  if (!sample.paused) return sample.pause();
  cancelRolePreview();
  fields.sampleStatus.textContent = '';
  if (!sample.src || sample.error) sample.src = api + '/demo.mp3';
  try { await sample.play(); }
  catch (error) {
    if (error.name !== 'AbortError') fields.sampleStatus.textContent = '样片暂时无法播放';
  }
});
sample.addEventListener('error', () => {
  fields.sampleStatus.textContent = '样片暂时无法播放';
  samplePlaying(false);
});
sample.addEventListener('play', () => samplePlaying(true));
sample.addEventListener('pause', () => samplePlaying(false));
function showSampleTime(seconds) {
  const duration = Number(fields.sampleSeek.max);
  fields.sampleSeek.value = String(seconds);
  fields.playedWidth.setAttribute('width', String(Math.min(312, seconds / duration * 312)));
  const elapsed = seconds >= duration ? Math.ceil(duration) : Math.floor(seconds);
  fields.sampleTime.textContent = '0:0' + elapsed + ' / 0:0' + Math.ceil(duration);
  fields.sampleSeek.setAttribute('aria-valuetext', elapsed + ' 秒，共 ' + Math.ceil(duration) + ' 秒');
}
sample.addEventListener('timeupdate', () => showSampleTime(sample.currentTime));
sample.addEventListener('ended', () => { samplePlaying(false); showSampleTime(0); });
fields.sampleSeek.addEventListener('input', () => {
  const seconds = Number(fields.sampleSeek.value);
  if (!sample.src || sample.error) {
    sample.preload = 'auto';
    sample.src = api + '/demo.mp3';
  }
  sample.currentTime = seconds;
  showSampleTime(seconds);
});
fields.rolePreviewAudio.addEventListener('play', () => sample.pause());
window.addEventListener('pagehide', () => sample.pause());
for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  fields.fileDrop.addEventListener(name, event => {
    if (fields.bookFile.disabled) return;
    fields.fileDrop.classList.toggle('dragging', name === 'dragenter' || name === 'dragover');
  });
}
`;
