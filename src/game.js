import {ConnectionLog} from "./connection-log.js";
import {messages} from "./messages.js";

// What makes one game's connections different from another's. Pass the result to
// everything else in the package, on the pages and on the server alike.
//
// name          Lowercase letters, digits and dashes. Names data channels, storage and the request header,
//               so changing it disconnects players and forgets saved devices.
// version       The version of your own messages. Raise it when an older page could not
//               understand a newer one. Players on different versions are asked to refresh.
// endpoint      Where your pairing server answers. The package has no address of its own, so this is required.
// token         First part of an encoded invitation. domain: prefix of what devices sign.
// presenceType  The `type` of the fast, lossy messages.
// large         Message types that may exceed 8 KB, by sender.
//               The types that SharedSession sends are always among them.
// acceptLarge   Whether a link may receive one now.
export function defineGame({name,version,title=name,endpoint,token=name,domain=name,presenceType="presence",
  large={},acceptLarge=link=>link.role==="guest" || !link.ready,messages:words={}}){
  if(typeof name!=="string" || !/^[a-z][a-z0-9-]{0,31}$/.test(name))throw Error("A game needs a short lowercase name.");
  if(!Number.isSafeInteger(version) || version<1)throw Error("A game needs a whole-number message version.");
  if(typeof endpoint!=="string" || !endpoint)throw Error("No pairing endpoint is configured. Pass your own server's address as `endpoint`.");
  if(!/^[a-z0-9-]+$/i.test(token))throw Error("An invitation token can only hold letters, digits and dashes.");
  for(const key of Object.keys(words))if(!Object.hasOwn(messages,key))throw Error("Unknown message: "+key);
  return Object.freeze({name,version,title,endpoint,token,domain,presenceType,acceptLarge,
    large:{host:new Set(["state-welcome","state-copy","state-change",...large.host??[]]),guest:new Set(["state-hello",...large.guest??[]])},
    header:"x-"+name+"-pair",text:Object.freeze({...messages,...words}),log:new ConnectionLog(name,title)});
}
