import { playerProfile } from './profiles';
// Game engine - all logic extracted from Home.tsx
// UI-independent, testable simulation core

import { State, Player, Ball, Role, V, Trail, Foot, FootSide, FootParams, SPEED_MULTIPLIERS } from './types';
import { P, FORMATIONS, FormationId } from './constants';
import {
  v, vadd, vsub, vscl, vlen, vnorm, vdist, vdot, vlerp, vang,
  clamp, rng, pitchClamp, vmove
} from './math';
import {
  emitLog,
  logPass, logPassReceive, logShot, logDribbleAttempt, logDribbleSuccess, logDribbleFail,
  logTackle, logIntercept, logGoal, logSave, logTurnover, logTrapFail,
  updateLogTTL
} from './actionLog';

// Additional math utilities
const vperp = (a: V): V => v(-a.y, a.x);
const clamp01 = (val: number) => Math.max(0, Math.min(1, val));

// Extended parameters (offside, fouls, etc.)
const PExt = {
  ...P,
  offsideEnabled: true,
  offsideMargin: 0.25,
  offsidePause: 1.2,
  restartNoIntercept: 0.5,
  outEnabled: true,
  outMargin: 0.02,
  restartPause: 1.0,
  throwInInset: 0.35,
  cornerInset: 0.25,
  // ★ v11.17.0: Goal kick from INSIDE goal area (correct rule)
  // pitchHalfW(52.5) - goalAreaW(5.5)*0.5 = 49.75m from center
  // i.e., 2.75m inside the goal area from the goal line
  goalKickX: 52.5 - 5.5 * 0.5,  // = 49.75m from center (goal area center)
  gkSaveEnabled: true,
  longPassMinDist: 8,
  longPassMaxDist: 22,
  throwInMaxDist: 30,  // ★ v11.36.0: Expanded from 12m to cover full pitch (VFAST fix)
  throwInAnimDur: 0.5,
  cornerAnimDur: 0.4,
  headingContestRadius: 2.5,
  headingContestDur: 0.35,
  foulChanceOnTackle: 0.18,
  foulChanceOnDribble: 0.10,
  foulPause: 1.5,
  freeKickNoIntercept: 0.8,
  wallDistance: 1.83,
  wallPlayerCount: 3,
  directFKShotRange: 7.0,
  directFKShotChance: 0.65,
};

// Role type imported from types.ts

function slotRole(slot: number): Role {
  if (slot === 0) return "GK";
  if (slot <= 4) return "DEF";
  if (slot <= 8) return "MID";
  return "FWD";
}

// ★ v8.9.0: Foot system helpers

/**
 * Calculate world-space foot positions based on player facing direction.
 * Left foot is to the left of the facing direction, right foot to the right.
 * Both feet are slightly forward of the body center.
 * 
 * KEY INVARIANT: Feet must never exceed footMaxReach from body center.
 */
function calcFootPositions(playerPos: V, face: V): { left: V; right: V } {
  const fwd = vnorm(face);
  const right = v(fwd.y, -fwd.x); // Perpendicular to facing (right side)
  
  // Left foot: forward + left offset
  const leftOffset = vadd(
    vscl(fwd, PExt.footOffsetForward),
    vscl(right, -PExt.footOffsetLateral)
  );
  // Right foot: forward + right offset
  const rightOffset = vadd(
    vscl(fwd, PExt.footOffsetForward),
    vscl(right, PExt.footOffsetLateral)
  );
  
  return {
    left: vadd(playerPos, leftOffset),
    right: vadd(playerPos, rightOffset),
  };
}

/**
 * Determine which foot to use for an action based on ball position relative to player.
 * Returns the foot closer to the ball, respecting dominant foot preference.
 * 
 * If weakFootFreq is 0, always returns dominant foot.
 * Otherwise, uses the closer foot with probability based on weakFootFreq.
 */
export function chooseFootForAction(player: Player, ballPos: V): FootSide {
  const params = player.footParams;
  
  // If weakFootFreq is 0, always use dominant foot
  if (params.weakFootFreq === 0) {
    return params.dominantFoot;
  }
  
  // Calculate distance from each foot to ball
  const distLeft = vdist(player.leftFoot.pos, ballPos);
  const distRight = vdist(player.rightFoot.pos, ballPos);
  
  // Determine which foot is closer to ball
  const closerFoot: FootSide = distLeft < distRight ? "L" : "R";
  const closerIsDominant = closerFoot === params.dominantFoot;
  
  if (closerIsDominant) {
    // Closer foot is dominant - always use it
    return params.dominantFoot;
  } else {
    // Closer foot is weak foot - use it based on weakFootFreq
    // weakFootFreq 10 = 100% chance to use weak foot when it's closer
    const useWeakChance = params.weakFootFreq / 10;
    if (Math.random() < useWeakChance) {
      return closerFoot; // Use weak foot
    } else {
      return params.dominantFoot; // Override to dominant
    }
  }
}

/**
 * Calculate accuracy modifier based on which foot is used and its distance from ball.
 * 
 * KEY INVARIANT: Accuracy decreases as foot-to-ball distance increases.
 * Dominant foot: base accuracy = 1.0
 * Weak foot: base accuracy = weakFootAccuracy / 10
 * Distance penalty: -footAccuracyDecay per meter beyond rest position
 */
export function footAccuracyModifier(player: Player, usedFoot: FootSide, ballPos: V): number {
  const params = player.footParams;
  const foot = usedFoot === "L" ? player.leftFoot : player.rightFoot;
  
  // Base accuracy: 1.0 for dominant, weakFootAccuracy/10 for weak
  let accuracy = usedFoot === params.dominantFoot ? 1.0 : params.weakFootAccuracy / 10;
  
  // Distance penalty: how far is the foot from the ball?
  const footToBall = vdist(foot.pos, ballPos);
  const restDist = Math.sqrt(
    PExt.footOffsetForward * PExt.footOffsetForward +
    PExt.footOffsetLateral * PExt.footOffsetLateral
  );
  const extraReach = Math.max(0, footToBall - restDist);
  accuracy -= extraReach * PExt.footAccuracyDecay;
  
  return Math.max(0.1, Math.min(1.0, accuracy)); // Clamp to [0.1, 1.0]
}

/**
 * Update foot positions for a player based on current pos and face.
 * Called every frame in update().
 */
export function updatePlayerFeet(player: Player, dt?: number): void {
  const feet = calcFootPositions(player.pos, player.face);
  
  // Base foot positions
  player.leftFoot.pos = feet.left;
  player.rightFoot.pos = feet.right;
  
  // ★ v8.9.1: Apply animation offsets and decay timers
  if (dt !== undefined) {
    for (const foot of [player.leftFoot, player.rightFoot]) {
      if (foot.animTimer > 0) {
        foot.animTimer -= dt;
        if (foot.animTimer <= 0) {
          // Animation finished: reset
          foot.animTimer = 0;
          foot.animOffset = v(0, 0);
          foot.animType = "none";
        } else if (foot.animType === "kick" || foot.animType === "tackle") {
          // Kick/tackle: swing out then retract (triangle wave)
          const duration = foot.animType === "kick" ? PExt.footKickSwingDuration : PExt.footTackleLungeDuration;
          const progress = 1 - (foot.animTimer / duration); // 0..1
          // Triangle: 0→1→0 over duration (peak at 0.3 for quick snap)
          const peakT = 0.3;
          const swingFactor = progress < peakT 
            ? progress / peakT 
            : 1 - (progress - peakT) / (1 - peakT);
          const maxDist = foot.animType === "kick" ? PExt.footKickSwingDist : PExt.footTackleLungeDist;
          const animDir = vlen(foot.animOffset) > 0.001 ? vnorm(foot.animOffset) : vnorm(player.face);
          foot.animOffset = vscl(animDir, maxDist * swingFactor);
        }
        // dribbleTouch animation is handled in ball-follows-owner section
      }
      // Apply animation offset to final foot position
      foot.pos = vadd(foot.pos, foot.animOffset);
    }
  }
  
  // Update offsets (for reference)
  player.leftFoot.offset = vsub(player.leftFoot.pos, player.pos);
  player.rightFoot.offset = vsub(player.rightFoot.pos, player.pos);
}

/** Create default foot params for a player */
function mkFootParams(): FootParams {
  return {
    dominantFoot: PExt.defaultDominantFoot as FootSide,
    weakFootFreq: PExt.defaultWeakFootFreq,
    weakFootAccuracy: PExt.defaultWeakFootAccuracy,
    ballControl: PExt.defaultBallControl,
  };
}

/** Create a foot at a given position */
function mkFoot(side: FootSide, playerPos: V, face: V): Foot {
  const feet = calcFootPositions(playerPos, face);
  const pos = side === "L" ? feet.left : feet.right;
  return {
    side,
    pos,
    offset: vsub(pos, playerPos),
    animOffset: v(0, 0),
    animTimer: 0,
    animType: "none" as const,
  };
}

// Formation helper: convert formation positions to V[] for a team
function formationToVecs(formId: FormationId, teamSign: -1 | 1): V[] {
  const def = FORMATIONS[formId];
  return def.positions.map(p => {
    if (teamSign === -1) return v(p.x, p.y);       // Blue: left side
    return v(-p.x, -p.y);                           // Red: mirrored
  });
}

function roleForSlot(formId: FormationId, slot: number): Role {
  return FORMATIONS[formId].roles[slot];
}

export function mkPlayers(blueFormation: FormationId = "4-4-2", redFormation: FormationId = "4-4-2"): Player[] {
  const pl: Player[] = [];
  const bluePositions = formationToVecs(blueFormation, -1);
  const redPositions = formationToVecs(redFormation, 1);
  
  for (let i = 0; i < 11; i++) {
    const home = bluePositions[i];
    const face = v(1, 0);
    pl.push({
      idx: pl.length,
      pos: { ...home },
      vel: v(0, 0),
      team: -1, isBlue: true, num: FORMATIONS[blueFormation].jerseyNumbers[i], home, face,
      act: "idle", tgt: { ...home }, dt: Math.random() * PExt.decisionInterval, isGK: i === 0, slot: i, role: roleForSlot(blueFormation, i),
      posLabel: FORMATIONS[blueFormation].posLabels[i],
      jumpY: 0,
      turnDebt: 0,
      staminaShort: 1,
      burstT: 0,
      burstCD: 0,
      leftFoot: mkFoot("L", home, face),
      rightFoot: mkFoot("R", home, face),
      footParams: mkFootParams(),
      dribbleTouchPhase: 0,
      passAndMoveTimer: 0,
      passAndMoveTarget: v(0, 0),
      wantsBall: false,
      committedRunTarget: null,
      committedRunTimer: 0,
      gkAnimState: "none",
      gkAnimTimer: 0,
      gkPunchDir: null,
    });
  }
  for (let i = 0; i < 11; i++) {
    const home = redPositions[i];
    const face = v(-1, 0);
    pl.push({
      idx: pl.length,
      pos: { ...home },
      vel: v(0, 0),
      team: 1, isBlue: false, num: FORMATIONS[redFormation].jerseyNumbers[i], home, face,
      act: "idle", tgt: { ...home }, dt: Math.random() * PExt.decisionInterval, isGK: i === 0, slot: i, role: roleForSlot(redFormation, i),
      posLabel: FORMATIONS[redFormation].posLabels[i],
      jumpY: 0,
      turnDebt: 0,
      staminaShort: 1,
      burstT: 0,
      burstCD: 0,
      leftFoot: mkFoot("L", home, face),
      rightFoot: mkFoot("R", home, face),
      footParams: mkFootParams(),
      dribbleTouchPhase: 0,
      passAndMoveTimer: 0,
      passAndMoveTarget: v(0, 0),
      wantsBall: false,
      committedRunTarget: null,
      committedRunTimer: 0,
      gkAnimState: "none",
      gkAnimTimer: 0,
      gkPunchDir: null,
    });
  }
  // v9.5.0: Configure #10 players as ambidextrous (both feet equally skilled)
  for (const p of pl) {
    if (["LB","LWB","LM","LW","LCB"].includes(p.posLabel)) p.footParams.dominantFoot = "L";
    if (p.num === 10) {
      p.footParams.weakFootFreq = 8;      // 80% chance to use weak foot when it's closer
      p.footParams.weakFootAccuracy = 8;  // 80% accuracy with weak foot
    }
  }
  
  return pl;
}

/** ★ v10.1.0: Card data for custom team building */
export function moveRating(name:string,dribble:number,pass:number){
  if(/Cherki|Neymar|Ronaldinho|Quaresma|Di María|Di Maria/i.test(name))return 5;
  const technique=.76*dribble+.24*pass;
  return technique>=88?4:technique>=78?3:technique>=65?2:1;
}

export interface CardPlayerData {
  skillMoves?:number;
  name: string;
  nameEn: string;
  overall: number;
  rarity: string;
  stats: { speed: number; shoot: number; pass: number; dribble: number; defense: number; physical: number };
  position: string;
  foot?: string; // "left" | "right" | "both"
  jerseyNum?: number;
}

/** ★ v10.1.0: Create players from gacha card data */
export function mkCustomPlayers(
  blueFormation: FormationId,
  redFormation: FormationId,
  blueCards: (CardPlayerData | null)[],
  redCards: (CardPlayerData | null)[]
): Player[] {
  const pl: Player[] = [];
  const bluePositions = formationToVecs(blueFormation, -1);
  const redPositions = formationToVecs(redFormation, 1);

  // Helper: map card stats to engine parameters
  // ★ v10.2.0: Deep stat reflection - card stats affect all engine parameters
  function applyCardStats(p: Player, card: CardPlayerData) {
    p.skillMoves=clamp(Math.round(card.skillMoves??moveRating(card.nameEn,card.stats.dribble,card.stats.pass)),1,5);
    if(card.foot==="right")p.footParams.dominantFoot="R";
    p.cardName = card.name;
    p.cardNameEn = card.nameEn;
    p.cardOverall = card.overall;
    p.cardRarity = card.rarity;
    if (card.jerseyNum) p.num = card.jerseyNum;

    p.profile=playerProfile(card);
    const {foot,use,accuracy}=p.profile.feet;
    Object.assign(p.footParams,{dominantFoot:foot,weakFootFreq:use/10,weakFootAccuracy:accuracy/10});

    // Ball control from dribble stat (1-10 scale, base 5)
    p.footParams.ballControl = Math.round(card.stats.dribble / 10);

    // ★ v10.2.0: Compute per-player stat modifiers
    // Stats are 1-99 scale. We map to multipliers around 1.0.
    // Base reference: stat=75 → multiplier=1.0
    // stat=50 → ~0.85, stat=99 → ~1.20
    const norm = (stat: number, low = 0.80, high = 1.25) => {
      const t = Math.max(0, Math.min(1, (stat - 40) / 60)); // 40-100 → 0-1
      return low + t * (high - low);
    };
    const s = card.stats;
    p.cardMods = {
      moveSpeed: norm(s.speed, 0.82, 1.22),
      dribbleSpeed: norm((s.speed + s.dribble) / 2, 0.82, 1.20),
      passAccuracy: norm(s.pass, 0.85, 1.12),
      shotAccuracy: norm(s.shoot, 0.80, 1.30),
      shotSpeed: norm((s.shoot + s.physical) / 2, 0.85, 1.20),
      passSpeed: norm(s.pass, 0.90, 1.15),
      interceptRadius: norm(s.defense, 0.80, 1.30),
      gkSaveBase: p.isGK ? norm((s.defense + s.physical) / 2, 0.85, 1.25) : 1.0,
      // ★ v11.25.0: GK distribution parameters
      gkDecision: p.isGK ? norm((s.defense + s.pass) / 2, 0.80, 1.20) : 1.0,      // Situational awareness: how quickly GK reads the game
      gkDistribution: p.isGK ? norm((s.pass + s.shoot) / 2, 0.80, 1.20) : 1.0,   // Distribution quality: accuracy/range of throws & kicks
      staminaDrain: norm(s.physical, 1.25, 0.75), // Higher physical = less drain (inverted)
      burstCooldown: norm(s.speed, 1.20, 0.70),   // Higher speed = shorter cooldown (inverted)
      // ★ v11.4.0: Curve parameters - based on pass/shoot stats
      curvePower: norm((s.pass + s.shoot) / 2, 0.65, 1.45),    // How much spin is applied
      curveAccuracy: norm(s.pass, 0.70, 1.30),                   // How controlled the curve is
      // ★ v11.15.0: Technique - short pass curve/placement (based on dribble + pass)
      technique: norm((s.dribble + s.pass) / 2, 0.60, 1.50),   // High = curved short passes to teammate's feet
    };
  }

  for (let i = 0; i < 11; i++) {
    const home = bluePositions[i];
    const face = v(1, 0);
    const p: Player = {
      idx: pl.length,
      pos: { ...home },
      vel: v(0, 0),
      team: -1, isBlue: true, num: FORMATIONS[blueFormation].jerseyNumbers[i], home, face,
      act: "idle", tgt: { ...home }, dt: Math.random() * PExt.decisionInterval, isGK: i === 0, slot: i, role: roleForSlot(blueFormation, i),
      posLabel: FORMATIONS[blueFormation].posLabels[i],
      jumpY: 0,
      turnDebt: 0,
      staminaShort: 1,
      burstT: 0,
      burstCD: 0,
      leftFoot: mkFoot("L", home, face),
      rightFoot: mkFoot("R", home, face),
      footParams: mkFootParams(),
      dribbleTouchPhase: 0,
      passAndMoveTimer: 0,
      passAndMoveTarget: v(0, 0),
      wantsBall: false,
      committedRunTarget: null,
      committedRunTimer: 0,
      gkAnimState: "none",
      gkAnimTimer: 0,
      gkPunchDir: null,
    };
    if (blueCards[i]) applyCardStats(p, blueCards[i]!);
    pl.push(p);
  }
  for (let i = 0; i < 11; i++) {
    const home = redPositions[i];
    const face = v(-1, 0);
    const p: Player = {
      idx: pl.length,
      pos: { ...home },
      vel: v(0, 0),
      team: 1, isBlue: false, num: FORMATIONS[redFormation].jerseyNumbers[i], home, face,
      act: "idle", tgt: { ...home }, dt: Math.random() * PExt.decisionInterval, isGK: i === 0, slot: i, role: roleForSlot(redFormation, i),
      posLabel: FORMATIONS[redFormation].posLabels[i],
      jumpY: 0,
      turnDebt: 0,
      staminaShort: 1,
      burstT: 0,
      burstCD: 0,
      leftFoot: mkFoot("L", home, face),
      rightFoot: mkFoot("R", home, face),
      footParams: mkFootParams(),
      dribbleTouchPhase: 0,
      passAndMoveTimer: 0,
      passAndMoveTarget: v(0, 0),
      wantsBall: false,
      committedRunTarget: null,
      committedRunTimer: 0,
      gkAnimState: "none",
      gkAnimTimer: 0,
      gkPunchDir: null,
    };
    if (redCards[i]) applyCardStats(p, redCards[i]!);
    pl.push(p);
  }
  return pl;
}

/** ★ v10.1.0: Create state with custom team lineups from gacha cards */
export function mkCustomState(
  blueFormation: FormationId,
  redFormation: FormationId,
  blueCards: (CardPlayerData | null)[],
  redCards: (CardPlayerData | null)[]
): State {
  const st = mkState(blueFormation, redFormation);
  st.pl = mkCustomPlayers(blueFormation, redFormation, blueCards, redCards);
  return st;
}

export function mkState(blueFormation: FormationId = "4-4-2", redFormation: FormationId = "4-4-2"): State {
  return {
    pl: mkPlayers(blueFormation, redFormation),
    ball: { pos: v(0, 0), vel: v(0, 0), owner: null, free: true, shot: false, dead: 0, cooldown: 0, lob: 0, lastTouchTeam: 0, holdT: 0, holdAX0: 0, holdT0: 0, phaseBBlockedPassStreak: 0, kickSeq: 0, kickKind: null, kickTeam: 0, intendedReceiverIdx: null, kickActive: false, prevPos: v(0, 0), lastKickTime: 0, lastKickerIdx: -1, lastPasserIdx: -1, z: 0, vz: 0, spinX: 0, spinY: 0, spinDecay: 3.0, kickFoot: null, kickStyle: null, recentBounceT: Infinity, gkPunchedT: 0, shotOriginDist: 0, freezeT: 0 },
    sL: 0, sR: 0, scoreBlue: 0, scoreRed: 0,
    time: 0, matchClock: 0, half: 1, halftimeShow: false, halftimeDone: false,
    matchPhase: "kickoff" as const,
    over: false, paused: false, pauseT: 0, koSide: Math.random() < 0.5 ? -1 : 1,  // Randomize initial kickoff
    kickoffReady: true, kickoffCountdown: 1.5,  // 1.5s countdown before kickoff is taken
    trail: null, flash: 0, flashTxt: "", restartT: 0,
    speed: "REAL",
    setPiece: null,
    setPieceRestart: null,
    stats: { 
      ownGoals: 0, 
      throwIns: 0, 
      throwInsFromPassMiss: 0, 
      corners: 0,
      turnoverPressHits: { blue: 0, red: 0 },
      attPossStreakFrames: { blue: 0, red: 0 },
      attPossStreakCount: { blue: 0, red: 0 },
      phaseBEligibleFrames: { blue: 0, red: 0 },
      phaseBShots: { blue: 0, red: 0 },
      phaseBBlockedPassCount: { blue: 0, red: 0 },
      forcedShotsFromBlocked: { blue: 0, red: 0 },
      // v8.8.2: Comprehensive statistics
      passAttempts: { blue: 0, red: 0 },
      passSuccess: { blue: 0, red: 0 },
      passToIntended: { blue: 0, red: 0 },
      passRecovered: { blue: 0, red: 0 },
      longPassAttempts: { blue: 0, red: 0 },
      longPassSuccess: { blue: 0, red: 0 },
      dribbleAttempts: { blue: 0, red: 0 },
      dribbleSuccess: { blue: 0, red: 0 },
      shotsTotal: { blue: 0, red: 0 },
      shotsOnTarget: { blue: 0, red: 0 },
      interceptions: { blue: 0, red: 0 },
      tackles: { blue: 0, red: 0 },
      tackleSuccess: { blue: 0, red: 0 },
      gkSaveAttempts: { blue: 0, red: 0 },
      gkSaves: { blue: 0, red: 0 },
      possessionFrames: { blue: 0, red: 0 },
      // ★ v10.2.0: Per-player stats
      playerStats: Array.from({ length: 22 }, (_, i) => ({
        playerIdx: i, goals: 0, assists: 0, shots: 0, shotsOnTarget: 0,
        passes: 0, passSuccess: 0, dribbles: 0, dribbleSuccess: 0,
        tackles: 0, tackleSuccess: 0, interceptions: 0, saves: 0,
        // ★ v10.4.0: Progressive pass tracking
        progPasses: 0, progPassSuccess: 0, longPasses: 0, longPassSuccess: 0,
        keyPasses: 0, chancesCreated: 0,
      })),
    },
    atkLevelBlue: 5,
    atkLevelRed: 5,
    turnoverT: 0,  // v8.7.4: Counter-press timer
    turnoverTeam: 0,  // v8.7.4: Team that lost possession
    stackDetection: {
      lastBallPos: v(0, 0),
      stableTime: 0,
      isStacked: false
    },
    // ★ v9.7.0: Ball trail dots
    ballTrail: [],
    // ★ v9.9.0: Action log
    actionLog: [],
    // ★ v10.3.0: Complete log for headless mode
    fullLog: [],
    possessionPush: { team: 0, duration: 0, pushLevel: 0 },
    screenEffect: { type: "none", timer: 0, text: "", playerNum: 0, team: 0 },
    // ★ v10.3.0: Heatmap data
    heatmaps: [],  // Will be initialized after players are created
    heatmapSampleCounter: 0,
    // ★ v11.0.0: Goal replay system
    goalReplays: [],
    replayBuffer: [],
    replayFrameCounter: 0,
    replayWallTimeAccum: 0,  // ★ v11.7.0: Wall-clock accumulator for speed-independent capture
    aiDecisionDt: 0,  // ★ v11.19.0: Physics dt at time of AI decision call
  };
}

export function getAtkLevel(st: State, team: number): number {
  return 5; // Default attack level
}

export function atkFactor(st: State, team: number): number {
  return 0.5 + getAtkLevel(st, team) * 0.05;
}

function afterGoal(st:State,conceding:number){
  st.setPieceRestart=null;
  st.whistle=undefined;
  st.paused=false;
  st.kickoffReady=false;
  st.koSide=conceding;
  st.goalHold=2;
}

// Sweep the ball against both posts and the bar before deciding goal or out.
// The inside faces are 3.66 m from centre and 2.44 m above the turf.
function hitFrame(b:Ball,z0:number){
  const side=Math.sign(b.pos.x),x0=side*b.prevPos.x-P.pitchHalfW;
  const dx=side*(b.pos.x-b.prevPos.x), r=BALL_R+.06;
  if(dx<=0||x0>0||x0+dx < -r)return;
  const dy=b.pos.y-b.prevPos.y,dz=b.z-z0;
  let first=2,nx=0,ny=0,nz=0;
  for(const post of [-1,1,0]){
    const a=post?b.prevPos.y-post*(P.goalHalfH+.06):z0+BALL_R-(BAR+.06);
    const d=post?dy:dz, A=dx*dx+d*d,B=x0*dx+a*d,C=x0*x0+a*a-r*r;
    const disc=B*B-A*C;
    if(disc<=0||B>=0)continue;
    const t=Math.max(0,(-B-Math.sqrt(disc))/A);
    if(t>1||t>=first)continue;
    if(post?z0+BALL_R+t*dz>BAR+.06:Math.abs(b.prevPos.y+t*dy)>P.goalHalfH+.06)continue;
    first=t;
    const length=Math.hypot(x0+t*dx,a+t*d)||1;
    nx=side*(x0+t*dx)/length;
    ny=post?(a+t*d)/length:0;nz=post?0:(a+t*d)/length;
  }
  if(first>1)return;
  const impulse=1.68*Math.min(0,b.vel.x*nx+b.vel.y*ny+b.vz*nz);
  b.pos=vlerp(b.prevPos,b.pos,first);
  b.z=Math.max(0,z0+first*dz);
  b.vel=v(b.vel.x-impulse*nx,b.vel.y-impulse*ny);
  b.vz-=impulse*nz;
}

export function checkGoal(pos: V,z=0): number {
  if(Math.abs(pos.y)+BALL_R>P.goalHalfH || z+2*BALL_R>BAR)return 0;
  return Math.abs(pos.x)>=P.pitchHalfW+BALL_R?Math.sign(pos.x):0;
}

export function give(ball: Ball, idx: number, pl: Player[], st: State, reason: "intercept" | "pickup" | "gkCatch" | "rebound" | "setpiece" | "receive" = "pickup") {
  // v8.7.4: Detect turnover and activate counter-press
  const prevOwnerTeam = ball.lastTouchTeam;
  const newOwnerTeam = pl[idx].team;
  
  // v8.8.4: Auto-infer reason from recent kick context
  let inferredReason = reason;
  const recentKick = pitchAge(st) < 2.0;
  const isPassLike = ball.kickKind === "PASS" || ball.kickKind === "LONG";
  
  if (recentKick && isPassLike && ball.kickTeam !== 0) {
    inferredReason = (newOwnerTeam === ball.kickTeam) ? "receive" : "intercept";
  }
  
  // v8.8.5: Kick event tracking - settle kick result ONCE
  if (ball.kickActive) {
    const team = ball.kickTeam === -1 ? 'blue' : 'red';
    
    // Exclude setpiece/gkCatch from pass statistics
    const countable = (inferredReason !== "setpiece" && inferredReason !== "gkCatch");
    
    if (countable && (ball.kickKind === "PASS" || ball.kickKind === "LONG")) {
      const sameTeam = (newOwnerTeam === ball.kickTeam);
      if(sameTeam&&ball.progressive&&st.stats.playerStats[ball.lastKickerIdx])
        st.stats.playerStats[ball.lastKickerIdx].progPassSuccess++;
      const toIntended = (idx === ball.intendedReceiverIdx);
      
      if (ball.kickKind === "PASS") {
        if (sameTeam) {
          st.stats.passSuccess[team]++;
          // ★ v10.2.0: Per-player pass success
          if (ball.lastKickerIdx >= 0 && st.stats.playerStats[ball.lastKickerIdx]) {
            st.stats.playerStats[ball.lastKickerIdx].passSuccess++;

          }
          if (toIntended) {
            st.stats.passToIntended[team]++;
          } else {
            st.stats.passRecovered[team]++;
          }
        }
        // Attempt already counted in doPassTo
      } else if (ball.kickKind === "LONG") {
        if (sameTeam) {
          st.stats.longPassSuccess[team]++;
          // ★ v10.4.0: Per-player long pass success
          if (ball.lastKickerIdx >= 0 && st.stats.playerStats[ball.lastKickerIdx]) {
            st.stats.playerStats[ball.lastKickerIdx].passSuccess++;
            st.stats.playerStats[ball.lastKickerIdx].longPassSuccess++;
            (ball as any)._longPasserIdx = undefined;
          }
        }
        // Attempt already counted in doLongPassTo
      }
    }
    
    ball.kickActive = false; // Kick settled
  }
  
  // v8.8.4: Track interceptions based on inferred reason
  if (inferredReason === "intercept" && prevOwnerTeam !== 0 && prevOwnerTeam !== newOwnerTeam) {
    const newTeam = newOwnerTeam === -1 ? 'blue' : 'red';
    st.stats.interceptions[newTeam]++;

    // ★ v10.2.0: Per-player intercept tracking
    if (st.stats.playerStats[idx]) st.stats.playerStats[idx].interceptions++;
    // ★ v9.9.0: Log intercept
    logIntercept(st, pl[idx]);
  }
  
  // Track successful counter-press recovery BEFORE updating turnover state
  if (st.turnoverT > 0 && prevOwnerTeam !== 0 && prevOwnerTeam !== newOwnerTeam) {
    // Ball changed hands during counter-press window
    // Check if the team that lost possession (turnoverTeam) is winning it back
    if (st.turnoverTeam === newOwnerTeam) {
      // Counter-press success! The team that lost possession won it back
      if (newOwnerTeam === -1) {
        st.stats.turnoverPressHits.blue++;
      } else {
        st.stats.turnoverPressHits.red++;
      }
    }
  }
  
  if (prevOwnerTeam !== 0 && prevOwnerTeam !== newOwnerTeam) {
    // Turnover detected - activate counter-press for losing team
    st.turnoverT = 1.2;  // 1.2s counter-press window
    st.turnoverTeam = prevOwnerTeam;  // Team that lost possession
  }
  
  const touchHeight=ball.z;
  grounded(ball);
  if(reason==="pickup"&&touchHeight>0)ball.z=touchHeight;
  ball.intendedReceiverIdx=null;
  if(ball.owner!==null && pl[ball.owner].motion?.attack)pl[ball.owner].motion=undefined;
  pl[idx].reception=undefined;
  pl[idx].breakout=undefined;pl[idx].passAndMoveTimer=0;
  ball.rollTime=0;
  ball.owner = idx; ball.free = false; ball.shot = false;
  // Preserve the actual first touch, then settle toward a foot over several ticks.
  if(reason==="setpiece" || vdist(ball.pos,pl[idx].pos)>1.6)ball.pos={...pl[idx].pos};
  ball.vel=v(0,0);
  pl[idx].dribbleTouchPhase=-Math.PI/2;
  ball.lastTouchTeam = pl[idx].team;
  ball.holdT = 0;  // v8.7.1: Reset hold timer when new owner acquired
  // v8.7.4: Record ax and time for progress check
  const ax = ball.pos.x * (-pl[idx].team);
  ball.holdAX0 = ax;
  ball.holdT0 = st.time;
  
  // v8.8.3: Deactivate kick tracking when possession is established
  if (reason === "setpiece" || reason === "gkCatch") {
    ball.kickActive = false;
  }
}

// EURO 2012 pass study (Mitschke & Milani, doi:10.1260/1747-9541.9.5.1019).
// Bias the three main surfaces by range. Rare moves are contextual game tuning.
export function chooseTechnique(st:State,p:Player,target:V,shot:boolean,loft:boolean,roll:number):NonNullable<Ball["kickStyle"]>{
  const dir=vnorm(vsub(target,p.pos)),length=vdist(p.pos,target);
  const skill=p.skillMoves??2, sign=p.footParams.dominantFoot==="R"?1:-1;
  const angle=-sign*vdot(vperp(p.face),dir);
  const progress=-p.team*p.pos.x;
  const pressure=st.pl.some(q=>q.team!==p.team&&participates(st,q)&&vdist(q.pos,p.pos)<1.85);
  const wide=Math.abs(p.pos.y)>15, cutback=wide&&Math.abs(target.y)+7<Math.abs(p.pos.y);
  const attack=!p.isGK&&p.role!=="DEF"&&progress>5&&!st.setPieceRestart&&st.ball.owner===p.idx;
  const special=p.profile?.kick;
  if(attack&&skill>=4){
    const wrongSide=-sign*vdot(vperp(p.face),vsub(st.ball.pos,p.pos))<-.035;
    if(skill===5&&cutback&&progress>24&&wrongSide&&angle<-.32&&!pressure&&
       vlen(p.vel)<5.5&&length<30&&st.ball.holdT>.38&&roll<(special?Math.max(0,special.rabona-84)*.012:.16))return "rabona";
    if(pressure&&length<11&&(!wide||shot)&&vdot(dir,p.face)>.58&&roll<(special?Math.max(0,special.toe-64)*.009:skill===5?.26:.12))return "toe";
    if(length>5&&length<32&&angle>.22&&vdot(dir,p.face)>-.12&&roll<(special?Math.max(0,special.outside-66)*.011:skill===5?.37:.18))return "outside";
  }
  if(shot)return length<14&&roll<.42?"inside":roll>.85?"inner":"instep";
  if(loft)return roll<.58?"inner":"instep";
  if(length>17)return roll<.55?"inside":roll<.835?"inner":"instep";
  return roll<.90?"inside":roll<.975?"inner":"instep";
}

export function kick(st: State, kickerIdx: number, spd: number, shot: boolean, tgt: V, isLong: boolean = false, customErr?: number, header=false) {
  const b = st.ball;
  const contactZ=b.z;
  const kicker = st.pl[kickerIdx];
  if(kicker.motion?.attack)kicker.motion=undefined;
  const handRelease=kicker.isGK&&b.owner===kickerIdx&&b.z>.65;
  if (kicker.isGK) {
    kicker.gkAnimState="none"; kicker.gkAnimTimer=0;
    b.gkPunchedT=0;
  }
  if (b.owner !== null) b.lastTouchTeam = st.pl[b.owner].team;
  
  // ★ v8.9.0: Choose which foot to use and apply accuracy modifier
  const style=header?"header":chooseTechnique(st,kicker,tgt,shot,isLong,Math.random());
  const usedFoot = header||style==="rabona"||style==="outside"?kicker.footParams.dominantFoot:chooseFootForAction(kicker,b.pos);
  const footMod = footAccuracyModifier(kicker, usedFoot, b.pos);
  
  // ★ v7.2: Unified error handling with GK-specific safety
  // v8.9.0: Error range is scaled by foot accuracy (worse foot = more error)
  let finalTarget = { ...tgt };
  // ★ v10.2.0: Apply per-player accuracy modifiers
  const pShotAcc = PExt.shotAccuracy * (kicker.cardMods?.shotAccuracy ?? 1.0);
  const pPassAcc = PExt.passAccuracy * (kicker.cardMods?.passAccuracy ?? 1.0);
  const pLongAcc = PExt.longPassAccuracy * (kicker.cardMods?.passAccuracy ?? 1.0);
  // ★ v10.7.0: Distance-based shot accuracy decay for long-range shots
  let shotDistPenalty = 0;
  if (shot) {
    const distToGoal = vdist(kicker.pos, v(-kicker.team * PExt.pitchHalfW, 0));
    // Beyond 20m, accuracy degrades progressively
    if (distToGoal > 20) {
      shotDistPenalty = (distToGoal - 20) * 0.15; // Extra error per meter beyond 20m
    }
  }
  // ★ v11.32.0: Reduced shot error multiplier from 8.0 to 2.0 for realistic accuracy
  // Previous: (1-0.58)*8.0 = 3.36m error was too large, causing most shots to miss
  // New: (1-0.58)*2.0 = 0.84m error is more realistic for a player in the penalty area
  let baseErrRange = customErr !== undefined ? customErr : 
                 (shot ? (1 - Math.min(pShotAcc, 0.95)) * 2.0 + shotDistPenalty :
                  isLong ? (1 - Math.min(pLongAcc, 0.95)) * 1.5 : 
                  (1 - Math.min(pPassAcc, 0.99)) * 1.5);
  // Apply foot accuracy: footMod=1.0 means no extra error, footMod=0.5 means 2x error
  // ★ v11.32.1: For shots, errRange=0 (accuracy controlled by pSA in decideHasBall)
  // For passes, apply foot accuracy penalty
  let errRange = header ? baseErrRange : shot ?
    (usedFoot===kicker.footParams.dominantFoot?0:(1-footMod)*Math.min(4,vdist(kicker.pos,tgt)*.16)):
    baseErrRange / Math.max(0.1, footMod);
  
  if (!shot && kicker) {
    // Improvement 1: Detect back/lateral passes (gp <= 0)
    const isForward = (tgt.x - kicker.pos.x) * -kicker.team > 0.5;
    
    if (!isForward) {
      // Back/lateral passes are extremely safe (95% error reduction)
      errRange *= 0.05;
    }
    
    // Improvement 2: GK-specific own goal prevention
    const ownGoalX = kicker.team * PExt.pitchHalfW;
    const ownGoalY = 0;
    const distToOwnGoal = Math.sqrt(Math.pow(tgt.x - ownGoalX, 2) + Math.pow(tgt.y - ownGoalY, 2));
    
    // Check if target is GK (within 2.0 units of own goal)
    const targetIsGK = distToOwnGoal < 2.0;
    
    if (targetIsGK) {
      // CRITICAL: Force GK pass target outside goal posts
      errRange = 0; // Zero error
      
      // Move target to safe zone (outside goal posts)
      const safeOffsetY = PExt.goalHalfH + 1.0; // 1.0 unit outside posts
      if (Math.abs(finalTarget.y) < safeOffsetY) {
        // Choose side based on current Y or default to positive
        finalTarget.y = (finalTarget.y >= 0 ? 1 : -1) * safeOffsetY;
      }
      // Ensure X is slightly in front of goal line
      const safeOffsetX = 0.5;
      if (Math.abs(finalTarget.x - ownGoalX) < safeOffsetX) {
        finalTarget.x = ownGoalX - kicker.team * safeOffsetX;
      }
    }
  }
  
  // Apply error to final target
  // ★ v11.32.1: For shots, only apply Y-axis error (X-axis error amplifies angle deviation)
  // For passes/long passes, apply both X and Y error as before
  const err = shot
    ? v(0, rng(-errRange, errRange))  // Shot: Y-axis only to avoid angle amplification
    : v(rng(-errRange, errRange), rng(-errRange, errRange));  // Pass: both axes
  finalTarget = vadd(finalTarget, err);
  
  // v8.2 Fix: Calculate direction from kicker position (not ball position)
  const dir = vnorm(vsub(finalTarget, header?b.pos:kicker.pos));
  
  // ★ v8.9.0: Reset ball position to the actual foot that kicked it
  const contact = calcFootPositions(kicker.pos, dir);
  const leftContact=style==="rabona"?usedFoot==="R":usedFoot==="L";
  const strikePoint=vadd(leftContact?contact.left:contact.right,vscl(dir,style==="rabona"?-.08:.15));
  if(!header)b.pos = b.owner===kickerIdx ? vmove(b.pos,strikePoint,.28) : strikePoint;
  
  st.trail = { start: kicker.pos, end: finalTarget, shot, longPass: isLong, t: PExt.trailDuration };
  
  // Track kick type for statistics
  b.lastKickTeam = kicker.team;
  b.lastTouchTeam = kicker.team; // Ensure lastTouchTeam is set on every kick
  if (shot) b.lastKickType = "SHOT";
  else if (isLong) b.lastKickType = "LONG";
  else b.lastKickType = "PASS";
  
  // v8.8.3: Kick event tracking for accurate statistics
  b.rollTime=0;
  b.throughBall=false;
  b.progressive=!shot&&progressive(kicker.pos,finalTarget,kicker.team);
  if(b.progressive&&st.stats.playerStats[kickerIdx])st.stats.playerStats[kickerIdx].progPasses++;
  b.kickSeq++;
  b.kickKind = shot ? "SHOT" : isLong ? "LONG" : "PASS";
  b.kickTeam = kicker.team;
  // v9.2.0: intendedReceiverIdx is set by doPassTo/doLongPassTo BEFORE kick()
  // ★ v9.8.0: Fallback excludes the kicker to prevent self-pass tracking
  if (b.intendedReceiverIdx === null || b.intendedReceiverIdx === undefined) {
    b.intendedReceiverIdx = tgt ? nearestEx(st, finalTarget, kicker.team, kickerIdx) : null;
  }
  b.kickActive = true;
  b.lastKickTime = st.time;
  b.lastKickerIdx = kickerIdx;
  
  b.owner = null; b.free = true; b.shot = shot;
  // ★ v10.2.0: Apply per-player speed modifiers
  const spdMod = shot ? (kicker.cardMods?.shotSpeed ?? 1.0) : (kicker.cardMods?.passSpeed ?? 1.0);
  // ★ v10.7.0: Distance-based shot speed scaling - ensure shots reach the goal
  let finalSpd = header?spd:spd*spdMod;
  if (shot) {
    const distToGoal = vdist(kicker.pos, v(-kicker.team * PExt.pitchHalfW, 0));
    // For long-range shots (>20m), boost speed so ball reaches goal
    const minSpeedToReach = distToGoal * 0.9;
    if (finalSpd < minSpeedToReach) {
      finalSpd = Math.min(minSpeedToReach, 35.0); // Cap at 35 m/s (powerful shot)
    }
  }
  // ★ v11.29.0: Run-up momentum bonus - same-direction dribble boosts shot power
  // Real soccer: running toward goal while shooting adds momentum to the ball
  const kickerSpd = vlen(kicker.vel);
  if (!header && shot && kickerSpd > 0.5) {
    const shotDir = vnorm(vsub(finalTarget, kicker.pos));
    const runDot = vdot(vnorm(kicker.vel), shotDir); // -1..1: 1=full run-up, -1=against
    if (runDot > 0.3) {
      // Running in shot direction: up to +25% power
      const runBonus = runDot * 0.25 * Math.min(kickerSpd / PExt.moveSpeed, 1.0);
      finalSpd = Math.min(finalSpd * (1.0 + runBonus), 38.0);
    } else if (runDot < -0.2) {
      // Running against shot direction (turning shot): up to -20% power
      finalSpd = finalSpd * (1.0 + runDot * 0.20);
    }
  }
  // Store run-up factor for DF block reaction (1.0=full run-up, 0=static)
  const runupFactor = shot ? Math.max(0, vdot(vlen(kicker.vel) > 0.5 ? vnorm(kicker.vel) : v(0,0), vnorm(vsub(finalTarget, kicker.pos)))) : 0;
  (kicker as any)._lastShotRunup = runupFactor;
  (kicker as any)._lastShotSpd = shot ? finalSpd : 0;
  b.vel = vscl(dir, finalSpd); b.dead = 0;
  b.lob = isLong ? 1.0 : 0;
  // v9.2.0: Add cooldown after kick to prevent kicker from immediately re-intercepting
  b.cooldown = 0.15;  // 150ms cooldown before anyone can pick up the ball
  
  // ★ v9.4.0: Spin physics - determine kick style and apply spin
  b.kickFoot = usedFoot;
  b.kickStyle=style;
  if(style==="toe")b.vel=vscl(b.vel,1.05);
  if(style==="rabona")b.vel=vscl(b.vel,.92);

  // ★ v11.4.0: Calculate side spin based on foot, kick style, and player curve ability
  // Right foot inside kick: ball curves left (spinX < 0)
  // Right foot outside kick: ball curves right (spinX > 0)
  // Left foot inside kick: ball curves right (spinX > 0)
  // Left foot outside kick: ball curves left (spinX < 0)
  const footSign = usedFoot === "R" ? 1 : -1;
  const styleSign=style==="inside"?-.65:style==="inner"?-1.1:style==="outside"?1.15:style==="rabona"?-.9:0;
  // ★ v11.4.0: Per-player curve power multiplier
  const pCurvePower = kicker.cardMods?.curvePower ?? 1.0;
  const pCurveAccuracy = kicker.cardMods?.curveAccuracy ?? 1.0;
  // Base spin intensity: shots and long passes get more spin
  // Increased from previous values for more visible curve effect
  // ★ v11.15.0: technique boosts short pass spin (high technique = curved passes to feet)
  const pTechnique = kicker.cardMods?.technique ?? 1.0;
  const shortPassSpinBoost = !shot && !isLong ? pTechnique : 1.0;
  const spinIntensity = shot ? 3.5 : isLong ? 3.0 : 1.2 * shortPassSpinBoost;
  // Apply curve power: higher stat = more spin
  // Random component: curveAccuracy controls how consistent the spin is
  const spinRandRange = isLong ? 1.2 : 0.8;
  const spinBase = spinIntensity * pCurvePower;
  b.spinX = footSign * styleSign * spinBase * (0.5 + Math.random() * spinRandRange);
  // curveAccuracy: high accuracy = spin stays close to intended, low = wild variation
  const accuracyNoise = (1.0 - pCurveAccuracy) * spinBase * rng(-0.5, 0.5);
  b.spinX += accuracyNoise;
  
  // Backspin/topspin: lofted passes get backspin, ground passes get slight topspin
  if (isLong) {
    b.spinY = -(1.5 + Math.random() * 1.5); // Backspin on lofted balls (stronger)
  } else if (shot) {
    b.spinY = 0.5 + Math.random() * 1.5; // Topspin on shots (dips more)
  } else {
    b.spinY = Math.random() * 0.4; // Minimal spin on ground passes
  }
  // ★ v11.4.0: Spin decay - slower decay for more visible curve effect
  b.spinDecay = isLong ? 1.5 : shot ? 2.0 : 3.0;
  
  // Z-axis: lob/long passes go up, ground passes stay low
  if (isLong) {
    const dist = vdist(kicker.pos, finalTarget);
    // Height proportional to distance: ~3-6m peak for 25-60m passes
    b.vz = Math.min(8.0, dist * 0.12 + 1.5);
    b.z = 0.3; // Initial lift
  } else if (shot) {
    // Shots can be low or rising
    b.vz = Math.random() < 0.3 ? (1.0 + Math.random() * 2.0) : 0; // 30% chance of rising shot
    b.z = 0;
  } else {
    // Ground passes
    b.vz = 0;
    b.z = 0;
  }
  
  if(handRelease && !isLong && !shot){
    b.pos=vadd(kicker.pos,vscl(dir,.44)); b.z=.78;b.vz=.6;
    b.spinX=b.spinY=0;
  }
  if(header){
    b.z=contactZ;
    const travel=vdist(b.pos,finalTarget)/finalSpd;
    b.vz=shot?clamp((1-contactZ)/Math.max(.1,travel)+4.905*travel,-3,4):3;
    b.spinX=b.spinY=0;
    b.kickFoot=null;
  }
  // v8.8.2: Track shot statistics
  if (shot) {
    const team = kicker.team === -1 ? 'blue' : 'red';
    st.stats.shotsTotal[team]++;
    // ★ v10.2.0: Per-player shot tracking
    if (st.stats.playerStats[kicker.idx]) st.stats.playerStats[kicker.idx].shots++;
    // ★ v9.9.0: Log shot
    const shotDist = vdist(kicker.pos, v(-kicker.team * PExt.pitchHalfW, 0));
    logShot(st, kicker, shotDist);
    // ★ v11.33.0: Record shot origin distance for GK save radius calculation
    b.shotOriginDist = shotDist;
    
    // v8.8.3: Check if shot is on target using goalline intersection
    const goalX = -kicker.team * PExt.pitchHalfW;
    const isTowardsGoal = (finalTarget.x - kicker.pos.x) * -kicker.team > 0;
    
    if (isTowardsGoal) {
      // Calculate where shot trajectory crosses goalline
      // Line from kicker.pos to finalTarget, find y when x = goalX
      const dx = finalTarget.x - kicker.pos.x;
      const dy = finalTarget.y - kicker.pos.y;
      
      if (Math.abs(dx) > 0.01) {
        // t = (goalX - kicker.pos.x) / dx
        const t = (goalX - kicker.pos.x) / dx;
        const y_at_goalline = kicker.pos.y + t * dy;
        
        // On target if intersection is within goal posts
        if (Math.abs(y_at_goalline) <= PExt.goalHalfH) {
          st.stats.shotsOnTarget[team]++;
          // ★ v10.2.0: Per-player on-target shot
          if (st.stats.playerStats[kicker.idx]) st.stats.playerStats[kicker.idx].shotsOnTarget++;
        }
      }
    }
  }
  
  // Update kicker's face direction
  kicker.face = dir;
  
  if(header){kicker.noddedAt=st.time;kicker.strike=undefined;return}
  // ★ v8.9.1: Trigger kick swing animation on the kicking foot
  // ★ v11.29.0: Strong shots (run-up + high speed) get larger, longer swing animation
  const kickFoot = usedFoot === "L" ? kicker.leftFoot : kicker.rightFoot;
  const shotPower = shot ? Math.min(finalSpd / 30.0, 1.0) : 0.3; // 0..1 power scale
  kicker.strike = handRelease && !isLong ? undefined : {time: st.time, direction: {...dir}, foot: usedFoot,
    power: shot ? shotPower : isLong ? .65 : .3, style, inside: style === "inside"};
  const swingDurationMul = shot ? (0.8 + shotPower * 0.8) : 1.0; // Strong shot: up to 1.6x longer
  const swingDistMul = shot ? (0.8 + shotPower * 0.7) : 1.0;     // Strong shot: up to 1.5x wider
  kickFoot.animTimer = PExt.footKickSwingDuration * swingDurationMul;
  kickFoot.animType = "kick";
  kickFoot.animOffset = vscl(dir, PExt.footKickSwingDist * swingDistMul);
  
  // ★ v8.7.1: Kick logging (1% sample)
  if (Math.random() < 0.01) {
    const dirLen = vlen(dir);
    const ballVelLen = vlen(b.vel);
    const type = shot ? "SHOT" : isLong ? "LONG" : "PASS";
    // Debug log removed for clean output
  }
}

export function nearest(st: State, pos: V, teamFilter?: number): number {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < st.pl.length; i++) {
    if (teamFilter !== undefined && st.pl[i].team !== teamFilter) continue;
    const d = vdist(pos, st.pl[i].pos);
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

// Bug fix B: Add nearestEx with excludeIdx parameter
export function nearestEx(st: State, pos: V, teamFilter?: number, excludeIdx?: number): number {
  let bi = -1, bd = Infinity;
  for (let i = 0; i < st.pl.length; i++) {
    if (excludeIdx !== undefined && i === excludeIdx) continue;
    if (teamFilter !== undefined && st.pl[i].team !== teamFilter) continue;
    const d = vdist(pos, st.pl[i].pos);
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

export function nearestOutfield(st: State, pos: V, team: number): number {
  let bi = -1, bd = Infinity;
  for (let i = 0; i < st.pl.length; i++) {
    if (st.pl[i].team !== team || st.pl[i].isGK) continue;
    // ★ v11.32.0: Skip non-active players in scenario mode
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
    const d = vdist(pos, st.pl[i].pos);
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

export function findGK(st: State, team: number): number {
  for (let i = 0; i < st.pl.length; i++) {
    if (st.pl[i].team === team && st.pl[i].isGK) {
      // ★ scenario mode: only return GK if it's in the active set
      if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
      return i;
    }
  }
  return -1;
}

export function isOffside(st: State, receiver: Player, ballPosAtKick: V): boolean {
  if (!PExt.offsideEnabled) return false;
  if (receiver.isGK) return false;
  const attackDir = -receiver.team;
  if ((receiver.pos.x - ballPosAtKick.x) * attackDir <= 0) return false;
  return receiver.pos.x*attackDir>defenceLine(st,receiver.team)+PExt.offsideMargin;
}

export function openness(st: State, p: Player): number {
  let minDist = Infinity;
  for (const opp of st.pl) {
    if (opp.team === p.team) continue;
    const d = vdist(p.pos, opp.pos);
    if (d < minDist) minDist = d;
  }
  return Math.min(minDist / 3.0, 1.0);
}

export function laneBlocked(st: State, from: V, to: V, team: number): boolean {
  const dir = vsub(to, from);
  const dist = vlen(dir);
  if (dist < 0.1) return false;
  const norm = vscl(dir, 1 / dist);
  for (const opp of st.pl) {
    if (opp.team === team) continue;
    const toOpp = vsub(opp.pos, from);
    const proj = vdot(toOpp, norm);
    if (proj < 0 || proj > dist) continue;
    const closest = vadd(from, vscl(norm, proj));
    // v8.3: Relax blocking radius from 0.8 to 0.4 to allow more passes through
    if (vdist(closest, opp.pos) < 0.4) return true;
  }
  return false;
}

// Inspect the running corridor, including defenders tracking across it.
function runningLane(st:State,p:Player){
  const forward=v(-p.team,0);
  let room=PExt.pitchHalfW+p.team*p.pos.x,near=Infinity;
  for(const q of st.pl){
    if(q.team===p.team || (st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(q.idx)))continue;
    const r=vsub(q.pos,p.pos),x=vdot(r,forward);
    near=Math.min(near,vlen(r));
    if(x<=0||x>13)continue;
    const ahead=vadd(r,vscl(q.vel,Math.min(.45,x/9)));
    if(Math.min(Math.abs(r.y),Math.abs(ahead.y))<2.15 || r.y*ahead.y<0)
      room=Math.min(room,x,vdot(ahead,forward));
  }
  return {near,room};
}

function canRecycle(st:State,p:Player,q:Player){
  const loss=(q.pos.x-p.pos.x)*p.team;
  if(p.isGK || loss<=1)return true;
  const {near,room}=runningLane(st,p);
  // A cutback into the box is an attacking pass.
  if(-p.team*p.pos.x>37 && Math.abs(q.pos.y)+4<Math.abs(p.pos.y) && loss<11)return true;
  if(near>3.5 && (room>5 || loss>5 || -p.team*p.pos.x<32))return false;
  if(loss>(near<2.4?24:13) || (q.isGK && near>3.5))return false;
  const lane=vsub(q.pos,p.pos),len2=vdot(lane,lane);
  return !st.pl.some(d=>{
    if(d.team===p.team || (st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(d.idx)))return false;
    const rel=vsub(d.pos,p.pos),t=vdot(rel,lane)/len2;
    return vdist(d.pos,q.pos)<2 || (t>.06&&t<1&&vdist(rel,vscl(lane,t))<1.15);
  });
}

function inControl(b:Ball,p:Player){
  return !b.free && b.owner===p.idx && b.z<.28 && vdist(b.pos,p.pos)<1.02;
}

function confronting(p:Player,d:Player){
  const r=vsub(d.pos,p.pos),dist=vlen(r);
  return !d.isGK && d.team!==p.team && dist<2.85 && dist>.82 &&
    -p.team*r.x>dist*.61 && vdot(r,p.face)>dist*.5 &&
    vdot(d.face,r)<-.12*dist && d.motion?.kind!=="slide";
}

// Use the same projected receiving point for selection and delivery.
function participates(st:State,p:Player){
  return !st.scenarioActiveIdxs || st.scenarioActiveIdxs.has(p.idx);
}

function defenceLine(st:State,team:number){
  let last=-Infinity,second=-Infinity;
  for(const p of st.pl){
    if(p.team===team||!participates(st,p))continue;
    const x=-team*p.pos.x;
    if(x>last){second=last;last=x}else second=Math.max(second,x);
  }
  return Number.isFinite(second)?Math.max(0,second):PExt.pitchHalfW;
}

function leadPoint(p:Player,q:Player){
  const run=vsub(q.tgt,q.pos),length=vlen(run);
  const lead=clamp(vdot(q.vel,vnorm(run))*.38,0,Math.min(length,vdist(p.pos,q.pos)*.16,3));
  return pitchClamp(vadd(q.pos,vscl(vnorm(run),lead)));
}

function passingLane(st:State,p:Player,target:V){
  const d=vsub(target,p.pos),length=vlen(d),axis=vnorm(d);
  let clearance=9,space=10;
  for(const q of st.pl){
    if(q.team===p.team||!participates(st,q))continue;
    const along=vdot(vsub(q.pos,p.pos),axis);
    const next=vadd(q.pos,vscl(q.vel,clamp(along/17,0,.44)));
    space=Math.min(space,vdist(q.pos,target),vdist(next,target));
    if(along<.45||along>length-.6)continue;
    const across=(point:V)=>vdot(vsub(point,p.pos),vperp(axis));
    const a=across(q.pos),b=across(next);
    clearance=Math.min(clearance,a*b<=0?0:Math.min(Math.abs(a),Math.abs(b)));
  }
  return {length,clearance,space};
}

export function progressive(from:V,to:V,team:number){
  const goal=v(-team*P.pitchHalfW,0);
  const threshold=from.x*team<=0?10:to.x*team<=0?15:30;
  return vdist(from,goal)-vdist(to,goal)>=threshold;
}

// Lead a runner beyond the line only when the runner can win the race.
function splitLane(st:State,p:Player,q:Player,line:number){
  const f=-p.team,forward=q.vel.x*f;
  if(q.isGK||q.role==="DEF"||forward<3.82||f*q.pos.x<line-9||
    f*(q.pos.x-p.pos.x)<3||f*p.pos.x<0)return;
  const run=vnorm(q.vel),length=vdist(p.pos,q.pos);
  const lead=clamp((forward+1.5)*length/15,3.6,8);
  const target=vadd(q.pos,vscl(run,lead));
  if(target.x*f<line+1.5||target.x*f>48||Math.abs(target.y)>30)return;
  const lane=passingLane(st,p,target);
  if(lane.length>30||lane.clearance<1.28||lane.space<2)return;
  const eta=lead/Math.min(7.6,vlen(q.vel)+1.6);
  for(const d of st.pl){
    if(d.team===p.team||!participates(st,d))continue;
    const drift=vadd(d.pos,vscl(d.vel,.32));
    if(vdist(drift,target)<(d.isGK?6:5)*Math.max(.1,eta-.35)+.55)return;
  }
  return target;
}

function passOption(st:State,p:Player,onlyAir=false,relaxed=false){
  let best:{target:Player;air:boolean;value:number;split?:V}|undefined;
  const f=-p.team,line=defenceLine(st,p.team),pressure=runningLane(st,p).near;
  for(const q of st.pl){
    if(q===p||q.team!==p.team||!participates(st,q)||!canRecycle(st,p,q))continue;
    if(f*q.pos.x>Math.max(line,f*p.pos.x)+PExt.offsideMargin)continue;
    const split=onlyAir||st.ball.holdT<.62?undefined:splitLane(st,p,q,line);
    const to=split??leadPoint(p,q),gain=f*(to.x-p.pos.x);
    const {length,clearance,space}=passingLane(st,p,to);
    if(length<4||length>45||space<.95)continue;
    const switchPlay=p.pos.y*q.pos.y<0 && Math.abs(to.y-p.pos.y)>27;
    const cross=f*p.pos.x>31&&Math.abs(p.pos.y)>14&&f*to.x>34&&Math.abs(to.y)<11;
    const air=onlyAir||(!split&&length>28)||clearance<.94;
    if(air && (length<15 || gain<0&&!cross&&!switchPlay ||
      (!onlyAir&&!cross&&!switchPlay&&space<4.5)))continue;
    const next=runningLane(st,q);
    // Reward an available next action, not distance alone.
    let value=3+Math.min(space,6)*.8+Math.min(next.room,8)*.42+
      clamp(gain,-12,11)*.42-Math.abs(length-12)*.28;
    if(air)value-=6.5;
    else value+=Math.min(clearance,3)*.6;
    if(q.role==="MID" && f*p.pos.x<16)value+=1.8;
    // A return should beat a defender or release the runner into space.
    if(q.idx===st.ball.lastKickerIdx && st.ball.kickTeam===p.team){
      const breaksLine=gain>4 && space>2.6 && next.room>3 && clearance>1.25;
      if(!breaksLine && !cross)value-=pressure<1.6?2:7;
      else if(breaksLine && q.passAndMoveTimer>0)value+=1;
    }
    if(gain<0 && pressure>1.5 && !cross && !switchPlay)value-=4;
    if(gain>5 && space<2.4 && !cross)value-=3;
    if(q.isGK)value-=4;
    if(pressure<2.6)value+=2;
    if(cross)value+=6;
    if(switchPlay&&space>5)value+=4;
    if(q.wantsBall&&gain>2)value+=1.6;
    if(/De Bruyne|Modri/.test(p.cardNameEn??"")&&gain>6)value+=1.6;
    if(progressive(p.pos,to,p.team))value+=2;
    if(split)value+=5.5;
    if(!best||value>best.value)best={target:q,air,value,split};
  }
  return best && (relaxed||best.value>1)?best:undefined;
}

export function bestPass(st:State,idx:number,relaxed=false):number|null{
  return passOption(st,st.pl[idx],false,relaxed)?.target.idx??null;
}

export function bestLongPass(st:State,idx:number):number|null{
  return passOption(st,st.pl[idx],true)?.target.idx??null;
}

function supportAfterPass(st:State,p:Player,q:Player){
  if(p.isGK)return;
  const f=-p.team,side=Math.sign(p.pos.y-q.pos.y)||Math.sign(p.home.y)||1;
  const deep=p.role!=="DEF"&&f*(q.pos.x-p.pos.x)<3;
  const advance=deep?9:p.role==="DEF"?3:6;
  const x=Math.min(f*p.pos.x+advance,Math.max(f*q.pos.x,defenceLine(st,p.team)-1));
  let best=-Infinity;
  for(const shift of [side*3,-side*3,0]){
    const to=pitchClamp(v(f*x,clamp(p.pos.y+shift,-31,31)));
    const lane=passingLane(st,q,to);
    const value=Math.min(5,lane.space)+Math.min(3,lane.clearance)-Math.abs(lane.length-12)*.35;
    if(value>best){best=value;p.passAndMoveTarget=to}
  }
  p.passAndMoveTimer=deep?2.3:1.65;
  p.tgt=p.passAndMoveTarget;p.act="move";p.wantsBall=true;
}

export function doPassTo(st: State, idx: number, targetIdx: number, split?:V) {
  const me = st.pl[idx];
  const tm = st.pl[targetIdx];
  const tp=split??leadPoint(me,tm);
  const passDist=vdist(me.pos,tm.pos);
  if(!split&&passDist>28){doLongPassTo(st,idx,targetIdx);return}

  // ★ v10.2.0: Per-player pass accuracy
  const pPassAcc2 = PExt.passAccuracy * (me.cardMods?.passAccuracy ?? 1.0);
  let baseErr = (1 - Math.min(pPassAcc2, 0.99)) * 1.5;
  if (passDist < 4.0) baseErr *= 0.5;
  else if (passDist < 7.0) baseErr *= 0.7;
  const inOwnHalf = me.team * me.pos.x > 0;
  if (inOwnHalf) baseErr *= 0.6;
  
  // ★ v9.15.0: Choose kicking foot and apply foot accuracy modifier
  const usedFoot = chooseFootForAction(me, st.ball.pos);
  const footMod = footAccuracyModifier(me, usedFoot, st.ball.pos);
  // Weak foot adds error to short passes too (but less than long passes)
  const footErr = (1.0 - footMod) * 0.3;
  baseErr += footErr;
  
  // v9.2.0: Set intendedReceiverIdx BEFORE kick() so it's not overwritten
  st.ball.intendedReceiverIdx = targetIdx;
  st.ball.lastPasserIdx = idx; // ★ v9.13.0: Track passer for anti-pingpong
  
  // ★ v9.8.0: Physics-based pass speed calculation
  const targetDist = vdist(me.pos, tp);
  const passSpd=split?clamp(targetDist/Math.max(.7,vdist(tm.pos,tp)/(vlen(tm.vel)+1.6)) + .21*targetDist,11,23):clamp(6.5+targetDist*.49,9,22);
  kick(st, idx, passSpd, false, tp, false, baseErr);
  st.ball.throughBall=!!split;
  
  supportAfterPass(st,me,tm);
  // v8.8.2: Track pass attempt
  const team = me.team === -1 ? 'blue' : 'red';
  st.stats.passAttempts[team]++;
  // ★ v10.2.0: Per-player pass tracking
  if (st.stats.playerStats[me.idx]) {
    st.stats.playerStats[me.idx].passes++;

  }
  
  // ★ v9.15.0: Action log with foot info
  logPass(st, me, tm.num, passDist, false, usedFoot, tm.pos);
}

export function doLongPassTo(st: State, idx: number, targetIdx: number) {
  const me = st.pl[idx];
  const tm = st.pl[targetIdx];
  const tp=leadPoint(me,tm);
  // v9.2.0: Set intendedReceiverIdx BEFORE kick() so it's not overwritten
  st.ball.intendedReceiverIdx = targetIdx;
  st.ball.lastPasserIdx = idx; // Track passer for anti-pingpong
  
  // ★ v9.15.0: Lofted long pass physics
  // Long passes are ALWAYS lofted (floating balls) with:
  // - Higher arc (more z-axis movement)
  // - More deviation due to wind/bounce
  // - Harder to trap on reception
  const lpDist = vdist(me.pos, tp);
  
  // ★ v9.15.0: Choose kicking foot and apply foot accuracy
  const usedFoot = chooseFootForAction(me, st.ball.pos);
  const footMod = footAccuracyModifier(me, usedFoot, st.ball.pos);
  
  // Speed: proportional to distance, but lofted balls travel differently
  const lpSpeed = Math.max(12.0, Math.min(28.0, lpDist * 0.7));
  
  // ★ v9.15.0: Error increases with distance AND foot accuracy
  // Base error from accuracy stat, amplified by distance and foot quality
  // ★ v10.2.0: Per-player long pass accuracy
  const pLongAcc2 = PExt.longPassAccuracy * (me.cardMods?.passAccuracy ?? 1.0);
  const baseErr = (1 - Math.min(pLongAcc2, 0.95)) * 2.0;
  const distErr = Math.max(0, (lpDist - 15.0) * 0.03); // Extra error for very long passes
  const footErr = (1.0 - footMod) * 0.5; // Weak foot adds error
  const totalErr = baseErr + distErr + footErr;
  
  kick(st, idx, lpSpeed, false, tp, true, totalErr);
  supportAfterPass(st,me,tm);
  
  // ★ v9.15.0: Mark ball as lofted long pass for trap difficulty calculation
  st.ball.lob = 1.0;
  // Ensure proper z-axis for lofted ball (kick() already sets this, but reinforce)
  if (st.ball.z < 0.3) {
    st.ball.z = 0.3;
    st.ball.vz = Math.min(8.0, lpDist * 0.12 + 1.5);
  }
  
  // v8.8.2: Track long pass attempt
  const team = me.team === -1 ? 'blue' : 'red';
  st.stats.longPassAttempts[team]++;
  // ★ v10.4.0: Per-player long pass tracking
  if (st.stats.playerStats[me.idx]) {
    st.stats.playerStats[me.idx].passes++;
    st.stats.playerStats[me.idx].longPasses++;
    // Mark ball for long pass success tracking
    (st.ball as any)._longPasserIdx = me.idx;
  }
  
  // ★ v9.15.0: Action log with foot info
  logPass(st, me, tm.num, lpDist, true, usedFoot, tm.pos);
}

export function doDribble(st: State, idx: number) {
  const me = st.pl[idx];
  const team = me.team === -1 ? 'blue' : 'red';
  
  // v8.8.2: Track dribble attempt
  st.stats.dribbleAttempts[team]++;
  // ★ v10.2.0: Per-player dribble tracking
  if (st.stats.playerStats[me.idx]) st.stats.playerStats[me.idx].dribbles++;
  
  // ★ v8.9.0: Foot affects dribble control
  // Choose foot for dribble (ball is at player's feet)
  const usedFoot = chooseFootForAction(me, st.ball.pos);
  const footMod = footAccuracyModifier(me, usedFoot, st.ball.pos);
  // Dribble control adjusted by foot accuracy
  // ★ v10.2.0: Per-player dribble modifier from card stats
  const dribbleMod = me.cardMods?.dribbleSpeed ?? 1.0; // reuse dribbleSpeed as general dribble skill
  const effectiveControl = Math.min(PExt.dribbleControl * footMod * dribbleMod, 0.95);
  
  if (Math.random() > effectiveControl) {
    const fd = vnorm(v(rng(-1, 1), rng(-1, 1)));
    kick(st, idx, 3, false, vadd(me.pos, vscl(fd, 2)));
    // ★ v9.8.0: Mark as dribble loss, not a pass
    st.ball.kickKind = "DRIBBLE_LOST";
    st.ball.kickActive = false; // Don't track as pass attempt
    // ★ v9.9.0: Log dribble fail
    logDribbleFail(st, me, 0); // tackler unknown at this point
    return;
  }
  
  // v8.8.2: Dribble success (not lost immediately)
  st.stats.dribbleSuccess[team]++;
  // ★ v10.2.0: Per-player dribble success
  if (st.stats.playerStats[me.idx]) st.stats.playerStats[me.idx].dribbleSuccess++;
  // ★ v9.9.0: Log dribble attempt (success path)
  logDribbleAttempt(st, me);
  
  // ★ v9.11.0: Screen effect for dribble breakthrough
  const pName = me.cardName || `#${me.num}`;
  const dribbleTexts = [
    `★ ${pName} 突破！！`,
    `${pName} ドリブル成功！`,
    `★ ${pName} 抜いた！！`,
    `${pName} 美技！！`,
  ];
  st.screenEffect = {
    type: "dribbleSuccess",
    timer: 1.5,
    text: dribbleTexts[Math.floor(Math.random() * dribbleTexts.length)],
    playerNum: me.num,
    team: me.team,
  };
  
  const fwd = vnorm(v(-me.team + rng(-0.4, 0.4), rng(-0.6, 0.6)));
  me.act = "dribble"; me.tgt = vadd(me.pos, vscl(fwd, 5));
  me.face = fwd; me.dt = 0;
}

export function doCross(st: State, idx: number) {
  const me = st.pl[idx];
  const gc = v(-me.team * PExt.pitchHalfW, 0);
  let bestIdx = -1, bestScore = -999;
  
  for (let i = 0; i < st.pl.length; i++) {
    if (st.pl[i].team !== me.team || st.pl[i].isGK) continue;
    const tm = st.pl[i];
    const distToGoal = vdist(tm.pos, gc);
    if (distToGoal > 8.0) continue;
    let score = (8.0 - distToGoal) * 2.0;
    score += openness(st, tm) * 1.5;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  
  if (bestIdx !== -1) {
    const tm = st.pl[bestIdx];
    let tp = { ...tm.pos };
    if (tm.act === "move") {
      const lead = vnorm(vsub(st.pl[bestIdx].tgt, st.pl[bestIdx].pos));
      tp = vadd(tp, vscl(lead, 1.0));
    }
    const err = 1.2;
    // v7.2: Remove pre-kick error - let kick() handle all error calculation
    kick(st, idx, PExt.longPassSpeed * 1.1, false, tp, true, err);
  }
}

export function decideHasBall(st: State, idx: number) {
  const me = st.pl[idx];
  const gc = v(-me.team * PExt.pitchHalfW, 0);
  
  // ★ v11.25.0: GK catch/hold - realistic distribution with situational awareness
  if (me.isGK) {
    const carryTime = st.ball.holdT;
    const gkDecision = me.cardMods?.gkDecision ?? 1.0;       // 0.80-1.20: situational awareness
    const gkDistrib  = me.cardMods?.gkDistribution ?? 1.0;   // 0.80-1.20: distribution quality
    const gkName = me.cardName || `GK#${me.num}`;
    
    // During catch animation (first 0.5s): hold ball, stand still
    if (me.gkAnimState === "catch" && me.gkAnimTimer > 0) {
      me.act = "carry";
      me.tgt = { ...me.pos };  // Stay put during catch animation
      return;
    }
    
    // After catch animation: transition to "hold" state
    if (me.gkAnimState === "catch" && me.gkAnimTimer <= 0) {
      me.gkAnimState = "hold";
      // ★ v11.25.0: Hold time depends on gkDecision (good GK reads faster)
      // Base: 3.0s. Elite GK (1.20): 2.5s. Poor GK (0.80): 4.0s.
      me.gkAnimTimer = 3.0 / gkDecision;
    }
    
    // ============================================================
    // ★ v11.25.0: HOLD STATE - Situational awareness & distribution
    // ============================================================
    if (me.gkAnimState === "hold" && me.gkAnimTimer > 0) {
      
      // --- Step 1: Count pressure (opponents in own half) ---
      let pressureCount = 0;
      let nearestOppDist = Infinity;
      for (const opp of st.pl) {
        if (opp.team === me.team) continue;
        const d = vdist(me.pos, opp.pos);
        if (d < 20.0) pressureCount++;  // Opponents within 20m of GK
        if (d < nearestOppDist) nearestOppDist = d;
      }
      const underHeavyPressure = pressureCount >= 3;
      const underModeratePressure = pressureCount >= 1;
      
      // --- Step 2: Scan all teammates and classify them ---
      let bestFWDIdx = -1,  bestFWDScore = -Infinity;   // Counter candidate (FWD/MF in space)
      let bestCBIdx  = -1,  bestCBScore  = -Infinity;   // Safe short pass (DEF near GK)
      let bestMFIdx  = -1,  bestMFScore  = -Infinity;   // Mid-range distribution
      
      for (let i = 0; i < st.pl.length; i++) {
        const p = st.pl[i];
        if (p.team !== me.team || p.isGK) continue;
        // ★ v11.32.0: Skip non-active players in scenario mode
        if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
        const distToGK = vdist(me.pos, p.pos);
        if (distToGK > 50.0) continue;  // Too far
        
        // How free is this player? (distance to nearest opponent)
        let minOppDist = Infinity;
        for (const opp of st.pl) {
          if (opp.team === me.team) continue;
          const d = vdist(p.pos, opp.pos);
          if (d < minOppDist) minOppDist = d;
        }
        const isFree = minOppDist > 3.5;  // Not closely marked
        const isVeryFree = minOppDist > 6.0;  // Clearly open
        
        // Advance position (how far into opponent half)
        const advanceX = p.pos.x * (-me.team);  // Positive = in opponent half
        
        // FWD/MID counter candidate: in opponent half, very free, within kick range
        if ((p.role === "FWD" || p.role === "MID") && advanceX > 0 && isVeryFree && distToGK < 48.0) {
          const counterScore = advanceX * 1.5 + minOppDist * 1.0 - distToGK * 0.05;
          if (counterScore > bestFWDScore) { bestFWDScore = counterScore; bestFWDIdx = i; }
        }
        
        // CB/DEF safe pass: nearby, free, in own half
        if (p.role === "DEF" && distToGK < 20.0 && isFree) {
          const cbScore = minOppDist * 2.0 - distToGK * 0.3;
          if (cbScore > bestCBScore) { bestCBScore = cbScore; bestCBIdx = i; }
        }
        
        // MID mid-range: moderate distance, reasonably free
        if ((p.role === "MID" || p.role === "DEF") && distToGK > 8.0 && distToGK < 35.0 && isFree) {
          const mfScore = minOppDist * 1.5 - distToGK * 0.1 + advanceX * 0.5;
          if (mfScore > bestMFScore) { bestMFScore = mfScore; bestMFIdx = i; }
        }
      }
      
      // --- Step 3: Decision logic ---
      // ★ v11.25.0: Elite GK (gkDecision=1.20) acts faster and makes better decisions
      // Poor GK (gkDecision=0.80) may miss counter opportunities and hold too long
      
      // COUNTER OPPORTUNITY: FWD is free in opponent half
      // Elite GK sees this immediately; poor GK may miss it
      const counterVisible = bestFWDIdx !== -1 && bestFWDScore > 5.0;
      const counterThreshold = 5.0 / gkDecision;  // Elite GK has lower threshold
      const canSeeCounter = counterVisible && bestFWDScore > counterThreshold;
      
      // TIME PRESSURE: hold timer running low => must distribute
      const holdTimeRatio = me.gkAnimTimer / (3.0 / gkDecision);  // 1.0 = just caught, 0 = must pass
      const mustDistribute = holdTimeRatio < 0.15;  // Last 15% of hold time
      
      // SAFE PASS AVAILABLE: CB is free nearby
      const safeCBAvailable = bestCBIdx !== -1 && bestCBScore > 1.0;
      
      // DECISION TREE:
      // 1. If counter opportunity AND not under heavy pressure => PUNT/LONG FEED to FWD
      // 2. If under heavy pressure AND safe CB available => SHORT THROW to CB (time-wasting)
      // 3. If moderate pressure AND MF available => MEDIUM THROW to MF
      // 4. If must distribute (timer expired) => best available option
      // 5. Otherwise => keep holding (scan next frame)
      
      if (canSeeCounter && !underHeavyPressure) {
        // ★ COUNTER ATTACK: Punt kick to FWD in space
        const fwd = st.pl[bestFWDIdx];
        const distToFWD = vdist(me.pos, fwd.pos);
        me.gkAnimState = "none";
        me.gkAnimTimer = 0;
        
        // Punt kick: high arc, fast, with gkDistribution affecting accuracy
        const puntErr = Math.max(0.5, 2.5 / gkDistrib);  // Elite GK: 2.1m error, poor: 3.1m
        const puntSpd = Math.min(28.0, Math.max(16.0, distToFWD * 0.65)) * (0.85 + gkDistrib * 0.15);
        kick(st, idx, puntSpd, false, fwd.pos, true, puntErr);
        st.ball.lob = 1.0;
        if (st.ball.z < 0.3) {
          st.ball.z = 0.3;
          st.ball.vz = Math.min(9.0, distToFWD * 0.14 + 2.0);  // High arc punt
        }
        st.ball.intendedReceiverIdx = bestFWDIdx;
        st.ball.lastPasserIdx = idx;
        st.ball.lastKickType = "LONG";
        const tgtName = fwd.cardName || `#${fwd.num}`;
        const puntLog = gkDecision >= 1.1
          ? `${gkName} カウンターチャンス！ ${tgtName}へパントキック！`
          : `${gkName} ${tgtName}へパントキック！`;
        emitLog(st, {
          time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
          action: "longPass",
          detail: puntLog,
          success: true, excitement: 3,
        });
        return;
      }
      
      if (underHeavyPressure && safeCBAvailable) {
        // ★ TIME-WASTING: Short throw to nearby CB to reorganize
        const cb = st.pl[bestCBIdx];
        const distToCB = vdist(me.pos, cb.pos);
        me.gkAnimState = "none";
        me.gkAnimTimer = 0;
        doPassTo(st, idx, bestCBIdx);
        const cbName = cb.cardName || `#${cb.num}`;
        emitLog(st, {
          time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
          action: "pass",
          detail: `${gkName} 陣形を整えるため ${cbName}(フリー)へショートスロー`,
          success: true, excitement: 0,
        });
        return;
      }
      
      if (mustDistribute) {
        // ★ FORCED DISTRIBUTION: Timer expired, must pass now
        me.gkAnimState = "none";
        me.gkAnimTimer = 0;
        
        // Priority: counter FWD > safe CB > MF > emergency kick
        if (bestFWDIdx !== -1) {
          const fwd = st.pl[bestFWDIdx];
          doLongPassTo(st, idx, bestFWDIdx);
          const tgtName = fwd.cardName || `#${fwd.num}`;
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "longPass",
            detail: `${gkName} 時間切れ！ ${tgtName}へロングフィード`,
            success: true, excitement: 1,
          });
        } else if (bestCBIdx !== -1) {
          doPassTo(st, idx, bestCBIdx);
          const cb = st.pl[bestCBIdx];
          const cbName = cb.cardName || `#${cb.num}`;
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "pass",
            detail: `${gkName} ${cbName}へショートパス`,
            success: true, excitement: 0,
          });
        } else if (bestMFIdx !== -1) {
          doLongPassTo(st, idx, bestMFIdx);
          const mf = st.pl[bestMFIdx];
          const mfName = mf.cardName || `#${mf.num}`;
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "longPass",
            detail: `${gkName} ${mfName}へ配球`,
            success: true, excitement: 1,
          });
        } else {
          // Emergency: kick forward
          kick(st, idx, 14, false, v(-me.team, 0), false);
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "pass",
            detail: `${gkName} 投げ場所がなく緊急キック！`,
            success: true, excitement: 1,
          });
        }
        return;
      }
      
      // Not yet time to distribute - check if moderate pressure and MF available
      if (underModeratePressure && bestMFIdx !== -1 && bestMFScore > 3.0) {
        // Distribute to MF when pressed but no heavy pressure
        me.gkAnimState = "none";
        me.gkAnimTimer = 0;
        const mf = st.pl[bestMFIdx];
        const distToMF = vdist(me.pos, mf.pos);
        const mfName = mf.cardName || `#${mf.num}`;
        if (distToMF < 15.0) {
          doPassTo(st, idx, bestMFIdx);
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "pass",
            detail: `${gkName} ${mfName}へショートスロー`,
            success: true, excitement: 0,
          });
        } else {
          doLongPassTo(st, idx, bestMFIdx);
          emitLog(st, {
            time: st.time, team: me.team, playerNum: me.num, playerRole: "GK",
            action: "longPass",
            detail: `${gkName} ${mfName}へロングスロー`,
            success: true, excitement: 1,
          });
        }
        return;
      }
      
      // ★ HOLDING: Keep ball, wait for better opportunity
      me.act = "carry";
      me.tgt = { ...me.pos };
      return;
    }
    
    // Fallback (hold timer expired or no anim state): normal GK carry logic
    me.gkAnimState = "none";
    me.gkAnimTimer = 0;
    
    // GK carries forward for 0.3-0.6s to draw press, then distributes
    if (carryTime < 0.4) {
      const fwd = v(-me.team * 3.0, 0);
      me.tgt = pitchClamp(vadd(me.home, fwd));
      me.act = "carry";
      return;
    }
    // After 0.4s, distribute to CB or MF
    const passTgt = bestPass(st, idx);
    if (passTgt !== null) {
      doPassTo(st, idx, passTgt);
      return;
    }
    const longTgt = bestLongPass(st, idx);
    if (longTgt !== null) {
      doLongPassTo(st, idx, longTgt);
      return;
    }
    kick(st, idx, 12, false, v(-me.team, 0), false);
    return;
  }

  const b=st.ball,f=-me.team,x=f*me.pos.x,y=Math.abs(me.pos.y),goal=vdist(me.pos,gc);
  const lane=runningLane(st,me),name=me.cardNameEn??"";
  const wide=y>16,runner=/Henry|Mitoma|Saka|Vinícius|Kubo|Messi/.test(name);
  const control=me.footParams.ballControl/10;
  const forward=v(f,0);
  if(vdist(b.pos,me.pos)>1.03 && me.act==="carry"){
    me.tgt=vadd(b.pos,vscl(b.vel,.2));me.dt=.045;return;
  }
  const option=passOption(st,me);
  // Preserve the escape direction after the plant unless a covering defender
  // cuts it off. The opponent just beaten may still be close behind.
  const exit=me.breakout;
  if(exit && b.holdT<exit.until && x<46 && goal>16 && y<30){
    const to=pitchClamp(vadd(me.pos,vscl(exit.dir,5)));
    const path=passingLane(st,me,to);
    if(path.clearance>1.03 && path.space>1.4 && path.length>3){
      me.act="carry";me.tgt=to;return;
    }
    me.breakout=undefined;
  }

  // Compare a shot, a pass, and a carry on the same scale.
  const toGoal=vnorm(vsub(gc,me.pos));
  const blocked=st.pl.some(q=>{
    if(q.team===me.team || q.isGK || !participates(st,q))return false;
    const delta=vsub(q.pos,me.pos),along=vdot(delta,toGoal);
    return along>0 && along<goal && Math.abs(vdot(delta,vperp(toGoal)))<1;
  });
  const angle=(PExt.pitchHalfW-x)/Math.max(1,goal);
  const shot=goal<23 && angle>.53 ?
    18-goal*.92-(1-angle)*16-(blocked?10:0)
    +((me.cardMods?.shotAccuracy??1)-1)*8: -Infinity;
  const draw=wide&&x>-8&&x<44&&!me.duelRest&&lane.near>1.6&&lane.near<6&&
    st.pl.filter(q=>q.team!==me.team&&!q.isGK&&participates(st,q)&&vdist(q.pos,me.pos)<6).length===1;
  const free=lane.room>4.6 && lane.near>2.6;
  const settle=free && b.holdT<(me.role==="DEF"?2.5:3.2);
  const carry=4+Math.min(8,lane.room)*.88+control*2+(runner?1.3:0)
    +(draw&&b.holdT<1.65?8:0)+(settle?8:0)-Math.max(0,b.holdT-1.6)*3;
  // Take time to open the hips, unless a first-time layoff or an urgent
  // outlet is available. Keep the ball on the side away from pressure.
  const urgent=lane.near<1.1;
  const gain=option?(option.target.pos.x-me.pos.x)*f:0;
  const wall=option && option.target.passAndMoveTimer>0 && option.value>15 && gain>4 && !free;
  const build=x<12 && !wall && me.role!=="FWD";
  const through=gain>8 && option && option.value>16 && !free;
  const scan=urgent?1.25:wall?.68:through?2.3:lane.near<2?2.7:build?4.5:3.65;
  const pass=(option?.value??-Infinity)-(b.holdT<scan?15:0);
  const clearFinish=!blocked&&goal<12.5&&angle>.55;
  const closeFinish=goal<7.5&&angle>.48;
  if((clearFinish||closeFinish)&&vdot(me.face,toGoal)<.18&&goal>4){
    me.act="carry";me.tgt=vadd(me.pos,vscl(toGoal,1.2));me.dt=.07;return;
  }
  if((clearFinish||closeFinish||shot>Math.max(option?.value??-Infinity,carry,7) || (goal<7.5 && angle>.65 && !blocked)) && (vdot(me.face,toGoal)>=.18 || goal<4)){
    const keeper=st.pl.find(q=>q.isGK&&q.team!==me.team);
    const far=(keeper?.pos.y??me.pos.y)>0?-1:1;
    const balance=vdot(me.face,vnorm(vsub(gc,me.pos)));
    const spread=(2.7+goal*.39+(1-balance)*2.2+Math.max(0,2.2-lane.near))/(me.cardMods?.shotAccuracy??1);
    // Close finishes use a shorter backswing, especially under pressure.
    const power=clamp(.53+.021*goal+.08*balance-.06*Math.max(0,2-lane.near),.52,1);
    kick(st,idx,PExt.shotSpeed*power,true,v(gc.x,far*1.28+rng(-spread,spread)));
    return;
  }
  if(option?.split&&option.value>16.2){
    doPassTo(st,idx,option.target.idx,option.split);return;
  }
  if(x>46||y>30.5){
    if(option&&option.value>5&&b.holdT>.32){
      if(option.air)doLongPassTo(st,idx,option.target.idx);
      else doPassTo(st,idx,option.target.idx,option.split);
      return;
    }
    me.act="carry";me.tgt=v(f*Math.min(44,x+4),me.pos.y*.57);return;
  }
  if(!free && !draw && !urgent && b.holdT<scan && option && !wall){
    const nearest=st.pl.filter(q=>q.team!==me.team && participates(st,q))
      .sort((a,c)=>vdist(a.pos,me.pos)-vdist(c.pos,me.pos))[0];
    const away=nearest?vnorm(vsub(me.pos,nearest.pos)):forward;
    // Shield on the free shoulder. Do not walk back down the pitch while scanning.
    const outlet=vnorm(vsub(option.target.pos,me.pos));
    const bias=away.y+.5*outlet.y+.28*me.vel.y;
    const side=Math.abs(me.pos.y)>31?-Math.sign(me.pos.y):
      Math.abs(bias)>.14?Math.sign(bias):(me.pos.y>0?-1:1);
    const open=vnorm(v(f*(lane.room>3?.95:.12),side));
    me.act="carry";me.tgt=pitchClamp(vadd(me.pos,vscl(open,1.75)));return;
  }
  if(option && pass>=carry && (b.holdT>=scan || urgent && b.holdT>1.22 || wall && b.holdT>.22)){
    if(option.air)doLongPassTo(st,idx,option.target.idx);
    else doPassTo(st,idx,option.target.idx,option.split);
    return;
  }
  const inward=wide && x>24 && !/Mitoma/.test(name) ? -.45*Math.sign(me.pos.y):0;
  let dir=x>31?toGoal:vnorm(v(f,inward));
  if(!free&&!draw&&lane.room<4){
    const lateral=vperp(forward);
    let best=-Infinity;
    for(const side of [-1,1]){
      const d=vnorm(vadd(vscl(forward,x>46?-.35:.55),vscl(lateral,side)));
      const to=pitchClamp(vadd(me.pos,vscl(d,5)));
      const path=passingLane(st,me,to);
      const score=path.space+Math.min(3,path.clearance)+path.length-Math.abs(to.y)*.12;
      if(score>best){best=score;dir=d}
    }
  }
  me.act="carry";me.tgt=pitchClamp(vadd(me.pos,vscl(dir,free?9:5)));
}

// Maintain triangles while a pass travels. A receiver's interception target
// takes precedence over the tactical target in the movement step.
export function decideNoBall(st:State,idx:number){
  const p=st.pl[idx],b=st.ball,f=-p.team;
  if(p.isGK)return;
  const owner=b.owner===null?undefined:st.pl[b.owner];
  const flight=b.free&&b.kickActive&&!b.shot&&b.intendedReceiverIdx!=null;
  const anchor=owner??(flight?st.pl[b.intendedReceiverIdx!]:undefined);
  p.act="move";p.wantsBall=false;
  if(anchor===p)return;
  const same=anchor?.team===p.team;
  if(!same)p.passAndMoveTimer=0;
  if(!anchor){
    if(vdist(p.pos,b.pos)<7 && nearest(st,b.pos,p.team)===idx)p.tgt={...b.pos};
    else p.tgt=vlerp(p.pos,p.home,.12);
    return;
  }
  const ball=anchor.pos,x=f*ball.x,y=ball.y;
  const wide=Math.abs(p.home.y)>16,side=Math.sign(p.home.y)||1;
  const flank=y*side>0,home=f*p.home.x;
  if(same){
    const limit=Math.max(x,defenceLine(st,p.team)-1.2);
    if(p.passAndMoveTimer>0 && vdist(p.pos,p.passAndMoveTarget)>1){
      p.tgt=v(f*Math.min(f*p.passAndMoveTarget.x,limit),p.passAndMoveTarget.y);
      p.wantsBall=true;return;
    }
    let tx=home,ty=p.home.y;
    if(p.role==="DEF"){
      tx=clamp(x-19,-43,5)+(wide?6:0);
      ty=p.home.y*.86+y*.18;
      if(wide&&flank&&Math.abs(y)>14&&x>2&&anchor.role!=="DEF"){
        tx=x+(p.cardNameEn==="Cafu"?9:6);ty=side*30;
      }
    }else if(p.role==="MID"){
      tx=x+(wide?6:flank?-7:2);
      ty=wide?side*25:side*7+y*.34;
      if(wide&&flank&&Math.abs(y)>17){tx=x-7;ty=y*.52}
      if(wide&&!flank&&x>27){tx=40;ty=side*10}
      if(!wide&&x>28){tx=flank?30:34;ty=side*8}
    }else{
      const behind=/Haaland|Henry|Ronaldo/.test(p.cardNameEn??"");
      tx=Math.max(x+10,home+x*.45)+(behind?4:0);
      ty=side*9+y*.27;
      if(x>25 && Math.abs(y)>13){
        tx=flank?45:42;ty=flank?side*4:side*6;
      }else if(!behind&&flank&&x<25){tx=x+8;ty=side*6+y*.28}
    }
    if(p.role==="FWD"&&x>0&&x<34&&flank&&limit-x<24&&limit-x>4){
      tx=limit;ty=side*6+y*.23;
    }
    let goal=v(f*clamp(tx,-44,Math.min(48,limit)),clamp(ty,-31,31));
    // Move out of a teammate's shadow without swapping flanks.
    for(const q of st.pl){
      if(q===p||q.team!==p.team||!participates(st,q))continue;
      const min=q===anchor?7:4,delta=vsub(goal,q.pos),d=vlen(delta);
      if(d<min)goal=vadd(goal,vscl(d>.1?vnorm(delta):v(0,side),min-d));
    }
    goal.x=f*Math.min(limit,f*goal.x);
    p.tgt=pitchClamp(goal);
    p.wantsBall=tx>x+2&&vdist(p.pos,ball)<26;
    return;
  }
  const rank=st.pl.filter(q=>q.team===p.team&&!q.isGK&&participates(st,q))
    .sort((a,c)=>vdist(a.pos,ball)-vdist(c.pos,ball)).indexOf(p);
  const dist=vdist(p.pos,ball),ownGoal=v(-f*PExt.pitchHalfW,0);
  const goalSide=vnorm(vsub(ownGoal,ball));
  if(rank===0 && dist<(x>12?10:16)){
    p.tgt=pitchClamp(vadd(vadd(ball,vscl(anchor.vel,.2)),vscl(goalSide,x>8?2.1:x>-18?1.55:1.18)));
    return;
  }
  if(rank===1 && x< -9 && dist<21){
    // Protect the direct route to goal instead of following the first presser wide.
    const depth=clamp(vdist(ball,ownGoal)*.25,2.4,7);
    p.tgt=pitchClamp(vadd(ball,vscl(goalSide,depth)));
    return;
  }
  if(rank===1 && dist<13){
    p.tgt=pitchClamp(vadd(vadd(ball,vscl(goalSide,4.5)),v(0,clamp((p.home.y-y)*.28,-3,3))));
    return;
  }
  const line=clamp(x-12,-46,-10);
  const tx=line+(p.role==="DEF"?0:p.role==="MID"?10:23);
  let cover=v(f*tx,p.home.y*.68+y*.33);
  let threat:Player|undefined,range=10;
  for(const q of st.pl){
    if(q.team===p.team||q===anchor||q.isGK||!participates(st,q))continue;
    const d=vdist(q.pos,cover);
    if(d<range){range=d;threat=q}
  }
  if(threat && p.role!=="FWD"){
    const shadow=vadd(threat.pos,vscl(vnorm(vsub(ownGoal,threat.pos)),1.6));
    cover=vlerp(cover,shadow,p.role==="DEF"?.67:.46);
  }
  p.tgt=pitchClamp(cover);
}

// An arm across the running lane is distinct from a sustained pull from behind.
function shoulder(st:State,dt:number){
  const b=st.ball,a=b.owner===null?undefined:st.pl[b.owner];
  let marker:Player|undefined,range=.91;
  for(const d of st.pl){
    if(st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(d.idx))continue;
    d.arm=undefined;
    if(!a||a.isGK||d.isGK||d.team===a.team||b.free||b.z>.35||
       (d.motion&&d.motion.kind!=="delay"))continue;
    const dist=vdist(d.pos,a.pos);
    if(dist<range && vdot(d.face,vnorm(vsub(a.pos,d.pos)))>-.3){range=dist;marker=d}
  }
  for(const d of st.pl)if(d!==marker)d.grip=0;
  if(!a||!marker)return;
  const d=marker,r=vsub(a.pos,d.pos),front=-a.team*r.x;
  const side=vdot(vperp(d.face),r)>0?1:-1;
  const progress=-a.team*a.pos.x, speed=-a.team*a.vel.x;
  const outside=progress<35 || Math.abs(a.pos.y)>21;
  const losing=front>.14 && speed>2.8 && vdot(vsub(a.vel,d.vel),r)>.15;
  if(!d.booked && outside && progress>-12 && b.holdT>.28 && (losing||d.grip)){
    d.grip=(d.grip??0)+dt;
    a.vel=vscl(a.vel,Math.exp(-dt*4));
    if(d.grip>=.115){
      triggerFoul(st,a.idx,d.idx);
      return;
    }
  }else d.grip=0;
  d.arm={side,pull:!!d.grip,target:a.idx};
  if(d.grip)a.arm={side:-side,pull:true,target:d.idx,victim:true};
}

export function triggerFoul(st: State, fouledIdx: number, foulerIdx: number) {
  const d=st.pl[foulerIdx],a=st.pl[fouledIdx],b=st.ball;
  const cover=st.pl.some(q=>q!==d && !q.isGK && q.team===d.team &&
    (!st.scenarioActiveIdxs || st.scenarioActiveIdxs.has(q.idx)) &&
    (q.pos.x-a.pos.x)*d.team>0 && Math.abs(q.pos.y-a.pos.y)<5 && vdist(q.pos,a.pos)<10);
  const yellow=(!cover && -a.team*a.pos.x>12 && -a.team*a.vel.x>2.4 && Math.abs(a.pos.y)<25) || (d.pulls??0)>0;
  d.pulls=(d.pulls??0)+1;
  if(yellow)d.booked=true;
  const text=(yellow?"■ イエローカード ":"反則 ")+(d.cardName||"#"+d.num)+"　ユニフォームを引く";
  st.screenEffect={type:"foul",timer:3.2,text,playerNum:d.num,team:d.team};
  emitLog(st,{time:st.time,team:d.team,playerNum:d.num,playerRole:d.role,action:"foul",detail:text,success:false,excitement:yellow?2:1});
  st.whistle={left:2.6,taker:a.idx,spot:pitchClamp(a.pos)};
  for(const p of st.pl){
    p.motion=undefined;p.arm=undefined;p.grip=0;p.vel=v(0,0);p.dt=0;
  }
  b.pos={...st.whistle.spot};b.z=b.vz=0;b.vel=v(0,0);b.shot=b.free=b.kickActive=false;b.owner=a.idx;
}

function restartFoul(st:State,dt:number){
  const w=st.whistle!;
  const a=st.pl[w.taker];
  w.left-=dt;
  for(const p of st.pl){
    if(st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(p.idx))continue;
    const r=vsub(p.pos,w.spot);
    if(p.team!==a.team && vlen(r)<9.15 && !p.isGK){
      const away=vlen(r)>.01?vnorm(r):v(p.team,0);
      p.pos=pitchClamp(vmove(p.pos,vadd(w.spot,vscl(away,9.15)),dt*4));
      p.face=vscl(away,-1);
    }
    if(p===a)p.pos=vmove(p.pos,vadd(w.spot,v(a.team*(w.left>.4?1.3:.28),0)),dt*3);
    updatePlayerFeet(p,dt);
  }
  if(w.left>0)return;
  st.whistle=undefined;
  const target=st.pl.filter(p=>p.team===a.team && p!==a && !p.isGK &&
    (!st.scenarioActiveIdxs||st.scenarioActiveIdxs.has(p.idx)) && !isOffside(st,p,a.pos))
    .sort((p,q)=>vdist(p.pos,w.spot)-vdist(q.pos,w.spot))[0];
  if(target)doPassTo(st,a.idx,target.idx);
  else kick(st,a.idx,13,false,pitchClamp(vadd(w.spot,v(-a.team*10,0))));
}

// Resolve torso overlap after integrating everyone, without displacing the ball carrier.
function separate(st:State){
  const b=st.ball;
  for(let i=0;i<st.pl.length;i++){
    const p=st.pl[i];
    if(p.isGK||p.motion?.kind==="slide"||(st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(i)))continue;
    for(let j=i+1;j<st.pl.length;j++){
      const q=st.pl[j];
      const width=p.team===q.team?.98:.58;
      if(Math.abs(p.pos.x-q.pos.x)>=width||Math.abs(p.pos.y-q.pos.y)>=width||
         q.isGK||q.motion?.kind==="slide"||(st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(j)))continue;
      const r=vsub(p.pos,q.pos),dist=vlen(r);
      if(dist>=width)continue;
      const n=dist<.001?v(0,1):vscl(r,1/dist);
      const share=b.owner===i?0:b.owner===j?1:.5;
      const push=vscl(n,Math.min(.09,width-dist));
      const closing=vscl(n,Math.min(0,vdot(vsub(p.vel,q.vel),n)));
      p.pos=pitchClamp(vadd(p.pos,vscl(push,share)));
      q.pos=pitchClamp(vsub(q.pos,vscl(push,1-share)));
      p.vel=vsub(p.vel,vscl(closing,share));
      q.vel=vadd(q.vel,vscl(closing,1-share));
    }
  }
}

export function doKickOff(st: State, side?: number) {
  st.goalHold=0;
  st.setPieceRestart=null;
  st.paused=false;
  st.pauseT=0;
  st.ball.lastTouchTeam=side??st.koSide;
  if(st.screenEffect.type==="goal")st.screenEffect.timer=0;
  st.whistle=undefined;
  for(const p of st.pl){p.motion=undefined;p.breakout=undefined;p.passAndMoveTimer=0;p.duelRest=0;p.reception=undefined;p.jumpTime=undefined;p.jumpY=0;p.noddedAt=undefined;p.arm=undefined;p.grip=0}
  if (side !== undefined) st.koSide = side;
  
  const ccR = P.centerCircleR;  // Center circle radius (9.15m)
  
  // ★ v9.22.0: Realistic kickoff positioning
  for (let i = 0; i < st.pl.length; i++) {
    const p = st.pl[i];
    const isKickoffTeam = p.team === st.koSide;
    
    // Start from home position
    let posX = p.home.x;
    let posY = p.home.y;
    
    // Rule 1: All players must be in their own half (except kickoff taker)
    // koSide team attacks toward -koSide direction, so their half is koSide * positive X
    if (!p.isGK) {
      // Ensure player is on their own side of the halfway line
      if (p.team * posX < 0) {
        // Player is on opponent's half - pull back to own half
        posX = p.team * 2.0;  // Just inside own half
      }
    }
    
    // Rule 2: Opponent players must be outside center circle
    if (!isKickoffTeam) {
      const distToCenter = Math.sqrt(posX * posX + posY * posY);
      if (distToCenter < ccR + 1.0) {
        // Push player outside center circle, toward their own half
        const angle = Math.atan2(posY, posX * p.team);
        posX = p.team * (ccR + 1.5) * Math.cos(angle);
        posY = (ccR + 1.5) * Math.sin(angle);
        // Ensure still on own half
        if (p.team * posX < 0) posX = p.team * (ccR + 1.5);
      }
    }
    
    p.pos = pitchClamp(v(posX, posY));
    p.vel = v(0, 0);
    p.act = "idle";
    p.tgt = { ...p.pos };
    p.face = v(-p.team, 0);
    p.dt = Math.random() * PExt.decisionInterval;
    p.turnDebt = 0;
    p.staminaShort = 1;
  }
  
  grounded(st.ball);
  st.ball.gkPunchedT=0;
  st.ball.shot=st.ball.kickActive=false;
  st.ball.intendedReceiverIdx=null;
  for(const g of st.pl)if(g.isGK){
    g.gkAnimState="none"; g.gkAnimTimer=0; g.keeper=undefined;
  }
  // Place ball at center spot
  st.ball.pos = v(0, 0);
  st.ball.vel = v(0, 0);
  st.ball.free = true;
  st.ball.owner = null;
  st.ball.cooldown = PExt.restartNoIntercept;
  st.ball.dead = 0;
  st.trail = null;
  
  // ★ v9.22.0: Kickoff taker and partner positioned at center
  // Find two closest outfield players from kickoff team
  let taker1Idx = -1, taker2Idx = -1;
  let taker1Dist = Infinity, taker2Dist = Infinity;
  for (let i = 0; i < st.pl.length; i++) {
    const p = st.pl[i];
    if (p.team !== st.koSide || p.isGK) continue;
    const d = vdist(p.home, v(0, 0));
    if (d < taker1Dist) {
      taker2Idx = taker1Idx;
      taker2Dist = taker1Dist;
      taker1Idx = i;
      taker1Dist = d;
    } else if (d < taker2Dist) {
      taker2Idx = i;
      taker2Dist = d;
    }
  }
  
  // Taker 1: on the ball at center spot (slightly on own side)
  if (taker1Idx !== -1) {
    st.ball.owner = taker1Idx;
    st.ball.free = false;
    st.pl[taker1Idx].pos = v(st.koSide * 0.3, 0);
    st.pl[taker1Idx].face = v(-st.koSide, 0);
  }
  
  // Taker 2: partner standing nearby (on own side of center)
  if (taker2Idx !== -1) {
    st.pl[taker2Idx].pos = v(st.koSide * 2.0, st.pl[taker2Idx].home.y > 0 ? 2.0 : -2.0);
    st.pl[taker2Idx].face = v(-st.koSide, 0);
  }
  
  // Teleporting to a restart also invalidates cached foot transforms.
  st.ball.holdT=0;
  for(const p of st.pl){
    p.strike=undefined; p.act="idle"; p.tgt={...p.pos};
    p.leftFoot=mkFoot("L",p.pos,p.face); p.rightFoot=mkFoot("R",p.pos,p.face);
  }
  // Set kickoff state
  st.kickoffReady = true;
  st.kickoffCountdown = P.kickoffCountdown;
  st.matchPhase = "kickoff";
}

// ★ v11.16.0: Position players for throw-in
function positionForThrowIn(st: State, sp: { kind: string; team: number; pos: V }, takerIdx: number) {
  for (const p of st.pl) {
    // ★ v11.32.0: Skip non-active players in scenario mode
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(p.idx)) continue;
    if (p.idx === takerIdx) {
      // Taker goes to throw-in position
      p.tgt = pitchClamp(sp.pos);
    } else if (p.team === sp.team) {
      // Teammates spread out to receive
      const spreadX = sp.pos.x + (-sp.team) * rng(3, 12);
      const spreadY = sp.pos.y * 0.5 + rng(-8, 8);
      p.tgt = pitchClamp(v(spreadX, spreadY));
    } else {
      // Opponents maintain distance (2m rule)
      const awayDir = vnorm(vsub(p.pos, sp.pos));
      if (vdist(p.pos, sp.pos) < 2.0) {
        p.tgt = pitchClamp(vadd(sp.pos, vscl(awayDir, 2.5)));
      }
    }
    p.act = "move";
  }
}

function stopForSetPiece(st: State, kind: "THROWIN" | "CORNER" | "GOALKICK", team: number, pos: V) {
  // ★ v11.16.0: Animated set piece system
  // Phase: walk -> setup -> windup -> kick -> done
  // All timers advance with dt (speedMul-scaled), so V.FAST = fast animations
  
  // Determine taker immediately so we can start the walk animation
  let takerIdx = -1;
  if (kind === "GOALKICK") {
    takerIdx = findGK(st, team);
  } else {
    takerIdx = nearestOutfield(st, pos, team);
  }
  
  // Position all players toward set piece positions
  if (kind === "CORNER") {
    positionForCorner(st, { kind, team, pos });
    // Override: kicker goes to corner spot
    if (takerIdx >= 0) st.pl[takerIdx].tgt = pitchClamp(pos);
  } else if (kind === "GOALKICK") {
    positionForGoalKick(st, { kind, team, pos });
  } else if (kind === "THROWIN") {
    positionForThrowIn(st, { kind, team, pos }, takerIdx);
  }
  
  // Set up the set piece state - start in "walk" phase
  st.setPieceRestart = {
    kind, team, pos,
    phase: "walk",
    timer: 0,
    takerIdx,
    targetPos: v(0, 0),
    positioned: true,
    throwArmAngle: 0,
    kickRunProgress: 0,
    logEmitted: false,
    fwdWaitTimer: 0,
  };
  
  // Emit initial log immediately
  const teamLabel = team === -1 ? "BLU" : "RED";
  if (kind === "THROWIN") {
    const taker = takerIdx >= 0 ? st.pl[takerIdx] : null;
    const takerName = taker ? (taker.cardName || `#${taker.num}`) : "";
    emitLog(st, {
      time: st.time, team,
      playerNum: taker?.num ?? 0,
      playerRole: taker?.posLabel ?? "",
      action: "pass",
      detail: `${takerName} スローイン！ ボールを拾いに行く`,
      success: true, excitement: 0,
    });
  } else if (kind === "CORNER") {
    const taker = takerIdx >= 0 ? st.pl[takerIdx] : null;
    const takerName = taker ? (taker.cardName || `#${taker.num}`) : "";
    emitLog(st, {
      time: st.time, team,
      playerNum: taker?.num ?? 0,
      playerRole: taker?.posLabel ?? "",
      action: "pass",
      detail: `${teamLabel} コーナーキック！ ${takerName} がコーナーへ走る`,
      success: true, excitement: 2,
    });
  } else if (kind === "GOALKICK") {
    const gk = takerIdx >= 0 ? st.pl[takerIdx] : null;
    const gkName = gk ? (gk.cardName || `GK#${gk.num}`) : "GK";
    emitLog(st, {
      time: st.time, team,
      playerNum: gk?.num ?? 1,
      playerRole: "GK",
      action: "pass",
      detail: `${teamLabel} ゴールキック！ ${gkName} がボールをセットする`,
      success: true, excitement: 0,
    });
  }
  
  st.ball.free = false;
  st.ball.vel = v(0, 0);
  st.ball.owner = null;
  st.ball.cooldown = PExt.restartNoIntercept;
  st.ball.pos = { ...pos };
  st.ball.z = 0;
  st.ball.vz = 0;
  st.ball.lob = 0;
  st.ball.shot = false;
  // No st.paused = true! The set piece runs through its own phase system
}

// ★ v11.3.0: Position players for corner kick (both teams shift toward goal)
function positionForCorner(st: State, sp: { kind: string; team: number; pos: V }) {
  const attackTeam = sp.team;  // Team taking the corner
  const defTeam = -attackTeam;
  const goalSide = -attackTeam;  // Corner is near defending team's goal
  const goalX = goalSide * PExt.pitchHalfW;
  const cornerY = sp.pos.y;  // Which side the corner is on
  const cornerSide = Math.sign(cornerY);  // +1 or -1
  
  for (const p of st.pl) {
    // ★ v11.32.0: Skip non-active players in scenario mode
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(p.idx)) continue;
    if (p.team === attackTeam) {
      if (p.isGK) {
        // GK stays near own goal but moves up slightly
        p.tgt = pitchClamp(v(attackTeam * PExt.pitchHalfW * 0.7, 0));
      } else if (p.role === "DEF") {
        // DEF push up to halfway line area
        p.tgt = pitchClamp(v(goalX * 0.3, p.home.y * 0.6));
      } else if (p.role === "MID") {
        // MID push into penalty area edge
        const ySpread = rng(-PExt.penAreaH * 0.8, PExt.penAreaH * 0.8);
        p.tgt = pitchClamp(v(goalX - goalSide * PExt.penAreaW * 1.2, ySpread));
      } else {
        // FWD go into the box for headers
        const ySpread = rng(-PExt.goalHalfH * 2.5, PExt.goalHalfH * 2.5);
        p.tgt = pitchClamp(v(goalX - goalSide * PExt.goalAreaW * 1.5, ySpread));
      }
    } else {
      // Defending team
      if (p.isGK) {
        // GK stays on goal line, slightly toward near post
        p.tgt = pitchClamp(v(goalX - goalSide * 1.0, cornerSide * PExt.goalHalfH * 0.3));
      } else if (p.role === "DEF") {
        // DEF mark attackers in the box
        const ySpread = rng(-PExt.goalHalfH * 2.0, PExt.goalHalfH * 2.0);
        p.tgt = pitchClamp(v(goalX - goalSide * PExt.goalAreaW * 1.2, ySpread));
      } else if (p.role === "MID") {
        // MID cover edge of box
        const ySpread = rng(-PExt.penAreaH * 0.7, PExt.penAreaH * 0.7);
        p.tgt = pitchClamp(v(goalX - goalSide * PExt.penAreaW * 1.0, ySpread));
      } else {
        // FWD stay high for counter-attack
        p.tgt = pitchClamp(v(-goalSide * PExt.pitchHalfW * 0.3, p.home.y * 0.5));
      }
    }
    p.act = "move";
  }
}

// ★ v11.3.0: Position players for goal kick
function positionForGoalKick(st: State, sp: { kind: string; team: number; pos: V }) {
  const kickTeam = sp.team;
  const goalSide = kickTeam;  // Goal kick is from own goal
  const attackDir = -kickTeam;  // Direction toward opponent goal
  // ★ v11.20.0: Correct goal kick positioning per rules
  // - GK at ball position (goal area)
  // - DEF: spread just outside penalty area as short option
  // - MID: spread in midfield
  // - FWD: push DEEP into opponent half to receive long feed
  // - Opposing team: MUST be outside penalty area until ball is in play
  const penAreaEdgeX = goalSide * (PExt.pitchHalfW - PExt.penAreaW);  // edge of penalty area
  const oppHalfDeepX = attackDir * (PExt.pitchHalfW * 0.55);  // ~55% into opponent half
  
  for (const p of st.pl) {
    // ★ v11.32.0: Skip non-active players in scenario mode
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(p.idx)) continue;
    if (p.team === kickTeam) {
      if (p.isGK) {
        // GK moves to ball position (inside goal area)
        p.tgt = pitchClamp(sp.pos);
      } else if (p.role === "DEF") {
        // CBs spread wide just outside penalty area for short option
        const yOffset = p.home.y >= 0 ? PExt.penAreaH * 0.9 : -PExt.penAreaH * 0.9;
        p.tgt = pitchClamp(v(goalSide * (PExt.pitchHalfW - PExt.penAreaW - 2.0), yOffset));
      } else if (p.role === "MID") {
        // MID spread in midfield to receive and link play
        const midX = attackDir * (PExt.pitchHalfW * 0.15 + Math.random() * 10);
        p.tgt = pitchClamp(v(midX, p.home.y * 0.9));
      } else {
        // ★ v11.20.0: FWD push DEEP into opponent half to receive long feed
        // Wide FWDs go to wide positions, central FWDs go central
        const isWide = Math.abs(p.home.y) > 10.0;
        const deepX = oppHalfDeepX + attackDir * (Math.random() * 10.0);
        const spreadY = isWide ? (p.home.y > 0 ? 1 : -1) * (PExt.pitchHalfH * 0.55 + Math.random() * 5) : p.home.y * 0.3;
        p.tgt = pitchClamp(v(deepX, spreadY));
      }
    } else {
      // ★ v11.17.0: Opposing team MUST stay OUTSIDE penalty area (rule)
      // They wait at penalty area edge until ball is kicked
      if (p.isGK) {
        p.tgt = pitchClamp(v(p.home.x, p.home.y));
      } else {
        // All outfield opponents wait just outside penalty area
        const safeX = penAreaEdgeX - goalSide * 2.0;  // 2m outside penalty area
        const spreadY = p.home.y * 0.8;
        p.tgt = pitchClamp(v(safeX, spreadY));
      }
    }
    p.act = "move";
  }
}

function runSetPiece(st: State) {
  const sp = st.setPieceRestart!;
  
  if (sp.kind === "THROWIN") {
    // ★ v11.16.0: Use pre-determined takerIdx from animation phase
    const takerIdx = sp.takerIdx >= 0 ? sp.takerIdx : nearestOutfield(st, sp.pos, sp.team);
    if (takerIdx === -1) return;
    const taker = st.pl[takerIdx];
    taker.pos = pitchClamp(sp.pos);
    taker.tgt = { ...taker.pos };
    taker.act = "idle";
    taker.face = v(-sp.team, 0);
    
    // Decide throw target: nearest teammate in field
    let bestTarget: V | null = null;
    let bestScore = -Infinity;
    for (const p of st.pl) {
      if (p.team !== sp.team || p.idx === takerIdx) continue;
      const d = vdist(sp.pos, p.pos);
      if (d > PExt.throwInMaxDist) continue;
      // Prefer forward teammates
      const forwardBonus = (p.pos.x - sp.pos.x) * (-sp.team) * 0.5;
      const score = -d + forwardBonus;
      if (score > bestScore) { bestScore = score; bestTarget = { ...p.pos }; }
    }
    
    if (bestTarget) {
      // Throw to teammate
      give(st.ball, takerIdx, st.pl, st);
      const throwDist = vdist(sp.pos, bestTarget);
      const throwSpd = Math.min(15.0, Math.max(6.0, throwDist * 0.7));
      kick(st, takerIdx, throwSpd, false, bestTarget, false, 0.08);
      st.ball.cooldown = PExt.restartNoIntercept;
      // Log the throw
      const takerName = taker.cardName || `#${taker.num}`;
      emitLog(st, {
        time: st.time, team: sp.team,
        playerNum: taker.num, playerRole: taker.posLabel ?? "",
        action: "pass",
        detail: `${takerName} スローイン！ フィールドへ投げる！`,
        success: true, excitement: 0,
      });
    } else {
      // ★ v11.36.0: No target found - throw toward field center (prevents freeze)
      give(st.ball, takerIdx, st.pl, st);
      const throwDir = vnorm(vsub(v(0, 0), sp.pos));  // Toward center
      const throwTarget = vadd(sp.pos, vscl(throwDir, 10.0));
      kick(st, takerIdx, 10.0, false, throwTarget, false, 0.15);
      st.ball.cooldown = PExt.restartNoIntercept;
    }
    return;
  }
  
  if (sp.kind === "GOALKICK") {
    // ★ v11.20.0: Goal kick - GK waits for FWD to reach deep position, then long feeds
    const gkIdx = sp.takerIdx >= 0 ? sp.takerIdx : findGK(st, sp.team);
    if (gkIdx === -1) return;
    const gk = st.pl[gkIdx];
    const attackDir = -sp.team;
    
    // ★ v11.20.0: Check if FWDs have reached deep position in opponent half
    // FWD is considered "ready" if they are past the center line (>5m into opponent half)
    // ★ v11.21.0: Added timeout (3.0s) to prevent infinite freeze if FWDs can't advance
    const fwds = st.pl.filter(p => p.team === sp.team && p.role === "FWD");
    const mids = st.pl.filter(p => p.team === sp.team && p.role === "MID");
    const fwdReady = fwds.length === 0 || fwds.some(p => p.pos.x * attackDir > 5.0);
    const midReady = mids.length === 0 || mids.some(p => p.pos.x * attackDir > -10.0);
    // ★ v11.36.0: fwdWaitTimer now uses physDt * PHYS_SCALE (speedMul-independent)
    // So threshold 3.0 corresponds to 3.0 / (physDt * PHYS_SCALE) = 3.0 / 0.45 = 6.7 frames in all modes
    const waitTimeout = (sp.fwdWaitTimer || 0) >= 3.0;  // Max 3s wait (speedMul-independent)
    
    if (!fwdReady && !midReady && !waitTimeout) {
      // FWDs not yet in position - GK waits (keep ball frozen)
      // Keep GK at ball position, face forward
      gk.pos = pitchClamp(sp.pos);
      gk.tgt = { ...gk.pos };
      gk.act = "idle";
      gk.face = v(attackDir, 0);
      st.ball.pos = { ...gk.pos };
      st.ball.free = false;
      st.ball.owner = null;
      st.ball.vel = v(0, 0);
      // fwdWaitTimer is incremented in the update loop (where dt is available)
      // Continue the set piece animation (stay in kick phase)
      return;
    }
    
    // Snap GK to ball position (inside goal area)
    gk.pos = pitchClamp(sp.pos);
    gk.tgt = { ...gk.pos };
    gk.act = "idle";  // idle = no dribble
    gk.face = v(attackDir, 0);  // Face toward field
    
    // Place ball at GK's feet (goal area position)
    st.ball.pos = { ...gk.pos };
    st.ball.free = true;
    st.ball.owner = null;
    st.ball.vel = v(0, 0);
    st.ball.z = 0;
    st.ball.vz = 0;
    
    // ★ v11.23.0: GK decides: long feed or short pass based on PRESSURE
    // Count opponents pressing within 12m of GK
    let pressureCount = 0;
    let nearestOppDist = Infinity;
    for (const opp of st.pl) {
      if (opp.team === sp.team) continue;
      const d = vdist(gk.pos, opp.pos);
      if (d < 12.0) pressureCount++;
      if (d < nearestOppDist) nearestOppDist = d;
    }
    // High pressure (2+ opponents within 12m) => prefer short pass to avoid interception
    // Low pressure => prefer long feed to FWD
    // GK passing accuracy also influences: poor GK prefers safe short pass
    const gkPassAccuracy = gk.cardMods?.passAccuracy ?? 1.0;
    const pressureBonus = pressureCount >= 2 ? 0.40 : pressureCount === 1 ? 0.20 : 0.0;
    const accuracyPenalty = Math.max(0, (1.0 - gkPassAccuracy) * 0.30); // poor GK: +30% short pass
    const shortPassChance = Math.min(0.85, 0.15 + pressureBonus + accuracyPenalty);
    const doShortPass = Math.random() < shortPassChance;
    
    if (doShortPass) {
      // Short pass to nearest DEF/CB (GK kicks directly, no dribble)
      // ★ v11.23.0: Find nearest CB that is NOT tightly marked by opponent
      let bestCB = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < st.pl.length; i++) {
        const p = st.pl[i];
        if (p.team !== sp.team || p.isGK) continue;
        if (p.role !== "DEF") continue;
        const d = vdist(gk.pos, p.pos);
        // Check if CB is free (no opponent within 3m)
        let cbPressure = 0;
        for (const opp of st.pl) {
          if (opp.team === sp.team) continue;
          if (vdist(p.pos, opp.pos) < 3.0) cbPressure++;
        }
        const score = -d * 0.5 - cbPressure * 5.0; // Prefer close AND free CB
        if (score > bestScore) { bestScore = score; bestCB = i; }
      }
      if (bestCB !== -1) {
        const cb = st.pl[bestCB];
        const tp = { ...cb.pos };
        st.ball.lastPasserIdx = gkIdx;
        st.ball.intendedReceiverIdx = bestCB;
        st.ball.lastTouchTeam = gk.team;
        st.ball.lastKickTeam = gk.team;
        st.ball.lastKickType = "PASS";
        kick(st, gkIdx, Math.max(6.0, vdist(gk.pos, cb.pos) * 0.8), false, tp, false, 0.05);
        st.ball.cooldown = PExt.restartNoIntercept;
        const gkName = gk.cardName || `GK#${gk.num}`;
        // ★ v11.23.0: Context-aware log message
        const shortPassDetail = pressureCount >= 2
          ? `${gkName} プレッシャーを回避、${cb.cardName || '#' + cb.num}(${cb.posLabel || 'CB'})へショートパス`
          : `${gkName} ゴールキック → ${cb.cardName || '#' + cb.num}(${cb.posLabel || 'CB'})へショートパス`;
        emitLog(st, {
          time: st.time, team: gk.team, playerNum: gk.num, playerRole: "GK", action: "pass",
          detail: shortPassDetail,
          success: true, excitement: pressureCount >= 2 ? 1 : 0,
        });
        return;
      }
    }
    
    // ★ v11.22.0: Long feed to FWD in deep position
    // Find the FWD furthest into opponent half (best target for long feed)
    // ★ v11.22.0: Safety limit - never aim within 20m of opponent goal line
    let fwTarget: V | null = null;
    let fwBestScore = -Infinity;
    for (const p of st.pl) {
      if (p.team !== sp.team || p.isGK) continue;
      if (p.role === "FWD" || p.role === "MID") {
        // Score: prefer FWDs deep in opponent half, and with space around them
        const depthScore = p.pos.x * attackDir;  // Higher = deeper in opponent half
        let spaceScore = 0;
        for (const opp of st.pl) {
          if (opp.team === sp.team) continue;
          const d = vdist(p.pos, opp.pos);
          if (d < 5.0) spaceScore -= (5.0 - d);  // Penalize if tightly marked
        }
        const totalScore = depthScore * 2.0 + spaceScore;
        if (totalScore > fwBestScore) { fwBestScore = totalScore; fwTarget = { ...p.pos }; }
      }
    }
    // ★ v11.22.0: Clamp FWD target to safe zone (not too deep near opponent goal)
    if (fwTarget) {
      // Clamp X: never aim within 20m of opponent goal line
      const safeMaxX = attackDir * (PExt.pitchHalfW - 20.0); // e.g., -32.5 for attackDir=-1
      if (fwTarget.x * attackDir > Math.abs(safeMaxX)) {
        fwTarget.x = safeMaxX;
      }
    }
    // Target: best FWD position or default to mid-opponent half (safe zone)
    const defaultTargetX = attackDir * (PExt.pitchHalfW * 0.40 + rng(0, PExt.pitchHalfW * 0.15));
    const defaultTargetY = rng(-PExt.pitchHalfH * 0.4, PExt.pitchHalfH * 0.4);
    const rawTarget = fwTarget ?? v(defaultTargetX, defaultTargetY);
    // Add slight inaccuracy based on GK skill (gkPassAccuracy already defined above)
    // ★ v11.23.0: Inaccuracy inversely proportional to accuracy: poor GK (0.7) => 8.6m error, elite (1.3) => 4.6m
    const inaccuracy = Math.max(1.5, 6.0 / gkPassAccuracy);
    let targetX = rawTarget.x + rng(-inaccuracy, inaccuracy);
    const targetY = rawTarget.y + rng(-inaccuracy * 0.8, inaccuracy * 0.8);
    // ★ v11.22.0: Hard clamp - target must be at least 18m from opponent goal line
    const oppGoalX = attackDir * PExt.pitchHalfW;
    const minDistFromOppGoal = 18.0;
    if (Math.abs(targetX - oppGoalX) < minDistFromOppGoal) {
      // Push target away from opponent goal (toward center)
      targetX = oppGoalX - attackDir * minDistFromOppGoal;
    }
    // ★ v11.22.0: Also ensure target is in the FORWARD direction (not toward own goal)
    const minForwardDist = 10.0; // Must kick at least 10m forward from GK
    if ((targetX - gk.pos.x) * attackDir < minForwardDist) {
      targetX = gk.pos.x + attackDir * minForwardDist;
    }
    const target = v(targetX, targetY);
    const dist = vdist(gk.pos, target);
    // ★ v11.22.0: Reduced kick speed to prevent overshoot (max 22 instead of 35)
    // Physics: at vel=22 with ground friction, ball travels ~26m (realistic for goal kick)
    const gkKickSpd = Math.min(22.0, Math.max(14.0, dist * 0.55));
    st.ball.lastTouchTeam = gk.team;
    st.ball.lastKickTeam = gk.team;
    st.ball.lastKickType = "LONG";
    // Do not send the previous pass recipient after a new goal kick.
    st.ball.intendedReceiverIdx = nearestEx(st, target, gk.team, gkIdx);
    kick(st, gkIdx, gkKickSpd, false, target, true, 0.12);
    st.ball.lob = 1.0;
    st.ball.z = 0.3;
    // ★ v11.22.0: Proper launch angle (35-40 degrees)
    // vz = vel * tan(37deg) = vel * 0.75
    st.ball.vz = Math.min(10.0, gkKickSpd * 0.75);
    st.ball.cooldown = PExt.restartNoIntercept;
    const gkCurvePower = gk.cardMods?.curvePower ?? 1.0;
    // ★ v11.22.0: Strong backspin that persists longer
    st.ball.spinY = -(2.0 + Math.random() * 1.5) * gkCurvePower;
    const gkFoot = gk.footParams?.dominantFoot === "L" ? -1 : 1;
    st.ball.spinX = gkFoot * gkCurvePower * 2.5 * (0.5 + Math.random() * 0.8);
    // ★ v11.22.0: Slow spin decay so backspin effect persists through flight
    st.ball.spinDecay = 0.35;
    // ★ v11.23.0: Rich context-aware log for long feed
    const gkNameLong = gk.cardName || `GK#${gk.num}`;
    const targetFwd = fwTarget ? st.pl.find(p => p.team === sp.team && !p.isGK &&
      Math.abs(p.pos.x - fwTarget!.x) < 2.0 && Math.abs(p.pos.y - fwTarget!.y) < 2.0) : null;
    const fwdName = targetFwd ? (targetFwd.cardName || `#${targetFwd.num}`) : "前線";
    // Determine log quality based on GK accuracy and target space
    // inaccuracy: low = accurate, high = inaccurate
    // gkPassAccuracy: 1.0+ = high accuracy, <0.8 = low accuracy
    const isHighAccuracy = gkPassAccuracy >= 1.1;
    const isLowAccuracy = gkPassAccuracy < 0.85;
    // Check if target FWD has space (spaceScore from fwBestScore)
    const fwdHasSpace = fwBestScore > 5.0; // positive score = some space
    const kickDist = dist;
    let longFeedDetail: string;
    let longFeedExcitement = 1;
    if (isHighAccuracy && fwdHasSpace) {
      longFeedDetail = `${gkNameLong} ゴールキック！ ${fwdName}へ精度の高いロングフィード！`;
      longFeedExcitement = 2;
    } else if (isLowAccuracy && kickDist > 60) {
      longFeedDetail = `${gkNameLong} ゴールキック… ロングフィードは少しずれた！`;
      longFeedExcitement = 0;
    } else if (fwdHasSpace && targetFwd) {
      longFeedDetail = `${gkNameLong} ゴールキック！ フリーの${fwdName}へロングフィード！`;
      longFeedExcitement = 2;
    } else if (pressureCount >= 1) {
      longFeedDetail = `${gkNameLong} プレッシャー下でゴールキック！ ${fwdName}へロング！`;
      longFeedExcitement = 1;
    } else {
      longFeedDetail = `${gkNameLong} ゴールキック！ ${fwdName}へロングフィード！`;
      longFeedExcitement = 1;
    }
    emitLog(st, {
      time: st.time, team: gk.team, playerNum: gk.num, playerRole: "GK", action: "pass",
      detail: longFeedDetail,
      success: true, excitement: longFeedExcitement,
    });
    return;
  }
  
  if (sp.kind === "CORNER") {
    // ★ v11.16.0: Use pre-determined takerIdx from animation phase
    const takerCorner = sp.takerIdx >= 0 ? sp.takerIdx : nearestOutfield(st, sp.pos, sp.team);
    if (takerCorner === -1) return;
    const taker = takerCorner;
    const kicker = st.pl[taker];
    
    // Place kicker at corner
    kicker.pos = pitchClamp(sp.pos);
    kicker.tgt = { ...kicker.pos };
    kicker.act = "idle";
    
    // Face toward goal
    const goalSide = -sp.team;
    const goalX = goalSide * PExt.pitchHalfW;
    kicker.face = vnorm(vsub(v(goalX, 0), kicker.pos));
    
    // Give ball to kicker
    give(st.ball, taker, st.pl, st);
    
    // ★ v11.3.0: Determine cross target - near post, far post, or penalty spot area
    const crossType = Math.random();
    let crossTarget: V;
    const cornerSide = Math.sign(sp.pos.y);
    
    if (crossType < 0.35) {
      // Near post
      crossTarget = v(goalX - goalSide * PExt.goalAreaW * 0.8, cornerSide * PExt.goalHalfH * 1.2);
    } else if (crossType < 0.70) {
      // Far post
      crossTarget = v(goalX - goalSide * PExt.goalAreaW * 0.8, -cornerSide * PExt.goalHalfH * 1.5);
    } else {
      // Penalty spot area
      crossTarget = v(goalX - goalSide * PExt.penSpotDist, rng(-PExt.goalHalfH, PExt.goalHalfH));
    }
    
    // ★ v11.4.0: Kick the cross with intentional curve (inswing or outswing)
    const crossDist = vdist(kicker.pos, crossTarget);
    const crossSpeed = Math.max(14.0, Math.min(22.0, crossDist * 0.55));
    st.ball.intendedReceiverIdx = null;
    kick(st, taker, crossSpeed, false, crossTarget, true, 0.10);
    st.ball.lob = 1.0;
    st.ball.z = 0.5;
    st.ball.vz = Math.min(7.0, crossDist * 0.1 + 2.5);
    st.ball.cooldown = PExt.restartNoIntercept;
    
    // ★ v11.4.0: Force strong inswing curve on corner kicks
    // Inswing: ball curves INTO the goal (toward center)
    // cornerSide > 0 (right side): right foot inside kick curves left = spinX < 0 = inswing
    // cornerSide < 0 (left side): left foot inside kick curves right = spinX > 0 = inswing
    const pCurvePower = kicker.cardMods?.curvePower ?? 1.0;
    const inswingIntensity = 4.5 * pCurvePower; // Strong inswing for corner kicks
    const isInswing = Math.random() < 0.70; // 70% inswing, 30% outswing
    // Inswing curves toward goal center (away from corner side)
    st.ball.spinX = isInswing 
      ? -cornerSide * inswingIntensity * (0.7 + Math.random() * 0.6)
      : cornerSide * inswingIntensity * 0.5 * (0.5 + Math.random() * 0.5);
    st.ball.spinDecay = 1.2; // Slow decay for full-flight curve
    st.ball.kickStyle = "inner";
    if(kicker.strike)kicker.strike={...kicker.strike,style:"inner",inside:false};
    
    // Find nearest attacker to cross target for intended receiver
    let bestReceiver = -1;
    let bestRecvDist = Infinity;
    for (let i = 0; i < st.pl.length; i++) {
      if (i === taker) continue;
      if (st.pl[i].team !== sp.team) continue;
      const d = vdist(st.pl[i].pos, crossTarget);
      if (d < bestRecvDist) { bestRecvDist = d; bestReceiver = i; }
    }
    if (bestReceiver !== -1) {
      st.ball.intendedReceiverIdx = bestReceiver;
    }
    
    // ★ v11.5.0: Log with inswing/outswing label
    const crossLabel = crossType < 0.35 ? "ニアポスト" : crossType < 0.70 ? "ファーポスト" : "ペナルティエリア中央";
    const swingLabel = isInswing ? "インスイングクロス" : "アウトスイングクロス";
    const swingEmoji = isInswing ? "🌀" : "↪️";
    emitLog(st, {
      time: st.time,
      team: kicker.team,
      playerNum: kicker.num,
      playerRole: kicker.posLabel || "MF",
      action: "pass",
      detail: `${kicker.cardName || '#' + kicker.num} コーナーキック！ ${swingLabel}で${crossLabel}へ！`,
      success: true,
      excitement: 2,
    });
    // Second log entry for the swing type (excitement level 1)
    emitLog(st, {
      time: st.time,
      team: kicker.team,
      playerNum: kicker.num,
      playerRole: kicker.posLabel || "MF",
      action: "pass",
      detail: isInswing
        ? `→ ゴールに向かって曲がるインスイング！チャンス！`
        : `→ 外側に流れるアウトスイングクロス`,
      success: true,
      excitement: isInswing ? 2 : 1,
    });
    return;
  }
}

export function startThrowIn(st: State, throwerIdx: number, targetPos: V) {
  // Throw-in logic - simplified
  st.paused = true;
  st.pauseT = PExt.restartPause;
}

function advanceFlight(b:Ball,dt:number,scatter:boolean) {
    // Free ball movement
    b.pos = vadd(b.pos, vscl(b.vel, dt));
    
    // ★ v11.4.0: Apply spin curve to ball trajectory (Magnus effect)
    // Side spin (spinX): lateral deflection - ball curves away from kicking foot
    // Back spin (spinY < 0): Magnus lift - ball floats and extends in air
    // Top spin (spinY > 0): Magnus dip - ball dips faster
    const speed = vlen(b.vel);
    if (speed > 0.5) {
      // --- Side spin (spinX): lateral curve ---
      if (Math.abs(b.spinX) > 0.05) {
        const perpX = -b.vel.y / speed;
        const perpY = b.vel.x / speed;
        const magnusFactor = b.z > 0.3 ? 0.030 : 0.018; // More curve in air
        const curveMag = b.spinX * speed * magnusFactor * dt;
        b.vel.x += perpX * curveMag;
        b.vel.y += perpY * curveMag;
      }
      // --- Back/top spin (spinY): vertical Magnus effect ---
      // Backspin (spinY < 0): reduces gravity effect => ball floats/extends
      // Topspin (spinY > 0): adds to gravity effect => ball dips faster
      if (Math.abs(b.spinY) > 0.05 && b.z > 0) {
        // Magnus vertical force: proportional to spin and speed
        // Backspin on a kicked ball creates upward lift (like a slice in golf)
        const vertMagnusFactor = 0.018; // Tuned for football
        const vertForce = -b.spinY * speed * vertMagnusFactor; // negative spinY = upward force
        b.vz += vertForce * dt;
      }
    }
    
    // ★ v9.4.0: Z-axis physics (gravity, bounce)
    if (b.z > 0 || b.vz > 0) {
      b.z += b.vz * dt;
      b.vz -= 9.81 * dt; // Gravity
      
      // Ground bounce
      if (b.z <= 0 && b.vz < 0) {
        b.z = 0;
        // ★ v11.24.0: Track recent bounce time for GK catch difficulty
        b.recentBounceT = 0;  // Just bounced
        // ★ v11.15.0: Backspin reduces bounce and forward speed (realistic ball behavior)
        // Strong backspin: ball nearly stops on landing (like a slice shot)
        // Mild backspin: reduced bounce
        // No spin: normal bounce
        let bounceFactor: number;
        let groundFriction: number;
        if (b.spinY < -1.5) {
          bounceFactor = 0.10; // Very strong backspin: ball dies on landing
          groundFriction = 0.50; // Significant forward speed loss
        } else if (b.spinY < -0.5) {
          bounceFactor = 0.20; // Moderate backspin: low bounce
          groundFriction = 0.70;
        } else if (b.spinY > 0.5) {
          bounceFactor = 0.55; // Topspin: higher bounce
          groundFriction = 1.05; // Slight speed increase on bounce (topspin)
        } else {
          bounceFactor = 0.40; // Normal bounce
          groundFriction = 0.90;
        }
        b.vz = -b.vz * bounceFactor;
        b.vel = vscl(b.vel, groundFriction);
        
        // ★ v9.15.0: Lofted ball bounce adds lateral deviation (unpredictable bounce)
        if (scatter && b.lob > 0.2) {
          const bounceDeviation = b.lob * 0.8; // More lob = more deviation
          b.vel.x += rng(-bounceDeviation, bounceDeviation);
          b.vel.y += rng(-bounceDeviation, bounceDeviation);
        }
        
        // Small bounces just stop
        if (Math.abs(b.vz) < 0.3) {
          b.vz = 0;
          b.z = 0;
        }
      }
    }
    
    // ★ v11.24.0: Update recent bounce timer and GK punch cooldown
    if (b.recentBounceT < Infinity) b.recentBounceT += dt;
    if (b.gkPunchedT > 0) b.gkPunchedT = Math.max(0, b.gkPunchedT - dt);
    
    // ★ v9.4.0: Spin decay over time
    if (Math.abs(b.spinX) > 0.01 || Math.abs(b.spinY) > 0.01) {
      const decay = Math.exp(-b.spinDecay * dt);
      b.spinX *= decay;
      b.spinY *= decay;
    }
    
    // Ground retention per 1/60 second calibrated to pass speed.
    const fric = b.z > 0.3 ? 0.998 : b.shot ? 0.993 : (b.lob > 0 ? 0.99 : 0.993);
    b.vel = vscl(b.vel, Math.pow(fric, dt * 60));
    
    // Lob decay
    if (b.lob > 0) {
      b.lob = Math.max(0, b.lob - dt * 1.5);
    }
    
    // Dead ball
    // ★ v11.36.0: Use Math.max(0.5, dt*1.5) to prevent immediate reset in VFAST mode
    // In VFAST, dt=0.90s/frame, so b.dead=0.90>0.5 would reset velocity in same frame as kick
    if (vlen(b.vel) < 0.1) {
      b.dead += dt;
      if (b.dead > Math.max(0.5, dt * 1.5)) {
        b.vel = v(0, 0);
      }
    } else {
      b.dead = 0;
    }
    
}

// Times below are pitch seconds. z is the height of the bottom of the ball.
const BALL_R = .11, BAR = 2.44;
const pitchAge = (st:State) => (st.time-st.ball.lastKickTime)*5400/P.matchDuration;
function grounded(b:Ball) {
  b.z=b.vz=b.lob=b.spinX=b.spinY=b.dead=0;
  b.recentBounceT=Infinity;
}
function inBox(team:number, pos:V) {
  return pos.x*team>=P.pitchHalfW-16.5 && pos.x*team<=P.pitchHalfW && Math.abs(pos.y)<=20.16;
}
function holding(g:Player) {
  return g.isGK && (g.gkAnimState==="catch" || g.gkAnimState==="hold");
}

// One positioning controller owns goalkeeper targets, including when the
// outfield AI is between decisions. Extension is shared by collisions and pose.
function positionKeeper(st:State,g:Player,dt:number) {
  const b=st.ball, sign=g.team, depth=P.pitchHalfW-sign*b.pos.x;
  const skill=g.cardMods?.gkDecision??1;
  const own=b.owner===g.idx;
  const incoming=b.free && b.vel.x*sign>1 && b.lastTouchTeam!==sign;
  const near=depth<24 && Math.abs(b.pos.y)<23;
  const hasBall=b.owner!==null && st.pl[b.owner].team===sign;
  const k=g.keeper??{lean:0,lift:0,low:0};
  let lean=0,lift=0,low=0;
  if (own) {
    if (holding(g)) {
      g.tgt={...g.pos};
      g.act="carry";
    }
  } else {
    // Cut the shooting angle by moving along the ball-to-goal line.
    // Close down a through runner before the strike, staying inside the box.
    const duel=near && !b.free && !hasBall && depth<16 && Math.abs(b.pos.y)<10;
    if(duel)low=.52;
    const step=duel?clamp(depth*.39,1,5.4):hasBall?clamp(depth*.09,2,7):clamp(depth*.11,1,4.8);
    g.tgt=v(sign*(P.pitchHalfW-step),clamp(b.pos.y*step/Math.max(step,depth),-3.2,3.2));
    g.act="move";
    if(duel && b.owner!==null && b.z<.55 && vdist(g.pos,b.pos)<.87 &&
       vdist(st.pl[b.owner].pos,b.pos)>.46 && b.gkPunchedT<=0){
      const attacker=st.pl[b.owner];
      attacker.motion=undefined;attacker.breakout=undefined;
      give(b,g.idx,st.pl,st,"gkCatch");
      g.gkAnimState="catch";g.gkAnimTimer=.65;g.tgt={...g.pos};
    }
    if (near && incoming && (b.shot || b.lastKickType==="LONG")) {
      // Stay set at the angle already closed down until the ball can be read.
      if(b.shot)g.tgt={...g.pos};
      const reaction=(depth<12?.11:.19)/skill;
      const flight={...b,pos:{...b.pos},vel:{...b.vel}};
      let eta=0;
      while (eta<1.15 && (g.pos.x-flight.pos.x)*sign>.32 && flight.vel.x*sign>1) {
        advanceFlight(flight,1/60,false);
        eta+=1/60;
      }
      if (pitchAge(st)>=reaction && (g.pos.x-flight.pos.x)*sign<.65 && Math.abs(flight.pos.y)<6) {
        const lateral=flight.pos.y-g.pos.y;
        g.tgt=v(g.pos.x,clamp(flight.pos.y,-4.5,4.5));
        if (eta<.39) {
          lean=clamp(lateral/1.35,-1,1);
          lift=clamp((flight.z-1.1)/1.2,0,1);
          low=clamp((.95-flight.z)/.95,0,1);
        }
      }
    } else if(b.free && !b.shot && inBox(sign,b.pos) && vdist(g.pos,b.pos)<7 &&
              (vlen(b.vel)<7 || b.intendedReceiverIdx===g.idx) && b.gkPunchedT<=0) {
      const aim=vadd(b.pos,vscl(b.vel,.22));
      g.tgt=v(sign*clamp(sign*aim.x,P.pitchHalfW-12,P.pitchHalfW-.45),clamp(aim.y,-13,13));
    }
    if (g.gkAnimState==="punch" && g.gkAnimTimer>0) g.tgt={...g.pos};
  }
  const recovering=(g.gkAnimState==="catch"||g.gkAnimState==="punch")&&g.gkAnimTimer>0;
  const rate=recovering?(g.gkAnimTimer>.25?0:dt*5):dt*5.8*skill;
  const approach=(value:number,target:number)=>value+clamp(target-value,-rate,rate);
  g.keeper={lean:approach(k.lean,lean),lift:approach(k.lift,lift),low:approach(k.low,low)};
}

function keeperContact(st:State,previousZ:number) {
  const b=st.ball;
  if(!PExt.gkSaveEnabled||!b.free||b.gkPunchedT>0||!b.pos.x)return;
  const side=Math.sign(b.pos.x);
  if (!inBox(side,b.pos)||b.lastTouchTeam===side||b.vel.x*side<=0)return;
  const idx=findGK(st,side);
  if(idx<0||st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(idx))return;
  const g=st.pl[idx], pose=g.keeper??{lean:0,lift:0,low:0};
  // Test the swept segment at the keeper's hand plane. Never enlarge reach
  // based on shooting distance or retry a failed random save every frame.
  const plane=g.pos.x-side*.32;
  const passed=(b.prevPos.x-plane)*side;
  if(passed>0 || (b.pos.x-plane)*side<0)return;
  const t=clamp((plane-b.prevPos.x)/(b.pos.x-b.prevPos.x||1),0,1);
  const contact=vlerp(b.prevPos,b.pos,t),z=previousZ+(b.z-previousZ)*t;
  const dy=contact.y-g.pos.y, offset=dy-pose.lean*1.04;
  const reach=.56+.53*Math.abs(pose.lean)+.18*pose.low;
  const top=1.79+.74*pose.lift-.58*pose.low-.36*Math.abs(pose.lean);
  const key=g.isBlue?'blue':'red';
  const isShot=b.shot;
  if(isShot)st.stats.gkSaveAttempts[key]++;
  if(Math.abs(offset)>reach||z>top)return;
  const speed=vlen(b.vel), skill=g.cardMods?.gkSaveBase??1;
  const difficulty=speed*.029+Math.abs(offset)*.24+Math.abs(pose.lean)*.23+
    (b.recentBounceT<.22?.19:0)+Math.abs(z-.9)*.11;
  const secure=difficulty<=.79*skill;
  if(isShot){
    st.stats.gkSaves[key]++;
    if(st.stats.playerStats[idx])st.stats.playerStats[idx].saves++;
    logSave(st,g);
  }
  g.tgt={...g.pos};
  g.vel=vscl(g.vel,.38);
  g.face=v(-side,0);
  b.intendedReceiverIdx=null;
  if(secure){
    give(b,idx,st.pl,st,"gkCatch");
    g.act="carry";g.gkAnimState="catch";g.gkAnimTimer=.55;g.gkPunchDir=null;
    b.pos=contact;b.z=z;b.cooldown=0;
  }else{
    const toward=Math.sign(dy)||Math.sign(b.vel.y)||1;
    const dir=vnorm(v(-side*.74,toward*(.68+Math.abs(offset))));
    b.pos=contact;b.z=z;
    b.vel=vscl(dir,clamp(speed*.44,2.5,14));
    b.vz=clamp(1.2+speed*.055-z*.7,.3,3);
    b.lob=b.spinX=b.spinY=0;
    b.shot=b.kickActive=false;b.kickKind=null;
    b.cooldown=.075;b.gkPunchedT=.32;b.lastTouchTeam=side;
    g.gkAnimState="punch";g.gkAnimTimer=.42;g.gkPunchDir=dir;
  }
  emitLog(st,{time:st.time,team:side,playerNum:g.num,playerRole:"GK",action:"save",
    detail:(g.cardName||"GK")+(secure?" がキャッチ":" が横へ弾いた"),success:true,excitement:2});
}

// The prediction and the live simulation integrate identical drag, spin,
// gravity and bounce. Only actual bounces draw random lateral scatter.
function receptionPath(b:Ball) {
  const flight={...b,pos:{...b.pos},vel:{...b.vel}};
  const points:{pos:V;time:number;z:number}[]=[];
  for(let i=1;i<=180;i++){
    advanceFlight(flight,1/60,false);
    const {pos,z,vz}=flight;
    if(Math.abs(pos.x)>P.pitchHalfW || Math.abs(pos.y)>P.pitchHalfH)break;
    const stopped=vlen(flight.vel)<.1;
    if(i/60>=b.cooldown&&((z>=1.5&&z<2.85&&vz<0)||(z<1.5&&!(vz>1&&z+vz*vz/19.62>1.5)))){
      if(i%3===0||stopped)points.push({pos,time:i/60,z});
      if(stopped&&z===0)break;
    }
  }
  return points;
}

function meetBall(p: Player, path: ReturnType<typeof receptionPath>, ball: Ball) {
  const accel=8*(.65+.35*p.staminaShort);
  const top=P.moveSpeed*(p.cardMods?.moveSpeed??1)*(.85+.15*p.staminaShort);
  const reach=.65*P.interceptRadius*(p.cardMods?.interceptRadius??1);
  for(const {pos,time,z} of path){
    if(z>=1.5&&(!p.profile||p.isGK||z>(p.profile.build.height+p.profile.air.leap)/100))continue;
    const dx=pos.x-p.pos.x, dy=pos.y-p.pos.y;
    if(dx*dx+dy*dy>(top*time+reach)**2)continue;
    // Project existing momentum before testing whether acceleration can
    // close the remaining gap. A runner crossing the pass needs time to brake.
    const drift=Math.min(time,top/accel);
    const limit=(z>=1.5?.32:reach)+.5*accel*drift*drift+top*(time-drift);
    if(Math.hypot(dx-p.vel.x*drift,dy-p.vel.y*drift)<=limit)return pos;
  }
  return path.length?path[path.length-1].pos:ball.pos;
}

function receptionTargets(st: State) {
  const b=st.ball;
  if(!b.free||b.owner!==null||b.shot||st.paused||st.setPieceRestart||st.kickoffReady)return;
  const path=receptionPath(b);
  const targets=new Map<number,V>();
  const receiver=b.kickActive&&b.intendedReceiverIdx!==null?st.pl[b.intendedReceiverIdx]:undefined;
  if(receiver&&receiver.team===b.kickTeam&&receiver.idx!==b.lastKickerIdx){
    targets.set(receiver.idx,meetBall(receiver,path,b));
  }
  // One local pursuer per side. Do not drag the goalkeeper out of the box
  // or send the passer after a ball that is leaving their feet.
  for(const side of [-1,1]){
    let best:Player|undefined, distance=Infinity;
    for(const p of st.pl){
      if(p.team!==side||p.isGK||st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(p.idx))continue;
      if(p.idx===b.lastKickerIdx&&b.kickActive&&vlen(b.vel)>2)continue;
      const d=vdist(p.pos,b.pos);
      if(d<distance){best=p;distance=d}
    }
    if(!best || targets.has(best.idx))continue;
    const loose=!b.kickActive||vlen(b.vel)<1.5;
    if(!loose&&(distance>10||(side===receiver?.team&&distance>2.1)))continue;
    targets.set(best.idx,meetBall(best,path,b));
  }
  return targets;
}

// Timed actions use pitch seconds, independent of the tactical decision interval.
// Replace snapshots rather than mutating them: the renderer buffers past poses.
function contest(st:State,dt:number){
  const b=st.ball, owner=b.owner===null?undefined:st.pl[b.owner];
  const active=st.pl.filter(p=>!p.isGK&&(!st.scenarioActiveIdxs||st.scenarioActiveIdxs.has(p.idx)));
  let closest:Player|undefined, gap=7;
  for(const p of active){
    if(p.jumpTime!==undefined){
      p.jumpTime+=dt;
      const launch=Math.sqrt(19.62*(p.profile?.air.leap??45)/100);
      p.jumpY=Math.max(0,p.jumpTime*(launch-4.905*p.jumpTime));
      if(p.jumpY===0)p.jumpTime=undefined;
    }
    p.passAndMoveTimer=Math.max(0,p.passAndMoveTimer-dt);
    p.duelRest=Math.max(0,(p.duelRest??0)-dt);
    const m=p.motion;
    if(m){
      const expired=m.t+dt>=m.duration;
      if(m.attack && (!inControl(b,p) || (m.t<.42 && m.kind!=="cut" &&
         !active.some(d=>d.team!==p.team && !d.isGK && vdist(d.pos,p.pos)<3 && (d.pos.x-p.pos.x)*-p.team>0)))){
        p.motion=undefined;p.dt=0;continue;
      }
      p.motion=expired || (m.kind==="delay") || (m.attack && p!==owner) ? undefined : {...m,t:m.t+dt};
      if(expired && m.attack && p===owner){
        p.breakout={until:b.holdT+.86,dir:vnorm(vadd(m.dir,vscl(vperp(m.dir),m.side*.58)))};
        p.dt=0;
        const team=p.isBlue?'blue':'red';
        st.stats.dribbleSuccess[team]++;
        const stat=st.stats.playerStats[p.idx];if(stat)stat.dribbleSuccess++;
      }
    }
    if(owner && !owner.isGK && p.team!==owner.team){
      const d=vdist(p.pos,b.pos);
      if(d<gap){gap=d;closest=p}
    }
    if(!p.motion && b.free && b.shot && b.lastTouchTeam!==p.team && !p.duelRest){
      const to=vsub(p.pos,b.pos),eta=vdot(to,b.vel)/Math.max(1,vdot(b.vel,b.vel));
      const across=vsub(to,vscl(b.vel,eta));
      if(eta>0 && eta<.34 && vlen(across)<1.25 && b.z+b.vz*eta-4.9*eta*eta<1.85){
        p.motion={kind:"block",t:0,duration:.52,dir:vnorm(vscl(b.vel,-1)),side:vdot(across,vperp(b.vel))>0?1:-1};
        p.duelRest=.65;
      }
    }
  }
  if(!owner||owner.isGK||!active.includes(owner)||!closest)return;
  const p=closest,goal=v(p.team*PExt.pitchHalfW,0),toward=vnorm(vsub(goal,owner.pos));
  const goalSide=vdot(vsub(p.pos,owner.pos),toward);
  const exposed=vdist(owner.pos,b.pos);
  // A knock-on is not protected possession. Defenders can meet the rolling
  // ball before the runner reaches it, even while jockeying.
  if(b.rollTime&&exposed>.96){
    const first=active.find(q=>q.team!==owner.team&&vdist(q.pos,b.pos)<.84&&
      vdot(q.face,vsub(b.pos,q.pos))>-.28);
    if(first){
      give(b,first.idx,st.pl,st);
      first.motion=undefined;first.dt=0;
      return;
    }
  }
  if(!p.motion && goalSide>-.35 && gap<5.4){
    const intercept=vadd(b.pos,vscl(owner.vel,.14));
    const dir=vnorm(vsub(intercept,p.pos)),side=vdot(vperp(dir),vsub(b.pos,p.pos))>0?1:-1;
    const slide=gap>1.12 && gap<1.94 && exposed>.71 && vlen(owner.vel)>4.1 &&
      (vdist(goal,owner.pos)<23 || (Math.abs(owner.pos.y)>17 && goalSide<1.25)) && vdot(p.vel,dir)>-.4;
    const poke=gap<1.06 && (exposed>.62 || (gap<.61 && exposed>.31));
    if((slide||poke)&&!p.duelRest&&b.holdT>.43&&b.z<.45&&vdot(dir,p.face)>-.2){
      p.motion={kind:slide?"slide":"tackle",t:0,duration:slide?1.04:.54,dir,side};
      p.duelRest=slide?2.1:1.5;
      st.stats.tackles[p.team===-1?'blue':'red']++;
      const ps=st.stats.playerStats[p.idx];if(ps)ps.tackles++;
    }else{
      p.motion={kind:"delay",t:0,duration:.2,dir:vnorm(vsub(owner.pos,p.pos)),side};
      const cushion=clamp(1.68+.1*vlen(owner.vel)-.52*exposed,1.08,2.15);
      p.tgt=pitchClamp(vadd(intercept,vscl(toward,cushion)));
    }
  }
  // Read the marker first, then reassess the exit at foot plant.
  if(!owner.motion && !owner.duelRest && b.holdT>.32 && Math.abs(owner.pos.y)>17 &&
      (owner.role!=="DEF" || -owner.team*owner.pos.x>18) &&
      -owner.team*owner.pos.x>-8 && -owner.team*owner.pos.x<49 && inControl(b,owner) && exposed<.78 && goalSide>0 && confronting(owner,p)){
    const f=v(-owner.team,0),normal=vperp(f);
    const room=(sign:number)=>{
      const exit=vadd(owner.pos,vadd(vscl(f,3.3),vscl(normal,sign*2.6)));
      if(Math.abs(exit.y)>PExt.pitchHalfH-1)return -10;
      let r=6;
      for(const q of active)if(q.team!==owner.team)r=Math.min(r,vdist(exit,vadd(q.pos,vscl(q.vel,.45))));
      return r;
    };
    const left=room(1),right=room(-1);
    if(Math.max(left,right)<1.65)return;
    const shift=vdot(normal,p.vel),offset=vdot(normal,vsub(p.pos,owner.pos));
    const closing=-vdot(f,p.vel);
    const lean=offset+.38*shift;
    const opposite=lean>0?-1:1;
    if(Math.abs(offset)>1.12 && Math.abs(shift)<.8)return;
    const openSide=opposite>0?left:right;
    // Crossing our path from the far shoulder is different from already
    // stepping past the ball. Sell the first direction while the marker closes.
    if(Math.abs(offset)>1.55 && Math.abs(offset+.3*shift)>.75)return;
    const crossing=shift*offset<0 && Math.abs(offset)>1 && gap>2 && closing>0;
    const committed=(!crossing && Math.abs(shift)>2.1) || closing>3.6 || p.motion?.kind==="tackle";
    if(committed && openSide<1.65)return;
    const side=crossing && (shift>0?right:left)>1.65 ? -Math.sign(shift) :
      (committed || (Math.abs(shift)>.45 && openSide>=1.65))?opposite:left>right?1:-1;
    const square=Math.abs(offset)<.64 && Math.abs(shift)<.85 && Math.abs(closing)<2.2 &&
      vdot(p.face,f)<-.7 && Math.min(left,right)>1.8 && !committed;
    const moves=owner.profile?.dribble;
    const scissors=square && (moves?.scissors??99)>=80 && (owner.skillMoves??4)>=4 && owner.footParams.ballControl>=8 && vlen(owner.vel)<3.9 &&
      gap>1.55 && gap<2.7 && exposed<.74 && b.holdT>.38;
    // Keep running if the marker is backing off or has not picked a side.
    if(!scissors && !committed && !crossing &&
       (closing<-.4 || Math.abs(shift)<.65 || gap<1.35 || openSide<2))return;
    if(committed && gap<1.05)return;
    const kind=scissors?"stepover":committed || gap<1.25 || vlen(owner.vel)>6.8?"cut":"feint";
    const control=moves?moves[kind==="cut"?"cut":kind==="feint"?"body":"scissors"]:85;
    if(control<50 || (moves && kind==="stepover" && Math.random()>clamp01((control-75)/30)))return;
    owner.motion={kind,marker:p.idx,attack:true,t:0,duration:(kind==="cut"?.68:.93)*(1+(85-control)*.004),dir:f,side};
    owner.duelRest=6.5-.55*(owner.skillMoves??3);
    st.stats.dribbleAttempts[owner.team===-1?'blue':'red']++;
    const ps=st.stats.playerStats[owner.idx];if(ps)ps.dribbles++;
    logDribbleAttempt(st,owner);
  }
}

function playMotion(st:State,p:Player){
  const m=p.motion;if(!m || m.kind==="delay")return;
  const u=m.t/m.duration,b=st.ball;
  if(m.attack){
    const marker=m.marker===undefined?undefined:st.pl[m.marker];
    if(!marker || b.owner!==p.idx){p.motion=undefined;p.dt=0;return}
    const relative=vsub(marker.pos,p.pos);
    if(u<.36 && (vdot(relative,m.dir)<.25 || vlen(relative)>2.95)){
      p.motion=undefined;p.dt=0;return;
    }
    // A defender who bites early ends the fake immediately.
    const lateral=vperp(m.dir),weight=vdot(lateral,vadd(relative,vscl(marker.vel,.32)));
    if(!m.read && m.kind!=="cut" && u>.12 && (Math.abs(weight)>.65 || u>=.32)){
      const exit=Math.abs(weight)>.3?(weight>0?-1:1):m.side;
      const target=vadd(p.pos,vadd(vscl(m.dir,2.7),vscl(lateral,2.2*exit)));
      if(Math.abs(target.y)>33 || st.pl.some(q=>q.team!==p.team && q!==marker && vdist(q.pos,target)<1.6)){
        p.motion=undefined;p.dt=0;return;
      }
      p.motion={...m,side:exit,read:true,t:.34*m.duration};
    }
    const plant=m.kind==="cut"?0:.34;
    const across=u<plant?-.55:u<.68?1.15:.24;
    p.act="dribble";
    p.tgt=pitchClamp(vadd(p.pos,vscl(vadd(m.dir,vscl(vperp(m.dir),m.side*across)),4)));
    return;
  }
  p.tgt=p.pos;
  if(m.kind==="block"){
    const lateral=vperp(m.dir);
    p.tgt=vadd(p.pos,vscl(lateral,clamp(vdot(vsub(b.pos,p.pos),lateral),-.7,.7)));
    return;
  }
  const slide=m.kind==="slide";
  if(!m.hit && u>.12 && u<.51 && b.owner!==null && b.z<.43){
    const other=st.pl[b.owner],offset=vsub(b.pos,p.pos);
    const reach=slide?1.08:.94;
    if(!other.isGK && other.team!==p.team && vlen(offset)<reach && vdot(offset,m.dir)>0 &&
       Math.abs(vdot(offset,vperp(m.dir)))<.44){
      p.motion={...m,hit:true};
      other.motion=undefined;other.dt=.22;other.tgt=other.pos;
      b.kickKind=null;
      if(slide){
        b.owner=null;b.free=true;b.lastTouchTeam=p.team;b.cooldown=.18;
        b.vel=vscl(vnorm(vadd(m.dir,vscl(vperp(m.dir),m.side*.62))),6);
        b.vz=.75;b.shot=false;b.kickActive=false;
      }else give(b,p.idx,st.pl,st);
      st.stats.tackleSuccess[p.team===-1?'blue':'red']++;
      const ps=st.stats.playerStats[p.idx];if(ps)ps.tackleSuccess++;
      logTackle(st,p,other.num,true);
    }
  }
}

// First contact is chosen from the incoming trajectory and the nearest marker.
// Direction is fixed at impact so the ball cannot change its mind in mid-air.
export function receptionPlan(st:State,p:Player,foot:FootSide){
  if(!p.profile||p.isGK)return;
  const b=st.ball,{trap,build}=p.profile;
  const speed=vlen(vsub(b.vel,p.vel)),side=foot==="L"?1:-1;
  const height=b.z*180/build.height;
  let gap=3,marker:Player|undefined;
  for(const q of st.pl){
    if(q.team===p.team||!participates(st,q))continue;
    const d=vdist(p.pos,q.pos);
    if(d<gap){gap=d;marker=q}
  }
  const ahead=vlen(p.vel)>2?vnorm(p.vel):v(-p.team,0);
  const away=marker?vnorm(vsub(p.pos,marker.pos)):v(0,0);
  const dir=vnorm(vadd(ahead,vscl(away,(3-gap)*trap.direction*.005)));
  const kind=height>1.02?"chest":height>.56?"thigh":height>.24?"instep":
    marker&&speed<6&&trap.sole>=84&&vlen(p.vel)<2?"sole":
    trap.outside>=82&&side*vdot(vperp(p.face),dir)>.34?"outside":"inside";
  const precision=trap[kind];
  const duration=(kind==="chest"?.45:kind==="thigh"?.33:kind==="instep"?.23:.15)+(99-precision)*.0018;
  const distance=(kind==="sole"?.14:marker?.3:.46)+(99-precision)*.004;
  const difficulty=clamp01((speed-6)*.026+Math.abs(b.vz)*.026+
    (marker?(3-gap)*.065:0)+(height>.56?.17:0));
  return {action:{kind,time:st.time,duration,side,dir,z:b.z,distance} as NonNullable<Player["reception"]>,
    precision,difficulty};
}

// Read the dropping ball in pitch seconds. A jump commits the player even on a miss.
export function resolveAerial(st:State){
  const b=st.ball;
  if(!b.free||b.shot||b.z<1.5||b.vz>1||b.cooldown>0||
     Math.abs(b.pos.x)>P.pitchHalfW||Math.abs(b.pos.y)>P.pitchHalfH)return;
  let best=-Infinity,winner:Player|undefined;
  for(const p of st.pl){
    if(!p.profile||p.isGK||!participates(st,p)||p.motion?.kind==="slide"||
       (p.idx===b.lastKickerIdx&&pitchAge(st)<.6))continue;
    const {air,build}=p.profile, standing=build.height/100-.06;
    const delta=vsub(b.pos,p.pos),relative=vsub(b.vel,p.vel);
    const t=-vdot(delta,relative)/Math.max(1,vdot(relative,relative));
    // Keep possession if the ball will drop onto an unmarked receiver's chest.
    if(t>=0&&t<.46&&p.jumpTime===undefined&&b.z+t*(b.vz-4.905*t)<standing-.13&&
       P.pitchHalfW+p.team*p.pos.x>14&&
       !st.pl.some(q=>q.team!==p.team&&participates(st,q)&&vdist(q.pos,p.pos)<1.7))continue;
    const peak=Math.sqrt(air.leap/490.5);
    if(p.jumpTime===undefined&&t>.08&&t<=peak+.02&&b.z>standing+.15){
      const z=b.z+t*(b.vz-4.905*t);
      if(z>standing+.1&&z<standing+air.leap/100+.22&&
         vlen(vadd(delta,vscl(relative,t)))<.38+air.timing*.005)p.jumpTime=0;
    }
    const dz=b.z-standing-p.jumpY, dist=vlen(delta);
    if(Math.abs(dz)>.23||dist>.43||vdot(delta,p.face)<-.24)continue;
    const score=.004*air.timing+.002*build.width-dist-Math.abs(dz);
    if(score>best){winner=p;best=score}
  }
  if(!winner?.profile)return;
  const {air}=winner.profile, direction=-winner.team;
  const goal=v(direction*P.pitchHalfW,0);
  const shoot=vdist(goal,b.pos)<14&&vdot(winner.face,vnorm(vsub(goal,b.pos)))>-.32;
  const target=shoot?v(goal.x,rng(-2.4,2.4)):pitchClamp(vadd(b.pos,v(direction*13,b.pos.y>0?6:-6)));
  b.intendedReceiverIdx=null;
  kick(st,winner.idx,(shoot?8:6)+air.power*.105,shoot,target,false,.35+(100-air.heading)*.055,true);
}

export function update(st: State, dt: number) {
  if (st.over) {
    // ★ v10.2.0: Even after game over, keep counting down timers
    // so the result screen can detect when the FULL TIME overlay fades
    // ★ v11.9.0: Use physDt (real-time) for visual timers after game over
    if (st.screenEffect.timer > 0) {
      st.screenEffect.timer -= dt * 9;
    }
    if (st.flash > 0) {
      st.flash = Math.max(0, st.flash - dt * 2);
    }
    return;
  }
  
  // ★ v12.0.0: SPEED-MODE-INDEPENDENT SIMULATION
  //
  // ALL speed modes produce IDENTICAL simulation results.
  // speedMul is NO LONGER used inside update() for any game logic.
  // Instead, the caller (Home.tsx) controls speed by calling update() more times per frame.
  //
  // How it works:
  //   - update() always receives a FIXED dt (1/60s from caller)
  //   - Physics dt = physDt * PHYS_SCALE (constant across all modes)
  //   - Match clock dt = physDt * SIM_RATE (constant across all modes, = MID baseline 0.40)
  //   - Faster modes: caller calls update() more times per animation frame
  //   - This guarantees identical physics, AI decisions, and match outcomes
  //
  // Caller supplies baseline seconds. Convert to pitch seconds and internal clock units.
  const simDt = dt * 0.4;
  const physDt = simDt * (90 * 60 / P.matchDuration);
  const PHYS_SCALE = 1;
  dt = physDt;
  if(st.goalHold){
    st.goalHold=Math.max(0,st.goalHold-physDt);
    if(st.goalHold<1e-6)doKickOff(st);
    return;
  }
  // Keep speedMul available for replay capture timing only (not for game logic)
  const speedMul = SPEED_MULTIPLIERS[st.speed] ?? 0.40;
  
  // ★ v9.22.0: HALFTIME SCREEN - pause game during halftime show
  if (st.halftimeShow) {
    st.kickoffCountdown -= physDt;  // ★ v11.9.0: Real-time countdown (visual)
    if (st.kickoffCountdown <= 0) {
      st.halftimeShow = false;
      // ★ v9.22.0: Swap sides for second half
      // Flip all home positions (mirror X and Y) and swap team assignments
      for (const p of st.pl) {
        p.home = v(-p.home.x, -p.home.y);
        p.team = (p.team === -1 ? 1 : -1) as (-1 | 1);
        p.pos = { ...p.home };
        p.vel = v(0, 0);
        p.tgt = { ...p.home };
        p.face = v(-p.team, 0);
        p.dt = Math.random() * PExt.decisionInterval;
        p.turnDebt = 0;
        p.staminaShort = 1;
        // Reset committed runs
        p.committedRunTarget = null;
        p.committedRunTimer = 0;
      }
      // Note: sL/sR are position-based (left/right goal), not team-based
      // We use scoreBlue/scoreRed for display, so no need to swap sL/sR
      // Reset sL/sR for second half tracking
      st.sL = 0;
      st.sR = 0;
      // Reset ball to center
      st.ball.pos = v(0, 0);
      st.ball.vel = v(0, 0);
      st.ball.free = true;
      st.ball.owner = null;
      st.ball.cooldown = PExt.restartNoIntercept;
      // Second half kickoff: the OTHER team kicks off (but teams are now swapped)
      st.koSide = -st.koSide;
      st.half = 2;
      st.matchPhase = "kickoff";
      // Reset possession push
      st.possessionPush = { team: 0, duration: 0, pushLevel: 0 };
      doKickOff(st);
    }
    return;  // Don't update anything during halftime
  }
  
  // ★ v9.22.0: KICKOFF COUNTDOWN - brief pause before kickoff is taken
  if (st.kickoffReady) {
    st.kickoffCountdown -= physDt;  // ★ v11.9.0: Real-time countdown (visual)
    if (st.kickoffCountdown <= 0) {
      st.kickoffReady = false;
      st.matchPhase = "play";
    }
    return;  // Don't update during kickoff countdown
  }
  
  // Time - advance match clock using simDt (speed-scaled)
  st.time += simDt;  // ★ v11.9.0: Match clock ONLY uses simDt
  
  // ★ v9.22.0: Match clock calculation (simulation time → match minutes)
  // Each half is P.halfDuration simulation seconds = 45 match minutes
  const simTimeInHalf = st.half === 1 ? st.time : st.time - P.halfDuration;
  const matchMinInHalf = (simTimeInHalf / P.halfDuration) * P.matchMinutesPerHalf;
  st.matchClock = (st.half === 1 ? 0 : 45) + Math.min(matchMinInHalf, P.matchMinutesPerHalf);
  
  // ★ v9.22.0: HALFTIME CHECK
  if (st.half === 1 && st.time >= P.halfDuration && !st.halftimeDone) {
    st.halftimeDone = true;
    st.halftimeShow = true;
    st.matchPhase = "halftime";
    st.kickoffCountdown = P.halftimePauseDuration;  // Reuse countdown for halftime duration
    st.flash = 1.0;
    st.flashTxt = "HALF TIME";
    st.screenEffect = {
      type: "none",
      timer: P.halftimePauseDuration,
      text: "HALF TIME",
      playerNum: 0,
      team: 0,
    };
    return;
  }
  
  // ★ v9.22.0: FULLTIME CHECK
  if (st.time >= P.matchDuration) {
    st.over = true;
    st.matchPhase = "fulltime";
    st.flash = 1.0;
    st.flashTxt = "FULL TIME";
    st.screenEffect = {
      type: "none",
      timer: 3.0,
      text: "FULL TIME",
      playerNum: 0,
      team: 0,
    };
    return;
  }
  
  // Flash - visual effect, always real-time
  if (st.flash > 0) st.flash = Math.max(0, st.flash - physDt * 2);
  
  // ★ v9.9.0: Update action log TTL - visual, always real-time
  updateLogTTL(st, physDt);
  
  // ★ v9.11.0: Update screen effect timer - visual, always real-time
  if (st.screenEffect.timer > 0) {
    st.screenEffect.timer -= physDt;
    if (st.screenEffect.timer <= 0) {
      st.screenEffect = { type: "none", timer: 0, text: "", playerNum: 0, team: 0 };
    }
  }
  
  if(st.whistle){restartFoul(st,dt);return}
  // ★ v11.16.0: Set piece animation system (replaces static pause)
  // Phases: walk -> setup -> windup -> kick -> done
  // All timers use dt (speedMul-scaled), so V.FAST = fast animations
  if (st.setPieceRestart) {
    for(const p of st.pl){p.motion=undefined;p.arm=undefined;p.grip=0}
    const sp = st.setPieceRestart;
    sp.timer += dt;
    
    // Phase durations (in simulation seconds, scaled by speedMul)
    const WALK_DUR   = 0.60;  // Taker runs to ball position
    const SETUP_DUR  = 0.20;  // Taker places ball (brief pause)
    const WINDUP_DUR = 0.35;  // Throw windup / kick run-up
    const KICK_DUR   = 0.05;  // Actual kick/throw moment
    
    const taker = sp.takerIdx >= 0 ? st.pl[sp.takerIdx] : null;
    
    // Move ALL players toward their targets during set piece
    for (const p of st.pl) {
      const desired = vsub(p.tgt, p.pos);
      const dist = vlen(desired);
      if (dist > 0.2) {
        const moveSpd = P.moveSpeed * (p.idx === sp.takerIdx ? 1.0 : 0.85);
        const step = Math.min(dist, moveSpd * dt);
        p.pos = vadd(p.pos, vscl(vnorm(desired), step));
        p.face = vnorm(desired);
        updatePlayerFeet(p, dt);
      }
    }
    // Keep ball at restart position until kick phase
    if (sp.phase !== "kick") {
      st.ball.pos = { ...sp.pos };
    }
    
    // Phase transitions
    if (sp.phase === "walk") {
      // Taker walks/runs to ball position
      if (taker) {
        const distToBall = vdist(taker.pos, sp.pos);
        // Advance when taker reaches ball OR timer expires
        if (distToBall < 1.5 || sp.timer >= WALK_DUR) {
          sp.phase = "setup";
          sp.timer = 0;
          // Snap taker to ball position
          if (taker) {
            taker.pos = pitchClamp(sp.pos);
            taker.tgt = { ...taker.pos };
            taker.act = "idle";
            // Face toward field
            if (sp.kind === "THROWIN") {
              taker.face = v(-sp.team, 0);
            } else if (sp.kind === "CORNER") {
              const goalX = -sp.team * PExt.pitchHalfW;
              taker.face = vnorm(vsub(v(goalX, 0), taker.pos));
            } else {
              taker.face = v(-sp.team, 0);
            }
          }
          // Log: player has arrived at ball
          if (!sp.logEmitted) {
            sp.logEmitted = true;
            const takerName = taker ? (taker.cardName || `#${taker.num}`) : "";
            if (sp.kind === "THROWIN") {
              emitLog(st, {
                time: st.time, team: sp.team,
                playerNum: taker?.num ?? 0, playerRole: taker?.posLabel ?? "",
                action: "pass",
                detail: `${takerName} ボールを拾った！ スローインの構え`,
                success: true, excitement: 0,
              });
            } else if (sp.kind === "GOALKICK") {
              emitLog(st, {
                time: st.time, team: sp.team,
                playerNum: taker?.num ?? 1, playerRole: "GK",
                action: "pass",
                detail: `${takerName} ゴールエリアにボールをセット！`,
                success: true, excitement: 0,
              });
            }
          }
        }
      } else {
        // No taker found, skip to setup
        sp.phase = "setup";
        sp.timer = 0;
      }
    } else if (sp.phase === "setup") {
      // Brief pause - taker places ball
      if (sp.timer >= SETUP_DUR) {
        sp.phase = "windup";
        sp.timer = 0;
        sp.throwArmAngle = 0;
        sp.kickRunProgress = 0;
      }
    } else if (sp.phase === "windup") {
      // Windup animation
      const progress = Math.min(1.0, sp.timer / WINDUP_DUR);
      if (sp.kind === "THROWIN") {
        // Arms raise above head
        sp.throwArmAngle = progress;
      } else {
        // Kick run-up
        sp.kickRunProgress = progress;
        // Taker takes a step back/aside for run-up
        if (taker && progress < 0.5) {
          const runupOffset = vscl(taker.face, -1.5 * (0.5 - progress) * 2);
          taker.pos = pitchClamp(vadd(sp.pos, runupOffset));
        }
      }
      if (sp.timer >= WINDUP_DUR) {
        sp.phase = "kick";
        sp.timer = 0;
        // Log windup complete
        if (taker) {
          const takerName = taker.cardName || `#${taker.num}`;
          if (sp.kind === "THROWIN") {
            emitLog(st, {
              time: st.time, team: sp.team,
              playerNum: taker.num, playerRole: taker.posLabel ?? "",
              action: "pass",
              detail: `${takerName} 両手を上げてスローイン！`,
              success: true, excitement: 0,
            });
          } else if (sp.kind === "GOALKICK") {
            emitLog(st, {
              time: st.time, team: sp.team,
              playerNum: taker.num, playerRole: "GK",
              action: "pass",
              detail: `${takerName} 助走をつけてキックの構え！`,
              success: true, excitement: 0,
            });
          } else if (sp.kind === "CORNER") {
            emitLog(st, {
              time: st.time, team: sp.team,
              playerNum: taker.num, playerRole: taker.posLabel ?? "MF",
              action: "pass",
              detail: `${takerName} コーナーにボールをセット！ クロスの構え`,
              success: true, excitement: 1,
            });
          }
        }
      }
    } else if (sp.phase === "kick") {
      // ★ v11.21.0: Increment fwdWaitTimer for GOALKICK FWD wait
      // ★ v11.36.0: Use physDt * PHYS_SCALE (not dt) so VFAST doesn't timeout in 1 frame
      // dt = physDt * speedMul * PHYS_SCALE, so using dt would make VFAST timeout 5x faster
      if (sp.kind === "GOALKICK") {
        sp.fwdWaitTimer += physDt * PHYS_SCALE;
      }
      // Actual kick/throw - execute the set piece
      if (sp.timer >= KICK_DUR) {
        // Snap taker to ball
        if (taker) {
          taker.pos = pitchClamp(sp.pos);
          taker.tgt = { ...taker.pos };
          taker.act = "idle";
        }
        const priorKick = st.ball.kickSeq;
        runSetPiece(st);
        // Only keep a goal kick pending while the keeper waits for teammates.
        if (st.ball.kickSeq !== priorKick || sp.kind !== "GOALKICK" || sp.fwdWaitTimer >= 3) {
          st.setPieceRestart = null;
        } else {
          sp.timer = 0;
        }
        return;
      }
    }
    
    // Update action log TTL
    updateLogTTL(st, physDt);
    // Update screen effect
    if (st.screenEffect.timer > 0) {
      st.screenEffect.timer -= physDt;
      if (st.screenEffect.timer <= 0) {
        st.screenEffect = { type: "none", timer: 0, text: "", playerNum: 0, team: 0 };
      }
    }
    // Update flash
    if (st.flash > 0) st.flash = Math.max(0, st.flash - physDt * 2);
    return;
  }
  
  // Legacy pause (for fouls, goals, etc.)
  if (st.paused) {
    st.pauseT -= physDt;
    if (st.pauseT <= 0) {
      st.paused = false;
      doKickOff(st);
    }
    return;
  }
  
  // Trail
  if (st.trail) {
    st.trail.t -= dt;
    if (st.trail.t <= 0) st.trail = null;
  }
  
  // ★ v9.7.0: Ball trail dots - emit when ball is in flight
  // ★ v11.5.0: Record spinX and z for curve visualization
  if (st.ball.free && vlen(st.ball.vel) > 2.0) {
    st.ballTrail.push({ pos: { ...st.ball.pos }, t: 0.6, spinX: st.ball.spinX, z: st.ball.z });
    // Limit trail length (more dots for better curve visualization)
    if (st.ballTrail.length > 45) st.ballTrail.shift();
  }
  // Decay trail dots
  for (let i = st.ballTrail.length - 1; i >= 0; i--) {
    st.ballTrail[i].t -= dt;
    if (st.ballTrail[i].t <= 0) st.ballTrail.splice(i, 1);
  }
  
  // ★ v8.7.4: Counter-press timer decrement
  if (st.turnoverT > 0) {
    st.turnoverT = Math.max(0, st.turnoverT - dt);
    if (!st.turnoverT) st.turnoverTeam=0;
  }
  
  // ★ v9.10.0: Update possession push level
  // Track team possession including ball in flight from team's kick
  {
    let possTeam = 0;
    if (st.ball.owner !== null) {
      possTeam = st.pl[st.ball.owner].team;
    } else if (st.ball.free && st.ball.kickTeam !== 0) {
      // Ball is in flight from a team's kick - still counts as their possession
      possTeam = st.ball.kickTeam;
    }
    
    if (possTeam !== 0 && possTeam === st.possessionPush.team) {
      // Same team still has possession - increase push
      st.possessionPush.duration += dt;
      // ★ v9.13.0: Push level ramps up over 2 seconds (was 4s) for faster team advance
      st.possessionPush.pushLevel = Math.min(1.0, st.possessionPush.duration / 2.0);
    } else if (possTeam !== 0) {
      // Different team has possession - reset
      st.possessionPush.team = possTeam;
      st.possessionPush.duration = 0;
      st.possessionPush.pushLevel = 0;
    } else {
      // ★ v9.13.0: No possession - very slow decay (was dt*0.3, now dt*0.1)
      st.possessionPush.pushLevel = Math.max(0, st.possessionPush.pushLevel - dt * 0.1);
      st.possessionPush.duration = Math.max(0, st.possessionPush.duration - dt * 0.1);
    }
  }
  
  // ★ Stack detection: Check if ball is stuck in same position
  const ballMoveDist = vdist(st.ball.pos, st.stackDetection.lastBallPos);
  if (ballMoveDist < 0.5) {
    // Ball hasn't moved much
    st.stackDetection.stableTime += dt;
    if (st.stackDetection.stableTime > 2.0) {
      // Ball stuck for 2+ seconds - stack detected
      st.stackDetection.isStacked = true;
    }
  } else {
    // Ball moved - reset
    st.stackDetection.stableTime = 0;
    st.stackDetection.isStacked = false;
    st.stackDetection.lastBallPos = { ...st.ball.pos };
  }
  
  // ★ v8.7.4: Track attacking third possession streaks
  let b = st.ball;
  if (b.owner !== null) {
    const owner = st.pl[b.owner];
    const ax = b.pos.x * (-owner.team);
    const w = PExt.pitchHalfW;
    const isAttThird = ax >= (w * 0.4);  // v10.0.0: attacking half (ax >= 21m)
    const isPhaseB = ax >= (w * 0.4);  // v10.0.0: Phase B threshold consistent
    
    if (isAttThird) {
      // In attacking third - accumulate frames
      if (owner.team === -1) {
        st.stats.attPossStreakFrames.blue++;
      } else {
        st.stats.attPossStreakFrames.red++;
      }
    }
    
    // ★ v8.7.5: Track Phase B eligible frames (distToGoal < 7.5)
    if (isPhaseB) {
      const gc = v(-owner.team * PExt.pitchHalfW, 0);
      const distToGoal = vdist(owner.pos, gc);
      if (distToGoal < 7.5) {
        if (owner.team === -1) {
          st.stats.phaseBEligibleFrames.blue++;
        } else {
          st.stats.phaseBEligibleFrames.red++;
        }
      }
    }
  }
  
  // Set piece animation
  if (st.setPiece) {
    st.setPiece.timer += physDt;  // Visual animation, always real-time
    // Set piece logic omitted for brevity
    return;
  }
  
  b = st.ball;  // Re-assign for clarity
  
  // ★ v10.3.0: Heatmap initialization (first frame)
  if (st.heatmaps.length === 0 && st.pl.length > 0) {
    st.heatmaps = st.pl.map(p => ({
      playerIdx: p.idx,
      team: p.team,
      num: p.num,
      cardName: p.cardName,
      posLabel: p.posLabel,
      offBall: [],
      onBall: [],
    }));
  }

  // ★ v10.3.0: Heatmap off-ball sampling (every 15 frames ~= 0.25s at 60fps)
  // ★ v10.6.0: Side normalization - in 2nd half, teams are swapped so we flip coordinates
  // to ensure all data is recorded as if the player always attacks in the same direction.
  // In 1st half: team=-1 attacks right (+x), team=1 attacks left (-x)
  // In 2nd half: teams are swapped, so we need to flip x and y to normalize
  const isSecondHalf = st.half === 2;
  const HEATMAP_SAMPLE_INTERVAL = 15;
  st.heatmapSampleCounter++;
  if (st.heatmapSampleCounter >= HEATMAP_SAMPLE_INTERVAL) {
    st.heatmapSampleCounter = 0;
    const PH = PExt.pitchHalfH;  // ~34m
    const PW = PExt.pitchHalfW;  // ~52.5m
    for (const p of st.pl) {
      const hm = st.heatmaps[p.idx];
      if (!hm) continue;
      if (st.ball.owner !== p.idx) {
        // Off-ball: normalize to 0-1 range
        let nx = (p.pos.x + PW) / (PW * 2);
        let ny = (p.pos.y + PH) / (PH * 2);
        // ★ v10.6.0: Flip coordinates in 2nd half to normalize sides
        if (isSecondHalf) {
          nx = 1 - nx;
          ny = 1 - ny;
        }
        hm.offBall.push({ x: Math.max(0, Math.min(1, nx)), y: Math.max(0, Math.min(1, ny)) });
        // Limit to 2000 samples per player
        if (hm.offBall.length > 2000) hm.offBall.shift();
      }
    }
  }

  // ★ v12.2.0: Goal replay buffer - capture at fixed MATCH-CLOCK rate
  // Capture based on simDt (match clock progression) instead of wall-clock.
  // This ensures ALL speed modes produce the SAME number of replay frames
  // per unit of match time, so low-speed playback is always smooth.
  //
  // Target: ~30 frames per MID-speed second of wall time
  //   At MID: simDt per update ≈ (1/60)/2 * 0.40 = 0.00333 match-seconds
  //   30fps wall → capture every 1/30 wall-sec → every ~10 updates
  //   In match-time: 10 * 0.00333 = 0.0333 match-seconds per capture
  //   So REPLAY_SIM_INTERVAL = 1/30 (match-seconds between captures)
  //
  // At VFAST: simDt is the same per update (0.00333), but update() is called
  // 5x more per wall-second → 5x more captures per wall-second → same density
  // per match-second → smooth playback at any speed.
  st.replayWallTimeAccum += simDt;  // ★ v12.2.0: accumulate MATCH time, not wall time
  const REPLAY_SIM_INTERVAL = 1 / 60;  // ★ v12.4.0: capture every 1/60th of a match-second (doubled density for smooth low-speed replay)
  if (st.replayWallTimeAccum >= REPLAY_SIM_INTERVAL) {
    st.replayWallTimeAccum -= REPLAY_SIM_INTERVAL;
    const frame = {
      players: st.pl.map(p => ({ x: p.pos.x, y: p.pos.y, team: p.team, num: p.num, isGK: p.isGK, face: { x: p.face.x, y: p.face.y }, act: p.act })),
      ball: { x: st.ball.pos.x, y: st.ball.pos.y, z: st.ball.z, free: st.ball.free, owner: st.ball.owner },
      trail: st.ballTrail.map(t => ({ pos: { x: t.pos.x, y: t.pos.y }, t: t.t })),
      matchClock: st.matchClock,
      scoreBlue: st.scoreBlue,
      scoreRed: st.scoreRed,
      // ★ v11.28.0: Full-fidelity snapshots for render() reuse
      plSnap: st.pl.map(p => ({ ...p, pos: { x: p.pos.x, y: p.pos.y }, vel: { x: p.vel.x, y: p.vel.y }, face: { x: p.face.x, y: p.face.y }, home: { x: p.home.x, y: p.home.y }, leftFoot: { ...p.leftFoot, pos: { x: p.leftFoot.pos.x, y: p.leftFoot.pos.y }, offset: { x: p.leftFoot.offset.x, y: p.leftFoot.offset.y }, animOffset: { x: p.leftFoot.animOffset.x, y: p.leftFoot.animOffset.y } }, rightFoot: { ...p.rightFoot, pos: { x: p.rightFoot.pos.x, y: p.rightFoot.pos.y }, offset: { x: p.rightFoot.offset.x, y: p.rightFoot.offset.y }, animOffset: { x: p.rightFoot.animOffset.x, y: p.rightFoot.animOffset.y } }, passAndMoveTarget: { x: p.passAndMoveTarget.x, y: p.passAndMoveTarget.y }, committedRunTarget: p.committedRunTarget ? { x: p.committedRunTarget.x, y: p.committedRunTarget.y } : null, gkPunchDir: p.gkPunchDir ? { x: p.gkPunchDir.x, y: p.gkPunchDir.y } : null })),
      ballSnap: { ...st.ball, pos: { x: st.ball.pos.x, y: st.ball.pos.y }, vel: { x: st.ball.vel.x, y: st.ball.vel.y }, prevPos: { x: st.ball.prevPos.x, y: st.ball.prevPos.y } },
      actionLogSnap: st.actionLog.map(e => ({ ...e })),
      timeSnap: st.time,
      halfSnap: st.half,
      matchPhaseSnap: st.matchPhase,
      flashSnap: st.flash,
      flashTxtSnap: st.flashTxt,
    };
    st.replayBuffer.push(frame);
    // ★ v12.4.0: Buffer size in match-time seconds
    // 60 captures per match-second × 10 match-seconds of buildup = 600 frames
    const MAX_BUFFER = 600;
    if (st.replayBuffer.length > MAX_BUFFER) st.replayBuffer.shift();
  }

  // A. AI decisions
  // ★ v8.7.7 Patch 1: Randomize evaluation order to eliminate index bias
  const evalOrder = Array.from({length: st.pl.length}, (_, i) => i);
  for (let i = evalOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [evalOrder[i], evalOrder[j]] = [evalOrder[j], evalOrder[i]];
  }
  
  // ★ v11.20.0: Update GK animation timers (dt-based, speed-scaled)
  for (const p of st.pl) {
    if (p.isGK && p.gkAnimTimer > 0) {
      p.gkAnimTimer -= dt;
      if (p.gkAnimTimer < 0) p.gkAnimTimer = 0;
    }
  }
  
  shoulder(st,dt);
  if(st.whistle)return;
  contest(st,dt);
  for(const p of st.pl)if(p.motion && (!st.scenarioActiveIdxs||st.scenarioActiveIdxs.has(p.idx)))playMotion(st,p);
  for (const i of evalOrder) {
    // ★ scenario mode: skip AI for players not in active set
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
    const p = st.pl[i];
    if(p.motion)continue
    p.dt -= dt;
    if (p.dt <= 0) {
      // ★ v11.19.0: Store actual elapsed dt for timer decrements inside decide functions
      st.aiDecisionDt = dt + (p.dt < 0 ? -p.dt : 0);
      p.dt = PExt.decisionInterval;  // Fixed physics-time interval (0.25s)
      if (b.owner === i) {
        // The tactical clock cannot skip the first touch on a newly won ball.
        const control=p.footParams.ballControl/10;
        const settle=Math.max(.28-.14*control,p.reception?.duration??0);
        if(!p.isGK && b.holdT<settle){
          p.act="move";p.tgt=vadd(p.pos,vscl(p.vel,.18));
          p.dt=settle-b.holdT;
        }else decideHasBall(st, i);
      } else {
        decideNoBall(st, i);
      }
    }
  }
  
  for(const g of st.pl)if(g.isGK && (!st.scenarioActiveIdxs||st.scenarioActiveIdxs.has(g.idx))){
    if(g.gkAnimState==="punch" && g.gkAnimTimer<=0)g.gkAnimState="none";
    positionKeeper(st,g,dt);
  }
  // B. Ball physics
  if (b.free) {
    // v8.8.3: Store previous position for line-segment collision detection
    b.prevPos = { ...b.pos };
    
    const previousZ=b.z;
    advanceFlight(b,dt,true);
    // Cooldown
    if (b.cooldown > 0) {
      b.cooldown -= dt;
    }
    
    // ★ v11.29.0: SHOT DEFLECTION by outfield defenders
    // When a shot passes through a defender's body area, deflect it (change direction)
    // This simulates real soccer: defenders block shots with their bodies
    if (Math.abs(b.pos.x)<P.pitchHalfW+BALL_R && b.shot && b.free && b.cooldown <= 0 && b.z < 1.8) {
      for (let i = 0; i < st.pl.length; i++) {
        // ★ scenario mode: skip inactive players from shot deflection
        if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
        const dp = st.pl[i];
        if (dp.isGK) continue; // GK handled separately
        if (dp.team === b.lastTouchTeam) continue; // Don't deflect own team's shots (own goals are rare)
        const dBody = vdist(dp.pos, b.pos);
        if (dBody < (dp.motion?.kind==="block" && b.z<.65 ? .91 : .75)) { // Body collision radius ~0.75m
          const ballSpd = vlen(b.vel);
          // Determine if it's a hand/arm area (lateral to body, above waist)
          const toBall = vsub(b.pos, dp.pos);
          const bodyFwd = dp.face;
          const bodyRight = vperp(bodyFwd);
          const lateralComponent = Math.abs(vdot(toBall, bodyRight));
          const isHandArea = lateralComponent > 0.35 && b.z > 0.3 && b.z < 1.4;
          
          if (isHandArea && Math.random() < 0.35) {
            // HANDBALL - award FK to attacking team
            const attackTeam = b.lastTouchTeam;
            const fkPos = { ...dp.pos };
            // Award a local restart. A goal already across the line takes precedence.
            const taker=nearestOutfield(st,fkPos,attackTeam);
            if(taker<0)continue;
            st.whistle={left:2.6,taker,spot:fkPos};
            b.free=b.shot=b.kickActive=false;b.owner=taker;
            b.vel=v(0,0);b.pos=fkPos;b.z=b.vz=0;
            const dpName = dp.cardName ?? `#${dp.num}`;
            const teamStr = attackTeam === -1 ? "Blue" : "Red";
            emitLog(st, { time: st.time, team: dp.team, playerNum: dp.num, playerRole: dp.role, action: "foul" as any, detail: `ハンド！${dpName}の手に当たる！${teamStr}にFK。`, success: false, excitement: 1 });
            break;
          } else {
            // BODY BLOCK - deflect the ball
            // Deflection direction: reflect off body surface with randomness
            const inDir = vnorm(b.vel);
            const normal = vnorm(toBall); // Normal from body center to ball
            // Reflect: r = d - 2(d·n)n
            const dot = vdot(inDir, normal);
            const reflectDir = vsub(inDir, vscl(normal, 2 * dot));
            // Add random scatter (blocked shots are unpredictable)
            const scatter = v(rng(-0.4, 0.4), rng(-0.4, 0.4));
            const deflectDir = vnorm(vadd(reflectDir, scatter));
            const deflectSpd = ballSpd * rng(0.3, 0.65); // Loses 35-70% speed on block
            b.vel = vscl(deflectDir, deflectSpd);
            b.kickActive=false;
            b.intendedReceiverIdx=null;
            b.vz = Math.max(0, b.vz * 0.3);
            b.shot = false; // No longer a shot after deflection
            b.cooldown = 0.2;
            b.lastTouchTeam = dp.team;
            // Trigger block animation
            const blockFoot = vdist(dp.leftFoot.pos, b.pos) < vdist(dp.rightFoot.pos, b.pos) ? dp.leftFoot : dp.rightFoot;
            if (blockFoot.animTimer <= 0) {
              blockFoot.animTimer = PExt.footTackleLungeDuration;
              blockFoot.animType = "tackle";
              blockFoot.animOffset = vscl(normal, PExt.footTackleLungeDist * 1.5);
            }
            const dpName = dp.cardName ?? `#${dp.num}`;
            const blockExcitement = ballSpd > 15.0 ? 1 : 0;
            const blockDetail = ballSpd > 15.0
              ? `${dpName}がシュートをブロック！ボールの方向が変わった！`
              : `${dpName}がシュートを身体でブロック。`;
            emitLog(st, { time: st.time, team: dp.team, playerNum: dp.num, playerRole: dp.role, action: "tackle", detail: blockDetail, success: true, excitement: blockExcitement });
            break;
          }
        }
      }
    }
    
    // Interception - find closest player within radius
    // ★ v8.9.0: Use foot distance for interception (closer foot counts)
    // ★ v9.4.0: Airborne balls (z > 1.5m) cannot be intercepted on the ground
    // ★ v11.32.1: Shot balls are handled by GK save logic only (not interception)
    if(st.whistle)return;
    keeperContact(st,previousZ);
    if(b.free)hitFrame(b,previousZ);
    // A shot that has rolled to walking pace is a loose ball again.
    if (b.shot && b.z === 0 && b.vz === 0 && vlen(b.vel)<1.5) {
      b.shot=false;
      b.kickActive=false;
      b.intendedReceiverIdx=null;
    }
    resolveAerial(st);
    const canIntercept = b.free && b.z < 1.5 && !b.shot && Math.abs(b.pos.x)<P.pitchHalfW+BALL_R; // Ball must be below head height and not a shot
    if (canIntercept) {
      let closestIdx = -1;
      let minD = Infinity;
      
      for (let i = 0; i < st.pl.length; i++) {
        // ★ scenario mode: skip inactive players from interception
        if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
        const p = st.pl[i];
        // ★ v10.2.0: Per-player intercept radius
        if(p.motion?.kind==="slide")continue;
        if(b.kickActive && p.idx===b.lastKickerIdx && pitchAge(st)<.55 && vlen(b.vel)>2)continue;
        if(p.isGK && (b.gkPunchedT>0 || b.z>.55))continue;
        const pInterceptR = PExt.interceptRadius * (p.cardMods?.interceptRadius ?? 1.0);
        // v8.9.0: Use foot distance if available, fallback to body distance
        const dBody = vdist(p.pos, b.pos);
        // v8.9.0: Use foot distance if available, fallback to body distance
        const dLeftFoot = p.leftFoot ? vdist(p.leftFoot.pos, b.pos) : dBody;
        const dRightFoot = p.rightFoot ? vdist(p.rightFoot.pos, b.pos) : dBody;
        const d = Math.min(dBody, dLeftFoot, dRightFoot);
        // ★ v11.36.0: For stopped balls, expand intercept radius by player's movement range
        // In VFAST, dt=0.90s/frame so players move 8.1m/frame and may overshoot stopped balls
        // Expand radius proportional to player speed * dt to ensure stopped balls are always picked up
        // No expansion - use original intercept radius
        // Lock out the releasing player, not a teammate already meeting a low pass.
        const front=vdot(vsub(b.pos,p.pos),p.face);
        if(p.profile&&!p.isGK){
          if(p.jumpY>.16)continue;
          const height=b.z*180/p.profile.build.height;
          if(height>1.57||height>.54&&(dBody>.51||front<-.22||b.vz>2.5))continue;
          if(height>.22&&dBody>.71)continue;
          if(height>.22&&b.cooldown>0)continue;
        }
        const playable=vlen(b.vel)<7 && b.z<.42 && front>-.05 && dBody<.96 && !p.isGK;
        if(b.cooldown>0 && (!playable || p.idx===b.lastKickerIdx ||
            (!b.kickActive && vlen(b.vel)>7) || (b.kickActive && pitchAge(st)<.055)))continue;
        const expandedR=playable?Math.max(.96,pInterceptR):pInterceptR;
        // Update if this player is within their intercept radius and closer than current best
        if (d < expandedR && d < minD) {
          minD = d;
          closestIdx = i;
        }
        // Tie-breaking: if same distance (within 0.1mm), coin flip
        else if (Math.abs(d - minD) < 0.0001) {
          if (Math.random() < 0.5) {
            closestIdx = i;
          }
        }
      }
      
      // Give ball to the closest player found
      if (closestIdx !== -1) {
        // ★ v8.9.1: Trigger tackle/intercept foot animation
        const interceptor = st.pl[closestIdx];
        if (!interceptor.profile && interceptor.leftFoot && interceptor.rightFoot) {
          // Determine which foot is closer to the ball
          const dL = vdist(interceptor.leftFoot.pos, b.pos);
          const dR = vdist(interceptor.rightFoot.pos, b.pos);
          const tackleFoot = dL < dR ? interceptor.leftFoot : interceptor.rightFoot;
          const lungeDir = vnorm(vsub(b.pos, interceptor.pos));
          tackleFoot.animTimer = PExt.footTackleLungeDuration;
          tackleFoot.animType = "tackle";
          tackleFoot.animOffset = vscl(lungeDir, PExt.footTackleLungeDist);
        }
        
        // ★ v9.15.0: Trap difficulty based on ball speed, lob, and receiving foot
        const ballSpeed = vlen(b.vel);
        const isLobbed = b.lob > 0.3 || b.z > 0.5;
        const isIntercept = b.kickTeam !== 0 && interceptor.team !== b.kickTeam;
        
        // Determine which foot receives the ball
        const dLF = interceptor.leftFoot ? vdist(interceptor.leftFoot.pos, b.pos) : 999;
        const dRF = interceptor.rightFoot ? vdist(interceptor.rightFoot.pos, b.pos) : 999;
        const receiveFoot: FootSide = dLF < dRF ? "L" : "R";
        const isDominantFoot = receiveFoot === interceptor.footParams.dominantFoot;
        
        // Trap difficulty calculation:
        // - Fast ball (>15 m/s): harder to control
        // - Lofted ball: harder to trap (bouncing)
        // - Weak foot: harder to trap
        // - Intercept (opponent's pass): harder to control
        let trapDifficulty = 0;
        
        // Speed factor: 0 at 5m/s, 0.3 at 15m/s, 0.6 at 25m/s
        trapDifficulty += Math.max(0, (ballSpeed - 5.0) * 0.03);
        
        // Lob factor: floating balls are much harder to trap
        if (isLobbed) trapDifficulty += 0.25;
        
        // Weak foot factor
        if (!isDominantFoot) {
          const weakAccuracy = interceptor.footParams.weakFootAccuracy / 10;
          trapDifficulty += (1.0 - weakAccuracy) * 0.2;
        }
        
        // Intercept factor: cutting opponent's pass is harder
        if (isIntercept) trapDifficulty += 0.15;
        
        // Ball control stat reduces difficulty
        const controlMod = (interceptor.footParams.ballControl || 5) / 10;
        trapDifficulty *= (1.0 - controlMod * 0.5); // Good control halves difficulty
        
        const plan=receptionPlan(st,interceptor,receiveFoot);
        const body=plan&&(plan.action.kind==="chest"||plan.action.kind==="thigh");
        if(plan){
          const weak=body||isDominantFoot?0:(1-interceptor.footParams.weakFootAccuracy/10)*.22;
          trapDifficulty=(plan.difficulty+(isIntercept?.12:0))*(1.12-plan.precision*.009)+weak;
          interceptor.reception=plan.action;
        }
        // Clamp to [0, 0.8]
        trapDifficulty = Math.min(0.8, Math.max(0, trapDifficulty));
        
        // Trap result: if random < trapDifficulty, bad trap (ball bounces away slightly)
        if(ballSpeed<3 && b.z<.25)trapDifficulty=0;
        if (Math.random() < trapDifficulty) {
          // ★ v9.15.0: Bad trap - ball bounces away from player
          // Trigger trap animation on the receiving foot
          const trapFoot = receiveFoot === "L" ? interceptor.leftFoot : interceptor.rightFoot;
          if (!body && trapFoot) {
            trapFoot.animTimer = 0.30;
            trapFoot.animType = "trap";
            const toBall = vnorm(vsub(b.pos, interceptor.pos));
            trapFoot.animOffset = vscl(toBall, 0.20);
          }
          // A poor touch deflects at the point of contact. Preserve tangential
          // velocity rather than respawning the ball across the receiver.
          const normal = vnorm(vsub(b.pos,interceptor.pos));
          const reflected = vsub(b.vel,vscl(normal,1.4*Math.min(0,vdot(b.vel,normal))));
          const bounceDir = vnorm(vadd(reflected,v(rng(-.9,.9),rng(-.9,.9))));
          const bounceSpeed = 2.0 + ballSpeed * 0.15; // Faster ball = faster bounce
          
          // Don't give the ball - let it bounce free
          b.vel = vscl(bounceDir, bounceSpeed);
          b.vz = isLobbed ? clamp(-b.vz*.25,-1.5,1.5) : 0;
          b.cooldown = 0.1; // Brief cooldown so same player can recover
          b.lastTouchTeam = interceptor.team;
          b.free = true;
          b.lob = 0;
          
          // Still settle kick tracking
          if (b.kickActive) {
            const team = b.kickTeam === -1 ? 'blue' : 'red';
            const sameTeam = (interceptor.team === b.kickTeam);
            if (b.kickKind === "PASS" && sameTeam) {
              st.stats.passSuccess[team]++; // Pass reached teammate but trap failed
            } else if (b.kickKind === "LONG" && sameTeam) {
              st.stats.longPassSuccess[team]++;
            }
            b.kickActive = false;
          }
          
          // ★ v9.15.0: Log trap failure
          logTrapFail(st, interceptor, receiveFoot);
        } else {
          // Good trap - normal give
          // ★ v9.15.0: Trigger trap animation on the receiving foot
          const trapFootGood = receiveFoot === "L" ? interceptor.leftFoot : interceptor.rightFoot;
          if (!body && trapFootGood) {
            trapFootGood.animTimer = 0.25;
            trapFootGood.animType = "trap";
            const toBallDir = vnorm(vsub(b.pos, interceptor.pos));
            trapFootGood.animOffset = vscl(toBallDir, 0.15);
          }
          give(b, closestIdx, st.pl, st);
          if(plan){
            interceptor.reception=plan.action;
            interceptor.dt=0;
          }
        }
      }
    }
    
    if (PExt.outEnabled && Math.abs(b.pos.y) >= PExt.pitchHalfH) {
      // ★ 修正: throwInInset を適用し、境界線ぴったりに配置されることによる即時アウト判定を防ぐ
      const outY = Math.sign(b.pos.y) * (PExt.pitchHalfH - PExt.throwInInset);
      const outX = clamp(b.pos.x, -PExt.pitchHalfW + PExt.throwInInset, PExt.pitchHalfW - PExt.throwInInset);
      const restartTeam = -b.lastTouchTeam;

      st.stats.throwIns += 1;

      // Pass miss detection
      const byPassMiss =
        (b.lastKickTeam === b.lastTouchTeam) &&
        (b.lastKickType === "PASS" || b.lastKickType === "LONG");
      if (byPassMiss) st.stats.throwInsFromPassMiss += 1;

      stopForSetPiece(st, "THROWIN", restartTeam, v(outX, outY));
      return;
    }

    // 2) Goal-line out (not a goal) => corner or goal kick
    // Interpolate the crossing, instead of testing the ball at the back of the net.
    const crossed=Math.abs(b.pos.x)>=P.pitchHalfW+BALL_R;
    const fraction=crossed?clamp((Math.sign(b.pos.x)*(P.pitchHalfW+BALL_R)-b.prevPos.x)/(b.pos.x-b.prevPos.x||1),0,1):1;
    const crossing=vlerp(b.prevPos,b.pos,fraction);
    if(crossed)crossing.x=Math.sign(b.pos.x)*(P.pitchHalfW+BALL_R);
    const lineZ=previousZ+(b.z-previousZ)*fraction;
    const g=checkGoal(crossing,lineZ);
    if(crossed){
      b.pos=crossing;b.z=lineZ;
      st.lineExit={time:st.time,pos:{...crossing},z:lineZ};
    }
    if (PExt.outEnabled && crossed && !g) {
      const goalSide = Math.sign(b.pos.x);
      const outYSide = Math.sign(b.pos.y)||1; // 出たY方向の符号を保持
      const defendingTeam = goalSide;
      const last = b.lastTouchTeam;

      if (last === defendingTeam) {
        // defender touched last => corner for attackers
        st.stats.corners += 1;
        const restartTeam = -defendingTeam;

        // ★ 修正: cornerInset を適用して、ボールをピッチの内側に少しずらす
        const cornerX = goalSide * (PExt.pitchHalfW - PExt.cornerInset);
        const cornerY = outYSide * (PExt.pitchHalfH - PExt.cornerInset);
        stopForSetPiece(st, "CORNER", restartTeam, v(cornerX, cornerY));
        return;
      } else {
        // attacker touched last => goal kick for defenders
        const restartTeam = defendingTeam;
        // ★ v11.17.0: Goal kick placed INSIDE goal area (correct rule)
        // Ball is placed anywhere within the goal area (6-yard box)
        // goalKickX = pitchHalfW - goalAreaW*0.5 (center of goal area depth)
        const gkX = goalSide * PExt.goalKickX;
        // Y: anywhere within goal area width (±goalAreaH = ±5.5m)
        const gkY = rng(-PExt.goalAreaH * 0.8, PExt.goalAreaH * 0.8);
        stopForSetPiece(st, "GOALKICK", restartTeam, v(gkX, gkY));
        return;
      }
    }
    
    // 3) Goal check
    if (g !== 0) {
      // Own goal detection
      const goalSide = Math.sign(b.pos.x);
      const concedingTeam = goalSide;
      if (b.lastTouchTeam === concedingTeam) {
        st.stats.ownGoals += 1;
      }
      
      if (g === -1) st.sR++;
      else st.sL++;
      // ★ v9.22.0: Track team-based scores (persist across halves)
      // g === -1 means ball entered left goal; the SCORING team attacked left
      // In 1st half: team=-1 (Blue) attacks right, team=1 (Red) attacks left
      // In 2nd half: teams are swapped
      // The scoring team is the one whose lastKicker scored
      if (st.pl.find(p=>p.team===-g)?.isBlue) st.scoreBlue++; else st.scoreRed++;
      st.flash = 1.0;
      st.flashTxt = "GOAL!";
      // ★ v9.9.0: Log goal
      if (b.lastKickerIdx >= 0 && b.lastKickerIdx < st.pl.length) {
        const scorer = st.pl[b.lastKickerIdx];
        logGoal(st, scorer);
        // ★ v10.2.0: Track per-player goal
        if (st.stats.playerStats[scorer.idx]) st.stats.playerStats[scorer.idx].goals++;
        // ★ v10.2.0: Track assist (last passer before goal)
        if (b.lastPasserIdx >= 0 && b.lastPasserIdx < st.pl.length && b.lastPasserIdx !== b.lastKickerIdx) {
          const assister = st.pl[b.lastPasserIdx];
          if (assister.team === scorer.team && st.stats.playerStats[assister.idx]) {
            st.stats.playerStats[assister.idx].assists++;
          }
        }
        // ★ v9.11.0: Goal screen effect (v10.2.0: show player name)
        const scorerName = scorer.cardName || `#${scorer.num}`;
        st.screenEffect = {
          type: "goal",
          timer: 2.5,
          text: `⚽ GOAL!! ${scorerName}`,
          playerNum: scorer.num,
          team: scorer.team,
        };
        // ★ v11.0.0: Save goal replay clip from buffer
        const goalFrameIdx = st.replayBuffer.length - 1;
        // Capture a few more frames after goal (post-goal celebration)
        // We'll add the current frame too
        const currentFrame = {
          players: st.pl.map(p => ({ x: p.pos.x, y: p.pos.y, team: p.team, num: p.num, isGK: p.isGK, face: { x: p.face.x, y: p.face.y }, act: p.act })),
          ball: { x: st.ball.pos.x, y: st.ball.pos.y, z: st.ball.z, free: st.ball.free, owner: st.ball.owner },
          trail: st.ballTrail.map(t => ({ pos: { x: t.pos.x, y: t.pos.y }, t: t.t })),
          matchClock: st.matchClock,
          scoreBlue: st.scoreBlue,
          scoreRed: st.scoreRed,
          plSnap: st.pl.map(p => ({ ...p, pos: { x: p.pos.x, y: p.pos.y }, vel: { x: p.vel.x, y: p.vel.y }, face: { x: p.face.x, y: p.face.y }, home: { x: p.home.x, y: p.home.y }, leftFoot: { ...p.leftFoot, pos: { x: p.leftFoot.pos.x, y: p.leftFoot.pos.y }, offset: { x: p.leftFoot.offset.x, y: p.leftFoot.offset.y }, animOffset: { x: p.leftFoot.animOffset.x, y: p.leftFoot.animOffset.y } }, rightFoot: { ...p.rightFoot, pos: { x: p.rightFoot.pos.x, y: p.rightFoot.pos.y }, offset: { x: p.rightFoot.offset.x, y: p.rightFoot.offset.y }, animOffset: { x: p.rightFoot.animOffset.x, y: p.rightFoot.animOffset.y } }, passAndMoveTarget: { x: p.passAndMoveTarget.x, y: p.passAndMoveTarget.y }, committedRunTarget: p.committedRunTarget ? { x: p.committedRunTarget.x, y: p.committedRunTarget.y } : null, gkPunchDir: p.gkPunchDir ? { x: p.gkPunchDir.x, y: p.gkPunchDir.y } : null })),
          ballSnap: { ...st.ball, pos: { x: st.ball.pos.x, y: st.ball.pos.y }, vel: { x: st.ball.vel.x, y: st.ball.vel.y }, prevPos: { x: st.ball.prevPos.x, y: st.ball.prevPos.y } },
          actionLogSnap: st.actionLog.map(e => ({ ...e })),
          timeSnap: st.time,
          halfSnap: st.half,
          matchPhaseSnap: st.matchPhase,
          flashSnap: st.flash,
          flashTxtSnap: st.flashTxt,
        };
        const frames = [...st.replayBuffer, currentFrame];
        st.goalReplays.push({
          goalIndex: st.goalReplays.length,
          scorerName,
          scorerTeam: scorer.team,
          matchClock: st.matchClock,
          scoreBlue: st.scoreBlue,
          scoreRed: st.scoreRed,
          frames,
          goalFrameIdx: frames.length - 1,
        });
      }
      afterGoal(st,g);
      return;
    }
  } else {
    // Ball follows owner (★ v8.9.1: with dribble touch cycle separation)
    if (b.owner !== null) {
      const owner = st.pl[b.owner];
      
      // ★ v8.9.1: Dribble ball separation physics
      // During dribble/carry, ball oscillates between foot contact and push-ahead.
      // During idle/move (just received ball), ball stays at foot.
      const isDribbling = owner.act === "dribble" || owner.act === "carry";
      
      const touch=owner.reception;
      const settling=touch&&b.holdT<touch.duration;
      if(settling&&touch){
        const u=clamp01((b.holdT+dt)/touch.duration);
        const next=vadd(owner.pos,vscl(touch.dir,touch.distance));
        b.pos=vmove(b.pos,next,(vlen(owner.vel)+1.2+2*u)*dt);
        b.z=touch.z*(1-u*u);
        b.vel={...owner.vel};
      }else if (holding(owner)) {
        const chest=vadd(owner.pos,vscl(owner.face,.33));
        const blend=1-Math.exp(-dt*13);
        b.pos=vlerp(b.pos,chest,blend);
        b.z+=(1.07-.66*(owner.keeper?.low??0)-b.z)*blend;
        b.vel=v(0,0); b.vz=0;
      } else if (isDribbling) {
        // Advance touch cycle oscillator
        owner.dribbleTouchPhase += PExt.dribbleTouchCycleSpeed * dt / (owner.profile?.build.stride??1);
        if (owner.dribbleTouchPhase > Math.PI * 2) owner.dribbleTouchPhase -= Math.PI * 2;
        
        // touchT: 0 at foot contact, 1 at max push distance
        const touchT = (Math.sin(owner.dribbleTouchPhase) + 1) * 0.5; // 0..1
        
        // Push distance based on ballControl (0-10)
        // control=10 → pushDist=pushDistMin, control=0 → pushDist=pushDistMax
        const controlNorm = owner.footParams.ballControl / 10; // 0..1
        const maxPush = PExt.dribblePushDistMin + (1 - controlNorm) * (PExt.dribblePushDistMax - PExt.dribblePushDistMin);
        const pushDist = touchT * maxPush;
        
        // Ball position: dominant foot position + push in facing direction
        const usedFoot = (owner.profile?.feet.carry??owner.footParams.dominantFoot) === "R" ? owner.rightFoot : owner.leftFoot;
        const footPos = usedFoot.pos;
        const pushDir = vnorm(owner.face);
        let touch=vadd(footPos,vscl(pushDir,pushDist*clamp01(vlen(owner.vel)/4)));
        const m=owner.motion;
        if(m?.attack){
          const u=m.t/m.duration,plant=m.kind==="cut"?0:.34;
          const cross=clamp01((u-plant)*4);
          touch=vadd(owner.pos,vadd(vscl(m.dir,.36+pushDist*.54),vscl(vperp(m.dir),
            m.side*(cross*.56-(m.kind==="feint"?.22:0)*(1-cross))*(1-clamp01((u-.67)*3)))));
        }
        const pace=vlen(owner.vel),axis=vnorm(owner.vel);
        const space=Math.min(P.pitchHalfW-Math.abs(owner.pos.x),P.pitchHalfH-Math.abs(owner.pos.y));
        if(!b.rollTime&&pace>4.4&&!m&&space>5&&vdist(owner.pos,b.pos)<.85&&
          vdot(axis,vsub(owner.tgt,owner.pos))>3.2&&runningLane(st,owner).room>3){
          // A touch launches the ball. The runner closes the gap as it slows.
          b.rollTime=clamp(.68+.07*(pace-4.4),.68,.93);
          b.vel=vscl(axis,Math.max(pace,Math.min(pace+1.5,7.6))+4.4+(1-controlNorm)*1.2);
          owner.dribbleTouchPhase=-Math.PI/2;
        }
        if(b.rollTime){
          b.pos=vadd(b.pos,vscl(b.vel,dt));
          b.vel=vscl(b.vel,Math.exp(-1.46*dt));
          b.rollTime=Math.max(0,b.rollTime-dt);
          if(vdot(vsub(b.pos,owner.pos),axis)<.53 && vdot(b.vel,axis)<pace)b.rollTime=0;
          if(vdist(owner.pos,b.pos)>2.65){
            b.free=true;b.owner=null;b.kickActive=false;b.rollTime=0;b.cooldown=0;
            return;
          }
        }else b.pos=vmove(b.pos,touch,(vlen(owner.vel)+4.5)*dt);
        
        // ★ v8.9.1: Animate dribbling foot (swing forward during touch)
        const footSwing = touchT * PExt.dribbleTouchFootSwing;
        const fwd = vnorm(owner.face);
        if ((owner.profile?.feet.carry??owner.footParams.dominantFoot) === "R") {
          owner.rightFoot.animOffset = vscl(fwd, footSwing);
          owner.rightFoot.animType = "dribbleTouch";
          owner.leftFoot.animOffset = v(0, 0);
          owner.leftFoot.animType = "none";
        } else {
          owner.leftFoot.animOffset = vscl(fwd, footSwing);
          owner.leftFoot.animType = "dribbleTouch";
          owner.rightFoot.animOffset = v(0, 0);
          owner.rightFoot.animType = "none";
        }
      } else {
        // Not dribbling: ball at dominant foot position
        const usedFoot = (owner.profile?.feet.carry??owner.footParams.dominantFoot) === "R" ? owner.rightFoot : owner.leftFoot;
        b.pos=vmove(b.pos,usedFoot.pos,(vlen(owner.vel)+5)*dt);
        owner.dribbleTouchPhase = 0;
        // Reset foot animation
        owner.leftFoot.animOffset = v(0, 0);
        owner.leftFoot.animType = "none";
        owner.rightFoot.animOffset = v(0, 0);
        owner.rightFoot.animType = "none";
      }
      
      // ★ v8.7.1: Track hold time for safety valve
      if(!holding(owner)&&!settling){
        b.z=Math.max(0,b.z-8*dt);
        if(!b.rollTime)b.vel={...owner.vel};
      }
      b.holdT += dt;
      
      // ★ v8.8.6: Goal detection during possession (enables dribble goals)
      const g = checkGoal(b.pos,b.z);
      if (g !== 0) {
        // Own goal detection
        const goalSide = Math.sign(b.pos.x);
        const concedingTeam = goalSide;
        if (b.lastTouchTeam === concedingTeam) {
          // Own goal (rare but possible)
          const concedingKey = concedingTeam === -1 ? 'blue' : 'red';
          st.stats.ownGoals = (st.stats.ownGoals || 0) + 1;
        }
        
        if (g === -1) st.sR++;
        else st.sL++;
        // ★ v9.22.0: Track team-based scores for dribble goals
        if (st.pl.find(p=>p.team===-g)?.isBlue) st.scoreBlue++; else st.scoreRed++;
        st.flash = 1.0;
        st.flashTxt = "GOAL!";
        // ★ v9.9.0: Log goal (dribble goal)
        if (b.owner !== null) {
          const dribScorer = st.pl[b.owner];
          logGoal(st, dribScorer);
          // ★ v10.2.0: Track per-player goal for dribble goals
          if (st.stats.playerStats[dribScorer.idx]) st.stats.playerStats[dribScorer.idx].goals++;
          const dribScorerName = dribScorer.cardName || `#${dribScorer.num}`;
          st.screenEffect = {
            type: "goal",
            timer: 2.5,
            text: `⚽ GOAL!! ${dribScorerName}`,
            playerNum: dribScorer.num,
            team: dribScorer.team,
          };
          // ★ v11.0.0: Save goal replay clip (dribble goal)
          const dribCurrentFrame = {
            players: st.pl.map(p => ({ x: p.pos.x, y: p.pos.y, team: p.team, num: p.num, isGK: p.isGK, face: { x: p.face.x, y: p.face.y }, act: p.act })),
            ball: { x: st.ball.pos.x, y: st.ball.pos.y, z: st.ball.z, free: st.ball.free, owner: st.ball.owner },
            trail: st.ballTrail.map(t => ({ pos: { x: t.pos.x, y: t.pos.y }, t: t.t })),
            matchClock: st.matchClock,
            scoreBlue: st.scoreBlue,
            scoreRed: st.scoreRed,
            plSnap: st.pl.map(p => ({ ...p, pos: { x: p.pos.x, y: p.pos.y }, vel: { x: p.vel.x, y: p.vel.y }, face: { x: p.face.x, y: p.face.y }, home: { x: p.home.x, y: p.home.y }, leftFoot: { ...p.leftFoot, pos: { x: p.leftFoot.pos.x, y: p.leftFoot.pos.y }, offset: { x: p.leftFoot.offset.x, y: p.leftFoot.offset.y }, animOffset: { x: p.leftFoot.animOffset.x, y: p.leftFoot.animOffset.y } }, rightFoot: { ...p.rightFoot, pos: { x: p.rightFoot.pos.x, y: p.rightFoot.pos.y }, offset: { x: p.rightFoot.offset.x, y: p.rightFoot.offset.y }, animOffset: { x: p.rightFoot.animOffset.x, y: p.rightFoot.animOffset.y } }, passAndMoveTarget: { x: p.passAndMoveTarget.x, y: p.passAndMoveTarget.y }, committedRunTarget: p.committedRunTarget ? { x: p.committedRunTarget.x, y: p.committedRunTarget.y } : null, gkPunchDir: p.gkPunchDir ? { x: p.gkPunchDir.x, y: p.gkPunchDir.y } : null })),
            ballSnap: { ...st.ball, pos: { x: st.ball.pos.x, y: st.ball.pos.y }, vel: { x: st.ball.vel.x, y: st.ball.vel.y }, prevPos: { x: st.ball.prevPos.x, y: st.ball.prevPos.y } },
            actionLogSnap: st.actionLog.map(e => ({ ...e })),
            timeSnap: st.time,
            halfSnap: st.half,
            matchPhaseSnap: st.matchPhase,
            flashSnap: st.flash,
            flashTxtSnap: st.flashTxt,
          };
          const dribFrames = [...st.replayBuffer, dribCurrentFrame];
          st.goalReplays.push({
            goalIndex: st.goalReplays.length,
            scorerName: dribScorerName,
            scorerTeam: dribScorer.team,
            matchClock: st.matchClock,
            scoreBlue: st.scoreBlue,
            scoreRed: st.scoreRed,
            frames: dribFrames,
            goalFrameIdx: dribFrames.length - 1,
          });
        }
        afterGoal(st,g);
        return;
      }
      
      if(PExt.outEnabled&&Math.abs(b.pos.y)>=P.pitchHalfH+BALL_R){
        st.stats.throwIns++;
        stopForSetPiece(st,"THROWIN",-owner.team,v(clamp(b.pos.x,-52,52),Math.sign(b.pos.y)*(P.pitchHalfH-PExt.throwInInset)));
        return;
      }
      if(PExt.outEnabled&&Math.abs(b.pos.x)>=P.pitchHalfW+BALL_R){
        const end=Math.sign(b.pos.x);
        if(end===owner.team){
          st.stats.corners++;
          stopForSetPiece(st,"CORNER",-end,v(end*(P.pitchHalfW-PExt.cornerInset),Math.sign(b.pos.y)*(P.pitchHalfH-PExt.cornerInset)));
        }else stopForSetPiece(st,"GOALKICK",end,v(end*PExt.goalKickX,0));
        return;
      }
      // v8.8.2: Track possession frames
      const ownerTeam = st.pl[b.owner].team === -1 ? 'blue' : 'red';
      st.stats.possessionFrames[ownerTeam]++;
      
      // ★ v8.7.4: Turnover detection (owner team changed)
      const currentOwnerTeam = st.pl[b.owner].team;
      if (b.lastTouchTeam !== 0 && b.lastTouchTeam !== currentOwnerTeam) {
        // Turnover detected: ball changed teams
        st.turnoverT = 1.2;  // 1.2s counter-press window
        st.turnoverTeam = b.lastTouchTeam;  // Team that lost possession
      }
      b.lastTouchTeam = currentOwnerTeam;
    } else {
      b.holdT = 0;
    }
  }
  
  // ★ v11.36.0: Freeze detection - if ball is stopped and unclaimed for too long, give to nearest player
  // This prevents VFAST freeze where large dt causes players to overshoot stopped balls
  // Only applies during active play (not during set pieces or kickoff)
  if (st.matchPhase === 'play' && !st.setPieceRestart && !st.kickoffReady && !st.paused) {
    const ballStopped = b.free && vlen(b.vel) < 0.1 && b.cooldown <= 0;
    if (ballStopped) {
      b.freezeT = (b.freezeT || 0) + dt;
      // After 3 physics-seconds of freeze, give ball to nearest player
      // 3.0s = ~17 frames in MID, ~3.3 frames in VFAST
      if (b.freezeT > 3.0) {
        let nearestIdx = -1;
        let nearestDist = Infinity;
        for (let i = 0; i < st.pl.length; i++) {
          if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(i)) continue;
          const pd = vdist(st.pl[i].pos, b.pos);
          if (pd < nearestDist) { nearestDist = pd; nearestIdx = i; }
        }
        if (nearestIdx !== -1 && nearestDist <= P.interceptRadius && b.z < 1.5) {
          give(b, nearestIdx, st.pl, st);
          b.freezeT = 0;
        }
      }
    } else {
      b.freezeT = 0;
    }
  }
  
  // C. Player movement (Phase 5: Replace with inertia + stamina)
  const tracking = receptionTargets(st);
  for (const p of st.pl) {
    // ★ v11.32.0: Skip non-active players in scenario mode
    if (st.scenarioActiveIdxs != null && !st.scenarioActiveIdxs.has(p.idx)) continue;
    const m=p.motion;
    const meet = p.isGK?p.tgt:m?undefined:tracking?.get(p.idx);
    if (meet) {
      p.tgt = meet;
      if(!p.isGK)p.act = "move";
    }
    const desired = vsub(p.tgt, p.pos);
    const dist = vlen(desired);
    
    // ★ v10.2.0: Per-player movement speed modifiers
    const moveMod = p.cardMods?.moveSpeed ?? 1.0;
    const dribMod = p.cardMods?.dribbleSpeed ?? 1.0;
    let maxSpeed = P.moveSpeed * moveMod;
    if(!meet&&!m&&p.idx!==b.owner&&!p.isGK){
      const nearBall=vdist(p.pos,b.pos);
      const urgent=p.passAndMoveTimer>0 || nearBall<8 || dist>14 ||
        (p.role==="DEF" && (b.pos.x-p.pos.x)*p.team>0);
      if(!urgent)maxSpeed=Math.min(maxSpeed,3.6+Math.min(dist,10)*.19);
    }
    if(p.isGK)maxSpeed=Math.min(maxSpeed,6.4);
    if (p.act === "dribble") maxSpeed = P.dribbleSpeed * dribMod;
    if (p.act === "carry") maxSpeed = P.dribbleSpeed * dribMod * 1.04;
    if(p.idx===b.owner && !p.isGK && dist<2.5)maxSpeed=Math.min(2.5,maxSpeed);
    
    // 1) Short-term stamina update
    const sprintThreshold = maxSpeed * 0.85;
    const curSpeed = vlen(p.vel);
    const isSprinting = curSpeed > sprintThreshold;
    
    // ★ v10.2.0: Per-player stamina modifiers
    const staminaMod = p.cardMods?.staminaDrain ?? 1.0;
    const shortDrain = 0.35 * staminaMod;
    const shortRecover = 0.55 / staminaMod; // Better physical = faster recovery
    p.staminaShort = clamp01(p.staminaShort + (isSprinting ? -shortDrain : shortRecover) * dt);
    
    // 2) Stamina effects
    const minAccFactor = 0.65;
    const minSpeedFactor = 0.85;
    const accFactor = vlerp(v(minAccFactor, 0), v(1, 0), p.staminaShort).x;
    const spdFactor = vlerp(v(minSpeedFactor, 0), v(1, 0), p.staminaShort).x;
    
    let maxSpeedEff = maxSpeed * spdFactor;
    
    // 3) Turn inertia (turnDebt)
    const turnAdd = 1.2;
    const turnRecover = 1.5;
    const turnMaxPenalty = 0.6;
    
    if (dist > 0.01) {
      const desiredDir = vnorm(desired);
      const moveDir = (curSpeed > 0.01) ? vnorm(p.vel) : desiredDir;
      const dot = clamp(vdot(moveDir, desiredDir), -1, 1);
      const angle = Math.acos(dot); // 0..PI
      
      p.turnDebt = clamp01(p.turnDebt + (angle / Math.PI) * turnAdd * dt);
      p.turnDebt = clamp01(p.turnDebt - (turnRecover * p.staminaShort) * dt);
    }
    maxSpeedEff *= (1 - p.turnDebt * turnMaxPenalty);
    
    // 4) Acceleration and velocity update
    const acc = (p.idx===b.owner && p.act==="carry" && dist>3.5 ? 7.3 : 8.0) * accFactor;
    
    let desiredVel = v(0, 0);
    if (dist > 0.01) {
      // Approach at a speed that leaves enough space to stop. Compensate
      // for lateral drift so a crossing run bends into the line of the pass.
      if (meet) {
        const direction = vnorm(desired);
        const lateral = vsub(p.vel, vscl(direction, vdot(p.vel, direction)));
        const braking = acc * 1.35;
        const approach = Math.min(maxSpeedEff, Math.sqrt(2 * braking * dist), dist * 5);
        desiredVel = vsub(vscl(direction, approach), vscl(lateral, .75));
        // At sprint speed, shed sideways momentum before the body
        // crosses the passing lane, even if the meeting point is farther upfield.
        const ballSpeed = vlen(b.vel);
        if (!p.isGK && ballSpeed > 1 && b.z < .5) {
          const normal = vperp(vnorm(b.vel));
          const offset = vdot(vsub(b.pos,p.pos),normal);
          const cross = vdot(p.vel,normal);
          if (cross*offset>0 && cross*cross >= 2*acc*Math.abs(offset)) {
            desiredVel = vsub(desiredVel,vscl(normal,vdot(desiredVel,normal)+cross*.4));
          }
        }
        if (vlen(desiredVel)>maxSpeedEff) desiredVel=vscl(vnorm(desiredVel),maxSpeedEff);
      } else {
        const off=p.idx!==b.owner && !m;
        const pace=off?Math.min(maxSpeedEff,dist*2.4,Math.sqrt(2*acc*dist)):maxSpeedEff;
        desiredVel=vscl(vnorm(desired),pace);
        if(off){
          for(const q of st.pl){
            if(q===p||q.team!==p.team||q.isGK||Math.abs(q.pos.x-p.pos.x)>4 ||
               (st.scenarioActiveIdxs&&!st.scenarioActiveIdxs.has(q.idx)))continue;
            const delta=vsub(p.pos,q.pos),future=vadd(delta,vscl(vsub(p.vel,q.vel),.32));
            if(vlen(future)<1.9 && vlen(delta)<4){
              const normal=vperp(vnorm(desired));
              const sign=vdot(delta,normal)>0?1:-1;
              desiredVel=vadd(desiredVel,vscl(normal,sign*(1.9-vlen(future))*1.4));
            }
          }
          if(vlen(desiredVel)>maxSpeedEff)desiredVel=vscl(vnorm(desiredVel),maxSpeedEff);
        }
      }
    }
    
    if(m){
      const u=m.t/m.duration;
      if(m.kind==="delay"||m.kind==="block")desiredVel=vscl(vnorm(desired),Math.min(4.5,dist*4));
      else if(m.attack && m.kind!=="cut" && u<.34)desiredVel=vscl(vnorm(desired),1.75);
      else if(!m.attack)desiredVel=vscl(m.dir,(m.kind==="slide"?5.8:3.3)*clamp01(1-u*1.85));
    }
    // Plant before reversing. Preserve a short defensive shuffle, then turn and run.
    if(!p.isGK && !meet && !m && curSpeed>1.4 &&
       vdot(desiredVel,p.vel)<-.55*curSpeed*vlen(desiredVel))desiredVel=v(0,0);
    if(m?.kind==="delay" && vdot(desiredVel,m.dir)<0 && vlen(desiredVel)>2.3)
      desiredVel=vscl(vnorm(desiredVel),2.3);
    const dv = vsub(desiredVel, p.vel);
    const dvLen = vlen(dv);
    if (dvLen > 0.0001) {
      const braking = meet && vdot(dv,p.vel)<0;
      const dvStep = Math.min(dvLen, acc * (m?.kind==="slide"?3.2:m?1.65:braking ? 1.45 : 1) * dt);
      p.vel = vadd(p.vel, vscl(vnorm(dv), dvStep));
    }
    
    // 5) Position update
    p.pos = vadd(p.pos, vscl(p.vel, dt));
    
    // Target proximity: decelerate to prevent oscillation
    if (!m && !meet && dist < 0.2) {
      p.vel = vscl(p.vel, 0.5);
    }
    
    // Keep the contact heading through the follow-through, including lateral passes.
    if (p.strike && (st.time - p.strike.time) * 5400/P.matchDuration < .15) {
      p.face = {...p.strike.direction};
    } else if(p.isGK) {
      p.face=b.owner===p.idx || vdist(p.pos,b.pos)<.25 ? v(-p.team,0):vnorm(vsub(b.pos,p.pos));
    } else if(vlen(p.vel)>2.35 && m?.kind==="delay"){
      p.face=vnorm(p.vel);
    } else if(m && !m.attack){
      p.face=m.dir;
    } else if (meet && vdist(b.pos,p.pos)>.15) {
      const look = vnorm(vsub(b.pos,p.pos));
      p.face = curSpeed<2 || vdist(b.pos,p.pos)<3 ? look :
        vnorm(vlerp(vnorm(p.vel),look,.35));
    } else if(p.idx!==b.owner && curSpeed<1.8 && dist<2.3){
      const look=vnorm(vsub(b.pos,p.pos));
      p.face=vnorm(vlerp(p.face,look,Math.min(1,dt*7)));
    } else if (vlen(p.vel) > 0.1) {
      p.face = vnorm(p.vel);
    }
    
    // ★ v8.9.0: Update foot positions every frame
    updatePlayerFeet(p, dt);
    if(p.motion?.attack && !inControl(b,p)){p.motion=undefined;p.dt=0}
  }
  separate(st);
  for(const p of st.pl){
    if(p.arm && (b.free || b.owner!==(p.arm.victim?p.idx:p.arm.target))){
      p.arm=undefined;p.grip=0;
    }
  }
}
