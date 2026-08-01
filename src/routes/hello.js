const express = require('express');
const router = express.Router();

/**
 * @openapi
 * /hello:
 *   get:
 *     summary: Retrieve a basic greeting
 *     description: Returns a JSON object with a greeting message. This endpoint is configured with a high rate limit of 100 requests per minute by default.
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
 *                   example: Hello
 *       429:
 *         $ref: '#/components/responses/RateLimited'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
router.get('/hello', (req, res) => {
  res.json({ message: "Hello" });
});

module.exports = router;
