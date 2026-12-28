import { portraitFiles } from './portraits.js';

// YunYueSama, https://github.com/YunYueSama/codex-deepseek-pet V2.0.6.
// Selected manifest.v4.json clips, remapped from source IDs to packed cell
// indices. Artwork and timings unchanged. See docs/images/xijing/dafeiyu/LICENSE.
type Clip = { sheet: string; columns: number; frames: number[]; times: number[] };
const clips = {
  idle: { sheet: 'idle-front', columns: 3, frames: [0], times: [1000] },
  shift: { sheet: 'dense-idle', columns: 4, frames: [0,1,2,3,2,1,0], times: [95,95,110,145,115,95,80] },
  wave: { sheet: 'dense-wave', columns: 4, frames: [0,1,2,3,3,4,5,5,6,7,7,8,9,10,10,11], times: [80,70,65,65,70,65,65,65,65,70,65,65,70,75,80,100] },
  hum: { sheet: 'story-hum', columns: 4, frames: [0,1,1,2,2,2,3,3,4,4,5,5,6,6,6,7,7,8,8,9,9,10,10,11,11,11,12,12,13,13,14,14], times: [70,70,70,70,70,70,70,85,85,85,85,85,85,85,85,85,85,85,85,85,75,75,75,75,75,75,75,75,75,75,75,75] },
  sleep: { sheet: 'inbetween-sleep', columns: 4, frames: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15], times: [130,155,195,135,125,135,165,145,130,115,110,110,110,115,140,395] },
  wake: { sheet: 'inbetween-sleep', columns: 4, frames: [15,14,13,12,11,10,9,8,7,6,5,4,3,0], times: [80,85,90,90,90,95,95,100,100,105,110,130,135,150] },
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
    const ctx = canvas.getContext('2d')!;
    const size = canvas.width;
    // The classic rig leaves the 600px OBS canvas in 400px design coordinates.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    let timer: number | undefined, request = 0;
    let paused = false, still = false, disposed = false, speaking = false;
    let pose = 'idle', mood = 'neutral';
    let cache: { sheet: string; image: Promise<HTMLImageElement> } | undefined;
    let speechAt = 0;
    function cancel() {
      ++request;
      window.clearTimeout(timer);
      timer = undefined;
    }
    function draw(image: HTMLImageElement, columns: number, cell: number) {
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(image, cell % columns * 256, Math.floor(cell / columns) * 256, 256, 256, 0, 0, size, size);
    }
    function rest() {
      draw(front, 3, 0);
      if (still) return;
      // The three supplied portrait cells are open, closed and half-closed.
      timer = window.setTimeout(() => {
        draw(front, 3, 2);
        timer = window.setTimeout(() => {
          draw(front, 3, 1);
          timer = window.setTimeout(() => {
            draw(front, 3, 2);
            timer = window.setTimeout(rest, 55);
          }, 85);
        }, 45);
      }, 4200);
    }
    function play(clip: Clip, done?: () => void) {
      const id = request;
      if (cache?.sheet !== clip.sheet) cache = { sheet: clip.sheet, image: decode(clip.sheet) };
      cache.image.then(image => {
        if (id !== request) return;
        const start = performance.now();
        function tick() {
          if (id !== request) return;
          let elapsed = performance.now() - start;
          let index = 0;
          while (index < clip.frames.length && elapsed >= clip.times[index]) elapsed -= clip.times[index++];
          if (index === clip.frames.length) { done?.(); return; }
          draw(image, clip.columns, clip.frames[index]);
          timer = window.setTimeout(tick, Math.ceil(clip.times[index] - elapsed));
        }
        tick();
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
      else if (pose === 'sing') play(clips.hum, () => refresh());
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
