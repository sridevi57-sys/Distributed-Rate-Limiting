const config = require('../config/rateLimiterConfig');

/**
 * Generates a standard Redis key for rate limiting.
 * Includes the active algorithm to prevent key collisions/type errors when switching strategies.
 * 
 * @param {string} route The name of the endpoint/route configuration (e.g. 'global', 'hello', 'expensive')
 * @param {string} identifier The client identity (e.g. IP address, API key, user ID)
 * @returns {string} Fully formatted Redis key (e.g. 'rl:luaSliding:hello:::1')
 */
function generateKey(route, identifier) {
  return `rl:${config.ALGORITHM}:${route}:${identifier}`;
}

module.exports = {
  generateKey,
};
