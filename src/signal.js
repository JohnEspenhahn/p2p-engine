// One complete, non-trickle SDP per direction. The id binds a reply to its offer.
const maxCode=32000;
const b64url=s=>btoa(s).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");

export function encodeSignal(game,type,room,id,sdp,direct=false){
  // Only relay routes, and without the address that each was reached from: that is the player's own.
  if(!direct)sdp=sdp.replace(/^a=candidate:.*\r?\n/gm,line=>/ typ relay\b/.test(line)?line.replace(/ raddr \S+/," raddr 0.0.0.0").replace(/ rport \d+/," rport 0"):"");
  if(type==="o")sdp=sdp.replace(/^m=/m,`a=x-${game.name}-stream:${game.version}\r\nm=`);
  return [game.token,type,room,id,b64url(sdp)].join(".");
}
export function decodeSignal(game,input,type){
  const text=String(input).trim();
  const [token,kind,room,id,data,...extra]=text.split(".");
  if(text.length>maxCode || token!==game.token || kind!==type || extra.length ||
    !/^[A-Z2-9]{6}$/.test(room??"") || !/^[a-f0-9]{24}$/.test(id??"") || !/^[A-Za-z0-9_-]+$/.test(data??""))
    throw Error(game.text.unreadableInvite);
  let sdp;
  try{sdp=atob(data.replaceAll("-","+").replaceAll("_","/"));}catch{throw Error(game.text.incompleteCode);}
  if(!sdp.startsWith("v=0") || !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp) || !/^a=candidate:/m.test(sdp))
    throw Error(game.text.unreadableInvite);
  const version=Number(sdp.match(new RegExp(`^a=x-${game.name}-stream:(\\d+)\\r?$`,"m"))?.[1]);
  return {room,id,version,description:{type:kind==="o"?"offer":"answer",sdp}};
}
