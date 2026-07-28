const fs = require('fs');
const path = require('path');
const redis = require('../config/redis');

// Load Lua script
const luaScriptPath = path.join(__dirname, '../lua/slidingWindow.lua');
const luaScript = fs.readFileSync(luaScriptPath, 'utf8');

// Define Redis custom command for atomic sliding window rate limiting
redis.defineCommand('luaSlidingWindow', {
  numberOfKeys: 1,
  lua: luaScript,
});

/**
 * Checks rate limit using the Sliding Window algorithm powered by an atomic Lua script.
 * 
 * @param {string} key Pre-generated unique key representing the client and route in Redis
 * @param {number} limit Maximum requests allowed in the window
 * @param {number} window Window size in seconds
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number}>}
 */
async function allowRequest(key, limit, window) {
  const now = Date.now();
  const cutoff = now - (window * 1000);
  const member = `${now}:${process.hrtime.bigint()}:${Math.random().toString(36).substring(2, 6)}`;

  try {
    const [allowed, remaining, retryAfter] = await redis.luaSlidingWindow(
      key,
      now,
      cutoff,
      limit,
      window,
      member
    );

    return {
      allowed: allowed === 1,
      remaining,
      retryAfter,
      limit,
    };
  } catch (error) {
    console.error('Lua Sliding Window strategy encountered error:', error.message);
    throw error;
  }
}

module.exports = {
  allowRequest,
};
