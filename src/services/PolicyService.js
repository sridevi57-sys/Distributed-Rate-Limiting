const redis = require('../config/redis');
const { pool } = require('../db');

const defaults = {
  adaptiveEnabled: true, mediumMultiplier: 0.7, highMultiplier: 0.4, criticalMultiplier: 0.15,
  mediumThreshold: 31, highThreshold: 61, criticalThreshold: 81,
  frequency10s: 12, repeatedEndpoint60s: 25, spikeMultiplier: 3,
  recoveryPoints: 2, restrictionSeconds: 300, retentionDays: 30,
  defaultLimit: 10, defaultWindow: 60,
};

async function get() {
  const raw = await redis.get('bg:policy');
  return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
}

async function initialize() {
  const row = await pool.query('SELECT config FROM rate_limit_policies WHERE id=1');
  if (!row.rows[0]) await pool.query('INSERT INTO rate_limit_policies(id, config) VALUES(1,$1) ON CONFLICT(id) DO NOTHING', [defaults]);
  const current = await pool.query('SELECT config FROM rate_limit_policies WHERE id=1');
  await redis.set('bg:policy', JSON.stringify({ ...defaults, ...current.rows[0].config }));
}

async function update(config, adminId) {
  const value = { ...defaults, ...config };
  await pool.query('INSERT INTO rate_limit_policies(id, config, updated_by) VALUES(1,$1,$2) ON CONFLICT(id) DO UPDATE SET config=$1, updated_by=$2, updated_at=now()', [value, adminId]);
  await redis.set('bg:policy', JSON.stringify(value));
  await redis.publish('bg:events', JSON.stringify({ type: 'policy', data: value }));
  return value;
}

module.exports = { defaults, get, initialize, update };
