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
