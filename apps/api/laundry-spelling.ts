import { db } from './db.js';

export async function correctLaundrySpelling() {
  const version = 'laundry-display-name-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?',[version])) return;
    const names = await db.all<{id:number;workspace_id:number;name:string;deleted_at:string|null}>(
      "SELECT id,workspace_id,name,deleted_at FROM services WHERE lower(name) LIKE '%lawndry%' ORDER BY id");
    for (const service of names) {
      const name = service.name.replace(/lawndry/gi,'Laundry');
      const conflict = !service.deleted_at && await db.get('SELECT id FROM services WHERE workspace_id=? AND LOWER(name)=LOWER(?) AND deleted_at IS NULL AND id!=?',
        [service.workspace_id,name,service.id]);
      if (!conflict) await db.run('UPDATE services SET name=? WHERE id=?',[name,service.id]);
    }
    // Historic invoice values and evidence are preserved. Only the service label is corrected.
    const snapshot = db.dialect === 'postgres'
      ? "regexp_replace(service_name,'lawndry','Laundry','gi')"
      : "replace(replace(replace(service_name,'Lawndry','Laundry'),'lawndry','Laundry'),'LAWNDRY','Laundry')";
    await db.run(`UPDATE invoice_items SET service_name=${snapshot} WHERE lower(service_name) LIKE '%lawndry%'`);
    await db.run('UPDATE workspace_settings SET value=? WHERE key=? AND value=?',
      [JSON.stringify('Everjoy Laundry'),'upi_name',JSON.stringify('Everjoy Lawndry')]);
    await db.run('INSERT INTO schema_versions(name) VALUES (?)',[version]);
  });
}
