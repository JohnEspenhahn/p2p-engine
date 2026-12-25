// Keeps two copies of a JSON state equal by sending only what changed.
//
// A copy is {[field]:the state, head:{version,checksum}, ...}. Each named field of the state is
// a leaf of a Merkle tree, so a new field takes part without being listed anywhere.
//
// field    Which key of a copy holds the state.
// extras   Other keys that travel with every change, such as the host's clock.
// checked  Which of the copy's keys, besides the state, the checksum covers.
const json=value=>JSON.stringify(value,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const encoder=new TextEncoder();
// JavaScript gives these keys a meaning of its own, so no state may use them.
const reserved=["__proto__","constructor","prototype"];
export function checkKeys(value){
  if(value && typeof value==="object")for(const k of Object.keys(value)){
    if(reserved.includes(k))throw Error("A state can't have the key "+k);
    checkKeys(value[k]);
  }
}
const own=(object,k)=>Object.hasOwn(object,k)?object[k]:undefined;
async function digest(value){
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(json(value))));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
function changes(old,next,path,out){
  if(old===next)return;
  if(old && next && typeof old==="object" && typeof next==="object" && Array.isArray(old)===Array.isArray(next)){
    if(Array.isArray(old)){
      for(let i=old.length-1;i>=next.length;i--)out.push([[...path,String(i)]]);
    }else for(const k of Object.keys(old))if(own(next,k)===undefined && old[k]!==undefined)out.push([[...path,k]]);
    for(const k of Object.keys(next))if(next[k]!==undefined){
      if(reserved.includes(k))throw Error("A state can't have the key "+k);
      changes(own(old,k),next[k],[...path,k],out);
    }
    return;
  }
  out.push([path,next]);
}
export function stateSync({field="state",extras=[],checked=["head"]}={}){
  const carried=copy=>Object.fromEntries(["head",...extras].map(k=>[k,copy[k]]));
  return {
    // The checksum of a copy, and of each field in it. null when there is no state to check.
    async tree(copy){
      const state=copy?.[field];
      if(!state)return null;
      const entries=await Promise.all(Object.keys(state).sort().filter(k=>state[k]!==undefined)
        .map(async k=>[k,await digest(state[k])]));
      const root=await digest([entries,...checked.map(k=>copy[k])]);
      return {root,fields:Object.fromEntries(entries)};
    },
    // What turns the previous copy into the next one.
    change(previous,next){
      const ops=[];
      changes(previous[field],next[field],[],ops);
      return {base:previous.head.checksum,from:previous.head.version,...carried(next),ops};
    },
    // What turns a damaged or outdated copy, known only by its tree, into the next one.
    repair(next,theirs,ours){
      const ops=[];
      for(const k of Object.keys(theirs.fields))if(!Object.hasOwn(ours.fields,k))ops.push([[k]]);
      for(const [k,hash] of Object.entries(ours.fields)){
        if(theirs.fields[k]!==hash)ops.push([[k],next[field][k]]);
      }
      return {repair:theirs.root,target:ours.root,...carried(next),ops};
    },
    // Throws when the change does not fit the copy. Check `base` and `from`, or `repair`, first.
    apply(copy,change){
      const state=structuredClone(copy[field]);
      for(const op of change.ops){
        if(!Array.isArray(op) || op.length<1 || op.length>2)throw Error("Invalid change operation");
        const [path,value]=op;
        if(!Array.isArray(path) || !path.length || path.some(k=>typeof k!=="string" || reserved.includes(k)))throw Error("Invalid change path");
        let parent=state;
        for(const k of path.slice(0,-1)){
          if(!parent || typeof parent!=="object" || !Object.hasOwn(parent,k))throw Error("Missing change path");
          parent=parent[k];
        }
        const k=path.at(-1);
        if(Array.isArray(parent)){
          if(!/^(0|[1-9]\d*)$/.test(k) || +k>parent.length)throw Error("Invalid array index");
          if(op.length===1){
            if(+k!==parent.length-1)throw Error("Invalid array removal");
            parent.pop();continue;
          }
        }
        if(op.length===1)delete parent[k];else parent[k]=value;
      }
      return {schema:1,[field]:state,...carried(change)};
    }
  };
}
