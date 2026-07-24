# Distributed Rate Limiter - Day 2: Sliding Window Rate Limiter & Strategy Pattern

A robust, config-driven, Redis-backed rate limiter implemented in Node.js and Express. Today's release introduces the **Strategy Pattern** to separate algorithm details from the Express middleware, and implements a precise **Sliding Window** rate limiter using Redis Sorted Sets and pipelines.

---

## Folder Structure

```text
distributed-rate-limiter/
├── src/
│   ├── config/
│   │     redis.js                # Redis client connection configuration
│   │     rateLimiterConfig.js    # Rate limiting settings (Limit, Window, Strategy)
│   │
│   ├── middleware/
│   │     rateLimiter.js          # Express rate limiter middleware
│   │
│   ├── strategies/
│   │     fixedWindow.js          # Fixed Window algorithm strategy
│   │     slidingWindow.js        # Sliding Window algorithm strategy using Sorted Sets
│   │     strategyRegistry.js     # Registry mapping config names to strategies
│   │
│   ├── routes/
│   │     hello.js                # Express API routes
│   │
│   ├── app.js                    # Express app initialization
│   └── server.js                 # Application bootstrap entrypoint
```

---

## Configuration

The rate limiter is controlled dynamically from [rateLimiterConfig.js](file:///c:/Users/srinivas/Desktop/rate-limiter/src/config/rateLimiterConfig.js):

```javascript
module.exports = {
  LIMIT: parseInt(process.env.RATE_LIMIT_LIMIT, 10) || 10,
  WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW, 10) || 60, // in seconds
  ALGORITHM: process.env.RATE_LIMIT_ALGORITHM || 'sliding', // 'fixed' or 'sliding'
  KEY_PREFIX: 'rl:global',
};
```

You can toggle algorithms simply by setting `RATE_LIMIT_ALGORITHM` in your `.env` file (either `fixed` or `sliding`) and restarting the server.

---

## Algorithms & Comparison

### 1. Fixed Window
Discrete time slots of size $W$ are defined (e.g., 00:00–00:59). Each request increment a counter for the current slot. Once the count exceeds $L$, subsequent requests in that slot are rejected.
* **Advantages**:
  - Extremely simple to implement.
  - Very low memory usage (uses a single Redis counter per client per window).
  - Fast execution (single `INCR` and `EXPIRE` commands).
* **Disadvantages**:
  - **Boundary Bursts**: A client can send $L$ requests at $W - \epsilon$ (the very end of a window) and another $L$ requests at $W + \epsilon$ (the very start of the next window). This allows $2 \times L$ requests in a very short duration, doubling the allowed burst.

### 2. Sliding Window
Instead of rigid intervals, requests are measured on a sliding scale relative to the *current* timestamp. Request timestamps are stored in a Redis Sorted Set (ZSET) for each client.
* **Advantages**:
  - **Solves the boundary burst issue**: Guarantees that no client can exceed $L$ requests in *any* rolling $W$-second window.
  - Extremely accurate and fair rate limiting.
* **Disadvantages**:
  - Higher memory usage: Storing individual timestamps takes more space in Redis compared to a single integer counter.
  - More complex operations: Requires sorted set operations (`ZADD`, `ZREMRANGEBYSCORE`, `ZCARD`, `ZREM`) run in a pipeline.

---

## How to Test

Ensure you have a local Redis server running on default port `6379`.

### 1. Verification via Test Harness
We have created a test script that directly imports and verifies both strategies against your local Redis. Run the script:

```bash
node C:\Users\srinivas\.gemini\antigravity-ide\brain\97e7dc3f-4ae5-4977-bc6c-db4cba990490\scratch\test-harness.js
```

### 2. Verification via cURL (Server Integration)
1. Start the server:
   ```bash
   npm run dev
   ```
2. Fire 15 consecutive requests in a loop:
   ```bash
   for i in {1..15}; do curl -i http://localhost:3000/hello; echo ""; done
   ```
   * **Requests 1–10**: Will succeed (`200 OK`) and return decrementing `X-RateLimit-Remaining` headers.
   * **Requests 11–15**: Will fail with `429 Too Many Requests` and a precise `Retry-After` header.
