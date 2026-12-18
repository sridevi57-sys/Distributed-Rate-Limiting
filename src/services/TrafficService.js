const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const redis = require('../config/redis');
const PolicyService = require('./PolicyService');
const ConfigService = require('./ConfigService');
const { z } = require('zod');
const { pool } = require('../db');
const { setTimeout: sleep } = require('timers/promises');

const clientSchema = z.object({
  identity: z.string().min(1).max(64),
  endpoint: z.enum(['/hello', '/expensive']),
  rps: z.number().int().min(1).max(20),
  duration: z.number().int().min(1).max(120),
  concurrency: z.number().int().min(1).max(5),
  label: z.enum(['legitimate', 'abusive']),
});
const schema = z.object({
  clients: z.array(clientSchema).min(1).max(4),
  experiment: z.boolean().default(false),
  repetitions: z.number().int().min(1).max(5).default(3),
  recoverySeconds: z.number().int().min(0).max(180).default(0),
}).refine((v) => v.clients.reduce((sum, c) => sum + c.rps, 0) <= 30)
  .refine((v) => new Set(v.clients.map(c => c.identity)).size === v.clients.length);

const prefix = 'bg:traffic:';
const lock = prefix + 'active';
const save = (job) => redis.set(prefix + job.id, JSON.stringify(job), 'EX', 3600);
const renew = (id) => redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('EXPIRE',KEYS[1],30) else return 0 end",1,lock,id);
const release = (id) => redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end",1,lock,id);
const get = async (id) => {
  const job = JSON.parse(await redis.get(prefix + id) || 'null');
  if (job?.status === 'running' && await redis.get(lock) !== id) {
    job.status = 'interrupted';
    job.error = 'Worker lease expired before completion';
    await save(job);
  }
  return job;
};
const stop = (id) => redis.set(prefix + id + ':stop', '1', 'EX', 3600);

function readToken(req) {
  const token = req.get('X-BehaviorGuard-Lab');
  if (!token) return null;
  try {
    const value = jwt.verify(token, process.env.JWT_SECRET, { audience: 'behaviorguard-lab', algorithms: ['HS256'] });
    if (value.endpoint !== req.path || req.method !== 'GET') return null;
    return value;
  } catch (_) { return null; }
}

function summarize(rows, elapsed, threshold) {
  const workload = rows.filter(r => !r.probe);
  const valid = workload.filter(r => r.status === 200 || r.status === 429);
  const legitimate = valid.filter(r => r.label === 'legitimate');
  const abusive = valid.filter(r => r.label === 'abusive');
  const rate = (list, status) => list.length ? list.filter(r => r.status === status).length / list.length : null;
  const times = workload.filter(r => r.status > 0).map(r => r.latencyMs).sort((a,b) => a-b);
  const percentile = p => times.length ? times[Math.ceil(p * times.length)-1] : null;
  const detection = abusive.filter(r => r.risk >= threshold).sort((a,b) => a.elapsedMs-b.elapsedMs)[0];
  return {
    requests: workload.length, errors: workload.length-valid.length,
    legitimateAcceptance: rate(legitimate, 200), abusiveRejection: rate(abusive, 429),
    falsePositive: rate(legitimate, 429), falseNegative: rate(abusive, 200),
    throughput: workload.length / Math.max(0.001, elapsed),
    averageLatency: times.length ? times.reduce((a,b) => a+b,0)/times.length : null,
    p95: percentile(0.95), p99: percentile(0.99),
    detectionMs: detection ? detection.elapsedMs : null,
    recoveryMs: rows.filter(r => r.probe && r.status > 0 && r.risk != null && r.risk < threshold && detection && r.client === detection.client)
      .sort((a,b) => a.elapsedMs-b.elapsedMs)[0]?.recoveryElapsedMs ?? null,
    averageRedisDecisionMs: (() => {
      const measured = workload.filter(r => r.redisDecisionMs != null);
      return measured.length ? measured.reduce((a,r) => a+r.redisDecisionMs,0)/measured.length : null;
    })(),
  };
}

async function runClient(job, client, mode, trial, policy, started, recoverySeconds) {
  const identity = crypto.randomBytes(16).toString('hex');
  const token = jwt.sign({ identity, endpoint: client.endpoint, routeConfig: job.routeConfigs[client.endpoint.slice(1)], policy: { ...policy, adaptiveEnabled: mode === 'static' ? false : mode === 'adaptive' ? true : policy.adaptiveEnabled } },
    process.env.JWT_SECRET, { audience: 'behaviorguard-lab', expiresIn: client.duration + recoverySeconds + 120 });
  const target = new URL(process.env.TRAFFIC_TARGET || 'http://localhost:' + (process.env.PORT || 3000));
  if (target.protocol !== 'http:' || !['gateway','localhost','127.0.0.1','[::1]'].includes(target.hostname) ||
      target.pathname !== '/' || target.search || target.hash || target.username || target.password) {
    throw new Error('Traffic target must be the internal gateway or a loopback HTTP origin');
  }
  const base = target.origin;
  const pending = new Set();
  const rows = [];
  let halted = false;
  const total = client.duration * client.rps;
  const probeCount = client.label === 'abusive' ? Math.floor(recoverySeconds/5) : 0;
  for (let i = 0; i < total + probeCount && !halted; i++) {
    const probe = i >= total;
    const offset = probe ? client.duration*1000+(i-total+1)*5000 : i*1000/client.rps;
    await sleep(Math.max(0, started + offset - Date.now()));
    if (i % client.rps === 0) halted = Boolean(await redis.exists(prefix + job.id + ':stop')) || await redis.get(lock) !== job.id;
    if (halted) break;
    if (pending.size >= client.concurrency) await Promise.race(pending);
    if (!probe && Date.now() >= started + client.duration*1000) {
      i = total - 1; // recovery probes may still run; do not dispatch stale workload slots
      continue;
    }
    const send = async () => {
      const at = Date.now();
      const row = { client: client.identity, label: client.label, mode, trial, sequence: i, elapsedMs: at-started, probe, recoveryElapsedMs: probe ? at-started-client.duration*1000 : null };
      try {
        const response = await fetch(base + client.endpoint, { headers: { 'X-BehaviorGuard-Lab': token }, signal: AbortSignal.timeout(5000), redirect: 'error' });
        await response.arrayBuffer();
        const num = name => response.headers.has(name) ? Number(response.headers.get(name)) : null;
        Object.assign(row, { status: response.status, risk: num('x-risk-score'), redisDecisionMs: num('x-redis-decision-ms'), previousRisk: num('x-previous-risk'), baseQuota: num('x-base-quota'), quota: num('x-ratelimit-limit'), remaining: num('x-ratelimit-remaining'), instance: response.headers.get('x-serving-instance'), reason: response.headers.get('x-decision-reason'), recovery: response.headers.get('x-recovery'), signals: JSON.parse(response.headers.get('x-behavior-signals') || '[]') });
      } catch (error) { row.status = 0; row.error = error.message; }
      row.latencyMs = Date.now()-at;
      rows.push(row);
      job.rows.push(row);
    };
    const task = send();
    pending.add(task);
    task.finally(() => pending.delete(task));
  }
  await Promise.all(pending);
  return rows;
}

async function overhead() {
  try {
    const [info, pg] = await Promise.all([
      redis.info('stats'),
      pool.query('SELECT xact_commit, tup_inserted, tup_updated FROM pg_stat_database WHERE datname=current_database()')
    ]);
    return { redisCommands: Number(/total_commands_processed:(\d+)/.exec(info)?.[1]),
      pgCommits: Number(pg.rows[0].xact_commit), pgInserts: Number(pg.rows[0].tup_inserted), pgUpdates: Number(pg.rows[0].tup_updated) };
  } catch (_) { return null; }
}

async function run(job, options) {
  let timer;
  try {
    const policy = await PolicyService.get();
    job.policy = policy;
    job.routeConfigs = {};
    for (const route of new Set(options.clients.map(c => c.endpoint.slice(1)))) job.routeConfigs[route] = await ConfigService.getRouteConfig(route);
    timer = setInterval(async () => {
      try { if (await renew(job.id)) await save(job); } catch (error) { console.error('[traffic heartbeat]',error.message); }
    }, 1000);
    for (let trial = 1; trial <= (options.experiment ? options.repetitions : 1); trial++) {
      const modes = options.experiment ? (trial % 2 ? ['static','adaptive'] : ['adaptive','static']) : ['configured'];
      for (const mode of modes) {
        if (await redis.exists(prefix + job.id + ':stop') || await redis.get(lock) !== job.id) break;
        const before = await overhead();
        const started = Date.now();
        const rows = (await Promise.all(options.clients.map(c => runClient(job,c,mode,trial,policy,started,options.recoverySeconds)))).flat();
        const elapsed = Math.max(...rows.filter(r => !r.probe).map(r => (r.elapsedMs + r.latencyMs)/1000), 0.001);
        const after = await overhead();
        const counters = before && after ? Object.fromEntries(Object.keys(before).map(key => [key, after[key]-before[key]])) : {};
        const scheduledRequests = options.clients.reduce((sum,c) => sum+c.duration*c.rps,0);
        const dispatchedRequests = rows.filter(r => !r.probe).length;
        job.results.push({ trial, mode, ...summarize(rows,elapsed, policy.highThreshold), scheduledRequests, undispatchedRequests: scheduledRequests-dispatchedRequests, ...counters });
        await save(job);
      }
      if (await redis.exists(prefix + job.id + ':stop') || await redis.get(lock) !== job.id) break;
    }
    job.status = await redis.get(lock) !== job.id ? 'interrupted' : await redis.exists(prefix + job.id + ':stop') ? 'stopped' : 'completed';
  } catch (error) { job.status = 'failed'; job.error = error.message; }
  finally {
    clearInterval(timer);
    try { await save(job); } finally { await release(job.id); }
  }
}

async function start(options) {
  const id = crypto.randomUUID();
  if (!await redis.set(lock,id,'EX',30,'NX')) return null;
  const job = { id, status: 'running', rows: [], results: [], options };
  try { await save(job); } catch (error) { await release(job.id); throw error; }
  run(job,options).catch(console.error);
  return job;
}

module.exports = { schema, start, get, stop, readToken, summarize };
