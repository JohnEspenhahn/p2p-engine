import {MotionSender,MotionPlayer,normalizeCode,displayCode,formatCodeField} from "/engine/index.js";
import {BerrySession} from "./berry-session.js";
import {berries as amount} from "./rules.js";

const $=id=>document.getElementById(id),say=text=>{$("status").textContent=text;};
// A secret that only this browser knows.
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,"0")).join("");
const key=localStorage.getItem("berries-key")??secret();localStorage.setItem("berries-key",key);
const session=window.session=new BerrySession(key);
const berries=Array.from({length:amount},(_,i)=>[1+i%4*2.6,1.2+Math.floor(i/4)*3.6]);
const together={new:"You are playing together.",same:"You are playing together again.",
  host:"You are together again, with everything that was picked meanwhile.",both:"You are together again. What each of you did alone was joined."};

session.onChange=({basket})=>{$("score").textContent=basket+" in the basket";};
session.onRejoined=outcome=>say(together[outcome]??together.host);
session.onStatus=()=>{if(session.link?.error)say(session.link.error);else if(!session.together)say("Playing alone. Looking for the other player…");};
session.onReconnectUnavailable=()=>say("The other player is away. Play on alone, or get a fresh code.");
await session.open();
if(!session.saves.persistent)say("This browser won’t keep your game.");
if(await session.resume())say("Playing alone. Looking for the other player…");

const attempt=command=>session.act(command).catch(error=>say(error.message));
$("eat").onclick=()=>attempt({eat:true});
$("host").onclick=async()=>{
  say("Getting a code…");
  await session.invite();
  if(session.link?.state==="offer")say("Your code is "+displayCode(session.link.ticket.code));
};
$("code").oninput=event=>formatCodeField(event.target);
$("join").onclick=()=>{say("Joining…");session.join(normalizeCode($("code").value)).catch(error=>say(error.message));};

const canvas=document.querySelector("canvas"),paint=canvas.getContext("2d"),scale=48;
const sender=new MotionSender(),player=new MotionPlayer(),me=window.me=[5,9,0];
let target=null,before=performance.now();
canvas.onpointerdown=event=>{
  target=[event.offsetX/canvas.clientWidth*10,event.offsetY/canvas.clientHeight*10];
};
function person([x,z],color){
  paint.fillStyle=color;paint.beginPath();paint.arc(x*scale,z*scale,12,0,7);paint.fill();
}
requestAnimationFrame(function draw(now){
  const step=Math.min(.1,(now-before)/1000)*3;before=now;
  if(target){
    const dx=target[0]-me[0],dz=target[1]-me[1],far=Math.hypot(dx,dz);
    if(far<step)target=null;
    else{me[0]+=dx/far*step;me[1]+=dz/far*step;me[2]=Math.atan2(dx,dz);}
  }
  const {picked}=session.state,reached=berries.findIndex(([x,z],i)=>!picked[i] && Math.hypot(x-me[0],z-me[1])<.4);
  if(reached>=0 && !session.picking){
    session.picking=true;
    attempt({pick:reached}).finally(()=>{session.picking=false;});
  }
  paint.clearRect(0,0,480,480);
  berries.forEach(([x,z],i)=>{if(!picked[i]){paint.fillStyle="#7a2350";paint.fillRect(x*scale-6,z*scale-6,12,12);}});
  const {link}=session;
  if(link?.ready){
    const update=sender.sample({type:"presence",pose:[...me]},now);
    if(update)try{link.sendPresence(update.packet,update.important);}catch{/* The link is closing. */}
    const other=window.other=player.sample(link.other?.pose,link.other?.motion,now);
    if(other)person(other,"#e58b4a");
  }
  person(me,"#2f4a7a");
  requestAnimationFrame(draw);
});
