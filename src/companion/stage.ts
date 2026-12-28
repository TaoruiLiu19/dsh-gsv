// All coordinates are in the original artwork. A joint rotates a cut-out
// about its socket. There is no interpolation between two transparent faces.
export function createStage(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  let generation = 0, timer: number | undefined;
  function cancel() {
    generation++;
    window.clearTimeout(timer);
    timer = undefined;
  }
  // Native DSH can throttle rAF even while visible. Keep one deadline,
  // sample elapsed time and skip missed ticks instead of replaying a backlog.
  function run(paint: (seconds: number) => number) {
    cancel();
    const ticket = generation;
    const start = performance.now();
    let next = start;
    function draw() {
      if (ticket !== generation || document.hidden) return;
      const now = performance.now();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      let fps: number;
      try { fps = paint((now - start) / 1000); }
      finally { ctx.restore(); }
      if (!fps || ticket !== generation) return;
      const step = 1000 / fps;
      next += step;
      if (next <= now) next = now + step;
      timer = window.setTimeout(draw, Math.max(1, Math.round(next - performance.now())));
    }
    draw();
  }
  function pivot(x: number, y: number, degrees: number, lift = 0) {
    ctx.translate(x, y - lift);
    ctx.rotate(degrees * Math.PI / 180);
    ctx.translate(-x, -y);
  }
  // The lower drawing overlaps the collar from behind. For a rotating head
  // the allowance must cover the maximum travel at the ends of the seam.
  const paths = new Map<string,Path2D>();
  function clip(path: string) {
    let shape = paths.get(path);
    if (!shape) {
      shape = new Path2D(path);
      paths.set(path, shape);
    }
    ctx.clip(shape, 'evenodd');
  }
  function neck(seam: string, overlap: number, x: number, y: number,
    angle: number, lift: number, body: () => void, head: () => void) {
    ctx.save();
    ctx.translate(0, -overlap);
    clip(seam + ' V600 H0 Z');
    ctx.translate(0, overlap);
    body();
    ctx.restore();
    ctx.save();
    pivot(x, y, angle, lift);
    clip(seam + ' V0 H0 Z');
    head();
    ctx.restore();
  }
  function ease(n: number) {
    const t = Math.max(0, Math.min(1, n));
    return t*t*(3-2*t);
  }
  return {ctx,run,cancel,pivot,clip,neck,ease};
}
