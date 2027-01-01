import { expect, it, vi } from "vitest";
import { mkState, update } from "./engine";

it("brakes crossing runners and recovers ground passes from both sides", () => {
  let seed = 123;
  const rng = vi.spyOn(Math, "random").mockImplementation(() =>
    (seed = seed * 16807 % 2147483647) / 2147483647);
  let overrun = 0, missed = 0;
  try {
    for (const speed of [8,12,16,20])
    for (const side of [-1,1])
    for (const delta of [-2,0,2,4])
    for (const run of [3,5,7,9]) {
      const st = mkState(), p = st.pl[7], b = st.ball;
      Object.assign(st, {kickoffReady:false, matchPhase:"play", scenarioActiveIdxs:new Set([7]), time:1});
      const x = speed * .78 + delta;
      Object.assign(p, {pos:{x,y:side*3}, vel:{x:0,y:-side*run}, dt:.23, act:"move", tgt:{x,y:-side*9}});
      Object.assign(b, {pos:{x:0,y:0}, vel:{x:speed,y:0}, owner:null, free:true,
        kickActive:true, kickTeam:-1, kickKind:"PASS", lastKickerIdx:6,
        lastKickTime:1, intendedReceiverIdx:7, cooldown:.15, z:0, vz:0, lob:0});
      let crossed = false;
      for (let i=0; i<180 && b.free; i++) {
        update(st,1/540);
        if (b.free && b.kickActive && side*p.pos.y < -1) crossed = true;
      }
      if (crossed) overrun++;
      if (b.owner!==7) missed++;
    }
    expect(overrun).toBeLessThanOrEqual(20);
    expect(missed).toBe(0);
  } finally {
    rng.mockRestore();
  }
}, 15000);

it("does not grant possession of a high ball or a distant stopped ball", () => {
  for (const z of [0,3]) {
    const st=mkState(), p=st.pl[7];
    Object.assign(st,{kickoffReady:false,matchPhase:"play",scenarioActiveIdxs:new Set([7]),time:1});
    p.pos={x:z?0:15,y:0};
    Object.assign(st.ball,{pos:{x:0,y:0},free:true,owner:null,cooldown:0,z,vz:0,freezeT:3.1});
    update(st,1/540);
    expect(st.ball.owner).toBeNull();
  }
});
