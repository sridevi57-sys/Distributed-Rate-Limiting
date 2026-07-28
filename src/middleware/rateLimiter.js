const RateLimiter = require('../services/RateLimiter');
const { generateRequestId } = require('../utils/requestId');
const MetricsService = require('../services/MetricsService');

/**
 * Returns the identity representing the client.
 * Currently defaults to IP address.
 * 
 * @param {Express.Request} req Express request object
 * @returns {string} Client identity
 */
function getClientIdentifier(req) {
  return req.ip;
}

/**
 * Rate Limiting Middleware.
 * Applies rate limiting rules, sets headers, increments metrics, and logs request details.
 */
async function rateLimiter(req, res, next) {
  // Generate Request ID for observability
  req.requestId = generateRequestId();
  
  const clientIdentifier = getClientIdentifier(req);
  const instance = process.env.INSTANCE_NAME || 'Unknown';
  const start = process.hrtime();

  try {
    const result = await RateLimiter.check(req, clientIdentifier);

    // Set standard rate limiting headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);

    // Attach finish listener to log request details in structured multi-line format
    res.on('finish', () => {
      const diff = process.hrtime(start);
      const durationMs = Math.round(diff[0] * 1e3 + diff[1] * 1e-6);
      const timestamp = new Date().toISOString().replace(/\.\d{3}/, ''); // format as 2026-07-28T19:22:14Z

      if (result.allowed) {
        MetricsService.incrementAllowed();
      } else {
        MetricsService.incrementBlocked();
      }

      const remaining = result.allowed ? result.remaining : 0;

      // Print structured multi-line log exactly as requested
      console.log(
        `${timestamp}\n` +
        `[${instance}]\n` +
        `${req.requestId}\n` +
        `${req.method} ${req.originalUrl}\n` +
        `${res.statusCode}\n` +
        `Remaining: ${remaining}\n` +
        `Latency: ${durationMs}ms\n`
      );
    });

    // If count exceeds limit, block and return 429
    if (!result.allowed) {
      res.setHeader('Retry-After', result.retryAfter);
      return res.status(429).json({
        error: 'Too Many Requests',
        limit: result.limit,
        retryAfter: `${result.retryAfter} seconds`
      });
    }

    next();
  } catch (error) {
    // Fail-open strategy: log Redis errors and allow the request to proceed
    res.on('finish', () => {
      const diff = process.hrtime(start);
      const durationMs = Math.round(diff[0] * 1e3 + diff[1] * 1e-6);
      const timestamp = new Date().toISOString().replace(/\.\d{3}/, '');

      MetricsService.incrementAllowed(); // treat fail-open as allowed for metrics

      console.error(
        `${timestamp}\n` +
        `[${instance}]\n` +
        `${req.requestId}\n` +
        `${req.method} ${req.originalUrl}\n` +
        `${res.statusCode}\n` +
        `Remaining: Error (Fail-Open)\n` +
        `Latency: ${durationMs}ms\n` +
        `Error: ${error.message}\n`
      );
    });

    next();
  }
}

module.exports = rateLimiter;
