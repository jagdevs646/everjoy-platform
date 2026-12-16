export const states:Record<string,string>={
 '01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh','05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh',
 '10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur','15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal',
 '20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat','26':'Dadra and Nagar Haveli and Daman and Diu','27':'Maharashtra','29':'Karnataka',
 '30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh'
};
export type BillingProfile={
 kind:'summary'|'regular'|'unregistered'|'composition'|'exempt';
 legal:string;address:string;state:string;pin:string;gstin:string;pan:string;cin:string;
 contact:string;sac:string;codes:Record<string,string>;signatory:string;terms:string
};
export const blankBilling:BillingProfile={kind:'summary',legal:'',address:'',state:'',pin:'',gstin:'',pan:'',cin:'',contact:'',sac:'',codes:{},signatory:'',terms:''};
export type BillSnapshot={profile:BillingProfile;number:string;date:string;buyer:string;address:string;delivery:string;place:string;store:string;buyerGstin:string};
export function taxes(total:number,rate:number,b?:BillSnapshot):[string,number][]{
 if(!total&&!rate) return [];
 if(!b?.profile.state||!b.place) return [['GST '+rate+'%',total]];
 if(b.place!==b.profile.state) return [['IGST '+rate+'%',total]];
 const first=Math.floor(Math.round(total*100)/2);
 const local=['04','26','31','35','38'].includes(b.place)?'UTGST':'SGST';
 return [['CGST '+rate/2+'%',first/100],[local+' '+rate/2+'%',(Math.round(total*100)-first)/100]];
}
