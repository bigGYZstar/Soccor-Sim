import {ALL_PLAYERS as basePlayers} from '../lib/cardData';
import {moveRating} from './engine';

// Match-specific ratings. Leave saved lineups and the card collection intact.
const cherki={id:160062,name:'R. Cherki',nameJa:'シェルキ',position:'MF',team:'',country:'France',
  overall:88,rarity:'SR',positionDetail:{foot:'both'},skillMoves:5,
  stats:{speed:82,shoot:83,pass:91,dribble:95,defense:39,physical:69}};
export const ALL_PLAYERS=[...basePlayers,cherki].map(p=>({...p,
  skillMoves:p.skillMoves??moveRating(p.name,p.stats.dribble,p.stats.pass)}));

export const squads=[[22,48,19,50,44,177,18,38,45,14,1],[23,7,32,49,15,28,21,6,176,2,17]];
export function cards(ids){
  return ids.map(id=>{
    const p=ALL_PLAYERS.find(c=>c.id===id);
    return {name:p.nameJa,nameEn:p.name,position:p.position,overall:p.overall,rarity:p.rarity,
      stats:p.stats,skillMoves:p.skillMoves,foot:p.positionDetail?.foot};
  });
}
// Pixel art presets: complexion, haircut, hair colour, beard, brow, part.
const looks={
  160062:[1,3,0,1,1,1],
  3:[4,0,0,0,1,0],4:[2,3,0,0,1,1],5:[3,6,0,0,0,1],8:[0,2,1,0,0,1],
  9:[3,6,0,1,1,0],10:[0,3,2,0,1,0],11:[2,0,0,0,1,0],12:[1,1,0,1,1,0],
  13:[0,7,1,1,0,0],16:[3,0,0,0,1,1],20:[2,3,2,1,1,0],24:[0,2,1,1,0,1],
  25:[0,2,2,2,0,0],26:[1,2,1,2,1,0],27:[0,0,1,1,1,0],29:[2,3,0,2,1,1],
  30:[1,0,0,2,1,0],31:[0,1,4,1,0,1],33:[0,6,2,1,0,1],35:[1,2,0,1,1,1],
  36:[1,0,0,2,0,1],37:[0,2,3,0,1,0],39:[1,2,1,0,0,1],40:[2,1,0,1,1,1],
  41:[2,0,0,0,1,0],42:[0,2,4,0,0,1],43:[2,3,0,1,0,0],46:[4,1,0,1,1,0],
  47:[1,1,1,1,0,0],51:[0,2,1,2,0,0],52:[1,1,0,2,1,0],53:[4,1,4,1,0,0],
  54:[4,7,0,0,0,1],55:[1,1,0,0,1,0],56:[4,3,4,0,1,1],60:[4,6,0,0,0,1],
  136:[0,2,1,1,0,1],144:[4,0,0,1,0,0],261:[1,1,0,1,1,0],312:[0,6,1,0,0,0],
  530:[0,0,1,0,1,0],545:[0,0,1,0,1,0],911:[0,1,2,0,0,0],
  22:[0,1,2,1,0,0],48:[0,2,1,1,1,1],19:[3,5,0,1,1,1],50:[4,0,0,1,1,0],
  44:[3,3,0,0,0,0],177:[1,4,0,0,1,1],18:[0,2,3,1,0,0],38:[3,1,0,0,1,0],
  45:[4,3,0,0,0,0],14:[3,0,0,1,1,1],1:[1,2,1,2,1,1],
  23:[0,2,1,1,1,0],7:[1,6,1,0,0,1],32:[1,1,2,2,1,0],49:[1,2,0,1,1,0],
  15:[2,0,0,0,1,0],28:[4,3,0,0,1,1],21:[0,6,2,1,0,1],6:[1,7,0,1,1,0],
  370:[1,2,0,0,1,0],176:[1,4,0,0,0,0],2:[1,1,0,0,1,1],17:[0,5,4,0,0,0]
};
const skin=['#f8c39a','#eaa271','#cd835a','#ad6245','#834331'];
const hair=['#201d29','#47302b','#916038','#db8c42','#f3ce78'];
const variants={34:16,85:26,115:23,120:37,125:27,155:22,168:36,555:36,880:22,885:26,545:530};
function identity(p){
  const id=ALL_PLAYERS.find(q=>q.name===p.cardNameEn&&q.nameJa===p.cardName)?.id||0;
  return variants[id]||id;
}
function preset(p){
  const id=identity(p);
  if(looks[id])return looks[id];
  let h=13;
  for(const ch of (p.cardNameEn||String(p.idx)))h=(Math.imul(h,31)+ch.charCodeAt(0))>>>0;
  return [h%5,(h>>4&7),h>>8&3,(h>>12&3)%3,h>>15&1,h>>16&1];
}
export function appearance(p){
  const [s,,h]=preset(p);
  return [parseInt(skin[s].slice(1),16),parseInt(hair[h].slice(1),16)];
}
// Portrait silhouettes are scan-converted once. Draw the contour behind the
// whole face; outlines between adjacent rows create unwanted horizontal seams.
const features={
 // width, chin, eyes, mouth, fringe, face length
 1:[0,1,1,1,2,1],2:[0,2,2,0,1,0],14:[-1,0,3,2,0,2],15:[1,0,0,3,0,0],
 17:[1,2,3,1,3,2],18:[0,0,0,1,1,0],19:[1,2,2,0,4,1],21:[-1,-1,1,1,5,2],
 22:[1,2,0,0,1,0],23:[-1,0,1,1,2,2],28:[0,-1,0,3,6,0],32:[1,2,2,1,3,0],
 38:[0,0,1,2,0,0],44:[-1,0,0,3,4,0],45:[1,-1,0,3,6,-1],48:[0,1,1,2,2,0],
 49:[0,2,2,0,1,1],50:[1,0,1,0,0,1],176:[0,0,3,2,7,-1],177:[-1,-1,3,0,5,1],
 370:[1,1,3,1,1,1],6:[0,2,2,0,0,2],7:[-1,0,1,2,7,1]
};
export function portrait(c,p){
  const [s,cut,h,beard,brow,flip]=preset(p);
  const id=identity(p);
  const [wide,jaw,eyes,mouth,style,len]=features[id]||[id%3-1,(id>>2)%3,id%4,(id>>3)%4,id%8,id%3-1];
  c.width=c.height=48;
  const g=c.getContext('2d'),ink='#16162d',base=skin[s],locks=hair[h];
  const shade=['#cf8369','#bf6951','#a24f40','#743c38','#5c2c30'][s];
  const glow=['#fff3cc','#ffd5a1','#ffb778','#e68d5d','#bf6e46'][s];
  const shine=['#48425c','#87514b','#c89056','#ffbb60','#fff3ac'][h];
  const kit=p.isBlue?'#3264f6':'#ec2849',deep=p.isBlue?'#162b8a':'#962037';
  function r(col,x,y,w=1,t=1){g.fillStyle=col;g.fillRect(flip?48-x-w:x,y,w,t)}
  function stripe(col,x,y,n,step=1){for(let i=0;i<n;i++)r(col,x+i,y+i*step)}
  r(deep,0,0,48,48);
  for(let y=0;y<48;y++)for(let x=0;x<48;x++){
    const d=x+y*.64;
    if(d<26||d>62)r(kit,x,y);
    if(d<15 && (x+y)%2===0)r('#ffffff66',x,y);
  }
  r('#fef7c9',5,9,5);r('#fef7c9',7,7,1,5);r('#fef7c9',40,6,2,2);
  for(let i=0;i<9;i++){
    const width=Math.min(24,9+Math.floor(i*2.4));
    r(ink,24-width,39+i,width*2);r(kit,26-width,39+i,width*2-4);
    r(deep,25+i,39+i,5);r('#fffcdd',13-i,41+i,4);
  }
  r(ink,15,32,18,9);r('#fffaee',16,39,16,3);r('#fffaee',20,42,8,2);
  r(shade,17,33,14,7);r(base,19,38,8,3);r(base,21,41,6);
  if(cut===6||cut===5){
    r(ink,8,12,32,22);r(locks,9,13,30,20);
    if(cut===6)for(let i=0;i<4;i++)r(shine,9+i*9,22+i,1,11-i);
    if(cut===5){r(ink,28,2,10,7);r(locks,29,3,8,6);r(shine,31,3,4)}
  }
  for(const x of [9-wide,34+wide]){
    r(ink,x-1,19,6,8);r(base,x,20,4,6);r(shade,x+1,22,2,3);
  }
  const bottom=37+len;
  for(let y=5;y<=bottom;y++){
    const radius=Math.round(12+wide-Math.max(0,12-y)**2*.13-
      Math.max(0,y-27-len)*(.42-jaw*.075)-Math.max(0,y-33-len)*1.1);
    const left=24-radius,right=23+radius;
    r(ink,left-1,y,2*radius+2);
    if(y===5||y===bottom)continue;
    r(shade,left,y,2*radius);
    const edge=right-(y>28?4:3);
    r(base,left+1,y,Math.max(1,edge-left));
    if(y>=13&&y<=25)r(glow,left+1,y,2);
    if(beard&&y>=26){
      const depth=beard===2?Math.max(2,y-25):1;
      const tone=beard===2?locks:'#44243988';
      r(tone,left,y,Math.min(depth,radius));r(tone,right+1-Math.min(depth,radius),y,Math.min(depth,radius));
      if(y>=bottom-3)r(tone,left,y,radius*2);
    }
  }
  if(cut!==7){
    const curly=cut===3,short=cut===0;
    for(let x=10-wide;x<=37+wide;x++){
      const d=Math.abs(x-23.5),edge=Math.max(0,d-9);
      let top=Math.round((short?5:3)+d*d*.022+edge*.65);
      let end=Math.round((short?9:13)+edge*1.8);
      if(curly){top-=1+(x*7+id)%3;end+=(x+id)%3}
      if(style===1||style===2){top-=x<25?1:0;end+=Math.round((x-24)*.17)}
      if(style===3||style===4)end-=Math.max(0,3-Math.floor(d/2));
      if(style===5||style===7)end+=Math.round(3*Math.sin(x*.5)+2);
      if(cut===6)end+=Math.round(edge*1.2);
      r(ink,x,top,1,end-top+1);r(locks,x,top+1,1,end-top-1);
      if((x+id)%5!==0 && x<30)r(shine,x,top+2,1,curly?1:2);
    }
    if(style===5||style===7){
      r(locks,14,12,3,6);r(locks,17,14,2,3);r(shine,13,8,2,5);
      if(id===21||id===7){r(ink,10,12,28,2);r('#686280',11,12,21)}
    }
    if(id===2||id===50){stripe(glow,32,12,4,-1)}
    if(id===17||id===19){for(let x=15;x<=33;x+=4)r(shine,x,7,1,3)}
  }else{r(glow,17,9,5,2);r(glow,15,11,3)}
  const iris=[17,18,21,22,23,48].includes(id)?'#357080':'#572f31';
  for(const x of [15,26]){
    const left=x<20,ey=eyes===3?21:20;
    for(let j=0;j<7;j++){
      const rise=left?j:6-j;
      const y=17+(eyes===2?Math.floor(rise/3):eyes===1?Math.floor(rise/5):rise<2?1:0);
      r(h===4?'#a86b43':ink,x-1+j,y,1,brow?2:1);
    }
    r(shade,x-1,ey,7,3);r(ink,x,ey,6);
    r('#fff6dc',x,ey+1,5,eyes===3?1:2);
    r(iris,x+2,ey+1,2,2);r(ink,x+2,ey+1);
    if(eyes!==3)r('#fff',x+3,ey+1);
    r(glow,x,24,3);r(shade,x+4,23,2);
  }
  r(shade,24,21,1,5);r(glow,22,23,1,3);r(shade,22,26,4);r('#743c38',24,26,2);
  if(beard===2){r(locks,18,28,11,2);r(locks,20,32,8,3);r(shine,19,28,2)}
  const lip='#63303b';
  if(mouth===3){r(lip,18,29,11,3);r('#fffbe2',19,30,9);r(lip,20,32,7)}
  else{r(lip,20,30,7);r(lip,19,30-(mouth===2?1:0));r(lip,27,30-(mouth?1:0));r(glow,21,31,4)}
  if(!beard)r(shade,21,34,5);
  if(id===530){r(ink,10,6,27,6);r('#424665',14,5,19,3);r(ink,6,11,27,2);r('#ece0b8',18,8,3,3)}
  if(id===5){r(ink,10,11,28,3);r('#f6e8b9',12,12,23)}
  if(id===4)for(let x=10;x<38;x+=4){r(ink,x,3+x%3,4,5);r(shine,x+1,4+x%3,2)}
  if(id===1){r(shine,17,32,2);r(shine,26,34,2)}
  if(id===32||id===28)r('#ffe585',11,26,2,2);
}

export function createOverlay(canvas){
  const el=document.createElement('div');
  el.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:3;font-family:system-ui';
  el.innerHTML=`<div style="position:absolute;left:2%;bottom:max(84px,12%);display:flex;align-items:center;background:#101541;border:3px solid #fcf2c9;box-shadow:0 0 0 3px #090b26,4px 6px #090b26,inset 0 0 0 2px #43548a;color:white;padding:4px 12px 4px 4px;gap:10px">
    <canvas style="width:clamp(60px,9vw,96px);height:auto;image-rendering:pixelated"></canvas>
    <div><div style="font:16px Stadium16,monospace;color:#ffdf66;line-height:1.4"></div><div style="font:clamp(16px,2vw,22px) Stadium16,system-ui;line-height:1.45;max-width:44vw;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"></div>
    <div style="background:#34445b;height:6px;margin-top:6px"><div style="background:repeating-linear-gradient(90deg,#72f888 0 7px,#1a2452 7px 9px);height:100%"></div></div></div></div>
    <div style="position:absolute;transform:translate(-50%,-100%);background:#101541;color:#fff9da;box-shadow:2px 2px #101027;padding:3px 7px;font:16px Stadium16,system-ui;white-space:nowrap"></div>`;
  canvas.parentElement.append(el);
  const [panel,tag]=el.children,[face,info]=panel.children,[line,name,meter]=info.children;
  let key='';
  return {remove:()=>el.remove(),show(p,x,y){
    if(!p||!canvas.clientWidth||getComputedStyle(canvas).visibility==='hidden'){el.hidden=true;return}
    el.hidden=false;
    const id=p.idx+'|'+p.cardName;
    if(id!==key){
      key=id;portrait(face,p);
      line.textContent=(p.isBlue?'BLU':'RED')+'  '+p.num+'  '+p.posLabel+(p.cardOverall?'   ★ '+p.cardOverall:'');
      name.textContent=tag.textContent=p.cardName||p.posLabel;
      tag.style.borderBottom='3px solid '+(p.isBlue?'#438aff':'#ff4562');
    }
    meter.firstChild.style.width=Math.round(100*(p.staminaShort??1))+'%';
    tag.hidden=x<0||x>1||y<.11||y>.95;
    tag.style.left=(Math.max(.09,Math.min(.91,x))*100)+'%';tag.style.top=(y*100)+'%';
  }};
}
