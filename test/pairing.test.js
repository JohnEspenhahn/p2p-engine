import test from "node:test";
import assert from "node:assert/strict";
import {game,issueRelay} from "./game.js";
import {PeerLink} from "../src/index.js";
import {encodeSignal,decodeSignal} from "../src/signal.js";
import {newIdentity,pairIdentity,enrollmentExpiry,randomSecret,signReconnect,verifyReconnect,validRequest} from "../src/identity.js";
import {exchange,localPairingStore,pairingHandler,turnIssuer,turnRevoker,usageBudget} from "../server/index.js";

test("saved devices authenticate the exact reconnect transcripts and reject spoofed and replayed signals",async()=>{
  const [localHost,localGuest,stranger]=await Promise.all([newIdentity(),newIdentity(),newIdentity()]);
  const room="ABC234",expires=enrollmentExpiry();
  const [host,guest]=await Promise.all([
    pairIdentity(game,room,"host",localHost,localGuest,expires),pairIdentity(game,room,"guest",localGuest,localHost,expires)
  ]);
  assert.equal(host.mailbox,guest.mailbox);
  assert.notEqual(host.mailbox,(await pairIdentity(game,room,"host",localHost,{...localGuest,seed:randomSecret()},expires)).mailbox);
  await assert.rejects(crypto.subtle.exportKey("pkcs8",host.privateKey),{name:"InvalidAccessException"});
  await assert.rejects(pairIdentity(game,room,"guest",localGuest,localHost,Date.now()-1));

  const nonce=randomSecret(),secret=randomSecret(),deadline=Date.now()+50000;
  const request=[nonce,secret,deadline];
  const requestProof=await signReconnect(game,guest,"guest-request",request);
  const knock={nonce,secret,expires:deadline,proof:requestProof};
  assert.equal(await verifyReconnect(game,host,"guest-request",request,requestProof),true);
  assert.equal(await verifyReconnect(game,host,"guest-request",[nonce,randomSecret(),deadline],requestProof),false);
  assert.equal(validRequest(knock,deadline),false);
  const offer=[nonce,"ABCDWXYZ",Date.now()+300000,"offer SDP with DTLS fingerprint A"];
  const hostProof=await signReconnect(game,host,"host-offer",offer);
  assert.equal(await verifyReconnect(game,guest,"host-offer",offer,hostProof),true);
  assert.equal(await verifyReconnect(game,guest,"host-offer",[...offer.slice(0,-1),"offer SDP with fingerprint B"],hostProof),false);
  assert.equal(await verifyReconnect(game,guest,"host-offer",[randomSecret(),...offer.slice(1)],hostProof),false);
  assert.equal(await verifyReconnect(game,guest,"host-offer",offer,await signReconnect(game,{...host,privateKey:stranger.privateKey},"host-offer",offer)),false);
  const answer=[...offer,"answer SDP with DTLS fingerprint C"];
  const guestProof=await signReconnect(game,guest,"guest-answer",answer);
  assert.equal(await verifyReconnect(game,host,"guest-answer",answer,guestProof),true);
  assert.equal(await verifyReconnect(game,host,"guest-answer",[...offer,"answer SDP with fingerprint D"],guestProof),false);
  assert.equal(await verifyReconnect(game,host,"host-offer",answer,guestProof),false);

  const store=localPairingStore(),client="reconnect-unit",mailbox=host.mailbox;
  await exchange({game,store,issueRelay},{op:"rendezvous",mailbox,slot:"request",value:knock},client);
  assert.deepEqual(await exchange({game,store,issueRelay},{op:"rendezvous",mailbox,slot:"request"},client),{value:knock});
  assert.deepEqual(await exchange({game,store,issueRelay},{op:"rendezvous",mailbox:"0".repeat(64),slot:"request"},client),{value:null});
  await assert.rejects(exchange({game,store,issueRelay},{op:"rendezvous",mailbox,slot:"request",value:{...knock,expires:Date.now()-1}},client),{status:400});
  await assert.rejects(exchange({game,store,issueRelay},{op:"rendezvous",mailbox,slot:"request",value:{...knock,extra:"payload"}},client),{status:400});
});

test("a room code authorizes two relay seats and one reply, with idempotent issuance and a per-IP quota",async t=>{
  const store=localPairingStore(),client="loopback",id="1".repeat(24);
  const guest="2".repeat(48),stranger="3".repeat(48);
  const message=(kind,port)=>{
    const sdp="v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 UDP 1 192.0.2.1 "+port+" typ host\r\n";
    return [game.token,kind,"ABCDEF",id,Buffer.from(sdp).toString("base64url")].join(".");
  };
  const offer=message("o",5000),replies=[message("a",5001),message("a",5002)];
  const reserve=()=>exchange({game,store,issueRelay:issue},{op:"reserve",room:"ABCDEF",id},client);
  let issued=0;
  const issue=async()=>[{username:"seat-"+(++issued)}];
  const used=async()=>{
    const {code,secret,expires}=await reserve();
    await exchange({game,store,issueRelay:issue},{op:"join",code,secret:guest},client);
    return {code,secret,expires};
  };
  const {code,secret}=await reserve(),request=(op,fields={})=>exchange({game,store,issueRelay:issue},{op,code,...fields},client);
  assert.match(code,/^[A-HJ-NP-Z]{8}$/);
  await assert.rejects(request("relay",{secret:stranger}),{status:403});
  await assert.rejects(request("relay",{secret}),{status:409},"nobody has used the code");
  assert.deepEqual(await request("poll",{secret}),{answer:null,joined:false});
  assert.equal((await request("join",{secret:guest})).pending,true);
  assert.deepEqual(await request("poll",{secret}),{answer:null,joined:true});
  const [first,concurrent]=await Promise.all([request("relay",{secret}),request("relay",{secret})]);
  assert.ok(first.pending || concurrent.pending);
  assert.deepEqual(await request("relay",{secret}),{iceServers:[{username:"seat-1"}]});
  assert.equal(issued,1);
  await request("publish",{secret,offer});
  await assert.rejects(request("join",{secret:stranger,expectedRoom:"ZZZZZZ"}),/different room/);
  assert.equal((await request("join",{secret:guest,expectedRoom:"ABCDEF"})).offer,offer);
  await assert.rejects(request("join",{secret:stranger}),{status:409});
  assert.deepEqual(await request("relay",{secret:guest}),{iceServers:[{username:"seat-2"}]});
  await assert.rejects(request("poll",{secret:"wrong"}),{status:403});
  await assert.rejects(request("answer",{secret:stranger,answer:replies[0]}),{status:403});
  await assert.rejects(request("answer",{secret:guest,answer:replies[0].replace(id,"2".repeat(24))}),{status:409});
  const outcomes=await Promise.allSettled(replies.map(answer=>request("answer",{secret:guest,answer})));
  assert.equal(outcomes.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(outcomes.find(r=>r.status==="rejected").reason.status,409);
  const answer=replies[outcomes.findIndex(r=>r.status==="fulfilled")];
  await request("answer",{secret:guest,answer}); // A lost acknowledgement can be retried.
  assert.equal((await request("poll",{secret})).answer,answer);
  await assert.rejects(request("join"),{status:409});
  await request("cancel",{secret});await assert.rejects(request("join"),{status:404});
  for(let seat=2;seat<8;seat++){
    const ticket=await used();
    await exchange({game,store,issueRelay:issue},{op:"relay",...ticket},client);
  }
  const other=await used();
  await assert.rejects(exchange({game,store,issueRelay:issue},{op:"relay",...other},client),{status:429});
  assert.equal(issued,8);
  await exchange({game,store,issueRelay:issue},{op:"relay",...other},"different address");
  assert.equal(issued,9);
  t.mock.method(Date,"now",()=>other.expires+1);
  await assert.rejects(exchange({game,store,issueRelay:issue},{op:"relay",...other},client),{status:404});
});

test("a private reconnect code renews its expiry and waits for its host, then accepts only the paired guest once",async t=>{
  const store=localPairingStore(),id="a".repeat(24),room="ABCDEF",guest="b".repeat(48);
  const transport=port=>Buffer.from("v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 UDP 1 192.0.2.1 "+port+" typ relay\r\n").toString("base64url");
  const offer=[game.token,"o",room,id,transport(5500)].join("."),answer=[game.token,"a",room,id,transport(5501)].join(".");
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const client="rejoining peer";
  const ticket=await exchange({game,store,issueRelay},{op:"reserve",room,id,reconnect:guest},client);
  const request=(op,secret,fields)=>exchange({game,store,issueRelay},{op,code:ticket.code,secret,...fields},client);
  assert.equal(ticket.expires,now+600000);
  assert.deepEqual(await request("join",guest,{expectedRoom:room}),{pending:true,expires:ticket.expires});
  await assert.rejects(request("join","c".repeat(48),{expectedRoom:room}),{status:404});
  await assert.rejects(request("relay",guest),{status:403});
  await assert.rejects(request("renew",guest),{status:403});
  now+=240000;
  const {expires}=await request("renew",ticket.secret);
  assert.equal(expires,now+600000);
  now=ticket.expires+1;
  await request("publish",ticket.secret,{offer});
  await assert.rejects(request("renew",ticket.secret),{status:409});
  await assert.rejects(request("join",guest,{expectedRoom:"ZZZZZZ"}),{status:409});
  assert.deepEqual(await request("join",guest,{expectedRoom:room}),{offer,expires});
  await request("answer",guest,{answer});
  assert.equal((await request("poll",ticket.secret)).answer,answer);
  await assert.rejects(request("join",guest),{status:409});
  now=expires+1;
  await assert.rejects(request("poll",ticket.secret),{status:404});
});

test("the browser retries relay setup for the same seat and stops if it is unavailable",async t=>{
  // The fake server answers immediately. Let retry delays run on the next timer turn.
  const schedule=setTimeout;
  t.mock.method(globalThis,"setTimeout",callback=>schedule(callback,0));
  const relay={urls:["turns:relay.test:443"],username:"temporary",credential:"test"};
  const seat={code:"ABCDEFGH",secret:"1".repeat(48)};
  let calls=0,applied,outage=false;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(url,"/test-pair");
    assert.deepEqual(JSON.parse(options.body),{op:"relay",...seat});
    if(++calls===1)throw new TypeError("network");
    if(outage)return Response.json({},{status:503});
    return Response.json({iceServers:[relay]});
  });
  const peer={game,lifetime:new AbortController(),pc:{getConfiguration:()=>({}),setConfiguration:config=>{
    assert.equal(config.iceTransportPolicy,"relay");applied=config.iceServers;
  }}};
  await PeerLink.prototype.configure.call(peer,seat);
  assert.equal(calls,2);assert.deepEqual(applied,[relay]);
  outage=true;applied=undefined;
  await assert.rejects(PeerLink.prototype.configure.call(peer,seat),/temporarily unavailable/);
  assert.equal(calls,4);assert.equal(applied,undefined);
});

test("the relay issuer calls only the address it was given and returns TURN transports only",async t=>{
  const issue=t.mock.method(globalThis,"fetch",async(url,request)=>{
    assert.equal(url,"https://issuer.test/credentials");
    assert.equal(request.headers.Authorization,"Bearer test-issuer");
    assert.deepEqual(JSON.parse(request.body),{ttl:3600});
    return Response.json({iceServers:[{urls:"stun:relay.test"},{urls:["turn:relay.test:53","turns:relay.test:443?transport=tcp"],username:"session",credential:"temporary"}]});
  });
  assert.deepEqual(await turnIssuer({url:"https://issuer.test/credentials",token:"test-issuer"})(),
    [{urls:["turns:relay.test:443?transport=tcp"],username:"session",credential:"temporary"}]);
  assert.throws(()=>turnIssuer({token:"test-issuer"}),/No relay is configured/);
  assert.throws(()=>turnIssuer({url:"https://issuer.test/credentials"}),/No relay is configured/);
  assert.equal(issue.mock.callCount(),1);
});

test("the server refuses other sites and hides its own failures",async t=>{
  t.mock.method(console,"warn",()=>{});
  const call=async(handler,{method="POST",headers={[game.header]:"1"},body={}}={})=>{
    const res={setHeader(){},end(text){this.body=JSON.parse(text);}};
    await handler({method,headers,body,socket:{remoteAddress:"local"}},res);
    return res;
  };
  const working=pairingHandler({game,store:localPairingStore(),issueRelay});
  assert.equal((await call(working,{method:"GET"})).statusCode,405);
  assert.equal((await call(working,{headers:{}})).statusCode,403);
  assert.equal((await call(working,{headers:{[game.header]:"1","sec-fetch-site":"cross-site"}})).statusCode,403);
  const reserve={op:"reserve",room:"ABCDEF",id:"a".repeat(24)};
  assert.match((await call(working,{body:reserve})).body.code,/^[A-HJ-NP-Z]{8}$/);
  const failed=await call(pairingHandler({game,issueRelay,store:{allow(){throw Error("secret database address");}}}),{body:reserve});
  assert.equal(failed.statusCode,503);assert.equal(failed.body.error,game.text.serviceDown);
  assert.throws(()=>pairingHandler({game,store:localPairingStore()}),/issueRelay/);
});

test("what the relay can cost is limited for each network, for the hour, for the day and by the game's own budget",async t=>{
  t.mock.method(console,"error",()=>{});
  let now=Date.now();t.mock.method(Date,"now",()=>now);
  const setup=options=>{
    const store=localPairingStore();let issued=0;
    const all={game,store,issueRelay:async()=>[{username:"seat-"+(++issued)}],...options};
    // One seat of a script that pairs with itself.
    const seat=async client=>{
      now+=61000/8;
      const {code,secret}=await exchange(all,{op:"reserve",room:"ABCDEF",id:"1".repeat(24)},client);
      await exchange(all,{op:"join",code,secret:"2".repeat(48)},client);
      return exchange(all,{op:"relay",code,secret},client);
    };
    return {seat,count:()=>issued};
  };
  const home=setup({limits:{addressPerHour:3,perHour:100,perDay:100}});
  for(const end of ["1","2:3","ffff:0:0:9"])await home.seat("2001:db8:0:7:"+(end.length>4?end:":"+end));
  await assert.rejects(home.seat("2001:db8:0:7::abcd"),{status:429},"a home's many IPv6 addresses count as one");
  await home.seat("2001:db8:0:8::1");await home.seat("::ffff:192.0.2.1");await home.seat("192.0.2.1");await home.seat("192.0.2.1");
  await assert.rejects(home.seat("192.0.2.1"),{status:429});

  const world=setup({limits:{perHour:2,perDay:3}});
  let n=0;const anyone=()=>world.seat("visitor "+n++);
  await anyone();await anyone();
  await assert.rejects(anyone(),{status:503,message:game.text.relayDown});
  now+=3600000;await anyone();await assert.rejects(anyone(),{status:503});
  now+=3600000;await assert.rejects(anyone(),{status:503});assert.equal(world.count(),3);
  now+=24*3600000;await anyone();assert.equal(world.count(),4);

  const stun=["stun:relay.test:3478"],direct=setup({limits:{perHour:1},stun});
  assert.equal((await direct.seat("a")).direct,undefined);
  assert.deepEqual(await direct.seat("b"),{iceServers:[{urls:stun}],direct:true});assert.equal(direct.count(),1);

  let asked=0,left=async()=>true;
  const revoked=[];
  const budget=setup({revoke:async name=>{revoked.push(name);},budgetLeft:async()=>{asked++;return left();}});
  await budget.seat("a");await budget.seat("b");assert.equal(asked,1,"the answer is kept for a while");
  left=async()=>false;now+=301000;await assert.rejects(budget.seat("c"),{status:503});
  assert.deepEqual(revoked,["seat-1","seat-2"],"what is still in use ends with the budget");
  left=async()=>{throw Error("provider down");};now+=301000;await budget.seat("d");assert.equal(budget.count(),3);
});

test("pages on the listed sites may call from elsewhere, and no others",async()=>{
  const handler=pairingHandler({game,store:localPairingStore(),issueRelay,origins:["https://game.test"]});
  const call=async(method,origin,headers={})=>{
    const res={head:{},setHeader(name,value){this.head[name]=value;},end(text){this.body=text;}};
    await handler({method,headers:{origin,"sec-fetch-site":"cross-site",...headers},body:{op:"reserve",room:"ABCDEF",id:"a".repeat(24)},socket:{remoteAddress:"x"}},res);
    return res;
  };
  const asked=await call("OPTIONS","https://game.test");
  assert.equal(asked.statusCode,204);assert.match(asked.head["Access-Control-Allow-Headers"],new RegExp(game.header));
  const mark={[game.header]:"1"},ok=await call("POST","https://game.test",mark);
  assert.ok(JSON.parse(ok.body).code);assert.equal(ok.head["Access-Control-Allow-Origin"],"https://game.test");assert.equal(ok.head.Vary,"Origin");
  for(const origin of ["https://game.test.evil.test","https://other.test","null",undefined]){
    const no=await call("POST",origin,mark);assert.equal(no.statusCode,403);assert.equal(no.head["Access-Control-Allow-Origin"],undefined);
    assert.equal((await call("OPTIONS",origin)).statusCode,405);
  }
});

test("invitations carry relay routes only, without a player's own address",()=>{
  const line=(type,more="")=>"a=candidate:1 1 UDP 1 192.0.2.1 5000 typ "+type+more+"\r\n";
  const sdp="v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"+line("host")+line("relay"," raddr 192.0.2.9 rport 4444")+line("srflx"," raddr 192.0.2.9 rport 1");
  const read=direct=>decodeSignal(game,encodeSignal(game,"o","ABCDEF","1".repeat(24),sdp,direct),"o").description.sdp;
  assert.ok(!read(false).includes("192.0.2.9"));assert.equal(read(false).match(/a=candidate/g).length,1);
  assert.equal(read(true).match(/a=candidate/g).length,3);
});

test("the budget reads this month's use of one key, and a credential can be revoked",async t=>{
  let answer,asked;
  t.mock.method(globalThis,"fetch",async(url,options)=>{asked={url:String(url),...options};return answer;});
  const usage=groups=>Response.json({data:{viewer:{accounts:[{callsTurnUsageAdaptiveGroups:groups}]}},errors:null});
  const left=usageBudget({url:"https://usage.test/graphql",token:"read-only",account:"a",key:"k",gigabytes:10});
  answer=usage([{sum:{egressBytes:9.9e9}}]);assert.equal(await left(),true);
  const {variables}=JSON.parse(asked.body);
  assert.deepEqual([variables.account,variables.key,variables.from.slice(-2)],["a","k","01"]);
  answer=usage([{sum:{egressBytes:1e10}}]);assert.equal(await left(),false);
  answer=usage([]);assert.equal(await left(),true,"nothing used yet");
  answer=Response.json({data:null,errors:[{message:"no"}]});await assert.rejects(left());
  assert.throws(()=>usageBudget({url:"https://usage.test/graphql"}),/needs/);
  answer=new Response(null,{status:204});
  await turnRevoker({url:"https://issuer.test/keys/k/credentials/generate-ice-servers",token:"t"})("na/me");
  assert.equal(asked.url,"https://issuer.test/keys/k/credentials/na%2Fme/revoke");
});
