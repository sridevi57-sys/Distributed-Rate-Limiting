const { z } = require('zod');
const profiles = ['normal','high-volume','burst','repeated','abusive'];
const schema = z.object({
  duration: z.number().int().min(2).max(120).default(10),
  concurrency: z.number().int().min(1).max(20).default(5),
  seed: z.number().int().min(1).max(2147483647).default(42),
  repeats: z.number().int().min(1).max(5).default(3),
  experiment: z.boolean().default(false),
  mode: z.enum(['static','adaptive']).default('adaptive'),
  algorithm: z.enum(['fixed','sliding','luaSliding','tokenBucket']).default('luaSliding'),
  baseLimit: z.number().int().min(1).max(10000).default(100),
  window: z.number().int().min(1).max(120).default(10),
  clients: z.array(z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/), profile: z.enum(profiles), endpoint: z.enum(['/hello','/expensive']).default('/hello'), rps: z.number().int().min(1).max(50) }).strict()).min(1).max(5),
}).strict().superRefine((c, ctx) => {
  if (new Set(c.clients.map(x => x.id)).size !== c.clients.length) ctx.addIssue({code:'custom',message:'Client identities must be unique'});
  if (c.clients.reduce((n,x)=>n+x.rps,0)>100) ctx.addIssue({code:'custom',message:'Total rate must be at most 100 RPS'});
});

function schedule(config) {
  let state=config.seed;
  const random=()=>{ state=(Math.imul(state,1664525)+1013904223)>>>0; return state/4294967296; };
  const events=[];
  for (const c of config.clients) {
    for (let second=0;second<config.duration;second++) {
      const recovery=second>=Math.ceil(config.duration*0.7);
      let rate=c.rps;
      if (c.profile==='burst') rate=second>=config.duration*0.3 && second<config.duration*0.5 ? c.rps : 1;
      if (recovery && ['abusive','repeated'].includes(c.profile)) rate=1;
      for(let i=0;i<rate;i++) {
        const abusive=['abusive','repeated'].includes(c.profile) && !recovery;
        events.push({ offset: second*1000+(i+random()*0.2)*1000/rate, client:c.id, endpoint:c.endpoint, label:abusive ? 'abusive':'legitimate', phase:recovery ? 'recovery':'active' });
      }
    }
  }
  return events.sort((a,b)=>a.offset-b.offset || a.client.localeCompare(b.client)).map((e,index)=>({...e,index}));
}

function percentile(values,p) { if(!values.length)return null; const s=[...values].sort((a,b)=>a-b);return s[Math.max(0,Math.ceil(p*s.length)-1)]; }
function summarize(rows, elapsedMs, policy) {
  const completed=rows.filter(x=>x.status>0), eligible=completed.filter(x=>x.status===200||x.status===429);
  const legitimate=eligible.filter(x=>x.label==='legitimate'), abusive=eligible.filter(x=>x.label==='abusive');
  const rate=(rows,predicate)=>rows.length ? rows.filter(predicate).length/rows.length : null;
  const detected=rows.filter(x=>x.label==='abusive' && x.score>=policy.highThreshold);
  const recoveries=[];
  for(const client of new Set(detected.map(x=>x.client))) {
    const recovery=rows.find(x=>x.client===client && x.phase==='recovery');
    const recovered=rows.find(x=>x.client===client && x.phase==='recovery' && x.score<policy.mediumThreshold);
    if(recovery && recovered)recoveries.push(Math.max(0,recovered.offset-recovery.offset));
  }
  const mean=a=>a.length?a.reduce((n,x)=>n+x,0)/a.length:null;
  return { total:rows.length, completed:completed.length, infrastructureErrors:rows.filter(x=>x.status!==200 && x.status!==429).length,
    legitimateAcceptance:rate(legitimate,x=>x.status===200), abusiveRejection:rate(abusive,x=>x.status===429), falsePositive:rate(legitimate,x=>x.status===429), falseNegative:rate(abusive,x=>x.status===200),
    throughput:completed.length/(elapsedMs/1000), averageLatencyMs:mean(completed.map(x=>x.latency)), p95LatencyMs:percentile(completed.map(x=>x.latency),0.95),p99LatencyMs:percentile(completed.map(x=>x.latency),0.99),
    detectionMs:detected.length?Math.min(...detected.map(x=>x.offset)):null,recoveryMs:mean(recoveries), recoveredClients:recoveries.length,
    decisionMs:mean(completed.map(x=>x.decisionMs).filter(Number.isFinite)), postgresOverheadMs:null,
    scheduleLagP95Ms:percentile(rows.map(x=>x.lagMs),0.95), instances:[...new Set(rows.map(x=>x.instance).filter(Boolean))] };
}
function variability(trials) {
  const result={};
  for(const mode of ['static','adaptive']) {
    const values=trials.filter(x=>x.mode===mode);
    result[mode]={};
    for(const key of ['legitimateAcceptance','abusiveRejection','falsePositive','falseNegative','throughput','averageLatencyMs','p95LatencyMs','p99LatencyMs','detectionMs','recoveryMs']) {
      const nums=values.map(x=>x.summary[key]).filter(x=>typeof x==='number');
      const mean=nums.length?nums.reduce((a,b)=>a+b,0)/nums.length:null;
      result[mode][key]={n:nums.length,mean,sd:nums.length>1?Math.sqrt(nums.reduce((a,b)=>a+(b-mean)**2,0)/(nums.length-1)):null};
    }
  }
  return result;
}
module.exports={schema,schedule,summarize,variability,profiles};
