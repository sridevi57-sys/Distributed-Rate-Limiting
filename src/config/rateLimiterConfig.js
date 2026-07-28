module.exports = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  DEFAULT_LIMIT: parseInt(process.env.RATE_LIMIT_LIMIT, 10) || 10,
  DEFAULT_WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW, 10) || 60, // in seconds
  ALGORITHM: process.env.RATE_LIMIT_ALGORITHM || 'luaSliding', // default algorithm
  ROUTES: {
    hello: {
      limit: parseInt(process.env.HELLO_LIMIT, 10) || 100,
      window: parseInt(process.env.HELLO_WINDOW, 10) || 60,
    },
    health: {
      limit: parseInt(process.env.HEALTH_LIMIT, 10) || 1000,
      window: parseInt(process.env.HEALTH_WINDOW, 10) || 60,
    },
    expensive: {
      limit: parseInt(process.env.EXPENSIVE_LIMIT, 10) || 5,
      window: parseInt(process.env.EXPENSIVE_WINDOW, 10) || 60,
    },
  },
};
