// Adds everything a game needs to pair its players on Vercel:
//   node scripts/add-vercel.js <project folder>
// The engine's copies are replaced each time. A file that the project already has is left alone.
import {execFileSync} from "node:child_process";
import {constants} from "node:fs";
import {copyFile,mkdir,readFile,readdir} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";

const here=fileURLToPath(new URL(".",import.meta.url)),template=join(here,"../template/vercel");
if(!process.argv[2]){console.error("Say which folder holds the project, or should.");process.exit(1);}
const project=resolve(process.argv[2]);

execFileSync(process.execPath,[join(here,"copy-into.js"),join(project,"public/p2p-engine"),join(project,"lib/p2p-engine")],{stdio:"inherit"});
for(const entry of await readdir(template,{recursive:true,withFileTypes:true})){
  if(!entry.isFile())continue;
  const from=join(entry.parentPath,entry.name),name=from.slice(template.length+1),to=join(project,name);
  await mkdir(dirname(to),{recursive:true});
  try{await copyFile(from,to,constants.COPYFILE_EXCL);console.log("Added "+name);}
  catch(error){if(error.code!=="EEXIST")throw error;console.log("Kept your own "+name+". Compare it with template/vercel/"+name);}
}
if(JSON.parse(await readFile(join(project,"package.json"),"utf8")).type!=="module")console.log('package.json needs "type": "module" for api/pair.js to run.');
console.log("Next: choose the game's name in public/multiplayer.js, then set what env.example lists.");
