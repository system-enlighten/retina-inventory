import { operations } from '../../scripts/retina-migration/operations.mjs';
import { prepare } from '../../scripts/retina-migration/snapshot.mjs';
import { HttpError,same,schema } from './database.js';
import { businessDate } from './business-date.js';

// Keep Phase 2 identifiers for normalized rows with the same source shape.
const tables=[
  'projects','workstations','workshop_engineers','workshop_attendance','estimates','estimate_versions','estimate_lines',
  'sales_orders','advances','production_orders','production_order_lines','workbench_assignments','job_cards',
  'material_issues','material_issue_lines','stock_orders','staged_project_lines','stock_order_lines','purchase_requests',
  'purchase_request_lines','purchase_orders','purchase_order_lines','purchase_order_requests','supplier_bills',
  'inbound_receipts','inbound_receipt_lines','prior_purchase_lines','finished_goods_handovers','dispatches','dispatch_lines',
  'invoice_followups','pickups',
];
const sealed=new Set(['estimate_versions','estimate_lines','advances','material_issues','material_issue_lines','dispatch_lines']);
const retireable=new Set(['estimates','estimate_versions','estimate_lines','staged_project_lines','stock_order_lines',
  'inbound_receipts','inbound_receipt_lines','prior_purchase_lines']);
const validIdentifier = value=>/^[a-z_][a-z_0-9]*$/.test(value);
const encode = value=>value && typeof value==='object'?JSON.stringify(value):value;

function model(state,catalog,inventory,employees,parties,lots) {
  const ctx=prepare({format:'retina-sheets-v1',workbooks:[
    {id:'runtime',roles:['primary','script','supplier'],sheets:[{properties:{title:'Supplier Master'},rows:[
      {number:3,cells:[{effectiveValue:{stringValue:'Supplier Name'}}]},
    ]}]},
  ]},{format:'retina-import-policy-v1',openingAsOf:businessDate()},null);
  ctx.production=state;
  ctx.issues.clear();
  for (const row of catalog) ctx.skus.set(row.sku.toUpperCase(),row.id);
  for (const id of inventory) ctx.entity('inventory_items',{id},'runtime');
  for (const id of employees) ctx.entity('employees',{id},'runtime');
  for (const id of parties) ctx.entity('parties',{id},'runtime');
  for (const id of lots) ctx.entity('stock_lots',{id},'runtime');
  operations(ctx);
  return ctx;
}

async function writeRow(tx,table,row,old,sourceRevision) {
  const fields=Object.keys(row).filter(name=>row[name]!==undefined);
  if (!fields.every(validIdentifier)) throw Error('Invalid internal projection identifier');
  const values=fields.map(name=>encode(row[name]));
  const columns=fields.map(name=>'"'+name+'"').join(',');
  const parameters=fields.map((_,index)=>'$'+(index+1)).join(',');
  // Imported immutable source documents can only be supplemented with new records.
  // The Phase 2 mapper represents the editable draft at revision zero.
  if (sealed.has(table) && old && !['estimate_versions','estimate_lines'].includes(table)) {
    throw new HttpError(409,'The action would overwrite a historical operational record.');
  }
  const changed=fields.filter(name=>name!=='id' && (!old || !same(old[name],row[name])));
  let update=changed.length ? 'DO UPDATE SET '+changed.map(name=>'"'+name+'"=excluded."'+name+'"').join(',') : 'DO NOTHING';
  if (sealed.has(table) && !old && table!=='estimate_versions' && table!=='estimate_lines') update='DO NOTHING';
  await tx.query(`INSERT INTO ${schema}."${table}"(${columns}) VALUES(${parameters}) ON CONFLICT(id) ${update}`,values);
  if (retireable.has(table)) await tx.query(`DELETE FROM ${schema}.api_retired_entities WHERE table_name=$1 AND record_id=$2 AND revision<=$3`,
    [table,row.id,sourceRevision]);
}

export async function projectOperations(tx,before,after,revision) {
  const {rows:[reference]}=await tx.query(`SELECT
    ARRAY(SELECT row_to_json(c) FROM (
      SELECT sku,id FROM ${schema}.catalog_items UNION ALL
      SELECT alias,catalog_item_id FROM ${schema}.sku_aliases WHERE namespace='approved'
    ) c) AS catalog,
    ARRAY(SELECT id FROM ${schema}.inventory_items) AS inventory,
    ARRAY(SELECT id FROM ${schema}.employees) AS employees,
    ARRAY(SELECT id FROM ${schema}.parties) AS parties,
    ARRAY(SELECT id FROM ${schema}.stock_lots) AS lots`);
  const context=[reference.catalog,reference.inventory,reference.employees,reference.parties,reference.lots];
  const previous=model(before,...context);
  const next=model(after,...context);
  const oldBlocked=new Set([...previous.issues.values()].filter(issue=>issue.severity==='blocked').map(issue=>issue.issue_key));
  if ([...next.issues.values()].some(issue=>issue.severity==='blocked' && !oldBlocked.has(issue.issue_key))) {
    throw new HttpError(409,'A new operational record cannot be mapped to the verified baseline.');
  }
  for (const table of tables) {
    const prior=previous.entities.get(table) || new Map();
    const updated=next.entities.get(table) || new Map();
    for (const [id,record] of updated) {
      const old=prior.get(id)?.row;
      if (!same(record.row,old)) {
        await writeRow(tx,table,record.row,old,revision);
      }
    }
    if (retireable.has(table)) {
      for (const id of prior.keys()) if (!updated.has(id)) await tx.query(`INSERT INTO ${schema}.api_retired_entities
        (table_name,record_id,revision) VALUES($1,$2,$3) ON CONFLICT(table_name,record_id) DO UPDATE SET revision=excluded.revision`,
      [table,id,revision]);
    }
  }
  // A pending receipt and the resulting lot share the original receipt id.
  for (const [lotId,lineId] of next.lotReceiptLinks || []) {
    if (previous.lotReceiptLinks?.get(lotId)===lineId) continue;
    await tx.query(`UPDATE ${schema}.stock_lots SET receipt_line_id=$2 WHERE id=$1 AND receipt_line_id IS NULL`,[lotId,lineId]);
  }
}
