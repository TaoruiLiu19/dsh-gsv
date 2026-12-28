// Unmodified transparent stickers by Claude大小姐的日记本. The CC BY-NC-SA
// notice and full credits travel with the files under docs/images/xijing/claude.
const portraits = new Map([
  ['idle', 'head_tilt_cute'], ['wave', 'wave_hi'], ['sleep', 'sleepy'],
  ['sing', 'reading_book'], ['happy', 'happy'], ['amused', 'ojou_laugh'],
  ['puzzled', 'question'], ['tea', 'tea'], ['whale', 'whale_plush'],
  ['curtsy', 'curtsy'], ['heart', 'heart_hands'], ['song', 'sing'],
].map(([pose, file]) => [pose, 'claude/chibi_' + file + '.png'] as const));

export const portraitFiles = [...portraits.values()];

// A portrait is a state, never a sequence. Keep idle ready for immediate
// mute, and only retain the latest requested expression alongside it.
async function loadPortraits(base: string) {
  async function decode(name: string) {
    const image = new Image();
    image.src = base + portraits.get(name);
    await image.decode();
    return image;
  }
  const idle = await decode('idle');
  return function mount(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    let desired = 'idle', paused = false, disposed = false;
    let painted: HTMLImageElement | undefined;
    let pending: { name: string; image: Promise<HTMLImageElement> } | undefined;
    function draw(image: HTMLImageElement) {
      if (image === painted) return;
      const size = Math.min(canvas.width, canvas.height);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // Leave room for the tip of the speech bubble on both top and bottom anchors.
      // 480px is the longer edge. Use a common baseline without stretching faces.
      const scale = size * .76 / Math.max(image.naturalWidth, image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      ctx.drawImage(image, (canvas.width - width) / 2, canvas.height - size * .10 - height, width, height);
      painted = image;
    }
    function refresh() {
      if (disposed || paused || document.hidden || !desired) return;
      if (desired === 'idle') { draw(idle); return; }
      if (pending?.name !== desired) pending = { name:desired, image:decode(desired) };
      const request = pending;
      request.image.then(image => {
        if (request === pending && desired === request.name && !disposed && !paused && !document.hidden) draw(image);
      }).catch(() => {
        if (request !== pending || disposed) return;
        pending = undefined;
        if (!paused && !document.hidden) draw(idle);
      });
    }
    function select(name: string) {
      if (disposed) return;
      desired = !name || portraits.has(name) ? name : 'idle';
      refresh();
    }
    document.addEventListener('visibilitychange', refresh);
    draw(idle);
    return {
      pose: select,
      speak(emotion: string) { select(emotion === 'neutral' ? 'sing' : emotion); },
      stop() { select('idle'); },
      energy() {}, // These are single illustrations with no independent mouth layer.
      reduce() {},
      pause(value: boolean) { if (paused !== value) { paused = value; refresh(); } },
      dispose() {
        disposed = true;
        pending = undefined;
        document.removeEventListener('visibilitychange', refresh);
      },
    };
  };
}

export const portraitSource = 'const portraits = new Map(' + JSON.stringify([...portraits]) + ');\n' + loadPortraits.toString();
