import type {BillModel} from './customer-invoice';
import {saveDownload} from './api';

function words(n:number):string{
 const units='Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' ');
 if(n<20)return units[n];
 if(n<100)return 'Zero Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ')[Math.floor(n/10)]+(n%10?' '+words(n%10):'');
 const [v,label]=([[10000000,'Crore'],[100000,'Lakh'],[1000,'Thousand'],[100,'Hundred']] as const).find(([v])=>n>=v)!;
 return words(Math.floor(n/v))+' '+label+(n%v?' '+words(n%v):'');
}
const money=(v:number)=>'₹'+v.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});

// Render using device fonts to retain Indian scripts and ₹ in offline Android downloads.
export async function downloadBill(m:BillModel,id:number){
 const {jsPDF}=await import('jspdf');
 const doc=new jsPDF({unit:'pt',format:'a4'});
 const canvas=document.createElement('canvas');
 canvas.width=1190;canvas.height=1684;
 const ctx=canvas.getContext('2d')!;
 const ink='#201c35',purple='#55429b',muted='#555268',tint='#f0edfb';
 let y=0,page=0;
 function text(s:string,x:number,top:number,width:number,size=22,bold=false,color=ink,right=false){
   ctx.font=(bold?'bold ':'')+size+'px sans-serif';ctx.fillStyle=color;
   ctx.textAlign=right?'right':'left';ctx.fillText(s,x,top,width);
 }
 function wrap(s:string,width:number){
   ctx.font='22px sans-serif';
   const out:string[]=[];
   let line='';
   for(const word of s.split(/\s+/)){
     if(line&&ctx.measureText(line+' '+word).width>width){out.push(line);line='';}
     if(line)line+=' ';
     for(const ch of word){
       if(ctx.measureText(line+ch).width>width){out.push(line);line='';}
       line+=ch;
     }
   }
   if(line)out.push(line);
   return out;
 }
 function rect(x:number,top:number,w:number,h:number,color:string){ctx.fillStyle=color;ctx.fillRect(x,top,w,h)}
 function rule(){rect(62,y,1066,2,'#dedbea')}
 function start(){
   if(page)doc.addPage();
   page++;rect(0,0,1190,1684,'#fff');rect(0,0,1190,15,purple);
   text('Everjoy Laundry',62,91,465,40,true,purple);
   text((m.cancelled?'CANCELLED · ':'')+m.title.toUpperCase(),1128,91,565,34,true,ink,true);
   text('Order  '+m.order+'   /   '+m.store,62,138,520,21,false,muted);
   text('No. '+m.number+'   /   '+m.date,1128,138,525,22,true,ink,true);
   y=168;rule();y+=32;
 }
 function end(){
   rect(62,1588,1066,2,'#dedbea');
   text(m.status,62,1630,740,21,true,purple);
   text('Page '+page,1128,1630,180,20,false,muted,true);
   doc.addImage(canvas.toDataURL('image/jpeg',.96),'JPEG',0,0,595,842);
 }
 function space(h:number){if(y+h>1554){end();start();return true}return false;}
 function pair(a:string,b:string){
   const left=wrap(a,492),right=wrap(b,492);
   for(let i=0;i<Math.max(left.length,right.length);i++){
     space(32);text(left[i]||'',62,y+22,492);text(right[i]||'',614,y+22,492);y+=31;
   }
 }
 function tableHead(){
   rect(62,y,1066,54,purple);
   const names=['#','Service / garment','SAC','Qty','Rate','Amount'];
   names.forEach((name,i)=>text(name,[77,125,550,794,939,1111][i],y+35,[40,409,111,120,136,160][i],20,true,'white',i>2));
   y+=54;
 }
 start();
 text('SUPPLIER',62,y+20,480,20,true,purple);text('BILL TO',614,y+20,480,20,true,purple);y+=39;
 for(let i=0;i<Math.max(m.seller.length,m.buyer.length);i++)pair(m.seller[i]||'',m.buyer[i]||'');
 y+=36;space(144);tableHead();
 m.lines.forEach((r,i)=>{
   const label=wrap(r.label,401),height=30*label.length+28;
   if(space(height))tableHead();
   if(i%2===0)rect(62,y,1066,height,'#f8f7fc');
   text(String(i+1),77,y+36,39,20,false,muted);
   label.forEach((s,j)=>text(s,125,y+36+j*30,401));
   text(r.sac||'—',550,y+36,108,21);
   text(r.qty,794,y+36,120,21,false,ink,true);
   text(r.rate,939,y+36,133,21,false,ink,true);
   text(money(r.value),1111,y+36,156,21,true,ink,true);
   y+=height;rule();
 });
 const paise=Math.round(m.amount*100);
 const spelling='Rupees '+words(Math.floor(paise/100))+(paise%100?' and '+words(paise%100)+' Paise':'')+' Only';
 const spelled=wrap(spelling,480);
 y+=28;space(Math.max(92+spelled.length*31,110+m.totals.length*41));
 text('AMOUNT IN WORDS',62,y+26,460,20,true,purple);
 spelled.forEach((s,i)=>text(s,62,y+68+i*31,480));
 const anchor=y;
 for(const [label,value] of m.totals){
   text(label,614,y+26,295);text(money(value),1111,y+26,194,22,false,ink,true);y+=41;
 }
 rect(596,y,532,64,tint);text('Bill total',614,y+42,240,26,true,purple);text(money(m.amount),1111,y+42,246,26,true,purple,true);
 y=Math.max(y+96,anchor+92+spelled.length*31);
 space(180);rule();y+=25;
 const notes:string[]=[];
 if(m.kind==='regular')notes.push('Tax payable under reverse charge — No');
 if(m.kind==='composition')notes.push('Composition taxable person, not eligible to collect tax on supplies.');
 if(m.kind==='summary')notes.push('Order summary only. This document is not a tax invoice.');
 if(m.cancelled)notes.push('Cancelled order. Do not pay against this document.');
 if(m.terms)notes.push('Terms — '+m.terms);
 for(const note of notes){
   for(const s of wrap(note,1050)){space(34);text(s,62,y+23,1050,21,false,muted);y+=32}
   y+=10;
 }
 if(m.kind!=='summary'){
   space(145);
   text('For '+m.seller[0],1128,y+24,660,22,true,ink,true);
   rect(750,y+94,378,2,'#dedbea');
   text(m.signatory?m.signatory+' · Authorised signatory':'Authorised signatory',1128,y+126,650,20,false,muted,true);
 }
 end();
 await saveDownload(doc.output('blob'),'Everjoy-'+(m.kind==='summary'?'bill':'invoice')+'-'+m.number.replace(/[^a-zA-Z0-9-]/g,'-')+'-'+id+'.pdf');
}
