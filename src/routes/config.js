const express = require('express');
const router = express.Router();
const { z } = require('zod');
const ConfigService = require('../services/ConfigService');
const { requireAdmin, adminLimiter } = require('../middleware/adminAuth');

// Define validation schemas
const configSchema = z.object({
  limit: z.number({
    required_error: 'limit is required',
    invalid_type_error: 'limit must be a number',
  }).int('limit must be an integer').positive('limit must be greater than 0'),
  window: z.number({
    required_error: 'window is required',
    invalid_type_error: 'window must be a number',
  }).int('window must be an integer').positive('window must be greater than 0'),
});

const routeSchema = z.enum(['hello', 'expensive', 'health'], {
  errorMap: () => ({ message: 'Invalid route. Allowed routes: hello, expensive, health' })
});

/**
 * @openapi
 * /config/{route}:
 *   put:
 *     summary: Dynamically update rate limit config for a route
 *     description: Updates the request limit and time window in Redis and invalidates memory caches on all instances via Pub/Sub.
 *     parameters:
 *       - in: path
 *         name: route
 *         required: true
 *         schema:
 *           type: string
 *           enum: [hello, expensive, health]
 *         description: The name of the route configuration to update
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               limit:
 *                 type: integer
 *                 example: 20
 *               window:
 *                 type: integer
 *                 example: 30
 *     responses:
 *       200:
 *         description: Rate limit updated successfully
 *         headers:
 *           X-Correlation-ID:
 *             $ref: '#/components/headers/X-Correlation-ID'
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Configuration updated successfully
 *                 route:
 *                   type: string
 *                   example: hello
 *                 config:
 *                   type: object
 *                   properties:
 *                     limit:
 *                       type: integer
 *                       example: 20
 *                     window:
 *                       type: integer
 *                       example: 30
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
router.put('/config/:route', adminLimiter, requireAdmin, async (req, res, next) => {
  try {
    // 1. Validate route path parameter
    const routeValidation = routeSchema.safeParse(req.params.route);
    if (!routeValidation.success) {
      return res.status(400).json({
        error: 'Validation Error',
        details: routeValidation.error.issues.map(err => err.message),
      });
    }

    // 2. Validate request body
    const bodyValidation = configSchema.safeParse(req.body);
    if (!bodyValidation.success) {
      return res.status(400).json({
        error: 'Validation Error',
        details: bodyValidation.error.issues.map(err => `${err.path.join('.')}: ${err.message}`),
      });
    }

    const { route } = req.params;
    const { limit, window } = req.body;

    // 3. Update configuration and publish update
    await ConfigService.updateRouteConfig(route, limit, window);

    res.json({
      message: 'Configuration updated successfully',
      route,
      config: { limit, window },
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
