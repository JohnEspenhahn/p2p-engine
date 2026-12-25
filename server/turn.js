// Issues short-lived credentials from a TURN provider that answers a POST with {iceServers}.
// `url` and `token` are your own account's. Read them from the server's environment and
// never send them to a page: only the temporary credentials leave this function.
export function turnIssuer({url,token,ttl=3600}={}){
  if(!url || !token)throw Error("No relay is configured. Pass your TURN provider's `url` and `token`.");
  return async()=>{
    let stage="provider request";
    try{
      const reply=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({ttl}),signal:AbortSignal.timeout(5000)});
      stage="provider response HTTP "+reply.status;
      if(!reply.ok)throw Error("TURN request failed");
      const {iceServers}=await reply.json();
      // Port 53 is blocked by browsers and can stall a non-trickle invitation.
      const servers=iceServers.map(({urls,username,credential})=>({
        urls:[].concat(urls).filter(url=>typeof url==="string" && /^turns?:/.test(url) && !/:53(?:\?|$)/.test(url)),
        username,credential
      })).filter(server=>server.urls.length && server.username && server.credential);
      if(!servers.length)throw Error("Missing relay credentials");
      return servers;
    }catch{
      console.error("Could not issue temporary TURN credentials.",stage);
      throw Error("The relay is unavailable.");
    }
  };
}
