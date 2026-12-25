// Smooth walking over an uneven connection. A pose is [x, z, yaw] in metres and radians.
// The sender thins out samples and adds speed; the player renders slightly behind, so late
// and lost packets do not show.
const clamp=(v,max)=>Math.max(-max,Math.min(max,v));
const round=v=>Math.round(v*1000)/1000;
const angle=(from,to)=>Math.atan2(Math.sin(to-from),Math.cos(to-from));
const idle=[0,0,0];
const sampleEvery=55,heartbeat=850,blendBuffer=85,predictFor=135;

// read, write   Where a packet keeps its pose.
// mode          Text that changes when an update must not be lost, such as the place someone is in.
export class MotionSender{
  constructor({maxSpeed=5.5,maxTurn=9,mode=()=>"",read=packet=>packet.pose,write=(packet,pose)=>{packet.pose=pose;}}={}){
    Object.assign(this,{maxSpeed,maxTurn,modeOf:mode,read,write});
  }
  // Returns {packet, important} for PeerLink.sendPresence, or undefined when nothing needs sending.
  sample(packet,now){
    const pose=this.read(packet);
    const mode=this.modeOf(packet);
    const important=mode!==this.mode;
    if(!important && now-this.sampled<sampleEvery)return;
    const last=this.pose,elapsed=(now-this.sampled)/1000;
    const current=pose?.map(round);
    let velocity=idle;
    if(!important && current && last && elapsed>0 && elapsed<.28){
      const vx=(current[0]-last[0])/elapsed,vz=(current[1]-last[1])/elapsed;
      if(Math.hypot(vx,vz)<=this.maxSpeed)velocity=[round(vx),round(vz),round(clamp(angle(last[2],current[2])/elapsed,this.maxTurn))];
    }
    this.mode=mode;this.sampled=now;this.pose=current;
    if(current)this.write(packet,current);
    const moving=velocity.some(v=>v!==0),stopped=this.moving && !moving;
    this.moving=moving;
    const stamp=JSON.stringify(packet);
    if(!important && !stopped && stamp===this.stamp && now-this.sent<heartbeat)return;
    this.stamp=stamp;this.sent=now;
    packet.seq=this.sequence=(this.sequence??0)+1;
    if(current)packet.motion=[Math.round(now),...velocity];
    return {packet,important:important || stopped};
  }
}

export function readMotion(input,received,{maxSpeed=5.5,maxTurn=9}={}){
  if(!Array.isArray(input) || input.length!==4 || !input.every(Number.isFinite))return null;
  const [at,x,z,yaw]=input;
  return Number.isSafeInteger(at) && at>=0 && Math.hypot(x,z)<=maxSpeed+.01 && Math.abs(yaw)<=maxTurn?{at,received,velocity:[x,z,yaw]}:null;
}

// Estimate the sender's clock from the least delayed recent packets. Render a
// short window behind it so irregular arrivals don't set the character's speed.
export class MotionPlayer{
  // jump: metres between two samples beyond which someone was moved, not walking.
  constructor({maxSpeed=5.5,maxTurn=9,jump=2.2}={}){Object.assign(this,{maxSpeed,maxTurn,jump});}
  clear(){this.samples=[];this.last=null;this.played=undefined;}
  sample(pose,motion,now){
    if(!pose){this.clear();return null;}
    if(!this.samples)this.clear();
    if(pose!==this.last){
      const before=this.samples.at(-1),received=motion?.received??now,at=motion?.at??received;
      if(before && (Boolean(motion)!==before.timed || received-before.received>heartbeat*2 ||
        Math.hypot(pose[0]-before.pose[0],pose[1]-before.pose[1])>this.jump))this.clear();
      const prior=this.samples.at(-1);
      let velocity=motion?.velocity??idle;
      if(!motion && prior && at-prior.at>=25 && at-prior.at<=250){
        const dt=(at-prior.at)/1000,dx=pose[0]-prior.pose[0],dz=pose[1]-prior.pose[1];
        if(Math.hypot(dx,dz)<=this.maxSpeed*dt)velocity=[dx/dt,dz/dt,clamp(angle(prior.pose[2],pose[2])/dt,this.maxTurn)];
      }
      this.samples.push({pose,at:Math.max(at,(prior?.at??-1)+1),received,timed:!!motion,velocity});
      if(this.samples.length>12)this.samples.shift();
      this.offset=Math.min(...this.samples.map(s=>s.received-s.at));
      this.last=pose;
    }
    const list=this.samples,last=list.at(-1);
    const target=now-this.offset-blendBuffer,elapsed=now-this.rendered;
    const time=this.played===undefined || elapsed>1000?target:
      this.played+Math.min(elapsed*1.25,Math.max(elapsed*.75,target-this.played));
    this.rendered=now;this.played=time;
    const index=list.findIndex(s=>s.at>=time);
    if(index===0)return list[0].pose;
    if(index>0){
      const a=list[index-1],b=list[index];
      // After a gap, avoid replaying a long, very slow walk between two fixes.
      const start=b.at-a.at>250?b.at-sampleEvery:a.at;
      const mix=Math.max(0,(time-start)/(b.at-start));
      return [a.pose[0]+(b.pose[0]-a.pose[0])*mix,a.pose[1]+(b.pose[1]-a.pose[1])*mix,
        a.pose[2]+angle(a.pose[2],b.pose[2])*mix];
    }
    const lead=Math.min(predictFor,Math.max(0,time-last.at))/1000;
    return last.pose.map((v,i)=>v+last.velocity[i]*lead);
  }
}
