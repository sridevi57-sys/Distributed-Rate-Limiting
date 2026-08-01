const express = require('express');
const router = express.Router();

/**
 * @openapi
 * /expensive:
 *   get:
 *     summary: Simulate a resource-intensive operation
 *     description: Returns a success message. This endpoint is configured with a strict rate limit of 5 requests per minute to demonstrate the distributed rate limiting capabilities.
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
 *                 message:
 *                   type: string
 *                   example: This was an expensive operation!
 *       429:
 *         $ref: '#/components/responses/RateLimited'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
router.get('/expensive', (req, res) => {
  res.json({
    message: 'This was an expensive operation!',
  });
});

module.exports = router;
