const fs = require('fs');
const path = require('path');
const redis = require('../config/redis');
const History = require('./HistoryQueue');
const { identify } = require('./IdentityService');
redis.defineCommand('behaviorObserveV2', { numberOfKeys: 1, lua: fs.readFileSync(path.join(__dirname,'../lua/behavior.lua'),'utf8') });
function level(score, p) { return score >= p.criticalThreshold ? 'Critical' : score >= p.highThreshold ? 'High' : score >= p.mediumThreshold ? 'Medium' : 'Low'; }
async function observe(clientId, endpoint, policy) {
  const hash = require('crypto').createHash('sha1').update(endpoint).digest('hex').slice(0,12);
  const b = JSON.parse(await redis.behaviorObserveV2(`bg:client:${clientId}`,JSON.stringify(policy),hash));
  b.reasons = Array.isArray(b.reasons) ? b.reasons : [];
  b.contributions = Array.isArray(b.contributions) ? b.contributions : [];
  return { ...b, level: level(b.score,policy), restrictionSeconds: Math.max(0,await redis.ttl(`bg:restrict:${clientId}`)) };
}
function persist(req, result, latencyMs) {
  const b = result.behavior;
  return History.enqueue({client_id:result.clientId,at:new Date().toISOString(),method:req.method,path:req.path.slice(0,256),status:result.status,allowed:result.allowed,latency_ms:latencyMs,risk_score:b.score,instance:process.env.INSTANCE_NAME || 'A',decision:result,level:b.level,quota:result.limit,reasons:b.reasons,c10:b.requests10s,c60:b.requests60s,cep:b.endpoint60s,baseline:b.baselineRate});
}
module.exports = { identify, level, observe, persist, waitForIdle: History.drain };
