const redis = require('../config/redis');
const { LIMIT, WINDOW } = require('../config/constants');

async function rateLimiter(req, res, next) {
  const clientIp = req.ip;
  const key = `rate_limit:${clientIp}:global`;

  try {
    // Atomically increment the counter
    const currentCount = await redis.incr(key);

    // If it's the first request in the window, set key expiration
    if (currentCount === 1) {
      await redis.expire(key, WINDOW);
    }

    const remaining = Math.max(0, LIMIT - currentCount);

    // Set standard rate limiting headers
    res.setHeader('X-RateLimit-Limit', LIMIT);
    res.setHeader('X-RateLimit-Remaining', remaining);

    // If count exceeds limit, return 429 Too Many Requests
    if (currentCount > LIMIT) {
      const ttl = await redis.ttl(key);
      res.setHeader('Retry-After', ttl > 0 ? ttl : 0);
      return res.status(429).json({
        error: 'Too Many Requests',
        limit: LIMIT,
        window: `${WINDOW} seconds`
      });
    }

    next();
  } catch (error) {
    // Fail-open strategy: log Redis errors and allow the request to proceed
    console.error('Rate limiter encountered Redis error:', error.message);
    next();
  }
}

module.exports = rateLimiter;
