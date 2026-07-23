const redis = require('../config/redis');
const { LIMIT, WINDOW, KEY_PREFIX } = require('../config/rateLimiterConfig');

/**
 * Checks rate limit using the Sliding Window algorithm.
 * Uses Redis Sorted Sets to store request timestamps and counts only active requests
 * within the sliding time window.
 * 
 * @param {string} clientKey Unique key representing the client (e.g., IP address)
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number}>}
 */
async function allowRequest(clientKey) {
  const key = `${KEY_PREFIX}:${clientKey}`;
  const now = Date.now();
  const cutoff = now - (WINDOW * 1000);
  
  // Create a unique member name to avoid collisions when multiple requests arrive
  // at the exact same millisecond. We use high-resolution system time combined with a random suffix.
  const member = `${now}:${process.hrtime.bigint()}:${Math.random().toString(36).substring(2, 6)}`;

  try {
    const pipeline = redis.pipeline();

    // 1. Add current request timestamp to the sorted set
    pipeline.zadd(key, now, member);
    
    // 2. Remove all expired timestamps older than current window
    pipeline.zremrangebyscore(key, '-inf', cutoff);
    
    // 3. Get the count of remaining (valid) requests in the current window
    pipeline.zcard(key);
    
    // 4. Update TTL on the key to automatically clean up idle sets
    pipeline.expire(key, WINDOW);

    const results = await pipeline.exec();

    // In ioredis, results is an array of [[err, res], [err, res], ...]
    // results[2] corresponds to the zcard command.
    const zcardResult = results[2];
    if (zcardResult[0]) {
      throw zcardResult[0];
    }
    const count = zcardResult[1];

    // If count exceeds the limit, the request is rate limited
    if (count > LIMIT) {
      // Remove the member we just added so this blocked request does not consume quota
      await redis.zrem(key, member);

      // Get the oldest request in the set to determine when the window slides next
      const oldest = await redis.zrange(key, 0, 0, 'WITHSCORES');
      let retryAfter = WINDOW; // Fallback to full window if no oldest request found

      if (oldest && oldest.length >= 2) {
        const oldestTimestamp = parseInt(oldest[1], 10);
        const waitMs = (oldestTimestamp + (WINDOW * 1000)) - now;
        // Round up to ensure Retry-After is never zero while the client is still blocked
        retryAfter = Math.ceil(waitMs / 1000);
      }

      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, retryAfter),
        limit: LIMIT,
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, LIMIT - count),
      retryAfter: 0,
      limit: LIMIT,
    };
  } catch (error) {
    console.error('Sliding Window rate limiter encountered error:', error.message);
    throw error;
  }
}

module.exports = {
  allowRequest,
};
