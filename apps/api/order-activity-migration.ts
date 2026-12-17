import { db } from './db.js';

// Keep this list tied to the historical writers in rules.ts, signoff.ts and the
// order routes. Unknown actions have no verified reference format.
const byOrderNumber = `activity.action IN (
  'ORDER_CREATED','ORDER_STATUS','PAYMENT_WAIVED','PAYMENT_RECORDED','ORDER_DELIVERED',
  'ORDER_DELETED','ORDER_CANCELLED','ORDER_CORRECTED','ORDER_CARD',
  'DROPOFF_DISPUTED','DROPOFF_OVERRIDE','DROPOFF_SIGNED','PICKUP_DISPUTED','PICKUP_OVERRIDE','PICKUP_SIGNED')
  AND (activity.action <> 'ORDER_STATUS' OR activity.entity_id NOT LIKE '% orders')`;
const byDatabaseId = "activity.action IN ('UPI_OPENED','UPI_CLOSED','EXCEPTION_FOLLOW_UP_UPDATED')";

export const matchesOrderActivity = `activity.entity='order' AND (
  (${byOrderNumber} AND activity.entity_id=o.order_no)
  OR (${byDatabaseId} AND activity.entity_id=CAST(o.id AS TEXT)))`;

// The original migrations also matched the opposite identifier. Restore rows
// whose known reference points to a campus order and whose other interpretation
// matches a walk-in order in the migration's retail destination.
export async function repairMigratedOrderActivity() {
  const version = 'order-activity-workspace-v1';
  if (await db.get('SELECT name FROM schema_versions WHERE name=?', [version])) return;
  await db.tx(async () => {
    if (db.dialect === 'postgres') await db.run('LOCK TABLE schema_versions IN EXCLUSIVE MODE');
    if (await db.get('SELECT name FROM schema_versions WHERE name=?', [version])) return;
    await db.run(`UPDATE activity SET workspace_id=o.workspace_id
      FROM orders o JOIN workspaces campus ON campus.id=o.workspace_id AND campus.kind='CAMPUS'
      WHERE activity.workspace_id=(SELECT id FROM workspaces WHERE kind='RETAIL' ORDER BY id LIMIT 1)
      AND (${matchesOrderActivity})
      AND EXISTS (SELECT 1 FROM orders moved
        WHERE moved.workspace_id=activity.workspace_id AND moved.customer_type='NON_STUDENT'
        AND ((${byOrderNumber} AND activity.entity_id=CAST(moved.id AS TEXT))
          OR (${byDatabaseId} AND activity.entity_id=moved.order_no)))`);
    await db.run('INSERT INTO schema_versions(name) VALUES (?)', [version]);
  });
}
