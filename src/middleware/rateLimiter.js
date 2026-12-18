const RateLimiter = require('../services/RateLimiter');
const { generateRequestId } = require('../utils/requestId');
const MetricsService = require('../services/MetricsService');
const BehaviorService = require('../services/BehaviorService');

/**
 * Returns the identity representing the client.
 * Currently defaults to IP address.
 * 
 * @param {Express.Request} req Express request object
 * @returns {string} Client identity
 */
function getClientIdentifier(req) {
  return BehaviorService.identify(req);
}

/**
 * Rate Limiting Middleware.
 * Applies rate limiting rules, sets headers, increments metrics, and logs request details.
 */
async function rateLimiter(req, res, next) {
  // Increment active requests count on entry
  MetricsService.incrementActiveRequests();

  // Read or generate Correlation ID
  const suppliedId = req.headers['x-correlation-id'];
  const correlationId = typeof suppliedId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(suppliedId) ? suppliedId : generateRequestId();
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-ID', correlationId);
  
  let clientIdentifier;
  const instance = process.env.INSTANCE_NAME || 'Unknown';
  const start = process.hrtime();

  // State variables for finish tracking
  let allowed = false;
  let remaining = 0;
  let activeDecremented = false;
  let checkedResult;

  // Cleanup helper to decrement active requests exactly once
  const cleanupActive = () => {
    if (!activeDecremented) {
      activeDecremented = true;
      MetricsService.decrementActiveRequests();
    }
  };

  try {
    if (!require('../services/HistoryQueue').available()) throw new Error('History backpressure');
    try { clientIdentifier = getClientIdentifier(req); }
    catch (_) { cleanupActive(); return res.status(401).json({ error: 'Invalid traffic identity' }); }
    const decisionStart = performance.now();
    const result = await RateLimiter.check(req, clientIdentifier);
    result.decisionMs = performance.now() - decisionStart;
    checkedResult = result;
    allowed = result.allowed;
    remaining = result.remaining;

    // Set standard rate limiting headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-Risk-Level', result.behavior.level);
    res.setHeader('X-Serving-Instance', instance);
    res.setHeader('X-Risk-Score', result.behavior.score);
    res.setHeader('X-Base-Quota', result.baseLimit);
    res.setHeader('X-Decision-Ms', result.decisionMs.toFixed(3));
    if (req.trafficContext) res.setHeader('X-BG-Decision', Buffer.from(JSON.stringify(result)).toString('base64url'));

    // Attach listeners to track completion and decrement concurrency
    res.on('finish', () => {
      cleanupActive();

      const diff = process.hrtime(start);
      const durationMs = Math.round(diff[0] * 1e3 + diff[1] * 1e-6);

      MetricsService.recordLatency(durationMs);
      BehaviorService.persist(req, { ...checkedResult, status: res.statusCode }, durationMs)
        .catch((error) => console.error('[monitor] Persistence failed:', error.message));

      if (allowed) {
        MetricsService.incrementAllowed();
      } else {
        MetricsService.incrementBlocked();
      }

      // Log exactly one structured JSON line per request
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        requestId: correlationId,
        instance,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        remaining: allowed ? remaining : 0,
        latencyMs: durationMs,
      }));
    });

    res.on('close', cleanupActive);

    // If count exceeds limit, block and return 429
    if (!allowed) {
      res.setHeader('Retry-After', result.retryAfter);
      return res.status(429).json({
        error: 'Too Many Requests',
        limit: result.limit,
        retryAfter: `${result.retryAfter} seconds`
      });
    }

    next();
  } catch (error) {
    // Fail-Closed: Return 503 Service Unavailable when rate limiter fails (e.g. Redis connection is down)
    cleanupActive();
    MetricsService.incrementBlocked();

    const diff = process.hrtime(start);
    const durationMs = Math.round(diff[0] * 1e3 + diff[1] * 1e-6);
    MetricsService.recordLatency(durationMs);

    // Log the failed request in the same JSON format with error detail
    console.log(JSON.stringify({
      timestamp: new Date().toISOString(),
      requestId: correlationId,
      instance,
      method: req.method,
      path: req.path,
      status: 503,
      remaining: 0,
      latencyMs: durationMs,
      error: 'rate_limit_unavailable',
    }));

    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'Rate limiting service is temporarily unavailable',
    });
  }
}

module.exports = rateLimiter;

