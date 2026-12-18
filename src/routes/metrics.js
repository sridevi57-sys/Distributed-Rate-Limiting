const express = require('express');
const router = express.Router();
const MetricsService = require('../services/MetricsService');
const BehaviorService = require('../services/BehaviorService');

/**
 * @openapi
 * /metrics:
 *   get:
 *     summary: Retrieve rate limiting metrics
 *     description: Returns in-memory counts of allowed and blocked requests, current configuration, Redis connectivity, and server uptime.
 *     responses:
 *       200:
 *         description: OK
 *         headers:
 *           X-Correlation-ID:
 *             $ref: '#/components/headers/X-Correlation-ID'
 *           X-RateLimit-Limit:
 *             $ref: '#/components/headers/X-RateLimit-Limit'
 *           X-RateLimit-Remaining:
 *             $ref: '#/components/headers/X-RateLimit-Remaining'
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 requests:
 *                   type: integer
 *                   example: 5200
 *                 blocked:
 *                   type: integer
 *                   example: 96
 *                 allowed:
 *                   type: integer
 *                   example: 5104
 *                 activeRequests:
 *                   type: integer
 *                   example: 2
 *                 maxConcurrent:
 *                   type: integer
 *                   example: 18
 *                 averageLatencyMs:
 *                   type: number
 *                   example: 4.1
 *                 redisReconnects:
 *                   type: integer
 *                   example: 1
 *                 uptimeSeconds:
 *                   type: integer
 *                   example: 4820
 *       429:
 *         $ref: '#/components/responses/RateLimited'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
router.get('/metrics', (req, res) => {
  res.json({ ...MetricsService.getMetrics(), history: BehaviorService.persistenceMetrics() });
});

module.exports = router;
