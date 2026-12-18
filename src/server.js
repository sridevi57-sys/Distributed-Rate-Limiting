require('dotenv').config();
const redis = require('./config/redis');
const ConfigService = require('./services/ConfigService');
const app = require('./app');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const { pool, migrate, prune } = require('./db');
const PolicyService = require('./services/PolicyService');
const BehaviorService = require('./services/BehaviorService');

const PORT = process.env.PORT || 3000;
let server;
let eventsSub;
let pruneTimer;

async function bootstrap() {
  try {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    await migrate();
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      if (process.env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');
      const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
      await pool.query('INSERT INTO admin_users(email,password_hash) VALUES($1,$2) ON CONFLICT(email) DO NOTHING', [process.env.ADMIN_EMAIL.toLowerCase(), hash]);
    }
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
      await PolicyService.initialize();
    } catch (configErr) {
      console.warn(`[ConfigService Warn] Configuration sync initialization failed: ${configErr.message}`);
    }

    // Start Express server
    server = http.createServer(app);
    const io = new Server(server, { cors: { origin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173' } });
    io.use((socket, next) => {
      try {
        const token = socket.handshake.auth.token;
        const jwt = require('jsonwebtoken');
        socket.admin = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        next();
      } catch (_) { next(new Error('Unauthorized')); }
    });
    io.on('connection', (socket) => {
      const milliseconds = Math.max(0, socket.admin.exp * 1000 - Date.now());
      const timeout = setTimeout(() => socket.disconnect(true), milliseconds);
      socket.on('disconnect', () => clearTimeout(timeout));
    });
    eventsSub = redis.duplicate();
    await eventsSub.connect();
    await eventsSub.subscribe('bg:events');
    eventsSub.on('message', (_, raw) => { try { const event = JSON.parse(raw); io.emit(event.type, event.data); } catch (e) { console.error('[events]', e.message); } });
    pruneTimer = setInterval(async () => { try { await prune(await PolicyService.get()); } catch (e) { console.error('[retention]', e.message); } }, 86400000);
    server.listen(PORT, () => {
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
        clearInterval(pruneTimer);
        await BehaviorService.waitForIdle();
        if (eventsSub) await eventsSub.quit();
        await ConfigService.close();
        await redis.quit();
        await pool.end();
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

