import { characterSource } from './rig.js';

export const renderStyle = String.raw`
body.xj-output { margin:0; width:100vw; height:100vh; overflow:hidden; background:transparent; }
.xj-stage { position:relative; width:100%; height:100%; overflow:hidden; font-family:"Microsoft YaHei UI","PingFang SC","Noto Sans CJK SC",sans-serif; }
.xj-scene { position:absolute; width:1920px; height:1080px; transform-origin:top left; pointer-events:none; }
.xj-guide { display:none; position:absolute; inset:52px 68px; border:2px dashed #91d7f6a8; border-radius:14px; }
.xj-stage[data-guide="on"] .xj-guide { display:block; }
.xj-rig { position:absolute; width:304px; height:304px; transform:scale(var(--size,1)); }
.xj-rig[data-right="true"] { transform-origin:bottom right; }
.xj-rig[data-right="false"] { transform-origin:bottom left; }
.xj-rig[data-top="true"][data-right="true"] { transform-origin:top right; }
.xj-rig[data-top="true"][data-right="false"] { transform-origin:top left; }
.xj-figure { position:absolute; inset:0; }
.xj-backdrop { position:absolute; inset:0; width:100%; height:100%; }
.xj-stage[data-desktop] { -webkit-app-region:drag; user-select:none; }
.xj-mark { position:absolute; display:none; left:73%; top:23%; color:#1361a3; background:#fffbee; border:3px solid #174566; width:50px; height:50px; border-radius:50%; place-items:center; font-size:35px; font-weight:800; }
.xj-rig:not([data-character="claude"])[data-speaking="true"][data-emotion="puzzled"] .xj-mark { display:grid; animation:xj-mark 650ms ease both; }
.xj-bubble { display:none; position:absolute; color:#122d4a; background:#fffbee; padding:16px 25px 18px; border:3px solid #173859; border-radius:24px; width:max-content; max-width:610px; box-sizing:border-box; bottom:calc(100% - 33px); left:57px; }
.xj-rig[data-right="true"] .xj-bubble { left:auto; right:43px; }
.xj-rig[data-top="true"] .xj-bubble { bottom:auto; top:calc(100% - 24px); }
.xj-bubble::after { content:""; position:absolute; transform:rotate(45deg); background:inherit; border:inherit; border-left:none; border-top:none; width:20px; height:20px; bottom:-13px; left:62px; }
.xj-rig[data-right="true"] .xj-bubble::after { left:auto; right:84px; }
.xj-rig[data-top="true"] .xj-bubble::after { bottom:auto; top:-13px; transform:rotate(225deg); }
.xj-bubble[data-show="true"] { display:block; animation:xj-in 150ms ease-out both; }
.xj-bubble[data-exit="true"] { animation:xj-out 180ms ease forwards; }
.xj-label { display:block; font-size:19px; font-weight:750; color:#305b7b; margin-bottom:4px; }
.xj-line { display:block; font-size:34px; font-weight:650; line-height:1.26; overflow-wrap:anywhere; }
.xj-stage[data-reduce="true"] *, .xj-stage[data-reduce="true"] *::after { animation:none!important; transition:none!important; }
@keyframes xj-in { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:translateY(0); } }
@keyframes xj-out { to { opacity:0; } }
@keyframes xj-mark { 0%,100%{opacity:0}25%,75%{opacity:1} }
`;

export const renderScript = String.raw`
(function () {
${characterSource}

  window.xijingRender = function (root, base = '/') {
    root.classList.add('xj-stage');
    const scene = document.createElement('div');
    scene.className = 'xj-scene';
    scene.innerHTML = '<div class="xj-guide"></div><div class="xj-rig"><div class="xj-figure"><canvas class="xj-backdrop" width="600" height="600"></canvas><div class="xj-mark">?</div></div><div class="xj-bubble"><span class="xj-label">AI 汐鲸</span><span class="xj-line"></span></div></div>';
    root.append(scene);
    const rig = scene.querySelector('.xj-rig');
    const desktop = root.hasAttribute('data-desktop');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let puppet;
    let paused = false;
    let level = 0;
    let demo;
    const bubble = scene.querySelector('.xj-bubble');
    const line = scene.querySelector('.xj-line');
    let ending;
    let shown;
    let view = { anchor:'bottom-left', scale:1, x:0, y:0, motion:'system' };
    function prefersStill() {
      return view.motion === 'reduce' || (view.motion !== 'full' && reduced.matches);
    }
    function swap(name) {
      if (rig.dataset.pose === name) return;
      rig.dataset.pose = name;
      puppet?.pose(name);
    }
    swap('idle');
    function updateMotion() {
      const reduce = prefersStill();
      root.dataset.reduce = String(reduce);
      puppet?.reduce(reduce);
    }
    reduced.addEventListener('change', updateMotion);
    updateMotion();
    const avatars = characterSlot(scene.querySelector('canvas'), base, (next, name) => {
      puppet = next;
      rig.dataset.character = name;
      scene.querySelector('.xj-label').textContent = {
        xijing:'AI 汐鲸', dafeiyu:'AI 大肥鱼', dragon:'AI 白龙娘', claude:'AI 大小姐', gemini:'AI 星猫娘'
      }[name];
      delete root.dataset.characterError;
      updateMotion();
      puppet.pose(rig.dataset.pose);
      puppet.pause(paused);
      if (rig.dataset.speaking === 'true') {
        puppet.speak(rig.dataset.emotion, false, rig.dataset.pearl === 'true');
        puppet.energy(level);
      }
    }, () => { root.dataset.characterError = 'true'; });
    const ready = avatars.select('xijing');
    const demos = new Map([['wave',1800],['sleep',3200],['sing',2400],['greet',950],
      ['left',2120],['right',2120],['retry',1400],['work',2460],['wait',1150],['review',1150],
      ['tea',2400],['whale',2400],['curtsy',2400],['heart',2400],['song',2400]]);
    function audition(name) {
      if (shown || !demos.has(name)) return false;
      clearTimeout(demo);
      swap(name);
      demo = setTimeout(() => swap('idle'), demos.get(name));
      return true;
    }
    function fit() {
      const width = root.clientWidth;
      const height = root.clientHeight;
      const ratio = (desktop ? Math.min(width / 730, height / 470) : Math.min(width / 1920, height / 1080)) || 1;
      const actualW = width / ratio;
      const actualH = height / ratio;
      scene.style.width = actualW + 'px';
      scene.style.height = actualH + 'px';
      scene.style.transform = 'scale(' + ratio + ')';
      const right = !desktop && view.anchor.endsWith('right');
      const top = !desktop && view.anchor.startsWith('top');
      const size = desktop ? 1 : view.scale || 1;
      rig.dataset.right = String(right);
      rig.dataset.top = String(top);
      rig.style.setProperty('--size', size);
      const insetX = 24 + Math.min(actualW * (view.x || 0), Math.max(0, actualW - 720 * size - 48));
      const insetY = 20 + Math.min(actualH * (view.y || 0), Math.max(0, actualH - 450 * size - 40));
      rig.style.left = right ? '' : insetX + 'px';
      rig.style.right = right ? insetX + 'px' : '';
      rig.style.top = top ? insetY + 'px' : '';
      rig.style.bottom = top ? '' : insetY + 'px';
      bubble.style.maxWidth = Math.min(610, Math.max(180, (actualW - insetX - 35) / size - 65)) + 'px';
    }
    new ResizeObserver(fit).observe(root);
    fit();
    function hide() {
      clearTimeout(demo);
      swap('idle');
      clearTimeout(ending);
      rig.dataset.speaking = 'false';
      level = 0;
      puppet?.stop();
      bubble.dataset.show = 'false';
      bubble.dataset.exit = 'false';
      shown = undefined;
      void avatars.select(view.character);
    }
    function fits(text) {
      if (!puppet || shown) return false;
      bubble.style.visibility = 'hidden';
      line.textContent = text;
      bubble.dataset.show = 'true';
      const ok = line.offsetHeight > 0 && line.offsetHeight <= 87;
      bubble.dataset.show = 'false';
      bubble.style.visibility = '';
      return ok;
    }
    return {
      ready,
      layout(value) {
        if (!value || JSON.stringify(view) === JSON.stringify(value)) return;
        const redraw = view.motion !== value.motion;
        if (!shown && view.character !== value.character) {
          clearTimeout(demo);
          swap('idle');
          void avatars.select(value.character);
        }
        view = value;
        if (redraw) updateMotion();
        fit();
      },
      pause(value) { paused = value; puppet?.pause(value); },
      audition,
      fits,
      show(job, fallback = false) {
        if (shown === job.id) return;
        hide();
        // An already decoding switch must also wait for this utterance.
        if (rig.dataset.character) void avatars.select(rig.dataset.character);
        shown = job.id;
        line.textContent = job.text;
        rig.dataset.emotion = ['neutral','happy','amused','puzzled'].includes(job.emotion) ? job.emotion : 'neutral';
        rig.dataset.pearl = String(job.emotion === 'amused' && job.text.includes('小珍珠'));
        rig.dataset.speaking = 'true';
        puppet?.speak(rig.dataset.emotion, fallback, rig.dataset.pearl === 'true');
        bubble.dataset.show = 'true';
      },
      finish() {
        if (!shown || rig.dataset.speaking === 'false') return;
        rig.dataset.speaking = 'false';
        puppet?.stop();
        ending = setTimeout(() => {
          bubble.dataset.exit = 'true';
          ending = setTimeout(hide, 180);
        }, 1000);
      },
      energy(value) { level = value; puppet?.energy(value); },
      hide,
    };
  };
})();
`;
