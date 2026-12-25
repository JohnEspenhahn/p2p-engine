// Plays the example in two separate browsers, through a real relay on this computer.
//   npm install --no-save playwright node-turn && node test/browser.mjs
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createRequire} from "node:module";
import {networkInterfaces} from "node:os";
import {fileURLToPath} from "node:url";
const require=createRequire(import.meta.url),{chromium}=require("playwright"),Turn=require("node-turn");

// Browsers skip the loopback address when they gather relay routes.
const address=Object.values(networkInterfaces()).flat().find(a=>a.family==="IPv4" && !a.internal).address;
const relay=new Turn({listeningIps:[address],relayIps:[address],listeningPort:34780,authMech:"long-term",credentials:{player:"local"}});
relay.start();
const server=spawn(process.execPath,[fileURLToPath(new URL("../example/server.js",import.meta.url))],
  {env:{...process.env,RELAY_URL:`turn:${address}:34780?transport=udp`,RELAY_USERNAME:"player",RELAY_CREDENTIAL:"local"},stdio:["ignore","pipe","inherit"]});
const port=await new Promise(done=>server.stdout.on("data",text=>{const n=/port (\d+)/.exec(text)?.[1];if(n)done(n);}));
const browsers=[];
async function player(){
  const browser=await chromium.launch();browsers.push(browser);
  const page=await browser.newPage();
  page.on("pageerror",error=>{console.error(error);process.exitCode=1;});
  if(process.env.VERBOSE)page.on("console",message=>console.log(message.text()));
  await page.goto(`http://127.0.0.1:${port}/`);
  return page;
}
const status=(page,text)=>page.waitForFunction(text=>document.getElementById("status").textContent.includes(text),text,{timeout:12000});
const baskets=page=>page.evaluate(()=>session.copy.state.baskets);
const walk=(page,x,z)=>page.evaluate(([x,z])=>{me[0]=x;me[1]=z;},[x,z]);
try{
  const host=await player(),guest=await player();
  await host.click("#host");await status(host,"Your code is");
  const code=(await host.textContent("#status")).slice(-9);
  await guest.fill("#code",code);await guest.click("#join");
  await Promise.all([host,guest].map(page=>status(page,"playing together")));
  const route=await host.evaluate(async()=>{
    const stats=[...(await session.link.pc.getStats()).values()],pair=stats.find(r=>r.type==="candidate-pair" && r.nominated);
    return stats.filter(r=>[pair.localCandidateId,pair.remoteCandidateId].includes(r.id)).map(r=>r.candidateType);
  });
  assert.deepEqual(route,["relay","relay"],"players never see each other's address");

  await walk(host,1,1.2);await walk(guest,8.8,1.2);
  for(const page of [host,guest])await page.waitForFunction(()=>session.copy.state.baskets.host===1 && session.copy.state.baskets.guest===1);
  await guest.waitForFunction(()=>other && Math.abs(other[0]-1)<.01);
  // Both reach for one berry. The host decides, and both agree on who has it.
  await Promise.all([host,guest].map(page=>walk(page,3.6,1.2)));
  for(const page of [host,guest])await page.waitForFunction(()=>session.copy.state.picked[1]);
  assert.deepEqual(await baskets(host),await baskets(guest));

  // A damaged copy is noticed at the next change and replaced.
  await guest.evaluate(()=>{session.copy.state.baskets.host=99;});
  await walk(host,6.2,1.2);
  await guest.waitForFunction(()=>session.copy.state.picked[2] && session.copy.state.baskets.host<10);

  // A reload finds the other device again, with no code.
  await guest.waitForFunction(()=>session.pairedDevice(session.link.room,"guest").then(Boolean));
  await host.waitForFunction(()=>session.pairedDevice(session.link.room,"host").then(Boolean));
  const old=await host.evaluate(()=>session.link.id);
  await guest.reload();
  await host.waitForFunction(old=>session.link?.ready && session.link.id!==old,old,{timeout:60000});
  await status(guest,"playing together");
  assert.deepEqual(await baskets(guest),await baskets(host));
  console.log("Two browsers paired by code, shared one world, and found each other again after a reload.");
}finally{
  for(const browser of browsers)await browser.close();
  server.kill();relay.stop();
}
process.exit();
