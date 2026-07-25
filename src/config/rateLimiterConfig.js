module.exports = {
  DEFAULT_LIMIT: parseInt(process.env.RATE_LIMIT_LIMIT, 10) || 10,
  DEFAULT_WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW, 10) || 60, // in seconds
  ALGORITHM: process.env.RATE_LIMIT_ALGORITHM || 'sliding', // 'fixed' or 'sliding'
  ROUTES: {
    hello: { limit: 100, window: 60 },
    health: { limit: 1000, window: 60 },
    expensive: { limit: 5, window: 60 }
  }
};
