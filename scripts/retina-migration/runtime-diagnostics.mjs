import { main,saveJson,stop } from './common.mjs';
import { openStaging } from './postgres.mjs';
import { schema } from '../../server/retina/database.js';
import { catalogRead } from '../../server/retina/inventory-store.js';

main(async ([action,output,...extra])=>{
  if (!['ping','test','sync','getInventory'].includes(action) || extra.length ||
    (['sync','getInventory'].includes(action) && !output)) {
    stop('Usage: node runtime-diagnostics.mjs <ping|test|sync|getInventory> [new-private-inventory.json]');
  }
  const db=await openStaging({readOnly:true});
  try {
    const {rows:[run]}=await db.query(`SELECT 1 AS ready FROM ${schema}.api_bootstrap WHERE singleton`);
    if (!run?.ready) stop('Staging runtime has not been initialized with the approved baseline.');
    if (action==='test') {
      const count=await db.query(`SELECT count(*)::integer AS domains FROM ${schema}.api_registers`);
      if (count.rows[0].domains!==6) stop('Staging runtime register count differs from the expected deployment.');
      console.log('Retina staging database is ready with six runtime registers.');
    } else if (action==='ping') console.log('Retina staging database is ready.');
    else {
      const state=await catalogRead(db,true);
      const history=await db.query(`SELECT document_reference,source_model,occurred_on,item_id,movement_type,quantity,balance_after
         FROM ${schema}.legacy_stock_events ORDER BY occurred_on,id`);
      const current=await db.query(`SELECT document_reference,item_id,occurred_at,kind,quantity_delta
         FROM ${schema}.stock_movements ORDER BY occurred_at,id`);
      await saveJson(output,{...state,legacyTransactions:history.rows,stockMovements:current.rows});
      console.log('Private staged inventory diagnostic written.');
    }
  } finally { await db.end(); }
});
