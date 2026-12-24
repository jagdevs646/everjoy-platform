import {pickupOptions} from '../pickup-schedule.js';
import {withinHours,hoursLabel,nextOpening} from '../../../packages/shared/store-hours.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, insertId, logActivity, notify } from '../db.js';
import { checkIntakeLocation } from '../workspaces.js';
import { currentWorkspace, workspaceId } from '../workspace-context.js';
import { handle, HttpError, nowIso, parse, zId, zText, dayKey, addDays, localDateTimeIso } from '../util.js';
import { type AuthedRequest, requireRole } from '../auth.js';
import { has } from '../access.js';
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
const fields = 'b.*,o.status AS order_status,o.order_no,u.name,u.mobile';
function storeHours(settings:Settings){
  if(currentWorkspace().kind!=='RETAIL') return;
  const {store_open,store_close,store_days}=settings;
  const s={store_open,store_close,store_days};
  const now=new Date();
  const time=now.toLocaleTimeString('en-GB',{timeZone:currentWorkspace().timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const today=dayKey(now);
  const open=withinHours(s,today,time);
  const next=open?undefined:nextOpening(s,today,time);
  return {...s,open,timezone:currentWorkspace().timezone,next,
    opensAt:next?localDateTimeIso(next.date,next.time):undefined};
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
  const rows=await db.all(`SELECT ${fields} ${active} AND b.user_id=? ORDER BY b.id DESC`,[user]);
  res.json({addresses,rows,...days(),hours:storeHours(settings)});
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
  res.set('Cache-Control','no-store').json(await pickupOptions(settings.pickup_schedule,storeHours(settings),address));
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
    if(hours && !hours.open) throw new HttpError(409,'Bookings are closed. Counter hours: '+hoursLabel(hours));
    const a=await db.get<Address>('SELECT * FROM delivery_addresses WHERE user_id=? AND id=?',[user,input.addressId]);
    if(!a) throw missing();
    const options=await pickupOptions(settings.pickup_schedule,hours,a);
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
  const result=await db.run("UPDATE home_bookings SET assigned_to=? WHERE workspace_id=? AND id=? AND state IN ('REQUESTED','ACCEPTED','LINKED','DISPATCHED')",[driver,workspaceId(),id]);
  if(!result.changes) throw new HttpError(404,'No active booking found.');
  await logActivity(actor(req).id,'DRIVER_ASSIGNED','booking',id,String(driver));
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
  const where=active+mine(req)+(filter==='FREE'?' AND b.assigned_to IS NULL':filter==='OUT'?" AND b.state='DISPATCHED'":'');
  const rows=await db.all(`SELECT b.assigned_to,(SELECT name FROM users WHERE id=b.assigned_to) AS assigned_name,${fields} ${where} ORDER BY b.pickup_day,b.pickup_time,b.id LIMIT 30 OFFSET ?`,[offset]);
  const count=await db.get(`SELECT COUNT(*) AS n ${where}`);
  res.json({rows,total:Number(count?.n)});
}));

// A disabled workspace can still complete or cancel outstanding trips.
router.post(['/me/delivery/bookings/:id','/ops/delivery/:id'],handle(async(req,res)=>{
  const id=parse(zId,req.params.id);
  const user=actor(req);
  const own=user.role==='STUDENT';
  const {action}=parse(z.object({action:z.enum(['ACCEPT','CANCEL','DISPATCH'])}),req.body);
  if(own && action!=='CANCEL') throw new HttpError(403,'Staff only.');
  await db.tx(async()=>{
    if(own) await allowed(req);
    const b=await db.get<{user_id:number;order_id:number|null}>('SELECT user_id,order_id FROM home_bookings WHERE id=?',[id]);
    if(!b || (own && b.user_id!==user.id)) throw new HttpError(404,'Booking not found.');
    const next={ACCEPT:'ACCEPTED',CANCEL:'CANCELLED',DISPATCH:'DISPATCHED'}[action];
    const condition={ACCEPT:"state='REQUESTED'",CANCEL:"state IN ('REQUESTED','ACCEPTED')",DISPATCH:"state='LINKED'"}[action];
    if(action==='DISPATCH'){
      if(!b.order_id) throw new HttpError(409,'No order received.');
      await db.lockRow('orders',b.order_id);
      if(!await db.get("SELECT id FROM orders WHERE id=? AND status='READY' AND deleted_at IS NULL",[b.order_id]))
        throw new HttpError(409,'Laundry must be ready first.');
    }
    const result=await db.run(`UPDATE home_bookings SET state=? WHERE workspace_id=? AND id=? AND user_id=? AND ${condition}${user.employee?.role_name==='DELIVERY_STAFF'?' AND assigned_to='+Number(user.id):''}`,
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
