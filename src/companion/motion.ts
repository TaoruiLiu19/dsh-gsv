// All rotations here are in degrees. Only the renderer converts to radians.
// Each action has its own time origin. Retain joint velocities across cuts,
// including a new line arriving while the previous one is settling.
export function createMotion() {
  const state = { body:0, rise:0, neck:0, chin:0, hair:0, flow:.24, trail:.18, seat:0, tail:0, fin:0,
    dx:0, dy:0, tilt:0, lid:0, smile:0, vowel:0 };
  const velocity = { ...state, flow:0, trail:0 };
  const tracks = Object.keys(state) as (keyof typeof state)[];
  let previous = '', age = 0, time = 0, power = 0;
  const sin = Math.sin;
  function ease(u: number) {
    const x = Math.max(0, Math.min(1,u));
    return x*x*(3-2*x);
  }
  return function advance(action: string, dt: number, wave: number, level: number, still: boolean, newLine = false) {
    if (newLine) power = 0;
    if (newLine || previous !== action) { age = 0; previous = action; }
    age += dt;
    time += dt;
    const t = still ? 0 : time;
    const a = still ? 1.15 : age;
    const step = (start:number, duration:number) => ease((a-start)/duration);
    const pulse = (start:number, peak:number, end:number) =>
      step(start,peak-start)*(1-step(peak,end-peak));
    const speech = action !== 'idle' && action !== 'wave' && action !== 'sleep' && action !== 'sing';
    if (!speech || still) power = speech ? level : 0;
    else power += (level-power)*(1-Math.exp(-dt/(level>power ? .033 : .081)));

    // Breathing leads the shoulders. Fringe, seat and tail follow at
    // different phases. A blink closes quickly and opens more slowly.
    const b = 1.57*t;
    const blink = t%4.42;
    const blinkLid = ease((blink-3.41)/.079)*(1-ease((blink-3.514)/.133));
    const p = {
      body:1.1*sin(t*1.24)-3*wave, rise:-2.1*sin(b)-2.4*wave,
      neck:1.45*sin(b-.5)-5.2*wave, chin:.54*sin(b-.72),
      flow:.24+.085*sin(.94*t)+.44*wave, trail:.18,
      hair:2.8*sin(b-1.07)+4*wave, seat:1.12*sin(b-1.1),
      tail:3.15*sin(1.85*t)+2.5*wave, fin:5.35*sin(1.85*t-.86)+3.5*wave,
      dx:0, dy:0, tilt:0, lid:0, smile:wave, vowel:0,
    };
    if (action === 'sleep') {
      // Eyelids get heavy, briefly recover, then the chin settles on the collar.
      const settle = step(.29,.72);
      const dip = pulse(.12,.44,.74)+.65*pulse(.73,1.14,1.54);
      p.flow = .15*(1-settle)+.035*(1+sin(a*1.36));
      p.lid = .72*pulse(0,.28,.59)+step(.4,.38);
      p.neck = 6.4*settle+3.1*dip+.72*sin(1.36*a);
      p.chin = 3.1*settle+1.7*dip;
      p.rise = 3.35*settle+1.2*dip-1.56*sin(a*1.36);
      p.body = 2.85*settle+.6*sin(a*1.36-.55);
      p.hair = -2.4*pulse(.4,.71,1.05)+1.6*sin(a*1.36-1);
      p.dy = 1.65*step(.18,.54);
      p.tilt = -3*settle;
      p.tail = -4.1*step(.44,.75)+1.46*sin(a*1.36-.7);
      p.fin = -3*step(.62,.81)+2*sin(a*1.36-1.33);
    } else if (action === 'sing') {
      const lift = step(0,.32), lean = step(.14,.37);
      const sway = (delay:number) => lean*sin(4.65*(a-delay));
      p.flow = .24+.55*lean+.17*sway(.25);
      p.dx = -7.5*lift + 1.35*sway(.09);
      p.dy = -14.1*lift - 1.3*sway(.01);
      p.tilt = 7*lift+2*sway(.04);
      p.body -= 2.75*sway(.12);
      p.rise -= 2.5*lean+1.5*sway(.03);
      p.neck += 2.1*pulse(0,.15,.31)-6.2*lean+2.75*sway(.19);
      p.chin = -1.25*lean+.84*sway(.21);
      p.hair -= 3.2*sway(.31);
      p.seat += 1.38*sway(.23);
      p.tail += 2.25*sway(.27);
      p.fin += 3.5*sway(.42);
      p.lid = step(.11,.21);
      p.smile = lift;
      p.vowel = still ? .86 : lift*(.59+.29*sin(11*a)+.11*sin(16*a-.4));
    } else if (speech) {
      const lift = step(0,.17);
      p.dy = -7.7*lift-1.6*power;
      p.rise -= 1.65*lift+1.04*power;
      p.neck += 1.25*power;
      if (action === 'happy') {
        const spring = -.28*pulse(0,.08,.16)+pulse(.08,.26,.47)-.24*pulse(.4,.51,.67);
        p.flow += .56*pulse(.11,.34,.73);
        p.rise -= 5.3*spring;
        p.chin -= 1.7*spring;
        p.neck -= 3.25*spring+1.6*lift;
        p.lid = pulse(.01,.19,.54);
        p.smile = lift;
        p.seat += 1.35*pulse(.16,.34,.57);
        p.hair += 4.4*pulse(.19,.4,.67);
        p.tail += 5*pulse(.21,.46,.74);
        p.fin += 6.4*pulse(.34,.58,.92);
      } else if (action === 'puzzled') {
        const tilt = step(.075,.32)-.23*step(.61,.43);
        p.flow += .28*tilt;
        p.neck += 7.9*tilt-1.25*pulse(0,.076,.19);
        p.chin -= 1.37*tilt;
        p.body += 1.4*step(.18,.31);
        p.hair -= 3.8*pulse(.2,.49,1.1);
        p.dx = 2*tilt;
        p.tilt = -4.75*tilt;
        p.fin -= 3.6*pulse(.34,.64,1.05);
      } else if (action === 'amused') {
        const laugh = (d:number) => pulse(d,d+.118,d+.265)+.67*pulse(d+.245,d+.369,d+.556);
        p.flow += .22*laugh(.07);
        p.rise += 2.34*laugh(0);
        p.chin += 2.36*laugh(.043);
        p.body += 1.18*laugh(0);
        p.neck += 2.98*laugh(.043)-1.15*lift;
        p.hair -= 2.26*laugh(.11);
        p.dy -= 1.24*laugh(.074);
        p.lid = step(0,.12);
        p.smile = lift;
      } else {
        const nod = pulse(.025,.2,.4)-.31*pulse(.36,.51,.73);
        p.neck += 3.2*nod;
        p.chin += 2.08*nod;
        p.hair += 2.36*pulse(.145,.35,.59);
      }
    }
    // Tips track the preceding root position with their own inertia.
    p.trail = still ? p.flow : state.flow;
    // Exact critically damped step toward each target. Never restart a joint
    // from its bind pose mid-transition. Keep visual speech on the audio clock.
    for (const key of tracks) {
      const rate = key==='trail' ? 12 : key==='flow' ? 18 : key==='lid' || key==='vowel' ? 58 : key==='hair' || key==='fin' ? 21 : 31;
      const distance = state[key]-p[key];
      const v = velocity[key]+rate*distance;
      const decay = still ? 0 : Math.exp(-rate*dt);
      state[key] = p[key]+(distance+dt*v)*decay;
      velocity[key] = (velocity[key]-dt*rate*v)*decay;
    }
    return { ...state, close:Math.max(blinkLid,state.lid), power, age };
  };
}

// Both hand sockets rotate with the shaft, including the offset between
// the screen-left fingers and wrist. No small-angle approximation.
export function micSockets(dx:number,dy:number,tilt:number) {
  const co = Math.cos(tilt), si = Math.sin(tilt);
  const point = (x:number,y:number) => ({ x:184+dx+x*co-y*si, y:284+dy+x*si+y*co });
  return { left:point(-10,-1), right:point(9,1), wrist:point(-19,-2) };
}
