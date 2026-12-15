import {mkdir,copyFile,readdir,stat,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,join} from 'node:path';
import sharp from 'sharp';

const [action,stage,file]=process.argv.slice(2);
const stages=['received','washing','ready','collected'];
const valid=/^[a-zA-Z0-9][\w-]{0,79}\.gif$/;
async function run(){
  if(action==='list'){
    for(const name of stages){
      const files=await readdir(join('stage-gifs',name)).catch(()=>[]);
      console.log(name,files.filter(f=>valid.test(f)).sort().join(', '));
    }
    return;
  }
  if(!stages.includes(stage)||!['add','delete'].includes(action)||!file)
    throw Error('npm run gifs -- list | add <stage> <path.gif> | delete <stage> <name.gif>');
  const name=basename(file);
  if(!valid.test(name)) throw Error('Use letters, digits, underscores and hyphens with a .gif extension.');
  const dir=join('stage-gifs',stage);
  const path=join(dir,name);
  if(action==='delete'){
    if(file!==name) throw Error('Use the filename only.');
    await unlink(path);
    return;
  }
  if((await stat(file)).size>6*1024*1024) throw Error('Maximum size is 6 MB.');
  const m=await sharp(file).metadata();
  if(m.format!=='gif'||(m.pages??1)<2||m.width>1600||m.height>1600||m.width*m.height*(m.pages??1)>100000000)
    throw Error('Choose a smaller animated GIF (up to 1600 px per side and 100 megapixels across all frames).');
  await mkdir(dir,{recursive:true});
  await copyFile(file,path,constants.COPYFILE_EXCL);
  console.log('Added',path);
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
