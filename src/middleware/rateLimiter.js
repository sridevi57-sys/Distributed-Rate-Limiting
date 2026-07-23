const registry = require('../strategies/strategyRegistry');
const { ALGORITHM, WINDOW } = require('../config/rateLimiterConfig');

async function rateLimiter(req, res, next) {
  const clientIp = req.ip;

  try {
    const strategy = registry[ALGORITHM];
    if (!strategy) {
      console.error(`Rate limiter configuration error: Strategy '${ALGORITHM}' not found.`);
      return next();
    }

    const { allowed, remaining, retryAfter, limit } = await strategy.allowRequest(clientIp);

    // Set standard rate limiting headers
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', remaining);

    // If count exceeds limit, return 429 Too Many Requests
    if (!allowed) {
      res.setHeader('Retry-After', retryAfter);
      return res.status(429).json({
        error: 'Too Many Requests',
        limit: limit,
        window: `${WINDOW} seconds`
      });
    }

    next();
  } catch (error) {
    // Fail-open strategy: log Redis errors and allow the request to proceed
    console.error('Rate limiter encountered error:', error.message);
    next();
  }
}

module.exports = rateLimiter;

