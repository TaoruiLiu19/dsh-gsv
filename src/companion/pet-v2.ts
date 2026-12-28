// Playback of bundled V2 pet packs. Row order and timings follow
// weit0529/gpt-pet preview.html (MIT) and fywdy's star cat previews.
// The atlas is served as-is. Each instance owns one decoder and one timeout.
async function loadPetV2(base: string, character: 'dragon' | 'gemini') {
  const cat = character === 'gemini';
  const sheet = new Image();
  sheet.src = base + (cat ? 'gemini/' : 'dragon/') + 'spritesheet.webp';
  await sheet.decode();
  const width = 192, height = 208;
  if (sheet.naturalWidth !== width * 8 || sheet.naturalHeight !== height * 11) {
    throw new Error('Invalid V2 pet sheet');
  }
  const times = [
    // The cat's second and fourth frames are already fully closed eyes.
    // Hold only the open poses longer between the original short blinks.
    cat ? [2300,110,1650,140,140,1100] : [1680,660,660,840,840,1920],
    [120,120,120,120,120,120,120,220],
    [120,120,120,120,120,120,120,220],
    [140,140,140,280],
    [140,140,140,140,280],
    [140,140,140,140,140,140,140,240],
    [150,150,150,150,150,260],
    [120,120,120,120,120,220],
    [150,150,150,150,150,280],
  ];
  const rows = new Map<string, number>([
    ['right',1], ['left',2], ['wave',3], ['greet',4], ['retry',5],
    ['wait',6], ['work',7], ['review',8],
    // Row 7 is typing on the dragon sheet and stepping on the cat sheet.
    ['sing',7], ['sleep',6],
  ]);
  return function mount(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // The cat fills the cell. Leave room for the bubble tail above its ears.
    const scale = Math.min(canvas.width / width, canvas.height / height) * (cat ? .8 : 1);
    const bottom = cat ? canvas.height * .08 : 0;
    const w = width * scale, h = height * scale;
    let timer: number | undefined;
    let pose = 'idle', reaction = '', drag = '';
    let look = -1, painted = -1;
    let paused = false, still = false, disposed = false, hovering = false;
    function paint(cell: number) {
      if (painted === cell) return;
      painted = cell;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(sheet, cell % 8 * width, Math.floor(cell / 8) * height,
        width, height, (canvas.width - w) / 2, canvas.height - h - bottom, w, h);
    }
    function cancel() {
      window.clearTimeout(timer);
      timer = undefined;
    }
    function refresh() {
      cancel();
      if (disposed || paused || !pose || document.hidden) return;
      if (still) return paint(0);
      if (look >= 0 && !reaction && !drag && pose === 'idle') return paint(72 + look);
      const hover = hovering && pose === 'idle' ? 'review' : '';
      let row = rows.get(drag || reaction || hover || pose) ?? 0;
      let index = 0;
      function advance() {
        if (index === times[row].length) {
          if (row !== 1 && row !== 2 && row !== 7) row = 0;
          index = 0;
        }
        paint(row * 8 + index);
        timer = window.setTimeout(advance, times[row][index++]);
      }
      advance();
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
