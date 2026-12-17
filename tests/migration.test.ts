import assert from 'node:assert/strict';
import { inWorkspace, type Workspace } from '../apps/api/workspace-context.js';
import { correctOrder, deliverOrder } from '../apps/api/rules.js';
import { orderDetail } from '../apps/api/queries.js';
import { migrateWorkspaces } from '../apps/api/workspace-migration.js';
import { migrateInvoices } from '../apps/api/invoice-migration.js';
import { orderForSign, recordSignoff, verifySignoff } from '../apps/api/signoff.js';
import { afterAll, it } from 'vitest';
import { db, migrate, insertId, migrateLegacySchema } from '../apps/api/db.js';

afterAll(() => db.close());
it('migrates an existing campus and walk-in order history exactly once', async () => {
  await db.open();
  await migrateLegacySchema();
  const hostel = await insertId('INSERT INTO hostels(name) VALUES (?)',['Demo campus']);
  const users: number[] = [];
  for (const [login,kind,claimable] of [['DEMO1','HOSTELER',0],['DEMO2','HOSTELER',1],['WALKIN-9876500000','WALKIN',0]] as const) {
    const id = await insertId("INSERT INTO users(role, login_id, name, password_hash, created_at) VALUES ('STUDENT',?,?,?,?)",[login,login,'fixture-hash','2026-10-01']);
    users.push(id);
    if(kind==='WALKIN') await db.run('UPDATE users SET mobile=? WHERE id=?',['9876500000',id]);
    await db.run("INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,kind,claimable,claim_hash) VALUES (?,?,?,?,'ACTIVE',?,?,?)",[id,login,hostel,'1',kind,claimable,claimable?'fixture-code-hash':null]);
  }
  const staff = await insertId("INSERT INTO users(role,login_id,name,password_hash,created_at) VALUES ('STAFF','COUNTER','Counter','staff-hash','2026-10-01')", []);
  await db.tx(async () => {
    for(let i=0;i<350;i++){
      const no='EJ-'+(1001+i);
      await db.run("INSERT INTO orders(order_no,order_key,student_id,hostel_name,room_no,weight_kg,clothes_count,qr_token,received_by,received_at,expected_at,updated_at,day_key,month_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",[no,no.replace('-',''),users[i%3],'Demo campus','1',3,5,'fixture-qr-'+i,staff,'2026-10-02','2026-10-04','2026-10-02','2026-10-02','2026-10']);
    }
  });
  await db.run("INSERT INTO activity(actor_id,action,entity,entity_id,created_at) VALUES (?,'STUDENT_CLAIMED','student','DEMO1','2026-10-01')",[users[0]]);
  const snapshot = () => db.all('SELECT id,order_no,order_key,student_id,qr_token,received_by,status,amount,received_at FROM orders ORDER BY id');
  const appendOrderActivity = (action: string, ref: string | number, detail: string) =>
    insertId("INSERT INTO activity(actor_id,action,entity,entity_id,detail,created_at) VALUES (?,?,'order',?,?,'2026-10-02')",
      [staff,action,String(ref),detail]);
  const activityWorkspace = async (id: number) =>
    (await db.get('SELECT workspace_id FROM activity WHERE id=?', [id]))?.workspace_id;
  const firstGuestOrder = (await db.get<{id:number;order_no:string}>('SELECT id,order_no FROM orders WHERE student_id=? ORDER BY id LIMIT 1', [users[2]]))!;
  await db.run("UPDATE orders SET order_no=?,order_key=? WHERE order_no='EJ-1001'", [String(firstGuestOrder.id),String(firstGuestOrder.id)]);
  const campusAudit = await appendOrderActivity('ORDER_CREATED', firstGuestOrder.id, 'Campus order details');
  const guestAudit = await appendOrderActivity('ORDER_CREATED', firstGuestOrder.order_no, 'Walk-in order details');
  const idAudit = await appendOrderActivity('EXCEPTION_FOLLOW_UP_UPDATED', firstGuestOrder.id, 'Walk-in follow-up');
  const unknownAudit = await appendOrderActivity('UNKNOWN_ACTION', firstGuestOrder.order_no, 'Unverified reference');
  const before = await snapshot();
  await migrateWorkspaces();
  assert.deepEqual(await snapshot(), before);
  assert.equal(await activityWorkspace(campusAudit), 1);
  assert.equal(await activityWorkspace(guestAudit), 2);
  assert.equal(await activityWorkspace(idAudit), 2);
  assert.equal(await activityWorkspace(unknownAudit), 1);
  const duplicate = await insertId(`INSERT INTO users(role,login_id,name,mobile,password_hash,created_at)
    VALUES ('STUDENT','WALKIN-9876500000','Interim guest','9876500000','guest-hash','2026-10-02')`, []);
  await db.run(`INSERT INTO students(user_id,id_card_no,hostel_id,room_no,status,kind)
    VALUES (?,'WALKIN-9876500000',?,'-','ACTIVE','WALKIN')`, [duplicate,hostel]);
  const interim = await insertId(`INSERT INTO orders(order_no,order_key,student_id,hostel_name,room_no,mobile,weight_kg,clothes_count,amount,payment_status,
    qr_token,received_by,received_at,expected_at,updated_at,day_key,month_key,rate,unit,service_name)
    VALUES ('EJ-9000','EJ9000',?,'Walk-in customers','-','9876500000',1,4,30,'DUE','interim-qr',?,'2026-10-02','2026-10-04',
    '2026-10-02','2026-10-02','2026-10',30,'KG','Wash & fold')`, [duplicate,staff]);
  const interimOrder = {
    id:interim, student_id:duplicate, order_no:'EJ-9000', status:'RECEIVED', clothes_count:4, weight_kg:1, service_name:'Wash & fold',
    tag_no:null, dropoff_ack:null, pickup_ack:null, student_name:'Interim guest', id_card_no:'WALKIN-9876500000',
  };
  const proofId = await recordSignoff({ o:interimOrder, kind:'DROPOFF', proof:{method:'COUNTER'}, staffId:staff, at:'2026-10-02', statement:'Interim counter receipt' });
  await db.run("UPDATE orders SET order_no=?,order_key=? WHERE order_no='EJ-1002'", [String(interim),String(interim)]);
  const interimCampusAudit = await appendOrderActivity('PAYMENT_RECORDED', interim, 'Campus payment details');
  const beforeInvoices = await snapshot();
  await migrateInvoices();
  assert.equal(await activityWorkspace(interimCampusAudit), 1);
  assert.equal((await db.get("SELECT workspace_id FROM activity WHERE action='DROPOFF_SIGNED' AND entity_id='EJ-9000'"))?.workspace_id, 2);

  // Simulate ownership already persisted by the previous migrations.
  await db.run('UPDATE activity SET workspace_id=2 WHERE id IN (?,?)', [campusAudit,interimCampusAudit]);
  await migrate();
  assert.equal(await activityWorkspace(campusAudit), 1);
  assert.equal(await activityWorkspace(interimCampusAudit), 1);
  assert.equal(await activityWorkspace(guestAudit), 2);
  assert.equal(await activityWorkspace(idAudit), 2);
  const after = await snapshot();
  assert.deepEqual(after.slice(0,before.length),beforeInvoices.slice(0,before.length));
  assert.equal(after.at(-1)?.student_id,users[2]);
  assert.equal(after.at(-1)?.qr_token,'interim-qr');
  assert.equal(await verifySignoff(proofId),true);
  const guest = await db.get('SELECT * FROM customers WHERE user_id=?',[users[2]]);
  assert.equal(guest?.mobile,'9876500000');
  assert.equal(guest?.workspace_id,2);
  assert.equal((await db.get('SELECT login_id FROM users WHERE id=?',[users[2]]))?.login_id,null);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM orders WHERE workspace_id=2'))?.n,117);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM orders WHERE workspace_id=1'))?.n,234);
  assert.equal((await db.get('SELECT claim_hash FROM students WHERE user_id=?',[users[1]]))?.claim_hash,'fixture-code-hash');
  assert.equal((await db.get('SELECT password_hash FROM users WHERE id=?',[users[0]]))?.password_hash,'fixture-hash');
  assert.deepEqual(await db.all('SELECT workspace_id FROM staff_workspaces WHERE user_id=?',[staff]),[{workspace_id:1}]);
  const retail = await db.get<Workspace>("SELECT * FROM workspaces WHERE kind='RETAIL'");
  await inWorkspace(retail!, async () => {
    assert.deepEqual(await db.all('SELECT id FROM activity WHERE id IN (?,?)', [campusAudit,interimCampusAudit]), []);
    const interimDetail = await orderForSign(interim);
    assert.equal(interimDetail.id_card_no, null);
    await correctOrder(staff,interim,2,4,'Reweighed at counter');
    assert.equal((await orderDetail(interim)).amount,60);
    const order = await db.get<{id:number}>('SELECT id FROM orders ORDER BY id LIMIT 1');
    const detail = await orderDetail(order!.id);
    assert.equal(detail.received_by_name, 'Counter');
    await deliverOrder(staff, order!.id, 5, '', { method: 'COUNTER' });
    assert.equal((await orderDetail(order!.id)).status, 'DELIVERED');
  });
});
