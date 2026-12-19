import { createHash } from 'node:crypto';
import pg from 'pg';

const synthetic = process.env.VERCEL_ENV==='preview' && process.env.RETINA_STAGING_DATASET==='synthetic-only';
export const schema = synthetic ? 'retina_synthetic_uat' : 'retina_inventory';
let pool;
export class HttpError extends Error {
  constructor(status,message) {
    super(message);
    this.status=status;
  }
}
export const digest = value=>createHash('sha256').update(stableJson(value)).digest('hex');
function stableJson(value) {
  if (Array.isArray(value)) return '['+value.map(stableJson).join(',')+']';
  if (value && typeof value==='object') return '{'+Object.keys(value).sort()
    .filter(key=>value[key]!==undefined).map(key=>JSON.stringify(key)+':'+stableJson(value[key])).join(',')+'}';
  return JSON.stringify(value ?? null);
}
export const same = (a,b)=>stableJson(a)===stableJson(b);

function getPool() {
  if (pool) return pool;
  const raw = process.env[synthetic?'RETINA_STAGING_UAT_RUNTIME_DATABASE_URL':'RETINA_STAGING_RUNTIME_DATABASE_URL'];
  const ref = process.env.RETINA_STAGING_PROJECT_REF;
  if (!raw || !/^[a-z0-9]{20}$/.test(ref || '') || process.env.VERCEL_ENV==='production'
      || ref===process.env.RETINA_PRODUCTION_PROJECT_REF) throw new HttpError(503,'Retina staging database is unavailable.');
  const url = new URL(raw);
  const direct = url.hostname==='db.'+ref+'.supabase.co';
  const pooler = /^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(url.hostname)
    && decodeURIComponent(url.username).endsWith('.'+ref);
  if (!['postgres:','postgresql:'].includes(url.protocol) || (!direct && !pooler)
    || url.pathname!=='/postgres' || url.search || url.hash) throw new HttpError(503,'Retina staging database configuration is invalid.');
  if (synthetic && (ref!=='ecfgfaoogufwbojzyzra' || decodeURIComponent(url.username)!==
      (pooler ? 'retina_uat_runtime.'+ref : 'retina_uat_runtime'))) {
    throw new HttpError(503,'Retina synthetic database must use its isolated runtime role.');
  }
  const ca = process.env.RETINA_STAGING_RUNTIME_DB_CA?.replace(/\\n/g,'\n') || undefined;
  pool = new pg.Pool({connectionString:raw,max:3,connectionTimeoutMillis:4000,idleTimeoutMillis:10000,
    application_name:'retina-vercel-staging',ssl:{rejectUnauthorized:true,ca}});
  pool.on('error',err=>console.error('Retina idle PostgreSQL connection failed',err.code || err.name));
  return pool;
}

export async function runtimeDatabase() {
  const database = getPool();
  if (!(await checkStagingDatabase(database)).baselineReady) {
    throw new HttpError(503,'Retina staging baseline is unavailable.');
  }
  return database;
}

export async function checkStagingDatabase(database=getPool()) {
  const {rows:[marker]}=await database.query(`SELECT marker.project_ref,marker.purpose,
    EXISTS (SELECT 1 FROM ${schema}.api_bootstrap WHERE singleton) AS baseline_ready
    FROM ${schema}.migration_environment marker WHERE marker.singleton`);
  if (marker?.project_ref!==process.env.RETINA_STAGING_PROJECT_REF ||
      marker?.purpose!==(synthetic?'retina-inventory-synthetic-uat':'retina-inventory-staging')) {
    throw new HttpError(503,'Retina staging database marker is unavailable.');
  }
  return {databaseConnected:true,baselineReady:Boolean(marker.baseline_ready),...(synthetic?{dataset:'synthetic-only'}:{})};
}

export async function transaction(db,run) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    await tx.query("SET LOCAL statement_timeout='20s'");
    await tx.query("SET LOCAL lock_timeout='7s'");
    await tx.query("SET LOCAL TIME ZONE 'UTC'");
    const result = await run(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(()=>{});
    if (['40001','40P01','55P03'].includes(error.code)) throw new HttpError(409,'Data changed elsewhere. Reload and retry.');
    throw error;
  } finally { await tx.release(); }
}

function split(state) {
  const properties={};
  const collections=[];
  const records=[];
  for (const [collection,rows] of Object.entries(state || {})) {
    if (!Array.isArray(rows)) { properties[collection]=rows; continue; }
    collections.push(collection);
    const seen=new Set();
    rows.forEach((payload,ordinal)=>{
      const sourceId = payload?.id ?? payload?.key ?? payload?.ref;
      const identity = JSON.stringify(sourceId ?? ['position',ordinal]);
      const record_key = seen.has(identity) ? JSON.stringify(['duplicate',sourceId,ordinal]) : identity;
      seen.add(identity);
      records.push({collection,record_key,ordinal,payload});
    });
  }
  return {properties,collections,records};
}

export async function readRegister(db,domain,{lock=false,collections=null,publishedOnly=false}={}) {
  if (lock) {
    await db.query(`SELECT domain FROM ${schema}.api_registers WHERE domain=$1 FOR UPDATE`,[domain]);
  }
  const result=await db.query(`SELECT r.revision,r.properties,r.collections,
     COALESCE(jsonb_agg(jsonb_build_array(n.collection,n.payload) ORDER BY n.collection,n.ordinal,n.record_key)
       FILTER (WHERE n.record_key IS NOT NULL),'[]'::jsonb) AS records
     FROM ${schema}.api_registers r LEFT JOIN ${schema}.api_register_records n
       ON n.domain=r.domain AND ($2::text[] IS NULL OR n.collection=ANY($2))
       AND (NOT $3::boolean OR n.collection<>'productIntakes' OR n.payload->>'stage'='Published')
     WHERE r.domain=$1 GROUP BY r.domain`,[domain,collections,publishedOnly]);
  const row=result.rows[0];
  if (!row) throw new HttpError(503,'Retina register is not initialized.');
  const state=collections ? {name:row.properties.name,currency:row.properties.currency} : {...row.properties};
  const allowed=collections && new Set(collections);
  for (const collection of row.collections.filter(key=>!allowed || allowed.has(key))) Object.defineProperty(state,collection,{
    value:[],enumerable:true,writable:true,configurable:true,
  });
  for (const [collection,record] of row.records) state[collection].push(record);
  return {revision:Number(row.revision),state};
}

export async function writeRegister(tx,domain,state,expected,{initialRevision,previousState}={}) {
  const {properties,collections,records}=split(state);
  const generation=initialRevision ?? expected+1;
  const changed = initialRevision!==undefined
    ? await tx.query(`INSERT INTO ${schema}.api_registers(domain,revision,properties,collections) VALUES($1,$2,$3::jsonb,$4)`,
      [domain,generation,JSON.stringify(properties),collections])
    : await tx.query(`UPDATE ${schema}.api_registers SET revision=$2,properties=$3::jsonb,collections=$4
       WHERE domain=$1 AND revision=$5 RETURNING domain`,[domain,generation,JSON.stringify(properties),collections,expected]);
  if (changed.rowCount!==1) throw new HttpError(409,'A newer revision is saved. Reload and retry.');
  if (previousState!==undefined) {
    const identity=row=>JSON.stringify([row.collection,row.record_key]);
    const old=new Map(split(previousState).records.map(row=>[identity(row),row]));
    const changedRecords=records.filter(row=>{
      const id=identity(row);
      const prior=old.get(id);
      old.delete(id);
      return !prior || prior.ordinal!==row.ordinal || !same(prior.payload,row.payload);
    });
    const removed=[...old.values()].map(({collection,record_key})=>({collection,record_key}));
    if (removed.length) await tx.query(`DELETE FROM ${schema}.api_register_records r
      USING jsonb_to_recordset($2::jsonb) AS previous(collection text,record_key text)
      WHERE r.domain=$1 AND (r.collection,r.record_key)=(previous.collection,previous.record_key)`,
      [domain,JSON.stringify(removed)]);
    if (changedRecords.length) await tx.query(`INSERT INTO ${schema}.api_register_records AS current
      (domain,collection,record_key,ordinal,payload)
      SELECT $1,collection,record_key,ordinal,payload
      FROM jsonb_to_recordset($2::jsonb) AS changed(collection text,record_key text,ordinal int,payload jsonb)
      ON CONFLICT(domain,collection,record_key) DO UPDATE SET ordinal=excluded.ordinal,payload=excluded.payload`,
      [domain,JSON.stringify(changedRecords)]);
    return generation;
  }
  const input=JSON.stringify(records);
  await tx.query(`WITH incoming AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) v(collection text,record_key text,ordinal int,payload jsonb)
  ), cleared AS (
    DELETE FROM ${schema}.api_register_records r WHERE r.domain=$1
      AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.collection=r.collection AND i.record_key=r.record_key)
  )
  INSERT INTO ${schema}.api_register_records AS current (domain,collection,record_key,ordinal,payload)
  SELECT $1,collection,record_key,ordinal,payload FROM incoming
  ON CONFLICT(domain,collection,record_key) DO UPDATE SET ordinal=excluded.ordinal,payload=excluded.payload
  WHERE (current.ordinal,current.payload) IS DISTINCT FROM (excluded.ordinal,excluded.payload)`,[domain,input]);
  return generation;
}

export async function once(tx,scope,key,input,run) {
  if (!key || key.length>200) throw new HttpError(400,'A valid operation reference is required.');
  const fingerprint=digest(input);
  const inserted=await tx.query(`INSERT INTO ${schema}.api_requests(scope,request_key,fingerprint)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING scope`,[scope,key,fingerprint]);
  if (!inserted.rowCount) {
    const {rows:[previous]}=await tx.query(`SELECT fingerprint,response FROM ${schema}.api_requests WHERE scope=$1 AND request_key=$2`,[scope,key]);
    if (!previous || previous.fingerprint!==fingerprint) throw new HttpError(409,'Operation reference was already used for a different request.');
    return {value:previous.response,replayed:true};
  }
  const value=await run();
  await tx.query(`UPDATE ${schema}.api_requests SET response=$3::jsonb WHERE scope=$1 AND request_key=$2`,
  [scope,key,JSON.stringify(value)]);
  return {value,replayed:false};
}
