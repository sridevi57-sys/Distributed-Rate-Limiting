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
