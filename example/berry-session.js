import {SharedSession,readMotion} from "/engine/index.js";
import {game} from "./game.js";
import {rules} from "./rules.js";

// The engine saves and shares the field and the basket. Where the other player walks is only shown.
export class BerrySession extends SharedSession{
  constructor(key){super(game,key,rules);}
  receivePresence(link,{seq,pose,motion}){
    if(seq<=(link.lastSeen??0) || !Array.isArray(pose) || pose.length!==3 || !pose.every(Number.isFinite))return;
    link.lastSeen=seq;link.other={pose,motion:readMotion(motion,performance.now())};
  }
}
