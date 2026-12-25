import {encodeSignal,decodeSignal} from "./signal.js";
import {relayServers} from "./pairing.js";
import {randomHex} from "./codes.js";

// The game's `large` message types are split on the ordered channel. The rest go whole.
const frameLength=8192,maxFrames=128,frameType="save-frame";

async function gather({game,pc,direct,lifetime:{signal}},description){
  const log=(...entry)=>game.log.event(...entry);
  log("gathering routes",description.type);
  await pc.setLocalDescription(description);
  if(pc.iceGatheringState!=="complete"){
    await new Promise((resolve,reject)=>{
      const finish=error=>{
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange",check);
        signal.removeEventListener("abort",check);
        if(error)reject(error);else resolve();
      };
      const check=()=>{
        if(signal.aborted)finish(Error(game.text.invitationClosed));
        else if(pc.iceGatheringState==="complete")finish();
      };
      // A firewall can silently drop one TURN transport even after another route is usable.
      const timer=setTimeout(()=>{log("route gathering timed out");finish();},15000);
      pc.addEventListener("icegatheringstatechange",check);signal.addEventListener("abort",check);check();
    });
  }
  if(signal.aborted)throw Error(game.text.invitationClosed);
  const sdp=pc.localDescription?.sdp;
  const counts={host:0,srflx:0,relay:0};
  for(const m of (sdp||"").matchAll(/^a=candidate:.*? typ (host|srflx|relay)\b/gm))counts[m[1]]++;
  log("routes gathered",Object.entries(counts).map(([type,n])=>type+"="+n).join(" "));
  if(!counts.relay && !(direct && counts.host+counts.srflx))throw Error(game.text.unreachable);
  return sdp;
}

export class PeerLink{
  constructor(game,role,room,id=randomHex(24)){
    const log=(...entry)=>game.log.event(...entry);
    log("pairing attempt",role+" · trace "+id.slice(0,8));
    if(!globalThis.RTCPeerConnection)throw Error(game.text.unsupported);
    this.game=game;this.role=role;this.room=room;this.id=id;this.state="gathering";
    this.lifetime=new AbortController();
    this.pc=new RTCPeerConnection({iceTransportPolicy:"relay",iceServers:[]});
    this.pc.oniceconnectionstatechange=()=>{
      log("ICE connection",this.pc.iceConnectionState);
      if(this.pc.iceConnectionState==="failed")this.close(this.game.text.unreachable,true);
    };
    this.pc.onsignalingstatechange=()=>log("signaling",this.pc.signalingState);
    this.pc.onicecandidateerror=e=>log("candidate warning",(String(e.url||"").split(":")[0].match(/^(stun|turn|turns)$/)?.[0]||"ICE")+" "+Number(e.errorCode||0));
    this.pc.onconnectionstatechange=()=>{
      const state=this.pc.connectionState;
      log("peer connection",state);
      if(state==="failed")this.close(this.game.text.unreachable,true);
      if(state==="disconnected")this.deadline(12000);
      if(state==="connected" && this.ready)clearTimeout(this.timer);
    };
    this.pc.ondatachannel=({channel})=>{
      if(role==="guest" && channel.label===game.name+"-v1" && !this.channel)this.bind(channel);
      else if(role==="guest" && channel.label===game.name+"-presence-v1" && !this.presence)this.bindPresence(channel);
      else channel.close();
    };
  }
  deadline(ms){clearTimeout(this.timer);this.timer=setTimeout(()=>{this.game.log.event("connection timed out",this.state);this.close(this.game.text.unreachable,true);},ms);}
  async configure(seat){
    // Past the game's relay limit, the server may allow a direct connection instead. Then the two
    // players can see each other's network address, and some networks don't let them connect.
    const {iceServers,direct}=await relayServers(this.game,seat,this.lifetime.signal);
    if(this.lifetime.signal.aborted)throw Error(this.game.text.invitationClosed);
    this.pc.setConfiguration({...this.pc.getConfiguration(),iceTransportPolicy:direct?"all":"relay",iceServers});
    this.direct=direct;this.game.log.event("routes configured",direct?"direct":"relay only");
  }
  bind(channel){
    const {game}=this,log=(...entry)=>game.log.event(...entry);
    this.channel=channel;
    channel.onopen=()=>{
      // The game's opening handshake runs once, even if the browser repeats the open event.
      channel.onopen=null;
      clearTimeout(this.timer);this.state="open";log("data channel open");this.logRoute();this.onopen?.();
    };
    channel.onclose=()=>{log("data channel closed");this.close(game.text.disconnected,true);};
    channel.onerror=()=>{log("data channel error");this.close(game.text.unreachable,true);};
    channel.onmessage=({data})=>{
      if(typeof data!=="string" || data.length>65536){this.close(game.text.unreadableMessage);return;}
      try{
        let msg=JSON.parse(data),size=data.length;
        if(msg?.type===frameType){
          if(!game.acceptLarge(this) || !Number.isInteger(msg.count) || msg.count<2 || msg.count>maxFrames ||
            typeof msg.part!=="string" || msg.part.length>frameLength || msg.index!==(this.frames?.parts.length??0))throw Error();
          const frame=this.frames??={count:msg.count,parts:[]};
          if(msg.count!==frame.count || (msg.index<msg.count-1 && msg.part.length!==frameLength))throw Error();
          frame.parts.push(msg.part);
          if(frame.parts.length<frame.count)return;
          this.frames=null;size=frame.count*frameLength;msg=JSON.parse(frame.parts.join(""));
          if(!game.large[this.role==="host"?"guest":"host"].has(msg?.type))throw Error();
        }else if(this.frames)throw Error();
        this.onmessage?.(msg,size);
      }catch{this.close(game.text.unreadableMessage);}
    };
  }
  bindPresence(channel){
    this.presence=channel;
    channel.onmessage=({data})=>{
      if(typeof data!=="string" || data.length>4096)return;
      try{const message=JSON.parse(data);if(message?.type===this.game.presenceType)this.onpresence?.(message);}
      catch{/* An unusable movement sample can be dropped. */}
    };
  }
  sendPresence(packet,important){
    const fast=this.presence,open=fast?.readyState==="open";
    if(open && fast.bufferedAmount<4096){
      try{fast.send(JSON.stringify(packet));}catch{/* The reliable channel can still carry zone changes. */}
    }
    if(important || !open && this.channel.bufferedAmount<16000)this.send(packet);
  }
  async logRoute(){
    try{
      const stats=await this.pc.getStats(),reports=Array.from(stats.values());
      const transport=reports.find(r=>r.selectedCandidatePairId);
      const pair=stats.get(transport?.selectedCandidatePairId)||reports.find(r=>r.type==="candidate-pair" && r.nominated && r.state==="succeeded");
      if(pair){const local=stats.get(pair.localCandidateId),remote=stats.get(pair.remoteCandidateId);
        this.game.log.event("selected route",[local?.candidateType,remote?.candidateType,local?.relayProtocol||local?.protocol].filter(Boolean).join(" / "));}
    }catch{/* Some mobile browsers omit candidate statistics. */}
  }
  async offer(seat){
    await this.configure(seat);
    this.bind(this.pc.createDataChannel(this.game.name+"-v1",{ordered:true}));
    this.bindPresence(this.pc.createDataChannel(this.game.name+"-presence-v1",{ordered:false,maxRetransmits:0}));
    const sdp=await gather(this,await this.pc.createOffer());
    this.offerSignal=encodeSignal(this.game,"o",this.room,this.id,sdp,this.direct);
  }
  async answer(description,seat){
    await this.configure(seat);
    try{await this.pc.setRemoteDescription(description);}
    catch{throw Error(this.game.text.inviteRejected);}
    const sdp=await gather(this,await this.pc.createAnswer());
    this.reply=encodeSignal(this.game,"a",this.room,this.id,sdp,this.direct);
    if(this.state!=="open")this.state="answer";
  }
  async finish(input){
    const {room,id,description}=decodeSignal(this.game,input,"a");
    if(room!==this.room || id!==this.id)throw Error(this.game.text.replyMismatch);
    if(this.pc.signalingState!=="have-local-offer")throw Error(this.game.text.inviteAnswered);
    try{await this.pc.setRemoteDescription(description);}
    catch{throw Error(this.game.text.joinFailed);}
    if(this.state!=="open"){this.state="connecting";this.deadline(25000);}
  }
  send(value){
    if(this.channel?.readyState!=="open")throw Error(this.game.text.notConnected);
    const text=JSON.stringify(value);
    const framed=this.game.large[this.role].has(value.type);
    if(text.length<=frameLength || !framed){
      this.channel.send(text);return;
    }
    const count=Math.ceil(text.length/frameLength);
    if(count>maxFrames)throw Error(this.game.text.tooLarge);
    for(let index=0;index<count;index++){
      this.channel.send(JSON.stringify({type:frameType,index,count,part:text.slice(index*frameLength,(index+1)*frameLength)}));
    }
  }
  close(reason="",interrupted=false){
    if(this.state==="closed")return;
    this.game.log.event("connection closed",this.state+(reason?" · interrupted":" · left"));
    reason=this.error||reason;
    this.state="closed";this.error=reason;clearTimeout(this.timer);this.lifetime.abort();
    this.frames=null;
    if(this.presence){this.presence.onmessage=null;this.presence.close();}
    if(this.channel){this.channel.onopen=this.channel.onclose=this.channel.onmessage=this.channel.onerror=null;this.channel.close();}
    this.pc.onconnectionstatechange=this.pc.ondatachannel=null;this.pc.close();
    this.onclose?.(reason,interrupted);
  }
}
