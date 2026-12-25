// A short diary of each connection attempt that a player can copy into a bug report.
// It survives a reload in the same tab. Listen for "change" to redraw it.
export class ConnectionLog extends EventTarget{
  #lines=[];#issue=false;#key;#issueKey;#title;
  constructor(name,title){
    super();
    this.#title=title;this.#key=name+".connectionLog.v1";this.#issueKey=name+".connectionIssue";
    try{this.#lines=JSON.parse(sessionStorage.getItem(this.#key)||"[]").filter(s=>typeof s==="string").slice(-100);}catch{/* Start an empty log. */}
    try{this.#issue=sessionStorage.getItem(this.#issueKey)==="1";}catch{/* Storage may be unavailable. */}
  }
  // Callers supply stage names, counts and browser state enums only. Never pass SDP or credentials.
  event(stage,detail=""){
    const line=new Date().toISOString()+"  "+stage+(detail===""?"":"  "+detail);
    this.#lines.push(line);if(this.#lines.length>100)this.#lines.shift();
    try{sessionStorage.setItem(this.#key,JSON.stringify(this.#lines));}catch{/* Keep it in memory. */}
    console.debug("["+this.#title+"]",line);
    this.dispatchEvent(new Event("change"));
  }
  report(){return [this.#title+" connection",...this.#lines].join("\n");}
  get issue(){return this.#issue;}
  set issue(active){
    if(this.#issue===active)return;
    this.#issue=active;
    try{if(active)sessionStorage.setItem(this.#issueKey,"1");else sessionStorage.removeItem(this.#issueKey);}catch{/* Keep it in memory. */}
    this.dispatchEvent(new Event("change"));
  }
}
