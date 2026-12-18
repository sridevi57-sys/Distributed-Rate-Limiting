const jwt = require('jsonwebtoken');
const redis = require('./config/redis');

async function attachRealtime(io) {
  io.use((socket, next) => {
    try {
      socket.admin = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      if (!Number.isFinite(socket.admin.exp)) throw new Error('Token expiry required');
      if (socket.admin.role !== 'admin') throw new Error('Administrator role required');
      next();
    } catch (_) { next(new Error('Unauthorized')); }
  });
  io.on('connection', (socket) => {
    const milliseconds = Math.max(0, socket.admin.exp * 1000 - Date.now());
    const timeout = setTimeout(() => socket.disconnect(true), milliseconds);
    socket.on('disconnect', () => clearTimeout(timeout));
  });

  const subscriber = redis.duplicate();
  await subscriber.connect();
  await subscriber.subscribe('bg:events');
  subscriber.on('message', (_, raw) => {
    try { const event = JSON.parse(raw); io.emit(event.type, event.data); }
    catch (error) { console.error('[events]', error.message); }
  });
  return {
    close: async () => {
      io.disconnectSockets(true);
      await subscriber.quit();
    },
  };
}

module.exports = { attachRealtime };
