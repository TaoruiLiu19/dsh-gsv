import { createMotion, micSockets } from './motion.js';
import { drawGreeting, greetingAt } from './greeting.js';
import { atlasSource } from './atlas.js';
import { petV2Source } from './pet-v2.js';
import { portraitSource } from './portraits.js';
import { createStage } from './stage.js';

// The two links always keep their lengths. Clamp an unreachable wrist target
// before solving the elbow, so a large gesture can never stretch a sleeve.
export function solveArm(x: number, y: number, upper: number, lower: number, side: number) {
  const d = Math.max(Math.abs(upper - lower) + .01, Math.min(upper + lower - .01, Math.hypot(x, y)));
  const axis = Math.atan2(y, x);
  const shoulder = axis + side * Math.acos((upper ** 2 + d ** 2 - lower ** 2) / (2 * upper * d));
  const elbow = -side * Math.acos((d ** 2 - upper ** 2 - lower ** 2) / (2 * upper * lower));
  return { shoulder, elbow };
}

type Artwork = { idle: HTMLCanvasElement; wave: HTMLCanvasElement; sing: HTMLCanvasElement; sleep: HTMLCanvasElement };

// Keep the original painted pixels, including the outline and WebP palette.
// Snapshot the poster frame once: the baked motion must not fight the bones.
export async function loadXijing(base: string): Promise<Artwork> {
  async function first(name: string) {
    const image = new Image();
    image.src = base + name + '.webp';
    await image.decode();
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = 400;
    sheet.getContext('2d')!.drawImage(image, 0, 0);
    return sheet;
  }
  const [idle,wave,sing,sleep] = await Promise.all(['idle','wave','sing','sleep'].map(first));
  return { idle,wave,sing,sleep };
}

// Bind coordinates refer to the bundled 400px originals. The old mouth, both
// eyes and the headphones share one skull transform even when the neck tilts.
export function createXijing(canvas: HTMLCanvasElement, art: Artwork) {
  const c = canvas.getContext('2d')!;
  // Paint the sleeve at the original sprite resolution. Compositing it at
  // the same density keeps the highlights and outlines consistent.
  const armLayer = document.createElement('canvas');
  // Cover the complete hand sweep, sleeves and eyelids in rig coordinates.
  armLayer.width = 216;
  armLayer.height = 208;
  const brush = armLayer.getContext('2d')!;
  brush.translate(-56,-112);
  const scratch = { image: armLayer, x:56, y:112 };
  function resetLayer() { brush.clearRect(scratch.x,scratch.y,armLayer.width,armLayer.height); }
  const rad = Math.PI / 180, sin = Math.sin, cos = Math.cos;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const ease = (v: number) => { const u = clamp(v); return u * u * (3 - 2 * u); };
  function joint(x: number, y: number, angle: number, draw: () => void) {
    c.save();
    c.translate(x,y);
    c.rotate(angle);
    c.translate(-x,-y);
    draw();
    c.restore();
  }
  // Store only each cel's padded bounds, retaining its original joint space.
  type Cel = { image: HTMLCanvasElement; x: number; y: number };
  function region(x: number, y: number, width: number, height: number, d: string, source = art.idle): Cel {
    const part = document.createElement('canvas');
    part.width = width;
    part.height = height;
    const brush = part.getContext('2d')!;
    brush.translate(-x,-y);
    brush.save();
    brush.clip(new Path2D(d));
    brush.drawImage(source,0,0);
    brush.restore();
    return { image:part, x, y };
  }
  // Only constant contours are cached. Joint-dependent paths stay transient.
  const contours = new Map<string, Path2D>();
  function fill(d: string, color: string) {
    c.fillStyle = color;
    let path = contours.get(d);
    if (!path) { path = new Path2D(d); contours.set(d,path); }
    c.fill(path);
  }
  function stamp(part: Cel, dx = 0, dy = 0) { c.drawImage(part.image,part.x+dx,part.y+dy); }
  function dot(x: number,y: number,r: number,color: string) {
    c.beginPath();
    c.arc(x,y,r,0,Math.PI*2);
    c.fillStyle = color;
    c.fill();
  }
  function glint(x: number,y: number,size: number,color: string) {
    if (size < .5) return;
    c.save();
    c.translate(x,y);
    const d = size*.14;
    c.beginPath();
    c.moveTo(0,-size);
    c.quadraticCurveTo(d,-d,size,0);
    c.quadraticCurveTo(d,d,0,size);
    c.quadraticCurveTo(-d,d,-size,0);
    c.quadraticCurveTo(-d,-d,0,-size);
    c.fillStyle = color;
    c.fill();
    c.restore();
  }
  const fin = region(266,193,94,89,'M270 228L278 215L285 208L297 214L304 215L329 197H356V278H315L311 272L295 268L274 254Z');
  const tail = region(228,256,106,99,'M294 266L313 269L330 283L315 338L272 351H232L245 329L250 312L260 309L263 305L260 290L280 284Z');
  // Trace individual locks along the original ink lines. The roots slide
  // under the fringe, leaving the highlights rigid even at full extension.
  const crown = region(100,110,49,59,'M104 136Q116 114 136 122L136 137L127 147L142 147L145 155Q115 165 105 150Z');
  const wisp = region(79,128,57,42,'M83 142Q90 132 105 135L107 149L119 155L132 161L112 166L93 164Z');
  const sweep = region(68,124,84,77,'M72 181Q78 166 95 160Q112 153 137 161Q125 173 139 182L148 189Q133 192 115 181Q97 173 93 187L99 189L93 197L74 197Z');
  // Complete the rim hidden underneath the two smaller curls in the poster.
  const rim = sweep.image.getContext('2d')!;
  rim.lineCap = 'round';
  rim.strokeStyle = '#131347';
  rim.lineWidth = 2.6;
  rim.stroke(new Path2D('M90 164Q108 154 130 160'));
  rim.strokeStyle = '#f6f6fe';
  rim.lineWidth = 1.95;
  rim.stroke(new Path2D('M88 163Q105 152 129 157'));
  const middle = region(85,181,67,43,'M89 206Q95 185 115 185Q132 192 147 186L148 195L122 204L109 204L106 216L99 220L92 217Z');
  const lower = region(99,186,61,68,'M103 232Q104 205 136 199L153 190L156 210Q128 218 123 234L132 243L125 250L110 247Z');
  const nape = region(121,200,47,66,'M127 232Q130 211 156 204L164 214L161 246L148 262L125 262L126 253L142 247Z');
  const temple = region(142,177,33,71,'M146 187L160 181L164 207L171 213L157 238L151 244L146 220L152 214L146 204Z');
  const earLock = region(238,148,75,91,'M262 152Q289 156 287 188L284 190Q309 203 301 226L289 235Q280 227 256 217L242 211Q283 211 262 152Z',art.sleep);
  function backHair(flow:number, trail:number, follow:number) {
    // At rest the long lock falls down beside the cheek. In a lift the
    // crown leads and the ends open out last, then settle under gravity.
    joint(260,186,rad*(18-18*trail)-follow,()=>stamp(earLock,1,4));
    fill('M249 196Q285 201 266 227Q255 238 236 220Z','#10104a');
    fill('M259 201Q281 212 262 227L249 221Z','#192589');
    const tuck = 1-ease((flow-.1)/.88);
    // The side fringe used to sit against the flying locks. Restore its
    // outer ink and light rim where the locks have dropped below it.
    c.save();
    c.globalAlpha = ease((tuck-.45)/.42);
    fill('M144 142Q125 151 126 174Q126 184 121 192Q121 200 142 198L152 163Z','#f9f8ff');
    fill('M144 143Q127 152 128 174Q127 185 123 192Q124 198 142 198L153 162Z','#0c0b43');
    fill('M144 146Q127 156 131 177Q126 193 138 195L152 165Z','#2231aa');
    fill('M143 147Q130 157 131 169L143 160Z','#425dfa');
    c.restore();
    joint(147,160,rad*(-16+17*flow)+follow,()=>stamp(crown,49*tuck,22*tuck));
    joint(146,162,rad*(-20+21*flow)+follow,()=>stamp(wisp,48*tuck,23*tuck));
    fill('M150 146Q113 180 139 235L161 250L182 205L165 154Z','#121047');
    joint(151,205,rad*(-17+19*trail)+follow,()=>stamp(nape,12*tuck,-1));
    joint(151,191,rad*(-51+55*trail)+follow,()=>stamp(lower));
    joint(148,185,rad*(-69+69*(.45*flow+.55*trail))+follow,()=>stamp(middle));
    joint(148,181,rad*(-85+87*flow)+follow,()=>stamp(sweep,3*tuck,6*tuck));
    stamp(temple);
  }
  const skull = region(124,56,181,175,'M138 60H301V195Q299 208 290 210L279 207Q273 226 258 226L239 225L222 227L211 225L210 221L195 222Q178 223 165 210L157 201L151 211L139 207L140 187L128 178L142 149L137 143Z');
  const hood = region(147,213,133,107,'M164 238L175 217L192 220L194 224H210L212 219L228 217L245 224L267 225L276 250L261 280L266 310L253 316L228 296L213 292L219 282L215 263L206 266L207 250L195 243L181 247L174 264L160 271L151 270Z');
  const seat = region(107,281,147,90,'M111 311L135 285L152 291L164 293L184 295L220 295L232 296L250 316L248 333L237 351L201 367H112Z');
  const jacket = region(134,242,49,57,'M138 287Q156 260 169 246L177 262L179 271Q172 277 175 288L158 290L148 295Z',art.wave);
  const cord = region(160,228,30,41,'M172 246L179 232L186 237L178 252L176 264L169 265L164 257Z');
  const rightCord = region(202,232,30,43,'M209 243Q213 236 218 242L218 254Q228 262 217 271L208 268L206 260L212 255Z');
  const mic = region(168,237,47,79,'M181 269Q172 265 176 254Q180 241 194 242Q211 246 208 263L201 270L198 276Q205 289 195 295L185 295L181 306Q175 312 172 305L177 289Z');
  // These small cels preserve the eyelash thickness, outer corners and
  // pixel softness of the two original expressions. Undo the head tilt
  // of each source before attaching them to the idle head.
  const softLeft = region(149,204,28,20,'M153 214Q162 215 170 208L173 212Q167 220 155 220Z',art.sleep);
  const softRight = region(186,188,34,22,'M190 200Q205 200 212 192L216 195Q210 206 190 206Z',art.sleep);
  const joyLeft = region(168,144,29,26,'M172 159Q185 148 193 157L193 162Q186 156 173 166Z',art.sing);
  const joyRight = region(209,148,36,32,'M213 165Q220 152 237 166L241 171L236 176Q228 163 213 165Z',art.sing);
  function eyes(closed: number, wave: number, smile: number) {
    // Let the upper lid travel farther than the lower lid. Almost all the
    // pupil is hidden before the lashes rest on the cheek.
    if (Math.max(closed,wave) < .001) return;
    resetLayer();
    function lash(part:Cel,sx:number,sy:number,x:number,y:number,angle:number) {
      brush.save();
      brush.translate(x,y);
      brush.rotate(angle);
      brush.drawImage(part.image,part.x-sx,part.y-sy);
      brush.restore();
    }
    function lid(left:boolean,u:number) {
      if (u < .001) return;
      const joy = ease(smile);
      const x = left ? 176 : 220;
      const y = left ? 183 : 187;
      const w = left ? 14 : 16;
      const v = ease(u/.73);
      const edge = y + 3.5 - joy*2.6;
      const arc = 1.4 - joy*5.1;
      const top = edge - (1-v)*13;
      const bottom = edge + (1-v)*11 - 6*ease((u-.30)/.34);
      const lidPath = (h:number,bend:number) =>
        'M'+(x-w)+' '+h+'q'+w+' '+(2*bend)+' '+(2*w)+' 0';
      brush.save();
      brush.globalAlpha = ease(u/.26);
      brush.clip(new Path2D(left
        ? 'M161 177L165 170L168 168Q178 162 185 168L191 177L190 191L183 197L169 195L165 190Z'
        : 'M204 181Q211 164 227 171L238 182L237 189L231 197L224 202L211 202L204 193Z'));
      brush.fillStyle = '#fddecd';
      brush.fill(new Path2D(lidPath(top,arc*v-6*(1-v))+'v-32h-'+(2*w)+'Z'));
      brush.fill(new Path2D(lidPath(bottom,arc*v+4*(1-v))+'v32h-'+(2*w)+'Z'));
      brush.restore();
      brush.save();
      const mix = ease((u-.39)/.17);
      if (mix < 1) {
        const width = w-1-2.7*v;
        const arch = 2*(arc*v-6*(1-v));
        const path = new Path2D();
        path.moveTo(x-width,top);
        path.quadraticCurveTo(x,top+arch-3.5,x+width,top);
        path.quadraticCurveTo(x,top+arch+4.5,x-width,top);
        brush.globalAlpha = (1-mix*mix)*ease(u/.27);
        brush.fillStyle = '#100d2d';
        brush.fill(path);
      }
      if (mix > 0) {
        // Let a little of the painted cheek colour return under the eye.
        brush.globalAlpha = mix*.22;
        brush.fillStyle = '#fc927f';
        const cheek = new Path2D();
        cheek.ellipse(left?174:220,left?196:201,7.6,3.25,-.12,0,Math.PI*2);
        brush.fill(cheek);
        if (joy < 1) {
          brush.globalAlpha = mix*(1-joy);
          if (left) lash(softLeft,163,216,x,top+1,.30);
          else lash(softRight,203,201,x,top+1,.31);
        }
        if (joy > 0) {
          brush.globalAlpha = mix*joy;
          if (left) lash(joyLeft,183,160,x,top,-.12);
          else lash(joyRight,226,165,x,top,-.2);
        }
      }
      brush.restore();
    }
    lid(true,Math.max(closed,wave));
    lid(false,closed);
    stamp(scratch);
  }
  function mouth(open: number) {
    const u = clamp(open);
    if (u >= .96) return;
    c.save();
    c.globalAlpha = 1-ease((u-.69)/.27);
    fill('M185 198Q193 197 204 200L204 209L200 214L189 213L185 208Z','#fddecd');
    c.beginPath();
    c.moveTo(187,201);
    c.quadraticCurveTo(195,208-8*u,202,203);
    c.quadraticCurveTo(195,208+12*u,187,201);
    c.fillStyle = '#e87c69';
    c.fill();
    c.lineWidth = 1.45;
    c.strokeStyle = '#8d3e31';
    c.stroke();
    c.restore();
  }
  // Rigid two-link sleeves. Source and target joints are in the same
  // coordinate frame; the microphone and fingers use a single wrist socket.
  function link(part: Cel, sx: number, sy: number, x: number, y: number, angle: number) {
    c.save();
    c.translate(x,y);
    c.rotate(angle);
    c.translate(-sx,-sy);
    stamp(part);
    c.restore();
  }
  // Preserve the original contact geometry for both grips. Only the
  // screen-left hand releases the mic; the other remains constrained.
  function holdMic(x: number, y: number) {
    const upper = Math.hypot(8,27);
    const { shoulder } = solveArm(x-221,y-254,upper,Math.hypot(36,4),-1);
    const ex = 221+upper*cos(shoulder), ey = 254+upper*sin(shoulder);
    const angle = Math.atan2(ey-y,ex-x);
    const sleeve = new Path2D();
    sleeve.moveTo(221,254);
    sleeve.quadraticCurveTo(ex+2,257,ex,ey);
    sleeve.quadraticCurveTo(ex-3,ey+5,x+11*cos(angle),y+11*sin(angle));
    // One contour through shoulder, elbow and cuff. The outer seam bends
    // with the elbow while the embroidery stays on the illuminated side.
    brush.save();
    brush.lineCap = brush.lineJoin = 'round';
    function stroke(path: Path2D, width:number, color:string | CanvasGradient) {
      brush.strokeStyle = color;
      brush.lineWidth = width;
      brush.stroke(path);
    }
    stroke(sleeve,29,'#0d0b46');
    const shade = brush.createLinearGradient(ex-16,ey-17,ex-4,ey+16);
    shade.addColorStop(0,'#4367ff');
    shade.addColorStop(.42,'#334bef');
    shade.addColorStop(.82,'#2537cd');
    shade.addColorStop(1,'#141781');
    stroke(sleeve,25,shade);
    stroke(new Path2D('M222 244Q'+(ex+8)+' 249 '+(ex+10)+' '+(ey-4)),1.5,'#4b67ff');
    brush.translate(x,y);
    brush.rotate(angle);
    stroke(new Path2D('M9 -11Q19 -15 29 -6Q23 -11 14 -8'),1,'#2023a5');
    stroke(new Path2D('M12 -11Q18 -13 24 -9'),1.6,'#70bcff');
    stroke(new Path2D('M21 13Q33 14 39 6'),1.3,'#121877');
    const band = new Path2D('M3 -11Q12 -14 16 -9Q22 0 16 10Q13 14 4 11Z');
    stroke(band,3,'#11124a');
    brush.fillStyle = shade;
    brush.fill(band);
    stroke(new Path2D('M5 -11Q12 0 6 11'),1.6,'#14166f');
    stroke(new Path2D('M10 -10Q14 -9 15 -6'),1.3,'#599fff');
    brush.restore();
  }
  const descent = 1.34;
  let progress = 0, queuedWave = false;
  let exitPose: ReturnType<typeof greetingAt> | undefined;
  function greeting(dt: number) {
    if (still) {
      progress = pose === 'wave' ? .65 : 0;
      exitPose = undefined;
      queuedWave = false;
    } else if (pose === 'wave' || progress >= descent) {
      progress = Math.min(1.8, progress + dt);
      if (progress === 1.8 && queuedWave) { progress = 0; queuedWave = false; }
    } else if (progress <= .56) {
      progress = Math.max(0,progress-dt);
    } else {
      // Interrupted during a wave. Join the descending arc from the exact
      // visible wrist/elbow positions rather than snapping to a return key.
      exitPose = greetingAt(progress);
      progress = descent;
    }
    const sample = greetingAt(progress);
    if (exitPose) {
      const w = 1-ease((progress-descent)/.18);
      for (const key of Object.keys(sample) as (keyof typeof sample)[]) {
        sample[key] += (exitPose[key]-sample[key])*w;
      }
      if (!w) exitPose = undefined;
    }
    return sample;
  }
  const advance = createMotion();
  let pose = 'idle', emotion = 'neutral', speaking = false, fallback = false, pearl = false;
  let newLine = false, muted = false;
  let level = 0, still = false, enabled = true, last = 0, frame = 0;
  // On Windows a visible dsh-app document can receive just one compositor
  // callback per second. Race a single deadline against rAF in this host only.
  // A late frame must never advance the joints twice or outlive the canvas.
  const native = typeof location !== 'undefined' && location.protocol === 'dsh-app:';
  let deadline = 0, nextPaint = 0, paused = false;
  function refresh() {
    nextPaint = 0;
    cancelFrame();
    run();
  }
  function cancelFrame() {
    if (frame) cancelAnimationFrame(frame);
    if (deadline) window.clearTimeout(deadline);
    frame = deadline = 0;
  }
  function run() {
    if (!enabled || paused || document.hidden || frame) return;
    frame = requestAnimationFrame(draw);
    if (native) {
      const resting = pose === 'idle' && !speaking && (progress === 0 || progress === 1.8) && !still;
      deadline = window.setTimeout(() => {
        deadline = 0;
        cancelAnimationFrame(frame);
        draw(performance.now());
      }, resting ? 80 : 40);
    }
  }
  function draw(now: number) {
    frame = 0;
    if (deadline) { window.clearTimeout(deadline); deadline = 0; }
    if (native) now = performance.now();
    if (!enabled || paused || document.hidden) return;
    if (!still && now + 1 < nextPaint) { run(); return; }
    const dt = last ? Math.min(.25, Math.max(0,(now-last)/1000)) : 1/60;
    last = now;
    const hand = greeting(dt);
    const wave = hand.open;
    const motion = advance(speaking ? emotion : pose,dt,wave,speaking && !fallback ? level : 0,still,newLine);
    newLine = false;
    const { rise, close, power, age, dx, dy } = motion;
    const body = rad*motion.body, neck = rad*motion.neck, follow = rad*motion.hair;
    const lip = speaking
      ? (fallback ? (still ? .58 : .49+.47*sin(16*age)) : Math.sqrt(power))
      : muted ? 0 : Math.max(wave,motion.vowel);
    c.setTransform(canvas.width/400,0,0,canvas.height/400,0,0);
    c.clearRect(0,0,400,400);
    c.lineCap = c.lineJoin = 'round';
    joint(236,309,rad*motion.tail,()=>{
      stamp(tail);
      joint(304,266,rad*motion.fin,()=>stamp(fin));
    });
    c.save();
    c.translate(0,rise);
    joint(196,301,body,()=>{
      // Hidden overlaps behind the neckline and sleeves at joint extremes.
      fill('M164 206L253 199Q272 235 253 246L228 268L165 241Z','#141550');
      fill('M190 213H212V234L195 243L187 226Z','#f7a18e');
      const head = (draw: () => void) => {
        c.save();
        c.translate(0,motion.chin);
        joint(201,222,neck,draw);
        c.restore();
      };
      head(()=>backHair(motion.flow,motion.trail,follow));
      stamp(hood);
      head(()=>{
        // Continue the curl hidden by the tail in the original resting cel.
        fill('M270 195Q300 197 287 210Q280 217 265 217L262 210Z','#101047');
        fill('M281 200L290 205Q286 213 272 215Z','#2434ab');
        fill('M284 201L289 205Q286 211 280 212Z','#356cff');
        stamp(skull);
        eyes(close,wave,motion.smile);
        mouth(lip);
        if (pearl && speaking && age < .96 && !still) {
          const u = age/.96;
          c.save();
          c.globalAlpha = ease(u*7)*ease((1-u)*4);
          c.translate(-7*u,27*u*u);
          fill('M166 192 Q153 205 166 209 Q178 206 166 192','#164393');
          fill('M166 195 Q156 205 166 207 Q174 205 166 195','#76dafe');
          dot(164,202,1.8,'#fff');
          c.restore();
        }
      });
    });
    c.restore();
    joint(191,303,rad*motion.seat,()=>{
      stamp(seat);
      // The resting microphone covers the centre of the hem. Continue its
      // stitched edge underneath so lifting the mic doesn't leave a second tip.
      fill('M161 292Q178 297 197 292L192 301Q184 305 178 311L165 301Z','#c6cfef');
      fill('M164 293Q178 300 191 295L190 301Q183 303 178 309L167 302Z','#f2f2ff');
      fill('M172 295L170 305L171 305L174 295M185 296L187 304L188 303L186 295','#adbae2');
      fill('M152 286Q173 266 226 285Q231 294 218 295Q196 293 182 298Q147 296 152 286Z','#111353');
    });
    c.save();
    c.translate(0,rise);
    joint(196,301,body,()=>{
      // The wave cel contains the folds behind the released hand.
      fill('M156 271L173 262L179 250L190 243L202 245L215 265L233 277L228 295Q202 290 181 299L167 294L153 292Z','#2037c9');
      fill('M152 293Q173 284 182 293Q213 278 229 294Q203 289 181 298Q161 288 152 293Z','#141f80');
      fill('M182 292Q186 262 198 251L187 294Z','#131972');
      fill('M187 287L197 258L189 291Z','#537eff');
      fill('M152 291Q163 290 181 296Q206 288 224 294Q202 291 182 298Q165 292 152 293Z','#0e115b');
      fill('M151 289Q168 283 181 294Q163 288 151 291Z','#567aff');
      stamp(jacket);
      const tilt = rad*motion.tilt;
      const { left, right, wrist } = micSockets(dx,dy,tilt);
      const contact = 1-hand.release;
      const upper = Math.hypot(17,29);
      const grip = solveArm(left.x-169,left.y-249,upper,Math.hypot(22,5),1);
      hand.elbowX += contact*(169+upper*cos(grip.shoulder)-152);
      hand.elbowY += contact*(249+upper*sin(grip.shoulder)-278);
      hand.wristX += contact*(wrist.x-165);
      hand.wristY += contact*(wrist.y-282);
      hand.roll += contact*tilt;
      resetLayer();
      drawGreeting(brush,hand,true);
      holdMic(right.x,right.y);
      stamp(scratch);
      stamp(cord);
      stamp(rightCord);
      link(mic,184,284,184+dx,284+dy,tilt);
      if (hand.release > 0) {
        // The original fist occludes this strip of the shaft.
        c.save();
        c.translate(dx,dy);
        c.globalAlpha = ease(hand.release*3);
        joint(184,284,tilt,()=>{
          fill('M179 273L185 274L180 294L174 295Z','#171438');
          fill('M180 274L183 275L179 293L176 294Z','#484c70');
          fill('M180 275L181 275L177 292L176 292Z','#9eaac4');
        });
        c.restore();
      }
      resetLayer();
      drawGreeting(brush,hand,false);
      stamp(scratch);
    });
    c.restore();
    if (speaking && emotion==='happy' && !still && age < .78) {
      glint(110,111,12*sin(Math.PI*age/.78)**2,'#ffed89');
      glint(97,126,6*sin(Math.PI*clamp((age-.1)/.66))**2,'#fff');
    }
    // Use the real elapsed time for the springs. Limit raster work on high
    // refresh screens, but preserve the fast wrist arc and its return.
    if (!still) {
      const movingHand = pose === 'wave' || (progress > 0 && progress < 1.8);
      const resting = !speaking && pose === 'idle' && age > .4 && close < .001;
      const interval = 1000 / (movingHand ? 60 : resting ? 15 : 30);
      nextPaint = nextPaint && now - nextPaint < interval / 2 ? nextPaint + interval : now + interval;
      run();
    }
  }
  function visibility() {
    cancelFrame();
    last = nextPaint = 0;
    run();
  }
  document.addEventListener('visibilitychange',visibility);
  run();
  return {
    pose(name: string) {
      queuedWave = name === 'wave' && pose !== 'wave' && progress >= descent && progress < 1.8;
      if (!name || (name === 'wave' && progress >= 1.8)) {
        progress = 0;
        exitPose = undefined;
      }
      if (name === 'sing' || name === 'wave') muted = false;
      pose = name;
      enabled = !!name;
      refresh();
    },
    speak(mood: string, preview: boolean, tear: boolean) {
      speaking = true;
      newLine = true;
      emotion = mood;
      fallback = preview;
      pearl = tear;
      pose = 'idle';
      queuedWave = false;
      level = 0;
      refresh();
    },
    energy(value: number) { level = clamp(value); run(); },
    stop() {
      muted = true;
      speaking = false;
      pearl = false;
      level = 0;
      refresh();
    },
    reduce(value: boolean) { still = value; refresh(); },
    pause(value: boolean) {
      if (value === paused) return;
      paused = value;
      visibility();
    },
    dispose() {
      enabled = false;
      cancelFrame();
      document.removeEventListener('visibilitychange',visibility);
    },
  };
}

// tsc emits standalone functions. Serve exactly the same code in both the
// classic overlay script and the optional DSH module, without an eval step.
export const rigSource = createMotion.toString() + "\n" + micSockets.toString() + "\n" + greetingAt.toString() + '\n' + drawGreeting.toString() + '\n' + loadXijing.toString() + "\n" + solveArm.toString() + '\n' + createXijing.toString();

// Both the DSH module and the classic browser source use this switcher.
// Never tear down the current renderer until its replacement is decoded.
export const characterSource = [rigSource, createStage.toString(), atlasSource, petV2Source, portraitSource].join('\n') + String.raw`
function characterSlot(canvas, base, mounted, failed) {
  let puppet, active, requested, revision = 0;
  async function select(name) {
    const next = ['dafeiyu','dragon','claude','gemini'].includes(name) ? name : 'xijing';
    if (requested === next) return;
    requested = next;
    const id = ++revision;
    if (active === next) return true;
    try {
      let create;
      if (next === 'dafeiyu') create = await loadDafeiyu(base);
      else if (next === 'dragon' || next === 'gemini') create = await loadPetV2(base, next);
      else if (next === 'claude') create = await loadPortraits(base);
      else {
        const art = await loadXijing(base);
        create = () => createXijing(canvas, art);
      }
      if (revision !== id) return false;
      const replacement = create(canvas);
      puppet?.dispose();
      puppet = replacement;
      active = next;
      mounted(puppet, active);
      return true;
    } catch {
      if (revision !== id) return false;
      requested = active;
      failed?.(next);
      if (!active && next !== 'xijing') return select('xijing');
      return false;
    }
  }
  return { select, dispose() { ++revision; puppet?.dispose(); puppet = undefined; } };
}
`;
