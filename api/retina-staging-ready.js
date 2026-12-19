import { checkStagingDatabase } from '../server/retina/database.js';

export function createStagingReadyHandler({environment=()=>process.env.VERCEL_ENV,check=()=>checkStagingDatabase()}={}) {
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if (req.method!=='GET') return res.status(405).json({error:'GET required'});
    if (environment()!=='preview') return res.status(404).json({error:'Not found'});
    try {
      const {databaseConnected,baselineReady,dataset}=await check();
      return res.status(baselineReady?200:503).json({environment:'retina-staging-preview',databaseConnected,baselineReady,
        ...(dataset==='synthetic-only'?{dataset}:{})});
    } catch (error) {
      console.error('Retina staging connectivity probe failed',error.code || error.name);
      return res.status(503).json({environment:'retina-staging-preview',databaseConnected:false,baselineReady:false});
    }
  };
}

export default createStagingReadyHandler();
