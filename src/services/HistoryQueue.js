const { pool } = require('../db');
const redis = require('../config/redis');
const queue = [];
let flushing = null;
let timer;
let failures = 0;
let rejected = 0;
let lastBatchMs = 0;
const MAX = 2000;

function status() { return { pending: queue.length, capacity: MAX, failures, rejected, lastBatchMs }; }
function available() { return queue.length < MAX; }
function enqueue(event) {
  if (!available()) { rejected++; return Promise.reject(new Error('History queue full')); }
  queue.push(event);
  if (!timer) { timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, 100); timer.unref(); }
  if (queue.length >= 100) flush().catch(() => {});
  return Promise.resolve();
}

async function flush() {
  if (flushing) return flushing;
  if (!queue.length) return;
  flushing = (async () => {
    const batch = queue.slice(0, 100);
    const start = performance.now();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Grouping prevents PostgreSQL ON CONFLICT from updating one row twice.
      const profiles = new Map();
      for (const e of batch) {
        const old = profiles.get(e.client_id);
        profiles.set(e.client_id, { ...e, total: (old?.total || 0) + 1, blocked: (old?.blocked || 0) + (e.allowed ? 0 : 1) });
      }
      await client.query(`INSERT INTO client_profiles(id,last_seen,risk_score,risk_level,current_limit,reasons,total_requests,blocked_requests)
        SELECT client_id,at,risk_score,level,quota,reasons,total,blocked FROM jsonb_to_recordset($1) AS x(client_id text,at timestamptz,risk_score int,level text,quota int,reasons jsonb,total bigint,blocked bigint)
        ON CONFLICT(id) DO UPDATE SET last_seen=greatest(client_profiles.last_seen,excluded.last_seen),risk_score=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.risk_score ELSE client_profiles.risk_score END,risk_level=CASE WHEN excluded.last_seen>=client_profiles.last_seen THEN excluded.risk_level ELSE client_profiles.risk_level END,current_limit=excluded.current_limit,reasons=excluded.reasons,total_requests=client_profiles.total_requests+excluded.total_requests,blocked_requests=client_profiles.blocked_requests+excluded.blocked_requests`, [JSON.stringify([...profiles.values()])]);
      const payload = JSON.stringify(batch);
      await client.query(`INSERT INTO request_logs(client_id,at,method,path,status,allowed,latency_ms,risk_score,instance,decision)
        SELECT client_id,at,method,path,status,allowed,latency_ms,risk_score,instance,decision FROM jsonb_to_recordset($1) AS x(client_id text,at timestamptz,method text,path text,status int,allowed boolean,latency_ms int,risk_score int,instance text,decision jsonb)`, [payload]);
      await client.query(`INSERT INTO behavioral_metrics(client_id,at,requests_10s,requests_60s,endpoint_60s,baseline_rate)
        SELECT client_id,at,c10,c60,cep,baseline FROM jsonb_to_recordset($1) AS x(client_id text,at timestamptz,c10 int,c60 int,cep int,baseline float8)`, [payload]);
      await client.query(`INSERT INTO risk_score_history(client_id,at,score,level,reasons)
        SELECT client_id,at,risk_score,level,reasons FROM jsonb_to_recordset($1) AS x(client_id text,at timestamptz,risk_score int,level text,reasons jsonb)`, [payload]);
      await client.query('COMMIT');
      queue.splice(0, batch.length);
      lastBatchMs = performance.now() - start;
    } catch (error) {
      await client.query('ROLLBACK'); failures++; throw error;
    } finally { client.release(); }
    for (const e of batch) {
      try {
        if (e.level === 'Critical' || e.level === 'High' || !e.allowed) {
          const cooldown = await redis.set(`bg:alert:${e.client_id}`, '1', 'EX', 60, 'NX');
          if (cooldown) {
            const row = await pool.query('INSERT INTO security_alerts(client_id,severity,kind,detail) VALUES($1,$2,$3,$4) RETURNING *', [e.client_id,e.level === 'Low' ? 'Medium' : e.level,e.allowed ? 'risk' : 'violation',e.decision.reason]);
            await redis.publish('bg:events', JSON.stringify({ type: 'alert', data: row.rows[0] }));
          }
        }
      } catch (_) { failures++; }
    }
    await redis.publish('bg:events', JSON.stringify({ type: 'request', data: { count: batch.length } })).catch(() => {});
  })();
  try { await flushing; } finally { flushing = null; if (queue.length && !timer) { timer=setTimeout(() => { timer=null; flush().catch(() => {}); },500); timer.unref(); } }
}

async function drain() {
  if (timer) { clearTimeout(timer); timer=null; }
  while (queue.length || flushing) await flush();
  if (timer) { clearTimeout(timer); timer=null; }
}
module.exports = { enqueue, available, status, drain };
