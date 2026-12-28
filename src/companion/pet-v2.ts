import { createStage } from './stage.js';

// Bundled V2 layout from weit0529/gpt-pet (MIT) and fywdy's star cat.
// The source rows are poses, not a fixed-rate movie.
async function loadPetV2(base: string, character: 'dragon' | 'gemini') {
  const cat = character === 'gemini';
  const sheet = new Image();
  sheet.src = base + character + '/spritesheet.webp';
  await sheet.decode();
  const width = 192, height = 208;
  if (sheet.naturalWidth !== width * 8 || sheet.naturalHeight !== height * 11) {
    throw new Error('Invalid V2 pet sheet');
  }
  const rows = new Map<string, number>([
    ['right',1], ['left',2], ['wave',3], ['greet',4], ['retry',5],
    ['wait',6], ['work',7], ['review',8], ['sing',7], ['sleep',6],
  ]);
  // Calibrate the cat against the stepping row. The first row clips the hair,
  // the waving head is wide and the sprint was packed into a short strip.
  // Fixed per-row registration, never animate the aspect ratio within a pose.
  // [horizontal correction, vertical correction, ground in cell pixels]
  const catFit = [
    [], [.81,1.23,169], [.81,1.23,169], [.83,1.05,195],
    [1.02,.97,202], [1,.96,202], [1.02,.96,202], [], [1.08,.99,199],
  ];
  const beats = [[],[78,76,78,74,78,76,78,74],[78,76,78,74,78,76,78,74],
    [90,120,140,120], [86,92,130,95,140], [90,86,90,145,95,90,88,110],
    [95,140,215,175,125,120], [95,95,90,95,95,90], [95,110,120,135,115,135]];
  return function mount(canvas: HTMLCanvasElement) {
    const {ctx,run,cancel,pivot,neck,clip,ease} = createStage(canvas);
    const scale = Math.min(canvas.width / width, canvas.height / height);
    let pose = 'idle', reaction = '', drag = '';
    let look = -1;
    let paused = false, still = false, disposed = false, hovering = false;
    function cell(n: number) {
      ctx.drawImage(sheet, n % 8 * width, Math.floor(n / 8) * height, width, height, 0, 0, width, height);
    }
    function register(row: number) {
      if (cat) {
        const [sx,sy,floor] = catFit[row];
        ctx.translate(canvas.width/2, canvas.height*.9);
        ctx.scale(scale*.8*sx, scale*.8*sy);
        ctx.translate(-96, -floor);
      } else {
        ctx.translate((canvas.width - width*scale)/2, canvas.height - height*scale);
        ctx.scale(scale,scale);
      }
    }
    function rest(t: number) {
      register(cat ? 6 : 0);
      if (still) { cell(cat ? 48 : 0); return 0; }
      if (look >= 0 && !reaction && !drag && pose === 'idle') { cell(72 + look); return 0; }
      const breath = Math.sin(t * 1.82);
      const blink = t % 4.45 - 2.6;
      const closing = blink >= 0 && blink < .19;
      if (cat) {
        // Row six has both intact ears and the full curl above them.
        neck('M0 112 L61 107 Q96 112 134 107 L192 112',5,96,108,
          1.1*Math.sin(t*1.48),1.1*breath,()=>cell(48),()=>cell(closing && blink < .12 ? 51 : 48));
      } else {
        const eye = !closing ? 0 : blink < .05 || blink >= .14 ? 2 : 3;
        neck('M0 112 L61 108 Q94 105 125 107 L192 110',5,96,105,
          1.25*Math.sin(t*1.52),1.15*breath,()=>cell(0),()=>cell(eye));
      }
      return blink > -.11 && blink < .23 ? 30 : 12;
    }
    function stepCat(phase: number) {
      // The step strip has clipped hair and stray pixels from nearby cels.
      // Use the intact standing drawing. Swing each boot at the hip and
      // plant it for the opposite half-cycle, under the overlap of the skirt.
      const stride = Math.sin(phase);
      function foot(left: boolean) {
        const amount = Math.max(0,left ? stride : -stride)**2;
        ctx.save();
        pivot(left ? 79 : 104,164,(left ? 5 : -5)*amount,8*amount);
        clip(left ? 'M69 162 H92 V208 H61 V176 H69 Z' : 'M92 162 H115 V176 H120 V208 H92 Z');
        cell(48);
        ctx.restore();
      }
      foot(true);
      foot(false);
      pivot(93,162,1.6*stride,1.1*(1-Math.cos(phase*2)));
      neck('M0 112 L61 107 Q96 112 134 107 L192 112',5,96,108,
        1.25*Math.sin(phase-.7),1.1*stride,()=>{
          clip('M0 0 H192 V208 H120 V175 H115 V163 Q92 172 69 163 V175 H61 V208 H0 Z');
          cell(48);
        },()=>cell(48));
    }
    function refresh() {
      cancel();
      if (disposed || paused || !pose || document.hidden) return;
      const hover = hovering && pose === 'idle' ? 'review' : '';
      const row = rows.get(drag || reaction || hover || pose) ?? 0;
      const times = beats[row];
      const loop = row === 1 || row === 2 || row === 7;
      const length = times.reduce((a,b)=>a+b,0);
      run(t => {
        if (!row || still) return rest(t);
        if (row === 3) {
          // Keep the gesture on one side instead of switching arms mid-wave.
          if (t >= 1.18) return rest(t-1.18);
          register(3);
          const beat = Math.sin((t-.12) * Math.PI * 4.6);
          const raised = ease(t/.17) * (1-ease((t-.99)/.18));
          pivot(96,184,1.8*Math.sin(t*5.32));
          if (raised < .42) { cell(24); return 30; }
          const wrist = cat ? 'M126 84 L132 84 L137 78 L141 78 L149 81 L152 90 L140 99 L130 96 Z'
            : 'M42 95 L45 86 L50 82 L57 87 L61 85 L61 93 L64 97 L59 102 L55 99 L46 98 Z';
          // Paint the hair underneath the raised hand, not a second forearm.
          ctx.save();
          clip('M0 0 H192 V208 H0 Z '+wrist);
          cell(25);
          ctx.restore();
          ctx.save();
          clip(wrist);
          cell(cat ? 24 : 0);
          ctx.restore();
          ctx.save();
          pivot(cat ? 136 : 60,cat ? 96 : 98,(cat ? 13 : 17)*beat*raised);
          clip(wrist);
          cell(25);
          ctx.restore();
          return 30;
        }
        if (!loop && t*1000 >= length) return rest(t-length/1000);
        let ms = (t*1000) % length, i = 0;
        while (i < times.length-1 && ms >= times[i]) ms -= times[i++];
        const current = row*8 + i;
        register(cat && row===7 ? 6 : row);
        const phase = t * 2000 * Math.PI / length;
        if (cat && row === 7) {
          stepCat(phase);
        } else if (row === 7) {
          // Only the hands need the typing cels. Lock the feet and laptop
          // to a single drawing to avoid a repeated jiggle at the loop seam.
          const nod = Math.sin(phase*.5);
          neck('M0 101 L57 100 Q93 106 131 100 H192',6,96,101,
            1.65*nod + .45*Math.sin(phase*2),1.55*nod,
            ()=>{
              cell(56);
              ctx.save();
              clip('M76 116 L88 111 L110 115 L120 134 L83 134 Z');
              cell(current);
              ctx.restore();
            },()=>cell(56));
        } else if (row === 1 || row === 2) {
          pivot(96,169,(row===1 ? 1 : -1)*1.35*Math.sin(phase*2),1.8*Math.sin(phase*2));
          cell(current);
        } else {
          const weight = loop ? 1 : ease(t/.1)*ease((length/1000-t)/.12);
          pivot(96,188,weight*1.65*Math.sin(phase),weight*(row === 4 && cat ? 9 : 2)*Math.sin(phase/2)**2);
          cell(current);
        }
        return 30;
      });
    }
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return {
      pose(name: string) {
        if (pose === name) return;
        pose = name;
        look = -1;
        hovering = false;
        if (!pose) drag = '';
        refresh();
      },
      // Only the local DSH face receives pointer events, never the OBS source.
      point(dx: number, dy: number) {
        if (pose !== 'idle' || drag || still) return;
        if (cat) {
          // Both halves of this pack's look sheet face left. Use its
          // one-shot thinking gesture on hover without mirroring the eyes.
          const over = dx !== 0 || dy !== 0;
          if (over !== hovering) { hovering = over; refresh(); }
          return;
        }
        const next = Math.hypot(dx,dy) < 5 ? -1 : (Math.round(Math.atan2(dx,-dy) * 8 / Math.PI) + 16) % 16;
        if (next !== look) { look = next; refresh(); }
      },
      drag(direction: string) {
        if (direction === drag) return;
        drag = direction;
        look = -1;
        hovering = false;
        refresh();
      },
      speak(emotion: string) {
        reaction = cat
          ? (emotion === 'happy' ? 'greet' : emotion === 'puzzled' ? 'wait' : emotion === 'amused' ? 'wave' : 'work')
          : (emotion === 'happy' ? 'review' : emotion === 'puzzled' ? 'wait' : emotion === 'amused' ? 'wave' : 'greet');
        refresh();
      },
      energy(_value: number) { /* V2 has no separate mouth track. */ },
      stop() { reaction = ''; pose = 'idle'; refresh(); },
      pause(value: boolean) { if (value !== paused) { paused = value; refresh(); } },
      reduce(value: boolean) { if (value !== still) { still = value; refresh(); } },
      dispose() {
        disposed = true;
        cancel();
        document.removeEventListener('visibilitychange', refresh);
      },
    };
  };
}

export const petV2Source = loadPetV2.toString();
