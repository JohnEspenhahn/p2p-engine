import {MotionSender,MotionPlayer,newRoom,normalizeCode,displayCode,formatCodeField} from "/engine/index.js";
import {BerrySession,firstCopy} from "./berry-session.js";

const $=id=>document.getElementById(id),say=text=>{$("status").textContent=text;};
const hex=Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,"0")).join("");
const saved=JSON.parse(localStorage.getItem("berries")??"null")??{key:hex,room:newRoom(),role:"host",copy:await firstCopy()};
const session=window.session=new BerrySession(saved.key,saved.copy);
const berries=Array.from({length:12},(_,i)=>[1+i%4*2.6,1.2+Math.floor(i/4)*3.6]);

function save(){localStorage.setItem("berries",JSON.stringify({...saved,copy:session.copy}));}
session.onChange=()=>{
  if(session.link?.ready){
    saved.room=session.link.room;saved.role=session.link.role;
    say("You are playing together.");
  }
  save();
  const {baskets}=session.copy.state;$("score").textContent=`Host ${baskets.host}, guest ${baskets.guest}`;
};
session.onStatus=()=>{if(session.link?.error)say(session.link.error);};
session.onReconnectUnavailable=()=>say("The other player is away. Get a fresh code to play together.");
// After a dropped connection or a reload, look for the other device without a code.
async function find(room,role){
  const identity=await session.pairedDevice(room,role);
  if(identity){say("Looking for the other player…");session.watchDevice(identity,true);}
}
session.onOffline=find;
session.onChange();
void find(saved.room,saved.role);

$("host").onclick=async()=>{
  say("Getting a code…");
  await session.offer(saved.role==="host"?saved.room:newRoom());
  if(session.link?.state==="offer")say("Your code is "+displayCode(session.link.ticket.code));
};
$("code").oninput=event=>formatCodeField(event.target);
$("join").onclick=()=>{
  session.stopAutomatic();say("Joining…");
  session.joinCode(normalizeCode($("code").value)).catch(error=>say(error.message));
};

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
  const {picked}=session.copy.state,reached=berries.findIndex(([x,z],i)=>!picked[i] && Math.hypot(x-me[0],z-me[1])<.4);
  if(reached>=0 && !session.picking){
    session.picking=true;
    session.pick(reached).catch(error=>say(error.message)).finally(()=>{session.picking=false;});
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
