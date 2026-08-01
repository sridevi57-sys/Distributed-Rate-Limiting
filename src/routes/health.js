const express = require('express');
const router = express.Router();
const config = require('../config/rateLimiterConfig');
const redis = require('../config/redis');

/**
 * @openapi
 * /health:
 *   get:
 *     summary: Retrieve service health information
 *     description: Returns the status of the service, active instance name, current algorithm, Redis connectivity, and server uptime.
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
 *                 status:
 *                   type: string
 *                   example: UP
 *                 instance:
 *                   type: string
 *                   example: A
 *                 algorithm:
 *                   type: string
 *                   example: luaSliding
 *                 redis:
 *                   type: string
 *                   example: Connected
 *                 uptimeSeconds:
 *                   type: integer
 *                   example: 842
 *       429:
 *         $ref: '#/components/responses/RateLimited'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
router.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    instance: process.env.INSTANCE_NAME || 'Unknown',
    algorithm: config.ALGORITHM,
    redis: redis.status === 'ready' ? 'Connected' : 'Disconnected',
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

module.exports = router;
