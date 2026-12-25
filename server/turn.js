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

// Ends a credential before its time. For a provider that has this beside the issuer's address, as
// Cloudflare does: `url` is the issuer's, and its last part is replaced by <name>/revoke.
export function turnRevoker({url,token}){
  return async name=>{
    const reply=await fetch(new URL("./"+encodeURIComponent(name)+"/revoke",url),{method:"POST",
      headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
    if(!reply.ok)throw Error("Could not revoke a relay credential.");
  };
}

// A budgetLeft for Cloudflare's TURN: whether this month's traffic for the key is still below
// `gigabytes`. `url` is its GraphQL address and `token` may only read account analytics. The
// figures arrive with a delay, so set this below what you can afford.
export function usageBudget({url,token,account,key,gigabytes}){
  if(!url || !token || !account || !key || !(gigabytes>0))throw Error("The relay budget needs a url, token, account, key and number of gigabytes.");
  const query=`query($account:string!,$key:string!,$from:Date!,$to:Date!){viewer{accounts(filter:{accountTag:$account}){
    callsTurnUsageAdaptiveGroups(limit:1,filter:{keyId:$key,date_geq:$from,date_leq:$to}){sum{egressBytes}}}}}`;
  return async()=>{
    const to=new Date().toISOString().slice(0,10),from=to.slice(0,8)+"01";
    const reply=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({query,variables:{account,key,from,to}}),signal:AbortSignal.timeout(5000)});
    const {data,errors}=await reply.json(),usage=data?.viewer?.accounts?.[0]?.callsTurnUsageAdaptiveGroups;
    if(!reply.ok || errors?.length || !Array.isArray(usage))throw Error("The relay's usage is unavailable.");
    return (usage[0]?.sum.egressBytes??0)<gigabytes*1e9;
  };
}
