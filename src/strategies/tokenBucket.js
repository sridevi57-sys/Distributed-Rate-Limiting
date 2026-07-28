const fs = require('fs');
const path = require('path');
const redis = require('../config/redis');

// Load Lua script
const luaScriptPath = path.join(__dirname, '../lua/tokenBucket.lua');
const luaScript = fs.readFileSync(luaScriptPath, 'utf8');

// Define Redis custom command for atomic token bucket rate limiting
redis.defineCommand('luaTokenBucket', {
  numberOfKeys: 1,
  lua: luaScript,
});

/**
 * Checks rate limit using the Token Bucket algorithm.
 * Uses a Redis Hash to store bucket state and a Lua script for atomic checks.
 * 
 * @param {string} key Pre-generated unique key representing the client and route in Redis
 * @param {number} limit Maximum capacity of the token bucket
 * @param {number} window Window size in seconds
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number}>}
 */
async function allowRequest(key, limit, window) {
  const now = Date.now();
  // Refill rate is tokens per millisecond: capacity / (window * 1000)
  const refillRate = limit / (window * 1000);

  try {
    const [allowed, remaining, retryAfter] = await redis.luaTokenBucket(
      key,
      limit,
      refillRate,
      now,
      window
    );

    return {
      allowed: allowed === 1,
      remaining,
      retryAfter,
      limit,
    };
  } catch (error) {
    console.error('Token Bucket strategy encountered error:', error.message);
    throw error;
  }
}

module.exports = {
  allowRequest,
};
