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
  const page=await (await browser.newContext()).newPage();
  page.on("pageerror",error=>{console.error(error);process.exitCode=1;});
  if(process.env.VERBOSE)page.on("console",message=>console.log(message.text()));
  await page.goto(`http://127.0.0.1:${port}/`);
  return page;
}
const status=(page,text,timeout=15000)=>page.waitForFunction(text=>document.getElementById("status").textContent.includes(text),text,{timeout});
const shared=page=>page.evaluate(()=>session.state);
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
  for(const page of [host,guest])await page.waitForFunction(()=>session.state.basket===2);
  await guest.waitForFunction(()=>other && Math.abs(other[0]-1)<.01);
  // Both reach for one berry. The host decides, and both agree on who has it.
  await Promise.all([host,guest].map(page=>walk(page,3.6,1.2)));
  for(const page of [host,guest])await page.waitForFunction(()=>session.state.picked[1]);
  assert.deepEqual(await shared(host),await shared(guest));

  // A damaged copy is noticed at the next change and replaced.
  await guest.evaluate(()=>{session.record.state={...session.state,basket:99};});
  await walk(host,6.2,1.2);
  await guest.waitForFunction(()=>session.state.picked[2] && session.state.basket===4);

  // A reload opens the save and finds the other device again, with no code.
  for(const page of [host,guest])await page.waitForFunction(()=>session.pairedDevice(session.room,session.record.role).then(Boolean));
  const old=await host.evaluate(()=>session.link.id);
  await guest.reload();
  await host.waitForFunction(old=>session.link?.ready && session.link.id!==old,old,{timeout:25000});
  await status(guest,"playing together");
  assert.deepEqual(await shared(guest),await shared(host));

  // Both play on without a connection, one of them after closing the page. Then they meet again.
  await guest.context().setOffline(true);await host.context().setOffline(true);
  await host.evaluate(()=>session.link.close("",true));
  for(const page of [host,guest])await page.waitForFunction(()=>!session.together);
  await walk(host,1,4.8);await walk(guest,1,4.8);
  for(const page of [host,guest])await page.waitForFunction(()=>session.state.picked[4]);
  for(let i=0;i<3;i++)await guest.click("#eat");
  await guest.waitForFunction(()=>session.state.basket===2);
  await guest.click("#eat");await status(guest,"your friend’s share");
  await walk(host,3.6,4.8);await host.waitForFunction(()=>session.state.basket===6);
  await host.context().setOffline(false);await host.reload();await host.waitForFunction(()=>window.session?.state);
  assert.equal((await shared(host)).basket,6,"the save outlives the page");
  await guest.context().setOffline(false);
  await status(guest,"was joined",40000);await status(host,"was joined");
  // Four together. The host picked two more, the guest picked one and ate three.
  assert.deepEqual(await shared(guest),await shared(host));
  assert.equal((await shared(host)).basket,4);

  // The same game can't be open twice in one browser.
  const twice=await host.context().newPage(),refused=twice.waitForEvent("pageerror");
  await twice.goto(host.url());assert.match((await refused).message,/another tab/);
  console.log("Two browsers paired by code, shared one game, played on apart, and were joined again.");
}finally{
  for(const browser of browsers)await browser.close();
  server.kill();relay.stop();
}
process.exit();
