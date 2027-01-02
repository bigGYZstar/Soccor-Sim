import {it,expect} from "vitest";
import {chooseTechnique,mkState,update,doPassTo,decideNoBall,decideHasBall,isOffside} from "./engine";

function buildUp(){
  const s=mkState(),p=s.pl[6],q=s.pl[9];
  Object.assign(s,{time:1,matchPhase:"play",kickoffReady:false,scenarioActiveIdxs:new Set([6,9,11,12])});
  Object.assign(p,{pos:{x:-18,y:3},tgt:{x:-18,y:3},face:{x:1,y:0},vel:{x:0,y:0}});
  Object.assign(q,{pos:{x:3,y:3},tgt:{x:3,y:3},vel:{x:0,y:0}});
  s.pl[12].pos={x:28,y:3};
  Object.assign(s.ball,{owner:6,free:false,pos:{x:-17.8,y:3},z:0,holdT:1,lastTouchTeam:p.team});
  return s;
}
it("keeps a clear 21m pass on grass and supports it in flight",()=>{
  const s=buildUp(),p=s.pl[6];
  doPassTo(s,6,9);
  expect(s.ball.kickKind).toBe("PASS");
  expect(s.ball.vz).toBe(0);
  decideNoBall(s,6);
  expect(p.tgt.x>p.pos.x).toBe(true);
  for(let i=0;i<30;i++)update(s,1/540);
  expect(p.passAndMoveTimer>1).toBe(true);
  expect(p.vel.x>0).toBe(true);
});
it("uses the second last defender and exempts the passers own half",()=>{
  const s=buildUp(),q=s.pl[9];
  q.pos.x=29;
  expect(isOffside(s,q,s.ball.pos)).toBe(true);
  q.pos.x=-2;s.pl[12].pos.x=-6;
  expect(isOffside(s,q,s.ball.pos)).toBe(false);
});
it("carries beyond the marker after a feint unless the lane closes",()=>{
  const s=buildUp(),p=s.pl[6];
  p.breakout={dir:{x:.8,y:.6},until:1.7};
  s.pl[12].pos={x:-18.8,y:3};
  decideHasBall(s,6);
  expect(p.act).toBe("carry");
  expect(p.tgt.x>p.pos.x+3).toBe(true);
  s.pl[12].pos={x:-16.4,y:4.2};
  decideHasBall(s,6);
  expect(p.breakout===undefined).toBe(true);
});
it("releases a ready goal kick exactly once before the wait timeout",()=>{
  const s=mkState();
  Object.assign(s,{time:1,matchPhase:"play",kickoffReady:false});
  s.pl[9].pos.x=12;
  s.setPieceRestart={kind:"GOALKICK",team:-1,pos:{x:-49.75,y:0},phase:"kick",timer:1,
    takerIdx:0,targetPos:{x:12,y:0},positioned:true,throwArmAngle:0,kickRunProgress:1,
    logEmitted:false,fwdWaitTimer:0};
  const seq=s.ball.kickSeq;
  update(s,1/540);
  expect(s.ball.kickSeq).toBe(seq+1);
  expect(s.setPieceRestart).toBeNull();
});
it("carries into space instead of automatically returning the ball",()=>{
  const s=buildUp(),p=s.pl[6];
  s.pl[9].pos={x:-23,y:3};
  Object.assign(s.ball,{lastKickerIdx:9,kickTeam:p.team,holdT:1.8});
  decideHasBall(s,6);
  expect(p.act).toBe("carry");
  expect(p.tgt.x>p.pos.x+4).toBe(true);
  expect(s.ball.owner).toBe(6);
});
it("lets a nearby player meet a low loose ball during the previous touch cooldown",()=>{
  const s=buildUp(),p=s.pl[6];
  Object.assign(s.ball,{pos:{x:-17.3,y:3},free:true,owner:null,cooldown:.14,lastKickerIdx:9,
    kickActive:false,vel:{x:-1,y:0},z:0,vz:0,shot:false});
  update(s,1/540);
  expect(s.ball.owner).toBe(p.idx);
});
it("shields across the pitch when a marker closes from the front",()=>{
  const s=buildUp(),p=s.pl[6];
  s.pl[12].pos={x:-16,y:3};
  s.pl[9].pos={x:-18,y:14};
  decideHasBall(s,6);
  expect(p.tgt.x>=p.pos.x).toBe(true);
  expect(Math.abs(p.tgt.y-p.pos.y)>1).toBe(true);
});
it("reserves crossed-leg finishes for a skilled attacker with a free inside lane",()=>{
  const s=buildUp(),p=s.pl[6];
  Object.assign(p,{pos:{x:32,y:-20},face:{x:1,y:0},skillMoves:5,role:"MID"});
  p.footParams.dominantFoot="R";
  s.ball.pos={x:32.3,y:-19.82};
  const aim={x:40,y:-4};
  expect(chooseTechnique(s,p,aim,false,true,.05)).toBe("rabona");
  p.skillMoves=3;
  expect(chooseTechnique(s,p,aim,false,true,.05)).toBe("inner");
  p.skillMoves=5;
  s.pl[12].pos={x:33,y:-20};
  expect(chooseTechnique(s,p,aim,false,true,.05)).toBe("inner");
  p.pos.y=0;s.pl[12].pos.y=0;
  expect(chooseTechnique(s,p,{x:39,y:0},true,false,.05)).toBe("toe");
  expect(chooseTechnique(s,p,{x:44,y:-8},false,false,.05)).toBe("outside");
});

it("shoots from an open central position instead of extending a sprint",()=>{
  const s=buildUp(),p=s.pl[6];
  p.pos={x:41,y:1};p.vel={x:6,y:0};
  s.ball.pos={x:41.4,y:1};
  decideHasBall(s,6);
  expect(s.ball.shot).toBe(true);
});
it("leads an onside runner past the second last defender",()=>{
  const s=buildUp(),p=s.pl[6],q=s.pl[9];
  p.pos={x:12,y:2};s.ball.pos={x:12.3,y:2};
  q.pos={x:27,y:2};q.vel={x:6,y:0};q.tgt={x:28,y:2};
  s.pl[11].pos={x:51,y:0};s.pl[12].pos={x:29,y:10};
  decideHasBall(s,6);
  expect(s.ball.throughBall).toBe(true);
  expect(s.trail!.end.x>29).toBe(true);
});
it("allows the sprint touch to travel ahead before the next stride",()=>{
  const s=buildUp(),p=s.pl[6];
  Object.assign(p,{vel:{x:7,y:0},tgt:{x:-8,y:3},act:"carry",dt:1});
  for(let i=0;i<21;i++)update(s,1/540);
  expect(s.ball.pos.x-p.pos.x>1).toBe(true);
});
it("awards the opposition a throw when a controlled ball leaves the pitch",()=>{
  const s=buildUp(),p=s.pl[6];
  Object.assign(p,{pos:{x:-18,y:34},act:"carry",dt:1});
  s.ball.pos={x:-18,y:34.35};
  update(s,1/540);
  expect(s.setPieceRestart?.kind).toBe("THROWIN");
  expect(s.setPieceRestart?.team).toBe(-p.team);
});
