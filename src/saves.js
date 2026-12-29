// Where a game is saved: one record for each room, in this browser.

// Uses IndexedDB, whose writes either happen whole or not at all. Where the browser refuses
// storage, the game still runs and `persistent` is false: tell the player it won't be kept.
export async function browserSaves(game){
  const name=game.name+"-saves";
  let db;
  try{
    db=await new Promise((resolve,reject)=>{
      const open=indexedDB.open(name,1);
      open.onupgradeneeded=()=>open.result.createObjectStore("rooms");
      open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
    });
  }catch{game.log.event("saving unavailable");return memorySaves();}
  const run=(mode,operate)=>new Promise((resolve,reject)=>{
    const tx=db.transaction("rooms",mode,{durability:"strict"}),request=operate(tx.objectStore("rooms"));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=()=>{game.log.event("saving failed",tx.error?.name);reject(Error(game.text.notSaved));};
  });
  return {
    persistent:true,
    load:room=>run("readonly",store=>store.get(room)),
    save:(room,record)=>run("readwrite",store=>store.put(record,room)),
    remove:room=>run("readwrite",store=>store.delete(room)),
    list:()=>run("readonly",store=>store.getAll()),
    // Asks the browser not to clear the saves when space runs short. Some ask the player first.
    keep:async()=>await navigator.storage?.persist?.()??false,
    // Two tabs with one save would overwrite each other. Returns what lets go of it.
    async lock(room){
      const locks=globalThis.navigator?.locks;
      if(!locks)return ()=>{};
      // Nothing to wait on with a time limit: a busy page hears too late that the lock was given to it, gives up, and then
      // finds it held by its own first question. So ask again and again, by count and not by the clock. A page that is just
      // being reloaded has some three seconds to let go.
      for(let left=12;;left--){
        const release=await new Promise(answer=>{
          locks.request(name+":"+room,{ifAvailable:true},lock=>lock?new Promise(answer):answer()).catch(()=>answer());
        });
        if(release)return release;
        if(!left)throw Error(game.text.openElsewhere);
        await new Promise(next=>setTimeout(next,250));
      }
    }
  };
}

// The same, for as long as the page is open. Also for tests.
export function memorySaves(){
  const rooms=new Map();
  return {
    persistent:false,
    load:async room=>structuredClone(rooms.get(room)),
    save:async(room,record)=>{rooms.set(room,structuredClone(record));},
    remove:async room=>{rooms.delete(room);},
    list:async()=>structuredClone([...rooms.values()]),
    keep:async()=>false,
    lock:()=>()=>{}
  };
}
