import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decimal, exactSum, hash, key, main, readJson, saveJson, schema, stop, text } from './common.mjs';
import { openStaging } from './postgres.mjs';
import { buildPlan, bundledReference } from './plan.mjs';

const group = (rows,fn) => {
  const groups = new Map();
  for (const row of rows) {
    const tag = fn(row);
    if (!groups.has(tag)) groups.set(tag,[]);
    groups.get(tag).push(row);
  }
  return groups;
};
const sum = (rows,field) => exactSum((rows || []).map(row=>row[field]));
const diff = (expected,actual) => expected==null || actual==null ? null : (BigInt(actual)-BigInt(expected)).toString();

async function sourceCheck(db,ctx) {
  const {rows} = await db.query(`SELECT source_kind,source_key,payload,payload_sha
    FROM ${schema}.source_records WHERE snapshot_sha=$1`,[ctx.snapshotSha]);
  const expected = new Map(ctx.records.map(r=>[key(r.kind,r.key),hash(r.payload)]));
  const discrepancies = [];
  for (const r of rows) {
    const tag = key(r.source_kind,r.source_key);
    const wanted = expected.get(tag);
    if (wanted !== r.payload_sha || wanted !== hash(r.payload)) {
      discrepancies.push({kind:wanted ? 'source-hash-mismatch' : 'unexpected-source-row',key:tag});
    }
    expected.delete(tag);
  }
  for (const tag of expected.keys()) discrepancies.push({kind:'source-row-missing',key:tag});
  return { expected:ctx.records.length,observed:rows.length,discrepancies };
}

async function typedCheck(db,ctx) {
  const tables = [];
  for (const [table,entities] of ctx.entities) {
    if (!/^[a-z][a-z0-9_]*$/.test(table)) throw Error('Invalid mapping table');
    const expected = [...entities.values()].map(({row})=>row);
    const discrepancies = [];
    let observed = 0;
    for (let start=0;start<expected.length;start+=250) {
      const chunk = expected.slice(start,start+250);
      const {rows} = await db.query(`
        SELECT e.val->>'id' AS id, r.id IS NOT NULL AS present,
          CASE WHEN r.id IS NOT NULL THEN ARRAY(
            SELECT attr.key FROM jsonb_object_keys(e.val) attr(key)
            WHERE to_jsonb(r)->attr.key IS DISTINCT FROM to_jsonb(jsonb_populate_record(NULL::retina_inventory."${table}",e.val))->attr.key
          ) ELSE ARRAY[]::text[] END AS changed_columns
        FROM jsonb_array_elements($1::jsonb) e(val) LEFT JOIN retina_inventory."${table}" r ON r.id=e.val->>'id'`,[JSON.stringify(chunk)]);
      observed += rows.filter(r=>r.present).length;
      for (const row of rows) {
        if (!row.present || row.changed_columns.length) discrepancies.push(row);
      }
    }
    const existing = await db.query(`SELECT id FROM retina_inventory."${table}"`);
    for (const row of existing.rows) if (!entities.has(row.id)) discrepancies.push({id:row.id,unexpected:true});
    tables.push({ table,expected:expected.length,observed,discrepancies });
  }
  return tables;
}

async function inventoryAmounts(db,ctx) {
  const openings = (await db.query(`SELECT item_id,location_id,SUM(quantity_delta)::text AS quantity
    FROM ${schema}.stock_movements m JOIN ${schema}.stock_lots l USING (item_id)
    WHERE m.lot_id=l.id AND m.kind='opening' GROUP BY item_id,location_id`)).rows;
  const sourceGroups = group(ctx.stockEvidence,row=>key(row.item_id,row.location_id));
  const openingMap = new Map(openings.map(r=>[key(r.item_id,r.location_id),decimal(r.quantity)]));
  const authority = new Map(ctx.rows('stock_authority').map(r=>[r.id,r.model]));
  const rows = [];
  for (const [tag,lines] of sourceGroups) {
    const {item_id,location_id} = lines[0];
    const legacy = lines.filter(r=>r.model==='legacy');
    const register = lines.filter(r=>r.model==='register');
    const chosen = authority.get(item_id);
    const expected = chosen ? sum(lines.filter(r=>r.model===chosen),'quantity') : null;
    const actual = openingMap.get(tag) || '0';
    openingMap.delete(tag);
    rows.push({item_id,location_id,legacy:legacy.length ? sum(legacy,'quantity') : null,
      register:register.length ? sum(register,'quantity') : null,selected_model:chosen || null,
      expected_opening:expected,database_opening:actual,discrepancy:expected!==actual});
  }
  for (const [tag,actual] of openingMap) rows.push({ key:tag,expected_opening:null,database_opening:actual,discrepancy:true });
  const sourceSkus = [];
  for (const [sku,lines] of group(ctx.stockEvidence,row=>row.item_id)) {
    const buckets = group(lines,row=>row.model);
    const legacy = buckets.has('legacy') ? sum(buckets.get('legacy'),'quantity') : null;
    const register = buckets.has('register') ? sum(buckets.get('register'),'quantity') : null;
    const selected = authority.get(sku) || null;
    sourceSkus.push({ item_id:sku,legacy,register,selected_model:selected,
      overlapping:legacy!==null && register!==null, source_disagreement:legacy!==null && register!==null && legacy!==register });
  }
  const historical = [];
  const legacyEvents = group(ctx.rows('legacy_stock_events').filter(event=>event.source_model==='legacy' && event.item_id),
    event=>event.item_id);
  for (const sku of sourceSkus.filter(row=>row.legacy!==null)) {
    const events = legacyEvents.get(sku.item_id) || [];
    let previous = null;
    let brokenTransitions = 0;
    let withoutBalances = 0;
    for (const event of events) {
      const type = text(event.movement_type).toUpperCase();
      if (event.balance_after===null || event.quantity===null || event.quantity.startsWith('-') || !['IN','OUT'].includes(type)) {
        withoutBalances++;
        previous = null;
        continue;
      }
      if (previous!==null && exactSum([previous,type==='OUT' ? '-'+event.quantity : event.quantity])!==event.balance_after) brokenTransitions++;
      previous = event.balance_after;
    }
    historical.push({item_id:sku.item_id,events:events.length,withoutBalances,brokenTransitions,
      latest_balance:previous,source_snapshot:sku.legacy,
      latest_differs:previous!==null && previous!==sku.legacy});
  }
  const negative = (await db.query(`SELECT item_id,lot_id,quantity::text FROM ${schema}.stock_on_hand WHERE quantity<0`)).rows;
  return { rows,sourceSkus,historical,negativeLots:negative };
}

function bookTotals(postings,headers) {
  const values = new Map();
  for (const line of postings) {
    const header = headers.get(line.journal_id) || line;
    const groupKey = key(line.account_id,header.currency,header.entry_date);
    if (!values.has(groupKey)) values.set(groupKey,[0n,0n]);
    const sums = values.get(groupKey);
    sums[0] += BigInt(line.debit_minor);
    sums[1] += BigInt(line.credit_minor);
  }
  return new Map([...values].map(([k,v])=>[k,v.map(String)]));
}

async function accountsAmounts(db,ctx,controls) {
  const invoices = new Map((await db.query(`SELECT b.*,i.party_id,i.status FROM ${schema}.invoice_balances b
    JOIN ${schema}.invoices i USING(id)`)).rows.map(row=>[row.id,row]));
  const expected = ctx.invoiceEvidence;
  const invoiceRows = [...expected].map(([id,v])=>{
    const r = invoices.get(id);
    const delta = diff(v.outstanding,r?.outstanding_minor);
    return { id,source_total:v.total,source_history_received:v.received,source_outstanding:v.outstanding,
      database_outstanding:r?.outstanding_minor ?? null,delta,unexpected:!r || delta!==null && delta!=='0'
        || (r.total_minor===null ? null : String(r.total_minor)) !== v.total
        || BigInt(r.historical_payment_minor)+BigInt(r.historical_advance_minor)!==BigInt(v.received) };
  });
  for (const [id,row] of invoices) if (!expected.has(id)) invoiceRows.push({id,database_outstanding:row.outstanding_minor,unexpected:true});
  const ledger = (await db.query(`SELECT journal_id,account_id,entry_date::text,currency,debit_minor::text,credit_minor::text
    FROM ${schema}.account_book`)).rows;
  const expectedBook = bookTotals(ctx.rows('journal_postings'),
    new Map(ctx.rows('journal_entries').map(row=>[row.id,row])));
  const dbBook = bookTotals(ledger,new Map());
  const ledgerRows = [];
  for (const tag of new Set([...dbBook.keys(),...expectedBook.keys()])) {
    const a = expectedBook.get(tag) || ['0','0'];
    const b = dbBook.get(tag) || ['0','0'];
    if (a.join(',') !== b.join(',')) ledgerRows.push({ key:tag,source_debit:a[0],source_credit:a[1],db_debit:b[0],db_credit:b[1] });
  }
  const unbalanced = (await db.query(`SELECT journal_id,sum(debit_minor-credit_minor)::text AS imbalance
    FROM ${schema}.account_book GROUP BY journal_id HAVING sum(debit_minor::numeric-credit_minor)<>0 OR count(*)<2`)).rows;
  const duplicatedStatements = (await db.query(`SELECT source_fingerprint,count(*)::integer AS copies
    FROM ${schema}.bank_statement_lines GROUP BY source_fingerprint HAVING count(*)>1`)).rows;
  const unmatchedStatements = (await db.query(`SELECT s.id FROM ${schema}.bank_statement_lines s
    LEFT JOIN ${schema}.bank_reconciliations r ON r.statement_line_id=s.id WHERE r.id IS NULL`)).rows;
  const controlRows = [];
  for (const [number,expectedMinor] of Object.entries(controls?.invoiceOutstandingMinor || {})) {
    const matches = [...invoices.values()].filter(invoice=>invoice.number===number);
    const actual = matches.length===1 ? matches[0].outstanding_minor : null;
    controlRows.push({kind:'invoice',key:number,expected:text(expectedMinor),actual,match:actual===text(expectedMinor)});
  }
  for (const [name,expectedMinor] of Object.entries(controls?.accountClosingMinor || {})) {
    const [currency,accountName] = JSON.parse(name);
    const result = (await db.query(`SELECT COALESCE(sum(debit_minor::numeric-credit_minor),0)::text AS balance
      FROM ${schema}.account_book WHERE currency=$1 AND account_name=$2 AND entry_date<=$3`,[currency,accountName,controls.asOf])).rows[0];
    const head = ctx.rows('account_heads').filter(h=>h.name===accountName);
    const actual = head.length===1 ? result.balance : null;
    controlRows.push({kind:'account',key:name,expected:text(expectedMinor),actual,match:actual===text(expectedMinor)});
  }
  for (const [tag,expectedMinor] of Object.entries(controls?.partyLedgerClosingMinor || {})) {
    const [currency,partyId] = JSON.parse(tag);
    const result = (await db.query(`SELECT COALESCE(sum(debit_minor::numeric-credit_minor),0)::text AS balance
      FROM ${schema}.party_ledger WHERE currency=$1 AND party_id=$2 AND entry_date<=$3`,[currency,partyId,controls.asOf])).rows[0];
    const actual = ctx.has('parties',partyId) ? result.balance : null;
    controlRows.push({kind:'party',key:tag,expected:text(expectedMinor),actual,match:actual===text(expectedMinor)});
  }
  return {invoiceRows,ledgerRows,unbalanced,duplicatedStatements,unmatchedStatements,controlRows,hasControls:Boolean(controls)};
}

export async function reconcile(db,ctx,controls = null,{additional}={}) {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const {rows:[run]} = await db.query(`SELECT applied_at FROM ${schema}.import_runs WHERE snapshot_sha=$1`,[ctx.snapshotSha]);
    const {rows:issues} = await db.query(`SELECT area,severity,code,source_key,detail FROM ${schema}.import_issues WHERE snapshot_sha=$1`,[ctx.snapshotSha]);
    const merged = new Map([...ctx.issues.values(),...issues].map(x=>[key(x.area,x.severity,x.code,x.source_key,x.detail),x]));
    const source = await sourceCheck(db,ctx);
    const typed = await typedCheck(db,ctx);
    const inventory = await inventoryAmounts(db,ctx);
    const accounts = await accountsAmounts(db,ctx,controls);
    const extensions = additional ? await additional(db,ctx) : undefined;
    await db.query('COMMIT');
    return {snapshot_sha:ctx.snapshotSha,applied:Boolean(run?.applied_at),issues:[...merged.values()],source,typed,inventory,accounts,
      ...(extensions ? {extensions} : {})};
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export function reportText(result) {
  const {inventory:i,accounts:a}=result;
  const mismatch = lines=>lines.filter(row=>row.discrepancy || row.unexpected || row.match===false).length;
  const concerns = area=>result.issues.filter(r=>r.area===area && r.severity==='blocked').length;
  const inventory = [
    '# Inventory reconciliation', '', 'Baseline applied | '+(result.applied?'yes':'no'), '',
    '| Check | Count |','| --- | ---: |',
    '| SKUs with source balances | '+i.sourceSkus.length+' |',
    '| SKUs represented in both stock models | '+i.sourceSkus.filter(r=>r.overlapping).length+' |',
    '| Overlapping SKUs with different totals | '+i.sourceSkus.filter(r=>r.source_disagreement).length+' |',
    '| SKU/location opening mismatches or unresolved authority | '+mismatch(i.rows)+' |',
    '| Legacy history runs with arithmetic breaks or final balance differences | '+i.historical.filter(r=>r.brokenTransitions || r.latest_differs).length+' |',
    '| Legacy balance SKUs without a complete history chain | '+i.historical.filter(r=>!r.events || r.withoutBalances).length+' |',
    '| Negative database lots | '+i.negativeLots.length+' |',
    '| Blocking inventory issues | '+concerns('inventory')+' |','',
    'Opening checks compare only the approved source with PostgreSQL opening movements. Legacy movement logs and unselected source balances are retained as separate evidence.',
  ];
  const accounts = [
    '# Accounts reconciliation','', 'Baseline applied | '+(result.applied?'yes':'no'),'',
    '| Check | Count |','| --- | ---: |',
    '| Invoice balance comparisons | '+a.invoiceRows.length+' |',
    '| Missing invoices or outstanding/amount mismatches | '+mismatch(a.invoiceRows)+' |',
    '| Head/currency/date debit-credit differences | '+a.ledgerRows.length+' |',
    '| Unbalanced posted journals | '+a.unbalanced.length+' |',
    '| Duplicate bank statement fingerprints | '+a.duplicatedStatements.length+' |',
    '| Bank statement lines without reconciliation records | '+a.unmatchedStatements.length+' |',
    '| Independent owner controls checked | '+a.controlRows.length+' |',
    '| Independent owner control mismatches | '+mismatch(a.controlRows)+' |',
    '| Blocking Accounts issues | '+concerns('accounts')+' |','',
    a.hasControls ? 'Independent controls were supplied. Review differences using the private result.'
      : 'Independent owner controls were not supplied. These counts compare the decoded source with the staging database.',
  ];
  return {inventory:inventory.join('\n')+'\n',accounts:accounts.join('\n')+'\n'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([snapshotPath,policyPath,outdir,drivePath,controlsPath,...extra])=>{
  if (!snapshotPath || !policyPath || !outdir || extra.length) {
    stop('Usage: node reconcile.mjs <snapshot.json> <policy.json> <new-private-results-directory> [drive.json|-] [controls.json]');
  }
  const inputs = await Promise.all([readJson(snapshotPath),readJson(policyPath),
    drivePath && drivePath!=='-' ? readJson(drivePath) : null,bundledReference()]);
  const controls = controlsPath ? await readJson(controlsPath) : null;
  if (controls && controls.format!=='retina-controls-v1') stop('Invalid versioned finance controls file.');
  const ctx = buildPlan(...inputs);
  const db = await openStaging({readOnly:true});
  try {
    const result = await reconcile(db,ctx,controls);
    const formatted = reportText(result);
    await mkdir(outdir,{recursive:true});
    await saveJson(join(outdir,'validation-private.json'),result);
    await writeFile(join(outdir,'INVENTORY_RECONCILIATION.md'),formatted.inventory,{flag:'wx'});
    await writeFile(join(outdir,'ACCOUNTS_RECONCILIATION.md'),formatted.accounts,{flag:'wx'});
    console.log('Reconciliation reports written. Run applied: %s.',result.applied?'yes':'no');
    if (!result.applied || result.issues.some(x=>x.severity==='blocked') || result.source.discrepancies.length
      || result.typed.some(t=>t.discrepancies.length) || result.inventory.rows.some(r=>r.discrepancy) || result.inventory.negativeLots.length
      || result.accounts.ledgerRows.length || result.accounts.invoiceRows.some(r=>r.unexpected) || result.accounts.unbalanced.length
      || result.accounts.duplicatedStatements.length || result.accounts.controlRows.some(r=>!r.match)) process.exitCode=2;
  } finally { await db.end(); }
});
