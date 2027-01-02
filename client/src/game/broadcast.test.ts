import {it,expect} from "vitest";
import {mkState,update} from "./engine";
import {createBroadcast} from "./broadcast.js";

it("holds the goal, replays the actual shot, and only then allows kickoff",()=>{
  const s=mkState(),show=createBroadcast(update);
  Object.assign(s,{time:1,kickoffReady:false,matchPhase:"play",scenarioActiveIdxs:new Set([11])});
  Object.assign(s.pl[11],{pos:{x:50,y:-4},tgt:{x:50,y:-4}});
  Object.assign(s.ball,{pos:{x:48,y:2},vel:{x:19,y:0},shot:true,z:0,vz:0,owner:null,
    free:true,kickActive:true,lastKickTime:1,kickTeam:-1,lastTouchTeam:-1,
    kickKind:"SHOT",shotOriginDist:5,cooldown:0,lastKickerIdx:9});
  for(let i=0;i<60&&!show.playing;i++)show.advance(s,1/60,1);
  expect(show.playing).toBe(true);
  expect(s.scoreBlue).toBe(1);
  const clock=s.time;
  let replayed=false;
  for(let i=0;i<600&&show.playing;i++){
    const frame=show.advance(s,1/60,10);
    expect(s.time).toBe(clock);
    expect(s.kickoffReady).toBe(false);
    if(frame.highlight?.replay&&frame.ball.pos.x<52.5)replayed=true;
  }
  expect(replayed).toBe(true);
  show.advance(s,1/60,1);
  expect(s.kickoffReady).toBe(true);
  show.toggle();
  show.advance(s,.1,1);
  show.toggle();
  expect(show.playing).toBe(false);
  expect(s.scoreBlue).toBe(1);
  expect(s.time).toBe(clock);
});

for(const side of [-1,1]){
  it("restarts at centre with the conceding team after a goal at end "+side,()=>{
    const s=mkState(),show=createBroadcast(update);
    Object.assign(s,{time:1,kickoffReady:false,matchPhase:"play",scenarioActiveIdxs:new Set()});
    Object.assign(s.ball,{pos:{x:side*52.2,y:3.50},vel:{x:side*32,y:0},shot:true,z:0,vz:0,
      owner:null,free:true,kickActive:true,lastKickTime:1,kickTeam:-side,lastTouchTeam:-side,
      kickKind:"SHOT",lastKickerIdx:side===1?9:20});
    show.advance(s,1/60,1);
    expect(s.scoreBlue+s.scoreRed).toBe(1);
    expect(show.playing).toBe(true);
    show.toggle();
    show.advance(s,1/60,1);
    expect(s.setPieceRestart).toBeNull();
    expect(s.kickoffReady).toBe(true);
    expect(s.ball.pos.x).toBe(0);
    expect(s.pl[s.ball.owner!].team).toBe(side);
  });
}
it("distinguishes a post, a crossbar and a wide miss",()=>{
  for(const [y,z] of [[3.72,0],[0,2.39],[4.1,0]]){
    const s=mkState();
    Object.assign(s,{time:1,kickoffReady:false,matchPhase:"play",scenarioActiveIdxs:new Set()});
    Object.assign(s.ball,{pos:{x:52.2,y},vel:{x:32,y:0},shot:true,z,vz:0,owner:null,free:true,lastTouchTeam:-1});
    update(s,1/540);
    expect(s.scoreBlue+s.scoreRed).toBe(0);
    if(y>4)expect(s.setPieceRestart?.kind).toBe("GOALKICK");
    else expect(s.ball.vel.x<0).toBe(true);
  }
});
