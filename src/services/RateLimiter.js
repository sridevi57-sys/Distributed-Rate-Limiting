const config = require('../config/rateLimiterConfig');
const registry = require('../strategies/strategyRegistry');
const keyGenerator = require('../utils/keyGenerator');
const ConfigService = require('./ConfigService');
const PolicyService = require('./PolicyService');
const BehaviorService = require('./BehaviorService');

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
  const identifier = clientIdentifier || BehaviorService.identify(req);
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
  const routeConfig = await ConfigService.getRouteConfig(routeName);
  const ctx = req.trafficContext;
  const policy = ctx?.policy || await PolicyService.get();
  const behavior = await BehaviorService.observe(identifier, path, policy);
  const baseLimit = ctx?.baseLimit || (routeName === 'global' ? policy.defaultLimit : routeConfig.limit);
  const window = ctx?.window || (routeName === 'global' ? policy.defaultWindow : routeConfig.window);
  const adaptive = ctx ? ctx.mode === 'adaptive' : policy.adaptiveEnabled;
  const multipliers = { Low: 1, Medium: policy.mediumMultiplier, High: policy.highMultiplier, Critical: policy.criticalMultiplier };
  const limit = adaptive ? Math.max(1, Math.floor(baseLimit * multipliers[behavior.level])) : baseLimit;

  if (behavior.restrictionSeconds > 0) {
    return { allowed: false, remaining: 0, retryAfter: behavior.restrictionSeconds, limit, baseLimit, window, reason: 'Temporary administrator restriction', route: path, routeName, clientId: identifier, behavior };
  }

  // Generate Redis key using central utility
  const algorithm = ctx?.algorithm || config.ALGORITHM;
  const key = ctx ? `rl:${algorithm}:${routeName}:${identifier}` : keyGenerator.generateKey(routeName, identifier);

  // Retrieve algorithm strategy
  const strategy = registry[algorithm];
  if (!strategy) {
    throw new Error(`Strategy '${config.ALGORITHM}' not registered in strategy registry.`);
  }

  // Execute algorithm validation
  const result = await require('../strategies/atomic').check(algorithm,key,limit,window,identifier,adaptive?policy:null,baseLimit);

  return {
    ...result,
    route: path,
    routeName,
    clientId: identifier,
    behavior,
    baseLimit, window, algorithm, mode: adaptive ? 'adaptive' : 'static',
    reason: result.allowed ? 'Within effective quota' : 'Effective quota exhausted',
  };
}

module.exports = {
  check,
  getClientIdentifier,
};

