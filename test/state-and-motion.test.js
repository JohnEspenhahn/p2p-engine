import test from "node:test";
import assert from "node:assert/strict";
import {stateSync,MotionSender,MotionPlayer,readMotion} from "../src/index.js";

const sync=stateSync();
const copy=state=>({schema:1,state,head:{version:state.v,checksum:String(state.v)}});
test("changes patch nested arrays, additions and deletions of any field",()=>{
  const before=copy({v:1,land:{garden:[{kind:"fern",petals:[1,2,3]}],retired:true}});
  const after=copy({v:2,land:{garden:[{kind:"fern",petals:[1]},{name:"tulip"}]},picked:{"apple 3 7":2}});
  assert.deepEqual(sync.apply(before,JSON.parse(JSON.stringify(sync.change(before,after)))),after);
  assert.equal(before.state.land.retired,true,"the old copy is left alone");
  assert.ok(!JSON.stringify(sync.change(after,copy({...after.state,v:3}))).includes("tulip"),"only what changed is sent");
});
test("a damaged copy is repaired field by field, from checksums alone",async()=>{
  const right=copy({v:4,gold:50,log:["a","b"],land:{x:1}}),wrong=copy({v:4,gold:17,log:["a","b"],stray:true});
  const ours=await sync.tree(right),theirs=await sync.tree(wrong);
  assert.notEqual(ours.root,theirs.root);
  const repair=JSON.parse(JSON.stringify(sync.repair(right,theirs,ours)));
  assert.deepEqual(repair.ops,[[["stray"]],[["gold"],50],[["land"],{x:1}]]);
  assert.equal((await sync.tree(sync.apply(wrong,repair))).root,ours.root);
  assert.equal(await sync.tree({}),null);
});
test("changes cannot reach outside the state",()=>{
  const from=copy({v:1,list:[1,2],land:{}});
  for(const ops of [[[["__proto__","x"],1]],[[["land","constructor"],1]],[[["missing","x"],1]],[[["list","5"],1]],[[["list","0"]]],[[[],1]],["x"]])
    assert.throws(()=>sync.apply(from,{head:from.head,ops}));
});

test("motion stays smooth during packet bursts, loss, and a stop",()=>{
  const player=new MotionPlayer(),sender=new MotionSender({mode:packet=>packet.place}),packets=[];
  for(let time=0;time<=1900;time+=60){
    const sample=sender.sample({type:"presence",place:"field",pose:[Math.min(1.2,time/1000)*3,0,time<700?3.13:-3.13]},time);
    if(!sample || [300,600,660].includes(time))continue;
    const delay=time%180===0?12:time%120===0?100:42;
    packets.push({packet:sample.packet,arrival:time+delay,important:sample.important});
  }
  assert.ok(packets.some(({packet,important})=>important && packet.motion[0]===1260 && packet.motion[1]===0));
  packets.sort((a,b)=>a.arrival-b.arrival);
  let latest,arrival,previous,peakStep=0,run=0;
  for(let now=0;now<=1850;now+=1000/60){
    while(packets[0]?.arrival<=now){
      const entry=packets.shift();
      if(!latest || entry.packet.seq>latest.seq){latest=entry.packet;arrival=entry.arrival;}
    }
    const pose=player.sample(latest?.pose,readMotion(latest?.motion,arrival),now);
    if(pose && previous && now>=350 && now<=1050){
      const change=pose[0]-previous[0];
      assert.ok(change>=-1e-8,"late packets must not pull a walking avatar backwards");
      peakStep=Math.max(peakStep,change);if(change>0.01)run++;
      assert.ok(Math.abs(pose[2])>3,"facing should cross the ±π seam without turning around");
    }
    previous=pose;
  }
  assert.ok(peakStep<.13 && run>33,{peakStep,run});
  assert.ok(Math.abs(previous[0]-3.6)<.002,"the avatar settles at the real stopping point");
  const tracker=new MotionPlayer();
  tracker.sample([0,0,0],readMotion([0,4,0,0],0),0);
  assert.ok(tracker.sample(tracker.last,undefined,900)[0]<.55,"a missing update must not let a player drift across the room");
});
