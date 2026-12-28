export const overlayPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI 汐鲸 · OBS</title><link rel="stylesheet" href="/render.css"></head>
<body class="xj-output"><div id="stage" class="xj-stage"></div><script src="/render.js"></script><script src="/output.js"></script></body></html>`;

export const overlayScript = String.raw`
(function () {
  const stage = document.getElementById('stage');
  const view = window.xijingRender(stage);
  const token = location.hash.slice(1);
  if (!/^[a-f0-9]{64}$/.test(token) || !window.obsstudio) return;
  const instance = crypto.randomUUID();
  const headers = { authorization:'Bearer ' + token, 'x-xijing-instance':instance };
  const lease = 900;
  let active = true;
  let visible = true;
  let generation;
  let muted;
  let watching = false;
  let heartbeat = 0;
  let play;
  let loaded;
  let player;
  let volume = .8;
  let lastSeen;
  let retried;
  let polling = false;
  let presenting = false;

  async function post(path, body) {
    const response = await fetch(path, { method:'POST', credentials:'omit',
      signal:AbortSignal.timeout(620), headers:{ ...headers,'content-type':'application/json' },
      body:JSON.stringify(body) });
    if (!response.ok) throw new Error('Output disconnected');
    return response.json();
  }
  const report = (id, event, energy) => post('/event', { id,event,energy });

  // The local service supplies buildWav16 mono PCM. Read its actual samples
  // at the media clock, without a second decoder or another audio output.
  function envelope(bytes) {
    const header = new DataView(bytes);
    const rate = header.getUint32(24,true);
    if (bytes.byteLength <= 44 || header.getUint16(20,true) !== 1 || header.getUint16(22,true) !== 1 ||
      header.getUint16(34,true) !== 16 || header.getUint32(40,true) !== bytes.byteLength - 44 ||
      rate < 8000 || rate > 192000) throw new Error('Invalid local WAV');
    const samples = new Int16Array(bytes,44);
    const step = Math.round(rate / 100);
    const levels = new Float32Array(Math.ceil(samples.length / step));
    for (let i = 0; i < levels.length; i++) {
      const begin = i * step, end = Math.min(begin + step,samples.length);
      let sum = 0;
      for (let j = begin; j < end; j++) sum += samples[j] * samples[j];
      levels[i] = Math.min(1,Math.sqrt(sum / (end-begin)) / 4096);
    }
    return { rate, step, levels };
  }

  function release(current) {
    if (!current?.url) return;
    const audio = current.audio;
    if (audio.src === current.url) {
      audio.oncanplay = audio.onerror = audio.onended = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    URL.revokeObjectURL(current.url);
    current.url = undefined;
  }

  function clear() {
    const current = play;
    play = undefined;
    loaded?.abort();
    loaded = undefined;
    release(current);
    if (presenting) { presenting = false; view.hide(); }
  }
  let timer;
  let changed = false;
  let ready = false;
  function lastState() {
    view.pause(!active || !visible);
    if (!active || !visible) clear();
    if (!ready) return;
    clearTimeout(timer);
    if (polling) changed = true;
    else void tick();
  }
  window.addEventListener('obsSourceActiveChanged', event => { active = event.detail.active !== false; lastState(); });
  window.addEventListener('obsSourceVisibleChanged', event => { visible = event.detail.visible !== false; lastState(); });
  window.addEventListener('pagehide', () => { active = false; lastState(); }, { once:true });
  window.addEventListener('beforeunload', clear);

  async function start(job, deadline) {
    const loading = new AbortController();
    loaded = loading;
    const expiry = setTimeout(() => { if (loaded === loading) clear(); }, Math.max(1, deadline - performance.now()));
    let failure = 'audio-error';
    let current;
    try {
      const response = await fetch('/audio?id=' + encodeURIComponent(job.id), { headers, credentials:'omit',
        signal:loading.signal });
      if (!response.ok) { failure = 'error'; throw new Error('Audio expired'); }
      const bytes = await response.arrayBuffer();
      if (loaded !== loading || loading.signal.aborted) return;
      const { rate, step, levels } = envelope(bytes);
      const audio = player ||= new Audio();
      current = { audio, url: URL.createObjectURL(new Blob([bytes], { type:'audio/wav' })) };
      await new Promise((resolve,reject) => {
        const cancel = () => reject(new Error('Audio unavailable'));
        loading.signal.addEventListener('abort',cancel,{ once:true });
        audio.oncanplay = () => {
          loading.signal.removeEventListener('abort',cancel);
          audio.oncanplay = audio.onerror = null;
          resolve();
        };
        audio.onerror = cancel;
        audio.src = current.url;
        audio.load();
      });
      if (loaded !== loading || !active || !visible || performance.now() >= deadline) return;
      failure = 'layout-error';
      if (!view.fits(job.text)) throw new Error('Layout unavailable');
      failure = 'error';
      if (!(await report(job.id,'permit')).ok || loaded !== loading || !active || !visible
        || performance.now() >= deadline || performance.now() - heartbeat >= lease) return;
      audio.volume = volume;
      play = current;
      let movement = 0;
      let sent = 0;
      audio.onended = () => {
        if (play !== current) return;
        play = undefined;
        view.finish();
        release(current);
        void report(job.id,'ended').catch(clear);
      };
      audio.onerror = () => {
        if (play !== current) return;
        clear();
        void report(job.id,'audio-error').catch(() => {});
      };
      function animate(now) {
        if (play !== current) return;
        const index = Math.floor(audio.currentTime * rate / step);
        movement = .56 * movement + .44 * (audio.paused ? 0 : levels[index] || 0);
        view.energy(movement);
        if (now - sent > 90) { sent = now; void report(job.id,'energy',movement).catch(() => {}); }
        requestAnimationFrame(animate);
      }
      await audio.play();
      if (play !== current) return;
      if (!active || !visible || performance.now() >= deadline) { clear(); return; }
      presenting = true;
      view.show(job);
      void report(job.id,'started').then(value => { if (!value.ok && play === current) clear(); }, () => {
        if (play === current) clear();
      });
      requestAnimationFrame(animate);
    } catch {
      if (loaded !== loading || loading.signal.aborted) return;
      // Retry only preparation, never an ambiguous permit or a started source.
      // The next poll must still offer this exact job with a valid lease.
      if (failure === 'audio-error' && retried !== job.id && active && visible && deadline - performance.now() > 400) {
        retried = job.id;
        lastSeen = undefined;
      } else {
        if (play) clear();
        void report(job.id,failure).catch(() => {});
      }
    } finally {
      clearTimeout(expiry);
      if (loaded === loading) loaded = undefined;
      if (play !== current) release(current);

    }
  }

  async function poll() {
    if (polling) return;
    polling = true;
    const began = performance.now();
    try {
      watching = false;
      const state = await post('/poll',{ active:active && visible, generation, muted });
      if (performance.now() - began > 630) { clear(); return; }
      watching = state.waited > 0;
      muted = state.muted;
      heartbeat = performance.now();
      view.layout(state.layout);
      volume = state.layout.volume;
      if (play) play.audio.volume = volume;
      if (generation !== state.generation) { clear(); generation = state.generation; }
      if (state.muted || !state.primary || !active || !visible) { clear(); return; }
      const job = state.job;
      if (job && job.id !== lastSeen) {
        lastSeen = job.id;
        void start(job,began + (state.waited || 0) + job.remaining);
      }
    } catch {
      if (performance.now() - heartbeat >= lease) clear();
    } finally { polling = false; }
  }
  // A waiting poll wakes on stop. Renew promptly even when the source is idle.
  async function tick() {
    if (performance.now() - heartbeat >= lease) clear();
    await poll();
    // One last inactive exchange releases the lease. OBS visibility events
    // wake the source again, including transitions during an in-flight poll.
    if (changed) { changed = false; timer = setTimeout(tick, 0); }
    else if (active && visible) timer = setTimeout(tick, watching || play || loaded ? 25 : 180);
  }
  view.ready.then(ok => { if (ok) { ready = true; void tick(); } });
})();
`;
