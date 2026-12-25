import test from "node:test";
import assert from "node:assert/strict";
import {game} from "./game.js";
import {PeerSession,PeerLink} from "../src/index.js";

test("a search for a saved device has a deadline while a background search keeps listening",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const identity={room:"ABC234",role:"host",mailbox:"a".repeat(64),expires:Date.now()+90000};
  const session=new PeerSession(game,"b".repeat(48)),fallback=[];
  const lookups=t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(url,"/test-pair");
    assert.deepEqual(JSON.parse(options.body),{op:"rendezvous",mailbox:identity.mailbox,slot:"request"});
    return Response.json({value:null});
  });
  session.onReconnectUnavailable=(code,identity)=>fallback.push([code,identity]);
  session.watchDevice(identity);
  const foreground=session.automatic;
  assert.equal(lookups.mock.callCount(),1,"look for the saved pairing immediately");
  t.mock.timers.tick(23999);
  assert.equal(session.automatic,foreground);
  t.mock.timers.tick(1);
  assert.equal(foreground.controller.signal.aborted,true);
  assert.deepEqual(fallback,[[identity.room,identity]]);
  session.watchDevice(identity,true);
  const background=session.automatic;
  t.mock.timers.tick(60000);
  assert.equal(session.automatic,background);
  session.leave();
  assert.equal(background.controller.signal.aborted,true);
  assert.deepEqual(fallback,[[identity.room,identity]]);
});

test("movement can skip a congested link while zone and stop updates remain ordered",()=>{
  const reliable=[],fast=[],received=[];
  const link=Object.assign(Object.create(PeerLink.prototype),{game,role:"host",
    channel:{readyState:"open",bufferedAmount:25000,send:text=>reliable.push(JSON.parse(text))},onpresence:msg=>received.push(msg)
  });
  const presence={readyState:"open",bufferedAmount:0,send:text=>fast.push(JSON.parse(text))};
  link.bindPresence(presence);
  const packet={type:"presence",place:"field",pose:[2,0,0],seq:3};
  link.sendPresence(packet,false);
  assert.deepEqual(fast,[packet]);assert.deepEqual(reliable,[]);
  presence.bufferedAmount=6000;
  link.sendPresence({...packet,seq:4},false);
  const exit={type:"presence",place:"away",seq:5};
  link.sendPresence(exit,true);
  assert.deepEqual(fast,[packet]);assert.deepEqual(reliable,[exit]);
  presence.onmessage({data:JSON.stringify(packet)});
  presence.onmessage({data:JSON.stringify({type:"state"})});
  assert.deepEqual(received,[packet]);
  presence.readyState="closed";link.channel.bufferedAmount=0;
  link.sendPresence(packet,false);
  assert.deepEqual(reliable,[exit,packet]);
});

test("only the named types may be large, and only when the game allows them",()=>{
  const pipe=(role,messages,ready=false)=>{
    const got=[],frames=[],channel={};
    const link=Object.assign(Object.create(PeerLink.prototype),{game,role,ready,onmessage:m=>got.push(m),close(){this.rejected=true;}});
    link.bind(channel);
    const from={game,role:role==="host"?"guest":"host",channel:{readyState:"open",send:data=>frames.push(data)}};
    for(const message of messages)PeerLink.prototype.send.call(from,message);
    for(const data of frames)channel.onmessage({data});
    return {got,frames,link};
  };
  const text="🌷".repeat(20000);
  const state=pipe("guest",[{type:"state",text},{type:"state",text:"small"}]);
  assert.ok(state.frames.length>3 && state.frames.every(f=>Buffer.byteLength(f)<65536));
  assert.deepEqual(state.got,[{type:"state",text},{type:"state",text:"small"}]);
  assert.deepEqual(pipe("host",[{type:"hello",text}]).got,[{type:"hello",text}]);
  assert.ok(pipe("host",[{type:"hello",text}],true).link.rejected,"a guest's large message is refused once playing");
  assert.equal(pipe("host",[{type:"request",text}]).frames.length,1,"other types go whole");
});

test("messages stay in order, presence has its own method, and a failure closes the link",async()=>{
  globalThis.RTCPeerConnection=class{close(){}};
  const pause=ms=>new Promise(done=>setTimeout(done,ms));
  try{
    const session=new PeerSession(game,"a".repeat(48)),seen=[];
    session.receive=async(link,m)=>{
      if(m.type==="slow")await pause(10);
      if(m.type==="bad")throw Error("internal detail");
      seen.push(m.type);
    };
    session.receiveNow=(link,m)=>m.type==="now" && Boolean(seen.push("now"));
    session.receivePresence=(link,m)=>seen.push("presence "+m.seq);
    const link=session.attach("guest","ABCDEF");
    link.onmessage({type:"presence",seq:1}); // Too early: the two are not ready.
    link.onmessage({type:"slow"});link.onmessage({type:"next"});link.onmessage({type:"now"});
    await pause(30);
    link.ready=true;link.onmessage({type:"presence",seq:2});link.onmessage({type:"presence"});
    link.onpresence({type:"presence",seq:3});
    await pause(5);
    assert.deepEqual(seen,["now","slow","next","presence 3","presence 2"]);
    link.channel={readyState:"open",bufferedAmount:0,send(){},close(){}};
    const asked=session.sendRequest({pick:1});
    link.onmessage({type:"bad"});
    await assert.rejects(asked);
    assert.equal(link.error,game.text.badUpdate,"players are not shown an internal error");
  }finally{delete globalThis.RTCPeerConnection;}
});

test("players on different versions are asked to refresh before anything connects",async()=>{
  const session=new PeerSession(game,"b".repeat(48));
  for(const version of [undefined,game.version-1,game.version+1]){
    const sdp="v=0\r\n"+(version?"a=x-test-game-stream:"+version+"\r\n":"")+"m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:old\r\n";
    const offer=[game.token,"o","ABCDEF","a".repeat(24),Buffer.from(sdp).toString("base64url")].join(".");
    await assert.rejects(session.answerOffer(offer),/refresh.*both devices/i);
  }
  assert.equal(session.link,null);
});

test("a flood of messages closes the link",async()=>{
  globalThis.RTCPeerConnection=class{close(){}};
  try{
    const session=new PeerSession(game,"a".repeat(48)),link=session.attach("host","ABCDEF");
    session.receive=()=>new Promise(()=>{});
    for(let i=0;i<400;i++)link.onmessage({type:"x"},10);
    assert.notEqual(link.state,"closed");
    for(let i=0;i<70;i++)link.onmessage({type:"x"},60000);
    assert.equal(link.state,"closed");
  }finally{delete globalThis.RTCPeerConnection;}
});
