// One pitch tick is 1/60 s. Highlights read snapshots; they never re-run AI.
export function createBroadcast(update){
  let lastShot=-1,match, ticks=0, recent=[], shot, clip, playback, counter=0;
  const snapshot=s=>({
    time:s.time,half:s.half,
    ball:{...s.ball,pos:{...s.ball.pos},vel:{...s.ball.vel}},
    pl:s.pl.map(p=>({idx:p.idx,num:p.num,cardName:p.cardName,cardNameEn:p.cardNameEn,
      cardOverall:p.cardOverall,posLabel:p.posLabel,isBlue:p.isBlue,isGK:p.isGK,
      staminaShort:p.staminaShort,pos:{...p.pos},face:{...p.face},vel:{...p.vel},
      motion:p.motion&&{...p.motion},arm:p.arm&&{...p.arm},booked:p.booked,
      keeper:p.keeper&&{...p.keeper},gkAnimState:p.gkAnimState,gkAnimTimer:p.gkAnimTimer,
      reception:p.reception,profile:p.profile,noddedAt:p.noddedAt,jumpY:p.jumpY,strike:p.strike}))
  });
  function play(auto){
    if(!clip||playback)return;
    playback={auto,elapsed:auto?0:clip.wait};
    ticks=0;
  }
  function finish(){
    if(playback?.auto&&match.goalHold)match.goalHold=.001;
    playback=null;
    ticks=0;
  }
  function capture(s){
    const b=s.ball;
    if(s.kickoffReady||s.halftimeShow||s.over){recent=[];shot=null;return}
    if(b.shot&&b.kickKind==='SHOT'&&b.kickSeq!==lastShot&&!s.goalHold){
      lastShot=b.kickSeq;shot={seq:b.kickSeq,time:b.lastKickTime,who:b.lastKickerIdx,side:Math.sign(b.vel.x)};
    }
    const goal=!!s.goalHold;
    if(!shot&&!goal&&++counter%2)return;
    if(s.setPieceRestart&&!shot&&!goal){recent=[];return}
    const age=shot?(s.time-shot.time)*22.5:0;
    const held=b.owner!=null&&s.pl[b.owner].isGK;
    const dead=!!s.setPieceRestart;
    if(!dead||goal)recent.push(snapshot(s));
    else if(s.lineExit?.time===s.time&&recent.length){
      // The live ball has already moved to the restart spot. Keep the actual crossing.
      const prev=recent.at(-1);
      recent.push({...prev,time:s.time,ball:{...prev.ball,pos:s.lineExit.pos,z:s.lineExit.z}});
    }
    while(recent.length&&(s.time-recent[0].time)*22.5>4)recent.shift();
    if(!goal&&(!shot||(!dead&&!held&&age<1.6&&(b.shot||age<.7))))return;
    const end=recent.at(-1);
    if(!end){shot=null;return}
    const hit=shot?.time??s.time;
    const side=goal?Math.sign(b.pos.x):shot.side;
    const frames=recent.filter(f=>(hit-f.time)*22.5<2.3);
    if(!frames.length){shot=null;return}
    const who=goal&&b.owner!=null?b.owner:shot?.who??b.lastKickerIdx;
    const name=s.pl[who]?.cardName||'';
    const before=Math.max(0,(hit-frames[0].time)*22.5);
    const after=Math.max(0,(end.time-hit)*22.5);
    const wait=goal?2:held?.85:.55;
    const lead=Math.max(0,before-.28);
    const duration=wait+lead/.9+(before-lead+after)/.4+(goal?1.25:.6);
    const result=goal?'GOAL!':held?'セーブ':s.setPieceRestart?.kind==='GOALKICK'?'枠外・ゴールキック':
      s.setPieceRestart?.kind==='CORNER'?'コーナーキック':'シュート';
    clip={frames,side,name,goal,wait,duration,lead,before,after,who,result};
    shot=null;
    if(goal||held||dead)play(true);
    if(goal||dead)recent=[];
  }
  function frame(s){
    if(!playback)return s;
    const {wait,frames,before,after,goal,name,side,lead,who}=clip;
    const t=playback.elapsed-wait;
    // Finish the delayed live camera's last 230 ms before holding the result.
    const liveTail=playback.elapsed-.23;
    const moment=t<0?Math.max(0,before+after+Math.min(0,liveTail)):Math.min(t*.9,lead)+Math.max(0,t-lead/.9)*.4;
    const start=frames[0].time;
    let i=frames.length-1;
    while(i>0&&(frames[i].time-start)*22.5>moment+1e-6)i--;
    const src=frames[i],ball={...src.ball};
    const tail=t<0?Math.max(0,liveTail):Math.max(0,moment-before-after)/.4;
    if(goal&&i===frames.length-1){
      const x=Math.abs(ball.pos.x);
      const travel=Math.min(1,tail*(t<0?5:2.4));
      const depth=Math.min(54.32,x+(54.32-x)*(1-(1-travel)**2));
      ball.pos={x:side*(depth-.38*Math.min(1,Math.max(0,tail-.45)*2)),y:ball.pos.y};
      ball.z=Math.max(0,ball.z-4.9*tail*tail);
      ball.owner=null;
    }
    // Supply the actual impact pose during the recorded wind-up.
    const pl=src.pl.slice();
    if(moment>=before-.24&&moment<before&&pl[who]){
      const hit=frames.find(f=>f.pl[who].strike?.time>=src.time);
      if(hit)pl[who]={...pl[who],strike:hit.pl[who].strike};
    }
    const label=t<0?(liveTail>=0?clip.result:'シュート'):(tail>0?clip.result:moment<lead?'REPLAY':'REPLAY  0.4×');
    return {...s,...src,pl,ball,highlight:{side,celebrate:goal?who:-1,lift:Math.min(1,tail*2),replay:t>=0,label:label+'  '+name,progress:Math.max(0,t/(clip.duration-wait))}};
  }
  return {
    advance(s,dt,speed){
      if(match!==s){match=s;lastShot=-1;shot=clip=playback=null;recent=[];ticks=0}
      if(playback){
        playback.elapsed+=dt;
        if(playback.elapsed>=clip.duration)finish();
      }else{
        ticks+=dt*60*(s.kickoffReady?1:speed);
        while(ticks>=1){
          update(s,1/540);ticks--;
          capture(s);
          if(playback||s.over){ticks=0;break}
        }
      }
      return frame(s);
    },
    get available(){return !!clip},
    get playing(){return !!playback},
    toggle(){if(playback)finish();else play(false)}
  };
}
