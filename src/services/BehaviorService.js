const crypto = require('crypto');
const redis = require('../config/redis');
const { pool } = require('../db');
const pendingWrites = new Set();
const MAX_PENDING = 200;
let droppedWrites = 0;

const fs = require('fs');
const path = require('path');
redis.defineCommand('behaviorDecision', {
  numberOfKeys: 3,
  lua: fs.readFileSync(path.join(__dirname, '../lua/behaviorDecision.lua'), 'utf8'),
});

function identify(req) {
  const raw = req.get('x-api-key');
  const value = raw && /^[a-zA-Z0-9._~+/=-]{16,256}$/.test(raw) ? `key:${raw}` : `ip:${req.ip}`;
  return crypto.createHmac('sha256', process.env.CLIENT_HASH_SECRET || process.env.JWT_SECRET || 'local-development-only').update(value).digest('hex').slice(0, 32);
}

function level(score, policy) {
  if (score >= policy.criticalThreshold) return 'Critical';
  if (score >= policy.highThreshold) return 'High';
  if (score >= policy.mediumThreshold) return 'Medium';
  return 'Low';
}

async function decide(clientId, route, policy, key, algorithm, baseLimit, window) {
  const endpoint = crypto.createHash('sha1').update(route).digest('hex').slice(0, 12);
  const result = JSON.parse(await redis.behaviorDecision(
    `bg:client:${clientId}`, key, `bg:restrict:${clientId}`,
    JSON.stringify(policy), endpoint, algorithm, crypto.randomUUID(), baseLimit, window
  ));
  // Redis cjson encodes empty Lua tables as objects.
  if (!Array.isArray(result.behavior.reasons)) result.behavior.reasons = [];
  if (!Array.isArray(result.behavior.signals)) result.behavior.signals = [];
  return result;
}

async function record(req, result, latencyMs) {
  const { clientId, behavior, allowed, limit } = result;
  const path = req.path.slice(0, 256);
  const severity = behavior.level;
  await pool.query(`WITH profile AS (
    INSERT INTO client_profiles(id, risk_score, risk_level, current_limit, reasons, total_requests, blocked_requests, last_seen)
    VALUES($1,$2,$3,$4,$5,1,$6,to_timestamp($14::double precision/1000))
    ON CONFLICT(id) DO UPDATE SET
      last_seen=greatest(client_profiles.last_seen,excluded.last_seen),
      risk_score=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.risk_score ELSE client_profiles.risk_score END,
      risk_level=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.risk_level ELSE client_profiles.risk_level END,
      current_limit=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.current_limit ELSE client_profiles.current_limit END,
      reasons=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.reasons ELSE client_profiles.reasons END,
      total_requests=client_profiles.total_requests+1, blocked_requests=client_profiles.blocked_requests+$6 RETURNING id
  ), logs AS (
    INSERT INTO request_logs(client_id,method,path,status,allowed,latency_ms,risk_score,instance,decision,at)
    SELECT id,$7,$8,$9,$10,$11,$2,$12,$13,to_timestamp($14::double precision/1000) FROM profile
  ), metrics AS (
    INSERT INTO behavioral_metrics(client_id,requests_10s,requests_60s,endpoint_60s,baseline_rate,at)
    SELECT id,$15,$16,$17,$18,to_timestamp($14::double precision/1000) FROM profile
  )
  INSERT INTO risk_score_history(client_id,score,level,reasons,at)
    SELECT id,$2,$3,$5,to_timestamp($14::double precision/1000) FROM profile`,
  [clientId, behavior.score, severity, limit, JSON.stringify(behavior.reasons), allowed ? 0 : 1,
    req.method, path, result.status, allowed, latencyMs, process.env.INSTANCE_NAME || 'A',
    JSON.stringify(result), result.observedAt, behavior.requests10s, behavior.requests60s, behavior.endpoint60s, behavior.baselineRate]);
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
  if (pendingWrites.size >= MAX_PENDING) {
    droppedWrites++;
    if (droppedWrites === 1 || droppedWrites % 100 === 0) console.warn('[monitor] Dropped history writes:', droppedWrites);
    return Promise.resolve();
  }
  const write = record(req, result, latencyMs);
  pendingWrites.add(write);
  write.then(() => pendingWrites.delete(write), () => pendingWrites.delete(write));
  return write;
}

async function waitForIdle() {
  await Promise.allSettled([...pendingWrites]);
}

module.exports = { identify, level, decide, persist, waitForIdle, persistenceMetrics: () => ({ pendingWrites: pendingWrites.size, droppedWrites }) };
