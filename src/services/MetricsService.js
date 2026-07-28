const config = require('../config/rateLimiterConfig');
const redis = require('../config/redis');

let allowedRequests = 0;
let blockedRequests = 0;

/**
 * Increments the allowed requests counter.
 */
function incrementAllowed() {
  allowedRequests++;
}

/**
 * Increments the blocked requests counter.
 */
function incrementBlocked() {
  blockedRequests++;
}

/**
 * Compiles and returns internal service metrics.
 * 
 * @returns {{algorithm: string, allowedRequests: number, blockedRequests: number, redisConnected: boolean, uptime: number}}
 */
function getMetrics() {
  return {
    algorithm: config.ALGORITHM,
    allowedRequests,
    blockedRequests,
    redisConnected: redis.status === 'ready',
    uptime: Math.floor(process.uptime()),
  };
}

module.exports = {
  incrementAllowed,
  incrementBlocked,
  getMetrics,
};
