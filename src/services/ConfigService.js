const redis = require('../config/redis');
const config = require('../config/rateLimiterConfig');

const PUB_SUB_CHANNEL = 'rl:config:updates';

/**
 * Initializes the configuration service:
 * 1. Connects the Subscriber Redis client if not already connected.
 * 2. Subscribes to configuration update events.
 * 3. Pre-populates Redis with default configurations if they don't exist yet.
 */
async function init() {
  const redisSub = redis.redisSub;

  // Connect subscriber if lazy connection has not started
  if (redisSub.status !== 'ready' && redisSub.status !== 'connecting') {
    console.log('[ConfigService] Connecting subscriber Redis...');
    await redisSub.connect();
  }

  // Subscribe to updates channel
  await redisSub.subscribe(PUB_SUB_CHANNEL);
  console.log(`[ConfigService] Subscribed to Pub/Sub channel: ${PUB_SUB_CHANNEL}`);

  // Register subscription message handler
  redisSub.on('message', (channel, message) => {
    if (channel === PUB_SUB_CHANNEL) {
      try {
        const { routeName, limit, window } = JSON.parse(message);
        console.log(`[ConfigService] Config updated via Pub/Sub for route '${routeName}': limit=${limit}, window=${window}`);

      } catch (err) {
        console.error('[ConfigService] Failed to parse Pub/Sub config update message:', err.message);
      }
    }
  });

  // Pre-populate defaults in Redis if they are not already set
  try {
    for (const [routeName, routeDefault] of Object.entries(config.ROUTES || {})) {
      const key = `rl:config:${routeName}`;
      const exists = await redis.exists(key);
      if (!exists) {
        console.log(`[ConfigService] Initializing Redis config for route '${routeName}' with defaults:`, routeDefault);
        await redis.set(key, JSON.stringify(routeDefault));
      }
    }
  } catch (err) {
    console.error('[ConfigService] Failed to initialize default configurations in Redis:', err.message);
  }
}

/**
 * Closes the subscription client connection.
 */
async function close() {
  console.log('[ConfigService] Closing subscriber Redis connection...');
  await redis.redisSub.quit();
}

/**
 * Retrieves the configuration for a given route name.
 * Reads the shared Redis configuration and falls back to hardcoded defaults.
 * 
 * @param {string} routeName Route name (e.g. 'hello', 'expensive', 'health')
 * @returns {Promise<{limit: number, window: number}>}
 */
async function getRouteConfig(routeName) {
  // Query Redis for the current shared policy.
  const key = `rl:config:${routeName}`;
  let configData = null;

  try {
    const data = await redis.get(key);
    if (data) {
      configData = JSON.parse(data);
    }
  } catch (err) {
    // Fail-closed / propagating connection errors to return 503 at middleware level
    console.error(`[ConfigService] Error reading config from Redis for route '${routeName}':`, err.message);
    throw err;
  }

  // Fallback to default if not in Redis
  if (!configData) {
    const routeDefaults = (config.ROUTES && config.ROUTES[routeName]) || {
      limit: config.DEFAULT_LIMIT,
      window: config.DEFAULT_WINDOW,
    };
    configData = routeDefaults;

    // Persist defaults to Redis for future queries
    try {
      await redis.set(key, JSON.stringify(configData));
    } catch (err) {
      console.error(`[ConfigService] Error setting default config in Redis for route '${routeName}':`, err.message);
    }
  }

  return configData;
}

/**
 * Updates a route's configuration in Redis and publishes the event to trigger cache invalidation.
 * 
 * @param {string} routeName Route name
 * @param {number} limit Maximum requests
 * @param {number} window Window in seconds
 */
async function updateRouteConfig(routeName, limit, window) {
  const key = `rl:config:${routeName}`;
  const configValue = { limit, window };

  // Write to Redis
  await redis.set(key, JSON.stringify(configValue));

  // Publish Pub/Sub update
  await redis.publish(PUB_SUB_CHANNEL, JSON.stringify({ routeName, limit, window }));


}

module.exports = {
  init,
  close,
  getRouteConfig,
  updateRouteConfig,
};
