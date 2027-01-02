import type { CardPlayerData } from './engine';
import type { FootSide } from './types';

// Simulation estimates. Percent scales except height, leap (cm), stride and lean.
// One identity across card editions. Keep card quality for execution, not physique.
type Signature = [
  foot:FootSide, use:number, accuracy:number, height:number, build:number,
  leap:number, timing:number, heading:number, low:number, stride:number, lean:number,
  body:number, cut:number, scissors:number, outside:number, toe:number, rabona:number,
  carry?:FootSide
];
const signatures:Record<string,Signature>={
  cherki:     ['L',98,97,177,74,44,54,53,68,.97,.08,97,95,92,97,88,98],
  neymar:     ['R',80,88,175,43,50,61,60,74,.96,.13,98,97,99,96,92,98],
  messi:      ['L',39,81,170,64,46,75,72,98,.87,.21,99,99,49,90,91,58],
  dembele:    ['R',96,96,178,39,51,61,58,67,1.03,.16,96,98,85,82,80,64,'L'],
  ronaldinho: ['R',76,86,181,70,55,68,70,48,1.04,.06,99,96,98,99,92,99],
  maradona:   ['L',24,64,165,83,49,67,62,97,.88,.19,99,99,80,96,87,91],
  zidane:     ['R',83,92,185,72,56,90,93,44,1.09,.05,97,94,78,94,70,72],
  iniesta:    ['R',78,91,171,46,40,52,51,89,.91,.11,99,98,57,91,77,55],
  modric:     ['R',79,90,172,42,44,62,61,80,.93,.13,94,95,68,99,76,65],
  vinicius:   ['R',56,74,176,48,55,65,61,78,.98,.20,94,96,99,94,84,90],
  yamal:      ['L',38,74,180,43,47,60,58,62,1.02,.12,97,97,89,97,76,84],
  mbappe:     ['R',71,85,178,66,61,72,72,70,1.11,.22,93,97,91,87,86,73],
  'c. ronaldo':['R',81,91,187,82,78,99,98,39,1.13,.15,88,91,97,85,79,80],
  'ronaldo r9':['R',86,93,183,86,62,81,82,70,1.08,.19,98,99,99,91,98,81],
  haaland:    ['L',48,79,195,92,65,93,88,33,1.18,.20,72,79,35,65,84,30],
  'van dijk': ['R',60,79,193,93,67,98,93,30,1.16,.08,68,66,23,71,54,20],
  'sergio ramos':['R',59,75,184,79,71,99,96,52,1.03,.14,76,75,45,78,59,46],
  pele:       ['R',87,93,173,68,73,98,97,73,.98,.16,98,97,94,89,94,80],
  saka:       ['L',47,77,178,70,52,69,65,78,1,.16,93,95,74,80,76,61],
  salah:      ['L',44,77,175,76,54,75,71,86,.94,.20,95,97,73,86,84,61],
  musiala:    ['R',69,83,184,45,46,68,66,83,.97,.14,98,99,87,88,80,71],
  'di maria': ['L',23,62,180,35,48,58,55,69,1.05,.15,94,94,89,99,81,99],
  quaresma:   ['R',22,62,175,58,51,62,61,61,.96,.11,92,89,98,99,78,97],
  'de bruyne':['R',85,94,181,70,49,68,67,53,1.04,.15,87,88,52,97,73,54],
  drogba:     ['R',68,84,189,95,69,98,98,44,1.12,.13,78,81,58,71,80,42],
  henry:      ['R',65,83,188,63,58,78,76,45,1.16,.11,96,94,87,87,80,75],
};
export function playerProfile(card:CardPlayerData){
  const {dribble:d,pass:a,physical:p,speed:s,shoot:f,defense:b}=card.stats;
  const name=card.nameEn.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/ (ur|sr|r|n)$/,'').replace('ronaldo de lima','ronaldo r9');
  const key=Object.keys(signatures).find(k=>name===k||name.endsWith(' '+k)||name===k+' jr');
  const both=card.foot==='both', tall=card.position==='GK'||card.position==='DF';
  const rate=(n:number)=>Math.round(Math.max(1,Math.min(99,n)));
  const touch=.65*d+.35*a, aerial=.45*p+.55*Math.max(b,f);
  const [foot,use,accuracy,height,build,leap,timing,heading,low,stride,lean,
    body,cut,scissors,outside,toe,rabona,carry=foot]:Signature=signatures[key??'']??[
      card.foot==='left'?'L':'R',both?92:rate(touch*.78-14),both?92:rate(24+.57*touch),
      Math.round(166+p*.19+(tall?6:0)),rate(p*1.15-.34*d),Math.round(12+.38*p+.16*s),
      rate(aerial),rate(aerial*.8+a*.2-5),rate(55+.65*(d-p)),.94+p*.001,.06+s*.001,
      rate(touch),rate(.8*d+.2*s),rate(d*1.2-31),rate(touch*1.2-23),rate(.6*f+.4*d-13),rate(d-38)
    ];
  const cushion=.47*d+.25*a+.28*body;
  const trap={
    inside:rate(cushion),outside:rate(.59*cushion+.41*outside),
    instep:rate(.68*cushion+.32*cut),thigh:rate(.75*cushion+.25*p),
    chest:rate(.65*cushion+.2*p+.15*timing),sole:rate(.62*cushion+.38*scissors),
    direction:rate(.47*cut+.28*body+.25*a)
  };
  return {trap,feet:{foot,carry,use,accuracy},air:{leap,timing,heading,power:rate(p*.55+heading*.45)},
    build:{height,width:build,low,stride,lean},dribble:{body,cut,scissors},kick:{outside,toe,rabona}};
}
