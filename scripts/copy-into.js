// Copies the engine into a game that has no build step:
//   node scripts/copy-into.js <folder for the page's code> [<folder for the server's code>]
// Run it again to update. Edit the engine here, never the copies.
import {execFileSync} from "node:child_process";
import {cp,mkdir,readFile,readdir,rm,stat,writeFile} from "node:fs/promises";
import {join,relative,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("..",import.meta.url)),stamp="VERSION.txt";
const [page,server]=process.argv.slice(2).map(path=>resolve(path));
if(!page){console.error("Say where the page's code goes, and the server's if there is one.");process.exit(1);}

const git=(...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8"}).trim();
const version=git("rev-parse","HEAD")+(git("status","--porcelain","src","server")?" with uncommitted changes":"");

async function copy(from,to){
  // Replace an earlier copy, but never a folder that holds something else.
  const old=await readdir(to).catch(()=>[]);
  const mark=await readFile(join(to,stamp),"utf8").catch(()=>"");
  if(old.length && !mark.startsWith("p2p-engine "))throw Error(to+" is not a copy of the engine. Choose an empty folder.");
  if(old.length && (await stat(to)).isDirectory())await rm(to,{recursive:true});
  await mkdir(to,{recursive:true});
  await cp(join(root,from),to,{recursive:true});
  await writeFile(join(to,stamp),"p2p-engine "+version+"\n");
}
await copy("src",page);
if(server){
  await copy("server",server);
  const path=relative(server,page).split(sep).join("/")+"/";
  for(const name of await readdir(server)){
    if(!name.endsWith(".js"))continue;
    const file=join(server,name),text=await readFile(file,"utf8");
    await writeFile(file,text.replaceAll('from "../src/','from "'+(path.startsWith(".")?path:"./"+path)));
  }
}
console.log("Copied p2p-engine "+version);
