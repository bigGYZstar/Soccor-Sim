import {appearance,createOverlay} from './roster.js';
import * as T from 'three';

// World units are metres. Local forward is +Z; pitch Y maps to world -Z.
export function createArena(canvas) {
  canvas.style.imageRendering='pixelated';
  const context=canvas.getContext('webgl2',{antialias:false,alpha:false,powerPreference:'high-performance'});
  const renderer=context?new T.WebGLRenderer({canvas,context,antialias:false,alpha:false}):software(canvas);
  const overlay=createOverlay(canvas),marker=new T.Vector3();
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(39,1,.12,360);
  scene.background=new T.Color(0xb2d7ef);
  scene.fog=new T.FogExp2(0xbad6e9,.0036);
  scene.add(new T.HemisphereLight(0xfffaff,0xb9d3b6,1.65));
  const sun=new T.DirectionalLight(0xffefd4,2.15);
  sun.position.set(-35,60,28);scene.add(sun);
  let seed=7309;
  function rand(){seed=seed*16807%2147483647;return seed/2147483647}
  function texture(w,h,paint){
    const el=document.createElement('canvas');el.width=w;el.height=h;
    paint(el.getContext('2d'),w,h);
    const t=new T.CanvasTexture(el);t.colorSpace=T.SRGBColorSpace;t.anisotropy=4;return t;
  }
  const basic=options=>new T.MeshBasicMaterial(options);
  const box=new T.BoxGeometry(), sphere=new T.SphereGeometry(1,8,6);
  function mesh(geo,mat,x,y,z){
    const m=new T.Mesh(geo,mat);m.position.set(x,y,z);scene.add(m);return m;
  }
  function block(mat,x,y,z,w,h,d){
    const m=mesh(box,mat,x,y,z);m.scale.set(w,h,d);return m;
  }
  const white=basic({color:0xffffff}), steel=new T.MeshLambertMaterial({color:0x647383});
  const turf=texture(3072,2048,(c,w,h)=>{
    c.fillStyle='#196644';c.fillRect(0,0,w,h);
    c.translate(w/2,h/2);c.scale(25,25);
    for(let i=0;i<20;i++){
      c.fillStyle=i%2?'#258448':'#349a4b';c.fillRect((i-10)*5.25,-34,5.26,68);
    }
    for(let i=0;i<40000;i++){
      c.fillStyle=rand()<.5?'#ffe95e17':'#0a271323';c.fillRect(rand()*122-61,rand()*82-41,.15+rand()*.15,.12);
    }
    c.lineWidth=.17;c.strokeStyle='#faffef';c.fillStyle='#fff';
    function circle(x,y,r,a=0,b=6.284){c.beginPath();c.arc(x,y,r,a,b);c.stroke()}
    c.strokeRect(-52.5,-34,105,68);c.fillRect(-.06,-34,.12,68);
    circle(0,0,9.15);circle(0,0,.12);
    for(let s of [-1,1]){
      c.save();c.scale(s,1);
      c.strokeRect(36,-20.16,16.5,40.32);c.strokeRect(47,-9.16,5.5,18.32);
      circle(41.5,0,.125);circle(41.5,0,9.15,Math.PI-.925,Math.PI+.925);
      circle(52.5,34,1,Math.PI,1.5*Math.PI);circle(52.5,-34,1,Math.PI/2,Math.PI);
      c.restore();
    }
    c.fillStyle='#10285860';c.beginPath();c.moveTo(-62,-42);c.lineTo(62,-42);c.lineTo(62,42);c.lineTo(47,42);c.lineTo(54,-25);c.lineTo(-62,-19);c.fill();
  });
  mesh(new T.PlaneGeometry(122.88,81.92,36,24),basic({map:turf}),0,0,0).rotation.x=-Math.PI/2;
  block(steel,0,-.22,0,152,.35,116);
  const net=texture(64,64,c=>{c.fillStyle='#ffffffbf';c.fillRect(0,0,4,64);c.fillRect(0,0,64,4)});
  net.wrapS=net.wrapT=T.RepeatWrapping;net.repeat.set(42,15);
  const lace=basic({map:net,transparent:true,side:T.DoubleSide,depthWrite:false});
  for(let s of [-1,1]){
    for(let q of [-1,1]){
      block(white,s*52.5,1.25,q*3.72,.12,2.50,.12);
      block(lace,s*53.5,1.25,q*3.72,2,2.50,.01);
      block(white,s*52.5,.76,q*34,.04,1.52,.04);
      block(basic({color:0xffac23}),s*52.7,1.38,q*34,.4,.28,.02);
    }
    block(white,s*52.5,2.50,0,.12,.12,7.56);
    block(lace,s*54.5,1.25,0,.01,2.50,7.44);
    block(lace,s*53.5,2.50,0,2,.01,7.44);
  }
  // Rounded stadium tiers, with separate fascia, concourse and roof.
  function edge(t,r,y){
    const x=Math.cos(t),z=Math.sin(t);
    return [Math.sign(x)*Math.abs(x)**.36*(60+r),y,Math.sign(z)*Math.abs(z)**.36*(40+r)];
  }
  function ring(r,y,R,Y,mat,repeat=1){
    const verts=[],uv=[],index=[];
    let len=0,last;
    for(let i=0;i<=192;i++){
      const t=i*Math.PI/96,a=edge(t,r,y);
      if(last)len+=Math.hypot(a[0]-last[0],a[2]-last[2]);
      verts.push(...a,...edge(t,R,Y));uv.push(len/repeat,0,len/repeat,1);last=a;
      const j=i*2;if(i)index.push(j-2,j-1,j,j,j-1,j+1);
    }
    const geo=new T.BufferGeometry();geo.setIndex(index);
    geo.setAttribute('position',new T.Float32BufferAttribute(verts,3));geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
    mat.side=T.BackSide;mesh(geo,mat,0,0,0);
  }
  function wrap(t){t.wrapS=T.RepeatWrapping;return basic({map:t})}
  const ad=wrap(texture(1024,64,c=>{
    c.fillStyle='#0d1c38';c.fillRect(0,0,1024,64);c.fillStyle='#b6fb4b';c.fillRect(512,0,512,64);
    c.font='italic 900 40px sans-serif';c.textAlign='center';c.fillText('◆   MATCHDAY   /   11',256,47);
    c.fillStyle='#0b172e';c.fillText('FOOTBALL    CLUB',768,47);
  }));
  const fans=wrap(texture(1536,768,c=>{
    const colors=['#923543','#e2edf2','#192a43','#4470bb','#23374d','#ab2337','#ffe4b5','#2a4883'];
    c.fillStyle='#152438';c.fillRect(0,0,1536,768);
    for(let row=0;row<24;row++){
      for(let i=0;i<70;i++){
        const x=22*i+rand()*5,y=row*32+rand()*8;
        if(i%35<3){c.fillStyle='#68727b';c.fillRect(x,y,22,6);continue}
        c.fillStyle=colors[Math.floor(rand()*colors.length)];c.fillRect(x,y+9,18,23);
        c.fillStyle=rand()>.5?'#bb8768':'#78574e';c.fillRect(x+4,y,10,12);
        c.fillStyle='#241f22';c.fillRect(x+4,y,10,5);
        if(rand()<.11){c.fillStyle='#e3e7ea';c.fillRect(x-3,y+9,24,4)}
      }
    }
  }));
  const dark=basic({color:0x182538}), grey=basic({color:0x506078});
  ring(-1,0,-1,1.02,ad,18);ring(0,0,2,2,dark);ring(2,2,18,13,fans,40);
  ring(18,13,18,17,dark);ring(16,14,16,15,ad,22);ring(16,15,18,17,grey);
  ring(18,17,34,31,fans,41);ring(34,31,34,35,dark);ring(34,35,-1,30,grey);
  ring(-1,30,-1,31,dark);ring(2,30.25,2,30.65,white);
  const beams=new T.InstancedMesh(box,steel,96),tmp=new T.Object3D();
  for(let i=0;i<96;i++){
    const t=i*Math.PI/48,a=new T.Vector3(...edge(t,-1,29)),b=new T.Vector3(...edge(t,34,34));
    tmp.position.lerpVectors(a,b,.5);tmp.lookAt(b);tmp.scale.set(.3,.55,a.distanceTo(b));tmp.updateMatrix();beams.setMatrixAt(i,tmp.matrix);
  }
  scene.add(beams);
  // Batch all articulated bodies into two draws, including boots and sleeves.
  const bodies=new T.InstancedMesh(sphere,new T.MeshLambertMaterial(),900);
  const segments=new T.InstancedMesh(new T.CylinderGeometry(.87,1,1,8),new T.MeshLambertMaterial(),500);
  const shadowMap=texture(64,64,c=>{
    const g=c.createRadialGradient(32,32,0,32,32,32);g.addColorStop(0,'#030c10bb');g.addColorStop(.65,'#030c1080');g.addColorStop(1,'#030c1000');
    c.fillStyle=g;c.fillRect(0,0,64,64);
  });
  const shadows=new T.InstancedMesh(new T.PlaneGeometry(),basic({map:shadowMap,transparent:true,depthWrite:false}),60);
  for(const m of [bodies,segments,shadows]){scene.add(m);m.frustumCulled=false;m.instanceMatrix.setUsage(T.DynamicDrawUsage)}
  const ballGeo=new T.IcosahedronGeometry(.11,2);
  const ball=mesh(ballGeo,new T.MeshLambertMaterial({color:0xffffff}),0,.12,0);
  const patch=new T.MeshLambertMaterial({color:0x102039});
  for(let i=0;i<12;i++){
    const p=new T.Mesh(new T.CircleGeometry(.04,5),patch);
    const y=1-(i+.5)/6,r=Math.sqrt(1-y*y);
    p.position.set(r*Math.cos(i*2.4),y,r*Math.sin(i*2.4)).multiplyScalar(.111);
    p.lookAt(p.position.clone().multiplyScalar(2));ball.add(p);
  }
  // Preserve a limited range of shade steps on both renderers.
  for(const m of [bodies,segments]){
    m.material.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',
        'outgoingLight = floor(outgoingLight * 12.0 + 0.6) / 12.0;\n#include <opaque_fragment>');
    };
  }
  const rigs=[];
  function player(p){
    const root=new T.Group(),parts=[],limbs=[];
    function joint(parent,x,y,z){
      const o=new T.Group();o.position.set(x,y,z);parent.add(o);return o;
    }
    const [skin,hair]=appearance(p);
    const shirt=p.isGK?(p.isBlue?0xffbb18:0x8b4adc):p.isBlue?0x2257fa:0xee1835;
    const shorts=p.isBlue?0x102654:0xfaffff,sock=p.isBlue?0xeaf4ff:0xbc1024;

    function part(parent,color,x,y,z,w,h,d,batch=bodies){
      const o=joint(parent,x,y,z);o.scale.set(w,h,d);parts.push([batch,o,new T.Color(color)]);return o;
    }
    const trunk=joint(root,0,0,0);
    const fabric=part(trunk,shirt,0,.28,-.13,.085,.075,.06);
    const caution=new T.Mesh(box,basic({color:0xffd31b}));
    caution.scale.set(.18,.245,.036);caution.position.set(.23,1.19,0);
    root.add(caution);
    part(trunk,shirt,0,.29,0,.222,.355,.143);
    part(trunk,shirt,0,.24,0,.197,.39,.128,segments);
    part(trunk,shorts,0,.005,0,.196,.139,.137);
    part(trunk,skin,0,.593,.01,.074,.17,.073,segments);
    part(trunk,0xffffff,0,.557,.005,.119,.031,.096);
    const head=joint(trunk,0,.735,.025);
    part(head,skin,0,0,0,.108,.144,.118);
    part(head,hair,0,.072,-.019,.116,.092+.026*(p.idx%3),.119);
    part(head,skin,0,-.01,.108,.023,.026,.029);
    for(const s of [-1,1]){
      part(head,skin,.101*s,-.01,0,.02,.033,.018);
      part(head,hair,.042*s,.022,.108,.017,.009,.008);
      const hip=joint(root,.106*s,0,0),knee=joint(hip,0,-.437,0),foot=joint(knee,0,-.425,0);
      part(hip,skin,0,-.31,0,.084,.18,.087);
      part(hip,shorts,0,-.137,0,.107,.285,.119,segments);
      part(knee,skin,0,0,0,.072,.078,.075);
      part(knee,sock,0,-.224,0,.059,.378,.063,segments);
      part(knee,sock,0,-.16,-.013,.069,.145,.073);
      part(knee,shirt,0,-.068,0,.071,.023,.073,segments);
      part(foot,p.idx%3===0?0xff7720:0x151929,0,-.031,.058,.071,.064,.146);
      part(foot,0xf4f5e7,0,-.069,.06,.071,.021,.14);
      const arm=joint(trunk,.213*s,.461,0),elbow=joint(arm,0,-.306,0);
      part(arm,skin,0,-.214,0,.058,.146,.062);
      part(arm,shirt,0,-.068,0,.082,.153,.089);
      part(arm,0xffffff,0,-.159,0,.074,.026,.075,segments);
      part(elbow,skin,0,-.114,0,.05,.165,.056);
      part(elbow,p.isGK?0xfff47d:skin,0,-.294,0,p.isGK?.086:.048,p.isGK?.125:.088,p.isGK?.08:.053);
      limbs.push({s,hip,knee,foot,arm,elbow});
    }
    const number=texture(96,96,c=>{
      c.fillStyle=p.isGK?'#10233a':'white';c.textAlign='center';c.font='900 78px sans-serif';c.fillText(p.num,48,78);
    });
    const badge=new T.Mesh(new T.PlaneGeometry(.245,.245),basic({map:number,transparent:true,alphaTest:.3}));
    badge.rotation.y=Math.PI;badge.position.set(0,.325,-.145);trunk.add(badge);scene.add(root);
    return {root,trunk,head,limbs,parts,fabric,caution,phase:p.idx,turn:0,pace:0};
  }
  let last=0,mode=-1,w=0,h=0;
  const target=new T.Vector3(),eye=new T.Vector3(),focus=new T.Vector3();
  function shade(x,z,size,offset){
    tmp.position.set(x+offset*.5,.012,z-offset*.34);
    tmp.rotation.set(-Math.PI/2,0,.6);tmp.scale.set(size+offset*1.25,size*.69,1);
    tmp.updateMatrix();shadows.setMatrixAt(shadows.count++,tmp.matrix);
  }
  // Delay only the visual pose stream. This makes the actual decision available
  // before contact without changing the simulation clock or anticipating AI input.
  const frames=[];
  const wrapAngle=x=>Math.atan2(Math.sin(x),Math.cos(x));
  function ease(x){x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)}
  function present(live){
    const prev=frames.at(-1);
    if(prev&&(live.time<prev.time||live.half!==prev.half||live.time-prev.time>.03||
       live.kickoffReady||live.halftimeShow||live.over))frames.length=0;
    if(!frames.length||frames.at(-1).time!==live.time){
      const b=live.ball;
      frames.push({time:live.time,half:live.half,ball:{pos:{...b.pos},vel:{...b.vel},z:b.z,owner:b.owner,passer:b.kickActive?b.lastKickerIdx:null},
        pl:live.pl.map(p=>({idx:p.idx,cardName:p.cardName,cardNameEn:p.cardNameEn,num:p.num,isBlue:p.isBlue,isGK:p.isGK,motion:p.motion,arm:p.arm,booked:p.booked,keeper:p.keeper,gkAnimState:p.gkAnimState,gkAnimTimer:p.gkAnimTimer,
          pos:{...p.pos},vel:{...p.vel},face:{...p.face},reception:p.reception,profile:p.profile,noddedAt:p.noddedAt,jumpY:p.jumpY,strike:p.strike}))});
    }
    while(frames.length>1&&frames[1].time<=live.time-.23/22.5)frames.shift();
    return frames[0];
  }
  function draw(live,view=0,zoom=1,angle=0){
    const highlight=live.highlight;
    if(highlight)frames.length=0;
    const st=highlight?live:present(live);
    if(st.time<last)mode=-1;
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(!width||!height)return;
    if(w!==width||h!==height){
      w=width;h=height;renderer.setPixelRatio(Math.min(1,devicePixelRatio,Math.sqrt(155000/(w*h))));
      renderer.setSize(w,h,false);camera.aspect=w/h;
    }
    const b=st.ball,dt=Math.min(.1,Math.max(0,(st.time-last)*22.5));last=st.time;
    bodies.count=segments.count=shadows.count=0;
    for(const p of st.pl){
      const rig=rigs[p.idx]??(rigs[p.idx]=player(p));
      const {root,trunk,head,limbs,parts}=rig;
      const speed=Math.min(9,Math.hypot(p.vel.x,p.vel.y));
      rig.pace+=(speed-rig.pace)*(1-Math.exp(-dt*14));
      const run=Math.min(1,rig.pace/6.4);
      // Integrate cadence in pitch time. Short steps on turns, longer strides at speed.
      const build=p.profile?.build, strideRatio=build?.stride??1;
      const tall=(build?.height??180)/180, width=.84+(build?.width??64)*.0025;
      const closeControl=b.owner===p.idx&&!p.isGK?(build?.low??50)/100:0;
      root.scale.set(width,tall,width);
      rig.phase+=dt*Math.min(8.3+run*4.9,rig.pace*6.5)/strideRatio;
      const future=live.pl[p.idx].strike;
      const pose=p.keeper||{lean:0,lift:0,low:0};
      const carrying=p.isGK&&b.owner===p.idx&&['catch','hold'].includes(p.gkAnimState);
      const crouch=pose.low, reach=pose.lift, lean=pose.lean*Math.sin(rig.turn);
      const shot=future&&b.owner===p.idx&&future.time<=st.time+.245/22.5?future:p.strike;
      const age=shot?(st.time-shot.time)*22.5:1;
      const prepare=ease((age+.23)/.22),recover=ease((age-.1)/.29);
      const weight=shot?prepare*(1-recover):0;
      const side=shot?.foot==='L'?1:-1;
      const style=shot?.style;
      const rabona=style==='rabona',outside=style==='outside',toe=style==='toe';
      const inner=style==='inner',drive=style==='instep';
      const power=shot?.power??0;
      const running=!p.isGK && speed>2.35 && (!p.motion || p.motion.kind==='delay');
      const face=running?Math.atan2(p.vel.x,-p.vel.y):Math.atan2(p.face.x,-p.face.y);
      const heading=shot?Math.atan2(shot.direction.x,-shot.direction.y):face;
      const step=wrapAngle(face-rig.turn);
      const normal=rig.turn+step*(mode<0?1:1-Math.exp(-dt*(running?19:12)));
      // Turn on the short arc. Hold the pelvis in line through impact.
      if(shot&&age<0){
        if(rig.preparing!==shot.time){
          rig.preparing=shot.time;
          rig.start=rig.turn;
        }
        rig.turn=rig.start+wrapAngle(heading-rig.start)*prepare;
      }else rig.turn=normal+wrapAngle(heading-normal)*weight;
      const wind=toe?ease((age+.1)/.05)*(1-ease((age+.05)/.05)):
        ease((age+.23)/.12)*(1-ease((age+.11)/.11));
      const follow=ease(age/.115)*(1-ease((age-.115)/.275));
      const kick=shot?Math.max(wind,weight,follow):0;
      // Layer stance, weight transfer and recovery over the running cycle.
      // Check the displayed frame (not the newer simulation snapshot).
      const controlling=b.owner===p.idx && b.z<.28 &&
        Math.hypot(b.pos.x-p.pos.x,b.pos.y-p.pos.y)<1.02;
      const m=p.motion?.attack && !controlling?undefined:p.motion,u=m?m.t/m.duration:0;
      const blend=ease(u/.22)*(1-ease((u-.54)/.46))*(1-kick);
      const sprint=ease((rig.pace-4.1)/3.6)*(1-kick);
      const delay=m?.kind==='delay';
      rig.guard=(rig.guard||0)+((delay?1:0)-(rig.guard||0))*(1-Math.exp(-dt*14));
      const guard=rig.guard*(1-kick);
      const slide=m?.kind==='slide'?blend:0;
      const poke=m?.kind==='tackle'?blend:0;
      const block=m?.kind==='block'?blend:0;
      const trick=m?.attack?blend:0;
      const sign=m?.side||1;
      const fake=trick*sign*(m?.kind==='cut'?1:2*ease((u-.22)/.26)-1);
      const circle=m?.kind==='stepover'?Math.min(1,u/.45)*Math.PI*2:0;
      const cross=rabona?ease((age+.2)/.18)*(1-ease((age-.08)/.23)):0;
      const low=guard*.15+block*.2+poke*.18+trick*.11;
      const jump=Math.max(0,p.jumpY||0);
      const along=Math.sin(rig.turn)*p.vel.x-Math.cos(rig.turn)*p.vel.y;
      const reverse=along<-.4;
      const gait=run*(1-kick)*(reverse?.58:1);
      root.position.set(p.pos.x,.934+gait*(.067*Math.sin(rig.phase)**2-.064)-kick*.024+jump,-p.pos.y);
      root.rotation.y=rig.turn;
      root.position.y+=reach*.32-crouch*.33;
      root.position.z-=pose.lean*.29;
      trunk.rotation.set(.05+gait*.16+kick*.09,Math.sin(rig.phase)*gait*.09+
        side*(wind*.38-follow*.28),Math.cos(rig.phase)*gait*.05-side*kick*.105);
      trunk.rotation.z-=lean*1.04;
      trunk.rotation.z+=side*(cross*.36+(outside?.16:inner?.12:0)*weight);
      trunk.rotation.y+=side*(cross*.48+(inner?.26:outside?-.24:0)*weight);
      trunk.rotation.x+=(drive?.19:toe?.09:0)*weight;
      trunk.rotation.x+=crouch*.45;
      if(!p.isGK){
        root.position.y+=(.175-root.position.y)*slide-low*(1-slide);
        trunk.rotation.x+=.14*sprint+.25*guard+.28*poke+.26*block+.17*trick;
        trunk.rotation.x+=(-.74-trunk.rotation.x)*slide;
        trunk.rotation.z+=.32*fake+.22*sign*(slide+poke)-.16*sign*block;
        trunk.rotation.y+=.37*fake+.33*sign*(poke+slide);
        head.rotation.x-=.17*sprint+.19*guard+.17*block-.52*slide;
      }
      const contact=p.reception;
      const progress=contact?(st.time-contact.time)*22.5/contact.duration:2;
      const absorb=progress>=0&&progress<1?Math.sin(Math.PI*(.32+.68*progress)):0;
      const chest=contact?.kind==="chest"?absorb:0;
      trunk.rotation.x-=chest*.48;
      const aerial=Math.min(1,jump*3);
      const nod=Math.max(0,1-Math.abs((st.time-(p.noddedAt??-1))*22.5-.06)/.23);
      root.position.y-=closeControl*.088*(1-kick);
      trunk.rotation.x+=closeControl*.16+((build?.lean??.14)-.14)*sprint+nod*.38-aerial*.15;
      rig.caution.visible=!!p.booked;
      rig.caution.rotation.y=-rig.turn+angle;
      const marker=m?.attack && u<.46?st.pl[m.marker]:null;
      const look=marker?.pos??b.pos;
      const gaze=Math.atan2(look.x-p.pos.x,p.pos.y-look.y);
      const hand=p.arm,other=hand&&st.pl[hand.target];
      const grip=hand?.victim && hand.pull;
      rig.fabric.scale.z=grip?.205:.06;
      rig.fabric.position.z=grip?-.24:-.08;
      if(grip){trunk.rotation.x-=.36;trunk.rotation.z+=hand.side*.18}
      head.rotation.x=nod*.34-closeControl*.08-gait*.16-.12*sprint+.1*kick;
      head.rotation.y=Math.max(-.65,Math.min(.65,wrapAngle(gaze-rig.turn)))*.72*(1-kick);
      for(const {s,hip,knee,foot,arm,elbow} of limbs){
        const swing=s*Math.sin(rig.phase),bend=Math.max(0,s*Math.cos(rig.phase));
        // Positive local Z is forward. Plant under the hips, push back, then
        // fold the trailing knee during recovery, never while bearing weight.
        const phase=(rig.phase+(s<0?Math.PI:0))%(2*Math.PI);
        const cycle=phase/(2*Math.PI);
        const stance=.37-.12*run;
        const support=cycle<stance;
        const uLeg=support?cycle/stance:(cycle-stance)/(1-stance);
        const arc=support?0:Math.sin(Math.PI*uLeg)**2;
        const stride=strideRatio*(reverse?-.21:.23+.14*run)*Math.min(1,rig.pace/1.85);
        const z=stride*(support?1-2*uLeg:-Math.cos(Math.PI*uLeg));
        const lift=arc*(.11+.28*run)*Math.min(1,rig.pace/1.85)*(1.27-.65*uLeg);
        const height=Math.max(.34,root.position.y-jump-.084-lift);
        const kneeFlex=Math.acos(Math.max(-1,Math.min(1,(height*height+z*z-.437**2-.425**2)/(2*.437*.425))));
        const hipFlex=-Math.atan2(z,height)-Math.atan2(.425*Math.sin(kneeFlex),.437+.425*Math.cos(kneeFlex));
        const pump=(reverse?-1:1)*Math.cos(phase+Math.PI*(.5-stance));
        const active=s===side;
        const hipAngle=active?-.37+wind*(.62+.27*power)-follow*(.37+.62*power):-.18;
        hip.rotation.x=(-.11+run*(.73*swing-.22))*(1-kick)+kick*hipAngle;
        knee.rotation.x=(.19+run*(.14+1.13*bend))*(1-kick)+kick*(active?.19+wind*.94:.37);
        foot.rotation.x=(-.1-run*.25*swing)*(1-kick)+kick*(active?.13:-.19);
        foot.rotation.y=active&&shot?.inside?side*.68*weight:0;
        arm.rotation.z=s*(.15+gait*.1+kick*(active?.28:.61));
        arm.rotation.x=.18-gait*.76*swing+(active?1:-1)*(follow-wind)*.55;
        elbow.rotation.x=-.33-gait*.87-kick*.31;
        if(!p.isGK){
          const locomotion=(1-kick)*(1-blend)*(1-guard)*ease(rig.pace/1.6);
          hip.rotation.x+=(hipFlex-hip.rotation.x)*locomotion;
          knee.rotation.x+=(kneeFlex-knee.rotation.x)*locomotion;
          foot.rotation.x+=(-hipFlex-kneeFlex+.38*arc-foot.rotation.x)*locomotion;
          arm.rotation.x+=(.24+pump*(.38+.56*run)-arm.rotation.x)*locomotion;
          elbow.rotation.x+=(-.58-.70*run-elbow.rotation.x)*locomotion;
          if(active&&kick){
            const turn=outside?-.61:inner?.42:rabona?.51:shot?.inside?.84:0;
            foot.rotation.y=side*turn*weight;
            foot.rotation.x+=(drive?.45:inner?.22:outside?.26:toe?-.12:0)*weight;
            hip.rotation.x+=(drive?.28:inner?.12:toe?-.49:0)*wind;
            hip.rotation.x+=(toe?.30:drive?-.16:0)*follow;
            if(toe)knee.rotation.x-=.65*wind;
            if(rabona){
              hip.rotation.x+=.66*wind-.1*follow;
              knee.rotation.x+=.48*wind;
            }
          }
          if(highlight?.celebrate===p.idx)arm.rotation.z=s*(.2+highlight.lift*2.15);
          const lead=s===sign,plant=guard+block;
          hip.rotation.z=s*(.026+.34*guard+.48*block+.17*trick);
          if(active)hip.rotation.z+=s*((outside?.14:inner?.13:shot?.inside?.09:0)*weight-.55*cross);
          else if(rabona)hip.rotation.z+=s*.105*cross;
          hip.rotation.x+=-.45*plant-.24*trick-(lead?1.02:.29)*poke;
          knee.rotation.x+=.88*plant+.48*trick+(lead?-.15:.72)*poke;
          arm.rotation.x-=.31*plant;
          arm.rotation.z+=s*(.55*guard+.67*poke+.41*trick-.13*block)+.28*fake;
          elbow.rotation.x-=.42*guard;
          if(lead && circle){
            hip.rotation.z+=s*.65*Math.sin(circle)*trick;
            hip.rotation.x-=.56*(1-Math.cos(circle))*trick;
            knee.rotation.x+=.48*Math.sin(circle/2)*trick;
          }
          if(slide){
            hip.rotation.x+=((lead?-1.48:-2.19)-hip.rotation.x)*slide;
            knee.rotation.x+=((lead?.06:1.42)-knee.rotation.x)*slide;
            foot.rotation.x+=.96*slide;
            arm.rotation.x+=((lead?1.35:-.81)-arm.rotation.x)*slide;
            arm.rotation.z+=s*.61*slide;
          }
          if(other && !hand.victim && s===hand.side){
            const offset=wrapAngle(Math.atan2(other.pos.x-p.pos.x,p.pos.y-other.pos.y)-rig.turn);
            arm.rotation.z=s*Math.min(1.45,Math.abs(offset)*.96);
            arm.rotation.x=-1.18*Math.cos(offset);
            elbow.rotation.x=hand.pull?-.68:-.35;
            trunk.rotation.y+=offset*.13;
          }
          // Keep boots above turf during the drop to a slide.
          const h=hip.rotation.x,k=knee.rotation.x;
          const depth=(.437*Math.cos(h)+.425*Math.cos(h+k))*Math.cos(hip.rotation.z);
          root.position.y=Math.max(root.position.y,depth+.077);
        }
        if(p.isGK&&!kick){
          const dive=Math.abs(lean);
          const stretch=reach+dive+crouch;
          hip.rotation.x-=crouch*.84;
          knee.rotation.x+=crouch*1.52;
          hip.rotation.z=s*(.12+crouch*.21);
          arm.rotation.z=s*(.39+dive*.29)-lean*.72;
          arm.rotation.x=-.39-reach*2.14-crouch*.25;
          elbow.rotation.x=-.42-reach*.1;
          if(carrying){
            arm.rotation.z=-s*.15;
            arm.rotation.x=-.29-crouch*.25;
            elbow.rotation.x=-1.51+crouch*1.1;
          }else if(stretch>.1){
            arm.rotation.x-=dive*.53;
            elbow.rotation.x=-.22;
          }
        }
        if(contact&&absorb){
          arm.rotation.z+=s*chest*.62;
          if(s===contact.side&&!chest){
            const lift=contact.kind==="thigh"?1.34:contact.kind==="instep"?.88:.42;
            hip.rotation.x+=(-lift-hip.rotation.x)*absorb;
            knee.rotation.x+=(lift*.81-knee.rotation.x)*absorb;
            foot.rotation.y+=s*absorb*(contact.kind==="outside"?-.56:contact.kind==="inside"?.69:0);
            if(contact.kind==="sole")foot.rotation.x-=.52*absorb;
          }
        }
        if(aerial){
          hip.rotation.x-=aerial*(s>0?.61:.18);
          knee.rotation.x+=aerial*.65;
          arm.rotation.z+=s*aerial*.87;
        }
      }
      root.position.y=(root.position.y-jump)*tall+jump;
      root.updateMatrixWorld(true);
      for(const [batch,o,color] of parts){
        batch.setColorAt(batch.count,color);batch.setMatrixAt(batch.count++,o.matrixWorld);
      }
      shade(p.pos.x,-p.pos.y,.67,1.02);
    }
    let bx=b.pos.x,by=b.pos.y;
    const next=b.owner==null?null:live.pl[b.owner].strike;
    if(next&&next.time>st.time && !(st.pl[b.owner].isGK&&b.z>.1)){
      const p=st.pl[b.owner],d=next.direction,side=next.foot==='L'?1:-1;
      const lateral=next.style==='rabona'?-.22:.15;
      const forward=next.style==='rabona'?.13:.35;
      const settle=ease(1-(next.time-st.time)*22.5/.17);
      bx+=(p.pos.x+forward*d.x-lateral*side*d.y-bx)*settle;
      by+=(p.pos.y+forward*d.y+lateral*side*d.x-by)*settle;
    }
    ball.position.set(bx,.11+Math.max(0,b.z||0),-by);
    ball.rotation.x-=dt*b.vel.y*8;ball.rotation.z-=dt*b.vel.x*8;
    shade(bx,-by,.34,0);
    for(const batch of [bodies,segments,shadows]){
      batch.instanceMatrix.needsUpdate=true;if(batch.instanceColor)batch.instanceColor.needsUpdate=true;
    }
    beams.visible=view!==3;
    const change=mode!==view;mode=view;
    const follow=1-Math.exp(-dt*7);
    target.set(b.pos.x,Math.min(4,ball.position.y*.62)+.8,-b.pos.y);
    focus.lerp(target,change||focus.distanceTo(target)>11?1:follow);
    const portrait=Math.max(1,1.28/camera.aspect);
    const [dist,alt,fov]=[[19,8,37],[34,22,44],[9,2.6,46],[73,83,54]][view];
    const radius=dist*zoom*(view===3?portrait:Math.sqrt(portrait));
    if(view===3)focus.set(0,0,0);
    const theta=angle+(view===2?1.05:0);
    eye.set(focus.x+Math.sin(theta)*radius,alt*zoom*(view===3?portrait:1)+focus.y,focus.z+Math.cos(theta)*radius);
    // In the final third include the keeper and both posts. Replay from
    // behind the attack, looking diagonally toward the goal mouth.
    let cameraAim=focus;
    if(highlight){
      const side=highlight.side, replay=highlight.replay;
      const span=Math.hypot(side*52.5-bx,by);
      const distance=Math.max(14,span*.83+8)*portrait;
      focus.set(bx*.54+side*52.5*.46,1.12,-by*.54);
      eye.set(focus.x-side*distance*(replay?.87:.40),
        (replay?.36:.48)*distance+1,focus.z+distance*(replay?.54:.93));
      camera.fov=44;
    }else if(view!==3){
      const mix=ease((Math.abs(bx)-32)/12)*ease((26-Math.abs(by))/12);
      if(mix>0){
        const side=Math.sign(bx), span=Math.hypot(side*52.5-bx,by);
        const radius=Math.max(16,span*.82+8)*portrait;
        target.set(bx*.6+side*21,1,-by*.6);
        cameraAim=focus.clone().lerp(target,mix);
        eye.lerp(target.set(target.x-side*radius*.38,radius*.48+1,target.z+radius*.93),mix);
        camera.fov=fov+(44-fov)*mix;
      }
    }
    camera.position.copy(eye);camera.fov=highlight?44:cameraAim===focus?fov:camera.fov;camera.far=Math.max(360,radius*4);
    camera.lookAt(cameraAim);camera.updateProjectionMatrix();renderer.render(scene,camera);
    // Keep the passer card in flight, but only label a player in possession.
    if(highlight){overlay.show(null);return}
    const active=st.pl[b.owner];
    if(!active){overlay.show(live.pl[b.passer]??null,-1,-1);return}
    marker.set(active.pos.x,2.12,-active.pos.y).project(camera);
    overlay.show(live.pl[active.idx],marker.x*.5+.5,.5-marker.y*.5);
  }
  function dispose(){
    overlay.remove();
    const resources=new Set();
    scene.traverse(o=>{if(o.isMesh){resources.add(o.geometry);resources.add(o.material);if(o.material.map)resources.add(o.material.map);if(o.isInstancedMesh)o.dispose()}});
    resources.forEach(r=>r.dispose());renderer.dispose();
  }
  return {draw,dispose,hide:()=>overlay.show(null)};
}

// Software depth buffer for browsers without WebGL2. Uses the same scene graph,
// instance transforms, textures and perspective camera as the GPU path.
function software(canvas){
  const c=canvas.getContext('2d',{alpha:false}),cache=new WeakMap();
  let w,h,frame,depth,colors;
  const m=new T.Matrix4(),vp=new T.Matrix4(),world=new T.Matrix4(),local=new T.Matrix4(),tint=new T.Color();
  const sphere=new T.SphereGeometry(1,7,5);
  const normal=new T.Matrix3(),sun=new T.Vector3(-35,60,28).normalize();
  let xs=new Float32Array(1024),ys=new Float32Array(1024),zs=new Float32Array(1024),light=new Float32Array(1024);
  function paint(o,instance){
    const mat=o.material,g=o.isInstancedMesh&&o.geometry.type==='SphereGeometry'?sphere:o.geometry;
    if(o.isInstancedMesh){
      o.getMatrixAt(instance,local);world.multiplyMatrices(o.matrixWorld,local);
      if(o.instanceColor)o.getColorAt(instance,tint);else tint.copy(mat.color);
    }else{world.copy(o.matrixWorld);tint.copy(mat.color)}
    m.multiplyMatrices(vp,world);
    const e=m.elements,attr=g.attributes,pos=attr.position.array,n=attr.normal?.array,uv=attr.uv?.array;
    if(o.isInstancedMesh && e[15]>0 && (Math.abs(e[12])>e[15]+3||Math.abs(e[13])>e[15]+3)&&o.count!==96)return;
    let tex,tw=0,th=0;
    if(mat.map){
      const img=mat.map.image;
      if(!cache.has(img))cache.set(img,img.getContext('2d').getImageData(0,0,img.width,img.height).data);
      tex=cache.get(img);tw=img.width;th=img.height;
    }
    const lit=n&&mat.isMeshLambertMaterial;
    if(lit)normal.getNormalMatrix(world);
    const ne=normal.elements;
    const color=tint.getHex(),red=color>>16,green=color>>8&255,blue=color&255;
    for(let i=0,j=0;i<pos.length;i+=3,j++){
      const x=pos[i],y=pos[i+1],z=pos[i+2],q=1/(e[3]*x+e[7]*y+e[11]*z+e[15]);
      xs[j]=(.5+.5*(e[0]*x+e[4]*y+e[8]*z+e[12])*q)*w;
      ys[j]=(.5-.5*(e[1]*x+e[5]*y+e[9]*z+e[13])*q)*h;zs[j]=q;
      if(lit){
        const a=n[i],b=n[i+1],d=n[i+2];
        const X=ne[0]*a+ne[3]*b+ne[6]*d,Y=ne[1]*a+ne[4]*b+ne[7]*d,Z=ne[2]*a+ne[5]*b+ne[8]*d;
        light[j]=.64+.16*Math.round(3*Math.max(0,(X*sun.x+Y*sun.y+Z*sun.z)/Math.sqrt(X*X+Y*Y+Z*Z)));
      }else light[j]=1;
    }
    const ix=g.index?.array;
    for(let i=0;i<(ix?ix.length:pos.length/3);i+=3){
      const a=ix?ix[i]:i,b=ix?ix[i+1]:i+1,d=ix?ix[i+2]:i+2;
      const za=zs[a],zb=zs[b],zd=zs[d];
      if(za<=0||zb<=0||zd<=0)continue;
      const x=xs[a],y=ys[a],u=xs[b]-x,v=ys[b]-y,r=xs[d]-x,s=ys[d]-y,det=u*s-v*r;
      if(Math.abs(det)<.001||(mat.side===T.FrontSide&&det>0)||(mat.side===T.BackSide&&det<0))continue;
      const x0=Math.max(0,Math.ceil(Math.min(x,xs[b],xs[d]))),x1=Math.min(w-1,Math.max(x,xs[b],xs[d]));
      const y0=Math.max(0,Math.ceil(Math.min(y,ys[b],ys[d]))),y1=Math.min(h-1,Math.max(y,ys[b],ys[d]));
      if(x1<x0||y1<y0)continue;
      for(let Y=y0;Y<=y1;Y++)for(let X=x0;X<=x1;X++){
        const B=((X-x)*s-(Y-y)*r)/det,D=((Y-y)*u-(X-x)*v)/det,A=1-B-D;
        if(A<0||B<0||D<0)continue;
        const z=A*za+B*zb+D*zd,j=Y*w+X;
        if(z<=depth[j])continue;
        const l=A*light[a]+B*light[b]+D*light[d];
        let R=red*l,G=green*l,F=blue*l,alpha=1;
        if(tex){
          let U=(A*za*uv[2*a]+B*zb*uv[2*b]+D*zd*uv[2*d])/z*mat.map.repeat.x;
          let V=(A*za*uv[2*a+1]+B*zb*uv[2*b+1]+D*zd*uv[2*d+1])/z*mat.map.repeat.y;
          const k=((Math.floor((1-V)*th)%th+th)%th*tw+(Math.floor(U*tw)%tw+tw)%tw)*4;
          alpha=tex[k+3]/255;if(alpha<.02)continue;
          R=tex[k];G=tex[k+1];F=tex[k+2];
        }
        depth[j]=z;
        const k=j*4;
        colors[k]=R*alpha+colors[k]*(1-alpha);colors[k+1]=G*alpha+colors[k+1]*(1-alpha);colors[k+2]=F*alpha+colors[k+2]*(1-alpha);
      }
    }
  }
  return {setPixelRatio(){},dispose(){},setSize(W,H){
    const scale=Math.min(1,Math.sqrt(155000/(W*H)));
    w=canvas.width=Math.round(W*scale);h=canvas.height=Math.round(H*scale);
    frame=c.createImageData(w,h);colors=frame.data;depth=new Float32Array(w*h);
  },render(scene,camera){
    scene.updateMatrixWorld();camera.updateMatrixWorld();vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    new Uint32Array(colors.buffer).fill(0xffefd7b2);depth.fill(0);
    scene.traverseVisible(o=>{if(o.isInstancedMesh){for(let i=0;i<o.count;i++)paint(o,i)}else if(o.isMesh)paint(o,0)});
    c.putImageData(frame,0,0);
  }};
}
