import test from "node:test";
import assert from "node:assert/strict";
import {game} from "./game.js";
import {browserSaves} from "../src/index.js";

// Locks as a browser keeps them: whoever asks waits in line, unless told to look only once.
function browser(){
  const lines=new Map();
  const next=id=>{
    const [first]=lines.get(id)??[];
    if(!first || first.held)return;
    first.held=true;
    // The page hears of it when it has time.
    setTimeout(async()=>{first.done(await first.use({name:id}));lines.get(id).shift();next(id);},first.busy);
  };
  const locks={
    busy:0,
    request:(id,{ifAvailable,signal}={},use)=>new Promise((done,fail)=>{
      const line=lines.get(id)??lines.set(id,[]).get(id);
      if(ifAvailable && line.length)return done(use(null));
      signal?.addEventListener("abort",()=>fail(signal.reason));
      line.push({use,done,busy:locks.busy});next(id);
    })
  };
  const indexedDB={open(){const open={result:{}};queueMicrotask(()=>open.onsuccess());return open;}};
  for(const [key,value] of Object.entries({navigator:{locks},indexedDB}))Object.defineProperty(globalThis,key,{value,configurable:true});
  return locks;
}
const saves=()=>browserSaves(game);

test("a page too busy to hear for seconds that the save is its own still gets it",async()=>{
  const locks=browser();locks.busy=3300;
  assert.equal(typeof await (await saves()).lock("room"),"function");
});

test("a second tab is refused, and gets the save once the first lets go",async()=>{
  browser();
  const [one,two]=[await saves(),await saves()];
  const release=await one.lock("room");
  await assert.rejects(two.lock("room"),{message:game.text.openElsewhere});
  setTimeout(release,600);
  assert.equal(typeof await two.lock("room"),"function");
});
