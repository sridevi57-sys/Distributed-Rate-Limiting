const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const redis = require('../config/redis');
const { pool } = require('../db');
const { adminLimiter, requireAdmin } = require('../middleware/adminAuth');
const PolicyService = require('../services/PolicyService');
const ConfigService = require('../services/ConfigService');

const router = express.Router();
router.use(adminLimiter);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const pagination = (req) => ({ limit: Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit) || 25))), offset: Math.max(0, Math.trunc(Number(req.query.offset) || 0)) });
const clientId = z.string().regex(/^[a-f0-9]{32}$/);

router.post('/auth/login', wrap(async (req, res) => {
  const parsed = z.object({ email: z.email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid credentials' });
  const row = await pool.query('SELECT id,email,password_hash FROM admin_users WHERE email=$1', [parsed.data.email.toLowerCase()]);
  const valid = row.rows[0] && await bcrypt.compare(parsed.data.password, row.rows[0].password_hash);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
  const token = jwt.sign({ id: row.rows[0].id, email: row.rows[0].email, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '8h', algorithm: 'HS256' });
  res.json({ token, admin: { email: row.rows[0].email } });
}));
router.use(requireAdmin);
const TrafficService = require('../services/TrafficService');
router.post('/traffic', wrap(async (req, res) => {
  const parsed = TrafficService.schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid workload (max 4 clients, 30 total RPS)' });
  const job = await TrafficService.start(parsed.data);
  if (!job) return res.status(409).json({ error: 'A workload is already running' });
  res.status(202).json(job);
}));
router.get('/traffic/:id', wrap(async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
  const job = await TrafficService.get(req.params.id);
  if (!job) return res.sendStatus(404);
  res.json(job);
}));
router.post('/traffic/:id/stop', wrap(async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success) return res.sendStatus(400);
  if (!await TrafficService.get(req.params.id)) return res.sendStatus(404);
  await TrafficService.stop(req.params.id);
  res.sendStatus(204);
}));
router.get('/me' , (req, res) => res.json({ email: req.admin.email }));

router.get('/overview', wrap(async (req, res) => {
  const [summary, active, highRisk, traffic, distribution] = await Promise.all([
    pool.query(`SELECT count(*)::int total, count(*) FILTER (WHERE allowed)::int allowed, count(*) FILTER (WHERE NOT allowed)::int blocked, coalesce(round(avg(latency_ms)::numeric,2),0) average_latency_ms, count(*) FILTER (WHERE at > now()-interval '1 minute')::float / 60 requests_per_second FROM request_logs`),
    pool.query(`SELECT count(*)::int count FROM client_profiles WHERE last_seen > now()-interval '5 minutes'`),
    pool.query(`SELECT count(*)::int count FROM client_profiles WHERE risk_level IN ('High','Critical')`),
    pool.query(`SELECT date_trunc('minute',at) time, count(*)::int requests, count(*) FILTER (WHERE NOT allowed)::int blocked FROM request_logs WHERE at > now()-interval '1 hour' GROUP BY 1 ORDER BY 1`),
    pool.query(`SELECT risk_level name, count(*)::int value FROM client_profiles GROUP BY 1`),
  ]);
  res.json({ ...summary.rows[0], active_clients: active.rows[0].count, high_risk_clients: highRisk.rows[0].count, traffic: traffic.rows, distribution: distribution.rows });
}));

router.get('/analytics', wrap(async (req, res) => {
  const [clients, timeline, forecast] = await Promise.all([
    pool.query('SELECT id,risk_score,risk_level,reasons,total_requests,blocked_requests,last_seen,current_limit FROM client_profiles ORDER BY risk_score DESC, last_seen DESC LIMIT 100'),
    pool.query(`SELECT date_trunc('minute',at) time, count(*)::int requests FROM request_logs WHERE at > now()-interval '1 hour' GROUP BY 1 ORDER BY 1`),
    pool.query(`SELECT date_trunc('minute',at) time, count(*)::int requests FROM request_logs WHERE at > now()-interval '10 minutes' GROUP BY 1 ORDER BY 1`),
  ]);
  const values = forecast.rows.map((r) => r.requests);
  const estimate = values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0;
  res.json({ clients: clients.rows, timeline: timeline.rows, prediction: { nextMinuteRequests: estimate, method: '10-minute moving average', samples: values.length } });
}));

router.get('/clients', wrap(async (req, res) => {
  const { limit, offset } = pagination(req);
  const search = String(req.query.search || '').slice(0, 64);
  const risk = String(req.query.risk || '');
  const rows = await pool.query(`SELECT * FROM client_profiles WHERE ($1='' OR id ILIKE '%'||$1||'%') AND ($2='' OR risk_level=$2) ORDER BY last_seen DESC LIMIT $3 OFFSET $4`, [search, risk, limit, offset]);
  res.json(rows.rows);
}));
router.get('/clients/:id', wrap(async (req, res) => {
  if (!clientId.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid client id' });
  const id = req.params.id;
  const [profile, requests, risk, metrics, restrictions] = await Promise.all([
    pool.query('SELECT * FROM client_profiles WHERE id=$1', [id]),
    pool.query('SELECT * FROM request_logs WHERE client_id=$1 ORDER BY at DESC LIMIT 100', [id]),
    pool.query('SELECT * FROM risk_score_history WHERE client_id=$1 ORDER BY at DESC LIMIT 100', [id]),
    pool.query('SELECT * FROM behavioral_metrics WHERE client_id=$1 ORDER BY at DESC LIMIT 100', [id]),
    pool.query('SELECT * FROM restriction_history WHERE client_id=$1 ORDER BY at DESC LIMIT 50', [id]),
  ]);
  if (!profile.rows[0]) return res.status(404).json({ error: 'Client not found' });
  res.json({ profile: profile.rows[0], requests: requests.rows, risk: risk.rows, metrics: metrics.rows, restrictions: restrictions.rows, restrictionSeconds: Math.max(0, await redis.ttl(`bg:restrict:${id}`)) });
}));

router.post('/clients/:id/restriction', wrap(async (req, res) => {
  if (!clientId.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid client id' });
  const parsed = z.object({ seconds: z.number().int().min(1).max(86400), reason: z.string().min(3).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid restriction' });
  const exists = await pool.query('SELECT 1 FROM client_profiles WHERE id=$1', [req.params.id]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Client not found' });
  await redis.set(`bg:restrict:${req.params.id}`, parsed.data.reason, 'EX', parsed.data.seconds);
  await pool.query(`INSERT INTO restriction_history(client_id,until_at,action,reason,admin_id) VALUES($1,now()+($2::int * interval '1 second'),'apply',$3,$4)`, [req.params.id, parsed.data.seconds, parsed.data.reason, req.admin.id]);
  res.json({ restricted: true, seconds: parsed.data.seconds });
}));
router.delete('/clients/:id/restriction', wrap(async (req, res) => {
  if (!clientId.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid client id' });
  await redis.del(`bg:restrict:${req.params.id}`);
  await pool.query(`INSERT INTO restriction_history(client_id,action,reason,admin_id) VALUES($1,'remove','Manual removal',$2)`, [req.params.id, req.admin.id]);
  res.json({ restricted: false });
}));

router.get('/alerts', wrap(async (req, res) => {
  const { limit, offset } = pagination(req);
  const rows = await pool.query('SELECT * FROM security_alerts ORDER BY at DESC LIMIT $1 OFFSET $2', [limit, offset]);
  res.json(rows.rows);
}));
router.patch('/alerts/:id/acknowledge', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid alert id' });
  const row = await pool.query('UPDATE security_alerts SET acknowledged=true WHERE id=$1 RETURNING *', [id]);
  if (!row.rowCount) return res.status(404).json({ error: 'Alert not found' });
  res.json(row.rows[0]);
}));

router.get('/logs', wrap(async (req, res) => {
  const { limit, offset } = pagination(req);
  const search = String(req.query.search || '').slice(0, 128);
  const status = req.query.status ? Number(req.query.status) : null;
  if (status !== null && (!Number.isInteger(status) || status < 100 || status > 599)) return res.status(400).json({ error: 'Invalid status' });
  const rows = await pool.query(`SELECT * FROM request_logs WHERE ($1='' OR client_id ILIKE '%'||$1||'%' OR path ILIKE '%'||$1||'%') AND ($2::int IS NULL OR status=$2) ORDER BY at DESC LIMIT $3 OFFSET $4`, [search, status, limit, offset]);
  res.json(rows.rows);
}));

const policySchema = z.object({
  adaptiveEnabled: z.boolean(), mediumMultiplier: z.number().min(0.01).max(1), highMultiplier: z.number().min(0.01).max(1), criticalMultiplier: z.number().min(0.01).max(1),
  mediumThreshold: z.number().int().min(1).max(100), highThreshold: z.number().int().min(1).max(100), criticalThreshold: z.number().int().min(1).max(100),
  frequency10s: z.number().int().min(1).max(100000), repeatedEndpoint60s: z.number().int().min(1).max(100000), spikeMultiplier: z.number().min(1).max(100),
  recoveryPoints: z.number().int().min(1).max(100), restrictionSeconds: z.number().int().min(1).max(86400), retentionDays: z.number().int().min(1).max(3650),
  defaultLimit: z.number().int().min(1).max(100000), defaultWindow: z.number().int().min(1).max(86400),
}).strict().refine((p) => p.mediumThreshold < p.highThreshold && p.highThreshold < p.criticalThreshold && p.mediumMultiplier >= p.highMultiplier && p.highMultiplier >= p.criticalMultiplier);
router.get('/policy', wrap(async (req, res) => res.json(await PolicyService.get())));
router.get('/route-config', wrap(async (req, res) => {
  const routes = {};
  for (const name of ['hello', 'expensive', 'health']) routes[name] = await ConfigService.getRouteConfig(name);
  res.json(routes);
}));
router.put('/route-config/:route', wrap(async (req, res) => {
  if (!['hello', 'expensive', 'health'].includes(req.params.route)) return res.status(400).json({ error: 'Invalid route' });
  const parsed = z.object({ limit: z.number().int().min(1).max(100000), window: z.number().int().min(1).max(86400) }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid route configuration' });
  await ConfigService.updateRouteConfig(req.params.route, parsed.data.limit, parsed.data.window);
  res.json(parsed.data);
}));
router.put('/policy', wrap(async (req, res) => {
  const parsed = policySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid policy', details: parsed.error.issues });
  res.json(await PolicyService.update(parsed.data, req.admin.id));
}));
router.get('/settings', wrap(async (req, res) => {
  const pg = await pool.query('SELECT 1');
  res.json({ admin: req.admin.email, redis: redis.status, postgres: pg.rowCount ? 'ready' : 'unavailable', policy: await PolicyService.get() });
}));

module.exports = router;
