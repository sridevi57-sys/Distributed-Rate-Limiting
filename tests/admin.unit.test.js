process.env.JWT_SECRET = 'a-test-secret-with-at-least-thirty-two-characters';
jest.mock('../src/config/redis', () => ({ defineCommand: jest.fn(), adminCounter: jest.fn(async () => 1), get: jest.fn(), set: jest.fn(), ttl: jest.fn(async () => -2) }));
jest.mock('../src/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../src/services/PolicyService', () => ({ get: jest.fn(async () => ({ adaptiveEnabled: true })), update: jest.fn() }));
jest.mock('../src/services/ConfigService', () => ({ getRouteConfig: jest.fn(), updateRouteConfig: jest.fn() }));

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../src/db');
const router = require('../src/routes/admin');
const app = express();
app.use(express.json());
app.use('/api/admin', router);
const token = jwt.sign({ id: 1, email: 'admin@example.com', role: 'admin' }, process.env.JWT_SECRET);

describe('administrator API', () => {
  beforeEach(() => pool.query.mockReset());

  test('requires a token for dashboard statistics', async () => {
    await request(app).get('/api/admin/overview').expect(401);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('accepts a valid password and returns a JWT', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 1, email: 'admin@example.com', password_hash: await bcrypt.hash('a-long-password', 4) }] });
    const response = await request(app).post('/api/admin/auth/login').send({ email: 'admin@example.com', password: 'a-long-password' }).expect(200);
    expect(jwt.verify(response.body.token, process.env.JWT_SECRET).role).toBe('admin');
  });

  test('rejects an incorrect password', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 1, email: 'admin@example.com', password_hash: await bcrypt.hash('a-long-password', 4) }] });
    await request(app).post('/api/admin/auth/login').send({ email: 'admin@example.com', password: 'wrong' }).expect(401);
  });

  test('rejects laboratory-scoped tokens at admin routes', async () => {
    const lab = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { audience: 'behaviorguard-lab' });
    await request(app).get('/api/admin/me').set('Authorization', `Bearer ${lab}`).expect(401);
  });

  test('prevents invalid restriction changes', async () => {
    await request(app).post('/api/admin/clients/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/restriction')
      .set('Authorization', `Bearer ${token}`).send({ seconds: 9999999, reason: 'test' }).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
