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
 *           X-RateLimit-Limit:
 *             schema:
 *               type: integer
 *             description: Maximum requests allowed in the active window.
 *           X-RateLimit-Remaining:
 *             schema:
 *               type: integer
 *             description: Remaining allowed requests in the active window.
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
 */
router.get('/hello', (req, res) => {
  res.json({ message: "Hello" });
});

module.exports = router;
