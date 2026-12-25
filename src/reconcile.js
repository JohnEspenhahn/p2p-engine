// Joining two copies of a game that were played apart.
//
// A lineage is what one device knows of its copy:
//   state, checksum   the copy as it is now
//   base              {state,checksum} of the last copy that both players had
//   known             checksums of the copies it had while they were together
//   absorbed          {base,copy}: the other player's copy that is already part of this one, and
//                     the base it grew from. Kept until the other player is known to have the result.
//
// Returns {base,winner}. winner is "same", "host" or "guest" when no more than one of them has
// played on, and "both" when the game's own rule is needed. base is null when they share no past.
export function compare(host,guest){
  if(host.checksum===guest.checksum)return {base:host,winner:"same"};
  let base=null;
  if(guest.base && host.known.includes(guest.base.checksum))base=guest.base;
  else if(host.base && guest.known.includes(host.base.checksum))base=host.base;
  // The answer to an earlier rejoin was lost. Its changes must not count twice.
  for(const [one,other] of [[host,guest],[guest,host]])
    if(one.absorbed && one.absorbed.base?.checksum===other.base?.checksum)base=one.absorbed.copy;
  const winner=guest.checksum===base?.checksum?"host":host.checksum===base?.checksum?"guest":"both";
  return {base,winner};
}

// Pieces for a game's reconcile().

// A number that both may have added to or taken from.
export const mergeCount=(base,host,guest)=>host+guest-(base??0);

// While apart, each player may spend their own half of what was shared, and whatever they have
// earned since. Both work out the same halves from the base, so joined with mergeCount, the
// total can never fall below nothing. Without a base there is nobody to share with.
export function budget(now,base,player){
  if(base===null || base===undefined)return now;
  const half=Math.floor(base/2);
  return now-base+(player==="first"?base-half:half);
}

const same=(a,b)=>a===b || JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
const sorted=value=>value && typeof value==="object" && !Array.isArray(value)
  ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):Array.isArray(value)?value.map(sorted):value;
const own=(object,key)=>object && Object.hasOwn(object,key)?object[key]:undefined;

// An object of things by id. A thing that only one player added, changed or removed goes that
// player's way. For one that both changed differently, conflict({key,base,host,guest}) returns
// what it becomes; undefined, there or in the arguments, means it is gone.
export function mergeEntries(base,host,guest,conflict=({host})=>host){
  const out={};
  for(const key of new Set([...Object.keys(host??{}),...Object.keys(guest??{}),...Object.keys(base??{})])){
    if(key==="__proto__")continue;
    const [b,h,g]=[base,host,guest].map(from=>own(from,key));
    const value=same(h,g)||same(g,b)?h:same(h,b)?g:conflict({key,base:b,host:h,guest:g});
    if(value!==undefined)out[key]=value;
  }
  return out;
}
