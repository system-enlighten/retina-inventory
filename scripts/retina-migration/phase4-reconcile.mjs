import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { date,decimal,exactSum,integer,key,main,readJson,saveJson,stop } from './common.mjs';
import { buildPlan,bundledReference } from './plan.mjs';
import { openStaging } from './postgres.mjs';
import { reconcile,reportText } from './reconcile.mjs';
import { normalizeAccountsData } from '../../server/accounts-store.js';

const ns='retina_inventory';
const safeIdentifier=/^[a-z][a-z0-9_]*$/;
const reportTables={
  Catalogue:['catalog_items','housings','led_modules','drivers','housing_variants','bom_revisions','bom_nodes','configurations'],
  Inventory:['inventory_items','stock_lots','stock_source_balances','legacy_stock_events','stock_movements'],
  Purchasing:['suppliers','purchase_orders','purchase_order_lines','inbound_receipts','inbound_receipt_lines','prior_purchase_lines','supplier_bills'],
  Manufacturing:['projects','production_orders','production_order_lines','workbench_assignments','dispatches','dispatch_lines','pickups'],
  Billing:['estimates','estimate_versions','estimate_lines','sales_orders','advances','invoices','invoice_lines',
    'historical_invoice_payments','invoice_payments','invoice_receipt_evidence_links'],
  Accounts:['parties','account_heads','journal_entries','journal_postings','party_ledger_evidence','bank_statement_lines','bank_reconciliations'],
  Access:['employees','employee_roles','rd_members','rd_team_members'],
  Drive:['attachments','attachment_links'],
};

function check(family,id,expected,observed) { return {family,id,expected,observed,match:expected===observed}; }
const tableList=Object.values(reportTables).flat();

function expectedDomains(ctx) {
  const {registrations:r}=ctx;
  const production={...ctx.production};
  delete production.accountsRegister;
  const accounts=normalizeAccountsData(structuredClone(ctx.accounts || {}));
  const revision=ctx.accounts===r['Retina Accounts Register']?.data ? r['Retina Accounts Register'].revision : Number(ctx.accounts?.__rev || 0);
  return [
    ['production',production,r['Retina Production Register']?.revision || 0],
    ['accounts',accounts,revision],
    ['rd',{members:[],teams:[],projects:[],...ctx.rd},r['Retina R&D Vault']?.revision || 0],
    ['crm',{leads:[],accounts:[],tariffs:[],...ctx.crm},r['Retina Sales CRM']?.revision || 0],
    ['service',{projects:[],requests:[],visits:[],contracts:[],...ctx.service},r['Retina After Sales']?.revision || 0],
  ];
}

async function stageInventory(db,ctx,controls) {
  const checks=[];
  const {rows}=await db.query(`SELECT item_id,location_id,sum(quantity)::text AS quantity
    FROM ${ns}.stock_on_hand GROUP BY item_id,location_id`);
  const current=new Map(rows.map(row=>[key(row.item_id,row.location_id),decimal(row.quantity)]));
  const selected = new Map(ctx.rows('stock_authority').map(row=>[row.id,row.model]));
  const selectedBalances=new Map();
  for (const row of ctx.stockEvidence) if (selected.get(row.item_id)===row.model) {
    const id=key(row.item_id,row.location_id);
    if (!selectedBalances.has(id)) selectedBalances.set(id,[]);
    selectedBalances.get(id).push(row.quantity);
  }
  for (const [id,values] of selectedBalances) checks.push(check('stock-opening-versus-current',id,exactSum(values),current.get(id) || '0'));
  for (const [id,value] of current) if (!selectedBalances.has(id)) checks.push(check('stock-unexpected-lot',id,'0',value));
  // Independent cutoff counts may cover all locations for an item or name a specific location.
  for (const control of controls?.stockClosing || []) {
    const matches=rows.filter(row=>row.item_id===control.itemId && (!control.locationId || row.location_id===control.locationId));
    checks.push(check('physical-stock-control',key(control.itemId,control.locationId),decimal(control.quantity),
      exactSum(matches.map(row=>row.quantity))));
  }
  return checks;
}

async function stageFinance(db,controls) {
  const findings=[];
  const day=controls?.asOf || null;
  if (!day) return findings;
  for (const item of controls.partyControl || []) {
    if (!['receivable','payable'].includes(item.side) || !/^[A-Z]{3}$/.test(item.currency)) stop('Invalid independent party control.');
    const {rows:[actual]}=await db.query(`SELECT
      (SELECT count(*)::int FROM ${ns}.parties WHERE id=$1) AS party_exists,
      coalesce(sum(CASE WHEN $3='receivable' THEN debit_minor::numeric-credit_minor
        ELSE credit_minor::numeric-debit_minor END),0)::text AS amount
      FROM ${ns}.party_ledger WHERE party_id=$1 AND currency=$2 AND system_usage=$3 AND entry_date<=$4`,
    [item.partyId,item.currency,item.side,day]);
    findings.push(check(item.side,key(item.partyId,item.currency),integer(item.amountMinor),actual.party_exists===1 ? actual.amount : null));
  }
  for (const item of controls.postedAmounts || []) {
    const clauses={cash:'cash',bank:'bank',contra:'contra',invoice_payment:'invoice_payment'};
    if (!Object.hasOwn(clauses,item.kind)|| !/^[A-Z]{3}$/.test(item.currency)) stop('Invalid posted control.');
    const scope=['cash','bank'].includes(item.kind) ? 'system_usage=$1' : 'kind=$1';
    const {rows:[row]}=await db.query(`SELECT coalesce(sum(debit_minor),0)::text AS debit,coalesce(sum(credit_minor),0)::text AS credit
      FROM ${ns}.account_book WHERE ${scope} AND currency=$2 AND entry_date<=$3`,[item.kind,item.currency,day]);
    findings.push(check(item.kind,key(item.currency,'debit'),integer(item.debitMinor),row.debit));
    findings.push(check(item.kind,key(item.currency,'credit'),integer(item.creditMinor),row.credit));
  }
  return findings;
}

export async function phase4Details(db,ctx,controls) {
  const notes=[];
  const counts=[];
  const knownTables=new Set([...tableList,...ctx.entities.keys()]);
  for (const table of knownTables) {
    if (!safeIdentifier.test(table)) stop('Unexpected table in normalized migration plan.');
    const {rows:[row]}=await db.query(`SELECT count(*)::int AS rows FROM ${ns}."${table}"`);
    counts.push(check('table-count',table,ctx.entities.get(table)?.size || 0,row.rows));
  }
  const {rows:rawCounts}=await db.query(`SELECT source_kind,count(*)::int AS rows FROM ${ns}.source_records
     WHERE snapshot_sha=$1 GROUP BY source_kind`,[ctx.snapshotSha]);
  const byKind=new Map(rawCounts.map(row=>[row.source_kind,row.rows]));
  const snapshotTabs=ctx.snapshot.workbooks.flatMap(b=>b.sheets.map(s=>({roles:b.roles,tab:s.properties.title,dataRows:s.rows.length})));
  const rawKinds=Object.groupBy(ctx.records,record=>record.kind);
  for (const kind of new Set([...Object.keys(rawKinds),...byKind.keys()])) {
    counts.push(check('raw-source-count',kind,rawKinds[kind]?.length || 0,byKind.get(kind) || 0));
  }
  const {rows:[boot]}=await db.query(`SELECT snapshot_sha FROM ${ns}.api_bootstrap WHERE singleton`);
  const runtime=[check('runtime-baseline','phase4',ctx.snapshotSha,boot?.snapshot_sha || null)];
  if (boot?.snapshot_sha===ctx.snapshotSha) {
    const {rows:collections}=await db.query(`SELECT domain,collection,count(*)::int AS rows FROM ${ns}.api_register_records
      GROUP BY domain,collection`);
    const runtimeSizes=new Map(collections.map(row=>[key(row.domain,row.collection),row.rows]));
    const {rows:revisions}=await db.query(`SELECT domain,revision FROM ${ns}.api_registers`);
    const byDomain=new Map(revisions.map(row=>[row.domain,Number(row.revision)]));
    for (const [domain,doc,revision] of expectedDomains(ctx)) {
      runtime.push(check('register-revision',domain,revision,byDomain.get(domain) ?? null));
      for (const [collection,values] of Object.entries(doc).filter(([,value])=>Array.isArray(value))) {
        runtime.push(check('register-collection-count',key(domain,collection),values.length,runtimeSizes.get(key(domain,collection)) || 0));
      }
    }
  } else notes.push('The runtime has not been initialized with this exact approved source.');
  const {rows:attachmentIds}=await db.query(`SELECT id,drive_file_id FROM ${ns}.attachments`);
  const expectedAttachments=new Map(ctx.rows('attachments').map(row=>[row.id,row.drive_file_id]));
  const foundAttachments=new Map(attachmentIds.map(row=>[row.id,row.drive_file_id]));
  const attachments=[...new Set([...expectedAttachments.keys(),...foundAttachments.keys()])].map(id=>
    check('attachment-id',id,expectedAttachments.has(id)?expectedAttachments.get(id):undefined,
      foundAttachments.has(id)?foundAttachments.get(id):undefined));
  const pendingAcl=ctx.rows('attachments').filter(row=>row.drive_file_id && !ctx.drive.has(row.drive_file_id)).length;
  if (pendingAcl) notes.push('Some Drive IDs lack ACL evidence. Metadata counts do not prove attachment access.');
  const {rows:[roles]}=await db.query(`SELECT count(*)::int AS active_without_role FROM ${ns}.employees e
    WHERE lower(e.status)='active' AND NOT EXISTS(SELECT 1 FROM ${ns}.employee_roles r WHERE r.employee_id=e.id)`);
  const permissions=[check('active-employee-role','missing',0,roles.active_without_role)];
  const inventory=await stageInventory(db,ctx,controls);
  const finance=await stageFinance(db,controls);
  const neededControls=['stockClosing','partyControl','postedAmounts'];
  for (const name of neededControls) if (!controls?.[name]?.length) notes.push('No independent '+name+' controls were supplied.');
  return {snapshotTabs,counts,runtime,attachments,pendingAcl,permissions,inventory,finance,notes};
}

export function summarizePhase4(result) {
  const details=result.extensions;
  const blocks=[
    ['Normalized and raw counts',details.counts],['Runtime baseline, revisions and collections',details.runtime],
    ['Inventory and physical controls',details.inventory],['Independent finance totals',details.finance],
    ['Employee role completeness',details.permissions],['Drive file IDs',details.attachments],
  ];
  return [
    '# Retina Inventory Phase 4 baseline reconciliation','',
    `Applied staging baseline | ${result.applied?'yes':'no'}`,'',
    '| Check group | Comparisons | Differences |','| --- | ---: | ---: |',
    ...blocks.map(([name,rows])=>`| ${name} | ${rows.length} | ${rows.filter(row=>!row.match).length} |`),
    '',`Private discrepancy details include ${result.issues.length} source or mapping finding(s).`,'',
    ...details.notes.map(note=>'- '+note),
    '', 'Compare before the first staging workflow write. Use the owner-approved source and finance controls from the same cutoff.',
  ].join('\n')+'\n';
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([snapshot,policy,output,drive,controlsPath,...extra])=>{
  if (!snapshot || !policy || !output || extra.length) {
    stop('Usage: node phase4-reconcile.mjs <snapshot.json> <policy.json> <new-private-output-directory> [drive.json|-] [controls.json]');
  }
  const [data,decisions,manifest,bundle,controls]=await Promise.all([readJson(snapshot),readJson(policy),
    drive&&drive!=='-'?readJson(drive):null,bundledReference(),controlsPath?readJson(controlsPath):null]);
  if (controls && (controls.format!=='retina-phase4-controls-v1' || !controls.asOf || date(controls.asOf)!==controls.asOf)) {
    stop('Provide versioned Phase 4 controls with a valid cutoff date.');
  }
  const plan=buildPlan(data,decisions,manifest,bundle);
  const db=await openStaging({readOnly:true});
  try {
    const result=await reconcile(db,plan,controls,{additional:(client,ctx)=>phase4Details(client,ctx,controls)});
    await saveJson(join(output,'baseline-private.json'),result);
    await writeFile(join(output,'RECONCILIATION.md'),summarizePhase4(result),{flag:'wx'});
    const baseReports=reportText(result);
    await writeFile(join(output,'INVENTORY_RECONCILIATION.md'),baseReports.inventory,{flag:'wx'});
    await writeFile(join(output,'ACCOUNTS_RECONCILIATION.md'),baseReports.accounts,{flag:'wx'});
    if (!result.applied || result.source.discrepancies.length || result.typed.some(row=>row.discrepancies.length)
      || result.issues.some(row=>row.severity==='blocked') || result.inventory.rows.some(row=>row.discrepancy)
      || result.inventory.negativeLots.length || result.accounts.invoiceRows.some(row=>row.unexpected)
      || result.accounts.ledgerRows.length || result.accounts.unbalanced.length || result.accounts.duplicatedStatements.length
      || result.accounts.controlRows.some(row=>!row.match)
      || ['counts','runtime','inventory','finance','permissions','attachments'].some(group=>result.extensions[group].some(row=>!row.match))) {
      process.exitCode=2;
    }
    console.log('Private staging baseline reports written. Applied run: %s.',result.applied?'yes':'no');
  } finally { await db.end(); }
});
