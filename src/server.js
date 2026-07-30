require('dotenv').config();
const redis = require('./config/redis');
const ConfigService = require('./services/ConfigService');
const app = require('./app');

const PORT = process.env.PORT || 3000;
let server;

async function bootstrap() {
  try {
    // Attempt initial connection to Redis
    console.log('Connecting to Redis...');
    try {
      await redis.connect();
      console.log('Connected to Redis');

      // Redis PING check before accepting traffic
      console.log('Sending PING to Redis...');
      const pong = await redis.ping();
      console.log(`Redis Ping Response: ${pong}`);
      if (pong !== 'PONG') {
        throw new Error(`Unexpected Redis response to PING: ${pong}`);
      }
    } catch (redisStartupErr) {
      console.warn(`[Redis Warn] Initial Redis connection failed: ${redisStartupErr.message}. Running in degraded state...`);
    }

    // Attach error listener for post-startup transient Redis errors.
    redis.on('error', (err) => {
      console.error('Redis error encountered:', err.message);
    });

    // Initialize the configuration service (caching/PubSub)
    try {
      await ConfigService.init();
    } catch (configErr) {
      console.warn(`[ConfigService Warn] Configuration sync initialization failed: ${configErr.message}`);
    }

    // Start Express server
    server = app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  } catch (error) {
    console.error('Bootstrap failed:', error.message);
    process.exit(1);
  }
}

// Graceful shutdown handler
const gracefulShutdown = (signal) => {
  console.log(`\n[Server] Received ${signal}. Starting graceful shutdown...`);

  // Enforce a simple safety timeout to force termination if active connections take too long to close
  const forceExitTimeout = setTimeout(() => {
    console.error('[Server] Graceful shutdown timed out. Force exiting.');
    process.exit(1);
  }, 10000);

  if (server) {
    // Stop accepting new HTTP requests and wait for pending requests to finish
    server.close(async (err) => {
      if (err) {
        console.error('[Server] Error while closing HTTP server:', err.message);
      } else {
        console.log('[Server] HTTP server stopped successfully.');
      }

      // Close all Redis client connections
      try {
        await ConfigService.close();
        await redis.quit();
        console.log('[Server] Redis connections closed successfully.');
        clearTimeout(forceExitTimeout);
        process.exit(0);
      } catch (redisError) {
        console.error('[Server] Error closing Redis connections:', redisError.message);
        process.exit(1);
      }
    });
  } else {
    // If server never started, just close Redis and exit
    redis.quit()
      .then(() => ConfigService.close())
      .then(() => {
        clearTimeout(forceExitTimeout);
        process.exit(0);
      })
      .catch(() => process.exit(1));
  }
};

// Listen for termination signals
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

bootstrap();

