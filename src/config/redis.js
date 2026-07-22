const Redis = require('ioredis');

// Instantiate Redis with lazyConnect so we can manually control the initial connection attempt.
const redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
  lazyConnect: true,
});

module.exports = redis;
