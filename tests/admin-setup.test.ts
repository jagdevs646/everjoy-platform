import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db } from '../apps/api/db.js';
import { signInAdmin, signInStaff } from './sign-in.js';

const app = await createApp({demo:true});
const admin = request.agent(app);
const headers = {'x-ej':'1','x-ej-workspace':'1'};
const master = '/api/admin/master/services';
const roles = '/api/admin/staff/roles';
beforeAll(async () => { await signInAdmin(admin); });
afterAll(() => db.close());

it('downloads list validation and imports Excel and CSV after full validation', async () => {
  const xlsx = await admin.get(master+'/template').set(headers).buffer(true).parse((response, done) => {
    const chunks: Buffer[] = [];
    response.on('data', chunk => chunks.push(Buffer.from(chunk)));
    response.on('end', () => done(null, Buffer.concat(chunks)));
    response.on('error', done);
  }).expect(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(xlsx.body);
  const sheet = book.getWorksheet('Services')!;
  const location = String(book.getWorksheet('Workspaces')!.getCell('A2').value);
  expect(sheet.getCell('A2').dataValidation.formulae).toEqual(['ServiceWorkspaceCodes']);
  expect(sheet.getCell('C501').dataValidation.formulae).toEqual(['"KG,PIECE"']);
  expect(sheet.getCell('F2').dataValidation.formulae).toEqual(['"Yes,No"']);
  sheet.getRow(2).values = [location,'Curtain pressing','PIECE',120,90,'Yes','No',20,'Long curtain=150'];
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const upload = (mode:string, data:Buffer, name:string) => admin.post(master+'/import/'+mode)
    .set(headers).attach('file',data,name);
  const preview = await upload('preview',bytes,'services.xlsx').expect(200);
  expect(preview.body).toMatchObject({total:1,errors:[],preview:[{name:'Curtain pressing',rate:120}]});
  expect(await db.get("SELECT id FROM services WHERE name='Curtain pressing'")).toBeUndefined();
  await upload('save',bytes,'services.xlsx').expect(201);
  const saved = await db.get<{garment_rates:string}>("SELECT garment_rates FROM services WHERE name='Curtain pressing'");
  expect(JSON.parse(saved!.garment_rates)).toEqual([{name:'Long curtain',rate:150}]);
  const csvHeader = 'Workspace code,Name,Unit,Normal price\n';
  const invalid = Buffer.from(csvHeader+location+',Curtain pressing,PIECE,120\n'+location+',Laundry bags,PIECE,60\n');
  const rejected = await upload('save',invalid,'services.csv').expect(400);
  expect(rejected.body.details.errors).toMatchObject([{row:2,message:expect.stringContaining('already exists')}]);
  expect(await db.get("SELECT id FROM services WHERE name='Laundry bags'")).toBeUndefined();
  const valid = Buffer.from(csvHeader+location+',Laundry bags,PIECE,60\n');
  await upload('save',valid,'services.csv').expect(201);
});

it('assigns reusable custom roles and revokes sessions when permissions change', async () => {
  const staff = request.agent(app);
  const login = await signInStaff(staff,'STAFF1');
  const id = login.body.user.id;
  const draft = { name:'Counter supervisor', base_role:'STORE_STAFF', permissions:['view','orders','counter'] };
  await staff.post(roles).set(headers).send(draft).expect(403);
  const created = await admin.post(roles).set(headers).send(draft).expect(201);
  const roleId = created.body.id;
  const access = '/api/admin/staff/'+id+'/access';
  await admin.put(access).set(headers).send({workspaces:[1],custom_role_id:roleId,permissions:['billing']}).expect(200);
  const assigned = await signInStaff(staff,'STAFF1');
  expect(assigned.body.user.employee).toMatchObject({
    role_name:'STORE_STAFF', custom_role_name:draft.name, permissions:draft.permissions,
  });
  await admin.delete(roles+'/'+roleId).set(headers).expect(409);
  await admin.put(roles+'/'+roleId).set(headers).send({name:draft.name,permissions:['view','counter']}).expect(200);
  expect((await staff.get('/api/auth/me').expect(200)).body.user).toBeNull();
  expect((await signInStaff(staff,'STAFF1')).body.user.employee.permissions).toEqual(['view','counter']);
  await admin.put(access).set(headers).send({workspaces:[1],role_name:'STORE_STAFF',custom_role_id:null}).expect(200);
  await admin.delete(roles+'/'+roleId).set(headers).expect(200);
});
