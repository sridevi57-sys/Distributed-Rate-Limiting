const jwt = require('jsonwebtoken');
const redis = require('../config/redis');
const crypto = require('crypto');
redis.defineCommand('adminCounter', { numberOfKeys: 1, lua: "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n" });

async function adminLimiter(req, res, next) {
  try {
    const id = crypto.createHash('sha256').update(req.ip).digest('hex').slice(0, 24);
    const key = `bg:admin-limit:${id}`;
    const count = await redis.adminCounter(key);
    if (count > 120) return res.status(429).json({ error: 'Too many admin requests' });
    next();
  } catch (e) { next(e); }
}

function requireAdmin(req, res, next) {
  try {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1];
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    req.admin = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (req.admin.role !== 'admin' || req.admin.aud) return res.status(401).json({ error: 'Invalid token' });
    next();
  } catch (_) { res.status(401).json({ error: 'Invalid token' }); }
}

module.exports = { adminLimiter, requireAdmin };
