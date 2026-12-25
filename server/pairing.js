import {randomBytes,randomInt,createHash} from "node:crypto";
import {decodeSignal} from "../src/signal.js";
import {codeAlphabet,validCode,validHex,validRoom} from "../src/codes.js";
import {reconnectWindow,validMailbox,validPointer,validProof,validRequest} from "../src/identity.js";

const lifetime=10*60;
function fail(status,message){throw Object.assign(Error(message),{status});}
function signal(game,text,kind){
  try{return decodeSignal(game,text,kind);}catch{fail(400,game.text.invitationUnreadable);}
}
const validSecret=value=>validHex(value,48);
const bucketFor=client=>createHash("sha256").update(client).digest("hex").slice(0,24);

async function seatRelay(game,store,code,record,role,client,issueRelay){
  const {text}=game,key=code+":"+record.id+":"+role+":relay";
  const current=await store.get(key);
  if(current==="pending")return {pending:true};
  if(current && current!=="retry")return JSON.parse(current);

  const ttl=Math.max(1,Math.ceil((record.expires-Date.now())/1000));
  const claimed=current==="retry"
    ?await store.replace(key,"retry","pending")
    :await store.create(key,"pending",ttl);
  if(!claimed)return {pending:true};
  let result;
  try{
    if(!await store.allow(bucketFor(client),8,"relay"))fail(429,text.tooManyConnections);
    result={iceServers:await issueRelay()};
  }catch(error){
    await store.replace(key,"pending","retry");
    throw error;
  }
  if(!await store.replace(key,"pending",JSON.stringify(result)))fail(404,text.codeUnknown);
  return result;
}

// The rules of a pairing: one code, one offer, one answer, two seats. `store` holds
// short-lived text (see localPairingStore) and `issueRelay` returns fresh ICE servers.
export async function exchange({game,store,issueRelay},body,client){
  const {text}=game;
  const {op,code,secret}=body??{};
  if(op==="rendezvous"){
    const {mailbox,slot,value}=body;
    const valid=slot==="request"?validRequest:validPointer;
    if(!validMailbox(mailbox) || !["request","offer"].includes(slot) || value!==undefined &&
      (!valid(value) || Object.keys(value).length!==(slot==="request"?4:2)))fail(400,text.invalidReconnect);
    if(!await store.allow(bucketFor(client),90,op))fail(429,text.tooManyAttempts);
    const key="reconnect:"+mailbox+":"+slot,old=await store.get(key);
    if(value===undefined)return {value:old?JSON.parse(old):null};
    const ttl=slot==="request"?Math.max(1,Math.ceil((value.expires-Date.now())/1000)):reconnectWindow/1000;
    const raw=JSON.stringify(value);
    if(old===raw || (old?await store.replace(key,old,raw,ttl):await store.create(key,raw,ttl)))return {};
    fail(409,text.reconnectChanged);
  }
  if(["reserve","renew","join"].includes(op)){
    if(!await store.allow(bucketFor(client),op==="join"?60:15,op))fail(429,text.tooManyAttempts);
  }
  if(op==="reserve"){
    const {room,id,reconnect,device}=body;
    if(!validRoom(room) || !validHex(id,24))
      fail(400,text.invitationUnreadable);
    if(reconnect!==undefined && !validSecret(reconnect) || device!==undefined && (device!==true || !validSecret(reconnect)))fail(400,text.invitationUnreadable);
    const host=randomBytes(24).toString("hex"),expires=Date.now()+lifetime*1000;
    const raw=JSON.stringify({room,id,host,expires,...(reconnect?{reconnect:true,guest:reconnect}:{}),...(device?{device:true}:{})});
    for(let i=0;i<4;i++){
      const key=Array.from({length:8},()=>codeAlphabet[randomInt(codeAlphabet.length)]).join("");
      if(await store.create(key,raw,lifetime))return {code:key,secret:host,expires};
    }
    fail(503,text.codesExhausted);
  }
  if(!["publish","join","answer","poll","cancel","relay","renew"].includes(op))fail(400,text.unknownRequest);
  if(!validCode(code))fail(400,text.codeInvalid);
  const raw=await store.get(code);
  if(!raw)fail(404,text.codeUnknown);
  const record=JSON.parse(raw);
  if(record.expires<=Date.now())fail(404,text.codeUnknown);
  if(op==="join"){
    if(record.reconnect && secret!==record.guest)fail(404,text.codeUnknown);
    if(record.answer)fail(409,text.codeTaken);
    if(!record.offer && !record.reconnect)fail(404,text.codeUnknown);
    if(!validSecret(secret))fail(400,text.seatFailed);
    if(body.expectedRoom!==undefined && body.expectedRoom!==record.room)
      fail(409,text.wrongRoom);
    if(!record.offer)return {pending:true,expires:record.expires};
    if(record.guest!==secret){
      if(record.guest)fail(409,text.codeTaken);
      if(!await store.replace(code,raw,JSON.stringify({...record,guest:secret}))){
        const latest=JSON.parse(await store.get(code)||"null");
        if(latest?.guest!==secret || !latest.offer)fail(409,text.codeTaken);
      }
    }
    return {offer:record.offer,expires:record.expires,...(record.device?{proof:record.offerProof}:{})};
  }
  if(op==="relay"){
    const guest=record.guest && secret===record.guest && (!record.reconnect || record.offer || record.answer);
    const role=secret===record.host?"host":guest?"guest":null;
    if(!role)fail(403,text.noSeat);
    return seatRelay(game,store,code,record,role,client,issueRelay);
  }
  if(op==="answer"){
    if(!record.guest || secret!==record.guest)fail(403,text.noSeat);
    const {room,id}=signal(game,body.answer,"a");
    if(room!==record.room || id!==record.id)fail(409,text.wrongReply);
    if(record.device && !validProof(body.proof))fail(400,text.invalidSignature);
    if(record.answer===body.answer && (!record.device || record.answerProof===body.proof))return {};
    if(record.answer || !await store.replace(code,raw,JSON.stringify({...record,offer:undefined,offerProof:undefined,answer:body.answer,
      ...(record.device?{answerProof:body.proof}:{})})))fail(409,text.codeUsed);
    return {};
  }
  if(secret!==record.host)fail(403,text.notYourInvite);
  if(op==="renew"){
    if(!record.reconnect || record.offer || record.answer)fail(409,text.codeNotRenewable);
    const expires=Date.now()+lifetime*1000;
    if(!await store.replace(code,raw,JSON.stringify({...record,expires}),lifetime))fail(409,text.codeChanged);
    return {expires};
  }
  if(op==="publish"){
    const {room,id}=signal(game,body.offer,"o");
    if(room!==record.room || id!==record.id)fail(409,text.wrongOffer);
    if(record.device && !validProof(body.proof))fail(400,text.invalidSignature);
    if(record.offer===body.offer && (!record.device || record.offerProof===body.proof))return {};
    if(record.offer || record.answer || !await store.replace(code,raw,JSON.stringify({...record,offer:body.offer,
      ...(record.device?{offerProof:body.proof}:{})})))
      fail(409,text.codeHasInvite);
    return {};
  }
  if(op==="cancel"){await store.remove(code,record.host);return {};}
  return {answer:record.answer||null,...(record.device && record.answer?{proof:record.answerProof}:{})};
}

// A Node request handler for the game's `endpoint`.
// clientAddress(req) limits attempts per player. Behind a proxy, read the header that your
// proxy sets; the socket's address would be the proxy's own.
export function pairingHandler({game,store,issueRelay,clientAddress=req=>req.socket?.remoteAddress}){
  if(!game || !store || typeof issueRelay!=="function")throw Error("The pairing server needs a game, a store and an issueRelay function.");
  const {text}=game;
  return async(req,res)=>{
    res.setHeader("Cache-Control","no-store");res.setHeader("Content-Type","application/json");res.setHeader("Referrer-Policy","no-referrer");
    try{
      if(req.method!=="POST"){res.setHeader("Allow","POST");fail(405,text.wrongMethod);}
      if(req.headers[game.header]!=="1" || req.headers["sec-fetch-site"]==="cross-site")fail(403,text.wrongOrigin);
      let body=req.body;
      if(body===undefined){
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>36000)fail(413,text.invitationTooLong);chunks.push(chunk);}
        body=Buffer.concat(chunks).toString();
      }
      if(typeof body==="string"){if(body.length>36000)fail(413,text.invitationTooLong);try{body=JSON.parse(body);}catch{fail(400,text.invalidRequest);}}
      if(JSON.stringify(body??null).length>36000)fail(413,text.invitationTooLong);
      const result=await exchange({game,store,issueRelay},body,String(clientAddress(req)));
      res.end(JSON.stringify(result));
    }catch(e){
      res.statusCode=e.status||503;
      if(res.statusCode>=500)console.warn("Pairing service unavailable",res.statusCode);
      res.end(JSON.stringify({error:res.statusCode>=500?text.serviceDown:e.message}));
    }
  };
}

// For a single server process. Several processes or serverless functions need a shared store,
// such as redisPairingStore. Expire offers even while idle.
export function localPairingStore(){
  const entries=new Map();
  function entry(key){const e=entries.get(key);if(e && e.until<=Date.now()){entries.delete(key);return;}return e;}
  setInterval(()=>{for(const key of entries.keys())entry(key);},30000).unref();
  return {
    allow(ip,limit,op){const key=op+":"+ip;let e=entry(key);if(!e){e={value:0,until:Date.now()+60000};entries.set(key,e);}return ++e.value<=limit;},
    get(code){return entry(code)?.value;},
    create(code,value,ttl){if(entry(code))return false;entries.set(code,{value,until:Date.now()+ttl*1000});return true;},
    replace(code,old,value,ttl){
      const e=entry(code);if(e?.value!==old)return false;
      e.value=value;if(ttl!==undefined)e.until=Date.now()+ttl*1000;return true;
    },
    remove(code,host){const e=entry(code);if(e && JSON.parse(e.value).host===host)entries.delete(code);}
  };
}
