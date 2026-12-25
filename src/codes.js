// Eight letters that one player reads out to the other. I and O are left out
// because they look like 1 and 0.
export const codeAlphabet="ABCDEFGHJKLMNPQRSTUVWXYZ";
export const normalizeCode=text=>text.replace(/[^a-z]/gi,"").toUpperCase();
export const validCode=code=>typeof code==="string" && code.length===8 && [...code].every(letter=>codeAlphabet.includes(letter));
export function displayCode(code){
  return code.length>4?code.slice(0,4)+"-"+code.slice(4):code;
}
// Call on every input event of the field a code is typed into.
export function formatCodeField(field){
  const lettersBeforeCaret=normalizeCode(field.value.slice(0,field.selectionStart)).length;
  const formatted=displayCode(normalizeCode(field.value).slice(0,8));
  if(field.value===formatted)return;
  field.value=formatted;
  const caret=Math.min(formatted.length,lettersBeforeCaret+(lettersBeforeCaret>4?1:0));
  field.setSelectionRange(caret,caret);
}

// A room names the shared game itself. It outlives every code and connection.
const roomAlphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const validRoom=room=>typeof room==="string" && /^[A-Z2-9]{6}$/.test(room);
export const newRoom=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>roomAlphabet[n%roomAlphabet.length]).join("");

export const randomHex=length=>Array.from(crypto.getRandomValues(new Uint8Array(length/2)),n=>n.toString(16).padStart(2,"0")).join("");
export const validHex=(value,length)=>typeof value==="string" && value.length===length && !/[^a-f0-9]/.test(value);
