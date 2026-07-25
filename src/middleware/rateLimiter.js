const RateLimiter = require('../services/RateLimiter');
const { generateRequestId } = require('../utils/requestId');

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

async function rateLimiter(req, res, next) {
  // Generate Request ID for observability
  req.requestId = generateRequestId();
  
  const clientIdentifier = getClientIdentifier(req);
  const instance = process.env.INSTANCE_NAME || 'Unknown';

  try {
    const result = await RateLimiter.check(req, clientIdentifier);

    // Set standard rate limiting headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);

    // If count exceeds limit, block and return 429
    if (!result.allowed) {
      res.setHeader('Retry-After', result.retryAfter);
      
      // Log blocked request
      console.log(`[${instance}] BLOCK ID: ${req.requestId} | IP: ${clientIdentifier} | Route: ${req.path} | Retry After: ${result.retryAfter}s`);

      return res.status(429).json({
        error: 'Too Many Requests',
        limit: result.limit,
        retryAfter: `${result.retryAfter} seconds`
      });
    }

    // Log allowed request
    console.log(`[${instance}] ALLOW ID: ${req.requestId} | IP: ${clientIdentifier} | Route: ${req.path} | Remaining: ${result.remaining}`);

    next();
  } catch (error) {
    // Fail-open strategy: log Redis errors and allow the request to proceed
    console.error(`[${instance}] Rate limiter error for ID ${req.requestId}:`, error.message);
    next();
  }
}

module.exports = rateLimiter;

