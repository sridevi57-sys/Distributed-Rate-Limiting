const Redis = require('ioredis');

const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

let reconnectCount = 0;

const retryStrategy = (times) => {
  // Exponential backoff: 100ms, 200ms, 400ms, up to 3000ms
  const delay = Math.min(Math.pow(2, times) * 50, 3000);
  return delay;
};

// Instantiate primary Redis client with lazyConnect
const redis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
  retryStrategy,
});

// Instantiate subscriber Redis client with lazyConnect
const redisSub = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
  retryStrategy,
});

// Listen to reconnecting events to increment count
redis.on('reconnecting', () => {
  reconnectCount++;
  console.warn(`[Redis Primary] Reconnecting... Total attempts: ${reconnectCount}`);
});

redisSub.on('reconnecting', () => {
  reconnectCount++;
  console.warn(`[Redis Subscriber] Reconnecting... Total attempts: ${reconnectCount}`);
});

const getReconnectCount = () => reconnectCount;

// Attach helper properties/methods to the main redis export for backward compatibility
redis.redisSub = redisSub;
redis.getReconnectCount = getReconnectCount;

module.exports = redis;

