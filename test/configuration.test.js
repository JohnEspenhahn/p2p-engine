import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {defineGame} from "../src/index.js";

test("a game without a pairing endpoint, or with a misspelt message, fails clearly",()=>{
  const needed={name:"test-game",version:1};
  assert.throws(()=>defineGame(needed),/No pairing endpoint is configured/);
  assert.throws(()=>defineGame({...needed,endpoint:""}),/No pairing endpoint is configured/);
  assert.throws(()=>defineGame({...needed,endpoint:"/x",messages:{unreachble:"?"}}),/unreachble/);
  assert.throws(()=>defineGame({version:1,endpoint:"/x"}),/name/);
  assert.equal(defineGame({...needed,endpoint:"/x",messages:{unreachable:"No."}}).text.unreachable,"No.");
});

// This repository is public. Addresses, keys and accounts belong to the games that use it.
test("no file holds a server, relay or account address",async()=>{
  const root=fileURLToPath(new URL("..",import.meta.url));
  const files=execFileSync("git",["ls-files","--cached","--others","--exclude-standard"],{cwd:root,encoding:"utf8"}).trim().split("\n");
  assert.ok(files.length>10);
  // Names under .test, this computer, and addresses set aside for documentation belong to nobody.
  const reserved=/^(?:[a-z0-9-]+\.)*(?:test|localhost)$|^127\.0\.0\.1$|^192\.0\.2\.\d+$/;
  for(const file of files){
    const text=await readFile(root+file,"utf8");
    const hosts=[...text.matchAll(/\b(?:https?|wss?):\/\/([^\s\/:"'`)\\$]+)/g),...text.matchAll(/\b(?:stuns?|turns?):([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g),
      ...text.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)].map(m=>m[1]);
    for(const host of hosts)assert.match(host,reserved,file+" names "+host);
    assert.doesNotMatch(text,/\b[a-z0-9-]+\.(?:com|net|org|io|dev|app|cloud|site)\b/i,file+" names a domain");
  }
});
