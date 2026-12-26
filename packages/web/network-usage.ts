import {api} from './api';
import {isApp} from './platform';

// Only send counters. Never capture messages, URLs, typed input or stack traces.
export function monitorUsage(){
  let seconds=0,screen=0,script=0,network=0;
  let last=Date.now(),active=last;
  function tick(){
    const now=Date.now();
    if(!document.hidden && document.hasFocus() && now-active<120000)
      seconds=Math.min(60,seconds+Math.min(5,Math.floor((now-last)/1000)));
    last=now;
  }
  function flush(){
    if(!seconds&&!screen&&!script&&!network)return;
    const body={seconds,app:isApp,screen,script,network};
    seconds=screen=script=network=0;
    void api('/network-usage',{workspace:'',body}).catch(()=>{});
  }
  const events:Record<string,()=>void>={
    pointerdown:()=>{active=Date.now()},keydown:()=>{active=Date.now()},scroll:()=>{active=Date.now()},
    error:()=>{script=Math.min(20,script+1)},unhandledrejection:()=>{script=Math.min(20,script+1)},
    'ej-screen-failure':()=>{screen=Math.min(20,screen+1);flush()},
    'ej-network-failure':()=>{network=Math.min(20,network+1)},
    visibilitychange:()=>{if(document.hidden)flush();else active=Date.now()}
  };
  for(const [key,fn] of Object.entries(events))window.addEventListener(key,fn,true);
  const clock=setInterval(tick,5000),upload=setInterval(flush,60000);
  return ()=>{
    clearInterval(clock);clearInterval(upload);
    for(const [key,fn] of Object.entries(events))window.removeEventListener(key,fn,true);
  };
}
