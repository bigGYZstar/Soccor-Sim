import { it,expect } from "vitest";
import {mkState,update,doKickOff} from "./engine";

function attempt(x:number, speed:number, z=0, y=0){
  const s=mkState(),g=s.pl[11];
  Object.assign(s,{time:1,kickoffReady:false,matchPhase:"play",scenarioActiveIdxs:new Set([11])});
  Object.assign(g,{pos:{x:50,y:0},tgt:{x:50,y:0},vel:{x:0,y:0},dt:.24});
  Object.assign(s.ball,{pos:{x,y},vel:{x:speed,y:0},shot:true,z,vz:0,owner:null,
    free:true,kickActive:true,lastKickTime:.97,kickTeam:-1,lastTouchTeam:-1,
    kickKind:"SHOT",shotOriginDist:35,cooldown:0,lastKickerIdx:9});
  update(s,1/540);
  return s;
}
it("never saves remotely, above the goal, or beyond lateral reach",()=>{
  for(const s of [attempt(41,22),attempt(49.6,18,3),attempt(49.6,17,0,3)]){
    expect(s.ball.vel.x>0).toBe(true);
    expect(s.ball.owner).toBeNull();
    expect(s.pl[11].gkAnimState).toBe("none");
  }
});
it("secures a central slow shot in the hands and parries hard shots in place",()=>{
  const s=attempt(49.6,10);
  expect(s.ball.owner).toBe(11);
  for(let i=0;i<15;i++)update(s,1/540);
  expect(s.ball.z>.2).toBe(true);
  expect(s.ball.owner).toBe(11);
  const b=attempt(49.6,31).ball;
  expect(b.owner).toBeNull();
  expect(b.vel.x<0 && b.gkPunchedT>0 && b.gkPunchedT<.5).toBe(true);
  expect(Math.abs(b.pos.x-49.68)<.01).toBe(true);
});
it("distinguishes crossing the line from going above the bar",()=>{
  expect(attempt(52.55,18,0).scoreBlue).toBe(1);
  expect(attempt(52.55,18,3).scoreBlue).toBe(0);
  expect(attempt(52.22,18,0).scoreBlue).toBe(0);
});
it("resets stale feet and vertical motion at kickoff",()=>{
  const st=mkState();
  st.ball.z=2;st.ball.vz=4;
  doKickOff(st,-1);
  const p=st.pl[st.ball.owner!];
  expect(st.ball.z+st.ball.vz).toBe(0);
  expect(Math.hypot(p.leftFoot.pos.x-p.pos.x,p.leftFoot.pos.y-p.pos.y)<.5).toBe(true);
});
