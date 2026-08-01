const request = require('supertest');
const http = require('http');
const app = require('../src/app');
const redis = require('../src/config/redis');
const ConfigService = require('../src/services/ConfigService');
const config = require('../src/config/rateLimiterConfig');

describe('Distributed Rate Limiter Integration Tests', () => {
  let serverA;
  let serverB;
  const PORT_A = 3002;
  const PORT_B = 3003;

  beforeAll(async () => {
    // Start Redis if not already active
    if (redis.status !== 'ready' && redis.status !== 'connecting') {
      await redis.connect();
    }
    await ConfigService.init();

    // Start two real HTTP servers for testing distributed behaviors
    serverA = http.createServer(app).listen(PORT_A);
    serverB = http.createServer(app).listen(PORT_B);
  });

  afterAll(async () => {
    // Terminate servers
    await new Promise((resolve) => serverA.close(resolve));
    await new Promise((resolve) => serverB.close(resolve));

    // Close Redis subscription and connections
    await ConfigService.close();
    await redis.quit();
  });

  beforeEach(async () => {
    // Ensure clean state in Redis before each test
    await redis.flushdb();

    // Repopulate default configurations in Redis
    for (const [routeName, routeDefault] of Object.entries(config.ROUTES || {})) {
      await redis.set(`rl:config:${routeName}`, JSON.stringify(routeDefault));
    }
  });

  describe('Fixed Window Strategy', () => {
    beforeEach(() => {
      config.ALGORITHM = 'fixed';
    });

    it('should allow requests below limit and set rate limit headers', async () => {
      const response = await request(`http://localhost:${PORT_A}`)
        .get('/hello')
        .expect(200);

      expect(response.body).toEqual({ message: 'Hello' });
      expect(response.headers).toHaveProperty('x-ratelimit-limit');
      expect(response.headers).toHaveProperty('x-ratelimit-remaining');
      expect(response.headers).toHaveProperty('x-correlation-id');
    });

    it('should block requests above limit and return 429 with Retry-After', async () => {
      // Set route config to a low limit for quick testing
      await ConfigService.updateRouteConfig('hello', 2, 60);

      // Hit server A 2 times
      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);
      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);

      // 3rd hit should fail
      const response = await request(`http://localhost:${PORT_A}`)
        .get('/hello')
        .expect(429);

      expect(response.body).toHaveProperty('error', 'Too Many Requests');
      expect(response.body).toHaveProperty('limit', 2);
      expect(response.body).toHaveProperty('retryAfter');
      expect(response.headers).toHaveProperty('retry-after');
    });
  });

  describe('Sliding Window Strategy', () => {
    beforeEach(() => {
      config.ALGORITHM = 'sliding';
    });

    it('should slide window and allow requests over time', async () => {
      // Limit of 2 requests per 2 seconds
      await ConfigService.updateRouteConfig('hello', 2, 2);

      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);
      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);
      await request(`http://localhost:${PORT_A}`).get('/hello').expect(429);

      // Wait 2.1 seconds for window to slide out
      await new Promise((resolve) => setTimeout(resolve, 2100));

      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);
    });
  });

  describe('Lua Sliding Window Strategy', () => {
    beforeEach(() => {
      config.ALGORITHM = 'luaSliding';
    });

    it('should block requests above limit using atomic Lua script', async () => {
      await ConfigService.updateRouteConfig('hello', 1, 60);

      await request(`http://localhost:${PORT_A}`).get('/hello').expect(200);
      await request(`http://localhost:${PORT_A}`).get('/hello').expect(429);
    });
  });

  describe('Multi-Instance Sharing', () => {
    beforeEach(() => {
      config.ALGORITHM = 'luaSliding';
    });

    it('should share rate limiting state across server A and B', async () => {
      // Configure strict limit on expensive route: 3 requests per 60s
      await ConfigService.updateRouteConfig('expensive', 3, 60);

      // Consume quota from both instances
      await request(`http://localhost:${PORT_A}`).get('/expensive').expect(200);
      await request(`http://localhost:${PORT_B}`).get('/expensive').expect(200);
      await request(`http://localhost:${PORT_A}`).get('/expensive').expect(200);

      // 4th request on either instance should fail
      await request(`http://localhost:${PORT_B}`).get('/expensive').expect(429);
      await request(`http://localhost:${PORT_A}`).get('/expensive').expect(429);
    });
  });

  describe('Dynamic Config Updates (Pub/Sub)', () => {
    beforeEach(() => {
      config.ALGORITHM = 'luaSliding';
    });

    it('should propagate dynamic limit changes to all running server instances', async () => {
      // Initialize Hello endpoint to high limit
      await ConfigService.updateRouteConfig('hello', 100, 60);

      // Verify request on Server B goes through
      await request(`http://localhost:${PORT_B}`).get('/hello').expect(200);

      // Perform administrative update to Server A
      await request(`http://localhost:${PORT_A}`)
        .put('/config/hello')
        .send({ limit: 2, window: 60 })
        .expect(200);

      // Wait a short time for Pub/Sub to propagate and update caches
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Server B should now reflect the new limit of 2 (1 request was already consumed)
      await request(`http://localhost:${PORT_B}`).get('/hello').expect(200); // 2nd request
      await request(`http://localhost:${PORT_B}`).get('/hello').expect(429); // 3rd request (blocked!)
    });
  });
});
