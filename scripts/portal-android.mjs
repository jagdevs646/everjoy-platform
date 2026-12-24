import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import sharp from 'sharp';
import path from 'node:path';
import {appIcon} from './app-icon.mjs';

const root=path.resolve(import.meta.dirname,'..');
process.chdir(root);
const portals=JSON.parse(readFileSync('android/portals.json','utf8'));
const site=process.argv[2];
if(!Object.hasOwn(portals,site)) throw Error('Choose customer, staff or admin.');
const {name,id,color,ink}=portals[site];
const env={...process.env,EJ_PORTAL:site};
function run(bin,args) {
  const result=spawnSync(bin,args,{env,stdio:'inherit',shell:process.platform==='win32'});
  if(result.status!==0) process.exit(result.status||1);
}
const source='android/app/src/'+site+'/res';
mkdirSync(source+'/values',{recursive:true});
writeFileSync(source+'/values/strings.xml',`<resources>
    <string name="app_name">${name}</string>
    <string name="title_activity_main">${name}</string>
    <string name="package_name">${id}</string>
    <string name="custom_url_scheme">${id}</string>
</resources>\n`);
for(const [density,size] of Object.entries({ldpi:36,mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})) {
  const folder=source+'/mipmap-'+density;
  mkdirSync(folder,{recursive:true});
  for(const suffix of ['','_round','_background','_foreground']) {
    const adaptive=suffix==='_foreground'||suffix==='_background';
    const layer=suffix==='_foreground'?'foreground':suffix==='_background'?'background':'full';
    const icon=appIcon({color,ink},{
      layer,
      size:adaptive?Math.round(size*2.25):size,
      radius:adaptive?0:suffix==='_round'?32:14,
      scale:0.8125,
    });
    await sharp(Buffer.from(icon)).png().toFile(folder+'/ic_launcher'+suffix+'.png');
  }
}
if(process.argv.includes('--assets-only')) process.exit(0);
if(process.argv.includes('--web')) {
  run('npx',['vite','build','--mode','app']);
  run('npx',['cap','sync','android']);
} else run(process.execPath,['scripts/build-apk.mjs',...process.argv.slice(3)]);
