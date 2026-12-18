const router=require('express').Router();
const { z }=require('zod');
const Research=require('../services/ResearchService');
const {pool}=require('../db');
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
router.get('/',wrap(async(req,res)=>res.json((await pool.query('SELECT id,created_at,status,config FROM research_runs ORDER BY created_at DESC LIMIT 50')).rows)));
router.post('/',wrap(async(req,res)=>{
  try { res.status(202).json(await Research.start(req.body)); }
  catch(e){if(e instanceof z.ZodError)return res.status(400).json({error:'Invalid workload',details:e.issues});throw e;}
}));
router.use('/:id',(req,res,next)=>z.uuid().safeParse(req.params.id).success?next():res.status(400).json({error:'Invalid run id'}));
router.get('/:id',wrap(async(req,res)=>{const value=await Research.get(req.params.id);res.status(value?200:404).json(value||{error:'Run not found'});}));
router.post('/:id/stop',wrap(async(req,res)=>res.status(Research.stop(req.params.id)?200:409).json({message:'Stop requested; active HTTP calls finish within four seconds'})));
router.get('/:id/export',wrap(async(req,res)=>{
  const value=await Research.get(req.params.id,true);
  if(!value)return res.status(404).json({error:'Run not found'});
  if(req.query.format!=='csv')return res.attachment(`${req.params.id}.json`).json(value);
  const columns=['repeat','mode','run','index','client','endpoint','label','phase','offset','status','latency','lagMs','score','quota','remaining','instance','decisionMs'];
  const escape=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  res.attachment(`${req.params.id}.csv`).type('text/csv').send([columns.join(','),...(value.trials||[]).flatMap(t=>t.rows.map(r=>columns.map(k=>escape(r[k])).join(',')))].join('\n'));
}));
module.exports=router;
