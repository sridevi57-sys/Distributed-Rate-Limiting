const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
const redis = require('../config/redis');
const Policy = require('./PolicyService');
const Workloads = require('./Workloads');
const jobs=new Map();
const LOCK='bg:research:lock';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function replay(job,mode,repeat) {
  const run=crypto.randomUUID();
  const tokens=new Map(job.config.clients.map(c=>[c.id,jwt.sign({purpose:'research',run,client:c.id,mode,policy:job.policy,algorithm:job.config.algorithm,baseLimit:job.config.baseLimit,window:job.config.window},process.env.JWT_SECRET,{audience:'behaviorguard-traffic',expiresIn:'15m'})]));
  const started=performance.now(); let cursor=0;
  const rows=[];
  // Fixed target is operator configured, never supplied through the API.
  const base=process.env.TRAFFIC_TARGET_URL || `http://127.0.0.1:${process.env.PORT || 3000}`;
  async function worker() {
    while(!job.cancelled && cursor<job.workload.length) {
      const event=job.workload[cursor++];
      while(!job.cancelled && performance.now()-started<event.offset) await sleep(Math.min(100,event.offset-(performance.now()-started)));
      if(job.cancelled)break;
      const send=performance.now();
      let row={...event,mode,repeat,run,lagMs:Math.max(0,send-started-event.offset),status:0,instance:null,score:null,quota:null,decisionMs:null};
      try {
        const response=await fetch(new URL(event.endpoint,base),{headers:{'x-bg-traffic':tokens.get(event.client)},signal:AbortSignal.timeout(4000),redirect:'error'});
        await response.arrayBuffer();
        const encoded=response.headers.get('x-bg-decision');
        const decision=encoded?JSON.parse(Buffer.from(encoded,'base64url').toString()):null;
        row={...row,status:response.status,instance:response.headers.get('x-serving-instance'),score:decision?.behavior.score ?? null,quota:decision?.limit ?? null,remaining:decision?.remaining ?? null,decisionMs:decision?.decisionMs ?? null,decision};
      } catch (error) { row.error=error.name; }
      row.latency=performance.now()-send;
      rows.push(row); job.outcomes.push(row);
      if(job.outcomes.length>200)job.outcomes.shift();
      job.completed++;
    }
  }
  await Promise.all(Array.from({length:job.config.concurrency},worker));
  rows.sort((a,b)=>a.index-b.index);
  return {mode,repeat,run,elapsedMs:performance.now()-started,summary:Workloads.summarize(rows,performance.now()-started,job.policy),rows};
}

async function execute(job) {
  const heartbeat=setInterval(()=>redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('EXPIRE',KEYS[1],30) end return 0",1,LOCK,job.id).then(ok=>{if(!ok)job.cancelled=true;}).catch(()=>{job.cancelled=true;}),10000);
  try {
    const count=job.config.experiment?job.config.repeats:1;
    for(let repeat=0;repeat<count && !job.cancelled;repeat++) {
      const modes=job.config.experiment?(repeat%2?['adaptive','static']:['static','adaptive']):[job.config.mode];
      for(const mode of modes) {
        if(job.cancelled)break;
        job.currentMode=mode; job.trials.push(await replay(job,mode,repeat));
        await pool.query('UPDATE research_runs SET result=$2 WHERE id=$1',[job.id,JSON.stringify(snapshot(job,true))]);
      }
    }
    job.status=job.cancelled?'stopped':'completed';
  } catch(error) { job.status='failed';job.error=error.message; }
  finally {
    clearInterval(heartbeat);
    job.variability=Workloads.variability(job.trials);
    await pool.query('UPDATE research_runs SET status=$2,result=$3 WHERE id=$1',[job.id,job.status,JSON.stringify(snapshot(job,true))]).catch(()=>{job.error='Result persistence failed';job.status='failed';});
    await redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",1,LOCK,job.id).catch(()=>{});
  }
}
function snapshot(j,full=false) { return {id:j.id,status:j.status,config:j.config,policy:j.policy,workloadHash:j.workloadHash,completed:j.completed,expected:j.expected,currentMode:j.currentMode,error:j.error,outcomes:j.outcomes,trials:j.trials.map(t=>full?t:{...t,rows:undefined}),variability:j.variability}; }
async function start(input) {
  const config=Workloads.schema.parse(input);
  const id=crypto.randomUUID();
  if(!await redis.set(LOCK,id,'EX',30,'NX')) { const e=new Error('A workload is already running');e.status=409;throw e; }
  try {
    const policy=await Policy.get();
    const workload=Workloads.schedule(config);
    const job={id,config,policy,workload,workloadHash:crypto.createHash('sha256').update(JSON.stringify(workload)).digest('hex'),status:'running',trials:[],outcomes:[],completed:0,expected:workload.length*(config.experiment?config.repeats*2:1),cancelled:false};
    await pool.query('INSERT INTO research_runs(id,status,config) VALUES($1,$2,$3)',[id,'running',config]);
    for(const [key,j] of jobs)if(j.status!=='running')jobs.delete(key);
    jobs.set(id,job); execute(job).catch(()=>{}); return snapshot(job);
  } catch(error) { await redis.del(LOCK);throw error; }
}
async function get(id,full=false) {
  if(jobs.has(id))return snapshot(jobs.get(id),full);
  const row=await pool.query('SELECT * FROM research_runs WHERE id=$1',[id]);
  if(!row.rows[0])return null;
  const result={...row.rows[0].result,id,status:row.rows[0].status,config:row.rows[0].config};
  if(result.status==='running' && await redis.get(LOCK)!==id)result.status='interrupted';
  if(!full)result.trials=result.trials?.map(t=>({...t,rows:undefined}));
  return result;
}
function stop(id) { const j=jobs.get(id); if(j)j.cancelled=true;return Boolean(j); }
module.exports={start,get,stop,snapshot};
