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
