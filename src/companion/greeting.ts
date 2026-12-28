// 400px character coordinates. These are projected poses: at chest height
// the elbow points toward the camera and the forearm is foreshortened.
// The palm angle is absolute in torso space, independent of the cuff angle.
export function greetingAt(seconds: number) {
  // time, elbow x/y, wrist x/y, palm degrees from up, finger extension, release
  const poses = [
    [0,    152,278, 165,282, 94, 0, 0],
    [.08,  150,279, 164,283, 88, .02, .05],
    [.18,  143,274, 153,275, 55, .10, .50],
    [.29,  136,261, 138,250, 17, .23, .90],
    [.41,  134,238, 125,212,-13, .63, 1],
    [.56,  141,215, 124,182,-32, .98, 1],
    [.65,  144,212, 130,179,-13, 1, 1],
    [.73,  144,213, 132,180, -5, 1, 1],
    [.84,  140,216, 118,185,-43, .96, 1],
    [.92,  139,217, 116,187,-49, .94, 1],
    [1.07, 144,212, 131,179, -7, 1, 1],
    [1.14, 144,212, 132,180, -4, 1, 1],
    [1.27, 140,216, 118,185,-44, .96, 1],
    [1.34, 140,219, 118,190,-42, .91, 1],
    [1.47, 135,239, 124,215,-17, .63, 1],
    [1.60, 137,266, 144,256, 30, .19, .83],
    [1.72, 148,277, 162,280, 75, .04, .20],
    [1.80, 152,278, 165,282, 94, 0, 0],
  ];
  const t = Math.max(0, Math.min(1.8,seconds));
  let i = 0;
  while (poses[i+1][0] < t) i++;
  const dt = poses[i+1][0] - poses[i][0];
  const u = (t-poses[i][0])/dt;
  // Hermite interpolation. Zero velocity at extrema and no overshoot
  // between keys, including the wrist reversals during the two waves.
  function sample(k: number) {
    const slope = (j: number) => (poses[j+1][k]-poses[j][k])/(poses[j+1][0]-poses[j][0]);
    function tangent(j: number) {
      if (j === 0 || j === poses.length-1) return 0;
      const a = slope(j-1), b = slope(j);
      return a*b <= 0 ? 0 : 2*a*b/(a+b);
    }
    const a = poses[i][k], b = poses[i+1][k];
    return a + (b-a)*u*u*(3-2*u) + dt*u*(1-u)*((1-u)*tangent(i)-u*tangent(i+1));
  }
  return { elbowX:sample(1), elbowY:sample(2), wristX:sample(3), wristY:sample(4),
    roll:sample(5)*Math.PI/180, open:sample(6), release:sample(7) };
}

export function drawGreeting(c: CanvasRenderingContext2D, pose: ReturnType<typeof greetingAt>, behind: boolean) {
  const { elbowX:ex, elbowY:ey, wristX:wx, wristY:wy, roll, open } = pose;
  const ink = '#0c1043';
  const line = (path:Path2D, color:string | CanvasGradient, width:number) => {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke(path);
  };
  const paint = (path:Path2D, color:string | CanvasGradient) => {
    c.fillStyle = color;
    c.fill(path);
  };
  const gradient = (x:number,y:number,dx:number,dy:number,...colors:string[]) => {
    const g = c.createLinearGradient(x,y,x+dx,y+dy);
    colors.forEach((color,i) => g.addColorStop(i/(colors.length-1),color));
    return g;
  };
  const curve = (x:number,y:number,cx:number,cy:number,x2:number,y2:number) => {
    const p = new Path2D();
    p.moveTo(x,y);
    p.quadraticCurveTo(cx,cy,x2,y2);
    return p;
  };
  // A continuous fabric outline around both links. The highlight stays on
  // the lit side when the wrist passes in front of the elbow.
  const upper = curve(169,249,(169+ex)*.5-2,(249+ey)*.5,ex,ey);
  const cuffX = wx-4*Math.sin(roll), cuffY = wy+4*Math.cos(roll);
  const sleeve = curve(ex,ey,(ex+cuffX)*.5-1,(ey+cuffY)*.5,cuffX,cuffY);
  c.save();
  c.lineCap = c.lineJoin = 'round';
  if (behind) {
    const d = Math.hypot(ey-249,169-ex);
    const nx = (ey-249)/d, ny = (169-ex)/d;
    line(upper,ink,28);
    line(upper,gradient(ex-13*nx,ey-13*ny,26*nx,26*ny,
      '#6dbdff','#324efe','#3240e8','#2734cf','#16197b'),24);
    line(curve(169-8*nx,249-8*ny,(169+ex)/2-11*nx,(249+ey)/2-10*ny,
      ex-9*nx,ey-9*ny),'#657fff',1.3);
    c.restore();
    return;
  }
  line(sleeve,ink,29);
  line(sleeve,gradient(ex-5,ey-15,11,29,'#538dff','#344cfa','#293aea','#14248d'),25);
  // Hide the internal cap when the two sides of the sleeve line up.
  // Keep the fold as a short tapered crease on the inside of the bend.
  const upX = 169-ex, upY = 249-ey;
  const length = Math.hypot(upX,upY);
  const ux = upX/length, uy = upY/length;
  const unbend = Math.min(1,Math.max(0, (pose.open-.32)/.5));
  c.save();
  c.globalAlpha = unbend;
  c.translate(ex,ey);
  c.rotate(Math.atan2(uy,ux));
  const bridge = new Path2D('M4 -8 Q11 -12 19 -10 L22 10 Q11 13 4 8Z');
  paint(bridge,gradient(0,-11,0,22,'#2432be','#2d41e1','#344cfa','#5076ff'));
  line(curve(10,-10,15,-7,13,-1),'#172599',1.6);
  line(curve(1,10,10,13,22,9),'#83c7ff',1.5);
  c.restore();
  const bend = curve(ex-9,ey+5,ex-6,ey+12,ex+4,ey+11);
  line(bend,'#141681a8',1.4);
  line(curve(ex-10,ey-6,ex-7,ey-11,ex-1,ey-11),'#a4eeff',1.7);
  line(curve(ex-10,ey-4,ex-7,ey-9,ex-3,ey-9),'#6785ff',1.2);

  // Wrist, thumb and four fingers have their own silhouettes. The fingers
  // uncurl progressively rather than changing the whole arm at a threshold.
  c.translate(wx,wy);
  c.rotate(roll);
  const band = new Path2D('M-13 -1 Q-14 6 -10 10 Q0 14 10 10 Q14 5 13 -1 Q0 -8 -13 -1Z');
  line(band,ink,3.5);
  paint(band,gradient(-13,0,26,0,'#65baff','#354af5','#232cd5','#101377'));
  line(curve(-12,0,-2,7,12,0),'#111552',2);
  line(curve(-11,4,-10,7,-7,8),'#76dafa',1.5);
  const palm = new Path2D();
  palm.ellipse(0,-8-5*open,8.5+3.5*open,8+6*open,0,0,2*Math.PI);
  const fingers:Path2D[] = [];
  const rays = [[-9,-24,-16,-29],[-4,-27,-7,-36],[1,-28,2,-39],[7,-25,11,-35],[10,-14,19,-21]];
  for(let i=0;i<5;i++) {
    const [x,y,tx,ty] = rays[i];
    const amount = Math.max(0, Math.min(1,open + (i-2)*.22*open*(1-open)));
    const root = i === 4 ? 2+8*amount : (i-1.5)*4;
    const endX = root+(tx-root)*amount;
    const y0 = i===4 ? -6 : -14;
    const endY = y0+(ty-y0)*amount;
    fingers.push(curve(root,-10-7*amount,root+(x-root)*amount,y0+(y-y0)*amount,endX,endY));
  }
  line(palm,'#15112d',4.4);
  fingers.forEach((path,i)=>line(path,'#15112d',i===4 ? 11 : 9.5));
  const skin = gradient(-2,1,0,-28,'#f49980','#ffd1b6','#ffe4d5');
  paint(palm,skin);
  fingers.forEach((path,i)=>line(path,skin,i===4 ? 6.8 : 5.4));
  c.globalAlpha = open;
  line(curve(3,-5,2,-10-open*5,9,-12-open*4),'#d27d68',1.2);
  c.globalAlpha = 1-open;
  for(const x of [-4,0,4]) line(curve(x,-16,x-.7,-13,x,-10),'#ad5548',1.2);
  c.restore();
}
