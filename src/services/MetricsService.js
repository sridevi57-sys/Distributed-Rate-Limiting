const redis = require('../config/redis');

let allowedRequests = 0;
let blockedRequests = 0;
let unavailableRequests = 0;
let activeRequests = 0;
let maxConcurrent = 0;
let totalLatencyMs = 0;
let completedRequests = 0;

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
 * Tracks request concurrency.
 */
function incrementUnavailable() { unavailableRequests++; }

function incrementActiveRequests() {
  activeRequests++;
  if (activeRequests > maxConcurrent) {
    maxConcurrent = activeRequests;
  }
}

function decrementActiveRequests() {
  if (activeRequests > 0) {
    activeRequests--;
  }
}

/**
 * Records request latency for average calculations.
 */
function recordLatency(latencyMs) {
  totalLatencyMs += latencyMs;
  completedRequests++;
}

/**
 * Compiles and returns internal service metrics.
 */
function getMetrics() {
  const avgLatency = completedRequests > 0 
    ? parseFloat((totalLatencyMs / completedRequests).toFixed(2)) 
    : 0;

  return {
    requests: allowedRequests + blockedRequests + unavailableRequests,
    unavailable: unavailableRequests,
    blocked: blockedRequests,
    allowed: allowedRequests,
    activeRequests,
    maxConcurrent,
    averageLatencyMs: avgLatency,
    redisReconnects: redis.getReconnectCount ? redis.getReconnectCount() : 0,
    uptimeSeconds: Math.floor(process.uptime()),
  };
}

module.exports = {
  incrementAllowed,
  incrementBlocked,
  incrementUnavailable,
  incrementActiveRequests,
  decrementActiveRequests,
  recordLatency,
  getMetrics,
};

