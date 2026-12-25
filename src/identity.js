// Two devices that have played together keep a key pair each, so that they can find
// and recognise each other again without a code.
import {randomHex,validCode,validHex} from "./codes.js";

const algorithm={name:"ECDSA",namedCurve:"P-256"};
const signatureAlgorithm={name:"ECDSA",hash:"SHA-256"};
const month=30*24*60*60*1000;
export const reconnectWindow=90000;
const encoder=new TextEncoder();
const hex=data=>Array.from(new Uint8Array(data),byte=>byte.toString(16).padStart(2,"0")).join("");
const bytes=value=>Uint8Array.from(value.match(/../g),byte=>parseInt(byte,16));
export const randomSecret=()=>randomHex(48);
export const validMailbox=value=>validHex(value,64);
export const validProof=value=>validHex(value,128);
export const validRequest=(request,now=Date.now())=>validHex(request?.nonce,48) && validHex(request?.secret,48) &&
  Number.isSafeInteger(request.expires) && request.expires>now && request.expires<=now+reconnectWindow && validProof(request.proof);
export const validPointer=pointer=>validHex(pointer?.nonce,48) && validCode(pointer.code);
const validPublic=value=>validHex(value,130) && value.startsWith("04");
const validEnrollment=(expires,now)=>Number.isSafeInteger(expires) && expires>now && expires<=now+month+reconnectWindow;
const sign=async(key,data)=>hex(await crypto.subtle.sign(signatureAlgorithm,key,data));
const verify=(key,data,proof)=>validProof(proof) && crypto.subtle.verify(signatureAlgorithm,key,bytes(proof),data);

export async function newIdentity(){
  const keys=await crypto.subtle.generateKey(algorithm,false,["sign","verify"]);
  return {privateKey:keys.privateKey,publicKey:hex(await crypto.subtle.exportKey("raw",keys.publicKey)),seed:randomSecret()};
}

export async function pairIdentity(game,room,role,local,remote,expires,now=Date.now()){
  if(!validPublic(remote?.publicKey) || remote.publicKey===local.publicKey || !validHex(remote.seed,48) ||
    remote.seed===local.seed || !validEnrollment(expires,now))throw Error(game.text.unverified);
  const peerKey=await crypto.subtle.importKey("raw",bytes(remote.publicKey),algorithm,false,["verify"]);
  const host=role==="host"?local:remote,guest=role==="host"?remote:local;
  const mailbox=hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([
    game.domain+".rendezvous.v1",room,host.publicKey,guest.publicKey,host.seed,guest.seed,expires
  ]))));
  return {room,role,mailbox,expires,privateKey:local.privateKey,peerKey};
}

export const enrollmentExpiry=()=>Date.now()+month;
const enrollment=(game,room,link,role,expires,device)=>encoder.encode(JSON.stringify([
  game.domain+".enrollment.v1",room,link,role,expires,device.publicKey,device.seed
]));

export function proveEnrollment(game,room,link,role,expires,local){
  return sign(local.privateKey,enrollment(game,room,link,role,expires,local));
}

export function verifyEnrollment(game,identity,link,device){
  const peer=identity.role==="host"?"guest":"host";
  return verify(identity.peerKey,enrollment(game,identity.room,link,peer,identity.expires,device),device.proof);
}

const transcript=(game,identity,type,fields)=>encoder.encode(JSON.stringify([
  game.domain+".reconnect.v1",identity.room,identity.mailbox,identity.expires,type,...fields
]));

export function signReconnect(game,identity,type,fields){
  return sign(identity.privateKey,transcript(game,identity,type,fields));
}

export function verifyReconnect(game,identity,type,fields,proof){
  return verify(identity.peerKey,transcript(game,identity,type,fields),proof);
}

function identityStore(game,room,mode,operate){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open(game.name+"-device-identities",1);
    open.onupgradeneeded=()=>open.result.createObjectStore("crews");
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result,tx=db.transaction("crews",mode),result=operate(tx.objectStore("crews"),room);
      tx.oncomplete=()=>{db.close();resolve(result.result);};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}

export async function loadIdentity(game,room,role){
  const record=await identityStore(game,room,"readonly",(store,key)=>store.get(key));
  return record?.role===role && validEnrollment(record.expires,Date.now())?record:null;
}

export const saveIdentity=(game,identity)=>identityStore(game,identity.room,"readwrite",(store,key)=>store.put(identity,key));
export const forgetIdentity=(game,room)=>identityStore(game,room,"readwrite",(store,key)=>store.delete(key));
