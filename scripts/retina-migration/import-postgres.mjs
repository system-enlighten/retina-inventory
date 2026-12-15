import { hash, main, readJson, schema, stop } from './common.mjs';
import { buildPlan, bundledReference } from './plan.mjs';
import { openStaging } from './postgres.mjs';
import { pathToFileURL } from 'node:url';

const name = value => {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw Error('Invalid internal identifier');
  return '"' + value + '"';
};
const qualified = table => schema+'.'+name(table);

async function validateTables(db,ctx) {
  const tables = new Set((await db.query(
    'SELECT table_name FROM information_schema.tables WHERE table_schema=$1 AND table_type=\'BASE TABLE\'',[schema]
  )).rows.map(r=>r.table_name));
  for (const table of ctx.entities.keys()) if (!tables.has(table)) throw Error('Schema mismatch');
}

async function tableOrder(db,tables) {
  const {rows} = await db.query(`
    SELECT child.relname AS child, parent.relname AS parent
    FROM pg_constraint c JOIN pg_class child ON child.oid=c.conrelid
      JOIN pg_class parent ON parent.oid=c.confrelid
    WHERE c.contype='f' AND c.connamespace='retina_inventory'::regnamespace AND child.oid<>parent.oid
  `);
  const pending = new Set(tables);
  const order = [];
  while (pending.size) {
    const ready = [...pending].filter(t=>!rows.some(r=>r.child===t && pending.has(r.parent)));
    if (!ready.length) throw Error('Unresolvable migration dependencies');
    for (const table of ready) { order.push(table); pending.delete(table); }
  }
  return order;
}

async function saveIssues(db,ctx) {
  for (const i of ctx.issues.values()) {
    await db.query(`INSERT INTO ${schema}.import_issues
      (snapshot_sha,issue_key,area,severity,code,source_key,detail) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT DO NOTHING`,[ctx.snapshotSha,i.issue_key,i.area,i.severity,i.code,i.source_key,i.detail]);
  }
}

async function storeEvidence(db,ctx) {
  const run = await db.query(`INSERT INTO ${schema}.import_runs (snapshot_sha,source_manifest,policy_sha)
    VALUES ($1,$2::jsonb,$3) ON CONFLICT DO NOTHING RETURNING snapshot_sha`,
  [ctx.snapshotSha,JSON.stringify(ctx.manifest),ctx.policySha]);
  if (!run.rows.length) return;
  for (let start=0;start<ctx.records.length;start+=500) {
    const batch = ctx.records.slice(start,start+500).map(r=>({
      source_kind:r.kind,source_key:r.key,payload:r.payload,payload_sha:hash(r.payload),
    }));
    await db.query(`INSERT INTO ${schema}.source_records (snapshot_sha,source_kind,source_key,payload,payload_sha)
      SELECT $1,s.source_kind,s.source_key,s.payload,s.payload_sha
      FROM jsonb_to_recordset($2::jsonb) AS s(source_kind text,source_key text,payload jsonb,payload_sha text)`,
    [ctx.snapshotSha,JSON.stringify(batch)]);
  }
  await db.query(`UPDATE ${schema}.import_runs SET completed_at=now() WHERE snapshot_sha=$1`,[ctx.snapshotSha]);
}

async function insertTyped(db,ctx) {
  await validateTables(db,ctx);
  const order = await tableOrder(db,ctx.entities.keys());
  let hadErrors = false;
  for (const table of order) {
    for (const item of ctx.entities.get(table).values()) {
      const cols = Object.keys(item.row);
      const parameters = cols.map((_,i)=>'$'+(i+1));
      const values = cols.map(col=> {
        const value = item.row[col];
        return value && typeof value === 'object' ? JSON.stringify(value) : value;
      });
      await db.query('SAVEPOINT retina_row');
      try {
        await db.query(`INSERT INTO ${qualified(table)} (${cols.map(name).join(',')}) VALUES (${parameters.join(',')})`,values);
        await db.query(`INSERT INTO ${schema}.import_entities
          (table_name,entity_id,source_key,normalized_sha,first_snapshot_sha) VALUES ($1,$2,$3,$4,$5)`,
        [table,item.row.id,item.sourceKey,item.fingerprint,ctx.snapshotSha]);
      } catch (err) {
        hadErrors = true;
        await db.query('ROLLBACK TO SAVEPOINT retina_row');
        const code = /^[0-9A-Z]{5}$/.test(err.code || '') ? err.code : 'error';
        ctx.issue(item.area,'blocked','database-constraint-rejected',item.sourceKey,'Normalized table '+table+' rejected the row ('+code+'). No typed batch was committed.');
      } finally {
        await db.query('RELEASE SAVEPOINT retina_row');
      }
    }
  }
  if (hadErrors) return false;
  for (const journal of ctx.postedJournals) {
    await db.query(`UPDATE ${schema}.journal_entries SET posted=true WHERE id=$1`,[journal]);
  }
  try {
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
  } catch {
    ctx.issue('accounts','blocked','deferred-constraint-rejected','journals','A posted journal violated a deferred integrity constraint. No typed batch was committed.');
    return false;
  }
  return true;
}

export async function importPlan(db,ctx,apply) {
  await db.query('BEGIN');
  try {
    await db.query('SELECT pg_advisory_xact_lock(2668791901746)');
    await storeEvidence(db,ctx);
    const run = await db.query(`SELECT snapshot_sha FROM ${schema}.import_runs WHERE applied_at IS NOT NULL`);
    if (apply && run.rows[0]?.snapshot_sha === ctx.snapshotSha) {
      await db.query('COMMIT');
      return 'already-applied';
    }
    if (apply && run.rows.length) {
      ctx.issue('data','blocked','baseline-already-applied','staging','Use a fresh staging schema/project for a different baseline. Existing ledgers were left intact.');
    }
    let result = 'evidence-only';
    const blocked = () => [...ctx.issues.values()].some(i=>i.severity==='blocked');
    if (apply && !blocked()) {
      await db.query('SAVEPOINT retina_typed');
      if (await insertTyped(db,ctx)) {
        await db.query(`UPDATE ${schema}.import_runs SET applied_at=now() WHERE snapshot_sha=$1`,[ctx.snapshotSha]);
        result = 'applied';
      } else await db.query('ROLLBACK TO SAVEPOINT retina_typed');
      await db.query('RELEASE SAVEPOINT retina_typed');
    }
    await saveIssues(db,ctx);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main(async ([mode,snapshotPath,policyPath,drivePath,...extra])=>{
  if (!['--evidence','--apply'].includes(mode) || !snapshotPath || !policyPath || extra.length) {
    stop('Usage: node import-postgres.mjs <--evidence|--apply> <snapshot.json> <policy.json> [drive.json]');
  }
  const inputs = await Promise.all([readJson(snapshotPath),readJson(policyPath),drivePath ? readJson(drivePath) : null,bundledReference()]);
  const ctx = buildPlan(...inputs);
  const db = await openStaging();
  try {
    const result = await importPlan(db,ctx,mode==='--apply');
    console.log('Retina import %s. Private evidence run %s. %d issue(s).',result,ctx.snapshotSha,ctx.issues.size);
    if (mode==='--apply' && result==='evidence-only') process.exitCode=2;
  } finally { await db.end(); }
});
