// Serves the example and pairs its players. The relay is yours to supply, from the environment:
//   RELAY_ISSUER_URL and RELAY_ISSUER_TOKEN      a provider that issues temporary credentials, or
//   RELAY_URL, RELAY_USERNAME, RELAY_CREDENTIAL  a TURN server of your own, for trying things out
import http from "node:http";
import {readFile} from "node:fs/promises";
import {extname,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {defineGame} from "../src/index.js";
import {pairingHandler,localPairingStore,turnIssuer} from "../server/index.js";

const {RELAY_ISSUER_URL,RELAY_ISSUER_TOKEN,RELAY_URL,RELAY_USERNAME,RELAY_CREDENTIAL}=process.env;
if(!RELAY_ISSUER_URL && !RELAY_URL){console.error("Set RELAY_ISSUER_URL and RELAY_ISSUER_TOKEN, or RELAY_URL. See example/server.js.");process.exit(1);}
const issueRelay=RELAY_URL?async()=>[{urls:[RELAY_URL],username:RELAY_USERNAME,credential:RELAY_CREDENTIAL}]:
  turnIssuer({url:RELAY_ISSUER_URL,token:RELAY_ISSUER_TOKEN});
const pair=pairingHandler({game:defineGame({name:"berries",version:1,endpoint:"/pair"}),store:localPairingStore(),issueRelay});

const folder=path=>fileURLToPath(new URL(path,import.meta.url));
const page=folder("./"),engine=folder("../src/"),types={".html":"text/html",".js":"text/javascript"};
const server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,"http://localhost").pathname;
  if(path==="/pair")return pair(req,res);
  const root=path.startsWith("/engine/")?engine:page;
  const file=resolve(root,"."+(root===engine?path.slice(7):path==="/"?"/index.html":path));
  try{
    if(!file.startsWith(root.endsWith(sep)?root:root+sep) || !types[extname(file)])throw Error();
    const body=await readFile(file);
    res.writeHead(200,{"Content-Type":types[extname(file)],"Cache-Control":"no-cache"});res.end(body);
  }catch{res.writeHead(404);res.end("Not found");}
});
server.listen(Number(process.env.PORT||0),"127.0.0.1",()=>console.log("Berry picking on port "+server.address().port));
