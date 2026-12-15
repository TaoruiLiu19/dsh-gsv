import { TTS_API_PATH } from './audio-store.js';

export const narrationStyle = `
:root{
  color-scheme:light;--ink:#172943;--muted:#526681;--accent:#265cc4;--on-accent:#fff;--tint:#eaf2ff;--paper:#fff;--soft:#f4f7fc;--border:#dbe4f2;
  --text:#374c69;--rule:#e7eef8;--warn:#92501c;--honey:#fbf2e7;--shadow:0 3px 10px #112d5610,0 1px 2px #112d5608;
  --ocean:#135d94;--mist:#dff2ff;--indigo:#464a9c;--iris:#ebeaff;
  font:15px/1.55 "Inter","Segoe UI","PingFang SC","Microsoft YaHei",sans-serif
}
:root.dark{
  color-scheme:dark;--ink:#edf4ff;--muted:#a9bdd5;--accent:#9cd6ff;--on-accent:#0e2744;--tint:#1a3656;--paper:#182334;--soft:#101926;--border:#34465f;
  --text:#cad9ed;--rule:#293b51;--warn:#f1b679;--honey:#3b2e20;--shadow:0 3px 12px #00000024;
  --ocean:#8fddff;--mist:#133c55;--indigo:#c1c3ff;--iris:#30345b
}
*{box-sizing:border-box;min-width:0}
[hidden],p:empty,#cast:empty,#notice:empty,#sampleAudio,.dark .moon,:root:not(.dark) .sun{display:none!important}
.sr{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}
body,h1,h2,h3,p,ul,ol{margin:0}
body{background:var(--soft);color:var(--ink);accent-color:var(--accent);overflow-wrap:anywhere}
main{--pad:24px;--gap:20px;--max:1140px;--edge:max(calc((100vw - var(--max))/2),4vw);padding:0 var(--edge) 48px}
header{margin:0 calc(-1 * var(--edge)) 24px;padding:0 var(--edge);background:var(--paper);border-bottom:1px solid var(--border)}
.bar,.brand,.tools,nav,nav button,button,a#newSession,h2,h3,.editor-title,.script-tools,.actions,.transport,.eyebrow,summary{display:flex;align-items:center;gap:9px}
.bar{justify-content:space-between;min-height:68px}
.brand{gap:12px}
.brand rect{fill:var(--accent)}.brand path{stroke:var(--on-accent)}
h1{font-size:21px;letter-spacing:-.03em;color:var(--ink);font-weight:740}
h1 span{font-size:18px;letter-spacing:.015em;font-weight:650}
h2,h3{line-height:1.45;font-size:18px;font-weight:650}
h3{font-size:15px;margin:18px 0 12px}
.icon{flex:none}h2 .icon,h3 .icon{color:var(--accent)}h2 .icon{width:21px;height:21px}
a{color:var(--accent);text-underline-offset:4px}
button,a[download],#newSession,input,select,textarea{font:inherit;font-size:14px;border:1px solid var(--border);border-radius:9px;max-width:100%;background:var(--paper);color:var(--ink)}
button,a[download],#newSession{cursor:pointer;justify-content:center;font-weight:550;gap:7px;line-height:1.35;padding:9px 14px;text-decoration:none;min-height:38px;transition:box-shadow .16s}
button:disabled{opacity:.58;cursor:default}
button:hover:enabled,a[download]:hover,#newSession:hover,#zoom[aria-pressed=true]{background:var(--tint);color:var(--accent);border-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
input,select,textarea{width:100%;padding:9px 12px;line-height:1.55}
textarea{resize:vertical;line-height:1.9;display:block}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:1}
input[type=checkbox]{width:16px;height:16px;vertical-align:middle;margin:0 4px 2px 0}
select{cursor:pointer}
nav{gap:28px;align-self:stretch}
nav button,.tools button{color:var(--muted);border:none;background:none}
nav button{position:relative;padding:0 7px;height:100%;border-radius:0;font-size:15px;font-weight:500}
nav button[aria-current],nav button:hover:enabled{background:none;color:var(--accent)}
nav button[aria-current]{font-weight:650}
nav button[aria-current]::after{content:"";position:absolute;bottom:-1px;left:3px;right:3px;height:3px;border-radius:4px;background:currentColor}
.tools{gap:6px}
.tools button{padding:6px 9px;min-height:34px;border-radius:8px;font-size:13px}
.tools #theme{height:38px;width:38px;border-radius:50%;color:var(--text);background:var(--soft)}
.tools #theme:hover{color:var(--accent);background:var(--tint)}
#newSession{color:var(--accent);margin-right:10px;background:var(--tint);border-color:transparent}
#book{margin-bottom:16px;font-size:20px;font-weight:650}
#sample{
  --ink:#172e55;--muted:#40587b;--song-art:linear-gradient(90deg,transparent,#2675b879 25%,#2356bb 50%,#1955af 69%,#0876a3 92%,transparent);
  position:relative;isolation:isolate;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:8px;
  padding:22px 30px;margin-bottom:var(--gap);border-radius:16px;color:var(--ink);
  background:linear-gradient(110deg,#f9fbff,#e7f3ff);border:1px solid #d9e5f8
}
.dark #sample{--ink:#edf5ff;--muted:#b8cce4;--song-art:linear-gradient(90deg,transparent,#9ce2ff80 25%,#9ce2ff 48% 92%,transparent);background:linear-gradient(110deg,#142338,#123451);border-color:#2d4865}
.eyebrow{font-size:13px;font-weight:550;color:var(--accent)}
.eyebrow span{padding-left:12px;margin-left:3px;border-left:1px solid currentColor;color:var(--muted);line-height:1.1;font-weight:400}
#sample h2{font-size:30px;line-height:1.24;font-weight:650;letter-spacing:.04em}
.transport{gap:16px;margin-top:5px}
#playSample{width:44px;height:44px;flex:none;border:none;border-radius:50%;background:var(--accent);color:var(--on-accent);padding:0;box-shadow:0 3px 10px #1538661c}
#playSample:hover{filter:brightness(1.12)}
#playSample[aria-pressed=false] path+path,#playSample[aria-pressed=true] path:first-child{display:none}
.waveform{position:relative;width:clamp(180px,36vw,460px);display:flex;align-items:center;height:40px}
.waveform svg{width:100%;height:30px;fill:var(--accent)}
#sampleSeek{position:absolute;inset:0;margin:0;height:100%;opacity:0;cursor:pointer}
.waveform:focus-within,#playSample:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
#sampleTime,#sampleStatus{font:500 13px/1.4 "Segoe UI",sans-serif;font-variant-numeric:tabular-nums;color:var(--muted)}
#sampleTime{white-space:nowrap;flex:none}
#sampleStatus:empty{display:none}
@media(prefers-reduced-motion:no-preference){
  /* Reserve the illustration's full width, including its moving waveform. */
  #sample{--art-width:min(45%,380px);min-height:clamp(166px,16vw,196px);padding-right:calc(var(--art-width) + 4%)}
  #sample::after{content:"";position:absolute;right:2%;top:3px;height:calc(100% - 6px);width:var(--art-width);z-index:-1;pointer-events:none;
    background:var(--song-art);mask:url("${TTS_API_PATH}/whalesong-ascii.gif") right center/contain no-repeat}
}
/* Desktop's title bars reduce the iframe height. Leave the primary action in view. */
@media(min-width:881px) and (max-height:805px){
  .creating header{margin-bottom:16px}
  #sample{display:grid;grid-template-columns:auto minmax(0,1fr);align-content:center;
    min-height:clamp(104px,100dvh - 588px,154px);margin-bottom:16px;padding:12px 24px;gap:4px 4vw}
  #sample h2{font-size:25px}
  #sample .transport{grid-area:1/2/3/3;margin:0}
  #sample .waveform{flex:1}
  #sampleStatus{grid-column:1/-1}
  @media(prefers-reduced-motion:no-preference){
    #sample{--art-width:min(31%,280px);padding-right:calc(var(--art-width) + 4%)}
  }
}
#editor{display:grid;grid-template-columns:minmax(0,1fr) 358px;gap:var(--gap);align-items:start}
.manuscript,.console,main>section,#bookUpload,dialog{padding:var(--pad);background:var(--paper);border:1px solid var(--border);border-radius:16px;box-shadow:var(--shadow);scroll-margin:16px}
.manuscript{display:flex;flex-direction:column}
.editor-title,.script-tools{justify-content:space-between;flex-wrap:wrap}
#example,#saveScript,#previewCast,#revertScript{color:var(--accent);border:none;background:var(--tint)}
#example:hover,#saveScript:hover,#previewCast:hover:enabled,#revertScript:hover{box-shadow:inset 0 0 0 1px currentColor}
#zoom{color:var(--text)}
#title,#script{background:transparent;border:0;border-radius:0;padding:0}
#title{height:54px;font-size:18px;font-weight:600;margin-top:10px;border-bottom:1px solid var(--rule)}
#title::placeholder{font-size:16px;font-weight:500}
#title:focus,#script:focus{outline:none}
#title:focus{border-color:var(--accent)}
.manuscript:focus-within{border-color:color-mix(in srgb,var(--accent) 45%,var(--border))}
#script{margin:18px 0 12px;font-size:16px;line-height:2;min-height:210px;height:clamp(225px,29vh,420px);letter-spacing:.015em;caret-color:var(--accent)}
#script.large{font-size:21px}
.script-tools{padding-top:14px;border-top:1px solid var(--rule);gap:8px}
.script-tools button{font-size:13px;padding:7px 13px;min-height:34px}
#scriptStats{color:var(--muted);font-size:13px;flex:1 1 auto;font-variant-numeric:tabular-nums}
#scriptStats.over{color:var(--warn)}
.actions{flex-wrap:wrap;gap:10px;margin:16px 0 0}
.actions label:not(#fileDrop,#nextOption,#continuousOption),.fallback{display:grid;gap:6px;font-size:13px;color:var(--text);flex:auto}
#settings{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px 14px;margin:22px 0 18px}
#settings label:first-child,.console>.fallback{grid-column:1/-1}
#settings select{height:42px}
#settings:has(#pauseOption[hidden]) label,#settings #pauseOption:last-child:nth-child(2){grid-column:1/-1}
summary{cursor:pointer;color:var(--text);font-size:14px;padding:14px 0;list-style:none;font-weight:550}
summary::-webkit-details-marker{display:none}
summary:hover{color:var(--accent)}
summary::after{content:"";display:block;width:6px;height:6px;margin-left:auto;margin-right:6px;border:solid currentColor;border-width:0 1.6px 1.6px 0;transform:rotate(-45deg)}
details[open]>summary::after{transform:rotate(45deg)}
.console details,#review,#chapters{border-top:1px solid var(--rule)}
.console details[open]{padding-bottom:14px}
#extraSettings{margin:0}
#pronunciationOptions label,#bookUploadHint,#reviewStatus,#roleHint,#chapterMatches,#warmupStatus,#bookWarmupStatus,#voiceState,#libraryState,#rolePreviewStatus{font-size:13px;color:var(--muted);line-height:1.7}
#pronunciation{margin-top:8px}
#suggestionCount{color:var(--accent);font-size:12px}
#soundHints{margin-bottom:12px;padding:10px;border-radius:10px;background:var(--soft)}
#soundHints p,.direction p{color:var(--muted);font-size:12px;margin:0 0 6px}
#soundWords{display:flex;flex-wrap:wrap;gap:5px}
#soundWords button{padding:4px 8px;min-height:30px;font-size:12px;border:none;color:var(--accent);background:var(--tint)}
#cast:not(.local) .direction{display:none}
#cast .direction{grid-column:1/-1;border:none;padding:0 0 0 42px;min-width:0;margin-top:-7px}
#cast .direction summary{font-size:12px;min-height:26px;padding:2px 0;overflow-wrap:anywhere;color:var(--accent)}
#cast .direction label{display:grid;grid-template-columns:56px minmax(0,1fr);font-size:12px;font-weight:500;margin:5px 0}
#cast .direction select{width:100%;font-size:13px;padding:5px 8px;min-height:32px}
#applyBookPronunciation{margin-top:10px}
#cast{display:grid;gap:12px;max-height:480px;overflow:auto;scrollbar-width:thin;padding:4px;margin:-4px}
.cast-row{display:grid;grid-template-columns:1fr auto;align-items:end;gap:9px}
.cast-row label{display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 10px;align-items:center;font-weight:600;font-size:14px}
.avatar{display:grid;place-items:center;grid-row:1/3;width:36px;height:36px;border-radius:50%;color:var(--accent);background:var(--tint)}
.cast-row:nth-child(3n+2) .avatar{background:var(--mist);color:var(--ocean)}
.cast-row:nth-child(3n) .avatar{background:var(--iris);color:var(--indigo)}
.cast-row input{grid-column:2;font-size:13px;font-weight:400;padding:5px 8px}
.cast-row button{background:var(--soft);border-color:transparent;color:var(--accent);width:38px;padding:6px;border-radius:50%;align-self:center}
#rolePreview,#checkResult,#reviewNavigationStatus,#notice,#listenState,#reading,#roleExcerpt,#bookUploadStatus,.creating #status:not(:empty){margin-top:14px;border-radius:9px;font-size:14px;background:var(--tint);padding:12px 14px;color:var(--accent)}
#rolePreview audio{margin:10px 0}
#checkResult.warn,#reviewNavigationStatus,#notice,.creating #status:not(:empty){color:var(--warn);background:var(--honey)}
#checkShort{align-self:start;margin-top:12px;color:var(--accent);background:var(--tint);border:none;font-size:13px}
#checkShort:hover{box-shadow:inset 0 0 0 1px currentColor}
#review{margin-top:16px}#review summary,#chapters summary{color:var(--accent)}
#review .actions{margin:0 0 12px}#review .actions label{flex:1 1 130px}
#reviewLines{padding:0}
#reviewLines li{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,auto);gap:8px;padding:16px 0;border-top:1px solid var(--rule)}
#reviewLines li span{grid-area:1/1/2/-1;line-height:1.75}
#reviewLines li span::before{content:attr(data-line);font-size:13px;color:var(--muted);margin-right:10px}
#reviewLines .playing-range{background:var(--tint);border-left:3px solid var(--accent);padding-inline:10px}
#reviewLines .add-role,#nextReviewChapter{color:var(--accent)}
#reviewLines button,#reviewLines select{padding:7px;font-size:13px}
#roleDialog,#leaveStudio{width:min(410px,calc(100% - 2rem));color:var(--ink)}
#leaveStudio form{display:grid;gap:14px}#leaveStudio h2,#leaveStudio p{margin:0}#discardStudioEdits{color:var(--warn)}
#roleDialog::backdrop,#leaveStudio::backdrop{background:#0b192da6}
#roleExcerpt{margin-bottom:16px}
#roleName{margin:8px 0}
#bookUpload,.creating #history{max-width:780px;margin:0 auto}
#bookUploadHint{margin:6px 0 20px}
#bookUpload .actions:not(.submit,#bookWarmupOption){display:grid;grid-template-columns:1fr;gap:20px}
#fileDrop{position:relative;display:grid;justify-items:center;align-content:center;gap:8px;border:1.5px dashed var(--border);color:var(--accent);background:var(--soft);border-radius:14px;padding:25px;min-height:220px;font-weight:600;text-align:center}
#fileDrop small{color:var(--muted);font-weight:400}
#fileDrop:is(.dragging,:hover,:focus-within){border-color:var(--accent);background:var(--tint)}
#bookFile{position:absolute;inset:0;height:100%;opacity:0;cursor:pointer}
#bookFile::file-selector-button{cursor:pointer}
#libraryState{margin:40px auto;text-align:center;max-width:26em;font-size:15px}
#findBook{width:min(270px,100%)}
#books{list-style:none;padding:0}
#books a,#chapterList a{display:block;text-decoration:none;padding:12px;border-radius:8px}
#books li,#chapterList li{border-top:1px solid var(--rule)}
#books:not(:empty){margin-top:24px}
#books a:hover,#chapterList a:hover,#chapterList [aria-current]{background:var(--tint)}
#chapterList [aria-current]{font-weight:650}
audio,progress{width:100%;display:block}
progress{height:7px;margin:10px 0}
.playback{display:grid;gap:var(--gap);margin-bottom:var(--gap)}
.creating .playback{display:none}
.playback>section{background:var(--paper);border:1px solid var(--border);box-shadow:var(--shadow);padding:var(--pad);border-radius:16px}
.playback>section:focus:not(:focus-visible){outline:none}
main:not(.creating) #bookUpload{max-width:none;margin-bottom:var(--gap)}
#player:has(#audio[hidden]){display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px}
#player:has(#audio[hidden]) .actions,#chapterList[hidden]+.actions{margin-top:0}
#player:has(#audio[hidden]) #status{color:var(--accent)}
#collection:has(#publishBook:not([hidden])):has(#chapterList[hidden]){display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px}
#chapterList:empty{display:none}
#chapterList:empty+.actions{margin-top:10px}
#reading{margin-bottom:12px;font-size:16px}
#status{font-weight:600}
#player #speedOption{display:flex;align-items:center;flex:none}
#player #speedOption{white-space:nowrap}
#player #speechRate{width:100px}
#chapters{margin-top:12px}
#chapterList,#parts{padding-left:24px;max-height:280px;overflow:auto;margin:16px 0}
#parts button{text-align:left;display:block;margin:5px 0}
#nextOption,#applyBookCast{flex-basis:100%}
.submit{gap:10px;margin-top:20px}
.submit button{flex:1 1 auto;min-height:40px;font-size:14px}
.creating .submit{display:grid;grid-template-columns:1fr 1fr}
.creating .submit :is(#generateListen,#listenBookFile){grid-column:1/-1;min-height:46px;font-size:15px}
main:not(.creating) :is(#generate,#submitBookFile),#generateListen,#listenBookFile,#play,#publishBook,#assignRole,a[download]{color:var(--on-accent);background:var(--accent);border-color:var(--accent)}
:is(#generate,#generateListen,#listenBookFile,#play,#publishBook,#assignRole,#submitBookFile):hover:enabled,a[download]:hover{filter:brightness(1.09)}
#warmupOption,#bookWarmupOption{margin:0 0 14px;font-size:13px}
#bookWarmupOption{margin-top:14px}
#warmup,#bookWarmup{background:var(--tint);color:var(--accent);border-color:transparent}
@media(min-width:881px){
  .creating .manuscript:not(:has(#review:not([hidden]),#checkResult:not([hidden]))){min-height:484px}
  .creating #script{flex-grow:1}
  .playback:has(#collection:not([hidden])){grid-template-columns:minmax(0,1fr) 358px}
  .creating .bar{display:grid;grid-template-columns:1fr auto 1fr}
  .bar .tools{justify-self:end}
  #bookUpload .submit{display:flex}
}
@media(max-width:980px){#editor,.playback:has(#collection:not([hidden])){grid-template-columns:minmax(0,1fr) 320px}main{--pad:18px;--edge:3vw;--gap:16px}}
@media(max-width:880px){
  #editor,.playback:has(#collection:not([hidden])){grid-template-columns:100%}
  .bar{flex-wrap:wrap;padding-top:12px;row-gap:6px}
  main:not(.creating) .bar{padding-block:12px}
  nav{order:1;width:100%;height:48px;justify-content:center;gap:24px}
  .waveform{width:clamp(150px,29vw,265px)}
  #script{height:205px;min-height:150px}
}
@media(min-width:571px) and (max-width:760px){
  #sample{padding-left:21px;gap:6px}
  #sample .transport{gap:10px}
  #sample .waveform{flex:1}
}
@media(max-width:570px){
  :root{font-size:14px}
  main{--pad:16px;--edge:14px;--gap:14px;padding-bottom:26px}
  header{margin-bottom:14px}
  .brand{gap:8px}.brand>svg{width:30px;height:30px}
  h1,h1 span,h2{font-size:16px}
  nav{justify-content:space-around;gap:0}
  nav button{font-size:14px;gap:5px;padding:0 3px}
  nav .icon{width:16px}
  #sample{padding:16px 18px;gap:6px}
  #sample h2{font-size:25px}
  .eyebrow,.eyebrow span{font-size:11px}
  .eyebrow{gap:5px}.eyebrow span{padding-left:8px}
  @media(prefers-reduced-motion:no-preference){
    #sample::after{width:min(59%,196px);right:5px;height:98px}
    #sample .transport{margin-top:30px}
  }
  .transport{gap:10px;margin-top:4px}
  .waveform{flex:1 1 auto}
  #sampleTime{font-size:12px}
  #playSample{height:38px;width:38px}
  #script{height:192px;font-size:16px}
  #title{margin-top:2px;height:46px}
  #title::placeholder{font-size:15px}
  .script-tools{gap:6px}
  #scriptStats{font-size:12px}
  #scriptStats:has(+ #revertScript:not([hidden])){flex-basis:100%}
  #scriptTools:has(#revertScript:not([hidden])){justify-content:flex-end}
  .tools{gap:3px}
  .tools button,.submit button{padding-inline:8px}
  #reviewLines li{grid-template-columns:repeat(2,minmax(0,1fr))}
  #reviewLines .add-role{grid-area:2/2}
  #newSession{margin:0;font-size:13px;padding:7px 9px}
  #newSession .icon{display:none}
  #settings{margin-top:16px}
  .console details summary{min-height:48px}
}
@media(max-width:370px){
  .editor-title h2 .icon{display:none}
  #scriptStats{flex-basis:100%}
  #sample{padding-inline:14px}
  .eyebrow .icon{display:none}
  #newSession{font-size:12px}
  #newSession~#theme{width:30px}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;
