import { createStage } from './stage.js';
import { portraitFiles } from './portraits.js';

// YunYueSama, https://github.com/YunYueSama/codex-deepseek-pet V2.0.6.
// Selected manifest.v4.json clips, remapped from source IDs to packed cell
// indices. Original artwork, retimed for DSH. See docs/images/xijing/dafeiyu/LICENSE.
type Clip = { sheet: string; columns: number; frames: number[]; times: number[] };
const clips = {
  idle: { sheet: 'idle-front', columns: 3, frames: [0], times: [1000] },
  shift: { sheet: 'dense-idle', columns: 4, frames: [0,1,2,3,2,1,0], times: [95,95,110,145,115,95,80] },
  wave: { sheet: 'dense-wave', columns: 4, frames: [0,1,2,3,4,5,6,7,8,9,10,11], times: [45,55,56,65,95,110,130,110,75,58,55,55] },
  hum: { sheet: 'story-hum', columns: 4, frames: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14], times: [105,75,360,65,50,55,50,170,210,80,126,90,290,75,115] },
  sleep: { sheet: 'inbetween-sleep', columns: 4, frames: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15], times: [66,78,146,80,78,90,110,85,73,65,65,65,65,71,85,130] },
  wake: { sheet: 'inbetween-sleep', columns: 4, frames: [15,14,13,12,11,10,9,8,7,6,5,4,3,0], times: [65,60,60,60,60,65,65,65,68,68,68,78,85,92] },
  proud: { sheet: 'reactions', columns: 4, frames: [0,1,2,3,3,2,1,0], times: [65,120,105,290,150,100,110,70] },
  surprise: { sheet: 'reactions', columns: 4, frames: [0,8,9,10,11,11,10,9,8,0], times: [55,75,85,95,180,140,95,110,100,65] },
  think: { sheet: 'work-think', columns: 4, frames: [0,1,2,3,4,5], times: [100,110,140,300,95,220] },
};
export const characterFiles = [
  'idle.webp', 'wave.webp', 'sing.webp', 'sleep.webp',
  'dragon/spritesheet.webp',
  'gemini/spritesheet.webp',
  ...portraitFiles,
  ...new Set(Object.values(clips).map(clip => 'dafeiyu/' + clip.sheet + '.webp')),
];

export const characterMime = (file: string) => file.endsWith('.png') ? 'image/png' : 'image/webp';

// Keep the standing sheet and at most one action sheet per visible player.
// Decode a new action before switching, and ignore late loads after stop.
async function loadDafeiyu(base: string) {
  async function decode(sheet: string) {
    const image = new Image();
    image.src = base + 'dafeiyu/' + sheet + '.webp';
    await image.decode();
    return image;
  }
  const front = await decode(clips.idle.sheet);
  return function mount(canvas: HTMLCanvasElement) {
    const {ctx,run,cancel:halt,neck,pivot} = createStage(canvas);
    const size = Math.min(canvas.width,canvas.height);
    let request = 0;
    let paused = false, still = false, disposed = false, speaking = false;
    let pose = 'idle', mood = 'neutral';
    let cache: { sheet: string; image: Promise<HTMLImageElement> } | undefined;
    let speechAt = 0;
    function cancel() {
      ++request;
      halt();
    }
    function draw(image: HTMLImageElement, columns: number, cell: number, t: number, clip?: Clip) {
      const paint = (id: number) => ctx.drawImage(image, id%columns*256, Math.floor(id/columns)*256,256,256,0,0,256,256);
      ctx.translate((canvas.width-size)/2,canvas.height-size);
      ctx.scale(size/256,size/256);
      if (still) { paint(cell); return; }
      if (clip === clips.sleep || clip === clips.wake) {
        // Follow the fall between the kneeling and resting cels.
        const tilt = Math.sin(Math.PI * cell/15);
        pivot(125,228,tilt*1.65*Math.sin(t*9),tilt*Math.sin(t*7));
        paint(cell);
        return;
      }
      const wave = clip === clips.wave, reading = clip === clips.hum;
      const phase = t * (wave ? 13.8 : reading ? 5.8 : 1.85);
      const sway = Math.sin(phase), nod = Math.sin(phase*.83);
      // The collar separates the face from the apron and hands. Keep the
      // original gesture cels below the joint instead of rotating a flat card.
      if (wave || reading) pivot(124,219,(wave ? 1.7 : .8)*sway);
      const angle = (wave ? 2.4 : reading ? 1.9 : 1.1) * nod;
      const collar = wave ? 'M0 115 H94 Q120 149 151 133 H256'
        : reading && cell>=9 && cell<=11 ? 'M0 122 H96 L122 129 L150 134 H256'
        : 'M0 132 H90 Q120 143 151 133 H256';
      neck(collar,7,123,136,angle,
        (reading ? 2.1 : 1.45)*sway,()=>paint(cell),()=>paint(cell));
    }
    function rest() {
      run(t => {
        const blink = t % 4.2 - 3.6;
        const cell = still || blink<0 || blink>=.18 ? 0 : blink<.04 || blink>.13 ? 2 : 1;
        draw(front,3,cell,t);
        return still ? 0 : blink>-.11 && blink<.2 ? 30 : 12;
      });
    }
    function play(clip: Clip, done?: () => void, loop = false) {
      const id = request;
      if (cache?.sheet !== clip.sheet) cache = { sheet: clip.sheet, image: decode(clip.sheet) };
      cache.image.then(image => {
        if (id !== request) return;
        const duration = clip.times.reduce((a,b)=>a+b,0);
        run(t => {
          const elapsed = t*1000;
          if (!loop && elapsed>=duration && done) { done(); return 0; }
          let ms = loop ? elapsed % duration : elapsed, i = 0;
          while (i < clip.frames.length-1 && ms >= clip.times[i]) ms -= clip.times[i++];
          draw(image,clip.columns,clip.frames[i],t,clip);
          return !loop && elapsed>=duration ? 0 : 30;
        });
      }).catch(() => {
        if (id !== request) return;
        cache = undefined;
        rest();
      });
    }
    function refresh(wake = false) {
      cancel();
      if (disposed || paused || !pose || document.hidden) return;
      if (still) return rest();
      if (speaking) {
        const clip = mood === 'happy' ? clips.surprise : mood === 'amused' ? clips.proud
          : mood === 'puzzled' ? clips.think : clips.hum;
        speechAt = performance.now();
        play(clip, rest);
      } else if (pose === 'wave') play(clips.wave, rest);
      else if (pose === 'sing') play(clips.hum, undefined, true);
      else if (pose === 'sleep') play(clips.sleep);
      else if (wake) play(clips.wake, rest);
      else rest();
    }
    const visibility = () => refresh();
    document.addEventListener('visibilitychange', visibility);
    refresh();
    return {
      pose(name: string) {
        if (name === pose) return;
        const wake = pose === 'sleep' && name === 'idle';
        pose = name;
        refresh(wake);
      },
      speak(emotion: string) { speaking = true; mood = emotion; refresh(); },
      energy(value: number) {
        // No independent mouth track. Trigger the existing small gesture only
        // on sustained speech after the opening reaction has had time to finish.
        if (!speaking || value < .24 || still || paused || document.hidden || performance.now() - speechAt < 2700) return;
        speechAt = performance.now();
        cancel();
        play(clips.shift, rest);
      },
      stop() { speaking = false; pose = 'idle'; refresh(); },
      reduce(value: boolean) { if (still !== value) { still = value; refresh(); } },
      pause(value: boolean) { if (paused !== value) { paused = value; refresh(); } },
      dispose() {
        disposed = true;
        cancel();
        cache = undefined;
        document.removeEventListener('visibilitychange', visibility);
      },
    };
  };
}

export const atlasSource = 'const clips = ' + JSON.stringify(clips) + ';\n' + loadDafeiyu.toString();
