import type { AuthUser } from './auth.js';
import { has } from './access.js';
import { db } from './db.js';
import { needsStaffReply } from './order-chat.js';
import { nowIso } from './util.js';
import { inWorkspace, outsideWorkspace } from './workspace-context.js';
import { visibleWorkspaces } from './workspaces.js';

type Counts = { received:number; washing:number; ready:number; late:number; messages:number };
type Rollup = Counts & { office_id:number|null };
const empty = ():Counts => ({received:0,washing:0,ready:0,late:0,messages:0});

export async function staffDashboard(user:AuthUser) {
  const workspaces = await outsideWorkspace(() => visibleWorkspaces(user));
  const now = nowIso();
  return Promise.all(workspaces.map(place => inWorkspace(place, async () => {
    const canChat = has(user,'people') && user.employee?.role_name!=='LAUNDRY_STAFF';
    const [groups, offices] = await Promise.all([
      db.all<Rollup>(`SELECT o.laundry_office_id AS office_id,
        SUM(CASE WHEN COALESCE(s.stage,o.status)='RECEIVED' THEN 1 ELSE 0 END) AS received,
        SUM(CASE WHEN COALESCE(s.stage,o.status)='WASHING' THEN 1 ELSE 0 END) AS washing,
        SUM(CASE WHEN COALESCE(s.stage,o.status)='READY' THEN 1 ELSE 0 END) AS ready,
        SUM(CASE WHEN COALESCE(s.stage,o.status) IN ('RECEIVED','WASHING') AND o.expected_at < ? THEN 1 ELSE 0 END) AS late,
        ${canChat ? `COUNT(DISTINCT CASE WHEN ${needsStaffReply} THEN o.id END)` : '0'} AS messages
        FROM orders o LEFT JOIN (
          SELECT i.order_id,COALESCE(i.tag_no,parent.tag_no),MAX(i.slip_status) AS stage
          FROM invoice_items i JOIN orders parent ON parent.id=i.order_id
          WHERE parent.basket_cards IS NOT NULL AND parent.status IN ('RECEIVED','WASHING','READY')
          GROUP BY i.order_id,COALESCE(i.tag_no,parent.tag_no)
        ) s ON s.order_id=o.id WHERE o.workspace_id=? AND o.deleted_at IS NULL AND o.status IN ('RECEIVED','WASHING','READY')
        GROUP BY o.laundry_office_id`,[now,place.id]),
      db.all<{id:number;name:string;location:string}>('SELECT id,name,location FROM laundry_offices WHERE workspace_id=? ORDER BY lower(name),id',[place.id]),
    ]);
    const totals = empty();
    const byOffice = new Map<number,Counts>();
    for (const group of groups) {
      const counts = empty();
      for(const key of Object.keys(counts) as (keyof Counts)[]) {
        counts[key] = Number(group[key]);
        totals[key] += counts[key];
      }
      byOffice.set(group.office_id ?? 0,counts);
    }
    const lines = offices.map(office => ({...office, counts:byOffice.get(office.id) ?? empty()}));
    const other = byOffice.get(0);
    if (lines.length && other) lines.push({id:0,name:'No office assigned',location:'',counts:other});
    return {id:place.id, name:place.name, code:place.code, kind:place.kind, counts:totals, offices:lines};
  })));
}
