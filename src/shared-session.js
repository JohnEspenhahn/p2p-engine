// A whole shared game: saved on each device, played together or apart, and brought back
// together when the players find each other again.
import {PeerSession} from "./session.js";
import {stateSync,checkKeys} from "./state-sync.js";
import {browserSaves} from "./saves.js";
import {compare} from "./reconcile.js";
import {newRoom} from "./codes.js";
import {forgetIdentity} from "./identity.js";

const sync=stateSync({checked:[]});
const remembered=64;
const plain=value=>JSON.parse(JSON.stringify(value));
const other=player=>player==="first"?"second":"first";

// The rules of a game. The state is plain JSON.
//
// initial()                      The state of a new game.
// validate(state)                Throws, or returns false, for a state this game could not have made. States also
//                                come from the other player's device, so check everything that is used.
// apply(state,command,player,{base})
//                                Carries out a command by changing `state`. Return false when it does nothing, and
//                                throw a RuleError when it isn't allowed. player is "first", who started the game,
//                                or "second". While the players are apart, base is the last state they shared, for
//                                rules such as "alone, you can only spend your half". Otherwise it is null.
// reconcile({base,host,guest})   Returns one state from two that were played apart. base is the last one they shared,
//                                or null if that isn't known. Without this rule, only the host can play alone, and
//                                the guest's copy waits.
// migrate(state,version)         Turns a state saved by an older `version` of the game into today's.
export function defineRules({initial,validate,apply,reconcile,migrate}){
  for(const [name,rule] of Object.entries({initial,validate,apply}))
    if(typeof rule!=="function")throw Error("The rules need a function `"+name+"`.");
  return Object.freeze({initial,validate,apply,reconcile,migrate});
}
// Its message is written for players and is shown on both devices.
export class RuleError extends Error{}

// Callbacks for the page, besides PeerSession's:
//   onChange(state)        after every change, from either player
//   onRejoined(outcome)    the two are together: "new" for a first meeting, "same" if nothing had happened,
//                          "host" or "guest" if only that one had played on, "both" if the rule joined two games
export class SharedSession extends PeerSession{
  constructor(game,key,rules,saves){
    super(game,key);this.rules=rules;this.saves=saves;this.record=null;this.turns=Promise.resolve();
  }
  get state(){return this.record?.state;}
  get player(){return this.record?.player;}
  get room(){return this.record?.room;}
  get together(){return Boolean(this.link?.ready);}
  turn(work){
    const result=this.turns.then(work);
    this.turns=result.catch(()=>{});
    return result;
  }
  check(state){
    if(!state || typeof state!=="object" || this.rules.validate(state)===false)throw Error("Invalid state");
    checkKeys(state);
    return state;
  }
  async copyOf(state){const checksum=(await sync.tree({state})).root;return {state,checksum};}

  // Opens a saved game, or starts one. Without a room, takes the one played last.
  open(room){
    return this.turn(async()=>{
      this.saves??=await browserSaves(this.game);
      const record=room?await this.saves.load(room):(await this.saves.list()).sort((a,b)=>b.savedAt-a.savedAt)[0];
      if(room && !record)throw Error(this.game.text.noSave);
      await this.take(record??await this.fresh());
      return this.state;
    });
  }
  // Starts a new game beside the saved ones.
  start(){
    this.leave();
    return this.turn(async()=>{this.saves??=await browserSaves(this.game);await this.take(await this.fresh());return this.state;});
  }
  async fresh(){
    return {...await this.copyOf(this.check(plain(this.rules.initial()))),
      room:newRoom(),player:"first",role:"host",version:1,base:null,known:[],absorbed:null,savedAt:Date.now(),rules:this.game.version};
  }
  // Moves this page to a record, with its room to itself.
  async take(record){
    if(this.room===record.room)return;
    const release=await this.saves.lock(record.room);
    try{
      // Another tab may have played on until now.
      record=await this.upToDate(await this.saves.load(record.room)??record);
      await this.saves.save(record.room,record);
    }catch(error){release();throw error;}
    this.hold(release);
    this.record=record;this.onChange?.(record.state);
  }
  hold(release){this.release?.();this.release=release;}
  // Deletes a saved game that isn't open.
  async forget(room){
    if(room===this.room)throw Error("This game is open.");
    await this.saves.remove(room);
    await forgetIdentity(this.game,room);
  }
  async upToDate(record){
    const {game,rules}=this;
    if(record.rules===game.version)return record;
    if(record.rules>game.version || !rules.migrate)throw Error(game.text.saveVersion);
    const update=async copy=>copy && this.copyOf(this.check(plain(rules.migrate(structuredClone(copy.state),record.rules))));
    const [now,base]=await Promise.all([update(record),update(record.base)]);
    const absorbed=record.absorbed && {base:await update(record.absorbed.base),copy:await update(record.absorbed.copy)};
    return {...record,...now,base,absorbed,known:base?[base.checksum]:[],rules:game.version};
  }
  // Nothing counts, here or for the other player, until it is saved.
  async write(changes){
    const before=this.record,record={...before,...changes,savedAt:Date.now()};
    await this.saves.save(record.room,record);
    this.record=record;
    if(record.state!==before.state)this.onChange?.(record.state);
  }
  // Both players have this copy, or are about to.
  agree(copy,version,changes){
    const known=[...this.record.known,copy.checksum].slice(-remembered);
    return this.write({...copy,version,base:copy,known,...changes});
  }

  // Does something in the game. Resolves to false if it changed nothing. When the players are
  // together the host decides, so a guest's command takes a moment to come back.
  async act(command){
    // While the two copies are being compared, neither may change.
    await this.link?.settling;
    const here=await this.turn(async()=>{
      if(!this.record)throw Error("Open a game first.");
      if(this.together && this.link.role==="guest")return null;
      if(this.record.role==="guest" && !this.rules.reconcile)throw Error(this.game.text.waitForHost);
      return {done:await this.commit(command,this.player)};
    });
    return here?here.done:this.sendRequest(command);
  }
  // Runs within a turn. Tells the guest, if there is one.
  async commit(command,player){
    const draft=structuredClone(this.state),base=!this.together && this.record.base?structuredClone(this.record.base.state):null;
    if(this.rules.apply(draft,command,player,{base})===false)return false;
    const {record}=this,next=await this.copyOf(this.check(plain(draft))),version=record.version+1;
    if(next.checksum===record.checksum)return false;
    if(!this.together){await this.write({...next,version});return true;}
    const change=sync.change({state:record.state,head:record},{state:next.state,head:{version,checksum:next.checksum}});
    await this.agree(next,version);
    this.tell({type:"state-change",change});
    return true;
  }
  tell(message){
    // If the link is closing, the guest catches up when it rejoins.
    try{this.link.send(message);}catch{this.game.log.event("update not sent");}
  }

  // Makes a code for this game, or uses one. A guest's own games stay saved beside the shared one.
  invite(){return this.offer(this.room);}
  join(code,expectedRoom){this.stopAutomatic();return this.joinCode(code,expectedRoom);}
  // Looks for the other player's device without a code. Returns whether they have been paired.
  async resume(background=true){
    const busy=()=>Boolean(this.link && this.link.state!=="closed");
    if(busy())return true;
    const {room,role}=this.record,identity=await this.pairedDevice(room,role);
    if(!identity || busy() || this.room!==room)return busy();
    this.watchDevice(identity,background);return true;
  }
  onOffline(){this.onStatus?.();void this.resume();}

  lineage({state,checksum,player,base,known,absorbed}){return {state,checksum,player,base,known,absorbed};}
  // Another device's lineage, with every checksum worked out again.
  async readLineage(message){
    if(!message)return null;
    const read=async copy=>copy?this.copyOf(this.check(copy.state)):null;
    const {player,known,absorbed}=message;
    if(!["first","second"].includes(player) || !Array.isArray(known) || known.length>remembered || !known.every(k=>typeof k==="string"))throw Error("Invalid lineage");
    return {...await read(message),player,base:await read(message.base),known,
      absorbed:absorbed?.copy?{base:await read(absorbed.base),copy:await read(absorbed.copy)}:null};
  }

  closed(link){link.settled?.();}
  async opened(link){
    if(link.role!=="guest")return;
    link.settling=new Promise(done=>{link.settled=done;});
    await this.turn(async()=>{
      this.saves??=await browserSaves(this.game);
      const saved=this.room===link.room?this.record:await this.saves.load(link.room);
      if(saved)await this.take(saved);
      link.send({type:"state-hello",mine:saved?this.lineage(this.record):null});
    });
  }
  async receive(link,message){
    const guest=link.role==="guest",{type,id}=message;
    if(!guest && type==="state-hello" && !link.ready)await this.turn(()=>this.settle(link,message));
    else if(guest && type==="state-welcome" && !link.ready)await this.turn(()=>this.welcomed(link,message));
    else if(!link.ready)throw Error("Unexpected message");
    else if(!guest && type==="state-have"){
      if(this.record.absorbed && message.checksum===link.welcomed)await this.turn(()=>this.write({absorbed:null}));
    }
    else if(!guest && type==="request")await this.turn(()=>this.answer(link,message));
    else if(!guest && type==="state-resync"){
      // A whole copy is large, so there is only one at a time. The next change shows if another is needed.
      if(Date.now()-(link.copiedAt??0)<1000)return;
      link.copiedAt=Date.now();
      await this.turn(()=>link.send({type:"state-copy",...this.whole()}));
    }
    else if(guest && type==="state-change")await this.turn(()=>this.follow(link,message.change));
    else if(guest && type==="state-copy"){
      if(!Number.isSafeInteger(message.version))throw Error("Invalid copy");
      const copy=await this.copyOf(this.check(message.state));
      await this.turn(()=>this.agree(copy,message.version));
    }
    else if(guest && type==="result"){
      const waiting=this.pending.get(id);
      if(message.error)waiting?.reject(new RuleError(message.error));else waiting?.resolve(message.done);
    }
    else await this.receiveOther(link,message);
  }
  // Yours: a message of the game's own, outside the shared state.
  async receiveOther(link,message){throw Error("Unexpected message");}
  whole(){const {state,version}=this.record;return {state,version};}

  // Host: the guest is here with its copy. Decide what both go on with.
  async settle(link,{mine}){
    if(this.room!==link.room)throw Error("Another game is open");
    const {game,rules,record}=this,guest=await this.readLineage(mine);
    let outcome="new",copy=record,absorbed=record.absorbed;
    if(guest){
      if(guest.player===record.player)throw new RuleError(game.text.sameSeat);
      const {base,winner}=compare(record,guest);outcome=winner;
      if(winner==="guest")copy=guest;
      if(winner==="both"){
        if(!rules.reconcile)throw new RuleError(game.text.cannotJoin);
        copy=await this.copyOf(this.check(plain(await rules.reconcile(structuredClone(
          {base:base?.state??null,host:record.state,guest:guest.state})))));
        absorbed={base:guest.base,copy:{state:guest.state,checksum:guest.checksum}};
      }
    }
    if(this.link!==link || link.state==="closed")return;
    const player=other(record.player),version=record.version+1;
    // Saved before it is sent. If the welcome is lost, `absorbed` keeps the guest's part from counting twice.
    await this.agree({state:copy.state,checksum:copy.checksum},version,{absorbed,role:"host"});
    link.welcomed=copy.checksum;
    link.send({type:"state-welcome",outcome,player,...this.whole()});
    link.ready=true;this.finish(link,outcome);
  }
  async welcomed(link,{state,version,player,outcome}){
    if(!["first","second"].includes(player) || !Number.isSafeInteger(version))throw Error("Invalid welcome");
    const copy=await this.copyOf(this.check(state));
    const joined={...copy,room:link.room,player,role:"guest",version,base:copy,known:[copy.checksum],absorbed:null,savedAt:Date.now(),rules:this.game.version};
    if(this.room===link.room)await this.write(joined);
    else{
      const release=await this.saves.lock(link.room);
      try{await this.saves.save(link.room,joined);}catch(error){release();throw error;}
      this.hold(release);
      this.record=joined;this.onChange?.(joined.state);
    }
    link.send({type:"state-have",checksum:copy.checksum});
    link.ready=true;this.finish(link,outcome);
  }
  finish(link,outcome){
    this.established(link);link.settled?.();
    this.onRejoined?.(outcome);this.onStatus?.();
  }
  async answer(link,{id,body}){
    try{link.send({type:"result",id,done:await this.commit(body,other(this.player))});}
    catch(error){
      if(!(error instanceof RuleError))this.game.log.event("request failed");
      link.send({type:"result",id,error:error instanceof RuleError?error.message:this.game.text.requestFailed});
    }
  }
  async follow(link,change){
    const {record}=this;
    try{
      if(!Number.isSafeInteger(change.head.version) || change.from!==record.version || change.base!==record.checksum)throw Error();
      const copy=await this.copyOf(this.check(sync.apply({state:record.state},change).state));
      if(copy.checksum!==change.head.checksum)throw Error();
      await this.agree(copy,change.head.version);
    }catch{this.game.log.event("asking for a clean copy");link.send({type:"state-resync"});}
  }
  explain(error){return error instanceof RuleError?error.message:undefined;}
}
