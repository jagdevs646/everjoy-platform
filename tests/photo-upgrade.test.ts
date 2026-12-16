import {afterAll,expect,it} from 'vitest';
import {createApp} from '../apps/api/app.js';
import {db,migrate} from '../apps/api/db.js';

await createApp({demo:true});
afterAll(()=>db.close());

it('only asks imported students without previous laundry to verify after an upgrade',async()=>{
  // Reproduce the previous schema in this test's isolated database.
  for(const col of ['photo_review','photo_reason','photo_reviewed_at','photo_reviewed_by'])
    await db.run('ALTER TABLE students DROP COLUMN '+col);
  await db.run("DELETE FROM schema_versions WHERE name='campus-photo-review-v1'");
  const previous=await db.get<{student_id:number}>("SELECT student_id FROM orders WHERE status!='CANCELLED' AND deleted_at IS NULL AND student_id IN (SELECT user_id FROM students WHERE kind='HOSTELER') LIMIT 1");
  const first=await db.get<{user_id:number}>("SELECT user_id FROM students WHERE kind='HOSTELER' AND user_id NOT IN (SELECT student_id FROM orders WHERE student_id IS NOT NULL) LIMIT 1");
  expect(previous).toBeDefined();
  expect(first).toBeDefined();
  await db.run('UPDATE students SET claimed_at=? WHERE user_id IN (?,?)',[new Date().toISOString(),first!.user_id,previous!.student_id]);
  await migrate();
  const status=async(id:number)=>(await db.get('SELECT photo_review FROM students WHERE user_id=?',[id]))?.photo_review;
  expect(await status(first!.user_id)).toBe('PENDING');
  expect(await status(previous!.student_id)).toBeNull();
  await db.run("UPDATE students SET photo_review='APPROVED' WHERE user_id=?",[first!.user_id]);
  await migrate();
  expect(await status(first!.user_id)).toBe('APPROVED');
});
