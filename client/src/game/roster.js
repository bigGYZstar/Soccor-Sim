import {ALL_PLAYERS} from '../lib/cardData';

export const squads=[[22,48,19,50,44,177,18,38,45,14,1],[23,7,32,49,15,28,21,6,176,2,17]];
export function cards(ids){
  return ids.map(id=>{
    const p=ALL_PLAYERS.find(c=>c.id===id);
    return {name:p.nameJa,nameEn:p.name,position:p.position,overall:p.overall,rarity:p.rarity,
      stats:p.stats,foot:p.positionDetail?.foot};
  });
}
// Pixel art presets: complexion, haircut, hair colour, beard, brow, part.
const looks={
  22:[0,1,2,1,0,0],48:[0,2,1,1,1,1],19:[3,5,0,1,1,1],50:[4,0,0,1,1,0],
  44:[3,3,0,0,0,0],177:[1,4,0,0,1,1],18:[0,2,3,1,0,0],38:[3,1,0,0,1,0],
  45:[4,3,0,0,0,0],14:[3,0,0,1,1,1],1:[1,2,1,2,1,1],
  23:[0,2,1,1,1,0],7:[1,6,1,0,0,1],32:[1,1,2,2,1,0],49:[1,2,0,1,1,0],
  15:[2,0,0,0,1,0],28:[4,3,0,0,1,1],21:[0,6,2,1,0,1],6:[1,7,0,1,1,0],
  370:[1,2,0,0,1,0],176:[1,4,0,0,0,0],2:[1,1,0,0,1,1],17:[0,5,4,0,0,0]
};
const skin=['#f8c39a','#eaa271','#cd835a','#ad6245','#834331'];
const hair=['#201d29','#47302b','#916038','#db8c42','#f3ce78'];
function preset(p){
  const card=ALL_PLAYERS.find(c=>c.name===p.cardNameEn&&c.nameJa===p.cardName);
  if(looks[card?.id])return looks[card.id];
  let h=13;
  for(const ch of (p.cardNameEn||String(p.idx)))h=(Math.imul(h,31)+ch.charCodeAt(0))>>>0;
  return [h%5,(h>>4&7),h>>8&3,(h>>12&3)%3,h>>15&1,h>>16&1];
}
export function appearance(p){
  const [s,,h]=preset(p);
  return [parseInt(skin[s].slice(1),16),parseInt(hair[h].slice(1),16)];
}
export function portrait(c,p){
  c.width=c.height=32;
  const g=c.getContext('2d'),[s,cut,h,beard,brow,flip]=preset(p);
  const ink='#151427',base=skin[s],locks=hair[h],kit=p.isBlue?'#2567eb':'#eb2748';
  function rect(col,x,y,w,t){g.fillStyle=col;g.fillRect(flip?32-x-w:x,y,w,t)}
  rect(p.isBlue?'#193e79':'#74243e',0,0,32,32);
  for(let i=0;i<32;i+=4)rect('#ffffff13',0,i,32,1);
  rect(ink,5,28,22,4);rect(ink,2,30,28,2);rect(kit,6,29,20,3);rect(kit,3,31,26,1);
  rect('#fff',10,28,12,2);rect('#fff',13,30,6,1);
  rect(ink,11,22,10,7);rect(base,12,22,8,7);rect('#5d263980',12,22,8,5);
  if(cut===6)rect(locks,5,8,22,16);
  if(cut===5)rect(locks,20,2,5,5);
  for(const [y,w,t] of [[4,12,2],[6,16,3],[9,18,10],[19,16,3],[22,12,2],[24,8,2]]){
    rect(ink,15-w/2,y-1,w+2,t+2);rect(base,16-w/2,y,w,t);
  }
  rect(base,5,14,3,5);rect(base,24,14,3,5);
  rect('#62253454',7,9,3,10);rect('#62253454',8,19,3,3);
  rect('#fff4c640',21,10,2,8);rect('#fff4c640',18,8,4,2);
  if(cut!==7){
    rect(locks,7,7,18,cut===0?2:4);rect(locks,8,5,16,3);rect(locks,10,4,12,2);
    rect(locks,7,9,2,5);rect(locks,23,9,2,5);
    if(cut===1||cut===2){rect(locks,9,3,11,3);rect(locks,11,2,7,1);rect('#ffffff38',10,4,7,1)}
    if(cut===3)for(let i=6;i<25;i+=3)rect(locks,i,2+i%2,4,6+i%3);
    if(cut===4||cut===6){rect(locks,6,6,4,8);rect(locks,22,5,4,9);rect(locks,10,10,4,3);rect(locks,15,10,2,2)}
    if(cut===5||cut===6){rect(base,13,9,6,2);rect('#ffffff33',10,6,12,1)}
  }else rect('#fff9df60',12,6,7,2);
  for(const x of [10,18]){
    rect(ink,x,13,5,1);if(brow)rect(ink,x===10?13:18,14,2,1);
    rect('#fff5da',x,15,4,2);rect(ink,x+1,15,2,2);rect('#7b303a55',x,17,4,1);
  }
  rect('#692e3488',15,16,1,4);rect('#692e3499',15,19,3,1);
  if(beard){
    const shade=beard===2?locks:'#301a2466';
    rect(shade,9,19,2,4);rect(shade,21,19,2,4);rect(shade,10,22,12,2);rect(shade,12,24,8,2);
    if(beard===2)rect(locks,12,20,8,2);
  }
  rect('#592433',13,21,6,1);rect('#f9ba92',14,22,4,1);
}

export function createOverlay(canvas){
  const el=document.createElement('div');
  el.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:3;font-family:system-ui';
  el.innerHTML=`<div style="position:absolute;left:2%;bottom:max(84px,12%);display:flex;align-items:center;background:#071528f5;border:2px solid #102032;box-shadow:0 3px #040e20;color:white;padding:4px 12px 4px 4px;gap:10px">
    <canvas style="width:clamp(48px,8vw,76px);height:auto;image-rendering:pixelated"></canvas>
    <div><div style="font:bold 12px monospace;color:#cbff72"></div><div style="font:bold clamp(14px,2vw,19px) system-ui;max-width:44vw;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"></div>
    <div style="background:#34445b;height:4px;margin-top:6px"><div style="background:#a3f865;height:100%"></div></div></div></div>
    <div style="position:absolute;transform:translate(-50%,-100%);background:#071529ec;color:white;padding:2px 7px;font:bold 12px system-ui;white-space:nowrap"></div>`;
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
    tag.style.left=(x*100)+'%';tag.style.top=(y*100)+'%';
  }};
}
