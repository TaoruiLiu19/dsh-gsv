'use strict';

// The sandboxed preload only exposes one-way display frames.
if (process.type === 'renderer') {
  const { contextBridge, ipcRenderer } = require('electron');
  contextBridge.exposeInMainWorld('xijing', {
    receive: callback => ipcRenderer.on('frame', (_event, data) => callback(data)),
  });
} else {
  const { app, BrowserWindow, Tray, Menu, nativeImage, screen, globalShortcut } = require('electron');
  const path = require('node:path');
  const origin = process.argv.at(-1);
  if (!process.connected || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) process.exit(1);
  app.setPath('userData', path.join(process.cwd(), 'profile'));
  let tray;
  process.once('disconnect', () => app.quit());
  app.once('will-quit', () => {
    globalShortcut.unregisterAll();
    tray?.destroy();
  });
  app.whenReady().then(async () => {
    const win = new BrowserWindow({
      title: '汐鲸 · 静音桌宠', width: 438, height: 282, show: false, frame: false, transparent: true,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false, resizable: false, fullscreenable: false,
      webPreferences: { preload: __filename, sandbox: true, contextIsolation: true,
        nodeIntegration: false, devTools: false, partition: 'xijing-preview' },
    });
    const web = win.webContents;
    web.setAudioMuted(true);
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    web.on('will-navigate', e => e.preventDefault());
    web.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    web.session.setPermissionCheckHandler(() => false);
    web.session.webRequest.onBeforeRequest(({ url }, cb) => cb({ cancel: !url.startsWith(origin + '/') }));
    web.on('render-process-gone', () => app.exit(1));
    win.setAlwaysOnTop(true, 'floating');
    win.setIgnoreMouseEvents(true);
    win.setMenu(null);
    win.on('closed', () => app.quit());
    const mute = () => { if (process.connected) process.send({ type:'mute' }); };
    const shortcut = globalShortcut.register('Alt+Shift+M', mute);
    const status = () => {
      if (process.connected) process.send({ type:'ready', visible:win.isVisible(), shortcut });
    };
    let locked = true;
    let size = 60;
    function place(reset) {
      const bounds = win.getBounds();
      const area = (reset ? screen.getPrimaryDisplay() : screen.getDisplayMatching(bounds)).workArea;
      const width = Math.round(730 * size / 100);
      const height = Math.round(470 * size / 100);
      const x = reset ? area.x + 8 : bounds.x;
      const y = reset ? area.y + area.height - height : bounds.y + bounds.height - height;
      win.setBounds({ width, height, x:Math.max(area.x, Math.min(area.x + area.width - width, x)),
        y:Math.max(area.y, Math.min(area.y + area.height - height, y)) });
    }
    function toggle() {
      if (win.isVisible()) { win.hide(); web.send('frame', {}); }
      else win.showInactive();
      status();
      menu();
    }
    let character;
    function menu() {
      const dragon = character === 'dragon';
      const cat = character === 'gemini';
      const lady = character === 'claude';
      const actions = lady ? [['wave','挥手'],['sing','捧书'],['sleep','打盹'],['tea','喝茶'],
        ['whale','抱鲸鱼'],['curtsy','提裙礼'],['heart','比心'],['song','演唱']]
        : (dragon || cat) ? [['wave','挥手'],['greet',cat ? '轻跳' : '招手'],['work',cat ? '踏步' : '打字'],['wait','歪头'],
        ['review',cat ? '思考' : '点赞'],['retry','鼓劲'],['left','左跑'],['right','右跑']]
        : [['wave','挥手'],['sleep','打盹'],['sing','演唱']];
      tray.setToolTip((cat ? 'Gemini 星猫娘' : lady ? 'Claude 大小姐' : dragon ? 'GPT 白龙娘' : character === 'dafeiyu' ? '大肥鱼' : '汐鲸') + ' · 静音预览');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label:shortcut ? '立即闭麦    Alt + Shift + M' : '立即闭麦（快捷键不可用）', click:mute },
        { type:'separator' },
        { label:win.isVisible() ? '隐藏桌宠' : '显示桌宠', click:toggle },
        { label:'鼠标穿透（取消后可拖动）', type:'checkbox', checked:locked,
          click:item => { locked = item.checked; win.setIgnoreMouseEvents(locked); } },
        { label:'大小', submenu:[45,60,80,100].map(percent => ({
          label:percent + '%', type:'radio', checked:size === percent, click:() => { size = percent; place(false); },
        })) },
        { label:'移回主屏左下角', click:() => place(true) },
        { label:'静音动作预览', enabled:win.isVisible(), submenu:actions
          .map(([pose,label]) => ({ label, click:() => web.send('frame',{ pose }) })) },
        { type:'separator' },
        { label:'退出桌宠与全局快捷键', click:() => app.quit() },
      ]));
    }
    await win.loadURL(origin + '/desktop');
    const icon = nativeImage.createFromPath(path.join(__dirname,'../docs/images/read-button.png'));
    tray = new Tray(icon.resize({width:32,height:32}));
    tray.on('click',toggle);
    place(true);
    screen.on('display-removed', () => place(false));
    process.on('message', frame => {
      if (frame.layout && character !== frame.layout.character) {
        character = frame.layout.character;
        menu();
      }
      if (win.isVisible()) web.send('frame',frame);
    });
    win.showInactive();
    menu();
    status();
  }).catch(() => app.exit(1));
}
