import {decodeSignal} from "./signal.js";
import {pairRequest,awaitReply,wait,validTicket} from "./pairing.js";
import {newIdentity,pairIdentity,enrollmentExpiry,saveIdentity,randomSecret,reconnectWindow,
  validRequest,validPointer,proveEnrollment,verifyEnrollment,signReconnect,verifyReconnect} from "./identity.js";

// This name, like the "crews" store in identity.js, is already in use on players' devices.
export const deviceMessage="crew-device";
async function enrollmentPacket(link,local,expires){
  const proof=await proveEnrollment(link.game,link.room,link.id,link.role,expires,local);
  return {type:deviceMessage,publicKey:local.publicKey,seed:local.seed,expires,proof};
}
// Enrollment takes place over the data channel of a successful code pairing.
// Do not replace the pinned keys when resuming over an already signed offer.
export async function enrollHost(link){
  const local=await newIdentity();
  const expires=enrollmentExpiry();
  const message=await enrollmentPacket(link,local,expires);
  if(link.lifetime.signal.aborted)return;
  link.deviceEnrollment={local,expires};
  link.send(message);
}

export async function enrollPeer(link,message){
  if(!link.ready || !link.remembers || link.automatic || link.deviceEnrolled)return;
  const host=link.role==="host",pending=link.deviceEnrollment;
  if(host && !pending)return;
  link.deviceEnrolled=true;
  delete link.deviceEnrollment;
  const local=host?pending.local:await newIdentity(),expires=host?pending.expires:message.expires;
  const identity=await pairIdentity(link.game,link.room,link.role,local,message,expires);
  if(!await verifyEnrollment(link.game,identity,link.id,message))throw Error(link.game.text.unverified);
  const reply=host?null:await enrollmentPacket(link,local,expires);
  if(link.lifetime.signal.aborted)return;
  await saveIdentity(link.game,identity);
  if(reply && !link.lifetime.signal.aborted)link.send(reply);
}

// Redis only holds short-lived rendezvous messages. Every SDP, including the
// DTLS fingerprint authenticated by WebRTC, is verified before ICE is started.
export async function reconnectDevice(session,attempt){
  const {game}=session,{identity,controller:{signal}}=attempt,{room,role,mailbox}=identity;
  const signatureError=game.text.unverified;
  const rendezvous=(slot,value)=>pairRequest(game,"rendezvous",{mailbox,slot,value},signal);
  let request;
  while(!signal.aborted && Date.now()<identity.expires){
    if(globalThis.navigator?.onLine!==false){
      try{
        if(role==="host"){
          const {value}=await rendezvous("request");
          if(validRequest(value) && value.expires>Math.max(Date.now()+40000,identity.lastRequestExpires??0)){
            request=value;
            const fields=[value.nonce,value.secret,value.expires];
            if(!await verifyReconnect(game,identity,"guest-request",fields,value.proof))throw Error(signatureError);
            if(signal.aborted)return;
            // The mailbox outlives a tab. Remember the accepted challenge so a
            // reload or a disconnect cannot make this host answer it again.
            identity.lastRequestExpires=value.expires;
            await saveIdentity(game,identity);
            if(signal.aborted)return;
            await offerDevice(session,attempt,value,rendezvous);
            return;
          }
        }else{
          if(!request || Date.now()>=request.expires-5000){
            const value={nonce:randomSecret(),secret:randomSecret(),expires:Date.now()+reconnectWindow-5000};
            value.proof=await signReconnect(game,identity,"guest-request",[value.nonce,value.secret,value.expires]);
            await rendezvous("request",value);
            request=value;
          }
          const {value}=await rendezvous("offer");
          if(validPointer(value) && value.nonce===request.nonce){
            const seat={code:value.code,secret:request.secret};
            const offer=await pairRequest(game,"join",{...seat,expectedRoom:room},signal);
            if(!offer.pending){await answerDevice(session,attempt,request,seat,offer);return;}
          }
        }
      }catch(error){
        if(signal.aborted)return;
        if(attempt.link || error.message===signatureError || error.status && ![409,429].includes(error.status) && error.status<500)throw error;
      }
    }
    await wait(globalThis.document?.hidden || Date.now()-attempt.started>=24000?12000:4000,signal);
  }
  if(!signal.aborted)throw Error(game.text.pairingExpired);
}

async function offerDevice(session,attempt,request,rendezvous){
  const {game}=session,{identity,controller:{signal}}=attempt;
  const link=attempt.link=session.attach("host",identity.room);
  link.automatic=attempt;
  link.ticket=await pairRequest(game,"reserve",{room:link.room,id:link.id,reconnect:request.secret,device:true},link.lifetime.signal);
  await link.offer(link.ticket);
  if(Date.now()>=identity.expires || Date.now()>=request.expires)throw Error(game.text.pairingExpired);
  const {code,secret,expires}=link.ticket,offer=link.offerSignal;
  const fields=[request.nonce,code,expires,offer];
  const proof=await signReconnect(game,identity,"host-offer",fields);
  await pairRequest(game,"publish",{code,secret,offer,proof},link.lifetime.signal);
  await rendezvous("offer",{nonce:request.nonce,code});
  if(signal.aborted)return;
  link.state="offer";
  await awaitReply(link,{...link.ticket,expires:Math.min(expires,request.expires)},data=>
    Date.now()<Math.min(identity.expires,request.expires) && verifyReconnect(game,identity,"guest-answer",[...fields,data.answer],data.proof));
}

async function answerDevice(session,attempt,request,seat,{offer,expires,proof}){
  const {game}=session,{identity,controller:{signal}}=attempt,fields=[request.nonce,seat.code,expires,offer];
  const decoded=decodeSignal(game,offer,"o");
  if(decoded.room!==identity.room || decoded.version!==game.version ||
    !validTicket({...seat,id:decoded.id,expires}) ||
    Date.now()>=Math.min(identity.expires,request.expires) || !await verifyReconnect(game,identity,"host-offer",fields,proof))throw Error(game.text.unverified);
  if(signal.aborted)return;
  const link=attempt.link=session.attach("guest",decoded.room,decoded.id);
  link.automatic=attempt;
  await link.answer(decoded.description,seat);
  const answer=link.reply;
  const signed=await signReconnect(game,identity,"guest-answer",[...fields,answer]);
  await pairRequest(game,"answer",{...seat,answer,proof:signed},link.lifetime.signal);
  if(!link.ready && link.state!=="open"){link.state="connecting";link.deadline(35000);}
}
