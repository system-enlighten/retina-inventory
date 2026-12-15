import { basename, join } from 'node:path';
import { main, readJson, saveJson, stop } from './common.mjs';
import { buildPlan, bundledReference } from './plan.mjs';

main(async ([snapshotPath,policyPath,outdir,drivePath,...rest])=>{
  if (!snapshotPath || !policyPath || !outdir || rest.length) {
    stop('Usage: node inspect-snapshot.mjs <snapshot.json> <policy.json> <new-private-directory> [drive.json]');
  }
  const ctx = buildPlan(...await Promise.all([
    readJson(snapshotPath),readJson(policyPath),drivePath ? readJson(drivePath) : null,bundledReference(),
  ]));
  const attachments = ctx.rows('attachments');
  const previouslyExportedDriveIds = new Set(ctx.drive.keys());
  const fileIds = [...new Set(attachments.map(a=>a.drive_file_id)
    .filter(fileId=>fileId && !previouslyExportedDriveIds.has(fileId)))].sort();
  await saveJson(join(outdir,'drive-request.json'),{fileIds});
  await saveJson(join(outdir,'import-plan-private.json'),{
    export_file:basename(snapshotPath),run_sha:ctx.snapshotSha,source_rows:ctx.records.length,
    planned_tables:Object.fromEntries([...ctx.entities].map(([table,records])=>[table,records.size])),
    issues:[...ctx.issues.values()],approval_candidates:{
      stock:ctx.stockEvidence.map(({item_id,model,location_id,quantity})=>({item_id,model,location_id,quantity})),
      invoices:[...ctx.invoiceEvidence].map(([id,{total,received,outstanding}])=>({id,total,received,outstanding})),
    },
  });
  const blocking = [...ctx.issues.values()].filter(issue=>issue.severity==='blocked').length;
  console.log('Private plan and Drive request written. %d blocking issue(s).',blocking);
  if (blocking) process.exitCode = 2;
});
