// Run against an isolated Compose deployment; results contain actual HTTP observations.
const fs = require('fs/promises');
const { setTimeout: sleep } = require('timers/promises');

async function main() {
  const base = process.env.RESEARCH_URL || 'http://localhost:8080';
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD');
  const call = async (path, options = {}) => {
    const response = await fetch(base + '/api/admin' + path, {
      ...options, headers: { 'Content-Type':'application/json', ...options.headers }
    });
    if (!response.ok) throw new Error(path + ' returned HTTP ' + response.status);
    return response.json();
  };
  const login = await call('/auth/login', { method:'POST', body:JSON.stringify({email,password}) });
  const headers = { Authorization: 'Bearer ' + login.token };
  if (process.env.RESEARCH_HELLO_LIMIT) {
    const limit = Number(process.env.RESEARCH_HELLO_LIMIT);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('Invalid RESEARCH_HELLO_LIMIT');
    await call('/route-config/hello', { method:'PUT',headers,body:JSON.stringify({limit,window:60}) });
  }
  const originalPolicy = process.env.RESEARCH_RECOVERY_POINTS ? await call('/policy',{headers}) : null;
  if (originalPolicy) {
    const recoveryPoints = Number(process.env.RESEARCH_RECOVERY_POINTS);
    if (!Number.isInteger(recoveryPoints) || recoveryPoints < 1 || recoveryPoints > 100) throw new Error('Invalid RESEARCH_RECOVERY_POINTS');
    await call('/policy',{method:'PUT',headers,body:JSON.stringify({...originalPolicy,recoveryPoints})});
  }
  const clients = [
    { identity:'normal',endpoint:'/hello',rps:1,duration:8,concurrency:1,label:'legitimate' },
    { identity:'sustained-abuse',endpoint:'/hello',rps:20,duration:8,concurrency:5,label:'abusive' },
  ];
  try {
    const job = await call('/traffic', { method:'POST',headers,body:JSON.stringify({
      clients,experiment:true,repetitions:3,recoverySeconds:Number(process.env.RESEARCH_RECOVERY_SECONDS || 0),
    }) });
    let result=job;
    while (result.status === 'running') {
      await sleep(2000);
      result=await call('/traffic/'+job.id,{headers});
      process.stderr.write(`${result.rows.length} observations, ${result.results.length} completed comparisons\n`);
    }
    const output=process.argv[2] || 'research-results.json';
    await fs.writeFile(output,JSON.stringify(result,null,2)+'\n');
    if (result.status!=='completed') throw new Error('Experiment ended with '+result.status);
    console.table(result.results);
  } finally {
    if (originalPolicy) await call('/policy',{method:'PUT',headers,body:JSON.stringify(originalPolicy)});
  }
}
main().catch(error=>{ console.error(error.message); process.exitCode=1; });
