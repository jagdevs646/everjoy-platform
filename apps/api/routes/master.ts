import multer from 'multer';
import { readServiceImport, serviceTemplate } from '../service-import.js';
import { XLSX_TYPE } from '../sheets.js';
import {Router} from 'express';
import {z} from 'zod';
import {has} from '../access.js';
import {requireRole,type AuthedRequest} from '../auth.js';
import {db,insertId,logActivity} from '../db.js';
import {photoUpload,savePhoto} from '../files.js';
import {readFileRecord,removeFile,storeFile} from '../file-records.js';
import {getSettings,listServices,saveSettings,serviceSchema} from '../rules.js';
import {handle,HttpError,nowIso,parse,zId} from '../util.js';
import {inWorkspace,outsideWorkspace} from '../workspace-context.js';
import {visibleWorkspaces} from '../workspaces.js';

export const master=Router();
master.use('/admin/master',requireRole('ADMIN'));
const targets=z.array(zId).min(1,'Choose at least one workspace.').max(500).refine(ids=>new Set(ids).size===ids.length);
const denied=()=>new HttpError(403,'You cannot change this workspace.');
async function locations(req:AuthedRequest,ids?:number[]){
  const allowed=await outsideWorkspace(()=>visibleWorkspaces(req.user));
  if(!ids) return allowed;
  const selected=allowed.filter(w=>ids.includes(w.id));
  if(selected.length!==ids.length) throw denied();
  // Lock in stable order so overlapping assignments serialize.
  for(const w of selected) await db.lockRow('workspaces',w.id);
  return selected;
}
master.get('/admin/master/:kind',handle(async(req,res)=>{
  const kind=parse(z.enum(['services','payments']),req.params.kind);
  const places=await locations(req as AuthedRequest);
  const rows=await Promise.all(places.map(place=>inWorkspace(place,async()=>{
    if(kind==='services') return {place,services:await listServices(true)};
    const {gst_rate,pay_before_pickup,upi_id,upi_name,upi_qr_file}=await getSettings();
    return {place,payment:{gst_rate,pay_before_pickup,upi_id,upi_name,hasQr:!!upi_qr_file}};
  })));
  res.json({rows});
}));

// Keep the local service IDs referenced by orders. Only explicitly removed assignments
// are archived, so editing a subset doesn't affect other locations.
master.delete('/admin/master/services',handle(async(req,res)=>{
  const actor=req as AuthedRequest;
  const {assignments}=parse(z.object({assignments:z.array(z.object({workspace:zId,service:zId})).min(1).max(500)}),req.body);
  await outsideWorkspace(()=>db.tx(async()=>{
    for(const w of await locations(actor,assignments.map(a=>a.workspace))) await inWorkspace(w,async()=>{
      const id=assignments.find(a=>a.workspace===w.id)!.service;
      const old=await db.get<{name:string}>('SELECT name FROM services WHERE workspace_id=? AND id=? AND deleted_at IS NULL',[w.id,id]);
      if(!old) throw new HttpError(409,'The service changed. Refresh and retry.');
      await archiveService(actor.user.id,w,id,old.name);
    });
  }));
  res.json({ok:true});
}));

async function archiveService(actor:number,w:{id:number;name:string},id:number,name:string){
  if(!await db.get('SELECT id FROM services WHERE workspace_id=? AND id<>? AND active=1 AND deleted_at IS NULL',[w.id,id]))
    throw new HttpError(400,'Keep an active service in '+w.name+'.');
  await db.run('UPDATE services SET active=0,deleted_at=? WHERE workspace_id=? AND id=?',[nowIso(),w.id,id]);
  await logActivity(actor,'SERVICE_DELETED','service',id,name);
}

function serviceValues(service: z.output<typeof serviceSchema>) {
  return [service.name, service.unit, service.rate, service.hosteler_rate, Number(service.uses_allowance), Number(service.active),
    service.sort, JSON.stringify(service.garment_rates)];
}

function insertService(workspace: number, service: z.output<typeof serviceSchema>) {
  return insertId('INSERT INTO services(workspace_id,name,unit,rate,hosteler_rate,uses_allowance,active,sort,garment_rates,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [workspace, ...serviceValues(service), nowIso()]);
}

const serviceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0, fieldNameSize: 32, fieldNestingDepth: 0, parts: 2 },
  fileFilter: (_req, file, cb) => /\.(xlsx|csv)$/i.test(file.originalname)
    ? cb(null, true)
    : cb(new HttpError(400, 'Choose an Excel (.xlsx) or CSV file.')),
});

master.get('/admin/master/services/template', handle(async (req, res) => {
  const file = await serviceTemplate(await locations(req as AuthedRequest));
  res.type(XLSX_TYPE).attachment('everjoy-services-template.xlsx').send(file);
}));

master.post('/admin/master/services/import/:mode', (req, _res, next) => {
  const user = (req as AuthedRequest).user;
  next(has(user,'create') && has(user,'edit') ? undefined : denied());
}, serviceUpload.single('file'), handle(async (req, res) => {
  const mode = parse(z.enum(['preview','save']), req.params.mode);
  if (!req.file) throw new HttpError(400, 'Choose the completed template.');
  const actor = req as AuthedRequest;
  const result = await readServiceImport(req.file.buffer, /\.csv$/i.test(req.file.originalname));
  const prepare = async () => {
    const allowed = await locations(actor);
    const byCode = new Map(allowed.map(place => [place.code.toUpperCase(),place]));
    const ids = [...new Set(result.rows.flatMap(row => {
      const place = byCode.get(row.workspace);
      return place ? [place.id] : [];
    }))];
    const places = mode === 'save' ? await locations(actor, ids) : allowed.filter(place => ids.includes(place.id));
    const existing = new Map(await Promise.all(places.map(place => inWorkspace(place, async () =>
      [place.id, new Set((await listServices(true)).map(service => service.name.toLowerCase()))] as const))));
    const collected = [];
    const seen = new Set<string>();
    for (const row of result.rows) {
      const place = byCode.get(row.workspace);
      const name = row.service.name.toLowerCase();
      const key = row.workspace + ':' + name;
      let message = '';
      if (!place || !existing.has(place.id)) message = 'Choose a workspace you can manage.';
      else if (row.service.uses_allowance && place.kind !== 'CAMPUS') message = 'Free kg only applies at campus workspaces.';
      else if (seen.has(key)) message = 'This service appears more than once for this workspace.';
      else if (existing.get(place.id)?.has(name)) message = 'A service with this name already exists at this workspace.';
      seen.add(key);
      if (message || !place) result.errors.push({row:row.row,message});
      else collected.push({ ...row, place });
    }
    result.errors.sort((a,b) => a.row-b.row);
    if (mode === 'save' && result.errors.length) {
      throw new HttpError(400, 'Correct the spreadsheet rows before importing.', { errors:result.errors });
    }
    if (mode === 'save') for (const row of collected) await inWorkspace(row.place, async () => {
      const id = await insertService(row.place.id,row.service);
      await logActivity(actor.user.id,'SERVICE_ADDED','service',id,row.service.name);
    });
    return {
      total:collected.length, errors:result.errors,
      preview:collected.slice(0,10).map(({ row, workspace, service }) => ({
        row, workspace, name:service.name, rate:service.rate, unit:service.unit,
      })),
    };
  };
  const outcome = await outsideWorkspace(() => mode === 'save' ? db.tx(prepare) : prepare());
  res.status(mode === 'save' ? 201 : 200).json(outcome);
}));

master.put('/admin/master/services',handle(async(req,res)=>{
  const user=(req as AuthedRequest).user;
  const b=parse(z.object({workspaces:z.array(zId).max(500),remove:z.array(zId).default([]),previous:z.string().trim().min(2).optional(),
    service:serviceSchema,replace:z.boolean().default(false)}),req.body);
  const ids=[...b.workspaces,...b.remove];
  if(!ids.length || new Set(ids).size!==ids.length || (b.remove.length && !b.previous)) throw new HttpError(400,'Check workspace selection.');
  if(b.remove.length && !has(user,'delete')) throw denied();
  await outsideWorkspace(()=>db.tx(async()=>{
    for(const w of await locations(req as AuthedRequest,ids)) await inWorkspace(w,async()=>{
      const s=b.service;
      const old=await db.get<{id:number;active:number}>('SELECT id,active FROM services WHERE lower(name)=lower(?) AND deleted_at IS NULL',[b.previous??s.name]);
      const removing=b.remove.includes(w.id);
      if(removing && !old) throw new HttpError(409,'The service changed. Refresh and retry.');
      if(old && !b.previous && !b.replace) throw new HttpError(409,'A service with this name already exists in '+w.name+'. Edit it instead.');
      if(removing) return archiveService(user.id,w,old!.id,b.previous!);
      if(old?.active && !s.active && !await db.get('SELECT id FROM services WHERE id<>? AND active=1 AND deleted_at IS NULL',[old.id]))
        throw new HttpError(400,'Keep an active service in '+w.name+'.');
      const values=serviceValues(s);
      if(!old && !has(user,'create')) throw denied();
      if(await db.get('SELECT id FROM services WHERE lower(name)=lower(?) AND id<>? AND deleted_at IS NULL',[s.name,old?.id??0]))
        throw new HttpError(409,'Another service already uses that name in '+w.name+'.');
      const id=old?.id??await insertService(w.id,s);
      if(old) await db.run('UPDATE services SET name=?,unit=?,rate=?,hosteler_rate=?,uses_allowance=?,active=?,sort=?,garment_rates=? WHERE workspace_id=? AND id=?',[...values,w.id,id]);
      await logActivity(user.id,old?'SERVICE_UPDATED':'SERVICE_ADDED','service',id,s.name+' · ₹'+s.rate+'/'+s.unit);
    });
  }));
  res.json({ok:true});
}));

master.put('/admin/master/payments',photoUpload.single('qr'),handle(async(req,res)=>{
  let input=req.body;
  if(typeof input?.settings==='string'){
    try{input=JSON.parse(input.settings);}catch{throw new HttpError(400,'Invalid payment settings.');}
  }
  const {workspaces,source,qr,...payment}=parse(z.object({workspaces:targets,source:zId.optional(),
    qr:z.enum(['keep','remove','copy','upload']),gst_rate:z.number().min(0).max(100),pay_before_pickup:z.boolean(),
    upi_id:z.string().trim().max(80),upi_name:z.string().trim().max(80)}),input);
  const actor=req as AuthedRequest;
  await outsideWorkspace(()=>db.tx(async()=>{
    const places=await locations(actor,Array.from(new Set([...workspaces,...(source?[source]:[])])));
    const from=places.find(w=>w.id===source);
    const image=qr==='copy' && from?await inWorkspace(from,async()=>{
      const current=await getSettings();
      if(current.upi_id!==payment.upi_id) throw new HttpError(400,'Upload a new QR when changing the UPI ID.');
      return readFileRecord(current.upi_qr_file);
    }):null;
    if(qr==='copy' && !image || qr==='upload' && !req.file) throw new HttpError(400,'Choose a payment QR.');
    for(const w of places.filter(w=>workspaces.includes(w.id))) await inWorkspace(w,async()=>{
      const before=await getSettings();
      if(qr==='keep' && before.upi_qr_file && before.upi_id!==payment.upi_id)
        throw new HttpError(400,'Replace or remove the existing QR when changing the UPI ID for '+w.name+'.');
      const next=qr==='keep'?before.upi_qr_file:qr==='remove'?'':image?
        await storeFile(image.mime,image.mime==='image/png'?'.png':image.mime==='image/webp'?'.webp':'.jpg',Buffer.from(image.data)):await savePhoto(req.file!);
      await saveSettings(actor.user.id,{...payment,upi_qr_file:next});
      if(before.upi_qr_file && next!==before.upi_qr_file) await removeFile(before.upi_qr_file);
    });
  }));
  res.json({ok:true});
}));

// Delete only the saved payment method. Tax, collection policy and ledger entries survive.
master.delete('/admin/master/payments/:id',handle(async(req,res)=>{
  const actor=req as AuthedRequest;
  const id=parse(z.coerce.number().int().positive(),req.params.id);
  await outsideWorkspace(()=>db.tx(async()=>{
    const [place]=await locations(actor,[id]);
    await inWorkspace(place,async()=>{
      const {upi_qr_file}=await getSettings();
      await saveSettings(actor.user.id,{upi_id:'',upi_name:'',upi_qr_file:''});
      if(upi_qr_file) await removeFile(upi_qr_file);
    });
  }));
  res.json({ok:true});
}));
