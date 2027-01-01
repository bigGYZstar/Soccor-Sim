import type { State } from './types';

type XYZ = [number, number, number];
export type Camera = { x: number; y: number; mode: number; last: number };
const white = '#f3fff0';
const tau = Math.PI * 2;

export function stadium(c: CanvasRenderingContext2D, canvas: HTMLCanvasElement, st: State, cam: Camera) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const ball = st.ball, b = ball.pos;
  const now = performance.now();
  const ease = 1 - Math.exp(-Math.min(100, now - cam.last) / 150);
  cam.last = now;
  cam.x += (b.x - cam.x) * ease;
  cam.y += (b.y - cam.y) * ease;
  const wide = cam.mode === 1;
  const distance = wide ? 135 : 62;
  const pitch = wide ? 1.05 : .54;
  const cos = Math.cos(pitch), sin = Math.sin(pitch);
  const focal = distance * (wide ? Math.min(w/133,h/93) : Math.min(w/32,h/26));
  function project(x:number,y:number,z=0) {
    const depth = y - (wide ? 0 : cam.y);
    const k = focal / Math.max(1,distance + depth*cos - z*sin);
    return {x:w/2 + (x - (wide ? 0 : cam.x))*k, y:h*.49 - (depth*sin + z*cos)*k,k};
  }
  c.save();
  c.lineJoin = c.lineCap = 'round';
  function path(points:XYZ[], color:string, width=0) {
    c.beginPath();
    for(const pt of points) {
      const a = project(...pt);
      c.lineTo(a.x,a.y);
    }
    if(width) {
      c.strokeStyle=color; c.lineWidth=width; c.stroke();
    } else {
      c.fillStyle=color; c.fill();
    }
  }
  function oval(x:number,y:number,r:number,ry:number,color:string) {
    c.fillStyle=color; c.beginPath(); c.ellipse(x,y,r,ry,0,0,tau); c.fill();
  }
  const stands = c.createLinearGradient(0,0,0,h);
  stands.addColorStop(0,'#263a51'); stands.addColorStop(.65,'#101c28'); stands.addColorStop(1,'#060e19');
  c.fillStyle=stands; c.fillRect(0,0,w,h);
  for(let i=0;i<18;i++){
    const x=-52.5+i*105/18, left=i===0?-59:x, right=i===17?59:x+105/18;
    path([[left,-40,0],[right,-40,0],[right,40,0],[left,40,0]],i%2?'#328455':'#388e59');
  }
  for(let i=-7;i<7;i++){
    const x=i*8;
    path([[x,38,0],[x+8,38,0],[x+8,38,1.35],[x,38,1.35]],i%2?'#13253a':'#61efc2');
    const a=project(x+4,38,.45);
    c.textAlign='center'; c.font='900 '+a.k*.79+'px sans-serif';
    c.fillStyle=i%2?white:'#142434'; c.fillText('MATCH DAY',a.x,a.y);
  }
  const line=Math.max(.9,focal/distance*.11);
  function arc(x:number,y:number,r:number,start=0,end=tau) {
    path(Array.from({length:73},(_,i):XYZ=>{
      const a=start+(end-start)*i/72;
      return [x+r*Math.cos(a),y+r*Math.sin(a),0];
    }),white,line);
  }
  path([[0,-34,0],[0,34,0]],white,line);
  arc(0,0,9.15); arc(0,0,.1);
  for(const side of [-1,1]){
    const x=52.5*side;
    for(const [d,r] of [[52.5,34],[16.5,20.16],[5.5,9.16]]){
      const u=x-side*d;
      path([[x,-r,0],[u,-r,0],[u,r,0],[x,r,0],[x,-r,0]],white,line);
    }
    const angle=side===1?Math.PI:0;
    arc(41.5*side,0,.12); arc(41.5*side,0,9.15,angle-.925,angle+.925);
    const back=x+side*2;
    for(let j=0;j<=24;j++){
      const y=-3.66+j*7.32/24;
      path([[back,y,0],[back,y,2.44],[x,y,2.44]],'#ffffff80',.65);
    }
    for(let j=0;j<=8;j++){
      const z=j*2.44/8;
      path([[x,-3.66,z],[back,-3.66,z],[back,3.66,z],[x,3.66,z]],'#ffffff99',.7);
    }
    path([[x,-3.66,0],[x,-3.66,2.44],[x,3.66,2.44],[x,3.66,0]],white,line*1.6);
  }
  const players=[...st.pl].sort((a,b)=>b.pos.y-a.pos.y);
  for(const p of players){
    const a=project(p.pos.x,p.pos.y);
    oval(a.x,a.y,.49*a.k,.19*a.k,'#08211b55');
  }
  for(const p of players){
    const {x,y}=p.pos, a=project(x,y), k=a.k;
    if(a.x < -k || a.x>w+k || a.y<0 || a.y>h+3*k) continue;
    const speed=Math.hypot(p.vel.x,p.vel.y);
    const stride=Math.sin(st.time*22.5*13+p.idx)*Math.min(1,speed/5);
    const dir=Math.atan2(p.face.y,p.face.x), dx=Math.cos(dir),dy=Math.sin(dir);
    const joint=(u:number,v:number,z:number):XYZ=>[x+dx*u-dy*v,y+dy*u+dx*v,z];
    const shirt=p.isGK?(p.isBlue?'#ffbf27':'#aa70ff'):p.isBlue?'#2172ff':'#fc394a';
    const skin=['#c98252','#88462e','#f0b784'][p.idx%3];
    const shorts=p.isBlue?'#122a66':'#f5f2e8';
    const owner=ball.owner===p.idx;
    if(owner) arc(x,y,.64,0,tau);
    const bob=.05*Math.abs(stride);
    for(const side of [-1,1]){
      const swing=side*stride;
      const knee=joint(.11+swing*.19,side*.13,.51+bob);
      const ankle=joint(swing*.37,side*.14,.09+Math.max(0,-swing)*.22);
      path([knee,ankle],shirt,k*.135);
      path([joint(0,side*.12,.93+bob),knee],shorts,k*.195);
      path([ankle,[ankle[0]+dx*.16,ankle[1]+dy*.16,ankle[2]]],'#101827',k*.13);
      const elbow=joint(-.09-swing*.22,side*.32,1.14+bob);
      path([elbow,joint(.14-swing*.33,side*.32,1.02+bob)],skin,k*.12);
      path([joint(.07,side*.18,1.4+bob),elbow],shirt,k*.17);
    }
    path([joint(0,0,.94+bob),joint(.07,0,1.34+bob)],'#10243b',k*.49);
    path([joint(0,0,.98+bob),joint(.07,0,1.36+bob)],shirt,k*.44);
    const head=project(...joint(.11,0,1.64+bob));
    oval(head.x,head.y,.159*k,.18*k,skin);
    oval(head.x-dx*k*.03,head.y-.1*k,.155*k,.103*k,'#241b20');
    if(owner){
      c.font='bold 12px sans-serif'; c.textAlign='center';
      const name=p.num+'  '+(p.cardName||p.posLabel);
      const width=c.measureText(name).width+14;
      c.fillStyle='#0b1929ed'; c.fillRect(head.x-width/2,head.y-k*.2-23,width,19);
      c.fillStyle=white; c.fillText(name,head.x,head.y-k*.2-9);
    }
  }
  const shadow=project(b.x,b.y), a=project(b.x,b.y,.12+(ball.z||0)), r=Math.max(3,a.k*.14);
  oval(shadow.x,shadow.y,r*1.35,r*.56,'#061b23aa');
  oval(a.x,a.y,r+1,r+1,'#142230'); oval(a.x,a.y,r,r,white);
  oval(a.x+r*.22,a.y-r*.18,r*.39,r*.39,'#132235');
  c.translate(w/2,16);
  c.fillStyle='#091727ed'; c.fillRect(-123,0,246,34);
  c.fillStyle='#398aff'; c.fillRect(-123,0,5,34);
  c.fillStyle='#ff4859'; c.fillRect(118,0,5,34);
  c.font='bold 14px monospace'; c.textAlign='center'; c.fillStyle=white;
  c.fillText('BLU  '+st.scoreBlue+' – '+st.scoreRed+'  RED',-48,22);
  const sec=Math.floor(st.matchClock*60+1e-6);
  c.fillStyle='#75fcd0';
  c.fillText((st.half===1?'前':'後')+' '+String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'),74,22);
  const msg=st.halftimeShow?'HALF TIME':st.kickoffReady?'KICK OFF':st.screenEffect.timer>0?st.screenEffect.text:'';
  if(msg){
    c.fillStyle='#091727de'; c.fillRect(-110,40,220,28);
    c.fillStyle=white; c.fillText(msg,0,59,205);
  }
  c.restore();
}
