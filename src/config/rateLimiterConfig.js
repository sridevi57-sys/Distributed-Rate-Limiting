module.exports = {
  LIMIT: parseInt(process.env.RATE_LIMIT_LIMIT, 10) || 10,
  WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW, 10) || 60, // in seconds
  ALGORITHM: process.env.RATE_LIMIT_ALGORITHM || 'sliding', // 'fixed' or 'sliding'
  KEY_PREFIX: 'rl:global',
};
