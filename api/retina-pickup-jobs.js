import { runtimeDatabase } from '../server/retina/database.js';
import { authorizedCron,drainPickupJobs,stagingSender } from '../server/retina/pickup-jobs.js';

export function createPickupJobHandler({database=runtimeDatabase,send=stagingSender,secret=()=>process.env.CRON_SECRET}={}) {
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if (req.method!=='GET') return res.status(405).json({error:'GET required'});
    if (!authorizedCron(req.headers.authorization,secret())) return res.status(401).json({error:'Unauthorized'});
    if (send===stagingSender && (!process.env.RETINA_STAGING_NOTIFICATION_URL?.startsWith('https://')
      || !process.env.RETINA_STAGING_NOTIFICATION_TOKEN || !process.env.RETINA_STAGING_PICKUP_RECIPIENT)) {
      return res.status(503).json({error:'Staging notification delivery is not configured.'});
    }
    try { return res.json(await drainPickupJobs(await database(),send)); }
    catch (error) {
      console.error('Retina pickup job failed',error.code || error.name);
      return res.status(503).json({error:'Pickup job unavailable'});
    }
  };
}

export default createPickupJobHandler();
