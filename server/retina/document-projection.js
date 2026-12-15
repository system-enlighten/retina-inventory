import { prepare } from '../../scripts/retina-migration/snapshot.mjs';
import { supplementary } from '../../scripts/retina-migration/supplementary.mjs';
import { same,schema } from './database.js';
import { businessDate } from './business-date.js';

const groups={
  crm:['crm_accounts','crm_leads','crm_lead_events','crm_lead_selections','crm_tariffs'],
  service:['service_projects','service_assets','service_project_events','service_requests','service_events','service_visits','service_contracts','attachment_links'],
  rd:['rd_members','rd_teams','rd_projects','rd_team_members','rd_project_teams','rd_project_grants','rd_project_tasks','rd_project_bom_items'],
  production:['product_families','product_models','model_variants','fitting_links','product_intakes','attachment_links','department_tasks'],
};
const edges=new Set(['rd_team_members','rd_project_teams','rd_project_grants']);
const identifiers=/^[a-z_][a-z_0-9]*$/;

function project(domain,data,{catalog,employees,projects}) {
  const ctx=prepare({format:'retina-sheets-v1',workbooks:[
    {id:'runtime',roles:['primary','script','supplier'],sheets:[]},
  ]},{format:'retina-import-policy-v1',openingAsOf:businessDate()},null);
  ctx[domain]=data;
  for (const row of catalog) ctx.skus.set(row.sku.toUpperCase(),row.id);
  for (const row of employees) ctx.entity('employees',{id:row.id},'runtime');
  for (const row of projects) ctx.entity('projects',{id:row.id},'runtime');
  supplementary(ctx);
  return ctx.entities;
}

export async function projectDocument(tx,domain,before,after,revision) {
  if (!Object.hasOwn(groups,domain) || same(before,after)) return;
  const {rows:[references]}=await tx.query(`SELECT
    ARRAY(SELECT row_to_json(c) FROM (SELECT id,sku FROM ${schema}.catalog_items) c) AS catalog,
    ARRAY(SELECT row_to_json(e) FROM (SELECT id FROM ${schema}.employees) e) AS employees,
    ARRAY(SELECT row_to_json(p) FROM (SELECT id FROM ${schema}.projects) p) AS projects`);
  const old=project(domain,before,references);
  const next=project(domain,after,references);
  const attachmentIds=new Map();
  for (const [id,{row}] of next.get('attachments') || []) {
    if (same(old.get('attachments')?.get(id)?.row,row)) continue;
    let existing;
    if (row.drive_file_id) {
      existing=(await tx.query(`SELECT id FROM ${schema}.attachments WHERE drive_file_id=$1`,[row.drive_file_id])).rows[0];
    }
    if (!existing) {
      await tx.query(`INSERT INTO ${schema}.attachments(id,drive_file_id,original_url,name,mime_type,byte_size,checksum,uploaded_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [id,row.drive_file_id,row.original_url,row.name,row.mime_type,row.byte_size,row.checksum,row.uploaded_at]);
    }
    attachmentIds.set(id,existing?.id || id);
  }
  for (const table of groups[domain]) {
    const previous=old.get(table) || new Map();
    const updated=next.get(table) || new Map();
    for (const [id,{row}] of updated) {
      const prior=previous.get(id)?.row;
      if (same(prior,row)) continue;
      const data={...row};
      if (data.attachment_id) {
        let attached=attachmentIds.get(data.attachment_id);
        const file=next.get('attachments')?.get(row.attachment_id)?.row;
        if (!attached && file?.drive_file_id) {
          const found=await tx.query(`SELECT id FROM ${schema}.attachments WHERE drive_file_id=$1`,[file.drive_file_id]);
          attached=found.rows[0]?.id;
        }
        data.attachment_id=attached || data.attachment_id;
      }
      const columns=Object.keys(data);
      if (!columns.every(field=>identifiers.test(field))) throw new Error('Invalid typed document projection column.');
      const params=columns.map((_,index)=>'$'+(index+1));
      const fields=columns.filter(field=>field!=='id');
      const values=columns.map(field=>data[field] && typeof data[field]==='object'?JSON.stringify(data[field]):data[field]);
      await tx.query(`INSERT INTO ${schema}.${table} (${columns.join(',')}) VALUES (${params.join(',')})
        ON CONFLICT(id) ${fields.length?'DO UPDATE SET '+fields.map(field=>field+'=excluded.'+field).join(','):'DO NOTHING'}`,values);
      await tx.query(`DELETE FROM ${schema}.api_retired_entities WHERE table_name=$1 AND record_id=$2`,[table,id]);
    }
    for (const id of previous.keys()) if (!updated.has(id)) {
      if (edges.has(table)) await tx.query(`DELETE FROM ${schema}.${table} WHERE id=$1`,[id]);
      else await tx.query(`INSERT INTO ${schema}.api_retired_entities(table_name,record_id,revision)
        VALUES($1,$2,$3) ON CONFLICT(table_name,record_id) DO UPDATE SET revision=excluded.revision`,[table,id,revision]);
    }
  }
}
