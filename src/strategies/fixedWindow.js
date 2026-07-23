const redis = require('../config/redis');
const { LIMIT, WINDOW, KEY_PREFIX } = require('../config/rateLimiterConfig');

/**
 * Checks rate limit using the Fixed Window algorithm.
 * 
 * @param {string} clientKey Unique key representing the client (e.g., IP address)
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number}>}
 */
async function allowRequest(clientKey) {
  const key = `${KEY_PREFIX}:${clientKey}`;
  
  // Increment the counter for this client in the current fixed window
  const currentCount = await redis.incr(key);

  // If this is the first request in the current window, set the key expiration
  if (currentCount === 1) {
    await redis.expire(key, WINDOW);
  }

  const remaining = Math.max(0, LIMIT - currentCount);

  // If request limit is exceeded, return blocked status and time to wait (TTL)
  if (currentCount > LIMIT) {
    const ttl = await redis.ttl(key);
    return {
      allowed: false,
      remaining: 0,
      retryAfter: ttl > 0 ? ttl : 0,
      limit: LIMIT,
    };
  }

  return {
    allowed: true,
    remaining,
    retryAfter: 0,
    limit: LIMIT,
  };
}

module.exports = {
  allowRequest,
};
