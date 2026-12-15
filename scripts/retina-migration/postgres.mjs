import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { stop } from './common.mjs';

export async function openStaging({readOnly = false} = {}) {
  const projectRef = process.env.RETINA_STAGING_PROJECT_REF;
  const productionRef = process.env.RETINA_PRODUCTION_PROJECT_REF;
  const raw = process.env[readOnly ? 'RETINA_STAGING_RECONCILE_URL' : 'RETINA_STAGING_DATABASE_URL'];
  if (!/^[a-z0-9]{20}$/.test(projectRef || '') || !raw || projectRef === productionRef) {
    stop('Configure a distinct Retina staging project and a staging database URL.');
  }
  let url;
  try { url = new URL(raw); } catch { stop('Invalid staging database URL.'); }
  const direct = url.hostname === 'db.'+projectRef+'.supabase.co';
  const pooler = /^(?:[a-z0-9-]+\.)+pooler\.supabase\.com$/.test(url.hostname)
    && decodeURIComponent(url.username).endsWith('.'+projectRef);
  if (!['postgres:','postgresql:'].includes(url.protocol) || (!direct && !pooler)
    || url.pathname !== '/postgres' || url.search || url.hash) {
    stop('Database URL must target the declared Supabase staging project, with TLS configured separately.');
  }
  const caPath = process.env.RETINA_STAGING_DB_CA_FILE;
  const ca = caPath ? await readFile(caPath,'utf8') : undefined;
  const client = new pg.Client({connectionString:raw,ssl:{rejectUnauthorized:true,ca},connectionTimeoutMillis:10000,
    application_name:readOnly ? 'retina-reconciliation' : 'retina-migration'});
  try {
    await client.connect();
    if (readOnly) await client.query('SET default_transaction_read_only = on');
    await client.query("SET TIME ZONE 'UTC'");
    const {rows} = await client.query('SELECT project_ref,purpose FROM retina_inventory.migration_environment WHERE singleton');
    if (rows[0]?.project_ref !== projectRef || rows[0]?.purpose !== 'retina-inventory-staging') {
      stop('The database is missing the matching staging marker.');
    }
    return client;
  } catch {
    await client.end().catch(()=>{});
    stop('Could not verify the staging connection, staging marker, TLS trust, or database grants.');
  }
}
