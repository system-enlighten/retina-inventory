import crypto from 'node:crypto';
import { HttpError,schema,transaction } from './database.js';

export function authorizedCron(value,secret) {
  if (typeof value!=='string' || typeof secret!=='string' || secret.length<16) return false;
  const hash=input=>crypto.createHash('sha256').update(input).digest();
  return crypto.timingSafeEqual(hash(value),hash('Bearer '+secret));
}

export async function stagingSender(job) {
  const {RETINA_STAGING_NOTIFICATION_URL:url,RETINA_STAGING_NOTIFICATION_TOKEN:token,
    RETINA_STAGING_PICKUP_RECIPIENT:recipient}=process.env;
  if (!url || !url.startsWith('https://') || !token || !recipient) throw new HttpError(503,'Staging notification delivery is not configured.');
  const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':'retina-pickup-'+job.id},
    body:JSON.stringify({kind:job.kind,to:recipient,...job.payload})});
  if (!response.ok) throw new Error('Notification delivery failed');
}

export async function drainPickupJobs(db,send,{limit=3}={}) {
  const token=crypto.randomUUID();
  const jobs=await transaction(db,async tx=>{
    const {rows}=await tx.query(`WITH due AS (
      SELECT id FROM ${schema}.api_notification_outbox
      WHERE sent_at IS NULL AND failed_at IS NULL AND available_at<=now() AND (lease_until IS NULL OR lease_until<now())
      ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT $1
    ) UPDATE ${schema}.api_notification_outbox o SET lease_until=now()+interval '5 minutes',lease_token=$2,attempts=attempts+1
      FROM due WHERE o.id=due.id RETURNING o.id,o.payload,o.kind,o.attempts`,[limit,token]);
    return rows;
  });
  let sent=0;
  for (const job of jobs) {
    try {
      await send(job);
      await db.query(`UPDATE ${schema}.api_notification_outbox SET sent_at=now(),lease_until=NULL,lease_token=NULL
        WHERE id=$1 AND lease_token=$2`,[job.id,token]);
      sent++;
    } catch {
      await db.query(`UPDATE ${schema}.api_notification_outbox SET lease_until=NULL,lease_token=NULL,
        available_at=now()+make_interval(mins=>least(60,attempts*attempts)),
        failed_at=CASE WHEN attempts>=8 THEN now() ELSE NULL END WHERE id=$1 AND lease_token=$2`,[job.id,token]);
    }
  }
  return {ok:true,claimed:jobs.length,sent};
}
