// A pairing store shared by every server process. `command(...args)` runs one Redis command
// and returns its result; `prefix` keeps the keys apart from everything else in the database.
export function redisPairingStore(command,prefix){
  if(typeof command!=="function" || !prefix)throw Error("A Redis pairing store needs a command function and a key prefix.");
  const key=code=>prefix+code;
  return {
    async allow(ip,limit,op,seconds=60){
      const count=await command("EVAL","local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",1,key(op+":"+ip),seconds);
      return count<=limit;
    },
    get:code=>command("GET",key(code)),
    create:(code,raw,ttl)=>command("SET",key(code),raw,"NX","EX",ttl),
    replace:(code,old,raw,ttl=null)=>command("EVAL",`if redis.call('GET',KEYS[1])==ARGV[1] then
      if ARGV[3]~='' then return redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]) end
      return redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL')
    end`,1,key(code),old,raw,ttl??""),
    remove:(code,host)=>command("EVAL","local r=redis.call('GET',KEYS[1]); if r and cjson.decode(r).host==ARGV[1] then return redis.call('DEL',KEYS[1]) end",1,key(code),host)
  };
}
