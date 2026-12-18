const config = require('../config/rateLimiterConfig');
const registry = require('../strategies/strategyRegistry');
const keyGenerator = require('../utils/keyGenerator');
const ConfigService = require('./ConfigService');
const PolicyService = require('./PolicyService');
const BehaviorService = require('./BehaviorService');
const TrafficService = require('./TrafficService');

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
  const lab = TrafficService.readToken(req);
  const identifier = lab?.identity || clientIdentifier || BehaviorService.identify(req);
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
  const routeConfig = lab?.routeConfig || await ConfigService.getRouteConfig(routeName);
  const policy = lab?.policy || await PolicyService.get();
  const baseLimit = routeName === 'global' ? policy.defaultLimit : routeConfig.limit;
  const window = routeName === 'global' ? policy.defaultWindow : routeConfig.window;
  const key = keyGenerator.generateKey(routeName, identifier);
  if (!registry[config.ALGORITHM]) throw new Error('Unknown rate limit strategy');
  const started = process.hrtime.bigint();
  const result = await BehaviorService.decide(identifier, routeName, policy, key, config.ALGORITHM, baseLimit, window);
  return { ...result, redisDecisionMs: Number(process.hrtime.bigint() - started) / 1e6, route: path, routeName, clientId: identifier };

}

module.exports = {
  check,
  getClientIdentifier,
};

