const crypto = require('crypto');
const jwt = require('jsonwebtoken');

function digest(value) {
  return crypto.createHmac('sha256', process.env.CLIENT_HASH_SECRET || process.env.JWT_SECRET || 'local-development-only').update(value).digest('hex').slice(0, 32);
}

function context(req) {
  const token = req.get('x-bg-traffic');
  if (!token) return null;
  const value = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], audience: 'behaviorguard-traffic' });
  if (value.purpose !== 'research' || !value.exp || !/^[a-f0-9-]{36}$/.test(value.run) || !['static','adaptive'].includes(value.mode)) throw new Error('Invalid traffic context');
  return value;
}

function identify(req) {
  const ctx = req.trafficContext || context(req);
  if (ctx) { req.trafficContext = ctx; return digest(`research:${ctx.run}:${ctx.client}`); }
  // Unverified caller-selected headers must not create unlimited identities.
  return digest(`ip:${req.ip}`);
}

module.exports = { digest, context, identify };
