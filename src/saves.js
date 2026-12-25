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
    lock(room){
      if(!globalThis.navigator?.locks)return ()=>{};
      return new Promise((resolve,reject)=>{
        const refuse=()=>reject(Error(game.text.openElsewhere));
        const hold=lock=>lock?new Promise(release=>resolve(release)):refuse();
        // A page that is just being reloaded needs a moment to let go. A busy page can miss that
        // the lock was free all along, so look once more before giving up.
        navigator.locks.request(name+":"+room,{signal:AbortSignal.timeout(3000)},hold)
          .catch(()=>navigator.locks.request(name+":"+room,{ifAvailable:true},hold)).catch(refuse);
      });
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
