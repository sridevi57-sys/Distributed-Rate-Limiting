const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://behavior:behavior@localhost:5432/behaviorguard', max: 10, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
pool.on('error', () => console.error('[postgres] idle connection failed'));

async function migrate() {
  const client = await pool.connect();
  try {
  await client.query('SELECT pg_advisory_lock(881314)');
  await client.query(`
    CREATE TABLE IF NOT EXISTS admin_users (id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS client_profiles (id TEXT PRIMARY KEY, first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), risk_score INT NOT NULL DEFAULT 0, risk_level TEXT NOT NULL DEFAULT 'Low', current_limit INT NOT NULL DEFAULT 0, reasons JSONB NOT NULL DEFAULT '[]', total_requests BIGINT NOT NULL DEFAULT 0, blocked_requests BIGINT NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS request_logs (id BIGSERIAL PRIMARY KEY, client_id TEXT NOT NULL REFERENCES client_profiles(id), at TIMESTAMPTZ NOT NULL DEFAULT now(), method TEXT NOT NULL, path TEXT NOT NULL, status INT NOT NULL, allowed BOOLEAN NOT NULL, latency_ms INT NOT NULL, risk_score INT NOT NULL, instance TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS request_logs_at_idx ON request_logs(at DESC);
    ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS decision JSONB NOT NULL DEFAULT '{}';
    CREATE TABLE IF NOT EXISTS research_runs(id UUID PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), status TEXT NOT NULL, config JSONB NOT NULL, result JSONB NOT NULL DEFAULT '{}');
    CREATE INDEX IF NOT EXISTS request_logs_client_idx ON request_logs(client_id, at DESC);
    CREATE TABLE IF NOT EXISTS behavioral_metrics (id BIGSERIAL PRIMARY KEY, client_id TEXT NOT NULL REFERENCES client_profiles(id), at TIMESTAMPTZ NOT NULL DEFAULT now(), requests_10s INT NOT NULL, requests_60s INT NOT NULL, endpoint_60s INT NOT NULL, baseline_rate DOUBLE PRECISION NOT NULL);
    CREATE INDEX IF NOT EXISTS behavioral_metrics_client_idx ON behavioral_metrics(client_id, at DESC);
    CREATE TABLE IF NOT EXISTS risk_score_history (id BIGSERIAL PRIMARY KEY, client_id TEXT NOT NULL REFERENCES client_profiles(id), at TIMESTAMPTZ NOT NULL DEFAULT now(), score INT NOT NULL, level TEXT NOT NULL, reasons JSONB NOT NULL);
    CREATE INDEX IF NOT EXISTS risk_history_client_idx ON risk_score_history(client_id, at DESC);
    CREATE TABLE IF NOT EXISTS security_alerts (id BIGSERIAL PRIMARY KEY, client_id TEXT NOT NULL REFERENCES client_profiles(id), at TIMESTAMPTZ NOT NULL DEFAULT now(), severity TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, acknowledged BOOLEAN NOT NULL DEFAULT false);
    CREATE INDEX IF NOT EXISTS alerts_at_idx ON security_alerts(at DESC);
    CREATE TABLE IF NOT EXISTS rate_limit_policies (id INT PRIMARY KEY DEFAULT 1 CHECK(id=1), config JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by BIGINT REFERENCES admin_users(id));
    CREATE TABLE IF NOT EXISTS restriction_history (id BIGSERIAL PRIMARY KEY, client_id TEXT NOT NULL REFERENCES client_profiles(id), at TIMESTAMPTZ NOT NULL DEFAULT now(), until_at TIMESTAMPTZ, action TEXT NOT NULL, reason TEXT NOT NULL, admin_id BIGINT REFERENCES admin_users(id));
  `);
  } finally {
    await client.query('SELECT pg_advisory_unlock(881314)');
    client.release();
  }
}

async function prune(config) {
  const days = Math.max(1, Math.min(3650, Number(config.retentionDays) || 30));
  for (const table of ['request_logs', 'behavioral_metrics', 'risk_score_history', 'security_alerts', 'restriction_history']) {
    await pool.query(`DELETE FROM ${table} WHERE at < now() - ($1::int * interval '1 day')`, [days]);
  }
}

module.exports = { pool, migrate, prune };
