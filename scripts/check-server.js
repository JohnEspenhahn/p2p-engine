// Checks a pairing server that is running, all but the players:
//   node scripts/check-server.js <address of the endpoint> <the game's name>
// It asks for a room code and for relay credentials, then gives the code back. That uses
// one relay credential.
import {defineGame} from "../src/index.js";
import {newRoom,randomHex} from "../src/codes.js";
import {pairRequest} from "../src/pairing.js";

console.debug=()=>{};
const [endpoint,name]=process.argv.slice(2);
if(!name){console.error("Give the endpoint's full address and the game's name.");process.exit(1);}
const game=defineGame({name,version:1,endpoint});
async function step(label,help,op,fields){
  try{const result=await pairRequest(game,op,fields);console.log("ok    "+label);return result;}
  catch(error){
    console.error(`FAILED ${label}: ${error.status?"HTTP "+error.status+", ":""}${error.message}\n${help}`);process.exit(1);
  }
}
const {code,secret}=await step("the store holds a room code",
  "401: the deployment asks visitors to sign in to Vercel. 403: the name differs from the server's. 404: wrong address. 5xx: read the function's log.",
  "reserve",{room:newRoom(),id:randomHex(24)});
await step("a second player can use it","Read the function's log.","join",{code,secret:randomHex(48)});
const {iceServers,direct}=await step("the relay issues credentials","Check TURN_ISSUER_URL and TURN_ISSUER_TOKEN, and read the function's log.","relay",{code,secret});
if(direct)console.log("      but the game's relay limit is reached, so players connect directly for now");
const urls=iceServers.flatMap(server=>server.urls);
console.log(`ok    ${urls.length} routes, ${urls.filter(url=>url.startsWith("turns:")).length} of them over TLS`);
await step("the code is given back","Read the function's log.","cancel",{code,secret});
