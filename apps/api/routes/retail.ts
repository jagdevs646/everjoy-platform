import {tablePage,tableParameter} from '../table-page.js';
import {gstNumber,stateCode,saveRetailBill,windowEnd} from '../billing.js';
import { removeFile } from '../file-records.js';
import { tempPassword, tempPasswordExpiry } from './ops.js';
import bcrypt from 'bcryptjs';
import { customerQr, scanCustomerQr, customerIntakeProof, requireCustomerIntakeProof } from '../customer-accounts.js';
import { linkBooking } from '../delivery.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, insertId, logActivity } from '../db.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { handle, HttpError, likeContains, nowIso, parse, round2, zId, zText } from '../util.js';
import { type AuthUser, type AuthedRequest, requireRole } from '../auth.js';
import { has } from '../access.js';
import { zMobile } from './public.js';
import { orderDetail } from '../queries.js';
import { getSettings, listServices, persistQuotedOrder, readyTime, recordPayment } from '../rules.js';
import { checkQuotedAmount, invoiceCards, invoiceItemFor, invoiceItemInput, invoiceTotals, saveInvoice } from '../invoices.js';
import { openRequest, orderForSign, recordSignoff, statementFor } from '../signoff.js';

export const router = Router();
const profileInput = z.object({ name:zText(2,80), mobile:zMobile, address:zText(2,300) });
const itemFields = invoiceItemInput.shape;
const intake = profileInput.extend({
  bookingId:zId.optional(), customerProof:z.string().max(100).optional(),
  paymentAt:z.enum(['BOOKING','PICKUP']).optional(),
  place:stateCode.default(''), buyerGstin:gstNumber.default(''),
  billingName:z.string().trim().max(120).default(''),billingAddress:z.string().trim().max(300).default(''),
  items:z.array(invoiceItemInput).min(1).max(50).optional(), serviceId:zId.optional(),
  weightKg:itemFields.weightKg, clothesCount:itemFields.clothesCount.optional(), garment:itemFields.garment,
  express:z.boolean().default(false), note:z.string().trim().max(200).default(''), tagNo:z.string().max(60).default(''),
  paymentMode:z.enum(['CASH','UPI']), paidNow:z.boolean().optional(), quotedAmount:z.number().finite().nonnegative().optional(), requestId:z.string().min(8).max(64).optional(),
}).transform(input=>({
  ...input,
  // Legacy counter clients omitted both fields when collecting at intake.
  paymentAt:input.paymentAt??(input.paidNow===false?'PICKUP' as const:'BOOKING' as const),
  paidNow:input.paymentAt ? input.paymentAt==='BOOKING' && input.paidNow===true : input.paidNow??true
}));
type Profile = z.output<typeof profileInput>;
type Customer = Profile & { user_id:number; account_type:'CUSTOMER'|'GUEST'; active:number; orders:number };
const customerSql = `SELECT c.user_id,c.mobile,c.address,u.name,u.account_type,CASE WHEN u.account_type='CUSTOMER' THEN 'retail' ELSE 'walk_in' END AS account_tag,u.active,c.email,u.created_at,COALESCE(cs.logins,0) AS logins,cs.last_login,cs.support,
  (SELECT AVG(r.stars) FROM service_ratings r JOIN orders ro ON ro.id=r.order_id WHERE ro.student_id=c.user_id AND ro.deleted_at IS NULL) AS rating,
  (SELECT COUNT(*) FROM orders o WHERE o.student_id=c.user_id AND o.deleted_at IS NULL AND o.status!='CANCELLED') AS orders
  FROM customers c JOIN users u ON u.id=c.user_id LEFT JOIN customer_stats cs ON cs.user_id=c.user_id`;
const findCustomer = (mobile:string) => db.get<Customer>(customerSql+' WHERE c.mobile=?',[mobile]);
const actor = (req:unknown) => (req as AuthedRequest).user.id;

router.use(['/ops/customers','/ops/retail','/ops/walk-in'], requireRole('STAFF','ADMIN'), (_req,_res,next)=>{
  next(currentWorkspace().kind==='RETAIL' ? undefined : new HttpError(403,'Choose the customers workspace. Ask the admin for access if needed.'));
});

router.get('/ops/customers', handle(async (req,res) => {
  const search=parse(z.string().trim().max(100).default(''),req.query.q);
  const account=parse(z.enum(['CUSTOMER','GUEST']).optional(),req.query.account);
  const browse = (req as AuthedRequest).user.role === 'ADMIN' && req.query.browse === '1';
  if (!browse && search.length < 2) { res.json({rows:[]}); return; }
  const pattern=likeContains(search);
  const filter=" WHERE 1=1" + (search ? " AND (LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR c.mobile LIKE ? ESCAPE '\\')" : '')
    + (account ? ' AND u.account_type=?' : '');
  const args = [...(search ? [pattern,pattern] : []), ...(account ? [account] : [])];
  const order = ' ORDER BY ' + (search ? 'CASE WHEN c.mobile=? THEN 0 ELSE 1 END,' : '') + 'u.name,c.user_id';
  const params = search ? [...args, search] : args;
  if (browse && req.query.limit !== undefined) {
    const limit = parse(z.coerce.number().int().min(1).max(1000), req.query.limit);
    const offset = parse(z.coerce.number().int().nonnegative().default(0), req.query.offset);
    const columns=parse(tableParameter,req.query.columns);
    if(columns)return res.json(await tablePage<Customer>(customerSql+filter,args,columns,{
      '0':'LOWER(name)','1':'mobile','2':'address','3':"CASE WHEN account_type='CUSTOMER' THEN 'Registered' ELSE 'Walk-in' END",
      '4':'LOWER(email)','5':'created_at','6':'logins','7':'last_login','8':'orders','9':'rating',
      '10':"CASE WHEN active=1 THEN 'Active' ELSE 'On hold' END",
    },'name,user_id',limit,offset));
    const [rows, count] = await Promise.all([
      db.all<Customer>(customerSql + filter + order + ' LIMIT ? OFFSET ?', [...params,limit,offset]),
      db.get<{total:number}>('SELECT COUNT(*) AS total FROM customers c JOIN users u ON u.id=c.user_id' + filter, args),
    ]);
    res.json({rows, total: Number(count?.total ?? 0)});
    return;
  }
  const rows=await db.all<Customer>(customerSql + filter + order + (browse ? '' : ' LIMIT 30'), params);
  res.json({rows});
}));
router.get('/ops/customers/:id', handle(async (req,res) => {
  const found=await db.get<Customer>(customerSql+' WHERE c.user_id=?',[parse(zId,req.params.id)]);
  if(!found) throw new HttpError(404,'Customer not found.');
  res.json({...found,can_support:(req as AuthedRequest).user.role==='ADMIN' || (await getSettings()).retail_support});
}));

/** Lock the workspace catalog row before looking up a mobile. It exists even when
 * the customer does not, so simultaneous first visits cannot leave orphaned identities. */
async function lockIntake() {
  if (db.dialect==='postgres') await db.run('SELECT id FROM workspaces WHERE id=? FOR NO KEY UPDATE',[workspaceId()]);
}
async function saveCustomer(profile:Profile, operator:AuthUser) {
  const previous=await findCustomer(profile.mobile);
  if(previous) {
    if(previous.account_type==='GUEST' && has(operator,'edit') && (previous.address!==profile.address || previous.name!==profile.name)) {
      await db.run('UPDATE customers SET address=? WHERE workspace_id=? AND user_id=?',[profile.address,workspaceId(),previous.user_id]);
      await db.run('UPDATE users SET name=? WHERE workspace_id=? AND id=?',[profile.name,workspaceId(),previous.user_id]);
      await logActivity(operator.id,'CUSTOMER_UPDATED','customer',previous.user_id);
    }
    return {customer:(await findCustomer(profile.mobile))!,created:false};
  }
  const id=await insertId(`INSERT INTO users(workspace_id,account_type,role,login_id,name,mobile,password_hash,active,created_at)
    VALUES (?,'GUEST','STUDENT',NULL,?,?,'',0,?)`,[workspaceId(),profile.name,profile.mobile,nowIso()]);
  await db.run('INSERT INTO customers(workspace_id,user_id,mobile,address) VALUES (?,?,?,?)',[workspaceId(),id,profile.mobile,profile.address]);
  await logActivity(operator.id,'CUSTOMER_CREATED','customer',id);
  return {customer:(await findCustomer(profile.mobile))!,created:true};
}
router.post('/ops/customers',handle(async(req,res)=>{
  const profile=parse(profileInput,req.body);
  const saved=await db.tx(async()=>{await lockIntake(); return saveCustomer(profile,(req as AuthedRequest).user);});
  res.status(saved.created?201:200).json(saved.customer);
}));

// The previous app lacks address, itemised billing and payment method. Keep its
// endpoint available and explain how to use the new counter without saving partial data.
router.post('/ops/walk-in',handle(async (_req,_res)=>{
  throw new HttpError(426,'Please use the website or update the app for customer intake, address and billing.');
}));

async function retailQuote(input:z.output<typeof intake>, customer?:Customer) {
  if(currentWorkspace().status==='PAUSED') throw new HttpError(409,'This workspace is paused for new orders.');
  if(customer?.account_type==='CUSTOMER' && !customer.active) throw new HttpError(409,'This customer account is switched off.');
  const rawItems=input.items ?? [parse(invoiceItemInput,input)];
  const settings=await getSettings();
  const catalog=await listServices();
  const { tagNos, tag_no, basket_cards } = await invoiceCards(settings, rawItems.map(line => line.tagNo || input.tagNo));
  const items=rawItems.map((line,i)=>({ ...invoiceItemFor(line,catalog), tag_no:tagNos[i] }));
  const clothes_count=items.reduce((n,x)=>n+x.clothes_count,0);
  const weight_kg=round2(items.reduce((n,x)=>n+x.weight_kg,0));
  if(clothes_count>300 || weight_kg>50) throw new HttpError(422,'One order can contain up to 300 pieces or 50 kg.');
  if(input.express && !settings.express_enabled) throw new HttpError(422,'Express service is switched off.');
  const totals=invoiceTotals(items,input.express ? settings.express_fee : 0,settings.gst_rate);
  const first=items[0];
  const service={ id:items.length===1?first.service_id:null, name:[...new Set(items.map(x=>x.service_name))].join(', '),
    unit:items.length===1?first.unit:null, rate:items.length===1?first.rate:null };
  const student={id:customer?.user_id ?? 0, name:customer?.name ?? input.name, mobile:input.mobile, hostel_name:'', room_no:'',
    id_card_no:input.mobile, kind:customer?.account_type==='CUSTOMER'?'CUSTOMER':'WALKIN'};
  return {items,...totals, student, service, clothes_count, weight_kg, tag_no, basket_cards, within_kg:0, extra_kg:0,
    charge_note:items.map(x=>x.service_name+(x.garment?' ('+x.garment+')':'')+' ₹'+x.rate+' × '+(x.unit==='KG'?x.weight_kg:x.clothes_count)).join(', '),
    expected_at:readyTime(settings,input.express), express:input.express, plan:{hosteler:false,label:'Customer price'},
    breakdown:{service:totals.subtotal,extra:0,express:totals.express_fee} };
}

router.post('/ops/retail/orders/:id/payment-window',handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  const {open}=parse(z.object({open:z.boolean()}),req.body);
  const until=open?windowEnd():null;
  await db.tx(async()=>{
    await db.lockRow('orders',id);
    if(open){
      const settings=await getSettings();
      if(!settings.upi_id&&!settings.upi_qr_file)throw new HttpError(409,'Set up UPI in Payments first.');
    }
    const row=await db.get("SELECT payment_at,status FROM orders WHERE id=? AND workspace_id=? AND payment_status='DUE' AND account_tag='retail' AND deleted_at IS NULL",[id,workspaceId()]);
    if(!row||!['RECEIVED','READY'].includes(row.status)||(open && row.status==='RECEIVED' && row.payment_at!=='BOOKING'))
      throw new HttpError(409,'Payment is unavailable at this stage.');
    await db.run('UPDATE orders SET payment_at=?,payment_until=?,intake_mode=? WHERE id=? AND workspace_id=?',[row.status==='READY'?'PICKUP':'BOOKING',until,'UPI',id,workspaceId()]);
    await logActivity(actor(req),open?'UPI_OPENED':'UPI_CLOSED','order',id);
  });
  res.json({until});
}));
router.post('/ops/retail/quote',handle(async (req,res)=>{
  const input=parse(intake,req.body);
  res.json(await retailQuote(input,await findCustomer(input.mobile)));
}));
router.post('/ops/retail/orders',handle(async (req,res)=>{
  const input=parse(intake,req.body);
  const user=(req as AuthedRequest).user;
  const operator=user.id;
  const result=await db.tx(async()=>{
    await lockIntake();
    if(input.requestId) {
      const old=await db.get<{id:number;mobile:string;received_by:number}>('SELECT id,mobile,received_by FROM orders WHERE request_id=?',[input.requestId]);
      if(old) {
        if(old.mobile!==input.mobile || old.received_by!==operator) throw new HttpError(409,'This submission belongs to another order.');
        return {id:old.id,duplicate:true};
      }
    }
    const {customer}=await saveCustomer(input,user);
    if(customer.account_type==='CUSTOMER' && input.bookingId===undefined)
      requireCustomerIntakeProof(customer.user_id,operator,input.customerProof);
    const quote=await retailQuote(input,customer);
    checkQuotedAmount(input.quotedAmount, quote.amount);
    const created=await persistQuotedOrder(operator,quote,input.note||null,input.requestId);
    if(input.bookingId) await linkBooking(input.bookingId,customer.user_id,created.id,operator);
    await saveInvoice(created.id,quote.items,quote);
    await saveRetailBill(created.id,(await getSettings()).billing,customer,input,quote.amount);
    await db.run('UPDATE orders SET intake_mode=? WHERE workspace_id=? AND id=?',[input.paymentMode,workspaceId(),created.id]);
    if(input.paidNow && quote.amount > 0) await recordPayment(operator,created.id,input.paymentMode,'');
    const o=await orderForSign(created.id);
    if(customer.account_type==='GUEST') {
      const at=nowIso();
      await recordSignoff({o,kind:'DROPOFF',proof:{method:'COUNTER'},staffId:operator,at,statement:statementFor('DROPOFF',o,at),origin:{ip:req.ip,userAgent:req.get('user-agent')}});
    } else if((await getSettings()).sign_dropoff) await openRequest(o,'DROPOFF',operator);
    return created;
  });
  res.status(result.duplicate?200:201).json(await orderDetail(result.id));
}));

router.use('/me/retail',requireRole('STUDENT'),(req,_res,next)=>{
  if(currentWorkspace().kind!=='RETAIL'||(req as AuthedRequest).user.account_type!=='CUSTOMER')
    return next(new HttpError(403,'Registered customers only.'));
  next();
});
router.get('/me/retail/qr',handle(async(req,res)=>res.set('Cache-Control','no-store').json({code:customerQr(actor(req))})));
router.post('/ops/retail/scan',handle(async(req,res)=>{
  const id=scanCustomerQr(parse(zText(1,200),req.body.code));
  const c=await db.get<Customer>(customerSql+" WHERE c.user_id=? AND u.account_type='CUSTOMER'",[id]);
  if(!c?.active) throw new HttpError(409,'Account unavailable or on hold.');
  res.set('Cache-Control','no-store').json({...c,customerProof:customerIntakeProof(id,actor(req))});
}));
router.get('/me/retail/unrated',handle(async(req,res)=>{
  const order=req.query.order===undefined?undefined:parse(zId,req.query.order);
  const rows=await db.all(`SELECT o.id,o.order_no,o.service_name FROM orders o LEFT JOIN service_ratings r ON r.order_id=o.id
    WHERE o.student_id=? AND o.status='DELIVERED' AND o.deleted_at IS NULL AND r.id IS NULL AND (?=0 OR o.id=?) ORDER BY o.id DESC LIMIT 1`,[actor(req),order??0,order??0]);
  res.json({rows});
}));
router.post('/me/retail/rate',handle(async(req,res)=>{
  const {id,stars}=parse(z.object({id:zId,stars:z.number().int().min(1).max(5)}),req.body);
  const result=await db.run(`INSERT INTO service_ratings(workspace_id,order_id,stars,created_at)
    SELECT ?,id,?,? FROM orders WHERE id=? AND student_id=? AND status='DELIVERED' AND deleted_at IS NULL
    ON CONFLICT(order_id) DO NOTHING`,[workspaceId(),stars,nowIso(),id,actor(req)]);
  if(!result.changes) throw new HttpError(409,'Only your completed, unrated orders can be rated.');
  res.json({ok:true});
}));

router.get('/ops/retail/support',requireRole('ADMIN'),handle(async(_req,res)=>{
  res.json({rows:await db.all(customerSql+' WHERE cs.support IS NOT NULL ORDER BY cs.id LIMIT 100')});
}));
router.post('/ops/customers/:id/support',handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  const {action,note}=parse(z.object({action:z.enum(['REQUEST','RESOLVE','HOLD','RESTORE','RESET','DELETE']),note:zText(0,250).default('')}),req.body);
  const admin=(req as AuthedRequest).user.role==='ADMIN';
  const result=await db.tx(async()=>{
    await db.lockRow('users',id);
    await db.lockRow('workspaces',workspaceId());
    if(!admin && action!=='REQUEST' && (['DELETE','RESOLVE'].includes(action)||!(await getSettings()).retail_support))
      throw new HttpError(403,'Ask the office for help with this account.');
    const c=await db.get<{photo:string|null;active:number}>(`SELECT u.photo,u.active FROM users u JOIN customers c ON c.user_id=u.id
      WHERE u.id=? AND u.account_type='CUSTOMER'`,[id]);
    if(!c) throw new HttpError(404,'Customer not found.');
    const wid=workspaceId();
    const key=[wid,id];
    let password:string|undefined;
    if(action==='REQUEST'){
      if(note.length<3) throw new HttpError(400,'Describe the help needed.');
      const created=await db.run(`INSERT INTO customer_stats(workspace_id,user_id,support) VALUES(?,?,?)
        ON CONFLICT(workspace_id,user_id) DO UPDATE SET support=excluded.support WHERE customer_stats.support IS NULL`,
        [...key,(req as AuthedRequest).user.name+' · '+note]);
      if(!created.changes) throw new HttpError(409,'A request is already open.');
    } else if(action==='RESOLVE'){
      await db.run('UPDATE customer_stats SET support=NULL WHERE workspace_id=? AND user_id=?',key);
    } else if(action==='DELETE'){
      if(await db.get("SELECT id FROM orders WHERE student_id=? AND deleted_at IS NULL AND status!='CANCELLED' AND (status!='DELIVERED' OR payment_status='DUE')",[id])
        || await db.get("SELECT id FROM home_bookings WHERE user_id=? AND state IN ('REQUESTED','ACCEPTED')",[id])
        || await db.get("SELECT id FROM complaints WHERE student_id=? AND status!='RESOLVED'",[id]))
        throw new HttpError(409,'Finish open orders, payments, complaints and pickups before deleting.');
      await db.run('DELETE FROM push_devices WHERE user_id=?',[id]);
      await db.run('DELETE FROM order_messages WHERE workspace_id=? AND order_id IN (SELECT id FROM orders WHERE workspace_id=? AND student_id=?)',[workspaceId(),workspaceId(),id]);
      for(const table of ['customers','customer_stats','login_challenges','notifications','delivery_addresses','delivery_access','home_bookings'])
        await db.run(`DELETE FROM ${table} WHERE workspace_id=? AND user_id=?`,key);
      if(c.photo) await removeFile(c.photo);
      await db.run('UPDATE orders SET mobile=NULL WHERE workspace_id=? AND student_id=?',key);
      await db.run(`UPDATE users SET active=0,login_id=NULL,name='Deleted customer',mobile=NULL,photo=NULL,password_hash='',
        token_version=token_version+1 WHERE workspace_id=? AND id=?`,key);
    } else if(action==='RESET'){
      if(!c.active) throw new HttpError(409,'Restore this account first.');
      password=tempPassword();
      await db.run(`UPDATE users SET password_hash=?,password_expires_at=?,must_change_password=1,token_version=token_version+1
        WHERE workspace_id=? AND id=?`,[await bcrypt.hash(password,10),tempPasswordExpiry(),...key]);
    } else {
      await db.run('UPDATE users SET active=?,token_version=token_version+1 WHERE workspace_id=? AND id=?',[Number(action==='RESTORE'),...key]);
    }
    await logActivity(actor(req),'CUSTOMER_'+action,'customer',id);
    return {ok:true,password};
  });
  res.json(result);
}));
