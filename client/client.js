// dsh-gsv-tts 客户端插件（手写 bundle，遵循 DSH client module 格式）
// - 消息操作区（复制/点赞旁）增加"朗读"按钮：朗读该条助手结果（不含思考），调用宿主 /dsh-gsv-tts/speak
// - 长回复渐进分段播放：/speak 返回 URL 队列，播放器按 <audio> ended 事件顺序续播，段间 0 静音
// - 播放控件：暂停 / 继续 / 停止 + 进度显示 + 当前消息高亮（作用于整个队列）
// - 自动朗读（barge-in）：轮询 /dsh-gsv-tts/autoplay/poll，新回复到来时按 interruptOnNew 打断或排队
// - 设置 → 插件配置：dsh-gsv-tts 设置卡片（音色、自动朗读、打断开关、API 等，保存后热生效）
// - 音色试听：每条音色旁“试听”按钮（草稿未保存也能试听）+ “全部试听”批量循环播放
// - 音色市场：包内离线/远端清单拉取、两阶段确认安装、卸载（安装后可编辑）
window.__ModuleLoader__.load({
	id: "dsh-gsv-tts",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let jsx = require("react/jsx-runtime");
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");

		// ─── 配音工作台：在 DSH 内置覆盖层中打开 ───
		// shell.overlay 由宿主根布局分配全屏区域；iframe 与宿主同源，
		// 通过 dsh-app 协议代理携带会话认证，因此不再依赖新窗口。
		const studio = { open: false, listeners: new Set() };
		let studioSlot = false;
		// The desktop shell serves the app from dsh-app:// and has no frame-src
		// restriction; the plain Web app sends CSP frame-src 'none', so only the
		// desktop window may embed the studio document.
		const canEmbedStudio = () => typeof location !== "undefined" && location.protocol === "dsh-app:";
		function setStudio(open) {
			if (studio.open === open) return;
			studio.open = open;
			for (const listener of studio.listeners) listener();
		}
		function useStudioOpen() {
			const [open, setOpen] = react.useState(studio.open);
			react.useEffect(() => {
				const listener = () => setOpen(studio.open);
				studio.listeners.add(listener);
				listener();
				return () => { studio.listeners.delete(listener); };
			}, []);
			return open;
		}
		// Keep the panel below the desktop caption so its close button never
		// overlaps the window controls; the frame exposes its top clearance as
		// --dsh-frame-overlay-top.
		const studioStyle = `
dialog._gs_studio_overlay{position:fixed;box-sizing:border-box;pointer-events:auto;border:0;margin:0;padding:0;width:100%;height:calc(100% - var(--dsh-frame-overlay-top,0px));max-width:none;max-height:none;top:var(--dsh-frame-overlay-top,0px);right:0;bottom:0;left:0;z-index:1000;display:flex;flex-direction:column;min-height:0;background:var(--card);color:var(--ink);font-family:inherit}
._gs_studio_bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-bottom:1px solid var(--line)}
._gs_studio_bar strong{font-size:13px;font-weight:600}
._gs_studio_bar button{border:1px solid var(--line);background:transparent;color:inherit;border-radius:8px;padding:5px 12px;font-size:12px;cursor:pointer}
._gs_studio_bar button:hover{color:var(--accent);background:var(--tint)}
._gs_studio_bar button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
._gs_studio_frame{flex:1;width:100%;min-height:0;border:0;background:var(--soft)}
`;
		function StudioOverlay() {
			const open = useStudioOpen();
			const frame = react.useRef(null);
			const dialog = react.useRef(null);
			const requestClose = () => {
				const child = frame.current?.contentWindow;
				if (!child || !frame.current.dataset.ready) { setStudio(false); return; }
				child.postMessage({ type: "dsh-gsv-request-close" }, "*");
			};
			react.useEffect(() => {
				studioSlot = true;
				return () => { studioSlot = false; };
			}, []);
			react.useEffect(() => {
				const panel = dialog.current;
				if (!open || !panel) return undefined;
				// The settings portal sits above shell.overlay on Desktop. Use the
				// document top layer so the frame can receive actual pointer input.
				if (!panel.open) panel.showModal();
				const cancel = event => { event.preventDefault(); requestClose(); };
				panel.addEventListener("cancel", cancel);
				const onKey = (event) => {
					if (event.key !== "Escape" || event.isComposing || event.repeat || event.defaultPrevented) return;
					event.preventDefault();
					event.stopPropagation();
					requestClose();
				};
				const onMessage = (event) => {
					if (!frame.current || event.source !== frame.current.contentWindow) return;
					if (event.data?.type === "dsh-gsv-studio-theme" && typeof event.data.dark === "boolean") {
						panel.dataset.studioTheme = event.data.dark ? "dark" : "light";
					}
					if (event.data?.type === "dsh-gsv-studio-ready") frame.current.dataset.ready = "1";
					if (event.data?.type === "dsh-gsv-close-studio") setStudio(false);
				};
				window.addEventListener("keydown", onKey, true);
				window.addEventListener("message", onMessage);
				return () => {
					panel.removeEventListener("cancel", cancel);
					panel.close();
					window.removeEventListener("keydown", onKey, true);
					window.removeEventListener("message", onMessage);
				};
			}, [open]);
			if (!open || !canEmbedStudio()) return null;
			const name = open === "companion" ? "直播陪伴" : "配音工作台";
			const path = open === "companion" ? "/api/dsh-gsv-tts/companion" : "/api/dsh-gsv-tts/narration";
			return jsx.jsxs("dialog", { ref: dialog, className: "_gs_studio_overlay", role: "dialog", "aria-modal": "true", "aria-label": name, children: [
				jsx.jsx("style", { children: studioStyle }),
				jsx.jsxs("div", { className: "_gs_studio_bar", children: [
					jsx.jsx("strong", { children: name }),
					jsx.jsx("button", { type: "button", onClick: requestClose, children: "关闭 (Esc)" })
				]}),
				jsx.jsx("iframe", { key: path, ref: frame, className: "_gs_studio_frame", src: path, title: name, allow: "autoplay; clipboard-write" })
			] });
		}

		// ─── 样式注入 ───
		const css = `
/* Keep the palette on plugin components so host controls retain their native theme. */
._gsv_console,._gsv_panel,._gsv_action,._gsv_selection,._gs_studio_overlay{
  color-scheme:light;--ink:#172943;--muted:#526681;--accent:#265cc4;--on-accent:#fff;--tint:#eaf2ff;--card:#fff;--soft:#f4f7fc;--line:#dbe4f2;
  --alert:#b23e32;--warn:#92501c;--ocean:#135d94;--mist:#dff2ff;--indigo:#464a9c;--iris:#ebeaff;
  --panel-shadow:0 12px 44px #112d5626,0 2px 6px #112d5612
}
._gsv_bubble,._gs_pet_example{
  --paper:#f1f8ff;--rim:#85b9ff;--type:#133b70;--tip:50%;
  background:var(--paper);color:var(--type);border:1.5px solid var(--rim);border-radius:17px;
  box-shadow:0 5px 15px #152c5814;box-sizing:border-box;padding:9px 13px;
  font:600 15px/1.5 "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif;letter-spacing:normal;
  text-align:center;white-space:pre;word-break:normal;pointer-events:none;
}
._gsv_bubble{position:fixed;z-index:2147483001;width:max-content;max-width:calc(100vw - 16px);user-select:none}
._gsv_bubble[hidden]{display:none!important}
:is(._gsv_bubble,._gs_pet_example)[data-theme=dafeiyu]{--paper:#edf3ff;--rim:#91a4d2;--type:#243961}
:is(._gsv_bubble,._gs_pet_example)[data-theme=dragon]{--paper:#faf7ff;--rim:#c7b6ed;--type:#503677}
:is(._gsv_bubble,._gs_pet_example)[data-theme=claude]{--paper:#fff7ea;--rim:#eba967;--type:#743413}
:is(._gsv_bubble,._gs_pet_example)[data-theme=gemini]{--paper:#f4f1ff;--rim:#aa99ff;--type:#3e3287}
:is(._gsv_bubble,._gs_pet_example)[data-theme=plain]{--paper:#fff;--rim:#bbc5d3;--type:#15243b}
:is(._gsv_bubble,._gs_pet_example)::after{content:"";position:absolute;width:11px;height:11px;left:var(--tip);bottom:-7px;background:var(--paper);border:inherit;border-top:0;border-left:0;transform:translateX(-50%) rotate(45deg)}
._gsv_bubble[data-below=true]::after{top:-7px;bottom:auto;transform:translateX(-50%) rotate(225deg)}
@media(prefers-reduced-motion:no-preference){
  ._gsv_bubble:not([hidden]){animation:_gsv_arrive .14s ease-out}
  @keyframes _gsv_arrive{from{opacity:0;transform:translateY(3px)}}
}
:is(body[data-ds-dark-theme],[data-theme="dark"],.dark) :is(._gsv_console,._gsv_panel,._gsv_action,._gsv_selection,._gs_studio_overlay:not([data-studio-theme=light])),
._gs_studio_overlay[data-studio-theme=dark]{
  color-scheme:dark;--ink:#edf4ff;--muted:#a9bdd5;--accent:#9cd6ff;--on-accent:#0e2744;--tint:#1a3656;--card:#182334;--soft:#101926;--line:#34465f;
  --alert:#ffaca0;--warn:#f1b679;--ocean:#8fddff;--mist:#133c55;--indigo:#c1c3ff;--iris:#30345b;
  --panel-shadow:0 12px 44px #0005
}
._gsv_action{width:28px;height:28px;color:var(--dsw-alias-label-tertiary,var(--muted));cursor:pointer;background:0 0;border:none;border-radius:28px;justify-content:center;align-items:center;padding:0;display:inline-flex;font-size:14px}
._gsv_action:hover,._gsv_action._gsv_action_active{background:var(--tint);color:var(--accent)}
._gsv_action:disabled{cursor:default;opacity:.4}
._gsv_failure{color:var(--dsw-alias-danger,#b54835);font-size:12px;margin-left:6px;max-width:min(320px,55vw);overflow-wrap:anywhere}
._gsv_selection{position:fixed;z-index:2147483001;display:none;align-items:center;gap:6px;padding:7px 12px;border-radius:10px;background:var(--accent);color:var(--on-accent);border:1px solid #ffffff29;box-shadow:0 6px 22px #112d5636;font-size:12px;cursor:pointer;white-space:nowrap;font-family:inherit}
._gsv_action:focus-visible,._gsv_selection:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
._gsv_paused{opacity:.7}._gsv_controls{display:inline-flex;align-items:center;gap:2px}
._gsv_progress{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-left:4px;font-variant-numeric:tabular-nums;white-space:nowrap}
::highlight(dsh-gsv-sentence){background-color:#508fff38;color:inherit}
`;
		const settingsStyle = `
._gsv_console{color:var(--ink);accent-color:var(--accent);line-height:1.55;font-size:13px;container-type:inline-size;width:100%;min-width:0;padding:2px 1px 18px;overflow-wrap:anywhere}
._gsv_console *{box-sizing:border-box}
._gsv_console [hidden]{display:none!important}
._gsv_console ._gs_extras{margin:16px 0 12px}
._gsv_console button._gs_companion_link{margin-top:8px;min-height:0;padding:14px}
._gsv_console ._gs_companion_link::after{display:none}
._gsv_console button._gs_studio_link{
  --song-ink:#172e55;--song-muted:#40587b;--song-line:#d9e5f8;
  --song-bg:linear-gradient(110deg,#f9fbff,#e7f3ff);--song-art:linear-gradient(90deg,transparent,#2675b879 25%,#2356bb 50%,#1955af 69%,#0876a3 92%,transparent);
  position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;width:100%;text-align:left;
  background:var(--song-bg);color:var(--song-ink);border:1px solid var(--song-line);border-radius:13px;padding:15px 18px
}
:is(body[data-ds-dark-theme],[data-theme="dark"],.dark) ._gsv_console ._gs_studio_link{
  --song-ink:#edf5ff;--song-muted:#b8cce4;--song-line:#2d4865;
  --song-bg:linear-gradient(110deg,#142338,#123451);--song-art:linear-gradient(90deg,transparent,#9ce2ff80 25%,#9ce2ff 48% 92%,transparent)
}
._gsv_console button._gs_studio_link:hover:not(:disabled){border-color:var(--accent);background:var(--song-bg)}
._gs_studio_link b{display:flex;align-items:center;gap:7px;font-size:16px;font-weight:600;line-height:1.4}
._gs_studio_link small{display:block;font-size:12px;line-height:1.55;color:var(--song-muted);margin-top:5px;text-wrap:balance}
._gs_studio_link svg{flex:none;color:var(--accent)}
@media(prefers-reduced-motion:no-preference){
  ._gsv_console button._gs_studio_link{min-height:116px;padding-right:36%}
  ._gs_studio_link::after{content:"";position:absolute;z-index:-1;pointer-events:none;right:12px;top:2px;height:calc(100% - 4px);aspect-ratio:2;max-width:52%;
    background:var(--song-art);mask:url('/api/dsh-gsv-tts/whalesong-ascii.gif') right center/contain no-repeat}
  @container (max-width:420px){
    ._gsv_console button._gs_studio_link{min-height:104px;padding:13px 39% 13px 14px}
    ._gs_studio_link::after{max-width:58%;right:2px}
    ._gs_studio_link b{font-size:15px}
  }
}
._gsv_console ._gs_tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-bottom:1px solid var(--line);gap:4px;margin-bottom:14px}
._gsv_console ._gs_pets{--pet-hue:#4381ee}
._gs_pets ._gs_pet_header{display:flex;align-items:center;justify-content:space-between;margin:0 0 12px}
._gs_pets ._gs_pet_header strong{font-size:15px}
._gs_pets ._gs_roster{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
._gsv_console button._gs_char{display:flex;flex-direction:column;align-items:center;gap:1px;position:relative;border:1px solid var(--line);border-radius:14px;padding:8px 2px 10px;color:var(--ink);background:linear-gradient(color-mix(in srgb,var(--pet-hue) 11%,var(--card)),var(--card))}
._gsv_console ._gs_char[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
._gsv_console ._gs_char:hover:not(:disabled){background:color-mix(in srgb,var(--pet-hue) 13%,var(--card));border-color:var(--pet-hue)}
._gs_char img{display:block;width:100%;height:clamp(74px,15cqw,108px);object-fit:contain;pointer-events:none}
._gs_char b{font-size:13px;line-height:1.5}
._gs_char small{font-size:11px;color:var(--muted)}
._gs_char ._gs_check{position:absolute;right:6px;top:6px;color:var(--on-accent);background:var(--accent);border-radius:50%;width:17px;height:17px;display:grid;place-items:center}
._gs_pets ._gs_scene{margin:14px 0 8px;position:relative;isolation:isolate;overflow:hidden;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:end;min-height:222px;padding:13px 8px 9px;background:radial-gradient(ellipse at bottom,color-mix(in srgb,var(--pet-hue) 18%,var(--card)),transparent 75%),var(--soft);border:1px solid var(--line)}
._gs_scene::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(circle,color-mix(in srgb,var(--pet-hue) 26%,transparent) 1px,transparent 1.3px) 50% 50%/17px 17px;mask-image:linear-gradient(90deg,#000,transparent 45% 55%,#000)}
._gs_scene::after{content:"";position:absolute;bottom:14px;left:50%;transform:translateX(-50%);width:156px;height:17px;z-index:-1;border-radius:50%;background:color-mix(in srgb,var(--pet-hue) 13%,transparent)}
._gs_scene ._gs_pet_example{position:relative;z-index:1;margin-bottom:4px;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere}
._gs_scene canvas{width:min(var(--preview-size),100%);aspect-ratio:1;display:block;filter:drop-shadow(0 3px 3px #28315a17)}
._gs_pets ._gs_poses{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:5px}
._gs_pets button._gs_pose{color:var(--muted);border-radius:10px;padding:5px 10px;font-size:12px}
._gs_pets button._gs_pose[aria-pressed=true]{background:var(--tint);color:var(--accent);font-weight:600}
._gs_pets ._gs_pet_options{display:grid;grid-template-columns:1fr 1fr;column-gap:22px}
._gs_pet_options label{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;padding:8px 0;font-size:13px}
._gsv_console ._gs_pet_options label select{width:auto;max-width:60%;font-size:12px;min-height:32px;padding:4px 6px}
._gsv_console ._gs_pet_options label input[type=range]{width:clamp(68px,16cqw,112px);min-width:0;min-height:24px;padding:0;background:transparent;border:none}
._gsv_console ._gs_pets label:has(>input[type=checkbox]){flex-direction:row}
._gs_pets ._gs_switch{display:inline-flex;align-items:center;gap:7px;font-size:12px;cursor:pointer}
._gs_pets ._gs_pet_options label>span{display:flex;flex-wrap:nowrap;align-items:center;gap:7px;font-variant-numeric:tabular-nums}
@container(max-width:555px){._gsv_console ._gs_tabs svg{display:none}._gs_pets ._gs_pet_options{grid-template-columns:1fr}._gs_pets ._gs_roster{gap:5px}}
@container(max-width:445px){._gs_pets ._gs_roster{grid-template-columns:repeat(3,minmax(0,1fr))}._gsv_console ._gs_tabs button{font-size:12px}}
@container(max-width:345px){._gsv_console ._gs_tabs{grid-template-columns:repeat(3,minmax(0,1fr))}}
._gsv_console button,._gsv_console input,._gsv_console textarea,._gsv_console select{color:inherit;font-size:inherit;font-family:inherit}
._gsv_console button,._gsv_console summary{cursor:pointer}
._gsv_console :is(button,summary,a,input,select,textarea):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
._gsv_console button{background:none;border:none;min-height:28px;padding:4px 7px;border-radius:8px;line-height:1.4;transition:background .14s}
._gsv_console button:disabled{opacity:.54;cursor:not-allowed}
._gsv_console button:hover:not(:disabled){background:var(--tint)}
._gsv_console ._gs_tabs button{display:flex;align-items:center;justify-content:center;gap:6px;color:var(--muted);padding:9px 0 12px;font-weight:550;position:relative;border-radius:8px 8px 0 0}
._gsv_console ._gs_tabs button[aria-pressed=true]{color:var(--accent)}
._gsv_console ._gs_tabs button[aria-pressed=true]:after{content:"";background:var(--accent);position:absolute;bottom:-1px;left:14%;right:14%;height:3px;border-radius:4px 4px 0 0}
._gsv_console ._gs_card{border:1px solid var(--line);border-radius:15px;background:var(--card);padding:14px 16px;margin:0 0 12px}
._gsv_console ._gs_title{display:flex;align-items:center;gap:7px;font-weight:600;font-size:14px;letter-spacing:.1px;line-height:1.5;color:var(--ink)}
._gsv_console ._gs_title svg{color:var(--accent)}
._gsv_console ._gs_hint{color:var(--muted);font-size:12px;line-height:1.6;margin:5px 0}
._gsv_console ._gs_row{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
._gsv_console ._gs_row>*{min-width:0}
._gsv_console ._gs_between{justify-content:space-between}
._gsv_console ._gs_badge{display:inline-flex;align-items:center;gap:4px;background:var(--tint);color:var(--accent);padding:3px 8px;border-radius:20px;font-size:11px;font-weight:550}
._gsv_console ._gs_btn{border:1px solid var(--line);font-size:12px;min-height:32px;border-radius:9px;font-weight:550;padding:6px 12px;color:var(--accent);background:var(--card);display:inline-flex;gap:5px;align-items:center;justify-content:center}
._gsv_console ._gs_primary,._gsv_console ._gs_primary:hover:not(:disabled){color:var(--on-accent);background:var(--accent);border-color:transparent}
._gsv_console ._gs_primary:hover:not(:disabled){filter:brightness(1.06)}
._gsv_console ._gs_link{color:var(--accent);font-size:12px;text-decoration:none;font-weight:500}
._gsv_console ._gs_modes{display:flex;margin:12px 0 8px;flex-wrap:wrap;gap:3px;border-radius:11px;background:var(--soft);padding:4px}
._gsv_console ._gs_modes button{flex:1 1 19%;min-width:max-content;padding:6px 9px;min-height:32px;color:var(--muted);font-weight:550;font-size:12px}
._gsv_console ._gs_modes button[aria-pressed=true]{color:var(--accent);box-shadow:0 1px 6px #112d5610;background:var(--card)}
._gsv_console :is(input:not([type=checkbox]),textarea,select){min-width:0;max-width:100%;background:var(--soft);border:1px solid var(--line);border-radius:9px;min-height:36px;padding:7px 10px;display:block;color:var(--ink);width:100%}
._gsv_console :is(input,textarea)::placeholder{color:var(--muted)}
._gsv_console label:has(>input[type=checkbox]){display:flex!important;flex-direction:row-reverse;align-items:center;gap:10px;justify-content:space-between;cursor:pointer;color:var(--ink)!important;min-height:26px;font-size:13px!important}
._gsv_console input[type=checkbox]{appearance:none;cursor:pointer;display:block;flex-shrink:0;width:34px;height:20px;border-radius:40px;border:0;background:color-mix(in srgb,var(--muted) 42%,var(--card));position:relative}
._gsv_console input[type=checkbox]:checked{background:var(--accent)}
._gsv_console input[type=checkbox]:before{content:'';position:absolute;left:3px;top:3px;width:14px;height:14px;background:white;border-radius:100%;box-shadow:0 1px 3px #0002;transition:transform .15s}
._gsv_console input[type=checkbox]:checked:before{transform:translateX(14px);background:var(--on-accent)}
._gsv_console input:disabled{opacity:.48}
._gsv_console summary{list-style:none;display:flex;align-items:center;gap:8px;color:var(--ink);font-weight:550}
._gsv_console summary::after{content:'';border:solid var(--muted);border-width:0 1.6px 1.6px 0;margin:0 4px 0 auto;width:6px;height:6px;transform:rotate(45deg);flex-shrink:0}
._gsv_console details[open]>summary::after{transform:rotate(225deg)}
._gsv_console ._gs_preset{border-top:1px solid var(--line);padding:10px 0}
._gsv_console ._gs_preset:first-of-type{margin-top:12px}
._gsv_console ._gs_avatar{display:grid;place-items:center;width:36px;height:36px;flex:0 0 36px;font-size:14px;font-weight:600;color:var(--accent);background:var(--tint);border-radius:12px}
._gsv_console ._gs_preset:nth-of-type(3n+2) ._gs_avatar,._gsv_console ._gs_entry:nth-child(even) ._gs_avatar{color:var(--ocean);background:var(--mist)}
._gsv_console ._gs_preset:nth-of-type(3n) ._gs_avatar{color:var(--indigo);background:var(--iris)}
._gsv_console ._gs_save{position:sticky;z-index:2;bottom:0;display:flex;gap:10px;padding:9px;border:1px solid var(--line);background:var(--card);border-radius:12px;align-items:center;flex-wrap:wrap;box-shadow:0 4px 16px #112d560c}
._gsv_console ._gs_wait{display:flex;justify-content:space-between;gap:12px;padding:8px 10px;margin-top:8px;border-radius:9px;background:var(--soft)}
._gsv_console ._gs_wait>span:last-child{font-variant-numeric:tabular-nums;color:var(--accent);white-space:nowrap}
._gsv_console ._gs_audition{margin-top:10px;font-size:12px}
._gsv_console ._gs_audition summary{white-space:nowrap}
._gsv_console ._gs_audition small{font-size:12px;font-weight:400;text-overflow:ellipsis;overflow:hidden;max-width:55%;color:var(--muted)}
._gsv_console ._gs_audition input{margin:9px 0 5px}
._gsv_console ._gs_audition button[aria-pressed=true]{background:var(--tint)}
._gsv_console ._gs_search{flex:1 1 135px;width:auto!important}
._gsv_console ._gs_entry{display:flex;align-items:flex-start;gap:12px}
._gsv_console ._gs_entry>div{flex:auto;min-width:0}
._gsv_console ._gs_entry ._gs_avatar{width:44px;height:48px;flex-basis:44px;position:relative;overflow:hidden}
._gs_entry ._gs_avatar:before{content:'';position:absolute;width:70px;height:44px;border-radius:50%;transform:rotate(-25deg);bottom:-26px;background:currentColor;opacity:.12}
._gsv_console ._gs_entry{overflow-wrap:anywhere}
._gsv_console ._gs_entry[data-selected=true]{border-color:color-mix(in srgb,var(--accent) 50%,var(--line))}
._gsv_console ._gs_entry ._gs_byline{font-size:12px;color:var(--muted);margin:4px 0 0;line-height:1.5}
._gsv_console ._gs_entry ._gs_lic{font-size:12px;margin:6px 0 0;color:var(--muted);line-height:1.55}
._gsv_console ._gs_consent{background:var(--soft);padding:10px 12px;border-radius:10px;margin-top:10px;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
._gsv_console ._gs_consent ._gs_row{margin-top:8px}
._gsv_console ._gs_search:focus-visible,._gsv_console button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
._gsv_console ._gs_entry footer{border-top:1px solid var(--line);padding-top:9px;margin-top:10px}
@container (max-width:385px){._gsv_console ._gs_card{padding:12px}._gsv_console ._gs_tabs svg{display:none}._gsv_console ._gs_modes button{flex-basis:43%}._gsv_console ._gs_entry{gap:8px}}
@media(prefers-reduced-motion:reduce){._gsv_console *{transition:none!important}}
._gsv_console ._gw{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0;font-size:13px;line-height:1.55;color:var(--ink);overflow-wrap:anywhere;container-type:inline-size}
._gsv_console ._gw :is(._gs_hint,._gs_title){margin:0}
._gsv_console ._gw :is(button,summary,input,textarea):focus-visible{outline:2px solid var(--accent);outline-offset:3px}
._gsv_console ._gw_row,._gsv_console ._gw_actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
._gsv_console ._gw_row{justify-content:space-between}
._gsv_console ._gw_live{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--muted)}
._gsv_console ._gw_live[data-live=true]{color:var(--accent)}
._gsv_console ._gw_live::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:currentColor}
._gsv_console ._gw_options{display:inline-flex;padding:3px;gap:2px;background:var(--soft);border:1px solid var(--line);border-radius:11px;max-width:100%}
._gsv_console ._gw_options button,._gsv_console button._gw_host{border:0;background:none;box-shadow:none;cursor:pointer;color:var(--muted);font:inherit;font-size:12px;line-height:1.5;padding:5px 12px;border-radius:8px}
._gsv_console ._gw_options button[aria-pressed=true]{background:var(--card);font-weight:600;color:var(--accent);box-shadow:0 1px 4px #112d560c;cursor:default}
._gsv_console button._gw_host{padding:4px 0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
._gsv_console ._gw_options button:disabled,._gsv_console button._gw_host:disabled{cursor:default}
._gsv_console ._gw_options button:not(:disabled):hover,._gsv_console button._gw_host:not(:disabled):hover{color:var(--accent)}
._gsv_console ._gw_steps{list-style:none;display:flex;align-items:center;margin:0;padding:2px 0;gap:8px;color:var(--muted);font-size:12px}
._gsv_console ._gw_steps li{display:flex;align-items:center;gap:6px;min-width:0}
._gsv_console ._gw_steps li:not(:last-child){flex:1 1 auto}
._gsv_console ._gw_steps li:not(:last-child)::after{content:"";flex:1;height:1px;background:var(--line)}
._gsv_console ._gw_steps b{font-size:11px;display:grid;place-items:center;flex:none;width:21px;height:21px;background:var(--soft);border-radius:50%;font-variant-numeric:tabular-nums}
._gsv_console ._gw_steps li[aria-current],._gsv_console ._gw_steps li[data-done=true] b{color:var(--accent);font-weight:600}
._gsv_console ._gw_steps li[aria-current] b{background:var(--tint);outline:1px solid currentColor}
._gsv_console ._gw_box{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:14px;border-radius:13px;background:var(--tint)}
._gsv_console ._gw_box>strong{font-size:14px}
._gsv_console ._gw_box label{display:grid;gap:5px;font-size:12px}
._gsv_console ._gw_box :is(input,textarea){width:100%;box-sizing:border-box;color:var(--ink);font:inherit;padding:8px 10px;background:var(--card);border:1px solid var(--line);border-radius:9px}
._gsv_console ._gw_actions{margin-top:3px}
._gsv_console ._gw_models{display:grid;gap:5px;padding-top:8px;border-top:1px solid var(--line);font-size:12px}
._gsv_console ._gw_copy{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;background:var(--card);border-radius:10px;padding:10px 12px;font-size:12px;line-height:1.65}
._gsv_console ._gw_copy>div{flex:1 1 190px;min-width:0;user-select:text}
._gsv_console ._gw_manual{width:100%}
._gsv_console ._gw_path{font:12px/1.55 ui-monospace,Consolas,monospace;overflow-wrap:anywhere;user-select:text}
._gsv_console ._gw_modes{display:grid;gap:6px}
._gsv_console ._gw_facts{display:grid;gap:6px;font-size:12px;font-variant-numeric:tabular-nums}
._gsv_console ._gw_facts strong{font-size:13px}
._gsv_console ._gw_pair{display:grid;grid-template-columns:minmax(68px,22%) minmax(0,1fr);gap:10px}
._gsv_console ._gw_pair>span:first-child{color:var(--muted)}
._gsv_console ._gw_pair>span:last-child{user-select:text}
._gsv_console ._gw_checks{margin-top:5px;border-top:1px solid var(--line)}
._gsv_console ._gw_checks summary{padding-top:10px;color:var(--accent);cursor:pointer;font-weight:600}
._gsv_console ._gw_checks ._gw_pair{margin-top:6px}
._gsv_console ._gw_checks [data-level=ok]{color:var(--accent)}
._gsv_console ._gw_checks [data-level=fail],._gsv_console ._gw_problem{color:var(--dsw-alias-danger,#bf4242);font-size:12px}
._gsv_console ._gw_checks [data-level=warn]{font-weight:600}
@container (max-width:380px){
._gsv_console ._gw_steps{gap:4px;font-size:11px}
._gsv_console ._gw_steps li{flex-direction:column;flex:1 1 0!important;gap:4px;text-align:center}
._gsv_console ._gw_steps li:not(:last-child)::after{display:none}
._gsv_console ._gw_box{padding:11px}
._gsv_console ._gw_options button{padding-inline:8px}
}
`;
		let actionStyle = null;
		let lifecycle;
		function installActionStyles() {
			actionStyle = document.createElement("style");
			actionStyle.dataset.plugin = "dsh-gsv-tts";
			actionStyle.dataset.pluginCss = "dsh-gsv-tts/read-button.css";
			actionStyle.textContent = css + settingsStyle;
			document.head.appendChild(actionStyle);
		}

		function onDeactivate(cleanup, signal = lifecycle?.signal) {
			let active = true;
			const dispose = () => {
				if (!active) return;
				active = false;
				signal?.removeEventListener("abort", dispose);
				cleanup();
			};
			if (signal?.aborted) dispose();
			else signal?.addEventListener("abort", dispose, { once: true });
			return dispose;
		}

		async function pluginFetch(url, options = {}, lifetime = lifecycle?.signal) {
			const signal = lifetime && options.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime || options.signal;
			signal?.throwIfAborted();
			const response = await fetch(url, signal ? { ...options, signal } : options);
			signal?.throwIfAborted();
			return response;
		}

		// ─── 文案 ───
		const NS = "gsv-tts";
// DeepSeek 官方音色是固定的两个：直接内置，切模式不发网络请求
const DEEPSEEK_VOICE_OPTIONS = [
	{ id: "stella", name: "海星（女声）" },
	{ id: "tide", name: "暗潮（男声）" },
];

// 提供方目录兜底（服务端 /provider/catalog 可用时以其为准）：Tab、能力、默认音色都从这里来
const STARTER_EDGE_VOICES = [
	{ id:"zh-CN-XiaoxiaoNeural", name:"晓晓" }, { id:"zh-CN-YunxiNeural", name:"云希" },
	{ id:"zh-CN-XiaoyiNeural", name:"晓伊" }, { id:"en-US-AriaNeural", name:"Aria" }
];
const DEFAULT_PROVIDER_CATALOG = [
	{
		id: "custom", label: "自定义 TTS", i18nKey: "mode.custom", badge: "cloud", defaultVoice: "af_sarah",
		description: "OpenAI-compatible /audio/speech",
		capabilities: { needsEngine: false, needsKey: false, network: true, voiceSource: "builtin", streaming: true }
	},
	{
		id: "edge",
		label: "快速体验（Edge）",
		i18nKey: "mode.quick",
		description: "微软 Edge 云端声音，免安装免配置，需要联网",
		badge: "cloud",
		defaultVoice: "",
		capabilities: { needsEngine: false, needsKey: false, network: true, voiceSource: "remote", cloning: false, customVoices: false, billed: false, streaming: false, formats: ["mp3"] }
	},
	{
		id: "deepseek",
		label: "官方语音（DeepSeek）",
		i18nKey: "mode.official",
		description: "DeepSeek 官方 TTS，复用 Harness 凭据，按字符计费",
		badge: "official",
		defaultVoice: "stella",
		capabilities: { needsEngine: false, needsKey: true, network: true, voiceSource: "builtin", cloning: false, customVoices: false, billed: true, streaming: true, formats: ["wav"] }
	},
	{
		id: "gsv",
		label: "本地克隆（GSV）",
		i18nKey: "mode.pro",
		description: "本地 GSV-TTS-Lite，离线 / 隐私 / 音色克隆",
		badge: "local",
		defaultVoice: "",
		capabilities: { needsEngine: true, needsKey: false, network: false, voiceSource: "presets", cloning: true, customVoices: true, billed: false, streaming: true, formats: ["wav"] }
	}
];
		const zh = {
			"mode.custom": "自定义 TTS",
			"field.liveReply": "生成时逐句朗读可见正文",
			"field.usage": "查看朗读用量和性能",
			"field.modelIntegrity": "校验模型 SHA-256",
			"field.modelManifest": "模型版本和 SHA-256 清单路径",
			"field.synthesisSpeed": "GSV 合成语速",
			"field.deepseekBudget": "DeepSeek 每日自动朗读计费字符上限（空白不限，0 禁止）",
			"read": "朗读结果",
			"reading": "朗读中…",
			"pause": "暂停",
			"resume": "继续",
			"speechBuffering": "正在缓冲音频…",
			"stop": "停止",
			"cardTitle": "声音设置",
			"tab.reading": "日常朗读",
			"tab.pets": "桌宠设置",
			"tab.extras": "附加功能",
			"pet.14": "小 · 14 px",
			"pet.15": "标准 · 15 px",
			"pet.16": "大 · 16 px",
			"pet.enable": "启用桌宠",
			"pet.listen": "离线试听",
			"pet.default": "默认",
			"pet.display": "显示与互动",
			"pet.reset": "恢复默认位置",
			"pet.petScale": "桌宠大小",
			"pet.petResident": "常驻待机",
			"pet.bubbles": "朗读气泡",
			"pet.petPointer": "鼠标互动",
			"pet.petFont": "气泡字号",
			"pet.petTheme": "气泡主题",
			"pet.petMotion": "动画效果",
			"pet.auto": "跟随角色",
			"pet.plain": "简约白",
			"pet.system": "跟随系统",
			"pet.full": "完整动画",
			"pet.reduce": "静态形象",
			"pet.failed": "动画加载失败，当前显示静态预览。",
			"pet.still": "当前为静态预览，可在下方调整动画效果。",
			"pet.xijing": "汐鲸",
			"pet.dafeiyu": "大肥鱼",
			"pet.dragon": "白龙娘",
			"pet.claude": "大小姐",
			"pet.gemini": "星猫娘",
			"pet.say.xijing": "今天，想听点什么？",
			"pet.say.dafeiyu": "我来读，你慢慢听。",
			"pet.say.dragon": "下一页，交给我吧！",
			"pet.say.claude": "故事翻到哪一页了？",
			"pet.say.gemini": "一起听听星星的故事吧！",
			"pet.hint.xijing": "点击卡片切换形象。换角色不会改变音色，选择会自动保存在本机。",
			"pet.hint.dafeiyu": "播放时轻声哼唱，暂停时打盹。素材来自 YunYueSama。",
			"pet.hint.dragon": "待机时跟着鼠标转头，左右拖动会跑步，朗读时打字。",
			"pet.hint.claude": "捧书点头、挥手和提裙礼。Claude大小姐的日记本 · ZipZipPipe · lmy414，CC BY-NC-SA 4.0，仅限非商业使用。",
			"pet.hint.gemini": "悬停时思考，左右拖动会跑步。fywdy · CC BY-NC 4.0，仅限非商业使用。",
			"pet.idle": "待机",
			"pet.wave": "挥手",
			"pet.sing": "朗读",
			"pet.sleep": "打盹",
			"pet.read": "捧书",
			"pet.tea": "喝茶",
			"pet.heart": "比心",
			"pet.curtsy": "提裙礼",
			"pet.tilt": "歪头",
			"pet.jump": "轻跳",
			"pet.think": "思考",
			"pet.greet": "招手",
			"pet.review": "点赞",
			"pet.left": "左跑",
			"pet.right": "右跑",
			"player.title": "朗读播放器",
			"player.pause": "暂停",
			"player.close": "停止并关闭",
			"player.less": "收起播放器",
			"player.more": "展开播放器",
			"player.pet": "汐鲸桌宠",
			"player.petIdle": "汐鲸待命",
			"player.character": "桌宠形象",
			"player.dafeiyu": "大肥鱼 · 经典 Q 版",
			"player.dafeiyuIdle": "大肥鱼待命",
			"player.dragon": "GPT 白龙娘 · 经典 Q 版",
			"player.dragonIdle": "白龙娘待命",
			"player.gemini": "Gemini 星猫娘 · 经典 Q 版",
			"player.geminiIdle": "星猫娘待命",
			"player.claude": "Claude 大小姐 · 豪华礼裙",
			"player.claudeIdle": "大小姐待命",
			"player.movePet": "拖动或用方向键移动，Home 复位",
			"player.progress": "当前片段进度",
			"player.previous": "播放上一句",
			"player.next": "播放下一句",
			"player.rate": "播放倍速",
			"player.volume": "音量",
			"player.mute": "静音",
			"player.unmute": "恢复音量",
			"player.followHelp": "下一次朗读使用逐句播放和文字对齐",
			"player.follow": "逐句跟读",
			"player.fullHelp": "生成并播放整段音频",
			"player.full": "整段",
			"player.subtitles": "下载当前朗读字幕",
			"player.downloadHelp": "下载整段音频",
			"player.download": "下载",
			"player.fail": "播放失败",
			"player.generating": "正在生成整段",
			"player.complete": "朗读完成",
			"player.denied": "点击播放",
			"player.paused": "已暂停",
			"player.wait": "等待下一句",
			"player.buffering": "正在缓冲",
			"player.preparing": "正在准备",
			"player.testing": "音色试听",
			"player.reading": "正在朗读",
			"player.badAudio": "音频播放失败，请重新朗读。",
			"player.empty": "没有可播放的音频。",
			"player.again": "重新播放",
			"player.resume": "继续播放",
			"player.fullFailure": "整段音频生成失败，请稍后重试。",
			"player.engine": "本地朗读未完成，请在声音设置的引擎管理中检查模型和连接，再试听当前音色。",
			"player.choose": "朗读选中",
			"player.opening": "正在获取原音",
			"player.gsv": "正在合成试听",
			"player.previewNote": "正在准备 GSV 试听。首次加载模型需要一些时间，可以随时停止。",
			"player.sourceNote": "正在获取并校验原音，可点停止取消。",
			"quick.listen": "Edge 需要联网。检查扬声器可直接播放内置录音。",
			"quick.sample": "离线示例 · 晓晓",
			"quick.local": "首次合成会按需启动已安装的本地引擎，加载模型需要一些时间。",
			"quick.noPreset": "还没有本地音色。请到声音中心安装音色，或添加已获授权的参考录音。",
			"tab.voice": "声音中心",
			"tab.engine": "引擎管理",
			"extras": "附加功能",
			"companionOpen": "直播陪伴",
			"companionSummary": "用模拟弹幕试播 AI 汐鲸，连接 OBS 透明浏览器源。",
			"guide": "使用帮助",
			"guide.voice": "在消息旁点击朗读，或选中文字单独听。要边生成边听，请在日常朗读中开启自动朗读和逐句朗读，再保存。",
			"guide.engine": "声音中心可以先听原音。要在本机合成，请在引擎管理中检测并安装 GSV，再为本地音色点击合成试听。",
			"guide.book": "从附加功能打开配音工作台，粘贴对白或导入书稿，按角色配音。",
			"market.search": "搜索音色、语言或作者",
			"market.empty": "没有符合条件的音色",
			"market.caution": "安装后可用 GSV 合成同一句话，和参考录音对比。",
			"market.clean": "请先保存或放弃对音色和安装目录的修改。",
			"market.only": "仅已安装",
			"market.local": "切换至本地 GSV",
			"title.engine": "语音引擎",
			"title.voice": "我的音色",
			"title.play": "朗读偏好",
			"title.local": "服务地址与模型",
			"title.hint": "切换引擎立即生效",
			"cardDesc": "调整 TTS 音色、自动朗读等设置，保存后即时生效。",
			"cardLoadFailed": "声音设置加载失败",
			"cardLoading": "声音设置加载中…",
			"cardUnavailable": "声音设置不可用：当前宿主没有提供设置服务。",
			"field.addressError": "请输入有效的 HTTP 或 HTTPS 服务地址，不含用户名、密码、查询参数或锚点。",
			"field.apiUrl": "API 地址",
			"field.apiUrlHint": "GSV-TTS-Lite 服务地址",
			"field.defaultVoice": "默认音色",
			"field.cloudVoice": "云端音色",
			"currentVoice": "当前音色",
			"field.defaultVoiceHint": "留空使用第一个音色",
			"mode.title": "TTS 模式",
			"mode.quick": "Edge 云端",
			"mode.pro": "本地 GSV",
			"mode.badgeCloud": "🌐 云端",
			"mode.badgeLocal": "🖥️ 本地·离线",
			"mode.quickDesc": "微软 Edge 云端声音，免安装免配置，需要联网",
			"mode.proDesc": "本地 GSV-TTS-Lite，离线 / 隐私 / 音色克隆",
			"mode.official": "DeepSeek",
			"mode.badgeOfficial": "🌐 官方·计费",
			"mode.officialDesc": "DeepSeek 官方 TTS（海星/暗潮），复用已有 Key，按字符计费",
			"field.apiKey": "DeepSeek API Key",
			"field.apiKeyHint": "留空时复用 Harness 凭据或受支持的账号登录",
			"field.apiKeyReuse": "默认复用 Harness 已配置的 DEEPSEEK_API_KEY（模型设置里保存的那个），无需再填 Key",
			"field.apiKeyRef": "凭据名称",
			"field.customNarrationConcurrency": "小说合成并发数",
			"field.apiKeyRefHint": "默认 DEEPSEEK_API_KEY；留空则不查 Harness 凭据",
			"mode.healthOk": "云端通道正常",
			"mode.healthDown": "云端通道暂不可用",
			"mode.healthBusy": "云端体验通道拥挤，建议切换本地无限引擎",
			"mode.switchPro": "切换至本地 GSV",
			"mode.marketGsvOnly": "听原音和安装都不会改变当前朗读音色。合成试听需要本地 GSV。",
			"voice.default": "（跟随默认）",
			"field.autoPlay": "自动朗读助手回复",
			"field.interruptOnNew": "新回复打断当前朗读",
			"field.interruptOnNewHint": "关闭后会先读完当前内容，再读下一条回复。",
			"field.lexicon": "发音词典",
			"field.lexiconHint": "# 每行填写 原词=读法\nDSH=DeepSeek\nGSV=G S V",
			"field.lexiconDesc": "对所有模式生效；英文不区分大小写，长词优先；替换只做一次",
			"field.timeout": "请求超时（毫秒）",
			"field.installDir": "引擎安装目录",
			"field.voices": "音色预设",
			"voice.name": "音色名称",
			"voice.speaker": "参考音频路径",
			"voice.prompt": "提示音频路径",
			"voice.promptText": "提示文本",
			"voice.add": "添加音色",
			"voice.remove": "删除",
			"voice.preview": "试听",
			"voice.previewAll": "全部试听（循环）",
			"voice.previewAllSeq": "全部试听",
			"voice.audition": "GSV 试听文本",
			"voice.example": "留空时按音色语言问候",
			"voice.once": "只用于试听，发送到当前 GSV 地址，不保存到设置。",
			"voice.resetLine": "默认",
			"voice.mood": "语气",
			"voice.poly": "多音字",
			"voice.short": "短答",
			"voice.previewing": "试听中…",
			"voice.advanced": "高级参数",
			"voice.registryEditable": "市场安装的音色可以直接编辑；重新安装该音色会覆盖你的修改",
			"voice.advancedHide": "收起高级",
			"voice.mixTitle": "多说话人融合（可选）",
			"voice.mixDesc": "每行 参考音频路径=权重；非空时覆盖上面的参考音频，权重会自动归一化。",
			"voice.mixHint": "无法解析的行会被忽略；差异过大的音色混合可能失真。",
			"voice.mixPlaceholder": "D:/voices/a.wav=0.7\nD:/voices/b.wav=0.3",
			"voice.noiseTitle": "解码噪声尺度（noiseScale）",
			"voice.noiseDesc": "0–2；留空使用引擎默认值。越小越稳定，越大语气起伏越明显。",
			"voice.noiseDefault": "引擎默认",
			"voice.noiseReset": "重置",
			"market.title": "音色市场",
			"market.sample": "听原音",
			"market.render": "合成试听",
			"market.use": "设为朗读音色",
			"market.useLocal": "切换到 GSV 并使用",
			"market.using": "当前音色",
			"market.confirmSampleTitle": "确认试听这段参考录音？",
			"market.sampleInfo": "确认后下载到临时缓存，不会安装音色。",
			"market.confirmSample": "确认试听",
			"market.busy": "正在处理…",
			"market.more": "显示更多",
			"market.cn-changhenge-female": "普通话 · 诗词朗诵",
			"market.en-hebang": "英语 · 听力对话",
			"market.cn-yujie": "普通话 · 轻声对话",
			"market.voice-5cadda94": "普通话 · 角色对白",
			"market.renamed": "本地名称",
			"market.unavailable": "同步失败，仍可浏览已加载的音色。",
			"market.reselect": "这是当前朗读音色。卸载会清除默认选择。",
			"market.saved": "已安装，可以试试本地合成效果。",
			"market.removed": "音色已卸载",
			"market.origin": "录音来源",
			"market.website": "社区网站",
			"market.load": "加载市场",
			"market.loading": "加载中…",
			"market.refresh": "同步社区",
			"market.sourceBundled": "内置清单",
			"market.sourceRemote": "已合并社区清单",
			"market.trusted": "随包免确认",
			"market.untrusted": "需确认许可",
			"market.installed": "已安装",
			"market.install": "安装",
			"market.uninstall": "卸载",
			"market.registryTag": "市场安装",
			"market.confirmInstallTitle": "确认安装第三方音色？",
			"market.confirm": "确认安装",
			"market.cancel": "取消",
			"market.confirmRemoveTitle": "卸载音色？",
			"market.confirmRemoveBody": "是否同时删除本地音频文件？",
			"market.removeDelete": "删除文件",
			"market.removeKeep": "保留文件",
			"save": "保存",
			"saving": "保存中…",
			"saveRejected": "部分设置未被宿主接受，请检查取值后重试。",
			"discard": "放弃修改",
			"readOnly": "本部署的设置只读。",
			"unsaved": "未保存",
			"engineNav": "声音设置",
			"engineTitle": "语音引擎（GSV-TTS-Lite）",
			"narrationOpen": "配音工作台",
			"narrationSummary": "文本配音、多角色对话与有声书制作",
			"engineDesc": "选择引擎启动方式。想在开始朗读前加载模型，可以切到常驻。",
			"engineOn": "启动引擎",
			"engineOff": "停止引擎",
			"engineRunning": "运行中",
			"engineStopped": "已停止",
			"engineStarting": "启动中…（模型加载需要一些时间）",
			"engineDevice": "推理设备",
			"engineCudaMissing": "当前 PyTorch 未包含 CUDA",
			"engineCudaUnavailable": "当前 CUDA 运行时不可用",
			"engineTrialPassed": "试音已通过",
			"engineTrialPending": "待试音",
			"engineTrialFailed": "试音失败",
			"engineModelsMissing": "缺少模型",
			"engineStopping": "停止中…",
			"engineMode.title": "引擎启动方式",
			"engineMode.always": "常驻模式（性能优先）",
			"engineMode.alwaysDesc": "插件加载后自动启动并预热，首次出声较快。常驻约 0.9GB 显存 + 0.5GB 内存。",
			"engineMode.eco": "节能模式（资源优先）",
			"engineMode.ecoDesc": "打开插件时不启动。小说需要新合成时可按需启动本地引擎，使用后可在这里关闭。",
			"engineMode.saveFailed": "切换启动方式失败，请重试",
			"helpTitle": "帮助"
		};
		const en = {
			"mode.custom": "Custom TTS",
			"field.liveReply": "Read visible sentences while the reply streams",
			"field.usage": "Speech usage and performance",
			"field.modelIntegrity": "Verify model SHA-256",
			"field.modelManifest": "Model version and SHA-256 manifest path",
			"field.synthesisSpeed": "GSV synthesis speed",
			"field.deepseekBudget": "Daily billable DeepSeek auto-read characters (blank: unlimited, 0: disabled)",
			"read": "Read result",
			"reading": "Reading…",
			"pause": "Pause",
			"resume": "Resume",
			"speechBuffering": "Buffering audio…",
			"stop": "Stop",
			"cardTitle": "Voice Settings",
			"tab.reading": "Read aloud",
			"tab.pets": "Companions",
			"tab.extras": "Extras",
			"pet.14": "Small · 14 px",
			"pet.15": "Medium · 15 px",
			"pet.16": "Large · 16 px",
			"pet.enable": "Enable companion",
			"pet.listen": "Listen offline",
			"pet.default": "Default",
			"pet.display": "Display & interaction",
			"pet.reset": "Reset position",
			"pet.petScale": "Size",
			"pet.petResident": "Stay visible when idle",
			"pet.bubbles": "Speech bubbles",
			"pet.petPointer": "Pointer reactions",
			"pet.petFont": "Text size",
			"pet.petTheme": "Bubble style",
			"pet.petMotion": "Motion",
			"pet.auto": "Match character",
			"pet.plain": "White",
			"pet.system": "System",
			"pet.full": "Full",
			"pet.reduce": "Still",
			"pet.failed": "Animation unavailable. Showing a still preview.",
			"pet.still": "Still preview. Change motion below to see actions.",
			"pet.xijing": "Xijing",
			"pet.dafeiyu": "Dafeiyu",
			"pet.dragon": "White Dragon",
			"pet.claude": "Lady Claude",
			"pet.gemini": "Star Cat",
			"pet.say.xijing": "What shall we read?",
			"pet.say.dafeiyu": "I’ll read to you.",
			"pet.say.dragon": "I’ve got the next page!",
			"pet.say.claude": "Where were we?",
			"pet.say.gemini": "A story about stars?",
			"pet.hint.xijing": "Select a character to save it on this device. Your voice stays the same.",
			"pet.hint.dafeiyu": "Hums during playback and naps on pause. Art by YunYueSama.",
			"pet.hint.dragon": "Looks toward the pointer, runs when dragged and types during playback.",
			"pet.hint.claude": "Nods, waves and curtsies. Claude大小姐的日记本 · ZipZipPipe · lmy414. CC BY-NC-SA 4.0, non-commercial only.",
			"pet.hint.gemini": "Hover to think or drag to run. fywdy · CC BY-NC 4.0, non-commercial only.",
			"pet.idle": "Idle",
			"pet.wave": "Wave",
			"pet.sing": "Read",
			"pet.sleep": "Nap",
			"pet.read": "Book",
			"pet.tea": "Tea",
			"pet.heart": "Heart",
			"pet.curtsy": "Curtsy",
			"pet.tilt": "Tilt",
			"pet.jump": "Jump",
			"pet.think": "Think",
			"pet.greet": "Greet",
			"pet.review": "Like",
			"pet.left": "Run left",
			"pet.right": "Run right",
			"player.title": "Speech player",
			"player.pause": "Pause",
			"player.close": "Stop and close",
			"player.less": "Collapse player",
			"player.more": "Expand player",
			"player.pet": "Xijing companion",
			"player.petIdle": "Xijing is ready",
			"player.character": "Character",
			"player.dafeiyu": "Dafeiyu · Classic chibi",
			"player.dafeiyuIdle": "Dafeiyu is ready",
			"player.dragon": "GPT White Dragon · Classic chibi",
			"player.dragonIdle": "White Dragon is ready",
			"player.gemini": "Gemini Star Cat · Chibi",
			"player.geminiIdle": "Star Cat is ready",
			"player.claude": "Lady Claude · Formal dress",
			"player.claudeIdle": "Lady Claude is ready",
			"player.movePet": "Drag or use arrows to move, Home to reset",
			"player.progress": "Current clip position",
			"player.previous": "Previous sentence",
			"player.next": "Next sentence",
			"player.rate": "Playback speed",
			"player.volume": "Volume",
			"player.mute": "Mute",
			"player.unmute": "Unmute",
			"player.followHelp": "Follow the text sentence by sentence on the next read",
			"player.follow": "Follow",
			"player.fullHelp": "Generate and play the full recording",
			"player.full": "Full audio",
			"player.subtitles": "Download captions",
			"player.downloadHelp": "Download full audio",
			"player.download": "Save",
			"player.fail": "Playback failed",
			"player.generating": "Generating full audio",
			"player.complete": "Finished",
			"player.denied": "Press play",
			"player.paused": "Paused",
			"player.wait": "Waiting for text",
			"player.buffering": "Buffering",
			"player.preparing": "Preparing",
			"player.testing": "Voice preview",
			"player.reading": "Reading",
			"player.badAudio": "Playback failed. Try reading again.",
			"player.empty": "No audio to play.",
			"player.again": "Replay",
			"player.resume": "Resume",
			"player.fullFailure": "Could not generate the full recording. Try again later.",
			"player.engine": "Check the models and connection in Speech Settings and try the current voice again.",
			"player.choose": "Read selection",
			"player.opening": "Fetching sample",
			"player.gsv": "Preparing voice",
			"player.previewNote": "Preparing GSV audio. Loading models can take a while. Stop at any time.",
			"player.sourceNote": "Fetching and verifying the recording. Press Stop to cancel.",
			"quick.listen": "Edge needs internet access. Test your speakers with the bundled clip.",
			"quick.sample": "Offline sample · Xiaoxiao",
			"quick.local": "The local engine starts on demand. Loading models may take a moment.",
			"quick.noPreset": "Open Voices to install a preset or add a recording you have permission to use.",
			"tab.voice": "Voices",
			"tab.engine": "Engines",
			"extras": "Extras",
			"companionOpen": "Live companion",
			"companionSummary": "Try Xijing with simulated chat and an OBS browser source.",
			"guide": "Quick guide",
			"guide.voice": "Use the speaker button or select text to listen. To hear replies as they arrive, enable both automatic and live reading under Read aloud, then save.",
			"guide.engine": "Listen to original samples under Voices. To synthesize locally, check and install GSV under Engines, then test a preset.",
			"guide.book": "Open the narration studio under Extras to paste dialogue or import a book and assign voices.",
			"market.search": "Search voices, languages or authors",
			"market.empty": "No matching voices",
			"market.caution": "Samples are original recordings. After installation, compare synthesized voices on the same line.",
			"market.clean": "Save or discard changes to presets and the install folder first.",
			"market.only": "Installed only",
			"market.local": "Switch to local GSV",
			"title.engine": "Speech provider",
			"title.voice": "My voices",
			"title.play": "Reading preferences",
			"title.local": "Service and models",
			"title.hint": "Provider changes apply immediately",
			"cardDesc": "Adjust TTS voices and auto-read; changes apply instantly.",
			"cardLoadFailed": "Failed to load voice settings",
			"cardLoading": "Loading voice settings…",
			"cardUnavailable": "Voice settings unavailable: this host does not provide a settings service.",
			"field.addressError": "Enter an HTTP or HTTPS URL without credentials, query, or fragment.",
			"field.apiUrl": "API URL",
			"field.apiUrlHint": "GSV-TTS-Lite service URL",
			"field.defaultVoice": "Default voice",
			"field.cloudVoice": "Cloud voice",
			"currentVoice": "Current voice",
			"field.defaultVoiceHint": "Empty uses the first voice",
			"mode.title": "TTS Mode",
			"mode.quick": "Edge",
			"mode.pro": "Local GSV",
			"mode.badgeCloud": "🌐 Cloud",
			"mode.badgeLocal": "🖥️ Local·Offline",
			"mode.quickDesc": "Microsoft Edge cloud voices, zero setup, requires network",
			"mode.proDesc": "Local GSV-TTS-Lite: offline / private / voice cloning",
			"mode.official": "DeepSeek",
			"mode.badgeOfficial": "🌐 Official·Billed",
			"mode.officialDesc": "DeepSeek official TTS (Stella/Tide), reuses your API key, billed per character",
			"field.apiKey": "DeepSeek API Key",
			"field.apiKeyHint": "Leave empty to reuse a Harness credential or supported account sign-in",
			"field.apiKeyReuse": "Reuses the DEEPSEEK_API_KEY already configured in the Harness (the one saved in model settings); no key needed here",
			"field.apiKeyRef": "Credential name",
			"field.customNarrationConcurrency": "Narration requests per chapter",
			"field.apiKeyRefHint": "Defaults to DEEPSEEK_API_KEY; leave empty to skip the Harness credential service",
			"mode.healthOk": "Cloud channel healthy",
			"mode.healthDown": "Cloud channel temporarily unavailable",
			"mode.healthBusy": "Cloud channel is congested; switch to the unlimited local engine",
			"mode.switchPro": "✨ Unlimited local + cloneable voices → switch with one click",
			"mode.marketGsvOnly": "Samples and installs keep your current voice. Synthesis requires GSV.",
			"voice.default": "(follow default)",
			"field.autoPlay": "Auto-read assistant replies",
			"field.interruptOnNew": "New replies interrupt current read",
			"field.interruptOnNewHint": "When off, the next reply waits for the current one to finish.",
			"field.lexicon": "Pronunciation lexicon",
			"field.lexiconHint": "# One  from=reading  per line, e.g.`nDSH=DeepSeek`nGSV=G S V",
			"field.lexiconDesc": "Applies to every mode; ASCII matching ignores case, longest match wins, single pass",
			"field.timeout": "Timeout (ms)",
			"field.installDir": "Engine install directory",
			"field.voices": "Voices",
			"voice.name": "Name",
			"voice.speaker": "Speaker audio path",
			"voice.prompt": "Prompt audio path",
			"voice.promptText": "Prompt text",
			"voice.add": "Add voice",
			"voice.remove": "Remove",
			"voice.preview": "Preview",
			"voice.previewAll": "Preview all (loop)",
			"voice.previewAllSeq": "Preview all",
			"voice.audition": "GSV test line",
			"voice.example": "Leave blank for a greeting in the voice’s language",
			"voice.once": "Sent only to the configured GSV endpoint for this test. The text is not saved in settings.",
			"voice.resetLine": "Default",
			"voice.mood": "Expression",
			"voice.poly": "Mandarin readings",
			"voice.short": "Short answer",
			"voice.previewing": "Previewing…",
			"voice.advanced": "Advanced",
			"voice.registryEditable": "Market-installed voices are editable; reinstalling the same voice overwrites your changes",
			"voice.advancedHide": "Hide advanced",
			"voice.mixTitle": "Multi-speaker mix (optional)",
			"voice.mixDesc": "One reference-audio path=weight per line; overrides the reference audio above and normalizes the weights.",
			"voice.mixHint": "Lines that cannot be parsed are ignored; mixing very different voices may distort.",
			"voice.mixPlaceholder": "D:/voices/a.wav=0.7\nD:/voices/b.wav=0.3",
			"voice.noiseTitle": "Decoder noise scale (noiseScale)",
			"voice.noiseDesc": "0–2; empty uses the engine default. Lower is steadier, higher adds variation.",
			"voice.noiseDefault": "engine default",
			"voice.noiseReset": "Reset",
			"market.title": "Voice Market",
			"market.sample": "Sample",
			"market.render": "Test with GSV",
			"market.use": "Use for reading",
			"market.useLocal": "Switch to GSV and use",
			"market.using": "Selected",
			"market.confirmSampleTitle": "Play this original recording?",
			"market.sampleInfo": "This downloads a temporary copy without installing the voice.",
			"market.confirmSample": "Play sample",
			"market.busy": "Working…",
			"market.more": "Show more",
			"market.cn-changhenge-female": "Mandarin · Poetry",
			"market.en-hebang": "English · Conversation",
			"market.cn-yujie": "Mandarin · Soft speech",
			"market.voice-5cadda94": "Mandarin · Character dialogue",
			"market.renamed": "Saved as",
			"market.unavailable": "Sync failed. Loaded voices are still available.",
			"market.reselect": "This is the current reading voice. Removing it clears the selection.",
			"market.saved": "Installed. Test with GSV or use the voice for reading.",
			"market.removed": "Voice removed",
			"market.origin": "Recording source",
			"market.website": "Community site",
			"market.load": "Load market",
			"market.loading": "Loading…",
			"market.refresh": "Sync catalog",
			"market.sourceBundled": "Built-in catalog",
			"market.sourceRemote": "Community catalog merged",
			"market.trusted": "Pre-approved",
			"market.untrusted": "Check license",
			"market.installed": "Installed",
			"market.install": "Install",
			"market.uninstall": "Uninstall",
			"market.registryTag": "Market",
			"market.confirmInstallTitle": "Install third-party voice?",
			"market.confirm": "Confirm install",
			"market.cancel": "Cancel",
			"market.confirmRemoveTitle": "Uninstall voice?",
			"market.confirmRemoveBody": "Also delete the local audio files?",
			"market.removeDelete": "Delete files",
			"market.removeKeep": "Keep files",
			"save": "Save",
			"saving": "Saving…",
			"saveRejected": "Some settings were rejected by the host; check the values and try again.",
			"discard": "Discard",
			"readOnly": "Settings are read-only in this deployment.",
			"unsaved": "Unsaved",
			"engineNav": "Voice Settings",
			"engineTitle": "Speech Engine (GSV-TTS-Lite)",
			"narrationOpen": "Narration studio",
			"narrationSummary": "Narrate text, cast dialogue or create an audiobook",
			"engineDesc": "Choose how the engine starts. Always-on loads the models before you start reading.",
			"engineOn": "Start engine",
			"engineOff": "Stop engine",
			"engineRunning": "Running",
			"engineStopped": "Stopped",
			"engineStarting": "Starting… (model loading takes a while)",
			"engineDevice": "Inference device",
			"engineCudaMissing": "The installed PyTorch build has no CUDA runtime",
			"engineCudaUnavailable": "The installed CUDA runtime is unavailable",
			"engineTrialPassed": "Trial synthesis passed",
			"engineTrialPending": "Awaiting trial synthesis",
			"engineTrialFailed": "Trial synthesis failed",
			"engineModelsMissing": "Missing models",
			"engineStopping": "Stopping…",
			"engineMode.title": "Engine startup",
			"engineMode.always": "Always on (performance)",
			"engineMode.alwaysDesc": "Starts and pre-warms with the plugin; first audio is faster. Holds ~0.9 GB VRAM + 0.5 GB RAM.",
			"engineMode.eco": "Eco (resources first)",
			"engineMode.ecoDesc": "Start manually, or let a novel start the local engine when it needs new speech. Stop it here when finished.",
			"engineMode.saveFailed": "Could not change the startup mode; please retry",
			"helpTitle": "Help"
		};

		// ─── 全局朗读播放器单例 ───
		// 任意时刻最多一个朗读队列在播；start 新队列即打断旧队列（barge-in）。
		// 暂停/继续作用于整个队列：记录当前段 + 段内时间，恢复后从原处续播。
		let activeSpeak = null; // 进行中的流式朗读请求（AbortController）
		const petIds = ["xijing","dafeiyu","dragon","claude","gemini"];
		const playbackPrefs = { speed:1, volume:1, follow:false, pet:true, petPosition:null, character:"xijing",
			petScale:100, petResident:true, petPointer:true, petMotion:"system", bubbles:true, petFont:15, petTheme:"auto" };
		let companionDismissed = false;
		try {
			const stored = JSON.parse(localStorage.getItem("dsh-gsv-tts:player") || "{}");
			if ([0.75, 1, 1.25, 1.5, 1.75, 2].includes(stored.speed)) playbackPrefs.speed = stored.speed;
			if (Number.isFinite(stored.volume) && stored.volume >= 0 && stored.volume <= 1) playbackPrefs.volume = stored.volume;
			playbackPrefs.follow = stored.follow === true;
			playbackPrefs.pet = stored.pet !== false;
			if (petIds.includes(stored.character)) playbackPrefs.character = stored.character;
			for (const key of ["petResident","petPointer","bubbles"]) playbackPrefs[key] = stored[key] !== false;
			if (Number.isFinite(stored.petScale)) playbackPrefs.petScale = Math.max(60,Math.min(160,stored.petScale));
			if ([14,15,16].includes(stored.petFont)) playbackPrefs.petFont = stored.petFont;
			if (stored.petTheme === "plain") playbackPrefs.petTheme = "plain";
			if (["full","reduce"].includes(stored.petMotion)) playbackPrefs.petMotion = stored.petMotion;
			const pos = stored.petPosition;
			if (pos && [pos.x, pos.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) {
				playbackPrefs.petPosition = { x:pos.x, y:pos.y };
			}
		} catch { /* 浏览器禁止或尚无本地存储 */ }
		const acceptSpeech = () => playbackPrefs.follow ? "application/x-ndjson" : "audio/wav, application/x-ndjson;q=0.9";
		function applyPlaybackPrefs(audio) {
			if (!audio) return;
			audio.playbackRate = playbackPrefs.speed;
			audio.volume = playbackPrefs.volume;
			audio.preservesPitch = true;
		}
		// The desktop shell is served from dsh-app://app. Audio URLs built by the
		// plugin carry the host's absolute http origin and are rejected there by
		// CSP/session-cookie isolation; use the authenticated same-origin path.
		function localAudioUrl(url) {
			if (typeof url !== "string" || typeof location === "undefined" || location.protocol !== "dsh-app:") return url;
			try {
				const parsed = new URL(url, location.href);
				if ((parsed.protocol === "http:" || parsed.protocol === "https:")
					&& parsed.pathname.startsWith("/api/dsh-gsv-tts/")) {
					return parsed.pathname + parsed.search + parsed.hash;
				}
			} catch { /* keep the original URL */ }
			return url;
		}
		// Electron may report Infinity for completed clips served over dsh-app.
		// Prefer media metadata, then the measured duration of the saved clip.
		function clipDuration(audio, segment) {
			if (!audio) return 0;
			if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
			return !segment?.live && Number.isFinite(segment?.duration) && segment.duration > 0 ? segment.duration : 0;
		}
		function updatePlaybackPref(field, value) {
			playbackPrefs[field] = value;
			if (field === "speed" || field === "volume") applyPlaybackPrefs(player.audio);
			try { localStorage.setItem("dsh-gsv-tts:player", JSON.stringify(playbackPrefs)); } catch {}
		}
		let firstAudioProbe = null;
		let lastCaptions = [];
		function microphoneActive() {
			return typeof document !== "undefined" && Boolean(document.querySelector(
				'[data-voice-activity="requesting"], [data-voice-activity="recording"], [data-voice-activity="transcribing"]'
			));
		}
		let playerLocale;
		function playerText(id) {
			const key = "player." + id;
			const localized = playerLocale?.(key);
			return (localized && localized !== key ? localized : zh[key]) || key;
		}
		const player = {
			state: "idle", // idle | loading | playing | paused
			key: null,     // 当前队列标识：`${sessionId}:${messageId}` 或 `autoplay:${seq}`
			queue: [],
			// 待播队列：不打断时（interruptOnNew=false）新回复排队，当前队列自然播完自动补读
			backlog: [],
			index: 0,
			audio: null,
			error: null,
			onInterrupt: null,
			preloaded: null,
			audible: false,
			streamingKey: null, // 流式朗读中：队列暂时播空时保持 loading，等下一段到达
			waitingForSegment: false,
			buffering: false,
			listeners: new Set(),
			_tick: 0,
			subscribe(fn) {
				player.listeners.add(fn);
				return () => player.listeners.delete(fn);
			},
			getSnapshot() {
				return player._tick;
			},
			_emit(completed = false) {
				player._tick += 1;
				for (const fn of player.listeners) {
					try { fn(player, completed); } catch { /* 忽略订阅者异常 */ }
				}
			},
			_stopAudio() {
				player.buffering = false;
				if (player.audio) {
					const a = player.audio;
					player.audio = null;
					a.pause();
					try { if (a.removeAttribute) a.removeAttribute("src"); else a.src = ""; a.load(); } catch { /* 忽略 */ }
				}
			},
			_clearPreload() {
				const next = player.preloaded;
				player.preloaded = null;
				if (next) {
					try { next.audio.removeAttribute("src"); next.audio.load(); } catch {}
				}
			},
			_preloadNext() {
				// A GSV stream ticket is single-use. Retain the exact Audio element
				// that opened it. Keep just one pending sentence after playback begins.
				const segment = player.queue[player.index + 1];
				if (!player.audible || player.state !== "playing" || !segment?.url || (segment.live && !segment.preloadLive)
					|| player.preloaded?.segment === segment) return;
				player._clearPreload();
				const audio = new Audio(localAudioUrl(segment.url));
				audio.preload = "auto";
				player.preloaded = { segment, audio };
			},
			stop(failure = null, completed = false) {
				const interrupt = player.onInterrupt;
				player.onInterrupt = null;
				interrupt?.();
				player._clearPreload();
				player.audible = false;
				player.streamingKey = null;
					player.waitingForSegment = false;
					player._stopAudio();
					player.state = "idle";
					player.key = null;
					player.queue = [];
					player.index = 0;
					player.error = failure;
					player.backlog = [];
					player.loop = false;
					player._emit(completed);
				},
			prepare(key) {
				player.stop();
				companionDismissed = false;
				player.key = key;
				player.state = "loading";
				player._emit();
			},
			play(key, segments, opts) {
					// 打断式播放（barge-in）：停止当前并清空待播队列
					player.stop();
					player._start(key, segments, opts);
				},
				// 排队式播放：空闲则直接播；正在播则进入待播队列，当前队列播完自动补读
				enqueue(key, segments, opts) {
					const list = segments || [];
					if (list.length === 0) {
						player.error = "empty";
						player._emit();
						return;
					}
					if (player.state === "idle") {
						player._start(key, list, opts);
					} else {
						player.backlog.push({ key, segments: list, opts });
					}
					player._emit();
				},
				// 流式朗读：标记当前 key 为流式，队列暂时播空时不结束播放。
				beginStream(key) {
					player.streamingKey = key;
				},
				// 流式追加：同一 key 的后继分段接到队列尾部；若当前已播空则立刻续播。
				push(key, segments) {
					const list = segments || [];
					if (list.length === 0) return;
					if (player.key === key || player.streamingKey === key) {
						const startAt = player.queue.length;
						player.queue.push(...list);
					player._preloadNext();
						if (player.state === "loading" && startAt === player.index + 1) {
							player._playIndex(startAt);
						} else {
							player._emit();
						}
						return;
					}
					player.enqueue(key, list);
				},
				endStream(key) {
					if (player.streamingKey === key) {
						player.streamingKey = null;
						if (player.waitingForSegment) player._finish();
					}
				},
				_start(key, segments, opts) {
					const list = segments || [];
					if (list.length === 0) {
						player.error = "empty";
						player._emit();
						return;
					}
					companionDismissed = false;
					player.key = key;
					player.queue = list.slice();
					player.index = 0;
					player.error = null;
					player.loop = !!(opts && opts.loop); // 循环播放（全部试听用）
					player.state = "loading";
					player._emit();
					player._playIndex(0);
				},
				// 队列自然播完：循环则从头再来；否则有待播则继续补读，再否则回到 idle
				_finish() {
					// 流式朗读还没收到 done：保持 loading，等下一段 push 到达后续播
					if (player.streamingKey && player.streamingKey === player.key) {
						player.waitingForSegment = true;
						player.state = "loading";
						player._emit();
						return;
					}
					if (player.loop && player.queue.length > 0) {
						player._playIndex(0);
					} else if (player.backlog.length) {
						const next = player.backlog.shift();
						player._start(next.key, next.segments, next.opts);
					} else {
						lastCaptions = player.queue.filter(segment => segment.text && segment.duration);
					player.onInterrupt = null; // natural completion, later sentences are still welcome
						// Keep the error if the next segment failed while this one was playing.
						player.stop(player.error === "play-denied" ? null : player.error, true);
					}
				},
			_playIndex(i) {
				if (lifecycle?.signal.aborted || microphoneActive()) { player.stop(); return; }
					const seg = player.queue[i];
					if (!seg) {
						player._finish();
						return;
					}
				player.index = i;
				player.waitingForSegment = false;
				player.buffering = false;
				player.audible = false;
				const ready = player.preloaded;
				if (ready?.segment === seg && seg.preloadLive && ready.audio.error) {
					player.stop();
					player.error = playerText("engine");
					player._emit();
					return;
				}
				const reuse = ready?.segment === seg && !ready.audio.error;
				if (reuse) player.preloaded = null;
				else player._clearPreload();
				const audio = reuse ? ready.audio : new Audio(localAudioUrl(seg.url));
				player.audio = audio;
				applyPlaybackPrefs(audio);
				player.state = "playing";
				player._emit();
				audio.addEventListener("playing", () => {
					if (player.audio !== audio) return;
					player.audible = true;
					player._preloadNext();
					player.buffering = false;
					player._emit();
					const probe = firstAudioProbe;
					if (!probe || probe.key !== player.key) return;
					firstAudioProbe = null;
					pluginFetch("api/dsh-gsv-tts/metrics", { method: "POST", headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ provider: probe.provider, firstAudioMs: performance.now() - probe.startedAt }) }).catch(() => {});
				});
				if (seg.live) audio.addEventListener("waiting", () => {
					if (player.audio !== audio || player.state !== "playing" || player.buffering) return;
					player.buffering = true;
					player._emit();
				});
				audio.addEventListener("ended", () => {
					if (player.audio !== audio) return;
					player._playIndex(i + 1);
				});
				audio.addEventListener("error", () => {
					if (player.audio !== audio) return;
					player.stop();
					player.error = seg.live && seg.provider === "gsv" ? playerText("engine") : "audio-error";
					player._emit();
				});
				audio.addEventListener("timeupdate", () => {
					if (player.audio === audio) player._emit();
				});
				audio.addEventListener("pause", () => {
					if (player.audio === audio && player.state === "playing" && !audio.ended) {
						player.buffering = false;
						player.state = "paused";
						player._emit();
					}
				});
				audio.addEventListener("play", () => {
					if (player.audio === audio) {
						player.state = "playing";
						player._emit();
					}
				});
				audio.play().catch(() => {
					if (player.audio !== audio) return;
					player.buffering = false;
					player.state = "paused";
					player.error = "play-denied";
					player._emit();
				});
			},
			pause() {
				if (player.audio && player.state === "playing") {
					player.audio.pause();
					player.buffering = false;
					player.state = "paused";
					player._emit();
				}
			},
			resume() {
				if (player.audio && player.state === "paused") {
					player.state = "playing";
					player._emit();
					player.audio.play().catch(() => {
						player.state = "paused";
						player._emit();
					});
				}
			},
			isActive(key) {
				return (player.state === "playing" || player.state === "paused" || player.state === "loading") && player.key === key;
			},
			progress() {
				const cur0 = player.audio;
				if (cur0 && !isFinite(cur0.duration) && !clipDuration(cur0, player.queue[player.index])) {
					// 流式 WAV：总长未知，只报已播时间
					return { elapsed: cur0.currentTime || 0, total: 0, index: player.index, count: player.queue.length, live: true };
				}
				let elapsed = 0;
				for (let i = 0; i < player.index; i++) elapsed += player.queue[i]?.duration || 0;
				let total = 0;
				for (const s of player.queue) total += s.duration || 0;
				const cur = player.audio;
				if (cur) {
					const d = clipDuration(cur, player.queue[player.index]);
					if (player.index < player.queue.length) {
						elapsed += Math.min(cur.currentTime || 0, d);
						total = total - (player.queue[player.index]?.duration || 0) + d;
					}
				}
				return { elapsed, total, index: player.index, count: player.queue.length };
			}
		};

		// A batch preview shares the player queue. Don't send more requests
		// while paused or once the next clip has already been prepared.
		function waitForPreviewSlot(signal) {
			signal.throwIfAborted();
			return new Promise((resolve, reject) => {
				const cleanup = () => {
					unsubscribe();
					signal.removeEventListener("abort", abort);
				};
				const abort = () => { cleanup(); reject(signal.reason); };
				const check = () => {
					if (player.waitingForSegment || (player.audible && player.state === "playing"
						&& player.index === player.queue.length - 1)) {
						cleanup();
						resolve();
					}
				};
				const unsubscribe = player.subscribe(check);
				signal.addEventListener("abort", abort, { once:true });
				check();
			});
		}

		// 自动播放解锁：首次用户手势时触碰一次 AudioContext，规避浏览器自动播放策略
		function installAudioUnlock() {
			let context, timer;
			const removeListeners = () => {
				document.removeEventListener("pointerdown", unlock);
				document.removeEventListener("keydown", unlock);
			};
			const release = () => {
				clearTimeout(timer);
				if (context) { void context.close().catch(() => {}); context = null; }
			};
			const unlock = () => {
				removeListeners();
				try {
					const AC = window.AudioContext || window.webkitAudioContext;
					if (AC) {
						context = new AC();
						void context.resume().catch(() => {});
						timer = setTimeout(release, 50);
					}
				} catch { /* AudioContext unavailable */ }
			};
			document.addEventListener("pointerdown", unlock);
			document.addEventListener("keydown", unlock);
			return () => { removeListeners(); release(); };
		}

		function formatTime(sec) {
			if (!isFinite(sec) || sec < 0) sec = 0;
			const m = Math.floor(sec / 60);
			const s = Math.floor(sec % 60);
			return m + ":" + String(s).padStart(2, "0");
		}

		// 读取 NDJSON 流式朗读响应：每段到达即回调；首段 play、后续 push。
		async function readSpeakStream(resp, onSegment) {
			if (!resp.body) throw new Error("stream body missing");
			const reader = resp.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			let count = 0;
			let error = null;
			const handle = (line) => {
				const text = line.trim();
				if (!text) return;
				let msg;
				try { msg = JSON.parse(text); } catch { return; }
				if (msg.type === "segment" && msg.url) {
					count += 1;
					onSegment({ url: msg.url, duration: msg.duration || 0, text: msg.text, cues: msg.cues }, count === 1);
				} else if (msg.type === "error") {
					error = msg.message || "stream error";
				}
			};
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					const lines = buffer.split("\n");
					buffer = lines.pop();
					for (const line of lines) handle(line);
				}
				handle(buffer + decoder.decode());
				return { count, error };
			} finally {
				await reader.cancel().catch(() => {});
				reader.releaseLock();
			}
		}

		// 用户主动停止：先中断流式/整段请求，再清空播放队列。
		function stopPlayback() {
			firstAudioProbe = null;
			lastCaptions = [];
			fullMessage = "";
			if (activeSpeak) {
				activeSpeak.abort();
				activeSpeak = null;
			}
			if (fullAbort) {
				fullAbort.abort();
				fullAbort = null;
			}
			fullBusy = false;
			if (gsvPanel) gsvPanel.style.display = "none";
			player.stop();
		}

		// ─── 整段播放 / 下载面板 ───
		// 默认朗读仍是流式（首音快）；只有点「整段」或「下载」才生成完整文件。
		let gsvPanel = null;
		let panelStyle = null;
		let unsubscribePanel = null;
		let fullCtx = null;
		let fullAbort = null;
		let fullUrl = null;
		let fullBusy = false;

		let fullMessage = "";
		function ensurePanelStyles() {
			if (typeof document === "undefined" || panelStyle) return;
			const style = document.createElement("style");
			style.dataset.gsvPanel = "1";
			style.textContent = `
._gsv_panel {
	--edge:clamp(8px,3vw,20px);
	--bottom:max(var(--edge),env(safe-area-inset-bottom),var(--composer-gap,0px));
	display:none; position:fixed; z-index:2147483000;
	right:max(var(--edge),env(safe-area-inset-right),var(--pet-right,0px)); bottom:max(var(--bottom),var(--pet-bottom,0px));
	width:min(372px,calc(100vw - var(--edge)*2 - env(safe-area-inset-left) - env(safe-area-inset-right)));
	max-height:calc(100dvh - var(--edge) - var(--bottom) - env(safe-area-inset-top)); overflow:auto; overscroll-behavior:contain;
	background:var(--card); color:var(--ink); border:1px solid var(--line); border-radius:19px; padding:10px 15px;
	box-shadow:var(--panel-shadow); font-weight:500; text-align:left;
	font-family:inherit; font-size:13px; line-height:1.5;
}
._gsv_panel, ._gsv_panel * {box-sizing:border-box}
._gsv_panel [hidden] {display:none!important}
._gsv_panel :is(button,select,input) {margin:0; padding:0; border:0; color:inherit; background:none; cursor:pointer; font:inherit}
._gsv_panel :is(button,select,input):focus-visible {outline:2px solid var(--accent); outline-offset:2px}
._gsv_panel :disabled {opacity:.38; cursor:default}
._gsv_panel :is(button,select) {display:inline-flex; flex:none; align-items:center; justify-content:center; gap:5px; padding:0 7px; white-space:nowrap; min-width:31px; height:32px; border-radius:9px}
._gsv_panel button:not(:disabled):hover {background:var(--soft); color:var(--accent)}
._gsv_panel button:not(:disabled):active {transform:scale(.96)}
._gsv_panel svg {flex:none; pointer-events:none}
._gsv_panel_row {display:flex; align-items:center; gap:3px}
._gsv_panel_header {margin-right:-5px}
._gsv_panel_header button {color:var(--muted)}
._gsv_panel_header ._gsv_wave {display:flex; color:var(--accent); background:var(--tint); border-radius:9px; padding:5px; margin-right:5px}
._gsv_panel_state {font-weight:650; white-space:nowrap; text-overflow:ellipsis; overflow:hidden}
._gsv_panel_count, ._gsv_panel_time {font-size:12px; font-variant-numeric:tabular-nums; color:var(--muted); white-space:nowrap; margin-left:4px}
._gsv_panel_time {margin-left:auto; padding:0 4px}
._gsv_caption {position:relative; max-height:6em; overflow:auto; scrollbar-width:thin; overflow-wrap:anywhere; text-wrap:balance; margin:8px 0 2px; padding:8px 11px; border-radius:10px; background:var(--soft); color:var(--ink); line-height:1.6; font-size:14px; user-select:text}
._gsv_caption mark {background:var(--tint); color:var(--accent); border-radius:3px; box-shadow:inset 0 -1px var(--accent)}
._gsv_panel_error {margin:6px 0; color:var(--alert); overflow-wrap:anywhere; font-size:12px}
._gsv_panel input[type="range"] {min-width:0; height:24px; width:100%; display:block; accent-color:var(--accent)}
@supports selector(input::-webkit-slider-thumb) {
	._gsv_panel input[type="range"] {appearance:none}
	._gsv_panel input::-webkit-slider-runnable-track {height:4px; background:linear-gradient(to right,var(--accent) var(--fill,0%),var(--line) var(--fill,0%)); border-radius:4px}
	._gsv_panel input::-webkit-slider-thumb {appearance:none; background:var(--accent); width:12px; height:12px; border-radius:50%; margin-top:-4px}
}
._gsv_transport {padding:1px 0 4px; gap:4px}
._gsv_panel ._gsv_toggle {height:40px; width:40px; padding:0; border-radius:50%; background:var(--accent); color:var(--on-accent)}
._gsv_panel ._gsv_toggle:not(:disabled):hover {color:var(--on-accent); background:var(--accent); filter:brightness(1.1)}
._gsv_panel ._gsv_transport select {margin-left:auto; width:68px; background:var(--soft); padding:0 5px; font-variant-numeric:tabular-nums}
._gsv_panel ._gsv_transport select option {background:var(--card); color:var(--ink)}
._gsv_transport input {max-width:76px; flex:1 1 76px}
._gsv_secondary {border-top:1px solid var(--line); padding-top:7px; margin-top:6px; justify-content:space-between; color:var(--muted); font-size:12px}
._gsv_secondary button[aria-pressed="true"], ._gsv_secondary button[aria-pressed="true"]:hover {color:var(--accent); background:var(--tint)}
._gsv_panel:not([data-compact="yes"]) ._gsv_mini, ._gsv_panel[data-compact="yes"] :is(._gsv_wave,._gsv_caption,._gsv_transport,._gsv_secondary) {display:none}
._gsv_panel[data-compact="yes"] {width:min(312px,calc(100vw - var(--edge)*2)); border-radius:16px; padding:9px 12px 4px}
._gsv_panel ._gsv_mini {width:32px; height:32px; margin-right:5px}
/* Xijing is the compact player. Keep its transparent area separate from the controls. */
._gsv_panel:not([data-pet=yes]) ._gsv_pet,
._gsv_panel[data-pet=yes] ._gsv_wave {display:none}
._gsv_panel[data-pet=yes] ._gsv_pet {
	position:relative; width:44px; height:44px; padding:0; touch-action:none; user-select:none;
	cursor:grab; background:none; border:0; border-radius:50%; -webkit-app-region:no-drag;
}
._gsv_panel[data-pet=yes] button._gsv_pet:hover {background:none}
._gsv_panel[data-pet=yes] ._gsv_pet:active {cursor:grabbing; transform:none}
._gsv_pet :is(img,canvas) {position:absolute; width:128%; max-width:none; height:auto; pointer-events:none; user-select:none; -webkit-user-drag:none}
._gsv_panel[data-pet=yes][data-compact=yes] {
	--size:clamp(64px,min(var(--pet-size,120px),50vw),max(64px,100dvh - var(--bottom) - 84px - env(safe-area-inset-top)));
	width:max(148px,var(--size)); max-width:calc(100vw - 16px); padding:0; overflow:visible;
	background:transparent; box-shadow:none; border:0; pointer-events:none;
}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_panel_header {
	display:grid; grid-template-columns:34px minmax(0,1fr) 32px; grid-template-rows:var(--size) 20px 18px;
	column-gap:3px; row-gap:0; margin:0; padding:0 6px 6px; position:relative; isolation:isolate;
}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_panel_header::before {
	content:""; position:absolute; inset:auto 0 0; height:50px; border-radius:25px;
	box-sizing:border-box; border:1px solid var(--line); background:var(--card); box-shadow:var(--panel-shadow); z-index:-1;
}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_pet {
	grid-area:1/1/2/4; justify-self:center; pointer-events:auto;
	width:var(--size); height:var(--size); transform:translateY(-6px);
}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_pet :is(img,canvas) {filter:drop-shadow(0 3px 4px #0d347529)}
._gsv_panel[data-pet=yes][data-compact=yes] :is(._gsv_range,._gsv_panel_count,[data-icon=expand] svg) {display:none}
._gsv_panel[data-pet=yes][data-compact=yes][data-idle=yes] :is(._gsv_mini,._gsv_panel_time,._gsv_panel_count) {display:none}
/* Leave the card grid unobstructed when the dialog fills the DSH window.
   The in-tab preview stays visible. Playback still gets its own controls. */
@media(max-width:1280px) {
  body:has(._gs_pets) ._gsv_panel[data-pet=yes][data-compact=yes][data-idle=yes] {display:none!important}
}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_mini {grid-area:2/1/4/2; width:34px; height:34px; margin:0; pointer-events:auto}
._gsv_panel[data-pet=yes][data-compact=yes] [data-icon=close] {grid-area:2/3/4/4; border-radius:50%; pointer-events:auto}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_panel_state {grid-area:2/2; font-size:12px; text-align:center; color:var(--ink)}
._gsv_panel[data-pet=yes][data-compact=yes] ._gsv_panel_time {grid-area:3/2; margin:0; padding:0; font-size:10px; text-align:center; overflow:hidden; text-overflow:ellipsis}
._gsv_panel[data-pet=yes][data-compact=yes] [data-icon=expand] {
	position:absolute; bottom:0; left:42px; right:40px; height:50px; pointer-events:auto; cursor:pointer; background:none;
}
@media (max-width:375px) {
	._gsv_panel {padding-inline:10px}
	._gsv_panel_row {gap:1px}
	._gsv_panel button {padding-inline:5px}
	._gsv_panel_time {font-size:11px}
}
@media (max-width:319px) {
	._gsv_panel_count,._gsv_secondary button:not(:first-child) svg {display:none}
	._gsv_transport,._gsv_secondary {flex-wrap:wrap}
}
@media (pointer:coarse) {
	._gsv_panel :is(button,select) {min-height:36px}
	._gsv_panel input[type="range"] {height:30px}
}`;
			document.head.appendChild(style);
			panelStyle = style;
		}

		const playerIcons = {
			stop: "M6 6h12v12H6z",
			wave: "M2 10v4m5-8v12M12 2v20m5-15v10m5-7v4",
			play: "M6 4.4Q6 3.2 7.1 3.9L20 11.3Q21 12 20 12.7L7.1 20.1Q6 20.8 6 19.6Z",
			pause: "M6 4h4v16H6zM14 4h4v16h-4z",
			repeat: "M3 11a9 9 0 1 1 2 7M3 5v6h6",
			previous: "M5 5v14M19 5 9 12l10 7z",
			next: "M19 5v14M5 5l10 7-10 7z",
			close: "M6 6 18 18M6 18 18 6",
			collapse: "m6 9 6 6 6-6",
			expand: "m6 15 6-6 6 6",
			volume: "M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14",
			muted: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
			follow: "M3 5h18v14H3zM7 10h10M7 14h4m3 0h3",
			audio: "M3 4h12m-12 5h9m-9 5h6m-6 5h6M14 11l8 5-8 5z",
			download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
			subtitles: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4"
		};
		function playerIcon(el, icon, title) {
			if (el.dataset.icon === icon && el.title === title) return;
			if (title) {
				el.title = title;
				el.setAttribute("aria-label", title);
			}
			el.dataset.icon = icon;
			if (!document.createElementNS) return;
			const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
			const path = document.createElementNS(svg.namespaceURI, "path");
			const size = ["play", "pause", "repeat"].includes(icon) ? 19 : 17;
			for (const [attr, value] of Object.entries({ width:size, height:size, viewBox:"0 0 24 24",
				"stroke-width":1.9, "stroke-linecap":"round", "stroke-linejoin":"round", "aria-hidden":"true" })) {
				svg.setAttribute(attr, String(value));
			}
			const solid = icon === "play" || icon === "pause";
			path.setAttribute("fill", solid ? "currentColor" : "none");
			path.setAttribute("stroke", solid ? "none" : "currentColor");
			path.setAttribute("d", playerIcons[icon]);
			svg.appendChild(path);
			el.replaceChildren(svg);
		}

		// Leave the composer and send button accessible as the user types or resizes DSH.
		function trackComposer(panel) {
			let composer = null;
			let mode = "";
			const place = () => {
				const target = mode === "chat" ? document.querySelector("[data-composer-card]") : null;
				if (target !== composer) {
					if (composer) observer?.unobserve(composer);
					composer = target;
					if (composer) observer?.observe(composer);
				}
				const pos = panel.dataset.pet === "yes" && playbackPrefs.petPosition;
				const width = window.innerWidth;
				const height = window.innerHeight;
				const edge = Math.min(20, Math.max(8, width * .03));
				const top = pos ? Math.max(edge, parseFloat(window.getComputedStyle?.(panel).getPropertyValue("--dsh-frame-overlay-top")) || 0) : edge;
				const right = pos ? Math.min(width * pos.x, width - panel.offsetWidth - edge) : 0;
				panel.style.setProperty?.("--pet-right", Math.max(0, right) + "px");
				let gap = 0;
				if (composer) {
					const box = composer.getBoundingClientRect();
					const frame = panel.getBoundingClientRect();
					if (box.height && box.top >= 100 && box.top < height && box.bottom >= height * .5
						&& frame.left < box.right + 8 && frame.right > box.left - 8) {
						gap = Math.ceil(height - box.top + 10);
					}
				}
				panel.style.setProperty?.("--composer-gap", gap + "px");
				const bottom = pos ? Math.min(height * pos.y, height - panel.offsetHeight - top) : 0;
				panel.style.setProperty?.("--pet-bottom", Math.max(0, bottom) + "px");
				panel.gsvBubble?.place();
			};
			const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
			observer?.observe(panel);
			window.addEventListener("resize", place);
			panel.gsvPosition = next => {
				if (next === mode) return;
				if (next !== undefined) mode = next;
				place();
			};
			return () => {
				observer?.disconnect();
				window.removeEventListener("resize", place);
			};
		}

		// Page boundaries are independent of the audio queue. A line is measured
		// in the actual bubble font and a grapheme never straddles two pages.
		function petPages(segment, width, measure) {
			const original = segment.bubbleText || segment.text || "";
			const text = original.replace(/\s+/gu, " ").trim();
			if (!text) return [];
			const letters = typeof Intl.Segmenter === "function"
				? Array.from(new Intl.Segmenter(undefined, {granularity:"grapheme"}).segment(text), x=>x.segment)
				: Array.from(text);
			const end = /[，。！？、；：,.!?:;…]/u;
			const close = /[，。！？、；：,.!?:;…’”）】》)\]]/u;
			const word = /[\p{Script=Latin}\d_-]/u;
			const pages = [];
			let offset = 0, weight = 0, i = 0;
			while (i < letters.length) {
				const page = { lines:[], offset, weight };
				let remaining = 24;
				while (i < letters.length && remaining && page.lines.length < 2) {
					const limit = Math.min(i + remaining, letters.length);
					let j = i, cut = i, row = "", sentence = false;
					while (j < limit && measure(row + letters[j]) <= width) {
						row += letters[j++];
						if (end.test(letters[j-1]) || letters[j-1] === " ") cut = j;
						if (/[。！？!?]/u.test(letters[j-1]) && !close.test(letters[j] || "")) {
							sentence = true;
							break;
						}
					}
					if (!sentence && j < letters.length) {
						if (cut > i && cut-i >= (j-i)*.55) j = cut;
						else if (word.test(letters[j]) && word.test(letters[j-1] || "")) {
							let k = j;
							while (k > i && word.test(letters[k-1])) k--;
							if (k > i) j = k;
						}
						while (j > i+1 && close.test(letters[j])) j--;
					}
					j = Math.max(i+1,j);
					const line = letters.slice(i,j).join("").trim();
					if (line) page.lines.push(line);
					remaining -= j-i;
					for (; i < j; i++) {
						offset += letters[i].length;
						weight += word.test(letters[i]) ? .45 : letters[i] === " " ? .16 : 1;
					}
					if (sentence) break;
				}
				if (page.lines.length) pages.push(page);
			}
			// Locate the first spoken token on each page. Never treat a word
			// timestamp as a separate subtitle or discard unaligned punctuation.
			let cursor = 0, index = 1;
			for (const cue of segment.cues || []) {
				if (index >= pages.length) break;
				if (!cue.text || !Number.isFinite(cue.start)) continue;
				const at = text.indexOf(cue.text,cursor);
				if (at < 0) continue;
				cursor = at + cue.text.length;
				while (index < pages.length && pages[index].offset <= at) {
					if (at - pages[index].offset <= 2) pages[index].time = cue.start;
					index++;
				}
			}
			for (const page of pages) page.fraction = page.weight / weight;
			return pages;
		}

		function petPageAt(pages, duration, time) {
			let index = 0;
			for (let i=1; i<pages.length; i++) {
				const p = pages[i];
				// Streaming WAV has no final length until the last PCM chunk.
				const start = p.time ?? (duration ? duration*p.fraction : p.weight/4.4);
				if (time < start) break;
				index = i;
			}
			return pages[index];
		}

		function attachPetBubble(panel, face) {
			const bubble = document.createElement("div");
			bubble.className = "_gsv_bubble";
			bubble.hidden = true;
			bubble.setAttribute("aria-hidden","true");
			panel.appendChild(bubble);
			let segment, pages, signature, visible, lastTime, lastDuration, timer, measure;
			function hide() {
				clearTimeout(timer);
				timer = segment = visible = pages = undefined;
				bubble.hidden = true;
			}
			function position() {
				if (bubble.hidden) return;
				const box = face.getBoundingClientRect();
				const center = box.left + box.width/2;
				const w = bubble.offsetWidth, h = bubble.offsetHeight;
				const x = Math.max(8,Math.min(window.innerWidth-w-8,center-w/2));
				const top = Math.max(8,parseFloat(window.getComputedStyle?.(panel).getPropertyValue("--dsh-frame-overlay-top")) || 0);
				let y = box.top-h-12;
				const below = y < top;
				if (below) y = panel.getBoundingClientRect().bottom + 10;
				bubble.dataset.below = String(below);
				bubble.style.left = x + "px";
				bubble.style.top = Math.max(top,Math.min(y, window.innerHeight-h-8)) + "px";
				bubble.style.setProperty("--tip",Math.max(15,Math.min(w-15,center-x)) + "px");
			}
			function render() {
				if (!segment) return;
				const size = playbackPrefs.petFont;
				const width = Math.min(252,window.innerWidth-20);
				const key = [size,width,playbackPrefs.character,playbackPrefs.petTheme].join("/");
				if (signature !== key || !pages) {
					signature = key;
					bubble.dataset.theme = playbackPrefs.petTheme === "auto" ? playbackPrefs.character : "plain";
					bubble.style.fontSize = size + "px";
					measure ??= document.createElement("canvas").getContext?.("2d");
					if (!measure) return;
					measure.font = window.getComputedStyle(bubble).font || '600 '+size+'px "Microsoft YaHei", sans-serif';
					pages = petPages(segment, Math.max(size*2,width-34), str=>measure.measureText(str).width);
				}
				const next = petPageAt(pages,lastDuration,lastTime);
				if (!next || visible === next) return;
				visible = next;
				bubble.textContent = next.lines.join("\n");
				bubble.hidden = false;
				position();
			}
			function update(clip, time, duration, completed) {
				if (!playbackPrefs.bubbles || panel.dataset.pet !== "yes" || companionDismissed || player.error) return hide();
				if (completed && visible) {
					clearTimeout(timer);
					timer = setTimeout(hide,1000);
					return;
				}
				if (player.state === "idle" && timer) return;
				if (!player.audible || (!clip?.text && !clip?.bubbleText)) return hide();
				if (player.buffering || player.waitingForSegment) return hide();
				clearTimeout(timer);
				timer = undefined;
				if (segment !== clip) { segment = clip; pages = undefined; }
				lastTime = time;
				lastDuration = duration;
				render();
			}
			panel.gsvBubble = { update, hide, place() { render(); position(); } };
			return () => { hide(); bubble.remove(); };
		}

		// Load only the drawing module. Daily playback has no live session or OBS connection.
		function watchPetVisibility(element, current) {
			let visible = true;
			const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries=>{
				visible = entries[entries.length-1].isIntersecting;
				current()?.pause?.(!visible);
			});
			observer?.observe(element);
			return {
				sync() { if (!visible) current()?.pause?.(true); },
				dispose() { observer?.disconnect(); }
			};
		}
		function attachCompanion(panel, face, image, setCompact) {
			const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
			let failed = false;
			let pose = "";
			let drag = null;
			let moved = false;
			let pending;
			let desired = "";
			let puppet, canvas, slot, loading = false, attempted = false, disposed = false;
			const visibility = watchPetVisibility(face,()=>puppet);
			function display() {
				if (disposed) return;
				if (puppet) {
					canvas.hidden = !pose;
					puppet.pose(pose);
				} else if (pose) image.src = "/api/dsh-gsv-tts/xijing/" + pose + ".webp";
				else image.removeAttribute?.("src");
			}
			function render(next) {
				if (next === pose) return;
				pose = next;
				if (next && !attempted && typeof Path2D !== "undefined" && image.replaceWith) {
					loading = attempted = true;
					import("/api/dsh-gsv-tts/companion/rig.js").then(async ({ characterSlot }) => {
						if (disposed) return;
						canvas = document.createElement("canvas");
						canvas.width = canvas.height = 400;
						if (!canvas.getContext("2d")) return;
						slot = characterSlot(canvas, "/api/dsh-gsv-tts/xijing/", (next, character) => {
							if (!puppet) image.replaceWith(canvas);
							puppet = next;
							visibility.sync();
							puppet.reduce?.(playbackPrefs.petMotion === "reduce");
							panel.dataset.character = character;
							display();
						});
						await slot.select(playbackPrefs.character);
					}).catch(() => { /* Older DSH hosts may block module loading. Keep the WebP fallback. */ })
						.finally(() => { loading = false; display(); });
				}
				if (!loading) display();
			}
			function show(next) {
				if (desired === next) return;
				desired = next;
				clearTimeout(pending);
				// A short gap between consecutive clauses shouldn't restart the animation.
				if (pose === "sing" && next === "idle") pending = setTimeout(() => render("idle"), 220);
				else {
					render(next === "goodbye" ? "wave" : next);
					if (next === "goodbye") pending = setTimeout(() => updatePanel(), 1800);
					if (next === "wave") pending = setTimeout(() => render("idle"), 1800);
				}
			}
			function refresh() {
				const enabled = playbackPrefs.pet && (playbackPrefs.petMotion !== "system" || !reduced?.matches) && !failed;
				panel.style.setProperty?.("--pet-size",playbackPrefs.petScale * 1.2 + "px");
				if (!playbackPrefs.petPointer) { puppet?.point?.(0,0); puppet?.drag?.(""); }
				puppet?.reduce?.(playbackPrefs.petMotion === "reduce");
				if (enabled) companionDismissed = false;
				panel.dataset.pet = enabled ? "yes" : "no";
				if (enabled) void slot?.select(playbackPrefs.character);
				setCompact(enabled);
				if (!enabled) show("");
				updatePanel();
			}
			image.addEventListener("error", () => {
				if (!pose) return;
				failed = true;
				refresh();
			});
			reduced?.addEventListener("change", refresh);
			face.addEventListener("click", e => {
				if (e.detail && moved) { moved = false; return; }
				setCompact(panel.dataset.compact !== "yes");
			});
			function move(right, bottom, save) {
				const position = {
					x: Math.max(0, Math.min(1, right / window.innerWidth)),
					y: Math.max(0, Math.min(1, bottom / window.innerHeight)),
				};
				playbackPrefs.petPosition = position;
				if (save) updatePlaybackPref("petPosition", position);
				panel.gsvPosition();
			}
			face.addEventListener("pointerdown", e => {
				if (!e.isPrimary || e.button !== 0) return;
				const bounds = panel.getBoundingClientRect();
				moved = false;
				drag = { id:e.pointerId, x:e.clientX, lastX:e.clientX, y:e.clientY, right:window.innerWidth - bounds.right, bottom:window.innerHeight - bounds.bottom };
				face.setPointerCapture(e.pointerId);
			});
			face.addEventListener("pointermove", e => {
				if (playbackPrefs.petPointer && !drag && puppet?.point && pose === "idle") {
					const rect = face.getBoundingClientRect();
					puppet.point(e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2);
					return;
				}
				if (drag?.id !== e.pointerId) return;
				const dx = e.clientX - drag.x;
				const dy = e.clientY - drag.y;
				if (!moved && Math.hypot(dx, dy) < 5) return;
				moved = true;
				if (playbackPrefs.petPointer && Math.abs(e.clientX - drag.lastX) >= 4) {
					puppet?.drag?.(e.clientX > drag.lastX ? "right" : "left");
					drag.lastX = e.clientX;
				}
				move(drag.right - dx, drag.bottom - dy, false);
			});
			face.addEventListener("pointerleave", () => puppet?.point?.(0, 0));
			face.addEventListener("lostpointercapture", e => {
				if (drag?.id !== e.pointerId) return;
				drag = null;
				puppet?.drag?.("");
				puppet?.point?.(0, 0);
				if (moved) updatePlaybackPref("petPosition", playbackPrefs.petPosition);
			});
			face.addEventListener("keydown", e => {
				const delta = { ArrowLeft:[16,0], ArrowRight:[-16,0], ArrowUp:[0,16], ArrowDown:[0,-16] }[e.key];
				if (!delta && e.key !== "Home") return;
				e.preventDefault();
				e.stopPropagation();
				const bounds = panel.getBoundingClientRect();
				if (delta) move(window.innerWidth - bounds.right + delta[0], window.innerHeight - bounds.bottom + delta[1], true);
				else move(0, 0, true);
			});
			panel.gsvCompanion = { refresh, show };
			refresh();
			return () => {
				reduced?.removeEventListener("change", refresh);
				clearTimeout(pending);
				render("");
				disposed = true;
				visibility.dispose();
				slot?.dispose();
			};
		}

		function ensurePanel() {
			if (gsvPanel || typeof document === "undefined" || !document.body) return gsvPanel;
			ensurePanelStyles();
			const node = (tag, className) => {
				const element = document.createElement(tag);
				if (className) element.className = className;
				return element;
			};
			const button = (icon, title, action, label = "") => {
				const b = node("button");
				b.type = "button";
				playerIcon(b, icon, title);
				if (label) b.append(label);
				b.addEventListener("click", action);
				return b;
			};
			const el = node("div", "_gsv_panel");
			el.setAttribute("role", "region");
			el.setAttribute("aria-label", playerText("title"));
			const header = node("div", "_gsv_panel_row _gsv_panel_header");
			const wave = node("span", "_gsv_wave");
			playerIcon(wave, "wave");
			const status = node("span", "_gsv_panel_state");
			status.setAttribute("role", "status");
			const count = node("span", "_gsv_panel_count");
			const time = node("span", "_gsv_panel_time");
			const playPause = () => {
				if (player.state === "playing") player.pause();
				else if (player.state === "paused") player.resume();
				else if (player.state === "idle" && lastCaptions.length) {
					const segments = lastCaptions;
					lastCaptions = [];
					player.play("replay:" + Date.now(), segments);
				}
			};
			const mini = button("pause", playerText("pause"), playPause);
			mini.className = "_gsv_toggle _gsv_mini";
			const close = button("close", playerText("close"), () => {
				companionDismissed = true;
				stopPlayback();
			});
			const face = node("button", "_gsv_pet");
			face.type = "button";
			const image = node("img");
			image.alt = "";
			image.draggable = false;
			face.appendChild(image);
			const compact = button("collapse", playerText("less"), () => {
				setCompact(el.dataset.compact !== "yes");
				if (el.dataset.pet === "yes" && el.dataset.compact === "yes") face.focus({ preventScroll:true });
			});
			function setCompact(on) {
				if (on && el.dataset.pet === "yes" && ((player.error && player.state === "idle") || fullMessage)) on = false;
				el.dataset.compact = on ? "yes" : "no";
				const name = playerText(playbackPrefs.character === "xijing" ? "pet" : playbackPrefs.character);
				face.title = name + " · " + playerText(on ? "more" : "less") + " · " + playerText("movePet");
				face.setAttribute("aria-label", name + " · " + playerText(on ? "more" : "less"));
				face.setAttribute("aria-description", playerText("movePet"));
				face.setAttribute("aria-expanded", String(!on));
				el.gsvPosition?.();
				compact.setAttribute("aria-expanded", String(!on));
				playerIcon(compact, on ? "expand" : "collapse", on ? playerText("more") : playerText("less"));
			}
			setCompact(false);
			el.addEventListener("keydown", e => {
				if (e.key === "Escape" && el.dataset.compact !== "yes" && e.target !== speed) {
					e.stopPropagation();
					setCompact(true);
					(el.dataset.pet === "yes" ? face : compact).focus({ preventScroll:true });
				}
			});
			header.append(face, wave, mini, status, count, time, compact, close);
			const caption = node("div", "_gsv_caption");
			const error = node("div", "_gsv_panel_error");
			error.setAttribute("role", "alert");
			const range = node("input", "_gsv_range");
			range.type = "range";
			range.min = "0"; range.max = "0"; range.step = "0.1"; range.value = "0";
			range.setAttribute("aria-label", playerText("progress"));
			range.addEventListener("input", () => {
				const a = player.audio;
				const duration = clipDuration(a, player.queue[player.index]);
				if (!duration) return;
				const v = Math.max(0, Math.min(Number(range.value), duration - 0.05));
				try { a.currentTime = v; } catch { /* 浏览器尚未缓存该位置 */ }
				updatePanel();
			});
			const transport = node("div", "_gsv_panel_row _gsv_transport");
			const previous = button("previous", playerText("previous"), () => jumpSentence(-1));
			const toggle = button("pause", playerText("pause"), playPause);
			toggle.className = "_gsv_toggle";
			const next = button("next", playerText("next"), () => jumpSentence(1));
			const speed = node("select");
			speed.setAttribute("aria-label", playerText("rate"));
			speed.title = playerText("rate");
			for (const rate of [0.75, 1, 1.25, 1.5, 1.75, 2]) {
				const option = node("option");
				option.value = String(rate);
				option.textContent = rate + "×";
				speed.appendChild(option);
			}
			speed.value = String(playbackPrefs.speed);
			speed.addEventListener("change", () => updatePlaybackPref("speed", Number(speed.value)));
			const volume = node("input");
			volume.type = "range";
			volume.min = "0"; volume.max = "1"; volume.step = "0.05";
			volume.setAttribute("aria-label", playerText("volume"));
			let lastVolume = playbackPrefs.volume || 1;
			const mute = button("volume", playerText("mute"), () => setVolume(playbackPrefs.volume ? 0 : lastVolume));
			function setVolume(value) {
				if (value > 0) lastVolume = value;
				if (value !== playbackPrefs.volume) updatePlaybackPref("volume", value);
				volume.value = String(value);
				volume.title = Math.round(value * 100) + "%";
				volume.style.setProperty?.("--fill", volume.title);
				volume.setAttribute("aria-valuetext", volume.title);
				playerIcon(mute, value ? "volume" : "muted", value ? playerText("mute") : playerText("unmute"));
			}
			setVolume(playbackPrefs.volume);
			volume.addEventListener("input", () => setVolume(Number(volume.value)));
			transport.append(previous, toggle, next, speed, mute, volume);

			const actions = node("div", "_gsv_panel_row _gsv_secondary");
			const follow = button("follow", playerText("followHelp"), () => {
				updatePlaybackPref("follow", !playbackPrefs.follow);
				follow.setAttribute("aria-pressed", String(playbackPrefs.follow));
			}, playerText("follow"));
			follow.setAttribute("aria-label", playerText("follow"));
			follow.setAttribute("aria-pressed", String(playbackPrefs.follow));
			const full = button("audio", playerText("fullHelp"), () => { void loadFull(true); }, playerText("full"));
			const subtitles = button("subtitles", playerText("subtitles"), downloadSubtitles, "SRT");
			const dl = button("download", playerText("downloadHelp"), async () => {
				const context = fullCtx;
				if (!fullUrl) await loadFull(false);
				if (!fullUrl || fullCtx !== context) return;
				const a = document.createElement("a");
				a.href = localAudioUrl(fullUrl);
				a.download = downloadName(fullUrl);
				document.body.appendChild(a);
				a.click();
				a.remove();
			}, playerText("download"));
			actions.append(follow, full, subtitles, dl);
			el.append(header, caption, error, range, transport, actions);
			el.gsvControls = { status, compact, count, time, caption, error, range, previous, next, toggle, mini, actions, full, subtitles, dl };
			document.body.appendChild(el);
			gsvPanel = el;
			const stopTracking = trackComposer(el);
			el.gsvSetCompact = setCompact;
			const disposeBubble = attachPetBubble(el,face);
			const disposePet = attachCompanion(el, face, image, setCompact);
			const unsubscribe = player.subscribe(updatePanel);
			unsubscribePanel = () => { unsubscribe(); stopTracking(); disposePet(); disposeBubble(); };
			return el;
		}

		function updatePanel(_player, completed = false) {
			if (!gsvPanel) return;
			const idle = player.state === "idle";
			const finished = idle && lastCaptions.length > 0 && !player.error;
			// Streams without replayable segments get a single goodbye, never a stale replay button.
			const goodbye = completed && !finished && !player.error && !fullBusy && !fullMessage
				&& gsvPanel.dataset.pet === "yes" && gsvPanel.dataset.compact === "yes";
			const resident = playbackPrefs.petResident && gsvPanel.dataset.pet === "yes" && !companionDismissed;
			const active = !companionDismissed && (!idle || finished || goodbye || Boolean(player.error) || fullBusy || Boolean(fullMessage) || resident);
			const standby = idle && !finished && !goodbye && !player.error && !fullBusy && !fullMessage && resident;
			gsvPanel.dataset.idle = standby ? "yes" : "no";
			gsvPanel.style.display = active ? "block" : "none";
			if (!active) {
				gsvPanel.gsvCompanion.show("");
				gsvPanel.gsvBubble.hide();
				gsvPanel.gsvPosition("");
				globalThis.CSS?.highlights?.delete("dsh-gsv-sentence");
				return;
			}
			const { status, count, time, caption, error, range, previous, next, toggle, mini, actions, full, subtitles, dl } = gsvPanel.gsvControls;
			const a = player.audio;
			const dur = clipDuration(a, player.queue[player.index]);
			const cur = a ? (a.currentTime || 0) : 0;
			gsvPanel.gsvBubble.update(player.queue[player.index], cur, dur, completed);
			const paused = player.state === "paused";
			const preview = /^(preview|cloud|market):/.test(player.key || "");
			const preparing = player.key?.startsWith("market:") && !player.key.startsWith("market:test:")
				? "opening" : /^(market:test:|preview:(?!welcome))/.test(player.key || "") ? "gsv" : "preparing";
			const message = idle && player.error ? playerText("fail") : fullBusy ? playerText("generating") : finished || goodbye ? playerText("complete")
				: paused ? (player.error === "play-denied" ? playerText("denied") : playerText("paused"))
				: player.waitingForSegment ? playerText("wait") : player.buffering ? playerText("buffering")
				: player.state === "loading" || (!idle && !player.audible) ? playerText(preparing) : preview ? playerText("testing") : idle ? playerText(standby ? (playbackPrefs.character === "xijing" ? "petIdle" : playbackPrefs.character + "Idle") : "title") : playerText("reading");
			if (status.textContent !== message) {
				status.textContent = message;
				if (gsvPanel.dataset.compact === "yes") gsvPanel.gsvControls.compact.title = message + " · " + playerText("more");
			}
			const failure = idle && player.error ? ({ "audio-error":playerText("badAudio"), empty:playerText("empty") }[player.error] || player.error) : fullMessage;
			if (gsvPanel.dataset.pet === "yes") {
				if (failure && gsvPanel.dataset.compact === "yes") gsvPanel.gsvSetCompact(false);
				const singing = player.state === "playing" && player.audible && !player.buffering;
				gsvPanel.gsvCompanion.show(goodbye ? "goodbye" : finished ? "wave" : paused ? "sleep" : singing ? "sing" : "idle");
			}
			error.hidden = !failure;
			if (error.textContent !== failure) error.textContent = failure;
			const total = finished ? lastCaptions.length : player.queue.length;
			count.hidden = total < 2;
			count.textContent = (finished ? total : player.index + 1) + " / " + total;
			previous.disabled = !player.queue[player.index - 1]?.text;
			next.disabled = !player.queue[player.index + 1]?.text;
			subtitles.disabled = !lastCaptions.length && !player.queue.some(segment => segment.text && segment.duration);
			renderCaption(caption, player.queue[player.index], cur);
			range.max = String(dur);
			const canSeek = Number.isFinite(a?.duration) || a?.seekable?.length > 0;
			range.disabled = !dur || !canSeek || idle || player.waitingForSegment;
			if (!range.matches?.(":active")) range.value = String(Math.min(cur, dur));
			range.style.setProperty?.("--fill", (dur ? 100 * Number(range.value) / dur : finished ? 100 : 0) + "%");
			const stamp = finished ? formatTime(lastCaptions.reduce((sum, seg) => sum + seg.duration, 0))
				: formatTime(cur) + " / " + (dur ? formatTime(dur) : "--:--");
			if (!goodbye) time.textContent = stamp;
			time.title = time.textContent;
			range.setAttribute("aria-valuetext", stamp);
			for (const b of [toggle, mini]) {
				b.disabled = !finished && !paused && player.state !== "playing";
				if (goodbye) { playerIcon(b, "wave", playerText("complete")); continue; }
				playerIcon(b, finished ? "repeat" : paused ? "play" : "pause", finished ? playerText("again") : paused ? playerText("resume") : playerText("pause"));
			}
			actions.hidden = preview;
			// A preview loses its key on completion. Keep the same anchor while waving.
			if (!goodbye && !finished) gsvPanel.gsvPosition(preview ? "preview" : "chat");
			full.disabled = dl.disabled = fullBusy || !fullCtx;
		}

		function jumpSentence(direction) {
			const index = player.index + direction;
			if (index < 0 || index >= player.queue.length || !player.queue[index]?.text) return;
			player._stopAudio();
			player._playIndex(index);
		}

		function renderCaption(element, segment, time) {
			const text = segment?.text || "";
			const cue = segment?.cues?.find(item => time >= item.start && time < item.end);
			let boundary = -1;
			let from = 0;
			if (cue) for (const item of segment.cues) {
				const match = text.indexOf(item.text, from);
				if (item === cue) { boundary = match; break; }
				if (match >= 0) from = match + item.text.length;
			}
			const key = text + "\n" + (cue?.start ?? "");
			if (element.dataset.cue === key) return;
			element.dataset.cue = key;
			element.hidden = !text;
			element.textContent = text;
			element.scrollTop = 0;
			if (boundary >= 0) {
				const mark = document.createElement("mark");
				mark.textContent = cue.text;
				element.replaceChildren(text.slice(0, boundary), mark, text.slice(boundary + cue.text.length));
				// Keep the current word visible without moving the conversation behind the player.
				element.scrollTop = Math.max(0, mark.offsetTop - (element.clientHeight - mark.offsetHeight) / 2);
			}
			const highlights = globalThis.CSS?.highlights;
			highlights?.delete("dsh-gsv-sentence");
			if (!text || !highlights || typeof Highlight === "undefined") return;
			// The slot lives in the action row. Highlight the corresponding answer text only.
			const turn = document.querySelector("._gsv_turn_active")?.dataset.turnTail;
			if (!turn) return;
			const answers = document.querySelectorAll('[data-chat-flow-kind="assistant-step"][data-chat-turn="' + CSS.escape(turn) + '"]');
			const answer = Array.from(answers).reverse().find(node => node.textContent.includes(text));
			if (!answer) return;
			const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const node = walker.currentNode;
				const start = node.textContent.indexOf(text);
				if (start < 0) continue;
				const range = document.createRange();
				range.setStart(node, start);
				range.setEnd(node, start + text.length);
				highlights.set("dsh-gsv-sentence", new Highlight(range));
				break;
			}
		}

		function downloadSubtitles() {
			const stamp = seconds => new Date(Math.max(0, Math.round(seconds * 1000))).toISOString().slice(11, 23).replace(".", ",");
			let offset = 0;
			const entries = [];
			for (const segment of player.queue.length ? player.queue : lastCaptions) {
				if (segment.text && segment.duration > 0) {
					entries.push((entries.length + 1) + "\n" + stamp(offset) + " --> " + stamp(offset + segment.duration) + "\n" + segment.text);
				}
				offset += segment.duration || 0;
			}
			if (!entries.length) return;
			const url = URL.createObjectURL(new Blob([entries.join("\n\n"), "\n"], { type: "application/x-subrip;charset=utf-8" }));
			const link = document.createElement("a");
			link.href = url;
			link.download = "speech.srt";
			link.click();
			let timer;
			const dispose = onDeactivate(() => {
				clearTimeout(timer);
				URL.revokeObjectURL(url);
			});
			if (!lifecycle?.signal.aborted) timer = setTimeout(dispose, 1000);
		}

		function downloadName(url) {
			return new URL(url, document.baseURI).searchParams.get("file") || "speech.wav";
		}

		function showPanel(ctx) {
			fullAbort?.abort();
			fullAbort = null;
			lastCaptions = [];
			fullMessage = "";
			fullCtx = ctx ? { ...ctx, followText: playbackPrefs.follow } : null;
			fullUrl = null;
			fullBusy = false;
			companionDismissed = false;
			ensurePanel();
			if (gsvPanel?.dataset.pet === "yes") gsvPanel.gsvSetCompact(true);
			updatePanel();
		}

		async function loadFull(play) {
			if (!fullCtx || fullBusy) return;
			fullMessage = "";
			const startFull = duration => {
				// Switch sources only after a replacement is ready. Downloading
				// a copy leaves the original stream and playback untouched.
				activeSpeak?.abort();
				activeSpeak = null;
				player.play("full:" + Date.now(), [{ url: fullUrl, duration, bubbleText:fullCtx?.bubbleText }]);
			};
			if (fullUrl && play) {
				startFull(0);
				return;
			}
			const context = fullCtx;
			const ac = new AbortController();
			fullAbort = ac;
			fullBusy = true;
			updatePanel();
			try {
				const resp = await pluginFetch("api/dsh-gsv-tts/speak/full", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(context),
					signal: ac.signal
				});
				const data = await resp.json().catch(() => ({}));
				if (ac.signal.aborted || fullCtx !== context) return;
				if (!resp.ok || !data.audioUrl) throw new Error(data.message || ("HTTP " + resp.status));
				fullUrl = localAudioUrl(data.audioUrl);
				context.bubbleText = data.bubbleText;
				if (play) startFull(data.duration || 0);
			} catch (e) {
				if (!(e && e.name === "AbortError")) {
					if (fullAbort === ac && fullCtx === context) fullMessage = playerText("fullFailure");
					try { console.warn("[dsh-gsv-tts] 整段生成失败:", e); } catch { /* 忽略 */ }
				}
			} finally {
				if (fullAbort === ac) {
					fullAbort = null;
					fullBusy = false;
					updatePanel();
				}
			}
		}

		// 消费 /speak 的三种响应：NDJSON 分段、流式 WAV、旧 JSON 分段
		async function playSpeakResponse(resp, key, signal, onStart, startedAt = performance.now()) {
			signal?.throwIfAborted();
			if (microphoneActive()) return;
			const ctype = resp.headers.get("content-type") || "";
			if (!resp.ok) {
				const data = await resp.json().catch(() => ({}));
				throw new Error(data.message || ("HTTP " + resp.status));
			}
			const provider = resp.headers.get("X-DSH-GSV-Provider");
			if (provider) firstAudioProbe = { key, provider, startedAt };
			if (ctype.includes("application/x-ndjson")) {
				try {
					const { count, error } = await readSpeakStream(resp, (seg, first) => {
						signal?.throwIfAborted();
						if (first) {
							player.play(key, [seg]);
							player.beginStream(key);
							onStart?.();
						} else {
							player.push(key, [seg]);
						}
					});
					if (error) throw new Error(error);
					if (count === 0) throw new Error("no audio");
				} finally {
					player.endStream(key);
				}
				return;
			}
			const data = await resp.json().catch(() => ({}));
			signal?.throwIfAborted();
			if (data.streamUrl) {
				// 流式 WAV：<audio> 边下边播，首音≈引擎首块
				player.play(key, [{ url: data.streamUrl, duration: 0, bubbleText:data.bubbleText, live: true, provider }]);
				onStart?.();
				return;
			}
			let segments = data.segments;
			if ((!segments || segments.length === 0) && data.audioUrl) {
				segments = [{ url: data.audioUrl, duration: data.audioLen || 0 }];
			}
			if (!segments || segments.length === 0) throw new Error(data.error || "no audio");
			player.play(key, segments);
			onStart?.();
			if (data.error) throw new Error(data.error);
		}

		// 选中文字朗读：同样走流式 /speak（body.text），首音快
		async function startSelectionRead(text) {
			if (microphoneActive()) return;
			const startedAt = performance.now();
			if (activeSpeak) {
				activeSpeak.abort();
				activeSpeak = null;
			}
			const ac = new AbortController();
			activeSpeak = ac;
			const key = "selection:" + Date.now();
			player.prepare(key);
			showPanel({ text });
			try {
				const resp = await pluginFetch("api/dsh-gsv-tts/speak", {
					method: "POST",
					headers: { "Content-Type": "application/json", "Accept": acceptSpeech() },
					body: JSON.stringify({ text }),
					signal: ac.signal
				});
				await playSpeakResponse(resp, key, ac.signal, undefined, startedAt);
			} catch (e) {
				if (!(e && e.name === "AbortError")) {
					if (player.key === key) {
						player.stop();
						player.error = String(e?.message || e);
						player._emit();
					}
				}
			} finally {
				if (activeSpeak === ac) activeSpeak = null;
			}
		}

		// ─── 选中文字 → 浮出「朗读选中」 ───
		let gsvChip = null;
		let gsvChipText = "";
		function hideChip() { if (gsvChip) gsvChip.style.display = "none"; }
		function ensureChip() {
			if (gsvChip || typeof document === "undefined" || !document.body) return gsvChip;
			const b = document.createElement("button");
			b.type = "button";
			b.className = "_gsv_selection";
			b.addEventListener("mousedown", (e) => e.preventDefault());
			b.addEventListener("click", async () => {
				const text = gsvChipText;
				hideChip();
				if (!text) return;
				await startSelectionRead(text);
			});
			document.body.appendChild(b);
			gsvChip = b;
			return b;
		}
		function selectionInfo() {
			const sel = window.getSelection && window.getSelection();
			if (!sel || sel.isCollapsed) return null;
			const text = String(sel.toString() || "").trim();
			if (!text || text.length > 6000 || (text.length === 1 && !/\p{Script=Han}/u.test(text))) return null;
			const node = sel.anchorNode;
			const el = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
			if (!el) return null;
			if (el.closest("textarea, input, [contenteditable='true'], [contenteditable='']")) return null;
			const inChat = el.closest("[data-conversation-scroll]") || el.closest("[data-turn-tail]");
			if (!inChat && document.querySelector("[data-conversation-scroll]")) return null;
			let rect = null;
			try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch { /* 忽略 */ }
			return { text, rect };
		}
		function showChipAt(x, y, text) {
			const b = ensureChip();
			if (!b) return;
			gsvChipText = text;
			const label = playerText("choose");
			playerIcon(b, "volume", label);
			const caption = document.createElement("span");
			caption.textContent = label + " · " + Array.from(text).length;
			b.querySelector?.("span")?.remove();
			b.appendChild(caption);
			b.style.display = "inline-flex";
			const w = (b.offsetWidth || 180) + 4, h = (b.offsetHeight || 34) + 4;
			b.style.left = Math.max(4, Math.min(x, (window.innerWidth || 800) - w)) + "px";
			b.style.top = Math.max(4, Math.min(y, (window.innerHeight || 600) - h)) + "px";
		}
		function installSelectionMenu() {
			if (typeof document === "undefined" || typeof window === "undefined") return () => {};
			const capture = { capture: true };
			let timer;
			const onUp = (e) => {
				if ((gsvChip?.contains?.(e.target)) || gsvPanel?.contains?.(e.target)) return;
				clearTimeout(timer);
				timer = setTimeout(() => {
					const info = selectionInfo();
					if (!info) { hideChip(); return; }
					const r = info.rect;
					if (r) showChipAt(r.right + 12, r.bottom + 8, info.text);
					else showChipAt(80, 120, info.text);
				}, 0);
			};
			const onDown = (e) => { if (gsvChip?.contains?.(e.target)) return; hideChip(); };
			const onKey = (e) => { if (e.key === "Escape") hideChip(); };
			document.addEventListener("mouseup", onUp, capture);
			document.addEventListener("mousedown", onDown, capture);
			document.addEventListener("keydown", onKey, capture);
			window.addEventListener("scroll", hideChip, capture);
			return () => {
				document.removeEventListener("mouseup", onUp, capture);
				document.removeEventListener("mousedown", onDown, capture);
				document.removeEventListener("keydown", onKey, capture);
				window.removeEventListener("scroll", hideChip, capture);
				clearTimeout(timer);
				hideChip();
				gsvChip?.remove();
				gsvChip = null;
			};
		}

		// ─── 朗读按钮（conversation.chat.assistant-actions 插槽） ───
		function ReadAloudButton({ messageId, sessionId, t }) {
			const [busy, setBusy] = react.useState(false);
			const [failure, setFailure] = react.useState(null);
			const rootRef = react.useRef(null);
			const key = (sessionId || "s") + ":" + (messageId || "m");
			react.useSyncExternalStore(player.subscribe, player.getSnapshot);
			const active = player.isActive(key);
			const paused = active && player.state === "paused";
			const preparing = active && player.state === "loading";
			const progress = active ? player.progress() : null;
			const onRead = react.useCallback(async () => {
				if (microphoneActive()) return;
				const startedAt = performance.now();
				setBusy(true);
				setFailure(null);
				if (activeSpeak) {
					activeSpeak.abort();
					activeSpeak = null;
				}
				const ac = new AbortController();
				activeSpeak = ac;
				player.prepare(key);
				showPanel({ sessionId, messageId });
				try {
					const resp = await pluginFetch("api/dsh-gsv-tts/speak", {
						method: "POST",
						headers: { "Content-Type": "application/json", "Accept": acceptSpeech() },
						body: JSON.stringify({ sessionId, messageId }),
						signal: ac.signal
					});
					await playSpeakResponse(resp, key, ac.signal, undefined, startedAt);
				} catch (e) {
					if (!ac.signal.aborted && player.key === key) {
						if (player.state === "loading") player.stop();
						setFailure(String(e?.message || e));
					}
				} finally {
					if (activeSpeak === ac) activeSpeak = null;
					setBusy(false);
				}
			}, [key, sessionId, messageId]);
			// 记录当前回复的轮次。DSH 将正文与操作栏渲染为相邻节点。
			react.useEffect(() => {
				if (!active) return;
				const el = rootRef.current;
				const turn = el && el.closest("[data-turn-tail]");
				if (!turn) return;
				turn.classList.add("_gsv_turn_active");
				if (gsvPanel) {
					delete gsvPanel.gsvControls.caption.dataset.cue;
					updatePanel();
				}
				return () => turn.classList.remove("_gsv_turn_active");
			}, [active]);
			const progressText = preparing ? t("player.preparing") : progress
				? (progress.total > 0
					? formatTime(progress.elapsed) + " / " + formatTime(progress.total) + (progress.count > 1 ? " · " + (progress.index + 1) + "/" + progress.count : "")
					: formatTime(progress.elapsed) + (player.buffering ? " · " + t("speechBuffering") : ""))
				: null;
			return jsx.jsxs("div", { ref: rootRef, style: { display: "inline-flex", alignItems: "center", gap: 2 }, children: [
				active ? jsx.jsxs(react.Fragment, { children: [
					!preparing && jsx.jsx(primitives.Tooltip, {
						label: paused ? t("resume") : t("pause"),
						side: "bottom",
						children: jsx.jsx("button", {
							type: "button",
							className: "_gsv_action _gsv_action_active" + (paused ? " _gsv_paused" : ""),
							"aria-label": paused ? t("resume") : t("pause"),
							onClick: paused ? () => player.resume() : () => player.pause(),
							children: soundIcon(paused ? "play" : "pause", 16)
						})
					}),
					jsx.jsx(primitives.Tooltip, {
						label: t("stop"),
						side: "bottom",
						children: jsx.jsx("button", {
							type: "button",
							className: "_gsv_action",
							"aria-label": t("stop"),
							onClick: () => stopPlayback(),
							children: soundIcon("stop", 16)
						})
					}),
					progressText !== null && jsx.jsx("span", { className: "_gsv_progress", children: progressText })
				] }) : jsx.jsx(primitives.Tooltip, {
					label: busy ? t("reading") : t("read") + " · DSH GSV",
					side: "bottom",
					children: jsx.jsx("button", {
						type: "button",
						className: "_gsv_action",
						"aria-label": t("read") + " · DSH GSV",
						disabled: busy,
						onClick: onRead,
						children: busy ? "…" : soundIcon("volume", 16)
					})
				}),
				failure !== null && jsx.jsx("span", { className: "_gsv_failure", role: "status", title: failure, children: failure })
			] });
		}

		// ─── 设置 section 错误边界：任何渲染错误都显示为红字，而不是被宿主静默吞成空白 ───
		class GsvErrorBoundary extends react.Component {
			constructor(props) {
				super(props);
				this.state = { error: null };
			}
			static getDerivedStateFromError(e) {
				return { error: String((e && e.message) || e) };
			}
			componentDidCatch(e, info) {
				try { console.error("[dsh-gsv-tts] settings render error:", e, info); } catch { /* 忽略 */ }
			}
			render() {
				if (this.state.error !== null) {
					return react.createElement("div", {
						style: { color: "var(--dsw-alias-danger, #e5484d)", fontSize: 12, marginTop: 6, whiteSpace: "pre-wrap" },
						children: "设置渲染错误: " + this.state.error
					});
				}
				return this.props.children;
			}
		}

		function soundIcon(kind, size = 17) {
			const paths = {
				pets: 'M7 14c1-2 2-3 5-3s4 1 5 3l2 3c1 3-2 5-5 4l-2-1-2 1c-3 1-6-1-5-4zM6 9a2 2 0 11-4 0 2 2 0 014 0M11 5a2 2 0 11-4 0 2 2 0 014 0M17 5a2 2 0 11-4 0 2 2 0 014 0M22 9a2 2 0 11-4 0 2 2 0 014 0',
				extras: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 17h7m-3.5-3.5v7',
				check: 'M5 12l4 4 10-10',
				voice: 'M3 10v4M7.5 5v14M12 2v20M16.5 6v12M21 9v6',
				engine: 'M7 4h10a3 3 0 013 3v10a3 3 0 01-3 3H7a3 3 0 01-3-3V7a3 3 0 013-3M9 9h6v6H9zM9 2v2m6-2v2M9 20v2m6-2v2M2 9h2m-2 6h2M20 9h2m-2 6h2',
				market: 'M3 10l2-6h14l2 6M3 10a3 3 0 006 0 3 3 0 006 0 3 3 0 006 0M5 13v7h14v-7M10 20v-4h4v4',
				stop: playerIcons.stop, pause: "M8 5v14M16 5v14", volume: playerIcons.volume, play: 'M6 4l14 8-14 8z', go: 'M6 18L18 6M6 6h12v12',
				auto: 'M5 17V9a7 7 0 0114 0v8M5 12H3v6h4v-6H5m14 0h2v6h-4v-6h2m0 6q0 4-7 3',
				book: 'M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1zM12 6v14',
			};
			return jsx.jsx("svg", { viewBox:"0 0 24 24", width:size, height:size, fill:"none", stroke:"currentColor", strokeWidth:1.8,
				strokeLinecap:"round", strokeLinejoin:"round", "aria-hidden":true, children:jsx.jsx("path", {d:paths[kind]}) });
		}
		// ─── 设置卡片（settings.plugin.item 插槽） ───
		function engineAddress(value) {
			try {
				const url = new URL(value.trim());
				if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
					url.search || url.hash || url.port === "0") return null;
				const local = url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/";
				return { local, host: url.host };
			} catch { return null; }
		}
		// The built-in list opens without contacting a remote site. A manual sync can
		// extend it, but a timeout must not clear the voices already on the screen.
		function useVoiceMarket(view, lifetime, setDraft, t) {
			const [catalog, setCatalog] = react.useState(null);
			const [loading, setLoading] = react.useState(false);
			const [loadError, setLoadError] = react.useState("");
			const [busy, setBusy] = react.useState(null);
			const [action, setAction] = react.useState(null);
			const [notice, setNotice] = react.useState(null);
			const pending = react.useRef(null);
			const writing = react.useRef(false);
			const post = async (path, body, signal) => {
				const response = await pluginFetch("api/dsh-gsv-tts/registry/" + path, {
					method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal
				}, lifetime);
				const data = await response.json().catch(() => ({}));
				lifetime?.throwIfAborted();
				signal?.throwIfAborted();
				if (!response.ok || data.ok === false) throw new Error(data.message || "HTTP " + response.status);
				return data;
			};
			const load = async bundledOnly => {
				pending.current?.abort();
				const ac = new AbortController();
				pending.current = ac;
				setLoading(true);
				setLoadError("");
				setAction(null);
				try {
					const listing = await post("list", { bundledOnly }, ac.signal);
					if (!Array.isArray(listing.voices)) throw new Error(t("cardLoadFailed"));
					if (pending.current === ac) setCatalog(listing);
				} catch (err) {
					if (!ac.signal.aborted && !lifetime?.aborted) setLoadError(String(err?.message || err));
				} finally {
					if (pending.current === ac) {
						pending.current = null;
						setLoading(false);
					}
				}
			};
			react.useEffect(() => {
				if (view !== "voice") return;
				setAction(null);
				if (!catalog) void load(true);
				return () => pending.current?.abort();
			}, [view]);
			const write = async (pkg, kind, options) => {
				if (writing.current) return;
				writing.current = true;
				setBusy(kind + ":" + pkg.id);
				setNotice(null);
				try {
					const result = await post(kind, { id:pkg.id, ...options });
					if (!result.ok || !Array.isArray(result.voices)) throw new Error(result.message || t("saveRejected"));
					setAction(null);
					setDraft(prev => ({ ...prev, voices:result.voices }));
					setNotice({ id:pkg.id, message:t(kind === "install" ? "market.saved" : "market.removed") });
				} catch (err) {
					if (!lifetime?.aborted) setNotice({ id:pkg.id, error:true, message:String(err?.message || err) });
				} finally {
					writing.current = false;
					setBusy(null);
				}
			};
			const remove = (pkg, deleteFiles) => {
				// An active local test may still be reading the preset files.
				if (/^(market:|preview:)/.test(player.key || "")) stopPlayback();
				return write(pkg, "remove", { deleteFiles });
			};
			return { catalog, load, loading, loadError, busy, action, setAction, notice, setNotice, remove,
				install:(pkg, confirm) => write(pkg, "install", { revision:pkg.revision, confirm }) };
		}

		function marketNotice(market, id) {
			const note = market.notice;
			if (!note || note.id !== id) return null;
			return jsx.jsx("p", { className:"_gs_hint", role:note.error ? "alert" : "status",
				style:{ color:note.error ? "var(--alert)" : "var(--accent)" }, children:note.message });
		}

		function marketRemovePrompt(t, market, preset, locked, slot, selected) {
			const action = market.action;
			if (!preset || action?.kind !== "remove" || action.id !== preset.id || action.slot !== slot) return null;
			return jsx.jsxs("div", { className:"_gs_consent", role:"group", "aria-label":t("market.confirmRemoveTitle"), children:[
				jsx.jsx("b",{ children:t("market.confirmRemoveTitle") + " " + preset.name }),
				jsx.jsx("div",{className:"_gs_hint",children:t("market.confirmRemoveBody")}),
				selected && jsx.jsx("div",{className:"_gs_hint",children:t("market.reselect")}),
				jsx.jsxs("div",{className:"_gs_row",children:[
					jsx.jsx("button",{type:"button",className:"_gs_btn",disabled:locked,onClick:()=>market.remove(preset,false),children:t("market.removeKeep")}),
					jsx.jsx("button",{type:"button",className:"_gs_btn",style:{color:"var(--alert)"},disabled:locked,onClick:()=>market.remove(preset,true),children:t("market.removeDelete")}),
					jsx.jsx("button",{type:"button",className:"_gs_link",disabled:!!market.busy,onClick:()=>market.setAction(null),children:t("market.cancel")})
				]})
			]});
		}

		function PreviewWait({ original = false }) {
			const [elapsed, setElapsed] = react.useState(0);
			react.useEffect(() => {
				const start = performance.now();
				const timer = setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000);
				return () => clearInterval(timer);
			}, []);
			return jsx.jsxs("div",{className:"_gs_hint _gs_wait",children:[
				jsx.jsx("span",{role:"status",children:playerText(original ? "sourceNote" : "previewNote")}),
				jsx.jsx("span",{"aria-hidden":true,children:formatTime(elapsed)})
			]});
		}

		function VoiceMarket({ t, market, presets, provider, current, locked, changed, switchProvider, changeVoice,
			canSwitch, preview, previewError, localRequest }) {
			const [query, setQuery] = react.useState("");
			const [installedOnly, setInstalledOnly] = react.useState(false);
			const [limit, setLimit] = react.useState(12);
			const { catalog, busy, loading, action, setAction } = market;
			const installed = new Map(presets.filter(v => v.source === "registry" && v.id).map(v => [v.id, v]));
			const styles = ["cn-changhenge-female", "en-hebang", "cn-yujie", "voice-5cadda94"];
			const styleLabel = pkg => styles.includes(pkg.id) ? t("market." + pkg.id)
				: typeof pkg.language === "string" ? pkg.language : "";
			const match = query.trim().toLowerCase();
			const voices = (catalog?.voices || []).filter(pkg => (!installedOnly || installed.has(pkg.id))
				&& [pkg.name, pkg.license, pkg.author, pkg.id, installed.get(pkg.id)?.name, styleLabel(pkg)]
					.join(" ").toLowerCase().includes(match));
			const row = pkg => {
				const preset = installed.get(pkg.id);
				const selected = !!preset && provider === "gsv" && current === preset.name;
				const originalKey = "market:" + pkg.id;
				const testKey = "market:test:" + pkg.id;
				const playing = player.isActive(originalKey);
				const testing = player.isActive(testKey);
				const active = action?.id === pkg.id && action.slot === "market" ? action.kind : null;
				const consent = active === "install" || active === "sample";
				const previewFailed = previewError && [originalKey, testKey].includes(previewError.key);
				const start = kind => {
					setAction(null);
					market.setNotice(null);
					if (kind === "install") return market.install(pkg, !pkg.trusted);
					return preview(originalKey, [{path:"registry/sample", body:{id:pkg.id, revision:pkg.revision, confirm:!pkg.trusted}}]);
				};
				const choose = kind => {
					if (kind === "sample" && playing) return stopPlayback();
					if (pkg.trusted && kind !== "remove") return start(kind);
					market.setNotice(null);
					setAction(active === kind ? null : { kind, id:pkg.id, slot:"market" });
				};
				const use = () => {
					setAction(null);
					market.setNotice(null);
					void changeVoice("gsv", preset.name, message => market.setNotice({id:pkg.id,error:true,message}));
				};
				const origin = url => { try { return new URL(url).hostname; } catch { return "—"; } };
				return jsx.jsxs("section",{className:"_gs_card _gs_entry","data-voice-id":pkg.id,"data-selected":selected,children:[
					jsx.jsx("span",{className:"_gs_avatar","aria-hidden":true,children:soundIcon("voice",24)}),
					jsx.jsxs("div",{children:[
						jsx.jsxs("div",{className:"_gs_row",children:[
							jsx.jsx("b",{className:"_gs_title",children:pkg.name}),
							preset && jsx.jsx("span",{className:"_gs_badge",children:t(selected?"market.using":"market.installed")})
						]}),
						jsx.jsx("div",{className:"_gs_byline",children:[styleLabel(pkg),pkg.author].filter(Boolean).join(" · ")}),
						preset && preset.name!==pkg.name && jsx.jsx("div",{className:"_gs_hint",children:t("market.renamed")+" · "+preset.name}),
						jsx.jsx("p",{className:"_gs_lic",children:t(pkg.trusted?"market.trusted":"market.untrusted")+" · "+pkg.license}),
						jsx.jsxs("footer",{className:"_gs_row",children:[
							jsx.jsxs("button",{type:"button",className:"_gs_btn",disabled:!!busy&&!playing,
								onClick:()=>choose("sample"),children:[soundIcon(playing?"stop":"play",13),t(playing?"stop":"market.sample")]}),
							preset && jsx.jsxs("button",{type:"button",className:"_gs_btn",disabled:!!busy&&!testing,
								onClick:()=>{ setAction(null); return preview(testKey,[localRequest(preset)]); },
								children:[soundIcon(testing?"stop":"voice",13),t(testing?"stop":"market.render")]}),
							preset && !selected && jsx.jsx("button",{type:"button",className:"_gs_btn _gs_primary",
								onClick:use,disabled:locked,children:t(provider==="gsv"?"market.use":"market.useLocal")}),
							jsx.jsx("button",{type:"button",className:preset?"_gs_link":"_gs_btn _gs_primary",style:{marginLeft:"auto"},
								onClick:()=>choose(preset?"remove":"install"),disabled:locked||loading,
								children:t(busy?.endsWith(":"+pkg.id)?"market.busy":preset?"market.uninstall":"market.install")})
						]}),
						(playing || testing) && player.state==="loading" && jsx.jsx(PreviewWait,{original:playing},player.key),
						consent && jsx.jsxs("div",{className:"_gs_consent",role:"group","aria-label":t("market.caution"),children:[
							jsx.jsx("b",{children:t(active==="sample"?"market.confirmSampleTitle":"market.confirmInstallTitle")}),
							jsx.jsx("div",{className:"_gs_hint",children:t("market.origin")+" · "+[...new Set([...(active==="install"?[pkg.speaker,pkg.prompt]:[pkg.speaker]).map(origin),...(pkg.mirrors||[])])].join(" · ")}),
							active==="sample" && jsx.jsx("div",{className:"_gs_hint",children:t("market.sampleInfo")}),
							jsx.jsxs("div",{className:"_gs_row",children:[
								jsx.jsx("button",{type:"button",className:"_gs_btn _gs_primary",disabled:!!busy||(active==="install"&&locked),onClick:()=>start(active),
									children:t(active==="install"?"market.confirm":"market.confirmSample")}),
								jsx.jsx("button",{type:"button",className:"_gs_link",disabled:!!busy,onClick:()=>setAction(null),children:t("market.cancel")})
							]})
						]}),
						marketRemovePrompt(t,market,preset,locked,"market",selected),
						previewFailed && jsx.jsx("p",{className:"_gs_hint",role:"alert",style:{color:"var(--alert)"},children:previewError.message}),
						marketNotice(market,pkg.id)
					]})
				]},pkg.id);
			};
			return jsx.jsxs(react.Fragment,{children:[
				jsx.jsxs("section",{className:"_gs_card",children:[
					jsx.jsxs("div",{className:"_gs_row _gs_between",children:[
						jsx.jsxs("div",{className:"_gs_title",children:[soundIcon("market"),t("market.title")]}),
						jsx.jsx("a",{className:"_gs_link",href:"https://taoruiliu19.github.io/gsv-market/",target:"_blank",rel:"noopener noreferrer",children:t("market.website")+" ↗"})
					]}),
					jsx.jsx("p",{className:"_gs_hint",children:t(provider==="gsv"?"market.caution":"mode.marketGsvOnly")}),
					provider!=="gsv" && jsx.jsx("button",{className:"_gs_link",type:"button",disabled:!canSwitch||!!busy,onClick:()=>switchProvider("gsv"),children:t("market.local")}),
					catalog && jsx.jsxs("div",{className:"_gs_row",style:{marginTop:10},children:[
						jsx.jsx("input",{type:"search",className:"_gs_search",value:query,"aria-label":t("market.search"),placeholder:t("market.search"),
							onChange:e=>{setQuery(e.target.value);setLimit(12);setAction(null);}}),
						jsx.jsx("button",{type:"button",className:"_gs_btn","aria-pressed":installedOnly,style:installedOnly?{background:"var(--tint)"}:undefined,
							onClick:()=>{setInstalledOnly(!installedOnly);setLimit(12);setAction(null);},children:t("market.only")})
					]}),
					jsx.jsxs("div",{className:"_gs_row _gs_between",style:{marginTop:5},children:[
						catalog && jsx.jsx("div",{className:"_gs_hint",children:t(catalog.source==="bundled"?"market.sourceBundled":"market.sourceRemote")+" · v"+catalog.version+" · "+voices.length+" / "+catalog.voices.length}),
						jsx.jsx("button",{className:"_gs_link",type:"button",disabled:loading||!!busy,
							onClick:()=>market.load(!catalog),children:t(loading?"market.loading":catalog?"market.refresh":"market.load")})
					]}),
					market.loadError && jsx.jsx("p",{role:"alert",className:"_gs_hint",children:(catalog?t("market.unavailable")+" ":"")+market.loadError}),
					changed && jsx.jsx("p",{className:"_gs_hint",role:"alert",children:t("market.clean")}),
					market.notice && !voices.slice(0,limit).some(v=>v.id===market.notice.id) && marketNotice(market,market.notice.id)
				]}),
				catalog && !voices.length && jsx.jsx("div",{className:"_gs_card",role:"status",children:t("market.empty")}),
				voices.slice(0,limit).map(row),
				voices.length>limit && jsx.jsx("button",{className:"_gs_btn",type:"button",style:{marginBottom:12},onClick:()=>setLimit(n=>n+12),children:t("market.more")})
			]});
		}

		const welcomeLines = [
			{start:0, text:"你好，欢迎使用 DSH 语音朗读插件。"},
			{start:4.16, text:"点一下朗读按钮，就能听到助手的回复。"}
		];
		const welcomeClip = {url:"/api/dsh-gsv-tts/welcome.mp3", bubbleText:welcomeLines.map(l=>l.text).join(""), cues:welcomeLines};
		const petColors = { xijing:"#4488f7", dafeiyu:"#607ed2", dragon:"#af8de2", claude:"#ed9146", gemini:"#8a6bec" };
		function PetSettings({t, listen}) {
			const [prefs,setPrefs] = react.useState(()=>({...playbackPrefs}));
			const [hover,setHover] = react.useState(null);
			const [action,setAction] = react.useState({pose:"idle"});
			const [error,setError] = react.useState(false);
			const canvas = react.useRef(null);
			const renderer = react.useRef(null);
			const [osReduced,setOsReduced] = react.useState(()=>!!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
			const selected = prefs.character;
			const activePreview = player.isActive("preview:welcome");
			const name = activePreview ? selected : hover || selected;
			const still = prefs.petMotion === "reduce" || (prefs.petMotion === "system" && osReduced);
			const playing = activePreview && player.audible;
			const pose = playing ? player.state === "paused" ? "sleep" : "sing"
				: hover ? (name === "claude" ? "curtsy" : name === "gemini" ? "review" : "wave") : action.pose;
			function change(field,value) {
				updatePlaybackPref(field,value);
				setPrefs({...playbackPrefs});
				gsvPanel?.gsvCompanion.refresh();
			}
			function choose(id) {
				setHover(null);
				change("character",id);
				setAction({pose:id === "claude" ? "curtsy" : id === "gemini" ? "review" : "wave"});
			}
			react.useEffect(()=>{
				const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
				const sync = () => setOsReduced(!!media.matches);
				media?.addEventListener("change",sync);
				let disposed = false, slot, puppet;
				const visibility = watchPetVisibility(canvas.current,()=>puppet);
				function apply() {
					if (!puppet || disposed) return;
					puppet.reduce?.(renderer.current.still);
					puppet.pose(renderer.current.pose);
				}
				const state = renderer.current = { name, pose, still, update() {
					if (!slot) return;
					if (state.current === state.name) apply();
					void slot.select(state.name);
				} };
				import("/api/dsh-gsv-tts/companion/rig.js").then(({characterSlot})=>{
					if (disposed || !canvas.current) return;
					slot = characterSlot(canvas.current,"/api/dsh-gsv-tts/xijing/",(next,id)=>{
						if (disposed) return;
						puppet = next;
						visibility.sync();
						state.current = id;
						canvas.current.dataset.character = id;
						setError(false);
						apply();
					},()=>{if (!disposed) setError(true);});
					state.update();
				}).catch(()=>{if (!disposed) setError(true);});
				return ()=>{
					disposed = true;
					media?.removeEventListener("change",sync);
					visibility.dispose();
					slot?.dispose();
					renderer.current = null;
				};
			},[]);
			react.useEffect(()=>{
				const state = renderer.current;
				if (!state) return;
				Object.assign(state,{name,pose,still});
				if (!hover) { state.update(); return; }
				// Moving across the whole row shouldn't decode every sheet.
				const id = setTimeout(()=>state.update(),130);
				return ()=>clearTimeout(id);
			},[name,pose,still,hover]);
			react.useEffect(()=>{
				if (action.pose === "idle") return;
				const id = setTimeout(()=>setAction({pose:"idle"}),action.pose === "sing" ? 3600 : 1750);
				return ()=>clearTimeout(id);
			},[action]);
			const checkbox = key => jsx.jsx("input",{type:"checkbox",checked:prefs[key],onChange:e=>change(key,e.target.checked)});
			const row = (key,control) => jsx.jsxs("label",{children:[t("pet."+key),control || checkbox(key)]},key);
			const options = (key,values) => row(key,jsx.jsx("select",{value:prefs[key],
				onChange:e=>change(key,key==="petFont" ? Number(e.target.value) : e.target.value),
				children:values.map(v=>jsx.jsx("option",{value:v,children:t("pet."+v)},v))}));
			const actions = ["idle","wave","sing","sleep"];
			if (name === "claude") actions.push("tea","heart","curtsy");
			if (name === "dragon" || name === "gemini") actions.push("greet","review","left","right");
			const label = p => {
				if (p==="sing" && name==="claude") return "read";
				if (p==="sleep" && (name==="dragon" || name==="gemini")) return "tilt";
				if (name==="gemini" && p==="greet") return "jump";
				if (name==="gemini" && p==="review") return "think";
				return p;
			};
			const greeting = playing ? welcomeLines[player.audio?.currentTime >= welcomeLines[1].start ? 1 : 0].text : t("pet.say."+name);
			return jsx.jsxs("div",{className:"_gs_pets",style:{"--pet-hue":petColors[name]},children:[
				jsx.jsxs("section",{className:"_gs_card",children:[
					jsx.jsxs("div",{className:"_gs_pet_header",children:[
						jsx.jsx("strong",{children:t("player.character")}),
						jsx.jsxs("label",{className:"_gs_switch",children:[t("pet.enable"),checkbox("pet")]})
					]}),
					jsx.jsx("div",{className:"_gs_roster",role:"group","aria-label":t("player.character"),
						onPointerLeave:()=>setHover(null),children:petIds.map((id,i)=>jsx.jsxs("button",{
							type:"button",className:"_gs_char","data-id":id,"aria-pressed":selected===id,
							style:{"--pet-hue":petColors[id]},
							onPointerEnter:e=>{if(e.pointerType==="mouse" && !still && prefs.petPointer)setHover(id);},
							onClick:()=>choose(id),children:[
								jsx.jsx("img",{src:"/api/dsh-gsv-tts/xijing/thumbs/"+id+".png",alt:"",draggable:false}),
								jsx.jsx("b",{children:t("pet."+id)}),
								jsx.jsx("small",{children:[t("pet.default"),"DeepSeek","GPT","Claude","Gemini"][i]}),
								selected===id && jsx.jsx("span",{className:"_gs_check","aria-hidden":true,children:soundIcon("check",13)})
							]
						},id))}),
					jsx.jsxs("div",{className:"_gs_scene",children:[
						prefs.bubbles && jsx.jsx("div",{className:"_gs_pet_example","data-theme":prefs.petTheme==="auto"?name:"plain",
							style:{fontSize:prefs.petFont},children:greeting}),
						error && jsx.jsx("img",{src:"/api/dsh-gsv-tts/xijing/thumbs/"+name+".png",alt:t("pet."+name),width:155}),
						jsx.jsx("canvas",{width:400,height:400,hidden:error,ref:canvas,style:{"--preview-size":(1.56*prefs.petScale)+"px"},"aria-label":t("pet."+name)})
					]}),
					jsx.jsxs("div",{className:"_gs_poses",children:[
						...actions.map(p=>jsx.jsx("button",{type:"button",className:"_gs_pose",disabled:still || activePreview || error,
							"aria-pressed":pose===p,"data-pose":p,onClick:()=>setAction({pose:p}),children:t("pet."+label(p))},p)),
						jsx.jsxs("button",{type:"button",className:"_gs_btn",onClick:listen,children:[
							soundIcon(activePreview?"stop":"play",14),activePreview?t("stop"):t("pet.listen")
						]})
					]}),
					jsx.jsx("div",{className:"_gs_hint",children:error?t("pet.failed"):still?t("pet.still"):t("pet.hint."+name)})
				]}),
				jsx.jsxs("section",{className:"_gs_card",children:[
					jsx.jsxs("div",{className:"_gs_row _gs_between",children:[
						jsx.jsx("div",{className:"_gs_title",children:t("pet.display")}),
						jsx.jsx("button",{type:"button",className:"_gs_link",onClick:()=>change("petPosition",null),children:t("pet.reset")})
					]}),
					jsx.jsxs("div",{className:"_gs_pet_options",children:[
						row("petScale",jsx.jsxs("span",{className:"_gs_row",children:[
							jsx.jsx("input",{type:"range",min:60,max:160,step:5,value:prefs.petScale,onChange:e=>change("petScale",Number(e.target.value))}),
							prefs.petScale+"%"]})),
						row("petResident"),row("bubbles"),row("petPointer"),
						options("petFont",[14,15,16]),options("petTheme",["auto","plain"]),options("petMotion",["system","full","reduce"])
					]})
				]})
			]});
		}

		function TtsSettingsCard({ scope, t, view, setView, children }) {
			const lifetime = lifecycle?.signal;
			const settingsFetch = (url, options) => pluginFetch(url, options, lifetime);
			// 防御：settings 作用域异常（如服务端命名空间未注册）时显示错误而非整段空白
			const [snapshot, setSnapshot] = react.useState(() => {
				try {
					return scope.getSnapshot();
				} catch (e) {
					return { error: String((e && e.message) || e) };
				}
			});
			react.useEffect(() => {
				try {
					return onDeactivate(scope.subscribe(() => setSnapshot(scope.getSnapshot())), lifetime);
				} catch {
					return () => {};
				}
			}, [scope]);
			// 订阅播放器状态：试听按钮/批量进度随播放变化刷新
			react.useSyncExternalStore(player.subscribe, player.getSnapshot);
			const value = (snapshot && snapshot.value) || {};
			const writable = !!(snapshot && snapshot.writable);
			const [draft, setDraft] = react.useState(null);
			const [saving, setSaving] = react.useState(false);
			const [changingVoice, setChangingVoice] = react.useState(false);
			const voiceWrite = react.useRef(false);
			const [error, setError] = react.useState(null);
			const [speechMetrics, setSpeechMetrics] = react.useState(null);
			const [modelIntegrity, setModelIntegrity] = react.useState(null);
			const previewTask = react.useRef(null);
			const [previewError, setPreviewError] = react.useState(null);
			const [testLine, setTestLine] = react.useState("");
			// 每个音色行内「高级参数」的展开状态与融合输入的草稿
			const [advancedOpen, setAdvancedOpen] = react.useState(null);
			const [mixDraft, setMixDraft] = react.useState(null); // { index, text } | null
			const market = useVoiceMarket(view, lifetime, setDraft, t);
			const marketBusy = market.busy;
			// ─── 4.0.0 简单模式状态（同样必须在提前 return 之前声明） ───
			const [edgeVoices, setEdgeVoices] = react.useState([]);
			const [providerHealth, setProviderHealth] = react.useState(null); // { available, rateLimited?, message? } | null
			// 提供方目录：模式 Tab / 字段 / 能力由服务端 /provider/catalog 决定，客户端不再硬编码分支
			const [providerCatalog, setProviderCatalog] = react.useState(DEFAULT_PROVIDER_CATALOG);
			react.useEffect(() => {
				let alive = true;
				settingsFetch("api/dsh-gsv-tts/provider/catalog", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
					.then((r) => r.json())
					.then((d) => { if (alive && Array.isArray(d.providers) && d.providers.length) setProviderCatalog(d.providers); })
					.catch(() => {});
				return onDeactivate(() => { alive = false; }, lifetime);
			}, []);
			const valueJson = JSON.stringify(value);
			const previousValue = react.useRef(value);
			react.useEffect(() => {
				const previous = previousValue.current;
				previousValue.current = value;
				setDraft(current => {
					const next = structuredClone(value);
					for (const field of Object.keys(current || {})) {
						if (JSON.stringify(current[field]) !== JSON.stringify(previous[field])
							&& JSON.stringify(previous[field]) === JSON.stringify(value[field])) {
							next[field] = current[field];
						}
					}
					return next;
				});
			}, [valueJson]);
			// Match server migration even while the first settings write is pending.
			const provider = draft && providerCatalog.some(p => p.id === draft.provider)
				? draft.provider : draft?.voices?.length ? "gsv" : "edge";
			const stopPreview = () => {
				const task = previewTask.current;
				if (!task) return;
				previewTask.current = null;
				task.cancel();
				// A response can be fully downloaded while its audio is still playing.
				// Never interrupt an unrelated reply started since the last test.
				if (player.onInterrupt === task.cancel && player.key === task.key) stopPlayback();
			};
			react.useEffect(() => {
				setPreviewError(null);
				return stopPreview;
			}, [provider, view]);
			// 目录驱动：能力决定显示哪些字段，而不是枚举 provider 名
			const descriptor = providerCatalog.find((p) => p.id === provider) || DEFAULT_PROVIDER_CATALOG.find((p) => p.id === 'gsv') || DEFAULT_PROVIDER_CATALOG[0];
			const caps = descriptor.capabilities;
			const cloudVoices = provider === "deepseek" ? DEEPSEEK_VOICE_OPTIONS : provider === "edge" ? (edgeVoices.length ? edgeVoices : STARTER_EDGE_VOICES) : [];
			// Edge 音色按需加载。DeepSeek 使用固定的内置列表。
			react.useEffect(() => {
				if (draft === null || !caps.network || (provider !== "edge" && view !== "engine")) return;
				let alive = true;
				setProviderHealth(null);
				let loadedVoices = edgeVoices.length > 0;
				const load = async () => {
					if (provider === 'edge' && !loadedVoices && view !== "engine") {
						try {
							const vr = await settingsFetch("api/dsh-gsv-tts/provider/voices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
							const vd = await vr.json().catch(() => ({}));
							if (alive && vd.voices && vd.voices.length) {
								loadedVoices = true;
								setEdgeVoices(vd.voices);
							}
						} catch { /* 忽略 */ }
					}
					try {
						if (view !== "engine") return;
						const hr = await settingsFetch("api/dsh-gsv-tts/provider/health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
						const hd = await hr.json().catch(() => ({}));
						if (alive) setProviderHealth({ available: !!hd.available, rateLimited: !!hd.rateLimited, message: hd.message || null });
					} catch (e) {
						if (alive) setProviderHealth({ available: false, rateLimited: false, message: String((e && e.message) || e) });
					}
				};
				load();
				const timer = setInterval(load, 60000); // 每分钟轻量刷新一次（服务端退避缓存）
				return onDeactivate(() => { alive = false; clearInterval(timer); }, lifetime);
			}, [provider, view === 'engine', draft === null ? 0 : 1, provider === 'deepseek' ? String((draft && draft.deepseekApiKey) || '') : '']);
			const persistVoice = async (kind, voice) => {
				const resp = await settingsFetch("api/dsh-gsv-tts/settings/voice", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ provider: kind, voice }),
				});
				const selection = await resp.json();
				lifetime?.throwIfAborted();
				if (!resp.ok) throw new Error(selection.message || t("saveRejected"));
				setDraft(current => ({ ...current, ...selection }));
			};
			const changeVoice = async (kind, voice, onError = setError) => {
				if (voiceWrite.current) return;
				voiceWrite.current = true;
				stopPreview();
				setChangingVoice(true);
				setError(null);
				try {
					await persistVoice(kind, voice);
					if (kind !== provider && kind === "gsv" && draft.engineMode === "always") {
						void settingsFetch("api/dsh-gsv-tts/engine/start", { method: "POST" }).catch(() => {});
					}
				} catch (error) {
					onError(String(error?.message || error));
				} finally {
					voiceWrite.current = false;
					setChangingVoice(false);
				}
			};
			const switchProvider = kind => {
				if (kind !== provider) void changeVoice(kind);
			};
			// 串行试听，最多只多准备一个文件。换音色、停止、切走设置页均中断旧任务。
			const preview = async (key, requests, loop = false) => {
				if (player.isActive(key)) { stopPlayback(); return; }
				if (microphoneActive() || !requests.length) return;
				activeSpeak?.abort();
				const ac = new AbortController();
				activeSpeak = ac;
				const task = { key, cancel:() => ac.abort() };
				previewTask.current = task;
				const signal = ac.signal;
				setPreviewError(null);
				player.prepare(key);
				showPanel(null);
				player.onInterrupt = task.cancel;
				player.beginStream(key);
				const failures = [];
				let started = false;
				try {
					for (const req of requests) {
						signal.throwIfAborted();
						if (started) await waitForPreviewSlot(signal);
						signal.throwIfAborted();
						if (player.key !== key) return;
						try {
							let url = req.url, duration = 0, bubbleText = req.bubbleText;
							if (!url) {
								const resp = await settingsFetch("api/dsh-gsv-tts/" + req.path, {
									method:"POST", headers:{ "Content-Type":"application/json" },
									body:JSON.stringify(req.body), signal
								});
								const data = await resp.json().catch(() => ({}));
								if (!resp.ok || !data.audioUrl) throw new Error(data.message || "HTTP " + resp.status);
								url = data.audioUrl;
								bubbleText = data.bubbleText;
								duration = data.audioLen || 0;
							}
							signal.throwIfAborted();
							if (player.key !== key || microphoneActive()) return;
							if (started) player.push(key, [{ url, duration, bubbleText, cues:req.cues }]);
							else player._start(key, [{ url, duration, bubbleText, cues:req.cues }], { loop });
							started = true;
						} catch (e) {
							signal.throwIfAborted();
							failures.push(String(e?.message || e));
							if (failures.length >= 2 && !started) break;
						}
					}
					if (failures.length) setPreviewError({ key, message:[...new Set(failures)].join(" · ") });
				} catch (e) {
					if (!signal.aborted) setPreviewError({ key, message:String(e?.message || e) });
				} finally {
					if (activeSpeak === ac) activeSpeak = null;
					// An earlier request can finish after stop → replay with the same key.
					if (previewTask.current === task) {
						if (player.key === key && (!started || signal.aborted)) {
							previewTask.current = null;
							player.stop();
						} else player.endStream(key);
					}
				}
			};
			const cloudRequest = id => ({ path:"provider/preview", body:{ voice:id, provider } });
			const cloudPreview = id => preview("cloud:" + id, [cloudRequest(id)]);
			const cloudPreviewAll = () => preview("cloud:all", cloudVoices.map(v => cloudRequest(v.id)));
			const localRequest = v => ({ path:"preview", body:{
				sample:view === "voice" ? testLine.trim() : "",
				language:v.source === "registry" && v.id === "en-hebang" ? "en" : "zh",
				voice:{
				name:v.name, speakerAudioPath:v.speakerAudioPath, promptAudioPath:v.promptAudioPath,
				promptText:v.promptText, speakerMix:v.speakerMix, noiseScale:v.noiseScale ?? undefined
			} } });
			const previewKey = (i, name) => "preview:" + i + ":" + (name || "");
			const previewOne = i => {
				const v = draft.voices?.[i];
				if (v) return preview(previewKey(i, v.name), [localRequest(v)]);
			};
			const previewAll = () => preview("preview:all", (draft.voices || []).map(localRequest), true);
			const dirty = draft !== null && JSON.stringify(draft) !== valueJson;
			if (draft === null) return null;
			if (snapshot && snapshot.error) {
				return jsx.jsx("div", { style: { color: "var(--dsw-alias-danger, #e5484d)", fontSize: 12, marginTop: 6 }, children: t("cardLoadFailed") + "：" + snapshot.error });
			}
			if (snapshot && snapshot.status === "unavailable") {
				return jsx.jsx("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: 12, marginTop: 6 }, children: t("cardUnavailable") });
			}
			if (snapshot && snapshot.status === "loading") {
				return jsx.jsx("div", { style: { color: "var(--dsw-alias-label-tertiary)", fontSize: 12, marginTop: 6 }, children: t("cardLoading") });
			}
			const voiceOptions = provider === "custom" ? [] : caps.voiceSource !== "presets"
				? cloudVoices.map((v) => ({ id: v.id, label: provider === "edge" ? v.name + " (" + v.id + ")" : v.name }))
				: (draft.voices || []).map((v) => ({ id: v.name, label: v.name }));
			if (provider === "edge" && voiceOptions.length && draft.defaultVoice && !voiceOptions.some(o => o.id === draft.defaultVoice)) {
				voiceOptions.unshift({ id: draft.defaultVoice, label: draft.defaultVoice });
			}
			// 当前生效音色：显式选择优先，空则取第一个（与朗读实际行为一致）
			const effectiveVoice = draft.defaultVoice || (voiceOptions.length ? voiceOptions[0].id : "");
			const currentLabel = voiceOptions.find((o) => o.id === effectiveVoice)?.label || "";
			const patchField = (field, next) => setDraft({ ...draft, [field]: next });
			const patchVoice = (index, field, next) => {
				const voices = (draft.voices || []).map((v, i) => i === index ? { ...v, [field]: next } : v);
				patchField("voices", voices);
			};
			const addVoice = event => {
				const card = event.currentTarget.closest("section");
				patchField("voices", [...(draft.voices || []), { name: "", speakerAudioPath: "", promptAudioPath: "", promptText: "" }]);
				requestAnimationFrame(() => {
					const row = card?.querySelector("details:last-of-type");
					if (row) { row.open = true; row.querySelector("input")?.focus(); }
				});
			};
			const removeVoice = (index) => patchField("voices", (draft.voices || []).filter((_, i) => i !== index));
			// 融合参数在 UI 里按「路径=权重」多行文本编辑，解析失败的行忽略
			const formatMix = (voice) => Object.entries(voice && voice.speakerMix ? voice.speakerMix : {}).map(([path, weight]) => path + "=" + weight).join("\n");
			const parseMix = (text) => {
				const mix = {};
				for (const line of String(text || "").split(/\r?\n/)) {
					const trimmed = line.trim();
					if (!trimmed) continue;
					const eq = trimmed.lastIndexOf("=");
					if (eq <= 0) continue;
					const path = trimmed.slice(0, eq).trim();
					const weight = Number(trimmed.slice(eq + 1).trim());
					if (path && Number.isFinite(weight) && weight > 0) mix[path] = weight;
				}
				return Object.keys(mix).length ? mix : undefined;
			};
			const toggleAdvanced = (i) => {
				if (advancedOpen === i) { setAdvancedOpen(null); setMixDraft(null); return; }
				const voice = (draft.voices || [])[i];
				setAdvancedOpen(i);
				setMixDraft({ index: i, text: formatMix(voice) });
			};
			const batchActive = player.isActive("preview:all");
			const batchProgress = batchActive ? player.progress() : null;
			const batchProgressText = batchProgress
				? formatTime(batchProgress.elapsed) + " / " + formatTime(batchProgress.total) + " · " + (batchProgress.index + 1) + "/" + batchProgress.count + " 🔁"
				: null;
			const save = async () => {
				setSaving(true);
				setError(null);
				try {
					if (draft.apiUrl !== value.apiUrl && !engineAddress(draft.apiUrl)) throw new Error(t("field.addressError"));
					const base = (snapshot && snapshot.base) || {};
					let rejected = 0;
					for (const field of ["apiUrl", "autoPlay", "liveReply", "interruptOnNew",
						"deepseekApiKey", "deepseekApiKeyEnv", "deepseekAutoCharsPerDay",
						"customBaseUrl", "customModel", "customKeyRef", "customInstructions", "customFormat", "customNarrationConcurrency",
						"gsvSpeed", "gsvModelManifest", "lexicon", "timeout", "installDir", "voices"]) {
						const next = field === "deepseekApiKey" ? (draft.deepseekApiKey ?? "") : field === "deepseekApiKeyEnv" ? (draft.deepseekApiKeyEnv ?? "") : field === "lexicon" ? (draft.lexicon ?? "") : draft[field];
						if (next === undefined || JSON.stringify(draft[field]) === JSON.stringify(value[field])) continue;
						const baseVal = base[field];
						// DSH 0.2：set/unset 返回宿主是否接受写入（false = 被拒绝），需要显式提示
						const accepted = baseVal !== void 0 && JSON.stringify(next) === JSON.stringify(baseVal)
							? await scope.unset(field)
							: await scope.set(field, next);
						if (accepted === false) rejected += 1;
					}
					if (rejected > 0) setError(t("saveRejected"));
					else if ((draft.defaultVoice ?? "") !== (value.defaultVoice ?? "")) {
						await persistVoice(provider, draft.defaultVoice ?? "");
					}
				} catch (e) {
					setError(String((e && e.message) || e));
				} finally {
					setSaving(false);
				}
			};
			const selectedIndex = voiceOptions.findIndex(item => item.id === effectiveVoice);
			const changedVoices = JSON.stringify(draft.voices || []) !== JSON.stringify(value.voices || []);
			const marketChanged = changedVoices || draft.installDir !== value.installDir;
			const marketLocked = !writable || !!marketBusy || marketChanged || saving || changingVoice;
			const inputStyle = {};
			const labelStyle = { display:"block", color:"var(--muted)", fontSize:12, margin:"10px 0 4px" };
			const linkBtn = { color:"var(--accent)",fontSize:12,fontWeight:550 };
			const dangerBtn = { color:"var(--alert)",fontSize:12 };
			const heading = (icon,title) => jsx.jsxs("div",{className:"_gs_title",children:[soundIcon(icon),t(title)]});
			return jsx.jsxs("div",{children:[
				!writable && jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 6 }, children: t("readOnly") }),
				(view === "reading" || view === "voice") && jsx.jsxs("section",{className:"_gs_card",children:[
					jsx.jsxs("div",{className:"_gs_row _gs_between",children:[
						heading("voice","currentVoice"),
						jsx.jsxs("button",{type:"button",className:"_gs_link",onClick:()=>setView("engine"),
							children:[descriptor.i18nKey ? t(descriptor.i18nKey) : descriptor.label," · ",t("tab.engine")," →"]})
					]}),
						jsx.jsx("label",{htmlFor:"_gs_default",style:labelStyle,children:caps.voiceSource !== "presets" ? t("field.cloudVoice") : t("field.defaultVoice")}),
						jsx.jsxs("div",{className:"_gs_row",children:[
				voiceOptions.length > 0
					? jsx.jsx("select", { id:"_gs_default", style:{flex:"1 1 135px",width:"auto"}, disabled: !writable || changingVoice || saving, value: effectiveVoice, onChange: (e) => {
						const voice = e.target.value;
						if (provider === "gsv" && !(value.voices || []).some(preset => preset.name === voice)) patchField("defaultVoice", voice);
						else void changeVoice(provider, voice);
					}, children: [
						...voiceOptions.map((o) => jsx.jsx("option", { key: o.id, value: o.id, children: o.label }))
					] })
					: jsx.jsx("input", { id:"_gs_default", style:{flex:"1 1 135px",width:"auto"}, disabled: !writable, value: draft.defaultVoice ?? "", placeholder: t("field.defaultVoiceHint"), onChange: (e) => patchField("defaultVoice", e.target.value) }),
							caps.voiceSource === "presets" && selectedIndex>=0 && jsx.jsxs("button",{
								type:"button",className:"_gs_btn _gs_primary _gs_preview",onClick:()=>previewOne(selectedIndex),
								children:[soundIcon(player.isActive(previewKey(selectedIndex,effectiveVoice))?"stop":"play",15),player.isActive(previewKey(selectedIndex,effectiveVoice))?t("stop"):t("voice.preview")]
							}),
							caps.voiceSource === "presets" && selectedIndex<0 && view === "reading" && jsx.jsx("button",{type:"button",className:"_gs_btn",onClick:()=>setView("voice"),children:t("tab.voice")}),
							caps.voiceSource !== "presets" && jsx.jsxs("button",{
								type:"button",className:"_gs_btn _gs_primary _gs_preview",disabled:!effectiveVoice,onClick:()=>cloudPreview(effectiveVoice),
								children:[soundIcon(player.isActive("cloud:"+effectiveVoice)?"stop":"play",15),player.isActive("cloud:"+effectiveVoice)?t("stop"):t("voice.preview")]
							})
						]}),
						provider === "edge" && view === "reading" && jsx.jsxs("div",{className:"_gs_row _gs_between",style:{marginTop:8},children:[
							jsx.jsx("span",{className:"_gs_hint",children:t("quick.listen")}),
							jsx.jsx("button",{type:"button",className:"_gs_link",onClick:()=>preview("preview:welcome",[welcomeClip]),children:t(player.isActive("preview:welcome")?"stop":"quick.sample")})
						]}),
						provider === "gsv" && player.state==="loading" && player.key?.startsWith("preview:")
							? jsx.jsx(PreviewWait,{},player.key)
							: provider === "gsv" && view === "reading" && jsx.jsx("div",{className:"_gs_hint",
							children:t(selectedIndex<0?"quick.noPreset":"quick.local")}),
						view==="voice" && cloudVoices.length>1 && jsx.jsx("button",{type:"button",onClick:cloudPreviewAll,style:linkBtn,
							children:player.isActive("cloud:all")?t("stop"):t("voice.previewAllSeq")}),
						view==="voice" && draft.voices?.length>0 && jsx.jsxs("details",{className:"_gs_audition",children:[
							jsx.jsxs("summary",{children:[t("voice.audition"),testLine.trim() && jsx.jsx("small",{children:testLine.trim()})]}),
							jsx.jsx("input",{type:"text","aria-label":t("voice.audition"),maxLength:120,placeholder:t("voice.example"),
								value:testLine,onChange:e=>{stopPreview();setTestLine(e.target.value);}}),
							jsx.jsxs("div",{className:"_gs_row",children:[
								...[[t("voice.resetLine"),""],[t("voice.mood"),"真的吗？太好了！我还以为你不会来了呢。"],
									[t("voice.poly"),"重庆的银行行长说，这条路很长，我们可以重新走一遍。"],
									[t("voice.short"),"好。"],["English","Hi, welcome back. How was your day?"]].map(([label,line])=>
									jsx.jsx("button",{type:"button",className:"_gs_link","aria-pressed":testLine===line,
										onClick:()=>{stopPreview();setTestLine(line);},children:label},label))
							]}),
							jsx.jsx("div",{className:"_gs_hint",children:t("voice.once")})
						]}),
						previewError && !previewError.key.startsWith("market:") && jsx.jsxs("div",{role:"alert",style:dangerBtn,children:[
							previewError.message,
							jsx.jsx("button",{type:"button",className:"_gs_link",onClick:()=>setView("engine"),children:t("tab.engine")+" →"})
						]})
					]}),
				view === "pets" && jsx.jsx(PetSettings,{t,listen:()=>preview("preview:welcome",[welcomeClip])}),
				view === "reading" && jsx.jsxs(react.Fragment,{children:[
					jsx.jsxs("section",{className:"_gs_card",children:[
						heading("auto","title.play"),
				jsx.jsx("label", { style: { ...labelStyle, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }, children: jsx.jsxs(react.Fragment, { children: [
					jsx.jsx("input", { type: "checkbox", disabled: !writable, checked: !!draft.autoPlay, onChange: (e) => patchField("autoPlay", e.target.checked) }),
					t("field.autoPlay")
				] }) }),
				jsx.jsxs("label", { style: labelStyle, children: [
					jsx.jsx("input", { type: "checkbox", disabled: !writable || !draft.autoPlay, checked: !!draft.liveReply,
						onChange: e => patchField("liveReply", e.target.checked) }), t("field.liveReply")
				] }),
				provider === "deepseek" && jsx.jsxs("label", { style: labelStyle, children: [
					t("field.deepseekBudget"), jsx.jsx("input", { type: "number", min: 0, step: 1, style: inputStyle,
						disabled: !writable, value: draft.deepseekAutoCharsPerDay ?? "",
						onChange: e => patchField("deepseekAutoCharsPerDay", e.target.value === "" ? null : Number(e.target.value)) })
				] }),
				jsx.jsx("label", { style: { ...labelStyle, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }, children: jsx.jsxs(react.Fragment, { children: [
					jsx.jsx("input", { type: "checkbox", disabled: !writable, checked: draft.interruptOnNew !== false, onChange: (e) => patchField("interruptOnNew", e.target.checked) }),
					t("field.interruptOnNew")
				] }) }),
				jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 2 }, children: t("field.interruptOnNewHint") }),
				jsx.jsx("button",{type:"button",className:"_gs_link",style:{marginTop:10},onClick:()=>setView("pets"),children:t("tab.pets")+" →"}),
					]}),
					jsx.jsxs("details",{className:"_gs_card",children:[
						jsx.jsx("summary",{children:t("field.usage")}),
				jsx.jsx("button", { type: "button", style: linkBtn, onClick: async () => {
					try { setSpeechMetrics(await (await settingsFetch("api/dsh-gsv-tts/metrics")).json()); }
					catch (error) { setSpeechMetrics({ message: String(error) }); }
				}, children: t("field.usage") }),
				speechMetrics && jsx.jsx("pre", { style: { whiteSpace: "pre-wrap", fontSize: 12 }, children:
					speechMetrics.message || [
						speechMetrics.day + " · DeepSeek: " + speechMetrics.deepseekCharacters + " (" +
							speechMetrics.deepseekAutomaticCharacters + " auto)",
						...(speechMetrics.providers || []).map(metric => metric.provider +
							" · first P50/P95: " + (metric.firstAudioP50 ?? "—") + "/" + (metric.firstAudioP95 ?? "—") +
							" ms · cancel P95: " + (metric.cancelP95 ?? "—") + " ms · cache: " + metric.cacheHits +
							" · cancelled: " + (metric.cancellationRate == null ? "—" : Math.round(metric.cancellationRate * 100) + "%") +
							" · errors: " + metric.failed)
					].join("\n")
				}),
					]})
				]}),
				view === "voice" && jsx.jsxs(react.Fragment,{children:[
					caps.voiceSource === "presets" && jsx.jsxs("section",{className:"_gs_card","aria-busy":!!marketBusy,inert:marketBusy ? true : undefined,children:[
						heading("voice","title.voice"),
						jsx.jsx("span",{className:"_gs_hint",children:t("field.voices")}),
					(draft.voices || []).map((v, i) => {
						const isReg = v.source === "registry"; // 市场安装来源（可编辑，卸载走市场）
							return jsx.jsxs("details",{className:"_gs_preset",children:[
								jsx.jsxs("summary",{children:[
									jsx.jsx("span",{className:"_gs_avatar","aria-hidden":true,children:Array.from(v.name||"+")[0]}),
									v.name || t("voice.name"),
									v.name && v.name===effectiveVoice && jsx.jsx("span",{className:"_gs_badge",children:t("field.defaultVoice")})
								]}),
								jsx.jsxs("label",{style:labelStyle,children:[t("voice.name"),jsx.jsx("input", { style: inputStyle, disabled: !writable, value: v.name ?? "", placeholder: t("voice.name"), onChange: (e) => patchVoice(i, "name", e.target.value) })]}),
								jsx.jsxs("label",{style:labelStyle,children:[t("voice.speaker"),jsx.jsx("input", { style: { ...inputStyle, marginTop: 4 }, disabled: !writable, value: v.speakerAudioPath ?? "", placeholder: t("voice.speaker"), onChange: (e) => patchVoice(i, "speakerAudioPath", e.target.value) })]}),
								jsx.jsxs("label",{style:labelStyle,children:[t("voice.prompt"),jsx.jsx("input", { style: { ...inputStyle, marginTop: 4 }, disabled: !writable, value: v.promptAudioPath ?? "", placeholder: t("voice.prompt"), onChange: (e) => patchVoice(i, "promptAudioPath", e.target.value) })]}),
								jsx.jsxs("label",{style:labelStyle,children:[t("voice.promptText"),jsx.jsx("input", { style: { ...inputStyle, marginTop: 4 }, disabled: !writable, value: v.promptText ?? "", placeholder: t("voice.promptText"), onChange: (e) => patchVoice(i, "promptText", e.target.value) })]}),
							jsx.jsx("div", { style: { display: "flex", flexWrap:"wrap", gap: 10, marginTop: 6, alignItems: "center" }, children: [
								jsx.jsx("button", { type: "button", onClick: () => previewOne(i), style: linkBtn, children: (player.isActive(previewKey(i, v.name)) ? t("stop") : t("voice.preview")) }),
								jsx.jsx("button", { type: "button", disabled: !writable, onClick: () => toggleAdvanced(i), style: linkBtn, children: advancedOpen === i ? t("voice.advancedHide") : t("voice.advanced") }),
								isReg ? jsx.jsxs(react.Fragment, { children: [
									jsx.jsx("span", { style: { color: "var(--muted)", fontSize: 12 }, children: t("market.registryTag") }),
									writable && jsx.jsx("button", { type: "button", disabled: marketLocked, onClick: () => market.setAction({kind:"remove",id:v.id,slot:"preset"}), style: dangerBtn, children: marketBusy === "remove:" + v.id ? "…" : t("market.uninstall") })
								] }) : (writable && jsx.jsx("button", { type: "button", onClick: () => removeVoice(i), style: { cursor: "pointer", border: "none", background: "0 0", color: "var(--muted)", fontSize: 12, padding: 0 }, children: t("voice.remove") }))
							] }),
						isReg && marketRemovePrompt(t,market,v,marketLocked,"preset",v.name===effectiveVoice),
						isReg && market.action?.slot === "preset" && marketNotice(market,v.id),
						advancedOpen === i && jsx.jsxs("div", { style: { borderTop: "1px dashed var(--dsw-alias-border-l2)", marginTop: 8, paddingTop: 8 }, children: [
							isReg && jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginBottom: 6 }, children: t("voice.registryEditable") }),
							jsx.jsx("div", { style: { fontWeight: 600, fontSize: 12, color: "var(--dsw-alias-label-primary)" }, children: t("voice.mixTitle") }),
							jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 2 }, children: t("voice.mixDesc") }),
							jsx.jsx("textarea", { style: { ...inputStyle, marginTop: 4, minHeight: 56, fontFamily: "ui-monospace, Consolas, monospace", lineHeight: 1.5 }, disabled: !writable, value: mixDraft && mixDraft.index === i ? mixDraft.text : formatMix(v), placeholder: t("voice.mixPlaceholder"), onChange: (e) => { const text = e.target.value; setMixDraft({ index: i, text }); patchVoice(i, "speakerMix", parseMix(text)); } }),
							jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 4 }, children: t("voice.mixHint") }),
							jsx.jsx("div", { style: { fontWeight: 600, fontSize: 12, color: "var(--dsw-alias-label-primary)", marginTop: 10 }, children: t("voice.noiseTitle") }),
							jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 2 }, children: t("voice.noiseDesc") }),
							jsx.jsxs("div", { style: { display: "flex", gap: 8, alignItems: "center", marginTop: 4 }, children: [
								jsx.jsx("input", { type: "number", min: 0, max: 2, step: 0.05, style: { ...inputStyle, width: 120 }, disabled: !writable, value: v.noiseScale ?? "", placeholder: t("voice.noiseDefault"), onChange: (e) => patchVoice(i, "noiseScale", e.target.value === "" ? undefined : Number(e.target.value)) }),
								jsx.jsx("button", { type: "button", disabled: !writable || v.noiseScale === undefined, onClick: () => patchVoice(i, "noiseScale", undefined), style: linkBtn, children: t("voice.noiseReset") })
							] })
						] })
						] }, i);
					}),
						jsx.jsxs("div",{className:"_gs_row _gs_between",children:[
							writable && jsx.jsx("button",{type:"button",className:"_gs_btn",onClick:addVoice,children:"+ "+t("voice.add")}),
					(draft.voices || []).length > 0 && jsx.jsx("div", { style: { display: "flex", alignItems: "center", gap: 8, marginTop: 8 }, children: [
						jsx.jsx("button", { type: "button", onClick: previewAll, style: { cursor: "pointer", border: "none", background: "0 0", color: "var(--accent)", fontSize: 13, padding: 0 }, children: (batchActive ? t("stop") : t("voice.previewAll")) }),
						batchProgressText !== null && jsx.jsx("span", { className: "_gsv_progress", children: batchProgressText })
					] }),
						]})
					]}),
					jsx.jsx(VoiceMarket,{ t, market, presets:draft.voices||[], provider, current:effectiveVoice,
						locked:marketLocked, changed:marketChanged, canSwitch:writable&&!changingVoice&&!saving,
						switchProvider, changeVoice, preview, previewError, localRequest }),
					jsx.jsxs("details",{className:"_gs_card",children:[
						jsx.jsxs("summary",{children:[soundIcon("book"),t("field.lexicon")]}),
				jsx.jsx("textarea", { "aria-label":t("field.lexicon"), style: { ...inputStyle, minHeight: 64, fontFamily: "ui-monospace, Consolas, monospace", lineHeight: 1.5 }, disabled: !writable, value: draft.lexicon ?? "", placeholder: t("field.lexiconHint"), onChange: (e) => patchField("lexicon", e.target.value) }),
				jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 4 }, children: t("field.lexiconDesc") }),
					]}),
				]}),
				view === "engine" && jsx.jsxs(react.Fragment,{children:[
					jsx.jsxs("section",{className:"_gs_card",children:[
						jsx.jsxs("div",{className:"_gs_row _gs_between",children:[
							heading("engine","title.engine"),
							jsx.jsx("span",{className:"_gs_hint",children:t("title.hint")})
						]}),
						jsx.jsx("div",{className:"_gs_modes",children:providerCatalog.map(p => jsx.jsx("button",{
							type:"button",disabled:!writable || saving || changingVoice, onClick:()=>switchProvider(p.id),
							"aria-pressed":provider===p.id, children:p.i18nKey ? t(p.i18nKey) : p.label
						},p.id))}),
				jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 4 }, children: provider === "deepseek" ? t("mode.officialDesc") : provider === "edge" ? t("mode.quickDesc") : provider === "custom" ? descriptor.description : t("mode.proDesc") }),
				caps.network && providerHealth !== null && jsx.jsx("div", { style: { fontSize: 12, marginTop: 4, color: providerHealth.available ? "var(--accent)" : "var(--alert)" }, children: providerHealth.available ? t("mode.healthOk") : (providerHealth.rateLimited ? t("mode.healthBusy") : (providerHealth.message || t("mode.healthDown"))) }),
				caps.network && providerHealth !== null && !providerHealth.available && jsx.jsx("button", { type: "button", disabled: !writable || saving || changingVoice, onClick: () => switchProvider("gsv"), style: linkBtn, children: t("mode.switchPro") }),
				caps.needsKey && jsx.jsx(react.Fragment, { children: [
					jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 6 }, children: t("field.apiKeyReuse") }),
					jsx.jsx("label", { style: labelStyle, children: t("field.apiKey") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, type: "password", value: draft.deepseekApiKey ?? "", placeholder: t("field.apiKeyHint"), onChange: (e) => patchField("deepseekApiKey", e.target.value) }),
					jsx.jsx("label", { style: labelStyle, children: t("field.apiKeyRef") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, value: draft.deepseekApiKeyEnv ?? "", placeholder: "DEEPSEEK_API_KEY", onChange: (e) => patchField("deepseekApiKeyEnv", e.target.value) }),
					jsx.jsx("div", { style: { color: "var(--muted)", fontSize: 12, marginTop: 4 }, children: t("field.apiKeyRefHint") })
				] }),
				provider === "custom" && jsx.jsxs(react.Fragment, { children: [
					...[
						["customBaseUrl", "Base URL", "http://127.0.0.1:8880/v1"],
						["customModel", "TTS model", "kokoro"],
						["customKeyRef", "Credential reference", "CUSTOM_TTS_API_KEY"],
						["customInstructions", "Voice instructions", ""],
					].map(([field, label, placeholder]) => jsx.jsxs("label", { style: labelStyle, children: [
						label, jsx.jsx("input", { style: inputStyle, disabled: !writable, value: draft[field] ?? "",
							placeholder, onChange: e => patchField(field, e.target.value) })
					] }, field)),
					jsx.jsxs("label", { style: labelStyle, children: ["Response format",
						jsx.jsxs("select", { style: inputStyle, disabled: !writable, value: draft.customFormat ?? "pcm",
							onChange: e => patchField("customFormat", e.target.value), children: [
								jsx.jsx("option", { value: "pcm", children: "PCM (24 kHz)" }),
								jsx.jsx("option", { value: "wav", children: "WAV" }),
								jsx.jsx("option", { value: "mp3", children: "MP3" })
							] })
					] }),
					jsx.jsxs("label", { style: labelStyle, children: [t("field.customNarrationConcurrency"),
						jsx.jsx("select", { style: inputStyle, disabled: !writable, value: draft.customNarrationConcurrency ?? 2,
							onChange: e => patchField("customNarrationConcurrency", Number(e.target.value)),
							children: [1, 2, 3, 4].map(value => jsx.jsx("option", { value, children: String(value) }, value)) })
					] })
				] }),
					]}),
					children,
					caps.voiceSource === "presets" && jsx.jsxs("details",{className:"_gs_card",children:[
						jsx.jsxs("summary",{children:[soundIcon("engine"),t("title.local")]}),
					jsx.jsx("label", { style: labelStyle, children: t("field.apiUrl") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, value: draft.apiUrl ?? "", placeholder: t("field.apiUrlHint"), onChange: (e) => patchField("apiUrl", e.target.value) }),
					jsx.jsx("label", { style: labelStyle, children: t("field.timeout") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, type: "number", value: draft.timeout ?? 30000, onChange: (e) => patchField("timeout", Number(e.target.value)) }),
					jsx.jsx("label", { style: labelStyle, children: t("field.installDir") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, value: draft.installDir ?? "", onChange: (e) => patchField("installDir", e.target.value) }),
					jsx.jsx("label", { style: labelStyle, children: t("field.synthesisSpeed") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, type: "number", min: .5, max: 2, step: .1,
						value: draft.gsvSpeed ?? 1, onChange: e => patchField("gsvSpeed", Number(e.target.value)) }),
					jsx.jsx("label", { style: labelStyle, children: t("field.modelManifest") }),
					jsx.jsx("input", { style: inputStyle, disabled: !writable, value: draft.gsvModelManifest ?? "",
						onChange: e => patchField("gsvModelManifest", e.target.value) }),
					jsx.jsx("button", { type: "button", style: linkBtn, onClick: async () => {
						try {
							const response = await settingsFetch("api/dsh-gsv-tts/engine/model-integrity");
							const result = await response.json();
							setModelIntegrity(result.verified ? result.version + " · SHA-256 ✓ × " + result.checked
								: result.message || "No manifest configured");
						} catch (error) { setModelIntegrity(String(error)); }
					}, children: t("field.modelIntegrity") }),
					modelIntegrity && jsx.jsx("div", { role: "status", children: modelIntegrity })
				] }),
				]}),
				(dirty || error !== null) && jsx.jsxs("div",{className:"_gs_save",children:[
					jsx.jsx("button",{type:"button",disabled:!writable || saving || changingVoice,onClick:save,className:"_gs_btn _gs_primary",children:saving?t("saving"):t("save")}),
					dirty && jsx.jsx("button",{type:"button",onClick:()=>setDraft(structuredClone(value)),style:linkBtn,children:t("discard")}),
					dirty && jsx.jsx("span", { style: { color: "var(--muted)", fontSize: 12 }, children: t("unsaved") }),
					error !== null && jsx.jsx("span", { style: { color: "var(--dsw-alias-danger, #e5484d)", fontSize: 12 }, children: error })
				] })
			] });
		}
		// All probes are explicit. Changing the connection form never contacts the entered service.
		function EngineWizard({ t, scope, status, engineMode, switchEngineMode, toggle, busy, refresh, setView, snap }) {
			const zh = /[\u3400-\u9fff]/.test(t("engineTitle"));
			const tr = (cn, en) => zh ? cn : en;
			const config = snap?.value || {};
			const localUrl = "http://localhost:9880";
			const savedUrl = config.apiUrl ?? localUrl;
			const [report, setReport] = react.useState(null);
			const [checking, setChecking] = react.useState(false);
			const [error, setError] = react.useState("");
			const [editor, setEditor] = react.useState(null);
			const [saving, setSaving] = react.useState(false);
			const [copied, setCopied] = react.useState("");
			const [operation, setOperation] = react.useState("");
			const request = react.useRef(null);
			const configKey = JSON.stringify([savedUrl, config.installDir, config.gsvModelManifest, config.defaultVoice, config.voices]);
			const lastConfig = react.useRef(configKey);
			react.useEffect(() => {
				if (lastConfig.current !== configKey) {
					lastConfig.current = configKey;
					setReport(null);
					setError("");
					setChecking(false);
					setCopied("");
					setOperation("");
					setEditor(null);
				}
				return () => {
					lastConfig.current = null;
					request.current?.abort();
					request.current = null;
				};
			}, [configKey]);

			const saved = engineAddress(savedUrl);
			const external = report?.external || saved?.local === false;
			const selected = editor?.external ?? external;
			const locked = !!(checking || busy || saving || status.busy || status.loading);
			const connected = !!status.running;
			const runningHere = !!(connected && !external);
			const canChange = !!snap?.writable && !runningHere && !locked;
			function edit(remote) {
				if (!canChange) return;
				setError("");
				setCopied("");
				setEditor({ external: remote, url: remote === external && saved ? savedUrl : remote ? "" : localUrl });
			}
			async function saveAddress() {
				const parsed = engineAddress(editor.url);
				if (!canChange || !parsed || parsed.local === editor.external) return;
				setSaving(true);
				setError("");
				try {
					if (await scope.set("apiUrl", editor.url.trim()) === false) throw new Error();
					setReport(null);
					setEditor(null);
					await refresh();
				} catch { setError(tr("保存失败，请检查设置权限后重试。", "Could not save. Check your settings permissions and retry.")); }
				finally { setSaving(false); }
			}
			async function inspect(afterToggle = false) {
				if (request.current || (locked && !afterToggle)) return;
				const controller = new AbortController();
				request.current = controller;
				const deadline = setTimeout(() => controller.abort(), 12000);
				setChecking(true);
				setCopied("");
				setError("");
				if (!afterToggle) setOperation("");
				try {
					const response = await pluginFetch("api/dsh-gsv-tts/engine/diagnostics", { signal: controller.signal, cache: "no-store" });
					if (!response.ok) throw response.status;
					const data = await response.json();
					if (!Array.isArray(data?.checks) || !Array.isArray(data?.hardware?.gpus) || !data?.next) throw 404;
					if (request.current !== controller) return;
					setReport(data);
					if (!afterToggle && !!data.running !== !!status.running) await refresh();
				} catch (code) {
					if (request.current !== controller) return;
					setReport(null);
					setError(code === 429 ? tr("另一次检测正在进行，请稍后重试。", "Another check is running. Try again shortly.")
						: code === 504 || controller.signal.aborted ? tr("检测超时，请确认安装盘可用后重试。", "Check timed out. Check the install drive and retry.")
						: code === 404 ? tr("未找到诊断接口，请更新插件并重启 DSH。", "Diagnostics unavailable. Update the plugin and restart DSH.")
						: tr("未能完成检测，请检查安装目录和引擎地址后重试。", "Check the install folder and engine URL, then retry."));
				} finally {
					clearTimeout(deadline);
					if (request.current === controller) {
						request.current = null;
						setChecking(false);
					}
				}
			}
			async function operate() {
				if (locked || external || !report || report.running !== !!status.running || !(report.canStart || report.running)) return;
				setOperation(report.running ? "stop" : "start");
				await toggle();
				if (lastConfig.current === configKey) await inspect(true);
			}
			async function changeMode(mode) {
				if (!modeEnabled) return;
				const starting = mode === "always" && canStart;
				if (starting) setOperation("start");
				await switchEngineMode(mode);
				if (starting && lastConfig.current === configKey) await inspect(true);
			}
			async function copy(text, id) {
				try {
					await navigator.clipboard.writeText(text);
					setCopied(id);
				} catch { setCopied("manual:" + id); }
			}
			const installer = tr(
				"请调用 tts_setup_engine 安装本机 GSV 语音引擎。请先让我确认安装目录并授权，再安装依赖。若缺少模型，请告诉我文件名和放置目录。",
				"Please run tts_setup_engine to install the local GSV speech engine. Ask me to confirm the folder and approve installation first. Tell me which model files are missing and where to put them."
			);
			const checks = report?.checks || [];
			const check = id => checks.find(item => item.id === id);
			const missing = external ? [] : report?.missingModels || [];
			const next = report?.next;
			const needsDir = next === "settings" && check("disk")?.status === "fail";
			const trialFailed = check("service")?.status === "warn";
			const hardware = report?.hardware;
			const isMatched = !!report && report.running === !!status.running;
			const canStart = isMatched && report.canStart && !external;
			const canStop = isMatched && runningHere;
			const modeEnabled = snap?.writable && (canStart || canStop || engineMode === "always") && !locked;
			const [heading, lead] = !report ? [
				tr(external ? "检查外部连接" : "检查本机环境", external ? "Check connection" : "Check this computer"),
				external ? tr("验证已保存的服务地址。引擎和模型由服务端管理。", "Check the saved URL. The server manages its engine and models.")
					: tr("检查硬件、安装环境和模型文件。检测不会安装或启动引擎。", "Inspect hardware, dependencies and models. This won’t install or start anything.")
			] : zh ? [report.summary, report.action] : ({
				settings: needsDir ? ["Folder not writable", "Choose a writable install folder in voice settings."]
					: ["Check the service URL", "Check the URL and port. Start an external service on its server."],
				retry: ["Install prerequisites", "Install the missing tools below, restart DSH and check again."],
				install: ["Ready to install", "Paste the request into DSH chat and approve the folder. Supply model weights separately."],
				models: ["Model files needed", missing.length ? "Place the missing files below in the model folder and check again." : "Check the configured manifest path and verify model integrity."],
				start: ["Ready to start", "The first model load can take a few minutes."],
				wait: ["Installation folder locked", "Wait for installation to finish. If the lock remains, check for an interrupted install."],
				voices: ["Choose a voice", "Get a voice from the market or review the reference audio paths."],
				test: trialFailed ? ["Voice test failed", "Check the reference audio and transcript, then try another line."]
					: ["Engine connected", "Preview the default voice to check pronunciation and volume."]
			})[next] || ["Check the engine", "Review the checks below."];

			const labels = { python: "Python", git: "Git", disk: "Install folder", engine: "Environment", models: "Models",
				gpu: "Compute", service: "Service", voice: "Voice", recent: "Recent error" };
			function detail(item) {
				if (zh) return item.detail;
				const ok = item.status === "ok";
				const failed = item.status === "fail";
				switch (item.id) {
					case "python": return report.pythonVersion || (failed ? "Install Python 3.10 or newer." : "Using the isolated Python environment.");
					case "git": return report.gitVersion || (failed ? "Install Git." : "Needed for setup and updates.");
					case "disk": return ok ? "Writable" : item.detail.includes("不可写") ? "Check folder permissions." : "Free up disk space.";
					case "engine": return ok ? "Source and dependencies found." : "Missing engine or dependencies.";
					case "models": return ok ? "Both weights found." : missing.length ? missing.join(", ") : "Check the manifest path.";
					case "gpu": return item.status === "warn" ? "CUDA inactive. Check the driver and PyTorch."
						: hardware.device || (hardware.gpus.length ? "NVIDIA detected. Start to check actual usage." : "NVIDIA details unavailable.");
					case "service": return ok ? "Connected" : trialFailed ? "Connected, but voice test failed." : "Not connected";
					case "voice": return ok ? (external ? "Check that the server can read the files." : "Voice configured.")
						: item.detail.includes("转写") ? "Add a transcript or use auto-transcription." : "Check the voice name and audio files.";
					case "recent": return [
						["显存", "Free GPU memory and restart the engine."], ["内存", "Free memory and check the system page file."],
						["端口", "Try an unused port."], ["依赖", "Stop the engine and repair it with tts_setup_engine."],
						["磁盘", "Free up disk space."], ["权限", "Check folder permissions."], ["校验", "Verify model integrity."],
						["语音", "Check prompt audio and transcript."], ["超时", "Check the service and network connection."]
					].find(([key]) => item.detail.includes(key))?.[1] || "Check the service and try again.";
					default: return "";
				}
			}

			const btn = (title, click, primary = false, disabled = locked) => jsx.jsx("button", {
				type: "button", className: "_gs_btn" + (primary ? " _gs_primary" : ""), disabled, onClick: click, children: title
			});
			const hint = text => jsx.jsx("div", { className: "_gs_hint", children: text });
			const choices = (name, options, current, choose, disabled) => jsx.jsx("div", {
				role: "group", "aria-label": name, className: "_gw_options",
				children: options.map(([value, title]) => jsx.jsx("button", {
					type: "button", disabled: value !== current && disabled, "aria-pressed": value === current,
					onClick: () => { if (value !== current) return choose(value); }, children: title
				}, String(value)))
			});
			const copyBox = (text, id, title) => jsx.jsxs("div", { className: "_gw_copy", children: [
				jsx.jsx("div", { className: id === "models" ? "_gw_path" : "", children: text }),
				btn(copied === id ? tr("已复制", "Copied") : title, () => copy(text, id), id === "install"),
				copied === "manual:" + id && jsx.jsxs("label", { className: "_gw_manual", children: [
					tr("剪贴板不可用，点选下方文字手动复制。", "Clipboard unavailable. Select the text to copy manually."),
					jsx.jsx("textarea", { readOnly: true, rows: 3, value: text, onFocus: event => event.target.select() })
				] })
			] });
			const row = (label, value, key) => jsx.jsxs("div", { className: "_gw_pair", children: [
				jsx.jsx("span", { children: label }), jsx.jsx("span", { children: value })
			] }, key);
			const gib = mib => Number.isFinite(mib) ? (mib / 1024).toFixed(1) + " GiB" : "—";
			const freeOf = (free, total) => gib(free) + tr(" 可用 / ", " free / ") + gib(total);
			const stage = !report || next === "retry" || next === "settings" ? 0
				: report.running ? 3 : next === "start" ? 2 : 1;
			const steps = external ? [[0, tr("连接服务", "Connect")], [3, tr("音色试听", "Preview")]]
				: [[0, tr("检测", "Check")], [1, tr("安装与模型", "Setup")], [2, tr("启动", "Start")], [3, tr("试听", "Preview")]];
			const addressDraft = editor && engineAddress(editor.url);
			const valid = addressDraft && addressDraft.local !== editor.external;
			const details = checks.filter(item => item.status === "warn" || item.status === "fail");
			const attention = check("recent");
			const statusText = status.phase === "on" ? t("engineStarting") : status.phase === "off" ? t("engineStopping")
				: status.loading ? tr("连接中…", "Connecting…") : connected ? t("engineRunning") : tr("未连接", "Offline");
			const diagnoseLabel = checking ? tr("检测中…", "Checking…") : report || error ? tr("重新检测", "Check again")
				: external ? tr("检测连接", "Check connection") : tr("开始检测", "Run checks");
			return jsx.jsxs("section", { className: "_gs_card _gw", "aria-label": t("engineTitle"), children: [
				jsx.jsxs("div", { className: "_gw_row", children: [
					jsx.jsx("div", { className: "_gs_title", children: "GSV-TTS-Lite" }),
					jsx.jsx("span", { role: "status", className: "_gw_live", "data-live": !!connected, children: statusText })
				] }),
				jsx.jsxs("div", { className: "_gw_row", children: [
					choices(tr("引擎来源", "Engine source"), [[false, tr("本机托管", "Local")], [true, tr("外部服务", "External")]],
						selected, mode => mode === external ? setEditor(null) : edit(mode), !canChange),
					!editor && jsx.jsx("button", { type: "button", className: "_gw_host", disabled: !canChange,
						onClick: () => edit(external), children: (saved?.host || tr("地址无效", "Invalid URL")) + (canChange ? tr(" · 修改", " · Edit") : "") })
				] }),
				editor ? jsx.jsxs("div", { className: "_gw_box", children: [
					jsx.jsxs("label", { children: [
						tr("GSV 服务地址", "GSV service URL"),
						jsx.jsx("input", { type: "url", autoComplete: "off", disabled: locked,
							placeholder: selected ? "https://voice.example.com" : localUrl, value: editor.url,
							onChange: event => setEditor({ ...editor, url: event.target.value }) })
					] }),
					hint(selected ? tr("仅连接可信服务，朗读文本会发送给服务端。请使用不含账号、密码、查询参数和锚点的 HTTP(S) 地址。", "Text goes to this server. Use a trusted HTTP(S) URL without credentials, queries or fragments.")
						: tr("托管服务仅支持 http://localhost 或 http://127.0.0.1 加端口。", "Managed engines use HTTP on localhost or 127.0.0.1 and a port.")),
					selected && addressDraft?.local && hint(tr("本机 HTTP 地址请切回本机托管。已独立启动的引擎会在检测时自动识别。", "For a local HTTP URL use Local. Checks identify independently running engines.")),
					jsx.jsxs("div", { className: "_gw_actions", children: [
						btn(tr("保存地址", "Save URL"), saveAddress, true, !valid || !canChange || editor.url.trim() === savedUrl),
						btn(tr("取消", "Cancel"), () => { setEditor(null); setError(""); })
					] })
				] }) : jsx.jsxs(react.Fragment, { children: [
					jsx.jsx("ol", { className: "_gw_steps", children: steps.map(([id, label], i) =>
						jsx.jsxs("li", { "data-done": stage > id, "aria-current": stage === id ? "step" : undefined,
							children: [jsx.jsx("b", { children: stage > id ? "✓" : i + 1 }), label] }, id)) }),
					jsx.jsxs("div", { className: "_gw_box", "aria-busy": checking, children: [
						jsx.jsx("strong", { role: "status", children: heading }),
						hint(lead),
						next === "retry" && hint([!report.pythonVersion && "Python ≥ 3.10", !report.gitVersion && "Git"].filter(Boolean).join(" · ")),
						next === "install" && !external && jsx.jsxs(react.Fragment, { children: [
							jsx.jsx("div", { className: "_gw_path", children: report.installDir }),
							copyBox(installer, "install", tr("复制安装请求", "Copy setup request")),
							hint(tr("粘贴到 DSH 对话中发送。授权后安装依赖，模型齐备时会自动启动。", "Send it in DSH chat. Setup needs approval and starts the engine if weights are ready."))
						] }),
						!!missing.length && jsx.jsxs("div", { className: "_gw_models", children: [
							jsx.jsx("strong", { children: tr("待补齐的模型", "Missing models") }),
							jsx.jsx("div", { className: "_gw_path", children: missing.join(" · ") }),
							report.modelsDir && copyBox(report.modelsDir, "models", tr("复制模型目录", "Copy folder"))
						] }),
						attention && jsx.jsx("div", { className: "_gw_problem", children: detail(attention) }),
						!attention && operation && !!status.message && !locked && jsx.jsx("div", {
							role: "alert", className: "_gw_problem", children: operation === "start"
								? tr("启动失败，请检查诊断明细、安装目录中的日志和模型文件。", "Start failed. Check the report, engine log and model files.")
								: tr("停止失败，请检查引擎是否由其他进程管理。", "Stop failed. Check whether another process manages the engine.")
						}),
						jsx.jsxs("div", { className: "_gw_actions", children: [
							canStart && btn(t("engineOn"), operate, true),
							next === "voices" && btn(tr("去音色市场", "Voice market"), () => setView("voice"), true),
							next === "test" && btn(tr("去试听", "Preview voice"), () => setView("reading"), true),
							(next === "voices" || needsDir || next === "models" && !missing.length) &&
								btn(t("tab.voice"), () => setView("voice"), next !== "voices"),
							next === "settings" && !needsDir && canChange && btn(tr("修改地址", "Edit URL"), () => edit(external), true),
							btn(diagnoseLabel, () => inspect(), !report || next === "retry" || next === "models" && !!missing.length || next === "wait"),
							canStop && btn(t("engineOff"), operate)
						] }),
						runningHere && hint(report ? tr("切换地址前，请先停止托管引擎。", "Stop the managed engine before changing its address.")
							: tr("请先检测引擎来源，再切换地址。", "Check who manages the engine before changing its address.")),
						report?.external && saved?.local && hint(tr("本机已有独立服务。切换到托管模式前，请先在原程序中停止它并重新检测。", "An independent local engine is running. Stop it in its app, then check again to use managed mode."))
					] }),
					!external && (canStart || canStop || engineMode === "always") && jsx.jsxs("div", { className: "_gw_modes", children: [
						jsx.jsxs("div", { className: "_gw_row", children: [
							jsx.jsx("strong", { children: t("engineMode.title") }),
							choices(t("engineMode.title"), [["eco", tr("按需", "On demand")], ["always", tr("常驻", "Always on")]],
								engineMode, changeMode, !modeEnabled)
						] }),
						hint(engineMode === "always" ? tr("插件加载时自动启动并预热。", "Start and warm up when the plugin loads.")
							: canStart ? tr("小说合成时可按需启动。切到常驻会立即启动。", "Start on demand for narration. Always on starts it now.")
							: tr("小说合成时可按需启动。使用结束后可手动停止。", "Starts on demand for narration. Stop manually when done."))
					] }),
					hardware && jsx.jsxs("div", { className: "_gw_facts", children: [
						jsx.jsxs("div", { className: "_gw_row", children: [
							jsx.jsx("strong", { children: tr("本机硬件", "Local hardware") }),
							hint([hardware.platform, hardware.arch].filter(Boolean).join(" · "))
						] }),
						row("CPU", [hardware.cpu, hardware.threads && hardware.threads + tr(" 线程", " threads")].filter(Boolean).join(" · ") || "—"),
						row(tr("内存", "Memory"), freeOf(hardware.freeMemoryMiB, hardware.memoryMiB)),
						!external && row(tr("安装盘", "Install drive"), gib(hardware.freeDiskMiB) + tr(" 可用", " free")),
						hardware.gpus.length ? hardware.gpus.map((gpu, i) => row("GPU " + i, [gpu.name,
							gpu.totalMiB != null && freeOf(gpu.freeMiB, gpu.totalMiB),
							gpu.driver && tr("驱动 ", "Driver ") + gpu.driver].filter(Boolean).join(" · "), i))
							: row("GPU", tr("未读取到 NVIDIA 信息", "NVIDIA details unavailable")),
						hardware.device && row(t("engineDevice"), hardware.device + (hardware.cudaVersion ? " · CUDA " + hardware.cudaVersion : "")),
						jsx.jsxs("details", { className: "_gw_checks", children: [
							jsx.jsx("summary", { children: tr("诊断明细", "Full report") + " · " +
								(details.length ? details.length + tr(" 项需关注", " to review") : tr("未发现异常", "No issues")) }),
							checks.map(item => row(zh ? item.label : labels[item.id], jsx.jsx("span", {
								"data-level": item.status, children: ({ ok: "✓ ", fail: "× ", warn: "! ", info: "· " })[item.status] + detail(item)
							}), item.id)),
							!external && report.installDir && row(tr("安装目录", "Install folder"), report.installDir)
						] })
					] })
				] }),
				error && jsx.jsx("div", { className: "_gw_problem", role: "alert", children: error })
			] });
		}

		// ─── 引擎设置项（settings.section，与"模型""插件"同级） ───
		function EngineSection({ scope, t }) {
			const [view,setView] = react.useState("reading");
			const [status, setStatus] = react.useState({ loading: true, running: false, busy: false, message: null, phase: "idle" });
			const [modeError, setModeError] = react.useState(null);
			// 当前 TTS 模式（云端模式隐藏本地引擎开关，避免重叠）
			const [snap, setSnap] = react.useState(() => {
				try { return scope.getSnapshot(); } catch { return null; }
			});
			react.useEffect(() => {
				try { return onDeactivate(scope.subscribe(() => setSnap(scope.getSnapshot()))); } catch { return () => {}; }
			}, [scope]);
			const sectionProvider = snap?.value?.provider || (snap?.value?.voices?.length ? "gsv" : "edge");
			const refresh = react.useCallback(async () => {
				try {
					const resp = await pluginFetch("api/dsh-gsv-tts/engine/status");
					const data = await resp.json();
					setStatus((s) => ({ ...s, loading: false, running: !!data.running, message: data.message || null,
						diagnostics: data.diagnostics, missingModels: data.missingModels }));
				} catch (e) {
					setStatus((s) => ({ ...s, loading: false, message: String((e && e.message) || e) }));
				}
			}, []);
			react.useEffect(() => { refresh(); }, [refresh]);
			const toggle = async () => {
				const target = status.running ? "off" : "on";
				const signal = lifecycle?.signal;
				setStatus((s) => ({ ...s, busy: true, message: null, phase: target }));
				const failed = e => {
					if (!signal?.aborted) setStatus(s => ({ ...s, busy: false, phase: "idle", message: String(e?.message || e) }));
				};
				try {
					const resp = await pluginFetch("api/dsh-gsv-tts/engine/" + (target === "on" ? "start" : "stop"), { method: "POST" });
					const data = await resp.json();
					if (!resp.ok) throw new Error(data.message || resp.statusText);
					if (!signal?.aborted) setStatus({ loading: false, running: !!data.running, busy: false,
						message: data.ok === false ? data.message : null, phase: "idle",
						diagnostics: data.diagnostics, missingModels: data.missingModels });
				} catch (e) {
					failed(e);
				}
			};
			const rowStyle = { display: "flex", alignItems: "center", gap: 10, marginTop: 12 };
			const engineMode = (snap && snap.value && snap.value.engineMode) === "always" ? "always" : "eco";
			const switchEngineMode = async (mode) => {
				if (mode === engineMode) return;
				setModeError(null);
				try {
					const accepted = await scope.set("engineMode", mode);
					if (accepted === false) {
						setModeError(t("engineMode.saveFailed"));
						return;
					}
					// 切到常驻：如果引擎还没起，顺手启动并预热
					if (mode === "always" && !status.running) await toggle();
				} catch (e) {
					setModeError(String((e && e.message) || e));
				}
			};
			return jsx.jsx(GsvErrorBoundary, { children: jsx.jsxs("div", { className:"_gsv_console", children: [
				jsx.jsx("div", { className:"_gs_tabs", role:"group", "aria-label":t("cardTitle"), children:
					["reading","pets","voice","engine","extras"].map(key => jsx.jsxs("button",{ type:"button","data-view":key,
						"aria-pressed":view === key, onClick:()=>setView(key), children:[soundIcon(key === "reading" ? "auto" : key),t("tab."+key)] },key))
				}),
				jsx.jsxs(TtsSettingsCard, { scope, t, view, setView, children:[
					view === "engine" && sectionProvider === "gsv" && jsx.jsx(EngineWizard,{
						t,scope,status,engineMode,switchEngineMode,toggle,busy:status.busy,refresh,setView,snap
					}),
					view === "engine" && modeError && jsx.jsx("div",{role:"alert",children:modeError})
				]}),
				view === "extras" && jsx.jsxs("section",{className:"_gs_extras","aria-label":t("extras"),children:[
					jsx.jsx("div",{className:"_gs_hint",children:t("extras")}),
					jsx.jsxs("button",{type:"button",className:"_gs_studio_link",onClick:()=>{
						if (studioSlot && canEmbedStudio()) setStudio(true);
						else location.assign("/api/dsh-gsv-tts/narration");
					},children:[
						jsx.jsxs("span",{children:[
							jsx.jsxs("b",{children:[t("narrationOpen"),soundIcon("go",16)]}),
							jsx.jsx("small",{children:t("narrationSummary")})
						]})
					]}),
					jsx.jsxs("button",{type:"button",className:"_gs_studio_link _gs_companion_link",onClick:()=>{
						if (studioSlot && canEmbedStudio()) setStudio("companion");
						else location.assign("/api/dsh-gsv-tts/companion");
					},children:[
						jsx.jsxs("span",{children:[
							jsx.jsxs("b",{children:[t("companionOpen"),soundIcon("go",16)]}),
							jsx.jsx("small",{children:t("companionSummary")})
						]})
					]})
				]}),
				view !== "pets" && jsx.jsxs("details", { className:"_gs_card", children:[
					jsx.jsxs("summary",{children:[soundIcon("book"),t("guide")]}),
					["guide.voice","guide.engine","guide.book"].map(key=>jsx.jsx("p",{className:"_gs_hint",children:t(key)},key))
				]})
			] }) });
		}

		// ─── 自动朗读轮询（常驻，仅 autoPlay 开启时生效；热更新读取最新配置） ───
		function AutoPlayObserver({ sessionId, scope }) {
			react.useEffect(() => {
				if (!sessionId) return;
				const ac = new AbortController();
				const keyPrefix = "autoplay:" + sessionId + ":";
				let cursor;
				let enabled = false;
				let polling = false;
				let pending = null;
				let playingAttempt;
				let revision;
				let silenced;
				let lastPoll = -Infinity;
				let blocked = false;
				let pollController;
				const post = (path, data, signal, accept) => pluginFetch("api/dsh-gsv-tts/autoplay/" + path, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...(accept ? { Accept: accept } : {}) },
					body: JSON.stringify({ sessionId, ...data }),
					signal
				});
				const tick = async () => {
					const cfg = scope.getSnapshot()?.value;
					if (ac.signal.aborted) return;
					if (!cfg?.autoPlay) {
						if (enabled) {
							enabled = false;
							cursor = revision = undefined;
							pollController?.abort();
							lastPoll = -Infinity;
							pending?.controller.abort();
							pending = null;
							if (player.key?.startsWith(keyPrefix)) player.stop();
						}
						return;
					}
					enabled = true;
					if (document.hidden || microphoneActive() || polling) return;
					const now = performance.now();
					if (now - lastPoll < (cfg.liveReply ? blocked ? 480 : 90 : 1950)) return;
					blocked = false;
					lastPoll = now;
					polling = true;
					try {
						const sinceSeq = cursor;
						pollController = new AbortController();
						const watch = AbortSignal.any([ac.signal, pollController.signal, AbortSignal.timeout(8000)]);
						const resp = await post("poll", { sinceSeq, revision, skipAttempt: silenced,
							waitMs: cfg.liveReply ? 1250 : 0 }, watch);
						if (!resp.ok) return;
						const next = await resp.json();
						if (document.hidden || microphoneActive() || !Number.isSafeInteger(next.seq)
							|| watch.aborted || ac.signal.aborted || cursor !== sinceSeq
							|| !scope.getSnapshot()?.value?.autoPlay) return;
						revision = next.revision;
						if (pending?.attempt && next.cancelled?.includes(pending.attempt)) {
							pending.controller.abort();
							pending = null;
						}
						if (playingAttempt && next.cancelled?.includes(playingAttempt) && player.key?.startsWith(keyPrefix)) player.stop();
						if (!next.messageId || (silenced && next.attemptId === silenced)) {
							cursor = next.seq;
							return;
						}
						// Repeated polls for a sentence that cannot play yet waste host
						// requests. A playback transition wakes the observer immediately.
						blocked = true;
						if (pending?.seq === next.seq) return;
						if (next.attemptId && pending?.attempt === next.attemptId) return;
						const ahead = Boolean(next.attemptId && next.attemptId === playingAttempt && player.key?.startsWith(keyPrefix));
						if (ahead) {
							// At most one queued clip. Paid providers only run after playback ends.
							if (!next.canPrepareNext || !cfg.liveReply || !player.audible || player.state !== "playing"
								|| player.index !== player.queue.length - 1 || activeSpeak) return;
						} else if (!cfg.interruptOnNew && (player.state !== "idle" || activeSpeak)) return;
						blocked = false;
						// Interrupt as soon as the replacement is accepted, even if
						// preparing its audio takes seconds. Keep manual previews separate.
						if (!ahead && cfg.interruptOnNew && player.key?.startsWith(keyPrefix)) player.stop();
						activeSpeak?.abort();
						const controller = new AbortController();
						const item = { seq: next.seq, attempt: next.attemptId, controller };
						const key = ahead ? player.key : keyPrefix + next.messageId;
						const compact = ahead && !playbackPrefs.follow;
						const startedAt = performance.now();
						if (ahead) player.beginStream(key);
						pending = item;
						activeSpeak = controller;
						const signal = AbortSignal.any([ac.signal, controller.signal]);
						void (async () => {
							try {
								const speech = await post("speak", { seq: next.seq, messageId: next.messageId, ahead, compact }, signal, acceptSpeech());
								if (speech.status === 404 || (ahead && speech.status === 409)) return;
								if (ahead) {
									if (!speech.ok) throw new Error((await speech.json().catch(() => ({}))).message || "HTTP " + speech.status);
									if (compact && speech.headers.get("X-DSH-GSV-Provider") === "gsv"
										&& !speech.headers.get("content-type")?.includes("application/x-ndjson")) {
										const data = await speech.json();
										signal.throwIfAborted();
										if (player.key !== key || microphoneActive()) throw new DOMException("Interrupted", "AbortError");
										const clips = data.streamUrl
											? [{ url:data.streamUrl, duration:0, bubbleText:data.bubbleText, live:true, provider:"gsv", preloadLive:true }]
											: data.segments;
										if (!clips?.length) throw new Error("no audio");
										player.push(key, clips);
										cursor = next.seq;
										return;
									}
									const through = Number(speech.headers.get("X-DSH-GSV-Through-Seq"));
									const grouped = compact && Number.isSafeInteger(through) && through > next.seq && through <= next.seq + 2;
									const { count, error } = await readSpeakStream(speech, segment => {
										signal.throwIfAborted();
										if (player.key !== key || microphoneActive()) throw new DOMException("Interrupted", "AbortError");
										player.push(key, [segment]);
										cursor = grouped ? through : next.seq;
									});
									if (error || !count) throw new Error(error || "no audio");
									return;
								}
								await playSpeakResponse(speech, key, signal, () => {
									cursor = next.seq;
									playingAttempt = next.attemptId;
									if (playingAttempt) player.onInterrupt = () => {
										silenced = next.attemptId;
										if (pending?.attempt === silenced) pending.controller.abort();
									};
									showPanel(next.attemptId ? null : { sessionId, messageId: next.messageId });
								}, startedAt);
							} catch (error) {
								if (pending !== item) return;
								// A failed reply must not skip a sentence and continue to request more.
								if (item.attempt) silenced = item.attempt;
								cursor = next.seq; // 合成失败或主动取消后，不自动重复付费请求。
								if (!signal.aborted) {
									player.error = String(error?.message || error);
									player._emit();
								}
							} finally {
								if (ahead) player.endStream(key);
								if (pending === item) pending = null;
								if (activeSpeak === controller) activeSpeak = null;
							}
						})();
					} catch (error) {
						if (!ac.signal.aborted && !pollController?.signal.aborted) console.warn("[dsh-gsv-tts] 自动朗读轮询失败:", error);
					} finally {
						polling = false;
					}
				};
				void tick();
				const timer = setInterval(tick, 100);
				let ready = null;
				const observe = player.subscribe(() => {
					const next = player.audible && player.state === "playing" ? player.audio : null;
					if (blocked && ((next && next !== ready) || player.state === "idle")) {
						lastPoll = -Infinity;
						queueMicrotask(tick);
					}
					ready = next;
				});
				const unsubscribe = scope.subscribe(() => { void tick(); });
				return onDeactivate(() => {
					clearInterval(timer);
					observe();
					unsubscribe();
					ac.abort();
					if (player.key?.startsWith(keyPrefix)) player.stop();
				});
			}, [sessionId, scope]);
			return null;
		}

		// ─── 插件主体 ───
		// DSH 0.2+：设置作用域由 configForms 服务提供（旧 settingsScope 已移除）；
		// configForms.get(namespace) 返回带 getSnapshot/subscribe/set/unset 的表单控制器。
		const inject = ["slots", "locale", "configForms"];
		function bindSettingsScope(ctx) {
			try {
				return ctx.configForms.get("dsh-gsv-tts");
			} catch (e) {
				return { getSnapshot: () => ({ status: "unavailable", error: String((e && e.message) || e) }), subscribe: () => () => {} };
			}
		}
		function apply(ctx) {
			lifecycle = new AbortController();
			const controller = lifecycle;
			const t = ctx.locale.bind(NS);
			playerLocale = t;
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "gsv-tts: dictionaries");
			// 朗读按钮
			ctx.slots.inject("conversation.chat.assistant-actions", () => {
				const dispose = ctx.slots.register({
					name: "conversation.chat.assistant-actions",
					id: "gsv-tts-read-aloud",
					order: 21,
					locale: NS,
					inject: (sessionId) => ({ sessionId })
				}, ReadAloudButton);
				return () => { dispose(); };
			});
			// 声音设置默认打开日常朗读，配音工作台保留独立入口
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "engine",
				order: 20,
				label: () => t("engineNav"),
				locale: NS,
				inject: () => ({ scope: bindSettingsScope(ctx), t: ctx.locale.bind(NS) })
			}, EngineSection));
			// 配音工作台：DSH 根布局的全屏覆盖层；同源 iframe 经宿主认证代理加载
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "gsv-studio",
				order: 40,
				registrant: "dsh-gsv-tts"
			}, StudioOverlay));
			// 整段播放/下载面板 + 选中文字朗读浮钮（默认流式朗读，只有点「整段」才生成完整文件）
			ctx.effect(() => {
				const hasDocument = typeof document !== "undefined";
				if (hasDocument) installActionStyles();
				const unlock = hasDocument && typeof window !== "undefined" ? installAudioUnlock() : () => {};
				ensurePanel();
				const selection = installSelectionMenu();
				const microphone = typeof MutationObserver !== "undefined" && typeof document !== "undefined"
					? new MutationObserver(() => {
						if (microphoneActive() && (player.state !== "idle" || activeSpeak || fullAbort)) stopPlayback();
					}) : null;
				if (microphone && document.body) microphone.observe(document.body,
					{ childList: true, subtree: true, attributes: true, attributeFilter: ["data-voice-activity"] });
				return () => {
					controller.abort();
					selection();
					unlock();
					microphone?.disconnect();
					unsubscribePanel?.();
					unsubscribePanel = null;
					stopPlayback();
					player.listeners.clear();
					fullCtx = fullUrl = null;
					gsvPanel?.remove();
					gsvPanel = null;
					panelStyle?.remove();
					panelStyle = null;
					actionStyle?.remove();
					actionStyle = null;
					globalThis.CSS?.highlights?.delete("dsh-gsv-sentence");
				};
			}, "gsv-tts: player-panel");
			const scope = bindSettingsScope(ctx);
			ctx.slots.inject("conversation.input.overlay", () => ctx.slots.register({
				name: "conversation.input.overlay",
				id: "dsh-gsv-tts-autoplay",
				inject: sessionId => ({ sessionId, scope })
			}, AutoPlayObserver));
		}

		exports.apply = apply;
		exports.inject = inject;
		// 额外导出播放器单例：仅供自动化测试驱动，宿主仅使用 apply/inject
		exports.player = player;
		return module.exports;
	}
});
