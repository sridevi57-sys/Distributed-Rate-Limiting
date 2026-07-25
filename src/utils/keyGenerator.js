/**
 * Generates a standard Redis key for rate limiting.
 * 
 * @param {string} route The name of the endpoint/route configuration (e.g. 'global', 'hello', 'expensive')
 * @param {string} identifier The client identity (e.g. IP address, API key, user ID)
 * @returns {string} Fully formatted Redis key (e.g. 'rl:global:::1')
 */
function generateKey(route, identifier) {
  return `rl:${route}:${identifier}`;
}

module.exports = {
  generateKey,
};
