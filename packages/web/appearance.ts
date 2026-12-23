import './styles/appearance.css';

const key='ej-appearance';
const system=matchMedia('(prefers-color-scheme: dark)');
export const choices=['Default (system)','Light','Dark'];
export function choice(){
  const fallback = document.documentElement.hasAttribute('data-staff-workspace') ? 'Dark' : choices[0];
  try{const value=localStorage.getItem(key);return value && choices.includes(value)?value:fallback;}
  catch{return fallback;}
}
export function apply(value=choice()){
  const dark=value==='Dark'||(value===choices[0] && system.matches);
  document.documentElement.dataset.mode=dark?'dark':'light';
  window.dispatchEvent(new Event('appearance'));
}
export function choose(value:string){
  try{localStorage.setItem(key,value);}catch{/* Session only */}
  apply(value);
}
system.addEventListener('change',()=>apply());
window.addEventListener('storage',e=>{if(e.key===key)apply();});
apply();
