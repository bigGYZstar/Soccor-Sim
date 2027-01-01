import {it,expect} from "vitest";
import {mkState,update,bestPass,bestLongPass} from "./engine";

function wing(distance:number){
  const s=mkState(),p=s.pl[7],q=s.pl[12];
  Object.assign(s,{time:1,matchPhase:"play",kickoffReady:false,scenarioActiveIdxs:new Set([7,12])});
  Object.assign(p,{pos:{x:7,y:22},face:{x:1,y:0},vel:{x:0,y:0},dt:0});
  p.footParams.ballControl=9;
  Object.assign(q,{pos:{x:7+distance,y:22},face:{x:-1,y:0},vel:{x:0,y:0},dt:.23});
  Object.assign(s.ball,{owner:7,free:false,pos:{x:7.3,y:22},z:0,holdT:.4,lastTouchTeam:p.team});
  return s;
}
it("drives into open space without a trick",()=>{
  const s=wing(14),p=s.pl[7];
  for(let i=0;i<30;i++){update(s,1/540);expect(!!p.motion?.attack).toBe(false)}
  expect(p.vel.x>3.5).toBe(true);
});
it("needs a facing defender and stops a stepover on loss",()=>{
  const s=wing(2.55),p=s.pl[7];
  update(s,1/540);expect(p.motion?.kind).toBe("stepover");
  Object.assign(s.ball,{free:true,owner:null,pos:{x:12,y:22},vel:{x:7,y:0}});
  update(s,1/540);expect(!!p.motion?.attack).toBe(false);
});
it("rejects a distant ball even when the carrier index is stale",()=>{
  const s=wing(2.55);
  s.ball.pos.x=8.4;
  update(s,1/540);expect(!!s.pl[7].motion?.attack).toBe(false);
});
it("does not recycle to an isolated teammate behind an open runner",()=>{
  const s=wing(14);
  for(const q of s.pl)if(q.team===s.pl[7].team && q.idx!==7)q.pos={x:-9,y:22};
  expect(bestPass(s,7)).toBeNull();
  expect(bestLongPass(s,7)).toBeNull();
});
it("cuts away from a committed defender instead of doing scissors",()=>{
  for(const sign of [-1,1]){
    const s=wing(2.45);
    s.pl[12].vel.y=sign*3;
    update(s,1/540);
    expect(s.pl[7].motion?.kind).toBe("cut");
    expect(s.pl[7].motion?.side).toBe(-sign);
  }
});
it("uses a body feint and reads the marker again at planting",()=>{
  const s=wing(2.45),p=s.pl[7],d=s.pl[12];
  d.vel.y=1;
  update(s,1/540);
  expect(p.motion?.kind).toBe("feint");
  for(let i=0;i<9;i++){d.vel.y=-3;update(s,1/540)}
  expect(p.motion?.side).toBe(1);
});
it("books a sustained pull during a break and resumes locally",()=>{
  const s=wing(-.4),p=s.pl[7],d=s.pl[12];
  Object.assign(p,{pos:{x:20,y:1},vel:{x:6,y:0},dt:.25,tgt:{x:30,y:1},act:"carry"});
  Object.assign(d,{pos:{x:19.6,y:1.4},face:{x:1,y:0},vel:{x:4,y:0},tgt:{x:25,y:1}});
  s.ball.pos={x:20.3,y:1};
  update(s,1/540);expect(d.arm?.pull).toBe(true);
  for(let i=0;i<10;i++)update(s,1/540);
  expect(d.booked).toBe(true);
  expect(s.whistle?.taker).toBe(7);
  for(let i=0;i<160;i++)update(s,1/540);
  expect(!!s.whistle).toBe(false);
  expect(s.ball.pos.x>18).toBe(true);
});
it("allows shoulder contact without a shirt pull or caution",()=>{
  const s=wing(0),p=s.pl[7],d=s.pl[12];
  d.pos.y+=.67;
  d.face={x:0,y:-1};
  p.dt=.25;
  update(s,1/540);
  expect(d.arm?.pull).toBe(false);
  expect(!!d.booked).toBe(false);
  expect(!!s.whistle).toBe(false);
});
