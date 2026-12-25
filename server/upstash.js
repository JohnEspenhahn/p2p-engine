// Runs Redis commands over HTTPS, which serverless functions need because they can't keep a
// connection open. For redisPairingStore, with any provider that speaks Upstash's REST protocol.
export function upstashRedis({url,token}={}){
  if(!url || !token)throw Error("No store is configured. Pass your database's REST `url` and `token`.");
  return async(...command)=>{
    const reply=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify(command),signal:AbortSignal.timeout(6000)});
    const {result,error}=await reply.json().catch(()=>({error:true}));
    if(!reply.ok || error){
      console.error("The pairing store refused a command. HTTP",reply.status);
      throw Error("The pairing store is unavailable.");
    }
    return result;
  };
}
