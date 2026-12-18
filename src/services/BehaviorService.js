const crypto = require('crypto');
const redis = require('../config/redis');
const { pool } = require('../db');
const pendingWrites = new Set();

const script = `
local now=tonumber(ARGV[1]); local endpoint=ARGV[2]; local fail=tonumber(ARGV[3]); local cfg=cjson.decode(ARGV[4]);
local k=KEYS[1]; local short=k..':10'; local minute=k..':60'; local ep=k..':ep:'..endpoint; local failures=k..':fail';
local c10=redis.call('INCR',short); if c10==1 then redis.call('EXPIRE',short,10) end;
local c60=redis.call('INCR',minute); if c60==1 then redis.call('EXPIRE',minute,60) end;
local cep=redis.call('INCR',ep); if cep==1 then redis.call('EXPIRE',ep,60) end;
local cf=redis.call('GET',failures); cf=tonumber(cf or '0');
if fail==1 then cf=redis.call('INCR',failures); redis.call('EXPIRE',failures,300) end;
local old=tonumber(redis.call('HGET',k,'score') or '0');
local baseline=tonumber(redis.call('HGET',k,'baseline') or '0');
local samples=tonumber(redis.call('HGET',k,'samples') or '0');
local bucket=math.floor(now/60000);
local previousBucket=tonumber(redis.call('HGET',k,'bucket') or bucket);
local bucketCount=tonumber(redis.call('HGET',k,'bucketCount') or '0');
if bucket~=previousBucket then
  if bucket-previousBucket==1 and bucketCount>0 and cf<3 then
    baseline=baseline==0 and bucketCount or baseline*0.8+bucketCount*0.2;
    samples=samples+1;
  end;
  bucketCount=0;
end;
bucketCount=bucketCount+1;
local signal=0; local reasons={};
if c10>=cfg.frequency10s then signal=signal+32; table.insert(reasons,'High request frequency') end;
if cep>=cfg.repeatedEndpoint60s then signal=signal+26; table.insert(reasons,'Repeated endpoint requests') end;
if samples>=3 and baseline>0 and c60>=math.max(8,baseline*cfg.spikeMultiplier) then signal=signal+25; table.insert(reasons,'Traffic spike above client baseline') end;
if cf>=3 then signal=signal+math.min(25,cf*5); table.insert(reasons,'Recent rejected or failed requests') end;
local score=old;
if signal>old then score=math.min(100,math.floor((old+signal)/2+0.5)) else score=math.max(signal,old-cfg.recoveryPoints) end;
local newbaseline=baseline;
redis.call('HSET',k,'score',score,'baseline',newbaseline,'samples',samples,'bucket',bucket,'bucketCount',bucketCount,'last',now);
redis.call('EXPIRE',k,86400);
local reasonJson=#reasons==0 and '[]' or cjson.encode(reasons);
return {score,c10,c60,cep,newbaseline,cf,reasonJson};
`;
redis.defineCommand('behaviorObserve', { numberOfKeys: 1, lua: script });

function identify(req) {
  const raw = req.get('x-api-key');
  const value = raw && raw.length >= 16 && raw.length <= 256 ? `key:${raw}` : `ip:${req.ip}`;
  return crypto.createHmac('sha256', process.env.CLIENT_HASH_SECRET || process.env.JWT_SECRET || 'local-development-only').update(value).digest('hex').slice(0, 32);
}

function level(score, policy) {
  if (score >= policy.criticalThreshold) return 'Critical';
  if (score >= policy.highThreshold) return 'High';
  if (score >= policy.mediumThreshold) return 'Medium';
  return 'Low';
}

async function observe(clientId, path, policy) {
  const endpoint = crypto.createHash('sha1').update(path).digest('hex').slice(0, 12);
  const result = await redis.behaviorObserve(`bg:client:${clientId}`, Date.now(), endpoint, 0, JSON.stringify(policy));
  const [score, requests10s, requests60s, endpoint60s, baselineRate, failures, reasons] = result;
  const restriction = await redis.ttl(`bg:restrict:${clientId}`);
  return { score, level: level(score, policy), requests10s, requests60s, endpoint60s, baselineRate, failures, reasons: JSON.parse(reasons), restrictionSeconds: Math.max(0, restriction) };
}

async function record(req, result, latencyMs) {
  const { clientId, behavior, allowed, limit } = result;
  const path = req.path.slice(0, 256);
  const severity = behavior.level;
  await pool.query(`INSERT INTO client_profiles(id, risk_score, risk_level, current_limit, reasons, total_requests, blocked_requests)
    VALUES($1,$2,$3,$4,$5,1,$6) ON CONFLICT(id) DO UPDATE SET last_seen=now(), risk_score=$2, risk_level=$3, current_limit=$4, reasons=$5, total_requests=client_profiles.total_requests+1, blocked_requests=client_profiles.blocked_requests+$6`,
  [clientId, behavior.score, severity, limit, JSON.stringify(behavior.reasons), allowed ? 0 : 1]);
  await pool.query('INSERT INTO request_logs(client_id,method,path,status,allowed,latency_ms,risk_score,instance) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [clientId, req.method, path, result.status, allowed, latencyMs, behavior.score, process.env.INSTANCE_NAME || 'A']);
  await pool.query('INSERT INTO behavioral_metrics(client_id,requests_10s,requests_60s,endpoint_60s,baseline_rate) VALUES($1,$2,$3,$4,$5)',
    [clientId, behavior.requests10s, behavior.requests60s, behavior.endpoint60s, behavior.baselineRate]);
  await pool.query('INSERT INTO risk_score_history(client_id,score,level,reasons) VALUES($1,$2,$3,$4)', [clientId, behavior.score, severity, JSON.stringify(behavior.reasons)]);
  if (!allowed || result.status >= 400) {
    const key = `bg:client:${clientId}:fail`;
    await redis.multi().incr(key).expire(key, 300).exec();
  }
  if (['High', 'Critical'].includes(severity) || !allowed) {
    const kind = !allowed ? 'violation' : behavior.reasons.includes('Traffic spike above client baseline') ? 'spike' : 'risk';
    const alertSeverity = !allowed && severity === 'Low' ? 'Medium' : severity;
    const cooldown = await redis.set(`bg:alert:${clientId}:${kind}`, '1', 'EX', 60, 'NX');
    if (cooldown) {
      const alert = await pool.query('INSERT INTO security_alerts(client_id,severity,kind,detail) VALUES($1,$2,$3,$4) RETURNING *', [clientId, alertSeverity, kind, behavior.reasons.join(', ') || 'Rate limit exceeded']);
      await redis.publish('bg:events', JSON.stringify({ type: 'alert', data: alert.rows[0] }));
    }
  }
  await redis.publish('bg:events', JSON.stringify({ type: 'request', data: { clientId, riskScore: behavior.score, allowed, status: result.status } }));
}

function persist(req, result, latencyMs) {
  const write = record(req, result, latencyMs);
  pendingWrites.add(write);
  write.then(() => pendingWrites.delete(write), () => pendingWrites.delete(write));
  return write;
}

async function waitForIdle() {
  await Promise.allSettled([...pendingWrites]);
}

module.exports = { identify, level, observe, persist, waitForIdle };
