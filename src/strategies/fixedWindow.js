const redis = require('../config/redis');

/**
 * Checks rate limit using the Fixed Window algorithm.
 * 
 * @param {string} key Pre-generated unique key representing the client and route in Redis
 * @param {number} limit Maximum requests allowed in the window
 * @param {number} window Window size in seconds
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number}>}
 */
async function allowRequest(key, limit, window) {
  // Increment the counter for this client in the current fixed window
  const currentCount = await redis.incr(key);

  // If this is the first request in the current window, set the key expiration
  if (currentCount === 1) {
    await redis.expire(key, window);
  }

  const remaining = Math.max(0, limit - currentCount);

  // If request limit is exceeded, return blocked status and time to wait (TTL)
  if (currentCount > limit) {
    const ttl = await redis.ttl(key);
    return {
      allowed: false,
      remaining: 0,
      retryAfter: ttl > 0 ? ttl : 0,
      limit: limit,
    };
  }

  return {
    allowed: true,
    remaining,
    retryAfter: 0,
    limit: limit,
  };
}

module.exports = {
  allowRequest,
};
