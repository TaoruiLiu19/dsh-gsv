export const workbenchPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>直播陪伴 · AI 汐鲸</title><link rel="stylesheet" href="./companion/style.css"><link rel="stylesheet" href="./companion/render.css"></head>
<body><main>
<header class="mast"><div><a id="back" href="/">返回 DSH</a><h1>直播陪伴</h1><p>用模拟弹幕和测试台词检查汐鲸在 OBS 的效果。</p></div>
<div class="live-controls"><button id="enable" type="button">启用 OBS 输出</button><button id="arm" class="primary" type="button" disabled>启用本地试播</button><button id="mute" class="stop" type="button">立即闭麦</button></div></header>
<div class="workspace">
<section class="card"><div class="row"><h2>画面预览</h2><span id="connection" class="status">OBS 未连接</span></div>
<label>桌宠形象<select id="character"><option value="xijing">汐鲸 · 经典微像素</option><option value="dafeiyu">大肥鱼 · 经典 Q 版</option><option value="dragon">GPT 白龙娘 · 经典 Q 版</option><option value="claude">Claude 大小姐 · 豪华礼裙</option><option value="gemini">Gemini 星猫娘 · 经典 Q 版</option></select></label>
<p id="gemini-note" hidden>分帧动作配合分层挥手，无独立口型。仅限非商业使用，商用请另行取得授权。<br>fywdy/chatgpt-chibi-pets · CC BY-NC 4.0</p>
<p id="claude-note" hidden>捧书朗读时会点头、眨眼和开口。仅限非商业使用，商用请另行取得授权。<br>Claude大小姐的日记本 · ZipZipPipe · lmy414 · CC BY-NC-SA 4.0</p>
<p id="character-note" hidden>分帧动作配合头部和身体运动，没有独立口型。说话时切换将在气泡消失后生效。</p>
<div class="preview"><div id="preview" data-guide="on" aria-label="静音画面预览"></div></div>
<p id="character-error" role="status" hidden>形象加载失败，已保留原形象。请检查插件资源后重新选择。</p>
<div class="row poses"><span>静音动作预览</span><button data-pose="idle">待机</button><button data-pose="wave">挥手</button>
<span id="classic-poses"><button id="reading-pose" data-pose="sing">演唱</button> <button data-pose="sleep">打盹</button></span>
<span id="claude-poses" hidden><button data-pose="tea">喝茶</button> <button data-pose="whale">抱鲸鱼</button>
<button data-pose="curtsy">提裙礼</button> <button data-pose="heart">比心</button> <button data-pose="song">演唱</button></span>
<span id="dragon-poses" hidden><button id="greet-pose" data-pose="greet">招手</button> <button id="work-pose" data-pose="work">打字</button>
<button data-pose="wait">歪头</button> <button id="review-pose" data-pose="review">点赞</button> <button data-pose="retry">鼓劲</button>
<button data-pose="left">左跑</button> <button data-pose="right">右跑</button></span></div>
<div class="row layout"><label>位置<select id="anchor"><option value="bottom-left">左下</option><option value="bottom-right">右下</option><option value="top-left">左上</option><option value="top-right">右上</option></select></label>
<label>大小<input id="scale" type="range" min=".6" max="1.5" value="1" step=".05"></label>
<label>OBS 音量<input id="volume" type="range" min="0" max="1" value=".8" step=".05"></label>
<label>动画<select id="motion"><option value="system">跟随系统</option><option value="full">完整动画</option><option value="reduce">减少动态</option></select></label></div>
<p id="motion-note" hidden>系统已减少动画。选择「完整动画」可在 OBS、桌宠和当前预览中播放动态素材。</p>
<details><summary>微调边距</summary><div class="row"><label>横向<input id="x" type="range" min="0" max=".35" value="0" step=".005"></label><label>纵向<input id="y" type="range" min="0" max=".35" value="0" step=".005"></label></div></details>
<hr><div class="row"><h2>置顶桌宠</h2><button id="desktop" disabled>打开桌宠</button></div>
<p id="desktop-info">启用 OBS 输出后，可打开静音桌宠。</p>
</section>
<section class="card"><div class="row"><h2>OBS 浏览器源</h2><button id="rotate" type="button" disabled>重置地址</button></div>
<label for="url">展示地址</label><div class="fieldrow"><input id="url" readonly placeholder="启用后生成"><button id="copy" type="button" disabled>复制</button></div>
<p>在 OBS 添加浏览器源，填写画布宽高，勾选「通过 OBS 控制音频」和「不可见时关闭源」。本页预览静音。</p>
<div class="row"><label>GSV 音色<select id="voice"><option value="">默认本地音色</option></select></label><button id="warm" type="button">预热音色</button></div>
<form id="test-form"><label>测试台词<input id="test" maxlength="80" value="再这么说，主播要掉小珍珠了。" required></label>
<div class="row"><label>情绪<select id="emotion"><option value="amused">被逗乐</option><option value="neutral">平静</option><option value="happy">开心</option><option value="puzzled">疑惑</option></select></label>
<button id="preview-test" type="button">预览表情</button><button id="test-send" class="primary" disabled>送至 OBS 测试</button></div></form>
</section>
<section class="card"><h2>模拟弹幕</h2><label>互动模式<select id="mode"><option value="suggest">只看建议</option><option value="confirm">主播确认后播</option><option value="auto">自动播 · 审核台词</option></select></label>
<form id="chat-form"><label>模拟观众<input id="viewer" value="观众A" maxlength="32"></label>
<label>弹幕<input id="chat" value="主播是个菜鸡" maxlength="180" required></label><button id="chat-send">发送模拟弹幕</button></form>
<div id="suggestion" hidden><label>建议台词<input id="draft" maxlength="80"></label><div class="row"><span id="remaining"></span><button id="dismiss" type="button">跳过</button><button id="approve" class="primary" type="button">确认后播</button></div></div>
</section>
<section class="card"><h2>状态与费用</h2><p id="status" role="status" aria-live="polite">正在读取工作台状态</p>
<p id="counts"></p><p id="usage"></p>
<label class="check"><input id="cloud" type="checkbox" disabled>允许 DeepSeek 导演接收筛选后的弹幕</label>
<p id="keyinfo">云端导演默认关闭。本地台词配合本机 GSV 可离线试播。</p>
</section>
</div></main><script src="./companion/render.js"></script><script src="./companion/workbench.js"></script></body></html>`;

export const workbenchStyle = `
:root{color-scheme:light dark;font:15px/1.55 system-ui,"Microsoft YaHei UI",sans-serif;background:#eff5f9;color:#15324c;--card:#fff;--line:#cbdde8;--muted:#526b81;--soft:#e9f1f8;--accent:#106296}
@media(prefers-color-scheme:dark){:root{background:#101d2b;color:#dbe9f4;--card:#172839;--line:#354d62;--muted:#a4bfd3;--soft:#233a50;--accent:#88ceff}}
*{box-sizing:border-box} body{margin:0} main{max-width:1180px;margin:auto;padding:26px clamp(18px,4vw,52px) 42px}
h1{font-size:34px;line-height:1.25;margin:10px 0 4px}h2{margin:0 0 10px;font-size:18px}p{color:var(--muted);margin:8px 0}a{color:var(--accent)} .mast{display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap;margin-bottom:22px}
.workspace{display:grid;grid-template-columns:1.15fr 1fr;gap:16px}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:17px;min-width:0}
.row,.fieldrow,.live-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.row h2{margin:0 auto 0 0}.fieldrow{flex-wrap:nowrap}.fieldrow input{flex:1;min-width:0}.row button{align-self:end}
button,input,select{font:inherit;border:1px solid var(--line);border-radius:8px;background:var(--soft);color:inherit;padding:7px 10px}button{cursor:pointer}button:disabled{opacity:.54;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button.primary{background:#116596;color:white;border-color:#116596}button.stop{background:#9b3047;color:white;border-color:#9b3047}
label{display:block;color:var(--muted);margin-top:8px}label>input:not([type=checkbox]),label>select{display:block;width:100%}form{margin-top:12px}form>button,.fieldrow{margin-top:6px}.check{display:flex;align-items:center;gap:6px}
.preview{aspect-ratio:16 / 9;background:radial-gradient(ellipse at 76% 37%,#406589,#18263e 71%);border-radius:10px;overflow:hidden;margin-top:12px}.preview>#preview{width:100%;height:100%}
.layout label{min-width:72px;flex:1}.status{border:1px solid var(--line);border-radius:20px;padding:2px 9px;font-size:13px;color:var(--muted)} details{margin-top:7px}
.poses{margin-top:10px;font-size:13px;color:var(--muted);gap:6px}.poses button{padding:4px 9px}hr{border:0;border-top:1px solid var(--line);margin:16px 0}#desktop-info{font-size:13px}
[hidden]{display:none!important}#status[data-error=true]{color:#ae3650}#suggestion{margin-top:13px;padding:10px 13px;border:1px solid var(--line);border-radius:9px}
@media(max-width:800px){.workspace{grid-template-columns:1fr}}
`;

export const workbenchScript = String.raw`
(function () {
  const el = id => document.getElementById(id);
  const headers = { 'x-xijing-control':'1','content-type':'application/json' };
  const view = window.xijingRender(el('preview'),'../dsh-gsv-tts/xijing/');
  const settings = ['anchor','scale','x','y','volume','motion'];
  let state;
  let version = 0;
  let revision;
  let lastPreview;
  let previewUntil = 0;
  let previewTimer;
  let pollBusy = false;
  let pollTimer;
  let lastResponse;
  let errorUntil = 0;
  let candidate;
  const embedded = window.parent !== window;
  if (embedded) {
    el('back').href = '#';
    el('back').textContent = '返回声音设置';
    el('back').onclick = event => { event.preventDefault(); parent.postMessage({ type:'dsh-gsv-close-studio' },'*'); };
    parent.postMessage({ type:'dsh-gsv-studio-ready' },'*');
    window.addEventListener('message', event => {
      if (event.source === parent && event.data?.type === 'dsh-gsv-request-close') parent.postMessage({ type:'dsh-gsv-close-studio' },'*');
    });
  }

  function note(text, error) {
    const node = el('status');
    node.dataset.error = String(error);
    if (node.textContent !== text) node.textContent = text;
    if (error) errorUntil = Date.now() + 3500;
  }
  async function api(action, args) {
    const pending = action ? ++version : version;
    if (action) lastResponse = undefined;
    const response = await fetch('./companion/control', action
      ? { method:'POST',headers,body:JSON.stringify({ action,...args }) }
      : { headers,cache:'no-store' });
    const raw = await response.text();
    if (!action && response.ok && raw === lastResponse && pending === version) {
      if (Date.now() > errorUntil) note(state.note,false);
      return state;
    }
    const data = JSON.parse(raw);
    if (!response.ok) throw new Error(data.message || '工作台请求失败');
    if (pending === version) {
      lastResponse = raw;
      render(data);
      if (action) schedule();
    }
    return data;
  }

  function render(data) {
    state = data;
    el('enable').textContent = data.url ? '停用 OBS 输出' : '启用 OBS 输出';
    const pet = data.desktop;
    el('desktop').disabled = !pet.supported || !data.url || pet.installing;
    el('desktop').textContent = pet.installing ? '下载中…' : pet.running ? '退出桌宠' : pet.installed ? '打开桌宠' : '准备运行库';
    el('desktop-info').textContent = !pet.supported ? '桌宠预览支持 Windows x64。'
      : !data.url ? '启用 OBS 输出后，可打开静音桌宠。'
      : pet.error || (pet.running ? (!pet.ready ? '正在启动…' : (pet.visible ? '置顶预览 · 静音' : '已隐藏 · 托盘运行') +
          (pet.shortcut ? ' · Alt + Shift + M 全局闭麦' : ' · 快捷键被占用，请用托盘闭麦'))
        : pet.installed ? '默认鼠标穿透。右键托盘图标可移动、缩放或隐藏桌宠。' : '按需从 GitHub 下载约 151 MiB 的 Electron，校验后解压到本机。');
    el('connection').textContent = data.connected ? 'OBS 已连接' : 'OBS 未连接';
    el('url').value = data.url || '';
    el('arm').disabled = !data.url || (data.armed && !data.muted);
    el('arm').textContent = data.armed ? '解除闭麦' : '启用本地试播';
    el('warm').disabled = data.warming;
    el('warm').textContent = data.warming ? '静音预热中…' : '预热音色';
    el('test-send').disabled = data.warming || !data.connected || !data.armed || data.muted;
    el('rotate').disabled = el('copy').disabled = !data.url;
    for (const id of ['anchor','scale','volume','x','y']) {
      if (document.activeElement !== el(id)) el(id).value = data.layout[id];
    }
    el('character').value = data.layout.character || 'xijing';
    const lady = data.layout.character === 'claude';
    const cat = data.layout.character === 'gemini';
    const v2 = cat || data.layout.character === 'dragon';
    el('character-note').hidden = lady || cat || el('character').value === 'xijing';
    el('claude-note').hidden = el('claude-poses').hidden = !lady;
    el('reading-pose').textContent = lady ? '捧书' : '演唱';
    el('classic-poses').hidden = v2;
    el('dragon-poses').hidden = !v2;
    if (el('gemini-note').hidden === cat) {
      el('gemini-note').hidden = !cat;
      el('greet-pose').textContent = cat ? '轻跳' : '招手';
      el('work-pose').textContent = cat ? '踏步' : '打字';
      el('review-pose').textContent = cat ? '思考' : '点赞';
    }
    el('motion').value = data.layout.motion;
    el('motion-note').hidden = data.layout.motion !== 'system' || !matchMedia('(prefers-reduced-motion: reduce)').matches;
    el('mode').value = data.mode;
    el('cloud').disabled = !data.cloudAvailable;
    el('cloud').checked = data.cloud;
    el('keyinfo').textContent = data.cloudAvailable
      ? '已配置专用密钥。云端关闭时，仅使用本地台词库。'
      : '需要云端导演时，在启动 DSH 前设置 DEEPSEEK_LIVE_API_KEY。';
    const names = JSON.stringify(data.voices);
    if (el('voice').dataset.voices !== names) {
      el('voice').replaceChildren(new Option('默认本地音色',''), ...data.voices.map(name => new Option(name,name)));
      el('voice').dataset.voices = names;
    }
    el('voice').value = data.voice;
    const counts = data.counts;
    el('counts').textContent = '收到 ' + counts.received + ' · 本地命中 ' + counts.local + ' · 已播 ' + counts.played;
    el('usage').textContent = '今日云请求 ' + data.usage.calls + '/180 · 本场 ¥' + data.usage.session.toFixed(4) + ' / 0.50 · 今日 ¥' + data.usage.today.toFixed(4) + ' / 1.00';
    if (Date.now() > errorUntil) note(data.note,false);
    const next = data.suggestion;
    el('suggestion').hidden = !next;
    if (next) {
      if (candidate !== next.id) el('draft').value = next.text;
      el('draft').readOnly = data.mode !== 'confirm';
      el('remaining').textContent = (next.remaining / 1000).toFixed(1) + ' 秒后过期';
      el('approve').hidden = data.mode !== 'confirm';
    }
    candidate = next?.id;
    const frame = data.preview;
    view.layout(frame.layout);
    if (revision !== frame.generation) {
      revision = frame.generation;
      cancelPreview();
    }
    if (frame.line) {
      if (lastPreview !== frame.line.id) { cancelPreview(); view.show(frame.line); lastPreview = frame.line.id; }
      if (frame.line.ending) view.finish();
      else view.energy(frame.line.energy);
    } else if (lastPreview && Date.now() >= previewUntil) cancelPreview();
  }
  function cancelPreview() {
    clearTimeout(previewTimer);
    previewUntil = 0;
    lastPreview = undefined;
    view.hide();
  }
  function act(action, args) { void api(action,args).catch(error => note(error.message,true)); }
  function saveLayout() {
    const layout = { anchor:el('anchor').value, scale:+el('scale').value, x:+el('x').value,
      y:+el('y').value, volume:+el('volume').value, motion:el('motion').value };
    act('configure',layout);
  }
  for (const name of settings) el(name).addEventListener('change',saveLayout);
  el('character').onchange = () => act('configure',{ character:el('character').value });
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      el('character-error').hidden = !el('preview').dataset.characterError;
    }).observe(el('preview'),{ attributes:true, attributeFilter:['data-character-error'] });
  }
  el('mode').onchange = () => act('configure',{ mode:el('mode').value });
  el('voice').onchange = () => act('configure',{ voice:el('voice').value });
  el('cloud').onchange = () => {
    if (el('cloud').checked && !confirm('筛选后的弹幕正文将发送给 DeepSeek，并产生按量费用。启用云端导演？')) {
      el('cloud').checked = false; return;
    }
    act('configure',{ cloud:el('cloud').checked });
  };
  el('enable').onclick = () => act(state?.url ? 'disable' : 'enable');
  el('desktop').onclick = () => {
    const pet = state.desktop;
    if (pet.installed) act(pet.running ? 'desktop-close' : 'desktop-open');
    else if (confirm('从 Electron 官方 GitHub 发布页下载 Windows 桌宠运行库？约 151 MiB，仅供本机使用。')) act('desktop-install');
  };
  for (const button of document.querySelectorAll('button[data-pose]')) {
    button.onclick = () => {
      if (state?.preview.line) return;
      cancelPreview();
      view.audition(button.dataset.pose);
    };
  }
  el('arm').onclick = () => act('arm');
  el('mute').onclick = () => { cancelPreview(); act('mute'); };
  document.addEventListener('keydown', event => {
    if (event.altKey && event.shiftKey && event.code === 'KeyM' && !event.repeat) {
      event.preventDefault(); el('mute').click();
    }
  });
  el('rotate').onclick = () => act('rotate');
  el('warm').onclick = () => act('warm');
  el('copy').onclick = async () => {
    el('url').select();
    try { await navigator.clipboard.writeText(el('url').value); note('OBS 地址已复制',false); }
    catch { note('请按 Ctrl+C 复制选中的地址',false); }
  };
  el('test-form').onsubmit = event => { event.preventDefault(); act('test',{ text:el('test').value,emotion:el('emotion').value }); };
  el('preview-test').onclick = () => {
    if (state?.preview.line) return;
    cancelPreview();
    const text = el('test').value.trim();
    if (!text || !view.fits(text)) { note('请缩短台词或等待素材加载',true); return; }
    previewUntil = Date.now() + 2900;
    view.show({ id:'preview',text,emotion:el('emotion').value },true);
    previewTimer = setTimeout(() => view.finish(), 1700);
  };
  el('chat-form').onsubmit = event => { event.preventDefault(); act('chat',{ text:el('chat').value,viewer:el('viewer').value }); };
  el('dismiss').onclick = () => act('dismiss');
  el('approve').onclick = () => act('approve',{ id:candidate,text:el('draft').value });
  function schedule() {
    clearTimeout(pollTimer);
    if (document.hidden) return;
    // Disabled panels only need to notice changes from another DSH window.
    const active = state?.preview.line || state?.suggestion || (state?.armed && !state.muted);
    pollTimer = setTimeout(poll, active ? 230 : !state || state.url ? 750 : 5000);
  }
  async function poll() {
    if (pollBusy || document.hidden) return;
    pollBusy = true;
    try { await api(); }
    catch (error) { if (Date.now() > errorUntil) note(error.message,true); }
    finally { pollBusy = false; schedule(); }
  }
  document.addEventListener('visibilitychange', () => {
    clearTimeout(pollTimer);
    if (!document.hidden) void poll();
  });
  void poll();
})();
`;
