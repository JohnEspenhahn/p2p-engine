import test from "node:test";
import assert from "node:assert/strict";
import {game} from "./game.js";
import {SharedSession,defineRules,RuleError,memorySaves,mergeCount,mergeEntries,budget,defineGame} from "../src/index.js";

// A small game: find each stone once, and earn and spend coins from one purse.
const rules={
  initial:()=>({coins:10,stones:{}}),
  validate:({coins,stones})=>Number.isSafeInteger(coins) && coins>=0 && typeof stones==="object",
  apply(state,{earn,spend,stone},player,{base}){
    if(earn)state.coins+=earn;
    if(spend){
      if(spend>budget(state.coins,base?.coins,player))throw new RuleError("Too dear.");
      state.coins-=spend;
    }
    if(stone){if(state.stones[stone])return false;state.stones[stone]=player;}
  },
  reconcile:({base,host,guest})=>({coins:mergeCount(base?.coins,host.coins,guest.coins),stones:mergeEntries(base?.stones,host.stones,guest.stones)})
};
const idle=()=>new Promise(done=>setTimeout(done,20));
async function player(own=rules,saves=memorySaves(),as=game){
  const session=new SharedSession(as,"k",defineRules(own),saves);
  // Devices are paired in the browser test.
  session.established=()=>{};session.onOffline=()=>{};
  session.outcomes=[];session.onRejoined=outcome=>session.outcomes.push(outcome);
  await session.open();
  return session;
}
// Joins two sessions as a link would. lose(message,from) drops one and cuts the line.
async function connect(host,guest,lose=()=>false){
  const ends=[host,guest].map((session,i)=>({session,role:["host","guest"][i],room:host.room,state:"open",ready:false,queue:Promise.resolve()}));
  const cut=()=>ends.forEach(end=>{end.state="closed";end.session.closed(end);end.ready=false;if(end.session.link===end)end.session.link=null;
    for(const p of end.session.pending.values())p.reject(Error("left"));});
  ends.forEach((end,i)=>{
    end.session.link=end;
    end.close=reason=>{end.reason??=reason;cut();};
    end.send=message=>{
      if(end.state==="closed")throw Error("closed");
      const text=JSON.stringify(message),to=ends[1-i];
      if(lose(message,end.role))return cut();
      to.queue=to.queue.then(()=>to.state!=="closed" && to.session.receive(to,JSON.parse(text))).catch(error=>to.close(to.session.explain(error)??error.message));
    };
  });
  await Promise.all(ends.map(end=>end.session.opened(end)));
  await idle();
  return {cut,reason:ends[0].reason??ends[1].reason};
}
const agree=(a,b)=>{assert.deepEqual(a.state,b.state);assert.equal(a.record.checksum,b.record.checksum);};

test("a game is saved at every change, opens again, and is shared with a guest",async()=>{
  const saves=memorySaves(),alone=await player(rules,saves);
  await alone.act({earn:5});
  assert.equal(await alone.act({stone:"red"}),true);assert.equal(await alone.act({stone:"red"}),false);
  await assert.rejects(alone.act({spend:16}),/Too dear/);
  await alone.act({spend:15});
  const host=await player(rules,saves),guest=await player(),own=guest.room;
  assert.deepEqual(host.state,{coins:0,stones:{red:"first"}});
  await connect(host,guest);
  agree(host,guest);
  assert.deepEqual([host.outcomes,guest.outcomes,host.player,guest.player],[["new"],["new"],"first","second"]);
  assert.equal(await guest.act({earn:3}),true);await host.act({stone:"blue"});await guest.act({stone:"green"});
  await assert.rejects(guest.act({spend:4}),{message:"Too dear."});
  assert.equal(await guest.act({stone:"blue"}),false);
  await idle();agree(host,guest);
  assert.deepEqual(guest.state,{coins:3,stones:{red:"first",blue:"first",green:"second"}});
  assert.equal((await guest.saves.list()).length,2,"the guest's own game is kept beside it");
  await guest.open(own);assert.equal(guest.state.coins,10);
});

test("whoever played alone brings the other up to date, whichever way round they meet",async()=>{
  const a=await player(),b=await player();
  (await connect(a,b)).cut();
  await b.act({stone:"red"});await connect(a,b);agree(a,b);assert.equal(a.outcomes.at(-1),"guest");a.link.close();
  await a.act({stone:"blue"});await connect(a,b);agree(a,b);assert.equal(b.outcomes.at(-1),"host");a.link.close();
  await a.act({stone:"green"});await connect(b,a);agree(a,b);assert.equal(b.outcomes.at(-1),"guest");
  await b.act({stone:"white"});await a.act({earn:1});await idle();agree(a,b);
  assert.deepEqual(a.state,{coins:11,stones:{red:"second",blue:"first",green:"first",white:"second"}});
  a.link.close();await connect(a,b);assert.equal(a.outcomes.at(-1),"same");
});

test("two who both played on are joined once, even when the answer is lost on the way",async()=>{
  for(const swap of [false,true]){
    const a=await player(),b=await player();
    (await connect(a,b)).cut();
    await a.act({earn:4});await a.act({stone:"red"});
    await b.act({spend:5});await b.act({stone:"red"});await b.act({stone:"blue"});
    await assert.rejects(b.act({spend:1}),/Too dear/,"alone, only half can be spent");
    await connect(a,b,message=>message.type==="state-welcome");
    assert.equal(a.state.coins,9);assert.equal(b.state.coins,5,"the guest never heard");
    await b.act({earn:2});await a.act({earn:1});
    await (swap?connect(b,a):connect(a,b));
    agree(a,b);assert.equal(a.outcomes.at(-1),"both");
    assert.deepEqual(a.state.coins,12);
    assert.deepEqual(Object.keys(a.state.stones).sort(),["blue","red"]);
    await idle();assert.equal((swap?b:a).record.absorbed,null,"the guest's receipt ends the bookkeeping");
  }
});

test("a change lost with the connection is not mistaken for something else",async()=>{
  const a=await player(),b=await player();
  await connect(a,b,message=>message.type==="state-change");
  await a.act({earn:1});
  assert.deepEqual([a.state.coins,b.state.coins],[11,10]);
  await b.act({earn:7});
  await connect(b,a);agree(a,b);assert.equal(a.state.coins,18);
});

test("commands given while the copies are compared wait for the answer",async()=>{
  const a=await player(),b=await player();
  (await connect(a,b)).cut();await a.act({earn:5});
  const joining=connect(a,b);
  const both=Promise.all([b.act({earn:1}),a.act({earn:2})]);
  await joining;await both;await idle();agree(a,b);assert.equal(a.state.coins,18);
});

test("play apart at random always comes back to one state that keeps everything and owes nothing",async()=>{
  let seed=7;const random=n=>(seed=seed*48271%2147483647)%n;
  const a=await player(),b=await player();
  let coins=10;const found=new Set();
  const step=async session=>{
    const earn=random(4),spend=random(9),stone=random(3)===0 && "s"+random(40);
    if(earn){await session.act({earn});coins+=earn;}
    if(spend)try{await session.act({spend});coins-=spend;}catch(error){assert.match(error.message,/Too dear/);}
    if(stone){await session.act({stone});found.add(stone);}
  };
  for(let round=0;round<40;round++){
    const [host,guest]=random(2)?[a,b]:[b,a];
    if(random(3)===0)await connect(host,guest,message=>message.type==="state-welcome");
    for(let i=random(4);i>0;i--)await step(random(2)?a:b);
    const link=await connect(host,guest);
    await step(guest);await step(host);await idle();
    agree(a,b);assert.equal(a.state.coins,coins);assert.deepEqual(Object.keys(a.state.stones).sort(),[...found].sort());
    link.cut();
  }
});

test("without a rule for joining, only the host plays alone",async()=>{
  const {reconcile,...simple}=rules,a=await player(simple),b=await player(simple);
  (await connect(a,b)).cut();
  await a.act({earn:1});
  await assert.rejects(b.act({earn:1}),/when the other player is here/);
  await connect(a,b);agree(a,b);assert.equal(b.state.coins,11);
});

test("a state that breaks the rules, a second copy of one player, and a failed rule change nothing",async()=>{
  const cheat={...rules,validate:()=>true,apply(state){state.coins=-5;}},a=await player(),b=await player(cheat);
  (await connect(a,b)).cut();await b.act({});
  assert.ok((await connect(a,b)).reason);assert.equal(a.state.coins,10);
  const saves=memorySaves(),one=await player(rules,saves),twin=await player(rules,saves);
  assert.match((await connect(one,twin)).reason,/same player/);
  const c=await player({...rules,reconcile(){throw Error("oops");}}),d=await player();
  (await connect(c,d)).cut();await c.act({earn:1});await d.act({earn:2});
  assert.ok((await connect(c,d)).reason);
  assert.deepEqual([c.state.coins,d.state.coins],[11,12],"both keep their own");
});

test("a damaged copy is replaced, and nothing counts that could not be saved",async()=>{
  const a=await player(),b=await player();await connect(a,b);
  b.record.state={coins:99,stones:{}};
  await a.act({earn:1});await idle();agree(a,b);
  a.link.close();
  a.saves.save=async()=>{throw Error("full");};
  await assert.rejects(a.act({earn:1}),/full/);assert.equal(a.state.coins,11);
});

test("saves from an older version are brought up to date, and can still be joined",async()=>{
  const as=[memorySaves(),memorySaves()],[a,b]=[await player(rules,as[0]),await player(rules,as[1])];
  (await connect(a,b)).cut();await a.act({earn:2});await b.act({stone:"red"});
  const next=defineGame({name:"test-game",version:game.version+1,endpoint:"/x"});
  const newer={...rules,migrate:state=>({...state,shells:0}),reconcile:both=>({...rules.reconcile(both),shells:both.host.shells})};
  await assert.rejects(player(rules,as[0],next),/different version/);
  const [c,d]=[await player(newer,as[0],next),await player(newer,as[1],next)];
  await connect(c,d);agree(c,d);
  assert.deepEqual(c.state,{coins:12,stones:{red:"second"},shells:0});
  await assert.rejects(player(rules,as[0]),/different version/);
});

test("the pieces for joining",()=>{
  assert.equal(mergeCount(10,12,7),9);assert.equal(mergeCount(undefined,1,2),3);
  const base={a:1,b:1,c:1,d:1},host={a:2,c:1,d:2,e:{x:1,y:2}},guest={a:1,b:1,d:3,e:{y:2,x:1}};
  assert.deepEqual(mergeEntries(base,host,guest,({key,base,host,guest})=>[key,base,host,guest]),{a:2,d:["d",1,2,3],e:{x:1,y:2}});
  assert.deepEqual(mergeEntries(base,{},{...base,a:5},({guest})=>guest),{a:5});
  for(let base=0;base<9;base++)assert.equal(budget(base,base,"first")+budget(base,base,"second"),base);
  assert.equal(budget(7,undefined,"first"),7);
});

test("a state can't use the names that JavaScript keeps for itself, but may use others like them",async()=>{
  const open={...rules,validate:()=>true,apply(state,{key}){state[key]=1;}},a=await player(open);
  await assert.rejects(a.act({key:"constructor"}),/constructor/);
  const b=await player(open);await connect(a,b);
  await a.act({key:"toString"});await idle();agree(a,b);
});
