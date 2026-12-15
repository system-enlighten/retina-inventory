import { pathToFileURL } from 'node:url';
import { main,readJson,stop } from './common.mjs';
import { buildPlan,bundledReference } from './plan.mjs';
import { openStaging } from './postgres.mjs';
import { cellValue } from './snapshot.mjs';
import { schema,transaction,writeRegister } from '../../server/retina/database.js';
import { normalizeAccountsData } from '../../server/accounts-store.js';

function table(book,title,head=1,columnCount) {
  const sheet=book.sheets.find(sh=>sh.properties.title===title);
  const fields=sheet?.rows.find(row=>row.number===head)?.cells || [];
  const headers=fields.slice(0,columnCount ?? fields.length).map(cell=>String(cellValue(cell) ?? '').trim());
  const records=(sheet?.rows || []).filter(row=>row.number>head).map(row=>headers.map((_,index)=>
    row.cells[index]?.formattedValue ?? cellValue(row.cells[index]) ?? ''));
  return {headers,records};
}

export async function bootstrapRuntime(db,plan) {
  await transaction(db,async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(2668791901746)');
    const {rows:[prior]}=await tx.query(`SELECT snapshot_sha FROM ${schema}.api_bootstrap WHERE singleton`);
    if (prior?.snapshot_sha===plan.snapshotSha) return;
    if (prior) stop('This staging runtime already has a different baseline.');
    const baseline=await tx.query(`SELECT 1 FROM ${schema}.import_runs WHERE snapshot_sha=$1 AND applied_at IS NOT NULL`,[plan.snapshotSha]);
    if (!baseline.rowCount) stop('Apply and reconcile this exact Phase 2 import baseline before seeding the runtime.');
    const state=structuredClone(plan.production);
    delete state.accountsRegister;
    const names=['tables','ingredients','batches','menu','kots','sales','activity'];
    if (typeof state.name!=='string' || typeof state.currency!=='string' || !names.every(key=>Array.isArray(state[key]))) {
      stop('The approved production register does not match the existing client contract.');
    }
    const supplier=table(plan.snapshot.workbooks.find(book=>book.roles.includes('supplier')),'Supplier Master',3,8);
    if (supplier.headers.length!==8 || !supplier.headers.every(Boolean)) stop('The approved Supplier Master export requires the eight original column labels.');
    const reg=plan.registrations;
    const accountRevision=plan.accounts===reg['Retina Accounts Register']?.data ? reg['Retina Accounts Register'].revision : Number(plan.accounts?.__rev || 0);
    for (const [domain,document,revision] of [
      ['production',state,reg['Retina Production Register'].revision],
      ['accounts',normalizeAccountsData(plan.accounts),accountRevision],
      ['rd',{members:[],teams:[],projects:[],...plan.rd},reg['Retina R&D Vault']?.revision || 0],
      ['crm',{leads:[],accounts:[],tariffs:[],...plan.crm},reg['Retina Sales CRM']?.revision || 0],
      ['service',{projects:[],requests:[],visits:[],contracts:[],...plan.service},reg['Retina After Sales']?.revision || 0],
      ['supplier',{headers:supplier.headers,rows:supplier.records},0],
    ]) await writeRegister(tx,domain,document,null,{initialRevision:revision});
    const primary=plan.snapshot.workbooks.find(book=>book.roles.includes('primary'));
    for (const tab of ['Products','Housing','LED','Driver']) {
      const source=table(primary,tab);
      const skuIndex=source.headers.findIndex(name=>name.toLowerCase()==='sku');
      if (skuIndex<0) continue;
      const seen=new Set();
      const values=source.records.filter(row=>String(row[skuIndex]).trim()).map(row=>{
        const sku=String(row[skuIndex]).trim();
        if (seen.has(sku.toUpperCase())) stop('A catalogue table has conflicting case-insensitive SKUs. Review the approved baseline.');
        seen.add(sku.toUpperCase());
        return {sku, fields:Object.fromEntries(source.headers.map((field,index)=>[field,row[index]]).filter(([name])=>name))};
      });
      await tx.query(`INSERT INTO ${schema}.api_catalog_source(category,sku,fields)
        SELECT $1,sku,fields FROM jsonb_to_recordset($2::jsonb) AS records(sku text,fields jsonb)`,[tab,JSON.stringify(values)]);
    }
    await tx.query(`INSERT INTO ${schema}.api_accounts_journal_links(record_id,journal_id)
      SELECT id,id FROM ${schema}.journal_entries WHERE id=ANY($1::text[]) AND posted`,
      [Array.from(plan.postedJournals)]);
    await tx.query(`INSERT INTO ${schema}.api_bootstrap(snapshot_sha) VALUES($1)`,[plan.snapshotSha]);
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([flag,snapshotPath,policyPath,drivePath,...extra])=>{
  if (flag!=='--apply' || !snapshotPath || !policyPath || extra.length) {
    stop('Usage: node bootstrap-runtime.mjs --apply <snapshot.json> <policy.json> [drive.json]');
  }
  const plan=buildPlan(...await Promise.all([
    readJson(snapshotPath),readJson(policyPath),drivePath && drivePath!=='-' ? readJson(drivePath) : null,bundledReference(),
  ]));
  const client=await openStaging();
  const db={connect:async()=>({query:client.query.bind(client),release:()=>{}})};
  try { await bootstrapRuntime(db,plan); console.log('Retina staging runtime initialized.'); }
  finally { await client.end(); }
});
