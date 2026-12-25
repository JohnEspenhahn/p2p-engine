import {validCode,validHex} from "./codes.js";

export async function pairRequest(game,op,fields,signal){
  // A request timeout is independent of the lifetime of the whole invitation.
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)abort();else signal?.addEventListener("abort",abort,{once:true});
  const timeout=setTimeout(abort,10000);
  try{
    const res=await fetch(game.endpoint,{method:"POST",headers:{"Content-Type":"application/json",[game.header]:"1"},
      cache:"no-store",redirect:"error",body:JSON.stringify({op,...fields}),signal:controller.signal});
    if(!res.ok){
      const data=await res.json().catch(()=>({}));
      throw Object.assign(Error(data.error||game.text.serviceDown),{status:res.status});
    }
    return await res.json();
  }catch(e){
    if(signal?.aborted)throw e;
    game.log.event("room code "+op+" failed",e.status?"HTTP "+e.status:"network or timeout");
    if(controller.signal.aborted)throw Error(game.text.serviceSlow);
    throw e;
  }finally{clearTimeout(timeout);signal?.removeEventListener("abort",abort);}
}

export function wait(ms,signal){
  return new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);signal.removeEventListener("abort",done);resolve();};
    const timer=setTimeout(done,ms);signal.addEventListener("abort",done,{once:true});
    if(signal.aborted)done();
  });
}

export function validTicket(ticket){
  const now=Date.now();
  return validCode(ticket?.code) && validHex(ticket.id,24) && validHex(ticket.secret,48) &&
    Number.isSafeInteger(ticket.expires) && ticket.expires>now && ticket.expires<=now+15*60*1000;
}

export async function relayServers(game,{code,secret},signal){
  // Retrying a lost response looks up the same seat instead of minting another credential.
  const deadline=Date.now()+18000;
  let failures=0;
  while(!signal.aborted && Date.now()<deadline && failures<2){
    try{
      const {iceServers,direct,pending}=await pairRequest(game,"relay",{code,secret},signal);
      if(iceServers)return {iceServers,direct:direct===true};
      if(!pending)failures++;
    }catch(error){
      if(signal.aborted)break;
      if(error.status && error.status<500)throw error;
      failures++;
      if(failures<2)game.log.event("retrying relay credential request");
    }
    await wait(500,signal);
  }
  if(signal.aborted)throw Error(game.text.invitationClosed);
  game.log.event("relay setup unavailable");
  throw Error(game.text.relayDown);
}

// Guest: the host prepares its side after the first of these arrives.
export async function joinWhenReady(game,fields,signal){
  const deadline=Date.now()+35000;
  for(;;){
    const data=await pairRequest(game,"join",fields,signal);
    if(data.offer || signal.aborted)return data;
    if(Date.now()>deadline)throw Error(game.text.unreachable);
    await wait(1500,signal);
  }
}

async function pollUntil(link,{code,secret,expires},done){
  const {game}=link,signal=link.lifetime.signal;
  while(!signal.aborted && link.state==="offer" && Date.now()<expires){
    await wait(Math.min(1500,expires-Date.now()),signal);
    if(signal.aborted || link.state!=="offer")return;
    if(Date.now()>=expires)break;
    let data;
    try{data=await pairRequest(game,"poll",{code,secret},signal);}
    catch(e){if(signal.aborted)return;if(!e.status || e.status>=500){await wait(2000,signal);continue;}throw e;}
    if(link.state!=="offer")return;
    if(done(data))return data;
  }
  if(!signal.aborted && link.state==="offer")throw Error(game.text.codeExpired);
}
export const awaitGuest=(link,ticket)=>pollUntil(link,ticket,data=>data.joined);
export async function awaitReply(link,ticket,verifyReply){
  const {game}=link,data=await pollUntil(link,ticket,data=>data.answer);
  if(!data)return;
  if(verifyReply && !await verifyReply(data))throw Error(game.text.badSignature);
  if(link.lifetime.signal.aborted)return;
  game.log.event("automatic reply received");await link.finish(data.answer);
}
