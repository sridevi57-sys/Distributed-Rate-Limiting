const express = require('express');
const router = express.Router();
const config = require('../config/rateLimiterConfig');

router.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    instance: process.env.INSTANCE_NAME || process.env.PORT || '3000',
    algorithm: config.ALGORITHM,
  });
});

module.exports = router;
