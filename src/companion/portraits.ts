import { createStage } from './stage.js';

// Unmodified transparent stickers by Claude大小姐的日记本. The CC BY-NC-SA
// notice and full credits travel with the files under docs/images/xijing/claude.
const portraits = new Map([
  ['idle', 'head_tilt_cute'], ['wave', 'wave_hi'], ['sleep', 'sleepy'],
  ['sing', 'reading_book'], ['happy', 'happy'], ['amused', 'ojou_laugh'],
  ['puzzled', 'question'], ['tea', 'tea'], ['whale', 'whale_plush'],
  ['curtsy', 'curtsy'], ['heart', 'heart_hands'], ['song', 'sing'],
].map(([pose, file]) => [pose, 'claude/chibi_' + file + '.png'] as const));

export const portraitFiles = [...portraits.values()];

// Only retain the idle art and the most recent action. The joint and face
// coordinates below use the native 480px illustrations, before canvas scaling.
async function loadPortraits(base: string) {
  async function decode(name: string) {
    const image = new Image();
    image.src = base + portraits.get(name);
    await image.decode();
    return image;
  }
  const idle = await decode('idle');
  return function mount(canvas: HTMLCanvasElement) {
    const {ctx,run,cancel,neck,pivot,clip,ease} = createStage(canvas);
    let desired = 'idle', paused = false, disposed = false, still = false;
    let level = 0, voiced = false;
    let pending: { name: string; image: Promise<HTMLImageElement> } | undefined;
    const size = Math.min(canvas.width,canvas.height);
    function blink(x: number, y: number, angle: number, shut: number) {
      if (!shut) return;
      ctx.save();
      pivot(x,y,angle);
      ctx.translate(x,y);
      // Cover only the iris and lash; the bangs over each eye stay visible.
      ctx.beginPath();
      ctx.ellipse(0,-2,26,21,0,0,Math.PI*2);
      ctx.clip();
      const rim = -21 + 26*shut;
      ctx.fillStyle = '#ffeadb';
      ctx.fillRect(-26,-24,52,shut>.82 ? 45 : rim+24);
      ctx.beginPath();
      ctx.moveTo(-23,rim-5);
      ctx.quadraticCurveTo(-4,rim+2,23,rim-5);
      ctx.quadraticCurveTo(4,rim+12,-23,rim-5);
      ctx.fillStyle = '#511a15';
      ctx.fill();
      ctx.restore();
    }
    function draw(image: HTMLImageElement, name: string) {
      const width = image.naturalWidth, height = image.naturalHeight;
      const scale = size*.76/Math.max(width,height);
      const art = () => ctx.drawImage(image,0,0,width,height);
      const book = name==='sing', wave = name==='wave', rest = name==='idle';
      const sleep = name==='sleep', tea = name==='tea', curtsy = name==='curtsy';
      const active = book || wave || curtsy || name==='heart' || name==='happy';
      const seam = book ? 'M0 211 H168 Q217 225 277 206 L480 220'
        : rest ? 'M0 211 H154 L195 230 L235 232 L290 222 L480 219'
        : wave ? 'M0 219 H170 Q208 214 262 216 L315 213 H480'
        : curtsy ? 'M0 198 H151 Q221 204 283 189 H480'
        : tea ? 'M0 216 H198 V227 H255 L310 210 H480'
        : sleep ? 'M0 185 H168 Q218 208 278 192 H480'
        : 'M0 206 H140 Q237 222 320 199 H480';
      const wrist = 'M70 163 Q67 150 78 137 L93 131 Q102 129 109 146 Q116 135 122 142 L123 164 L109 183 L93 179 L70 177 Z';
      let volume = 0;
      run(t => {
        ctx.translate((canvas.width-width*scale)/2,canvas.height-size*.1-height*scale);
        ctx.scale(scale,scale);
        if (still) { art(); return 0; }
        const breath = Math.sin(t*(sleep ? 1.5 : 2.1));
        const bow = curtsy ? ease(t/.48)*(1-ease((t-.86)/.57)) : 0;
        const gesture = wave ? Math.sin(t*12.4)*ease(t/.13)*(1-ease((t-1.08)/.33)) : 0;
        const beat = Math.sin(5.35*t);
        const smile = name==='heart' || name==='happy' ? Math.sin(t*5.6) : 0;
        const eyeTime = (t + (book ? 1.4 : 0)) % 4.3 - 3.42;
        const shut = ease(eyeTime/.075)*(1-ease((eyeTime-.12)/.085));
        const sip = tea ? ease(t/.6)*(1-ease((t-1.03)/.55)) : 0;
        const lift = breath*2.2 + (book ? 2.1*beat : 0) - bow*7 + sip*4;
        const angle = (sleep ? 1.35 : 1.05)*breath + (wave ? 1.2*gesture : 0)
          + (book ? 1.25*beat : 0) + bow*1.6 + smile*1.35 - sip*2.1;
        // The supporting foot stays planted through the dip and recovery.
        pivot(width*.5,height*.89,bow*3.4 + smile*1.7 + (wave ? 1.1*Math.sin(t*6.2) : 0), smile*3);
        neck(seam,16,width*.51,212,angle,lift,()=>{
          art();
          if (book) {
            // A thin glint travels over the illuminated page as she reads.
            ctx.save();
            ctx.globalAlpha=.52+.28*Math.sin(t*3.2);
            ctx.fillStyle='#fffce2';
            ctx.beginPath();
            ctx.ellipse(130+16*beat,238+6*beat,8,2,.41,0,Math.PI*2);
            ctx.fill();
            ctx.restore();
          }
        },()=>{
          if (wave) {
            // The cuff and orange emphasis marks stay with the sleeve.
            art();
            ctx.save();
            clip(wrist);
            ctx.fillStyle = '#fff';
            ctx.fillRect(65,120,70,70);
            clip('M80 130 H126 V181 H90 Q112 164 80 130 Z');
            ctx.fillStyle = '#aa4014';
            ctx.fillRect(67,120,70,70);
            ctx.restore();
            ctx.save();
            pivot(110,177,14*gesture);
            clip(wrist);
            art();
            ctx.restore();
          } else art();
          if (rest || book) {
            blink(book ? 199 : 195,178,book ? -13 : -23,shut);
            blink(book ? 268 : 261,book ? 156 : 145,book ? -13 : -23,shut);
          }
          if (book) {
            const syllable = voiced ? level : .55+.31*Math.sin(t*17)+.14*Math.sin(t*26);
            volume += (syllable-volume)*.54;
            if (volume>.13) {
              ctx.save();
              pivot(243,194,-17);
              ctx.fillStyle='#9c3c2e';
              ctx.beginPath();
              ctx.ellipse(243,194,7,1+6*volume,0,0,Math.PI*2);
              ctx.fill();
              ctx.fillStyle='#ffaf91';
              ctx.beginPath();
              ctx.ellipse(243,194+3*volume,5,2.4*volume,0,0,Math.PI*2);
              ctx.fill();
              ctx.restore();
            }
          }
        });
        return active || (eyeTime>-.1 && eyeTime<.23) ? 30 : 12;
      });
    }
    function refresh() {
      cancel();
      if (disposed || paused || document.hidden || !desired) return;
      if (desired==='idle') { draw(idle,'idle'); return; }
      if (pending?.name !== desired) pending = { name:desired, image:decode(desired) };
      const request = pending;
      request.image.then(image => {
        if (request === pending && desired === request.name && !disposed && !paused && !document.hidden) draw(image,request.name);
      }).catch(() => {
        if (request !== pending || disposed) return;
        pending = undefined;
        if (!paused && !document.hidden && desired===request.name) draw(idle,'idle');
      });
    }
    function select(name: string) {
      const next = !name || portraits.has(name) ? name : 'idle';
      if (disposed || desired===next) return;
      desired = next;
      level = 0;
      voiced = false;
      refresh();
    }
    document.addEventListener('visibilitychange',refresh);
    refresh();
    return {
      pose: select,
      speak(emotion: string) { select(emotion === 'neutral' ? 'sing' : emotion); },
      stop() { select('idle'); },
      energy(value: number) { voiced = true; level = Math.min(1,Math.max(0,value)); },
      reduce(value: boolean) { if (still !== value) { still=value; refresh(); } },
      pause(value: boolean) { if (paused !== value) { paused=value; refresh(); } },
      dispose() {
        disposed = true;
        cancel();
        pending = undefined;
        document.removeEventListener('visibilitychange',refresh);
      },
    };
  };
}

export const portraitSource = 'const portraits = new Map(' + JSON.stringify([...portraits]) + ');\n' + loadPortraits.toString();
