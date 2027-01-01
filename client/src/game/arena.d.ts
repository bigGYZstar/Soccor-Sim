import type {State} from './types';
export function createArena(canvas:HTMLCanvasElement): {
  draw(state:State,view?:number,zoom?:number,angle?:number):void;
  hide():void;
  dispose():void;
};
