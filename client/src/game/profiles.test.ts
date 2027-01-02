import {expect,it} from "vitest";
import {playerProfile} from "./profiles";
import {mkState,receptionPlan,resolveAerial} from "./engine";

function fixture(nameEn:string){
  const st=mkState(),p=st.pl[9];
  st.scenarioActiveIdxs=new Set([9,12]);
  p.profile=playerProfile({nameEn,name:nameEn,position:"FW",overall:90,rarity:"SR",
    stats:{dribble:92,pass:90,speed:84,shoot:90,defense:35,physical:71}});
  p.pos={x:43,y:0};p.vel={x:0,y:0};p.face={x:1,y:0};
  st.pl[12].pos={x:46,y:6};
  Object.assign(st.ball,{owner:null,free:true,shot:false,pos:{x:43.2,y:0},vel:{x:-8,y:0},
    z:1.32,vz:-2,cooldown:0,lastKickerIdx:6});
  return {p,st};
}
it("keeps carrying foot independent from shooting foot across editions",()=>{
  const {p}=fixture("Ousmane Dembélé N");
  expect(p.profile?.feet.carry).toBe("L");
  expect(p.profile?.feet.foot).toBe("R");
});
it("selects a contact surface by ball height and directs the touch away from pressure",()=>{
  const {st,p}=fixture("R. Cherki");
  st.pl[12].pos={x:43,y:1};
  for(const [height,kind] of [[1.32,"chest"],[.78,"thigh"],[.42,"instep"]] as const){
    st.ball.z=height;
    const touch=receptionPlan(st,p,"R")!;
    expect(touch.action.kind).toBe(kind);
    expect(touch.action.dir.y<0).toBe(true);
  }
});
it("requires actual jump reach for a headed shot and keeps the point of contact",()=>{
  const {st,p}=fixture("C. Ronaldo");
  st.ball.z=2.43;
  resolveAerial(st);
  expect(st.ball.shot).toBe(false);
  p.jumpY=.6;
  resolveAerial(st);
  expect(st.ball.kickStyle).toBe("header");
  expect(st.ball.shot).toBe(true);
  expect(st.ball.z).toBe(2.43);
  expect(st.ball.kickFoot).toBeNull();
});
it("uses the sole only for a slow ball under pressure with sufficient technique",()=>{
  const {p,st}=fixture("Neymar Jr");
  st.ball.z=0;st.ball.vel={x:-3,y:0};
  st.pl[12].pos={x:44,y:0};
  expect(receptionPlan(st,p,"R")?.action.kind).toBe("sole");
  p.profile!.trap.sole=44;
  expect(receptionPlan(st,p,"R")?.action.kind).toBe("inside");
});
