import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

/** All installed lockfile dependencies, including build tools, are listed conservatively. */
export function thirdPartyNotices(root,nodeDirectory){
 const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8'));
 const entries=[],missing=[];
 for(const location of Object.keys(lock.packages).filter(x=>x.startsWith('node_modules/')).sort()){
  const folder=join(root,location),json=join(folder,'package.json');if(!existsSync(json)){missing.push(location);continue;}
  const p=JSON.parse(readFileSync(json,'utf8'));
  const licenses=readdirSync(folder,{withFileTypes:true}).filter(e=>e.isFile()&&/^(licen[sc]e|copying|notice)([.\-_]|$)/i.test(e.name));
  const texts=licenses.map(e=>`--- ${e.name} ---\n${readFileSync(join(folder,e.name),'utf8')}`);
  if(!texts.length&&p.license!=='UNLICENSED'){
   const readme=readdirSync(folder).find(x=>/^readme\.md$/i.test(x));
   if(readme){const body=readFileSync(join(folder,readme),'utf8'),section=body.match(/^#{1,3} License[^\n]*\n[\s\S]*/im);if(section)texts.push(section[0]);}
  }
  entries.push(`${p.name}@${p.version}\nLocation: ${location}\nLicense: ${typeof p.license==='string'?p.license:JSON.stringify(p.license??p.licenses??'See upstream notice')}\n${texts.join('\n\n')||'No separate license text in the installed package; see its declared license and upstream package.'}`);
 }
 const electron=JSON.parse(readFileSync(join(root,'node_modules/electron/package.json'),'utf8')).version;
 const text=[`Chat With AI Heroes — Third-party software notices\nGenerated from package-lock.json and installed license files.\nBuild tools are included as well as bundled dependencies; listing does not imply every package ships at runtime.\n`,
  `Electron ${electron}\n${readFileSync(join(root,'node_modules/electron/dist/LICENSE'),'utf8')}\nChromium and Electron third-party notices are included as LICENSES.chromium.html at the distribution root.`,
  `Bundled Node.js\n${readFileSync(join(nodeDirectory,'LICENSE'),'utf8')}`,...entries,
  `Optional/platform-specific packages not installed on this build host (not shipped):\n${missing.join('\n')}`].join('\n\n============================================================\n\n');
 return {text,packages:entries.length,notInstalled:missing.length};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),nodeDirectory=join(root,'.tmp/node-distribution/node-v24.15.0-win-x64');
 const result=thirdPartyNotices(root,nodeDirectory);writeFileSync(join(root,'docs/release/THIRD-PARTY-NOTICES.txt'),result.text);console.log(JSON.stringify({packages:result.packages,notInstalled:result.notInstalled}));
}
