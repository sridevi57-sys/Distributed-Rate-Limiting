const express = require('express');
const router = express.Router();
const MetricsService = require('../services/MetricsService');

/**
 * @openapi
 * /metrics:
 *   get:
 *     summary: Retrieve rate limiting metrics
 *     description: Returns in-memory counts of allowed and blocked requests, current configuration, Redis connectivity, and server uptime.
 *     responses:
 *       200:
 *         description: OK
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 algorithm:
 *                   type: string
 *                   example: luaSliding
 *                 allowedRequests:
 *                   type: integer
 *                   example: 125
 *                 blockedRequests:
 *                   type: integer
 *                   example: 14
 *                 redisConnected:
 *                   type: boolean
 *                   example: true
 *                 uptime:
 *                   type: integer
 *                   example: 320
 */
router.get('/metrics', (req, res) => {
  res.json(MetricsService.getMetrics());
});

module.exports = router;
