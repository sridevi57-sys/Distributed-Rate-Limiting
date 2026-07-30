const config = require('../config/rateLimiterConfig');
const registry = require('../strategies/strategyRegistry');
const keyGenerator = require('../utils/keyGenerator');
const ConfigService = require('./ConfigService');

/**
 * Default helper to extract client IP from the request.
 * 
 * @param {Express.Request} req Express request object
 * @returns {string} Client identifier
 */
function getClientIdentifier(req) {
  return req.ip;
}

/**
 * Coordinates and executes the rate limiting check.
 * 
 * @param {Express.Request} req Express request object
 * @param {string} [clientIdentifier] Optional pre-extracted client identity
 * @returns {Promise<{allowed: boolean, remaining: number, retryAfter: number, limit: number, route: string, routeName: string}>}
 */
async function check(req, clientIdentifier) {
  const identifier = clientIdentifier || getClientIdentifier(req);
  const path = req.path;

  let routeName = 'global';

  // Match the path against configured routes
  // E.g., if path is '/hello', it matches the 'hello' key in config.ROUTES
  const matchedRoute = Object.keys(config.ROUTES || {}).find(
    (r) => path === `/${r}` || path.startsWith(`/${r}/`)
  );

  if (matchedRoute) {
    routeName = matchedRoute;
  }

  // Retrieve limit and window dynamically from ConfigService (caching + Redis)
  const { limit, window } = await ConfigService.getRouteConfig(routeName);

  // Generate Redis key using central utility
  const key = keyGenerator.generateKey(routeName, identifier);

  // Retrieve algorithm strategy
  const strategy = registry[config.ALGORITHM];
  if (!strategy) {
    throw new Error(`Strategy '${config.ALGORITHM}' not registered in strategy registry.`);
  }

  // Execute algorithm validation
  const result = await strategy.allowRequest(key, limit, window);

  return {
    ...result,
    route: path,
    routeName,
  };
}

module.exports = {
  check,
  getClientIdentifier,
};

