require('dotenv').config();
const redis = require('./config/redis');
const app = require('./app');

const PORT = process.env.PORT || 3000;

async function bootstrap() {
  try {
    // Attempt initial connection to Redis (fail-fast)
    console.log('Connecting to Redis...');
    await redis.connect();
    console.log('Connected to Redis');

    // Redis PING check before accepting traffic
    console.log('Sending PING to Redis...');
    const pong = await redis.ping();
    console.log(`Redis Ping Response: ${pong}`);
    if (pong !== 'PONG') {
      throw new Error(`Unexpected Redis response to PING: ${pong}`);
    }

    // Attach error listener for post-startup transient Redis errors.
    // This prevents the application from crashing if Redis briefly disconnects.
    redis.on('error', (err) => {
      console.error('Redis error encountered:', err.message);
    });

    // Start Express server
    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  } catch (error) {
    console.error('Failed to establish initial Redis connection:', error.message);
    process.exit(1);
  }
}

bootstrap();
