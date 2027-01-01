import type { State } from './types';
export function createBroadcast(update:(state:State,dt:number)=>void):{
  advance(state:State,dt:number,speed:number): State & {highlight?:{label:string,replay:boolean,progress:number}};
  readonly available:boolean;
  readonly playing:boolean;
  toggle():void;
};
