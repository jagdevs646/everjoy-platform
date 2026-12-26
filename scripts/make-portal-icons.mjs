import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {appIcon} from './app-icon.mjs';

process.chdir(path.resolve(import.meta.dirname,'..'));
const portals=JSON.parse(await readFile('android/portals.json','utf8'));
portals.student={color:'#2F6FEB',ink:'#FFFFFF'};
for(const [site,palette] of Object.entries(portals)){
  const folder=`public/icons/${site}`;
  await mkdir(folder,{recursive:true});
  await writeFile(`${folder}/icon.svg`,appIcon(palette));
  for(const size of [180,192,512]){
    await sharp(Buffer.from(appIcon(palette,{size,radius:size===180?0:14}))).png().toFile(`${folder}/icon-${size}.png`);
  }
}

// iOS has one customer target. The App Store icon uses an opaque, unmasked square.
await sharp(Buffer.from(appIcon(portals.customer,{size:1024,radius:0}))).removeAlpha().png()
  .toFile('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png');
