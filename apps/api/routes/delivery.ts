import {confirmCode} from '../signoff.js';
import {timingSafeEqual} from 'node:crypto';
import {attachSlips,type Slip} from '../slips.js';
import {counterAvailability} from '../counter-hours.js';
import {pickupOptions} from '../pickup-schedule.js';
import {hoursLabel} from '../../../packages/shared/store-hours.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, insertId, logActivity, notify } from '../db.js';
import { checkIntakeLocation } from '../workspaces.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { awaitingSql, handle, HttpError, nowIso, parse, zId, zText, dayKey, addDays, localDateTimeIso } from '../util.js';
import { type AuthUser, type AuthedRequest, requireRole,limited,slipKey } from '../auth.js';
import { has, readEmployee } from '../access.js';
import { getSettings, listServices, type Settings } from '../rules.js';
import { customerAccess, deliveryAllowed } from '../delivery.js';

export const deliveryRouter = Router();
const router = deliveryRouter;
const actor = (req: unknown) => (req as AuthedRequest).user;
const addressInput = z.object({
  label:zText(1,30), house:zText(1,100), locality:zText(2,100), city:zText(2,60),
  postcode:z.string().trim().regex(/^[1-9]\d{5}$/, 'Enter a six-digit PIN code.'),
  landmark:zText(0,100).default(''), preferred:z.boolean().default(false),
  lat:z.number().min(-85.05113).max(85.05113).nullish(), lng:z.number().min(-180).max(180).nullish(),
}).refine(a => (a.lat == null) === (a.lng == null), 'Choose a valid pin.');
type Address = z.output<typeof addressInput> & {id:number};
const book = (user:number) => db.all<Address>('SELECT * FROM delivery_addresses WHERE user_id=? ORDER BY preferred DESC,id',[user]);
const missing = () => new HttpError(404,'Address not found.');
const days = () => ({today:dayKey(),lastDay:addDays(dayKey(),14)});
const active = `FROM home_bookings b JOIN users u ON u.id=b.user_id LEFT JOIN orders o ON o.id=b.order_id
  WHERE b.state!='CANCELLED' AND (b.order_id IS NULL OR (o.status IN ('RECEIVED','WASHING','READY') AND o.deleted_at IS NULL))`;
const readyOrder=(alias:string)=>`(${alias}.status='READY' OR (${alias}.status IN ('RECEIVED','WASHING') AND EXISTS
  (SELECT 1 FROM invoice_items i WHERE i.order_id=${alias}.id AND i.slip_status='READY')))`;
const fields = `b.*,o.basket_cards,CASE WHEN ${readyOrder('o')} THEN 'READY' ELSE o.status END AS order_status,o.order_no,u.name,u.mobile`;

async function tripSlips(rows:{order_id?:number|null;basket_cards?:string|null;slips?:Slip[]}[]){
  const orders=rows.map(row=>({id:row.order_id,basket_cards:row.basket_cards,slips:undefined as Slip[]|undefined}));
  await attachSlips(orders);
  orders.forEach((order,i)=>{if(order.slips)rows[i].slips=order.slips;});
}
const pendingPickup = "state IN ('REQUESTED','ACCEPTED')";
const hasDelivery = `EXISTS (SELECT 1 FROM home_bookings trip JOIN orders ready ON ready.id=trip.order_id
  WHERE trip.pickup_booking_id=b.id AND trip.state='DISPATCHED' AND ${readyOrder('ready')} AND ready.deleted_at IS NULL)`;
const combinedOrders = `FROM home_bookings p JOIN orders o ON o.student_id=p.user_id AND o.workspace_id=p.workspace_id
  LEFT JOIN home_bookings carry ON carry.order_id=o.id`;
const eligibleDelivery = `p.${pendingPickup} AND p.pickup_collected_at IS NULL AND ${readyOrder('o')}
  AND o.deleted_at IS NULL AND NOT ${awaitingSql('o.')} AND o.received_at<=p.created_at
  AND (carry.id IS NULL OR (carry.state='LINKED' AND carry.address=p.address
    AND (carry.assigned_to IS NULL OR carry.assigned_to=p.assigned_to)))`;
type ReadyDelivery = {
  basket_cards?:string;slips?:Slip[];pickup_id:number; order_id:number; order_no:string; service_name:string|null; baskets:string|null;
  paired:0|1; status:string; payment_status:string; amount:number;
};
type PickupTrip = {
  id:number; state:string; assigned_to:number|null; user_id:number; order_id:number|null;
  pickup_booking_id:number|null; pickup_collected_at:string|null; address:string; lat:number|null; lng:number|null;
  pickup_day:string; pickup_time:string; pickup_end:string|null; pickup_within:number|null;
  service_id:number; service_name:string;
};

// A home collection predates the invoice. Its proof is valid only for this booking and driver.
const collectionKey=(b:Pick<PickupTrip,'id'|'user_id'|'assigned_to'>)=>
  slipKey(`collection:${workspaceId()}:${b.id}:${b.user_id}:${b.assigned_to}`);

async function driverCanCollectPayment(driver:number) {
  const employee = await readEmployee(driver);
  return employee?.status==='ACTIVE' && employee.permissions.includes('billing');
}

async function addDelivery(pickup:PickupTrip, orderId:number, user:AuthUser) {
  if(pickup.state!=='ACCEPTED' || !pickup.assigned_to || pickup.pickup_collected_at)
    throw new HttpError(409,'Confirm the pickup and assign a driver before adding a delivery.');
  const order = await db.get<{order_no:string; service_id:number|null; service_name:string|null; payment_status:string; delivery_id:number|null}>(
    `SELECT o.order_no,o.service_id,o.service_name,o.payment_status,carry.id AS delivery_id
     ${combinedOrders} WHERE p.id=? AND o.id=? AND ${eligibleDelivery}`,[pickup.id,orderId]);
  if(!order) throw new HttpError(409,'This order is no longer available to deliver with this pickup.');
  if(order.payment_status==='DUE' && !await driverCanCollectPayment(pickup.assigned_to))
    throw new HttpError(409,'Settle the balance at the counter before adding this delivery.');
  const schedule = [pickup.assigned_to,pickup.id,pickup.pickup_day,pickup.pickup_time,pickup.pickup_end,pickup.pickup_within];
  if(order.delivery_id){
    const result = await db.run(`UPDATE home_bookings SET state='DISPATCHED',assigned_to=?,pickup_booking_id=?,
      pickup_day=?,pickup_time=?,pickup_end=?,pickup_within=?
      WHERE workspace_id=? AND id=? AND state='LINKED' AND (assigned_to IS NULL OR assigned_to=?)`,
      [...schedule,workspaceId(),order.delivery_id,pickup.assigned_to]);
    if(!result.changes) throw new HttpError(409,'This delivery has changed. Please refresh.');
  } else {
    await db.run(`INSERT INTO home_bookings(workspace_id,user_id,address,lat,lng,instructions,service_id,service_name,
      state,order_id,created_at,assigned_to,pickup_booking_id,pickup_day,pickup_time,pickup_end,pickup_within)
      VALUES(?,?,?,?,?,'',?,?,'DISPATCHED',?,?,?,?,?,?,?,?)`,
      [workspaceId(),pickup.user_id,pickup.address,pickup.lat,pickup.lng,order.service_id??pickup.service_id,
        order.service_name??pickup.service_name,orderId,nowIso(),...schedule]);
  }
  await logActivity(user.id,'DELIVERY_ADDED_TO_PICKUP','home_booking',pickup.id,order.order_no);
  await notify(pickup.user_id, order.order_no+' is out for delivery',
    'We’ll bring your finished laundry when we collect your new pickup. Have your digital slip ready.',orderId);
}
function storeHours(settings:Settings){
  const availability=counterAvailability(settings);
  if(!availability.scheduled&&!availability.override)return;
  const {store_open,store_close,store_days}=settings;
  return {...availability,store_open,store_close,store_days};
}
async function allowed(req:unknown) {
  const settings=await getSettings();
  if (!await deliveryAllowed(actor(req),settings)) throw new HttpError(403,'Home service is unavailable.');
  return settings;
}
router.use('/me/delivery',requireRole('STUDENT'));
router.get('/me/delivery',handle(async(req,res)=>{
  const settings=await allowed(req);
  const user=actor(req).id;
  const addresses=await book(user);
  const rows=await db.all<PickupTrip>(`SELECT ${fields} ${active} AND b.user_id=? ORDER BY b.id DESC`,[user]);
  await tripSlips(rows);
  res.json({addresses,rows:rows.map(b=>settings.sign_dropoff && b.state==='ACCEPTED' && b.assigned_to && !b.pickup_collected_at
    ? {...b,collection_key:collectionKey(b)} : b),...days(),hours:storeHours(settings)});
}));

router.post('/me/delivery/addresses',handle(async(req,res)=>{
  const user=actor(req).id;
  const a=parse(addressInput,req.body);
  const id=parse(zId.optional(),req.body.id);
  const saved=await db.tx(async()=>{
    await db.lockRow('users',user);
    await allowed(req);
    const addresses=await book(user);
    const before=addresses.find(x=>x.id===id);
    if(id && !before) throw missing();
    if(!id && addresses.length>=10) throw new HttpError(409,'You can save up to 10 addresses.');
    const preferred=a.preferred || !addresses.length || !!before?.preferred;
    if(preferred) await db.run('UPDATE delivery_addresses SET preferred=0 WHERE workspace_id=? AND user_id=?',[workspaceId(),user]);
    const values=[a.label,a.house,a.locality,a.city,a.postcode,a.landmark,a.lat??null,a.lng??null,Number(preferred),workspaceId(),user];
    if(id){
      await db.run(`UPDATE delivery_addresses SET label=?,house=?,locality=?,city=?,postcode=?,landmark=?,lat=?,lng=?,preferred=?
        WHERE workspace_id=? AND user_id=? AND id=?`,[...values,id]);
      return id;
    }
    return insertId(`INSERT INTO delivery_addresses(label,house,locality,city,postcode,landmark,lat,lng,preferred,workspace_id,user_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,values);
  });
  res.json({id:saved});
}));
router.delete('/me/delivery/addresses/:id',handle(async(req,res)=>{
  const user=actor(req).id;
  await db.tx(async()=>{
    await db.lockRow('users',user);
    await allowed(req);
    if(!(await db.run('DELETE FROM delivery_addresses WHERE workspace_id=? AND user_id=? AND id=?',
      [workspaceId(),user,parse(zId,req.params.id)])).changes) throw missing();
    const [first]=await book(user);
    if(first && !first.preferred) await db.run('UPDATE delivery_addresses SET preferred=1 WHERE workspace_id=? AND user_id=? AND id=?',[workspaceId(),user,first.id]);
  });
  res.json({ok:true});
}));

router.get('/me/delivery/options',handle(async(req,res)=>{
  const settings=await allowed(req);
  const address=await db.get<Address>('SELECT * FROM delivery_addresses WHERE user_id=? AND id=?',[actor(req).id,parse(zId,req.query.addressId)]);
  if(!address) throw missing();
  const hours=storeHours(settings);
  res.set('Cache-Control','no-store').json(await pickupOptions(settings.pickup_schedule,hours?.scheduled?hours:undefined,address));
}));

router.post('/me/delivery/bookings',handle(async(req,res)=>{
  const input=parse(z.object({addressId:zId,serviceId:zId,day:z.iso.date().optional(),time:z.iso.time({precision:-1}).optional(),
    end:z.iso.time({precision:-1}).optional(),within:z.number().int().optional(),
    instructions:zText(0,200).default('')}),req.body);
  const user=actor(req).id;
  const id=await db.tx(async()=>{
    await db.lockRow('users',user);
    await db.lockRow('workspaces',workspaceId());
    await checkIntakeLocation();
    const settings=await allowed(req);
    const hours=storeHours(settings);
    if(hours && !hours.open) throw new HttpError(409,hours.override?.state==='CLOSED'?'Bookings are closed until the counter reopens.':'Bookings are closed. Counter hours: '+hoursLabel(hours));
    const a=await db.get<Address>('SELECT * FROM delivery_addresses WHERE user_id=? AND id=?',[user,input.addressId]);
    if(!a) throw missing();
    const options=await pickupOptions(settings.pickup_schedule,hours?.scheduled?hours:undefined,a);
    const date=options.within?options.days[0]:options.days.find(d=>d.day===input.day);
    const slot=options.within?date?.slots[0]:date?.slots.find(s=>s.start===input.time && s.end===input.end);
    if(!date || !slot || input.within!==options.within || (options.within && (input.day || input.time || input.end)) ||
       localDateTimeIso(date.day,slot.start)<=nowIso())
      throw new HttpError(422,options.message || 'Pickup time unavailable. Review the latest pickup options.');
    const service=(await listServices()).find(s=>s.id===input.serviceId);
    if(!service) throw new HttpError(422,'Please select an available service.');
    if(await db.get("SELECT id FROM home_bookings WHERE user_id=? AND state IN ('REQUESTED','ACCEPTED')",[user]))
      throw new HttpError(409,'You already have a pickup scheduled.');
    // Keep this trip's destination intact even if the saved address is changed later.
    const address=[a.house,a.locality,a.city,a.postcode,a.landmark].filter(Boolean).join(', ');
    const id=await insertId(`INSERT INTO home_bookings(workspace_id,user_id,address,lat,lng,pickup_day,pickup_time,pickup_end,pickup_within,
      instructions,service_id,service_name,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'REQUESTED',?)`,
      [workspaceId(),user,address,a.lat,a.lng,date.day,slot.start,slot.end??null,options.within??null,input.instructions,service.id,service.name,nowIso()]);
    await logActivity(user,'PICKUP_REQUESTED','home_booking',id);
    return id;
  });
  res.status(201).json({id});
}));

router.use('/ops/delivery',requireRole('STAFF','ADMIN'));
const drivers = `SELECT u.id,u.name FROM users u JOIN employee_access e ON e.user_id=u.id
  WHERE u.active=1 AND e.status='ACTIVE' AND e.role_name='DELIVERY_STAFF' AND u.id IN
  (SELECT user_id FROM staff_workspaces WHERE workspace_id=?)`;
router.get('/ops/delivery/drivers',handle(async(req,res)=>{
  res.json({rows:await db.all(drivers,[workspaceId()])});
}));
router.put('/ops/delivery/:id/assign',handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  const driver=parse(zId.nullable(),req.body.user_id);
  if(driver && !await db.get(drivers+' AND u.id=?',[workspaceId(),driver])) throw new HttpError(400,'Choose an active driver at this location.');
  await db.tx(async()=>{
    await db.lockRow('home_bookings',id);
    const trip=await db.get<PickupTrip>("SELECT * FROM home_bookings WHERE id=? AND state!='CANCELLED'",[id]);
    if(!trip) throw new HttpError(404,'No active booking found.');
    if(driver===trip.assigned_to) return;
    if(await db.get(`SELECT b.id FROM home_bookings b WHERE b.id=? AND
      ((b.${pendingPickup} AND ${hasDelivery}) OR b.pickup_booking_id IN
        (SELECT id FROM home_bookings WHERE ${pendingPickup}))`,[id]))
      throw new HttpError(409,'Finish the attached delivery before changing the driver for this trip.');
    await db.run('UPDATE home_bookings SET assigned_to=? WHERE workspace_id=? AND id=?',[driver,workspaceId(),id]);
    await logActivity(actor(req).id,'DRIVER_ASSIGNED','booking',id,String(driver));
  });
  res.json({ok:true});
}));
const mine=(req:unknown)=>actor(req).employee?.role_name==='DELIVERY_STAFF'?' AND b.assigned_to='+Number(actor(req).id):'';
router.get('/ops/delivery/summary',handle(async(req,res)=>{
  const counts=await db.get(`SELECT COUNT(*) AS total,MAX(b.id) AS latest FROM home_bookings b
    WHERE b.state='REQUESTED'${mine(req)}`);
  res.json({pending:Number(counts?.total),latest:Number(counts?.latest),enabled:(await getSettings()).home_delivery ||
    !!await db.get(`SELECT b.id ${active} LIMIT 1`)});
}));
router.get('/ops/delivery',handle(async(req,res)=>{
  const offset=parse(z.coerce.number().int().nonnegative().default(0),req.query.offset);
  const filter=parse(z.enum(['ALL','FREE','OUT']).default('ALL'),req.query.filter);
  const grouped = ` AND NOT EXISTS (SELECT 1 FROM home_bookings p WHERE p.id=b.pickup_booking_id AND p.${pendingPickup})`;
  const where=active+mine(req)+grouped+
    (filter==='FREE'?' AND b.assigned_to IS NULL':filter==='OUT'?` AND (b.state='DISPATCHED' OR (b.${pendingPickup} AND ${hasDelivery}))`:'');
  const rows=await db.all<PickupTrip>(`SELECT (SELECT name FROM users WHERE id=b.assigned_to) AS assigned_name,${fields}
    ${where} ORDER BY b.pickup_day,b.pickup_time,b.id LIMIT 30 OFFSET ?`,[offset]);
  const count=await db.get(`SELECT COUNT(*) AS n ${where}`);
  const pickupIds=rows.filter(b=>b.state==='REQUESTED'||b.state==='ACCEPTED').map(b=>b.id);
  const deliveries=pickupIds.length ? await db.all<ReadyDelivery>(`SELECT p.id AS pickup_id,o.id AS order_id,o.order_no,
    o.service_name,o.basket_cards,COALESCE(o.basket_cards,o.tag_no) AS baskets,
    CASE WHEN o.status='DELIVERED' THEN o.status ELSE 'READY' END AS status,o.payment_status,o.amount,
    CASE WHEN carry.pickup_booking_id=p.id THEN 1 ELSE 0 END AS paired
    ${combinedOrders} WHERE p.id IN (${pickupIds.map(()=>'?').join(',')})
    AND ((${eligibleDelivery}) OR (carry.pickup_booking_id=p.id AND (${readyOrder('o')} OR o.status='DELIVERED') AND o.deleted_at IS NULL))
    ORDER BY o.received_at,o.id`,pickupIds) : [];
  await tripSlips([...rows,...deliveries]);
  for(const d of deliveries)if(d.slips && d.status==='READY'){
    const ready=d.slips.filter(s=>s.status==='READY');
    d.baskets=ready.map(s=>s.tag).join(', ');
    d.service_name=ready.map(s=>s.services).join(', ');
  }
  const dueDrivers=[...new Set(rows.filter(row=>row.assigned_to && deliveries.some(d=>d.pickup_id===row.id && d.payment_status==='DUE'))
    .map(row=>row.assigned_to!))];
  const canCollect=new Set((await Promise.all(dueDrivers.map(async id=>await driverCanCollectPayment(id)?id:null))).filter(Boolean));
  res.json({
    require_collection_code:(await getSettings()).sign_dropoff,
    rows:rows.map(row=>({...row,can_collect_payment:canCollect.has(row.assigned_to),
      same_trip_deliveries:deliveries.filter(d=>d.pickup_id===row.id)})),
    total:Number(count?.n),
  });
}));

// A disabled workspace can still complete or cancel outstanding trips.
router.post(['/me/delivery/bookings/:id','/ops/delivery/:id'],handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  const user=actor(req);
  const own=user.role==='STUDENT';
  const {action,orderId,code}=parse(z.object({
    code:z.string().regex(/^\d{6}$/).optional(),
    action:z.enum(['ACCEPT','CANCEL','DISPATCH','COLLECT','ADD_DELIVERY']),orderId:zId.optional(),
  }),req.body);
  if(own && action!=='CANCEL') throw new HttpError(403,'Staff only.');
  await db.tx(async()=>{
    if(own) await allowed(req);
    const before=await db.get<PickupTrip>('SELECT * FROM home_bookings WHERE id=?',[id]);
    const deliveryStaff=user.employee?.role_name==='DELIVERY_STAFF';
    const canAct=(b:PickupTrip|undefined):b is PickupTrip=>!!b && (!own || b.user_id===user.id) &&
      (!deliveryStaff || b.assigned_to===user.id);
    if(!canAct(before)) throw new HttpError(404,'Booking not found.');
    const lockedOrder=action==='ADD_DELIVERY'?parse(zId,orderId):action==='DISPATCH'?before.order_id:null;
    if(lockedOrder) await db.lockRow('orders',lockedOrder);
    await db.lockRow('home_bookings',id);
    const b=await db.get<PickupTrip>('SELECT * FROM home_bookings WHERE id=?',[id]);
    if(!canAct(b)) throw new HttpError(404,'Booking not found.');
    if(action==='ADD_DELIVERY') return addDelivery(b,lockedOrder!,user);
    if(action==='COLLECT'){
      if(b.state!=='ACCEPTED' || !b.assigned_to) throw new HttpError(409,'Confirm and assign this pickup first.');
      if(!b.pickup_collected_at){
        if((await getSettings()).sign_dropoff){
          if(!code)throw new HttpError(409,'Ask for the pickup code in Pickups & deliveries.');
          if(limited('collection:'+workspaceId()+':'+id,6,60000))throw new HttpError(429,'Too many attempts. Wait one minute.');
          const step=Math.floor(Date.now()/30000);
          const key=collectionKey(b);
          if(![step,step-1].some(t=>timingSafeEqual(Buffer.from(confirmCode(key,id,'DROPOFF',t)),Buffer.from(code))))
            throw new HttpError(409,'Check the pickup code and try again.');
        }
        await db.run('UPDATE home_bookings SET pickup_collected_at=? WHERE workspace_id=? AND id=?',[nowIso(),workspaceId(),id]);
        await logActivity(user.id,'PICKUP_COLLECTED','home_booking',id);
      }
      return;
    }
    const next={ACCEPT:'ACCEPTED',CANCEL:'CANCELLED',DISPATCH:'DISPATCHED'}[action];
    const condition={ACCEPT:"state='REQUESTED'",CANCEL:`${pendingPickup} AND pickup_collected_at IS NULL`,DISPATCH:"state='LINKED'"}[action];
    if(action==='DISPATCH'){
      if(!b.order_id || b.order_id!==lockedOrder) throw new HttpError(409,'No order received. Please refresh.');
      if(!await db.get(`SELECT id FROM orders o WHERE id=? AND ${readyOrder('o')} AND deleted_at IS NULL`,[b.order_id]))
        throw new HttpError(409,'Laundry must be ready first.');
    }
    const result=await db.run(`UPDATE home_bookings SET state=? WHERE workspace_id=? AND id=? AND user_id=? AND ${condition}`,
      [next,workspaceId(),id,b.user_id]);
    if(!result.changes) throw new HttpError(409,'This booking has changed. Please refresh.');
    await logActivity(user.id,'BOOKING_'+next,'home_booking',id);
    if(!own) await notify(b.user_id,{ACCEPT:'Pickup confirmed',CANCEL:'Pickup cancelled',DISPATCH:'Out for delivery'}[action],
      {ACCEPT:'We’ll collect your laundry at the requested address.',CANCEL:'Your home pickup was cancelled. Contact the laundry for details.',DISPATCH:'Have your digital slip ready when your laundry arrives.'}[action],b.order_id);
  });
  res.json({ok:true});
}));

router.use('/admin/delivery-access',requireRole('ADMIN'));
router.route('/admin/delivery-access/:id').all(handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  if(currentWorkspace().kind!=='RETAIL' || !await db.get("SELECT id FROM users WHERE id=? AND account_type='CUSTOMER'",[id]))
    throw new HttpError(404,'Registered customer not found.');
  if(req.method==='PUT'){
    if(!has(actor(req),'delivery')) throw new HttpError(403,'You do not have permission to do this.');
    const {allowed}=parse(z.object({allowed:z.boolean()}),req.body);
    await db.tx(async()=>{
      await db.lockRow('workspaces',workspaceId());
      await db.run(`INSERT INTO delivery_access(workspace_id,user_id,allowed) VALUES(?,?,?)
        ON CONFLICT(workspace_id,user_id) DO UPDATE SET allowed=excluded.allowed`,[workspaceId(),id,Number(allowed)]);
      await logActivity(actor(req).id,'DELIVERY_ACCESS','customer',id,allowed?'Allowed':'Blocked');
    });
  } else if(req.method!=='GET') throw new HttpError(405,'Method not allowed.');
  const s=await getSettings();
  res.json({allowed:await customerAccess(id,s.delivery_selected_only),enabled:s.home_delivery});
}));
