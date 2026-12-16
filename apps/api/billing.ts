import {z} from 'zod';
import {db,nextCounter} from './db.js';
import {dayKey,HttpError,nowIso} from './util.js';
import {currentWorkspace,workspaceId} from './workspace-context.js';
import {blankBilling,states,type BillingProfile,type BillSnapshot} from '../../packages/shared/billing.js';

const field=(max:number)=>z.string().trim().max(max);
export const stateCode=field(2).refine(s=>!s||Object.hasOwn(states,s),'Choose a valid state');
export const gstNumber=field(15).toUpperCase().refine(s=>{
 if(!s)return true;
 if(!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[A-Z0-9]$/.test(s)||!states[s.slice(0,2)])return false;
 const digits='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
 let sum=0;
 for(let i=0;i<14;i++){const n=digits.indexOf(s[i])*(1+i%2);sum+=Math.floor(n/36)+n%36;}
 return digits[(36-sum%36)%36]===s[14];
},'Check the GSTIN and its check digit');
const sac=field(6).regex(/^(99\d{4})?$/,'Enter a six-digit service code beginning with 99');
export const billingSchema=z.object({
 kind:z.enum(['summary','regular','unregistered','exempt','composition']),legal:field(120),address:field(300),state:stateCode,pin:field(6).regex(/^([1-9]\d{5})?$/),
 gstin:gstNumber,pan:field(10).toUpperCase().regex(/^([A-Z]{5}\d{4}[A-Z])?$/),cin:field(21).toUpperCase().regex(/^([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})?$/),
 contact:field(100),sac,codes:z.record(z.string().regex(/^\d+$/),sac),signatory:field(80),terms:field(500)
}).superRefine((p,c)=>{
 const issue=(message:string)=>c.addIssue({code:'custom',message});
 if(p.kind==='summary')return;
 if(!p.legal||!p.address||!p.pin||!p.state)issue('Enter the legal name, registered address, state and PIN');
 if(p.kind==='unregistered'){if(p.gstin)issue('Remove GSTIN for an unregistered business');return;}
 if(!p.gstin||!p.sac)issue('Enter the GSTIN and default SAC');
 if(p.gstin.slice(0,2)!==p.state)issue('GSTIN must match the registered state');
 if(p.pan&&p.pan!==p.gstin.slice(2,12))issue('PAN does not match GSTIN');
});

export async function saveRetailBill(id:number,profile:BillingProfile,customer:{name:string;address:string},input:{
 paymentAt:'BOOKING'|'PICKUP';paymentMode:string;paidNow:boolean;place:string;buyerGstin:string;billingName:string;billingAddress:string
},amount:number){
 const row=await db.get('SELECT day_key FROM orders WHERE id=?',[id]);
 const date=String(row?.day_key||dayKey());
 const year=Number(date.slice(0,4))-(date.slice(5,7)<'04'?1:0);
 const serial=await nextCounter('retail-bill-'+year,1);
 const number='E'+workspaceId().toString(36).toUpperCase()+'/'+String(year).slice(-2)+'/'+String(serial).padStart(6,'0');
 if(number.length>16)throw new HttpError(409,'Invoice series exhausted');
 const booking=await db.get('SELECT address FROM home_bookings WHERE order_id=?',[id]);
 const place=input.place||input.buyerGstin.slice(0,2)||profile.state;
 if(input.buyerGstin && (input.buyerGstin.slice(0,2)!==place||!input.billingName||!input.billingAddress))
   throw new HttpError(400,'Provide the registered buyer name, address and matching supply state.');
 if(profile.kind==='composition' && place!==profile.state)throw new HttpError(400,'Review interstate billing for this composition supplier.');
 const bill:BillSnapshot={profile:profile.kind==='summary'?blankBilling:profile,number,date,store:currentWorkspace().name,buyer:input.billingName||customer.name,
   address:input.billingAddress||customer.address,delivery:booking?.address||'',place,buyerGstin:input.buyerGstin};
 const open=input.paymentAt==='BOOKING' && input.paymentMode==='UPI' && !input.paidNow && amount>0;
 await db.run('UPDATE orders SET bill_snapshot=?,payment_at=?,payment_until=? WHERE workspace_id=? AND id=?',
  [JSON.stringify(bill),input.paymentAt,open?windowEnd():null,workspaceId(),id]);
}
export const windowEnd=()=>new Date(Date.now()+600000).toISOString();
export const paymentEligible=`payment_status='DUE' AND deleted_at IS NULL AND payment_until>? AND
 ((payment_at='BOOKING' AND status='RECEIVED') OR (payment_at='PICKUP' AND status='READY'))`;
export async function checkWindow(user:{id:number;account_type?:string|null},order:unknown){
 if(user.account_type!=='CUSTOMER')return;
 if(!Number.isSafeInteger(Number(order))||!await db.get('SELECT id FROM orders WHERE workspace_id=? AND student_id=? AND id=? AND '+paymentEligible,[workspaceId(),user.id,Number(order),nowIso()]))
  throw new HttpError(403,'Ask staff to open payment for this order.');
}
