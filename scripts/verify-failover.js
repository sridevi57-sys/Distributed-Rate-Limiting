// Requires an explicitly selected isolated Compose project and its running gateway.
const { execFileSync } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');
const assert = require('node:assert/strict');

const project = process.env.VERIFICATION_PROJECT;
const base = process.env.RESEARCH_URL || 'http://localhost:8080';
if (!project) throw new Error('Set VERIFICATION_PROJECT to the isolated Compose project name');
const compose = (...args) => execFileSync('docker',['compose','-p',project,...args],{stdio:'inherit'});
async function request() {
  return fetch(base+'/hello',{headers:{'X-API-Key':'verification-failover-client'},signal:AbortSignal.timeout(7000)});
}
async function instances(n) {
  const seen=new Set();
  for(let i=0;i<n;i++) {
    const r=await request();
    assert.ok([200,429].includes(r.status), 'Unexpected HTTP '+r.status);
    seen.add(r.headers.get('x-serving-instance'));
    await r.arrayBuffer();
  }
  return seen;
}
async function untilBoth() {
  for(let i=0;i<15;i++){
    try { if ((await instances(4)).size===2) return; } catch (_) { /* startup */ }
    await sleep(1000);
  }
  throw new Error('Both instances were not observed');
}
async function main() {
  await untilBoth();
  console.log('PASS gateway distributes requests to both instances');
  try {
    compose('stop','app-b');
    assert.deepEqual(await instances(8), new Set(['A']));
    console.log('PASS surviving instance serves all requests');
  } finally { compose('start','app-b'); }
  await untilBoth();
  console.log('PASS second instance rejoined');
  try {
    compose('stop','redis');
    const response=await request();
    assert.equal(response.status,503);
    await response.arrayBuffer();
    console.log('PASS Redis outage fails closed (503)');
  } finally { compose('start','redis'); }
  for(let i=0;i<15;i++){
    try {
      const r=await request();
      if ([200,429].includes(r.status)) {
        await r.arrayBuffer();
        console.log('PASS quota enforcement recovered after Redis restart');
        return;
      }
    } catch (_) { /* reconnecting */ }
    await sleep(1000);
  }
  throw new Error('Redis-backed quota enforcement did not recover');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
