import {randomBytes,randomInt,createHash} from "node:crypto";
import {isIPv6} from "node:net";
import {decodeSignal} from "../src/signal.js";
import {codeAlphabet,validCode,validHex,validRoom} from "../src/codes.js";
import {reconnectWindow,validMailbox,validPointer,validProof,validRequest} from "../src/identity.js";

const lifetime=10*60;
// Only what fail() says is shown to players.
class Refusal extends Error{constructor(status,message){super(message);this.status=status;}}
function fail(status,message){throw new Refusal(status,message);}
function signal(game,text,kind){
  try{return decodeSignal(game,text,kind);}catch{fail(400,game.text.invitationUnreadable);}
}
const validSecret=value=>validHex(value,48);
// One home connection has a whole /64 of IPv6 addresses, so those count as one.
function network(client){
  if(!isIPv6(client))return client;
  const plain=client.split("%")[0];
  const mapped=plain.match(/^::ffff:(\d+(?:\.\d+){3})$/i);
  if(mapped)return mapped[1];
  const [head,tail]=plain.split("::"),start=head?head.split(":"):[];
  if(tail!==undefined)while(start.length<4)start.push("0");
  return start.slice(0,4).map(part=>parseInt(part,16).toString(16)).join(":")+"::/64";
}
const bucketFor=client=>createHash("sha256").update(network(client)).digest("hex").slice(0,24);
const hour=3600,day=24*hour;

// Asks the game's own check, at most once in five minutes, and revokes what is still in use when
// the budget is spent. If the check itself fails, the limits on the number of credentials still
// hold, so play goes on. Runs whenever players connect. A scheduled job can call it as well.
export async function withinBudget({store,budgetLeft,revoke}){
  if(!budgetLeft)return true;
  const key="relay-budget";
  let known=await store.get(key);
  if(!known){
    try{known=await budgetLeft()?"left":"spent";}
    catch{console.error("Could not check the relay budget.");known="unknown";}
    if(await store.create(key,known,300) && known==="spent" && revoke)await revokeAll(store,revoke);
  }
  return known!=="spent";
}
// The names of the credentials from the last hours, so that they can be revoked.
const live="relay-live";
async function remember(store,iceServers){
  const names=iceServers.map(server=>server.username).filter(Boolean);
  for(let tries=0;tries<5;tries++){
    const old=await store.get(live),next=JSON.stringify([...JSON.parse(old??"[]"),...names].slice(-500));
    if(old?await store.replace(live,old,next,2*hour):await store.create(live,next,2*hour))return;
  }
  console.error("Could not note a relay credential for revoking.");
}
async function revokeAll(store,revoke){
  const names=JSON.parse(await store.get(live)??"[]");
  const results=await Promise.allSettled(names.map(name=>revoke(name)));
  console.error("The relay budget is spent. Revoked",results.filter(r=>r.status==="fulfilled").length,"of",names.length,"credentials.");
}
async function seatRelay(game,store,code,record,role,client,options){
  const {issueRelay,limits,revoke,stun}=options;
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
    const from=bucketFor(client);
    if(!await store.allow(from,8,"relay") || !await store.allow(from,limits.addressPerHour,"relay-hour",hour))fail(429,text.tooManyConnections);
    // Relayed data costs money, and a script can pair with itself.
    if(await withinBudget(options) && await store.allow("all",limits.perHour,"relay-hour",hour) &&
      await store.allow("all",limits.perDay,"relay-day",day)){
      result={iceServers:await issueRelay()};
      if(revoke)await remember(store,result.iceServers);
    }else{
      console.error("The game's relay limit is reached.",stun?.length?"Connecting players directly.":"Refusing connections.");
      if(!stun?.length)fail(503,text.relayDown);
      result={iceServers:[{urls:stun}],direct:true};
    }
  }catch(error){
    await store.replace(key,"pending","retry");
    throw error;
  }
  if(!await store.replace(key,"pending",JSON.stringify(result)))fail(404,text.codeUnknown);
  return result;
}

// How many relay credentials to give out. Two players who connect take two, and two more whenever
// they reconnect. This limits how often someone gets in, not how much they use once they are:
// one credential can open many connections at once. Only budgetLeft looks at the real use.
export const relayLimits={addressPerHour:20,perHour:20,perDay:100};

// The rules of a pairing: one code, one offer, one answer, two seats.
// store        Holds short-lived text. See localPairingStore.
// issueRelay   Returns fresh ICE servers with temporary credentials.
// limits       Replaces any of relayLimits.
// budgetLeft   Asks the relay's provider whether any of the game's budget is left. See usageBudget.
//              Optional, but without it nothing limits what the relay can cost.
// revoke       Optional: ends the credential with this name. Used when the budget is spent. See turnRevoker.
// stun         Optional: STUN addresses. Past a limit, players then connect directly, and can see
//              each other's network address. Without it, they can't connect until the limit resets.
export async function exchange(options,body,client){
  const {game,store}=options;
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
    if(!await store.allow(bucketFor(client),op==="join"?90:15,op))fail(429,text.tooManyAttempts);
  }
  if(op==="reserve"){
    await withinBudget(options);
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
  const raw=await store.get(code),record=raw && JSON.parse(raw);
  const unknown=!record || record.expires<=Date.now();
  // Joining has its own limit. Other requests only cost a player something when they miss.
  if(op!=="join" && (unknown || ![record.host,record.guest].includes(secret)) &&
    !await store.allow(bucketFor(client),60,"miss"))fail(429,text.tooManyAttempts);
  if(unknown)fail(404,text.codeUnknown);
  if(op==="join"){
    if(record.reconnect && secret!==record.guest)fail(404,text.codeUnknown);
    if(record.answer)fail(409,text.codeTaken);
    if(!validSecret(secret))fail(400,text.seatFailed);
    if(body.expectedRoom!==undefined && body.expectedRoom!==record.room)
      fail(409,text.wrongRoom);
    if(record.guest!==secret){
      if(record.guest)fail(409,text.codeTaken);
      if(!await store.replace(code,raw,JSON.stringify({...record,guest:secret}))){
        const latest=JSON.parse(await store.get(code)||"null");
        if(latest?.guest!==secret)fail(409,text.codeTaken);
      }
    }
    // The host sees that someone is here, and prepares its offer.
    if(!record.offer)return {pending:true,expires:record.expires};
    return {offer:record.offer,expires:record.expires,...(record.device?{proof:record.offerProof}:{})};
  }
  if(op==="relay"){
    const guest=record.guest && secret===record.guest && (!record.reconnect || record.offer || record.answer);
    const role=secret===record.host?"host":guest?"guest":null;
    if(!role)fail(403,text.noSeat);
    // Nobody has used the code yet. Only a page from before this rule asks so early.
    if(!record.guest)fail(409,text.versionMismatch);
    return seatRelay(game,store,code,record,role,client,{...options,limits:{...relayLimits,...options.limits}});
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
  return {answer:record.answer||null,joined:Boolean(record.guest),...(record.device && record.answer?{proof:record.answerProof}:{})};
}

// A Node request handler for the game's `endpoint`.
// clientAddress(req) limits attempts per player. Behind a proxy, read the header that your
// proxy sets; the socket's address would be the proxy's own.
// origins lists the sites, such as "https://game.test", whose pages may call from elsewhere.
// Without it, only pages on the server's own site can.
// The other options are exchange's.
export function pairingHandler({game,store,issueRelay,clientAddress=req=>req.socket?.remoteAddress,origins=[],...options}){
  if(!game || !store || typeof issueRelay!=="function")throw Error("The pairing server needs a game, a store and an issueRelay function.");
  const {text}=game;
  return async(req,res)=>{
    res.setHeader("Cache-Control","no-store");res.setHeader("Content-Type","application/json");res.setHeader("Referrer-Policy","no-referrer");
    const {origin}=req.headers,welcome=origins.includes(origin);
    if(origins.length)res.setHeader("Vary","Origin");
    if(welcome)res.setHeader("Access-Control-Allow-Origin",origin);
    try{
      if(req.method==="OPTIONS" && welcome){
        res.setHeader("Access-Control-Allow-Headers","content-type, "+game.header);res.setHeader("Access-Control-Max-Age","86400");
        res.statusCode=204;res.end();return;
      }
      if(req.method!=="POST"){res.setHeader("Allow","POST");fail(405,text.wrongMethod);}
      if(req.headers[game.header]!=="1" || !welcome && req.headers["sec-fetch-site"]==="cross-site")fail(403,text.wrongOrigin);
      let body=req.body;
      if(body===undefined){
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>36000)fail(413,text.invitationTooLong);chunks.push(chunk);}
        body=Buffer.concat(chunks).toString();
      }
      if(typeof body==="string"){if(body.length>36000)fail(413,text.invitationTooLong);try{body=JSON.parse(body);}catch{fail(400,text.invalidRequest);}}
      if(JSON.stringify(body??null).length>36000)fail(413,text.invitationTooLong);
      const result=await exchange({game,store,issueRelay,...options},body,String(clientAddress(req)));
      res.end(JSON.stringify(result));
    }catch(e){
      res.statusCode=e instanceof Refusal?e.status:503;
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
    allow(ip,limit,op,seconds=60){const key=op+":"+ip;let e=entry(key);if(!e){e={value:0,until:Date.now()+seconds*1000};entries.set(key,e);}return ++e.value<=limit;},
    get(code){return entry(code)?.value;},
    create(code,value,ttl){if(entry(code))return false;entries.set(code,{value,until:Date.now()+ttl*1000});return true;},
    replace(code,old,value,ttl){
      const e=entry(code);if(e?.value!==old)return false;
      e.value=value;if(ttl!==undefined)e.until=Date.now()+ttl*1000;return true;
    },
    remove(code,host){const e=entry(code);if(e && JSON.parse(e.value).host===host)entries.delete(code);}
  };
}
