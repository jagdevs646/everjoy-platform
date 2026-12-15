import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import sharp from 'sharp';
import path from 'node:path';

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
const mark=readFileSync('public/icon.svg','utf8').split('/>').slice(1).join('/>').replace('</svg>','').replaceAll('#2F6FEB',color).replaceAll('#1B2A4A',color).replaceAll('#FFF4D6',ink);
for(const [density,size] of Object.entries({ldpi:36,mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})) {
  const folder=source+'/mipmap-'+density;
  mkdirSync(folder,{recursive:true});
  for(const suffix of ['','_round','_background','_foreground']) {
    const adaptive=suffix==='_foreground'||suffix==='_background';
    const width=adaptive?size*2.25:size;
    const bg=suffix==='_foreground'?'':`<rect width="64" height="64" rx="${adaptive?0:suffix==='_round'?32:14}" fill="${color}"/>`;
    const icon=suffix==='_background'?'':`<g transform="translate(6 6) scale(0.8125)">${mark}</g>`;
    await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" viewBox="0 0 64 64">${bg}${icon}</svg>`)).png().toFile(folder+'/ic_launcher'+suffix+'.png');
  }
}
if(process.argv.includes('--assets-only')) process.exit(0);
if(process.argv.includes('--web')) {
  run('npx',['vite','build','--mode','app']);
  run('npx',['cap','sync','android']);
} else run(process.execPath,['scripts/build-apk.mjs',...process.argv.slice(3)]);
