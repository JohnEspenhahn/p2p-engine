import {PeerLink} from "./peer-link.js";
import {decodeSignal} from "./signal.js";
import {pairRequest,awaitGuest,awaitReply,joinWhenReady} from "./pairing.js";
import {loadIdentity} from "./identity.js";
import {deviceMessage,enrollHost,enrollPeer,reconnectDevice} from "./reconnect.js";

const searchTime=24000,joiningTime=35000;
// What may wait while a message is handled. An honest player stays far below.
const maxWaiting=500,maxWaitingSize=4e6;
const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)),0,24),
  n=>n.toString(16).padStart(2,"0")).join("");

// One player's side of a game for two. The host makes a room and its code; the guest joins with
// the code. A subclass says what the two then tell each other, by overriding the methods
// marked "yours". `key` is a random secret that this browser keeps.
export class PeerSession{
  constructor(game,key){
    this.game=game;this.key=key;this.link=null;
    this.pending=new Map();this.sequence=0;
  }

  // Yours: the link is about to connect.
  prepare(link){}
  // Yours: something about the host's room must be known before its code is made.
  async prepareOffer(link){}
  // Yours: the channel is open. Exchange what the two need to agree on, then set link.ready.
  async opened(link){}
  // Yours: a message arrived. The next one waits until this returns. A throw closes the link.
  async receive(link,message){}
  // Yours: return true for a message that must be handled ahead of those still waiting.
  receiveNow(link,message){return false;}
  // Yours: a presence message arrived. Skip one whose `seq` is not above the last.
  receivePresence(link,message){}
  // Yours: the link has closed.
  closed(link){}
  // Yours: the text to show for an error thrown by receive(), if it was written for players.
  explain(error){}
  // Callbacks for the page: onStatus(), onOffline(room,role), onReconnectUnavailable(room,identity).

  attach(role,room,id){
    const {game}=this,previous=this.link;this.link=null;previous?.close();
    const link=new PeerLink(game,role,room,id);
    this.link=link;this.prepare(link);
    link.onpresence=message=>{if(this.link===link)this.dispatchPresence(link,message);};
    let queue=Promise.resolve(),waiting=0,waitingSize=0;
    link.onmessage=(message,size=0)=>{
      if(this.link===link && this.receiveNow(link,message))return;
      waiting++;waitingSize+=size;
      if(waiting>maxWaiting || waitingSize>maxWaitingSize){link.close(game.text.badUpdate);return;}
      queue=queue.then(()=>this.link===link && link.state!=="closed" && this.dispatch(link,message))
        .catch(error=>link.close(this.explain(error)??game.text.badUpdate))
        .finally(()=>{waiting--;waitingSize-=size;});
    };
    link.onclose=(reason,interrupted)=>{
      this.closed(link);
      if(link.ticket)void this.retire(link);
      const wasReady=link.ready;link.ready=false;
      for(const request of this.pending.values())request.reject(Error(reason||game.text.left));
      this.pending.clear();
      if(this.link!==link)return;
      if(link.automatic && this.automatic===link.automatic){
        this.failAutomatic(link.automatic,reason);return;
      }
      if(interrupted && wasReady && this.onOffline){
        this.onOffline(room,link.role);return;
      }
      this.onStatus?.();
    };
    link.onopen=async()=>{
      link.deadline(15000);
      try{await this.opened(link);}
      catch{game.log.event("opening failed");link.close(game.text.openFailed);}
    };
    return link;
  }
  // Presence that must not be lost also comes on the ordered channel, so a sample can arrive twice.
  dispatchPresence(link,message){
    if(link.ready && Number.isSafeInteger(message.seq))this.receivePresence(link,message);
  }
  async dispatch(link,message){
    if(message?.type===this.game.presenceType)return this.dispatchPresence(link,message);
    if(message?.type!==deviceMessage)return this.receive(link,message);
    try{await enrollPeer(link,message);}catch{this.game.log.event("device enrollment unavailable");}
  }
  // The browser's private key stays local. Each room gets its own seat credential.
  seatFor(room){return digest(room+"/"+this.key);}

  // Call when both sides are ready. With `remember`, the two devices exchange keys and can later
  // find each other without a code. Returns whether they just did.
  established(link,remember=true){
    const automatic=Boolean(link.automatic);
    link.remembers=remember;
    clearTimeout(link.timer);
    if(automatic)this.stopAutomatic();
    if(!automatic && remember && link.role==="host")void enrollHost(link).catch(()=>this.game.log.event("device enrollment unavailable"));
    return automatic;
  }
  ready(room){return !!this.link && this.link.room===room && this.link.ready && this.link.channel?.readyState==="open";}
  leave(){
    this.stopAutomatic();
    this.lookup?.abort();this.lookup=null;
    const old=this.link;this.link=null;old?.close();
  }
  async retire(link){
    const {code,secret}=link.ticket;link.ticket=null;
    try{await pairRequest(this.game,"cancel",{code,secret});}catch{/* The invitation also expires at the store. */}
  }

  // Host: make a code. When this resolves, either link.state is "offer" and the code is in
  // link.ticket.code, or link.error says why there is none.
  async offer(room){
    this.leave();
    const {game}=this,link=this.attach("host",room);
    try{
      const signal=link.lifetime.signal;
      await this.prepareOffer(link);
      if(signal.aborted)return;
      link.ticket=await pairRequest(game,"reserve",{room,id:link.id},signal);
      if(signal.aborted){await this.retire(link);return;}
      link.state="offer";
      game.log.event("room code ready");
      void this.meet(link,link.ticket).catch(e=>{if(this.link===link && link.state==="offer")link.close(e.message);});
    }catch(e){if(this.link===link)link.close(e.message);}
  }
  // The connection is prepared only once someone has used the code, so that a code nobody uses
  // costs no relay credentials.
  async meet(link,ticket){
    const {game}=this,{code,secret}=ticket;
    if(!await awaitGuest(link,ticket))return;
    await link.offer(ticket);
    await pairRequest(game,"publish",{code,secret,offer:link.offerSignal},link.lifetime.signal);
    await awaitReply(link,ticket);
  }
  // Guest: use a code. expectedRoom refuses a code for any other room.
  async joinCode(code,expectedRoom){
    const {game}=this;
    this.lookup?.abort();const attempt=this.lookup=new AbortController();
    try{
      game.log.event("looking up room code");this.onStatus?.();
      const secret=await digest("relay/"+this.key+"/"+code);
      const seat={code,secret},fields=expectedRoom?{...seat,expectedRoom}:seat;
      const data=await joinWhenReady(game,fields,attempt.signal);
      if(attempt.signal.aborted)return;
      const link=await this.answerOffer(data.offer,seat,attempt.signal,expectedRoom);
      if(!link || this.link!==link)return;
      for(let tries=1;;tries++){
        try{await pairRequest(game,"answer",{...seat,answer:link.reply},link.lifetime.signal);break;}
        catch(e){if(this.link!==link || link.ready)return;if(tries>=3 || (e.status && e.status<500)){link.close(e.message);throw e;}}
      }
      if(this.link!==link || link.ready)return;
      game.log.event("automatic reply sent");if(link.state!=="open"){link.state="connecting";link.deadline(joiningTime);}
      this.onStatus?.();
    }finally{if(this.lookup===attempt)this.lookup=null;}
  }
  async answerOffer(input,seat,lookupSignal,expectedRoom){
    const {text}=this.game,{room,id,description,version}=decodeSignal(this.game,input,"o");
    if(version!==this.game.version)throw Error(text.versionMismatch);
    if(expectedRoom && room!==expectedRoom)throw Error(text.wrongRoom);
    if(lookupSignal?.aborted)return;
    if(this.lookup?.signal===lookupSignal)this.lookup=null;
    const link=this.attach("guest",room,id);
    this.onStatus?.();
    try{await link.answer(description,seat);return link;}catch(e){if(this.link!==link)return;link.close(e.message);throw e;}
  }

  // Guest: ask the host to do something. The host answers with {type:"result",id} or an error,
  // and receive() settles this.pending.get(id).
  sendRequest(body){
    const id=++this.sequence,link=this.link;
    return new Promise((resolve,reject)=>{
      const done=fn=>value=>{clearTimeout(timer);this.pending.delete(id);fn(value);};
      const timer=setTimeout(()=>this.pending.get(id)?.reject(Error(this.game.text.noReply)),12000);
      this.pending.set(id,{resolve:done(resolve),reject:done(reject),body});
      try{link.send({type:"request",id,body});}catch(e){this.pending.get(id).reject(e);}
    });
  }

  // Devices that have played together: look for the other one without a code.
  async pairedDevice(room,role){
    try{return await loadIdentity(this.game,room,role);}catch{return null;}
  }
  // With `background`, keep looking for as long as the page is open.
  watchDevice(identity,background){
    this.stopAutomatic();
    const attempt=this.automatic={identity,background,started:Date.now(),controller:new AbortController()};
    if(!background){
      const {searchTimeout}=this.game.text;
      attempt.timer=setTimeout(()=>{
        // A signed match that started during the search gets time to connect.
        if(attempt.link)attempt.timer=setTimeout(()=>this.failAutomatic(attempt,searchTimeout),joiningTime);
        else this.failAutomatic(attempt,searchTimeout,true);
      },searchTime);
    }
    void reconnectDevice(this,attempt).catch(error=>this.failAutomatic(attempt,error.message));
  }
  stopAutomatic(){
    const attempt=this.automatic;this.automatic=null;
    if(!attempt)return;
    clearTimeout(attempt.timer);attempt.controller.abort();
  }
  failAutomatic(attempt,reason,keepListening=false){
    if(this.automatic!==attempt)return;
    this.game.log.event("saved device reconnect failed",reason?"could not complete":"connection closed");
    this.stopAutomatic();
    if(this.link===attempt.link){const link=this.link;this.link=null;link?.close();}
    this.onReconnectUnavailable?.(attempt.identity.room,keepListening?attempt.identity:null);
  }
}
