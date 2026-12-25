import {PeerSession,stateSync,readMotion} from "/engine/index.js";
import {game} from "./game.js";

const sync=stateSync({checked:[]});
export const freshState=()=>({picked:{},baskets:{host:0,guest:0}});

// The host's copy is the real one. Both players ask it to pick a berry, and it tells the
// guest what changed. A berry can only be picked once, whoever asks first.
export class BerrySession extends PeerSession{
  constructor(key,copy){super(game,key);this.copy=copy;this.turns=Promise.resolve();}

  async opened(link){if(link.role==="guest")link.send({type:"hello"});}
  async receive(link,message){
    if(link.role==="host"){
      if(message.type==="hello" && !link.ready){
        await this.turns;
        link.send({type:"welcome",copy:this.copy});link.ready=true;
        this.established(link);this.onChange?.();
      }else if(message.type==="request" && link.ready){
        link.send({type:"result",id:message.id,change:await this.commit(message.body,"guest")});
      }else if(message.type==="resync" && link.ready)link.send({type:"state",copy:this.copy});
      else throw Error("Unexpected message");
      return;
    }
    if(message.type==="welcome" && !link.ready){
      this.copy=message.copy;link.ready=true;this.established(link);
    }else if(message.type==="state")this.copy=message.copy;
    else if(message.type==="change" || message.type==="result"){
      if(message.change && !await this.follow(message.change))link.send({type:"resync"});
      this.pending.get(message.id)?.resolve();
    }else throw Error("Unexpected message");
    this.onChange?.();
  }
  async follow(change){
    if(change.from!==this.copy.head.version || change.base!==this.copy.head.checksum)return false;
    const copy=sync.apply(this.copy,change);
    if((await sync.tree(copy)).root!==copy.head.checksum)return false;
    this.copy=copy;return true;
  }

  // The rules. Returns what changed, or null when the request does nothing.
  commit({berry},player){
    return this.turns=this.turns.then(async()=>{
      const {state,head}=this.copy;
      if(!Number.isInteger(berry) || berry<0 || berry>=12 || state.picked[berry])return null;
      const next={state:structuredClone(state),head:{version:head.version+1}};
      next.state.picked[berry]=player;next.state.baskets[player]++;
      next.head.checksum=(await sync.tree(next)).root;
      const change=sync.change(this.copy,next);
      this.copy=next;this.onChange?.();
      return change;
    });
  }
  async pick(berry){
    if(this.link?.role==="guest")return this.sendRequest({berry});
    const change=await this.commit({berry},"host");
    if(change && this.link?.ready)this.link.send({type:"change",change});
  }

  receivePresence(link,{seq,pose,motion}){
    if(seq<=(link.lastSeen??0) || !Array.isArray(pose) || pose.length!==3 || !pose.every(Number.isFinite))return;
    link.lastSeen=seq;link.other={pose,motion:readMotion(motion,performance.now())};
  }
}
export async function firstCopy(){
  const copy={state:freshState(),head:{version:1}};
  copy.head.checksum=(await sync.tree(copy)).root;
  return copy;
}
