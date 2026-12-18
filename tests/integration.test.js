process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-integration-tests-only';
const request = require('supertest');
const http = require('http');
const app = require('../src/app');
const redis = require('../src/config/redis');
const ConfigService = require('../src/services/ConfigService');
const config = require('../src/config/rateLimiterConfig');
const jwt = require('jsonwebtoken');
const { migrate, pool } = require('../src/db');
const PolicyService = require('../src/services/PolicyService');
const BehaviorService = require('../src/services/BehaviorService');
const { Server } = require('socket.io');
const socketClient = require('socket.io-client');
const { attachRealtime } = require('../src/realtime');
const crypto = require('crypto');

describe('Distributed Rate Limiter Integration Tests', () => {
  let serverA;
  let serverB;
  let ioServer;
  let realtime;
  let alertSocket;
  const PORT_A = 3002;
  const PORT_B = 3003;

  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO admin_users(id,email,password_hash) VALUES(1,'test@example.com','test-only') ON CONFLICT(id) DO NOTHING");
    // Start Redis if not already active
    if (redis.status !== 'ready' && redis.status !== 'connecting') {
      await redis.connect();
    }
    await ConfigService.init();
    await PolicyService.initialize();

    // Start two real HTTP servers for testing distributed behaviors
    serverA = http.createServer(app).listen(PORT_A);
    serverB = http.createServer(app).listen(PORT_B);
    ioServer = new Server(serverA);
    realtime = await attachRealtime(ioServer);
  });

  afterAll(async () => {
    // Terminate servers
    if (alertSocket) alertSocket.disconnect();
    await realtime.close();
    await new Promise((resolve) => ioServer.close(resolve));
    await new Promise((resolve) => serverB.close(resolve));
    await BehaviorService.waitForIdle();

    // Close Redis subscription and connections
    await ConfigService.close();
    await redis.quit();
    await pool.end();
  });

  beforeEach(async () => {
    await BehaviorService.waitForIdle();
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
        .set('Authorization', `Bearer ${jwt.sign({ id: 1, email: 'test@example.com', role: 'admin' }, process.env.JWT_SECRET || 'test-secret')}`)
        .send({ limit: 2, window: 60 })
        .expect(200);

      // Wait a short time for Pub/Sub to propagate and update caches
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Server B should now reflect the new limit of 2 (1 request was already consumed)
      await request(`http://localhost:${PORT_B}`).get('/hello').expect(200); // 2nd request
      await request(`http://localhost:${PORT_B}`).get('/hello').expect(429); // 3rd request (blocked!)
    });
  });

  describe('BehaviorGuard integration', () => {
    it('raises risk, stores dashboard data, and enforces an admin restriction across instances', async () => {
      config.ALGORITHM = 'luaSliding';
      await ConfigService.updateRouteConfig('hello', 3, 60);
      const key = 'integration-client-unique-key-12345';
      const clientId = crypto.createHmac('sha256', process.env.CLIENT_HASH_SECRET || process.env.JWT_SECRET).update(`key:${key}`).digest('hex').slice(0, 32);
      const adminToken = jwt.sign({ id: 1, email: 'test@example.com', role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '1h' });
      const alerts = [];
      alertSocket = socketClient(`http://localhost:${PORT_A}`, { auth: { token: adminToken }, transports: ['websocket'] });
      alertSocket.on('alert', (alert) => alerts.push(alert));
      await new Promise((resolve, reject) => { alertSocket.once('connect', resolve); alertSocket.once('connect_error', reject); });
      for (let i = 0; i < 26; i++) {
        await request(`http://localhost:${i % 2 ? PORT_A : PORT_B}`).get('/hello').set('X-API-Key', key);
      }
      let highRisk;
      for (let i = 0; i < 10; i++) {
        highRisk = await request(`http://localhost:${PORT_A}`).get('/hello').set('X-API-Key', key);
        if (['High', 'Critical'].includes(highRisk.headers['x-risk-level'])) break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(['High', 'Critical']).toContain(highRisk.headers['x-risk-level']);
      let found = false;
      for (let i = 0; i < 30; i++) {
        const row = await pool.query('SELECT count(*)::int count FROM request_logs WHERE client_id=$1', [clientId]);
        if (row.rows[0].count >= 20) { found = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(found).toBe(true);
      for (let i = 0; i < 30 && !alerts.some((alert) => alert.client_id === clientId); i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(alerts.map((alert) => alert.client_id)).toContain(clientId);
      const overview = await request(`http://localhost:${PORT_B}`).get('/api/admin/overview').set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(overview.body.blocked).toBeGreaterThan(0);
      await request(`http://localhost:${PORT_A}`).post(`/api/admin/clients/${clientId}/restriction`)
        .set('Authorization', `Bearer ${adminToken}`).send({ seconds: 120, reason: 'Integration test restriction' }).expect(200);
      const restricted = await request(`http://localhost:${PORT_B}`).get('/hello').set('X-API-Key', key).expect(429);
      expect(Number(restricted.headers['retry-after'])).toBeGreaterThan(0);
      await request(`http://localhost:${PORT_A}`).delete(`/api/admin/clients/${clientId}/restriction`)
        .set('Authorization', `Bearer ${adminToken}`).expect(200);
      alertSocket.disconnect();
    });
  });
});
