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

## Core Interview Q&A

### 1. Why is Fixed Window unfair?
Fixed Window segments time into absolute, discrete buckets (e.g., 10:00-10:01). Since the counter resets at the exact edge of the window, a client can execute their entire quota at `10:00:59` and again at `10:01:01`. This allows 20 requests in 2 seconds, which defeats the purpose of rate limiting and creates unfair spikes of load on upstream servers.

### 2. Why does Sliding Window use a Redis Sorted Set?
To enforce a rolling window, we must log when past requests arrived so we can determine if they fall within the current $W$-second sliding interval. A Redis Sorted Set (ZSET) is the perfect data structure for this:
- We can store each request with its arrival time as the **score**.
- We can use `ZREMRANGEBYSCORE` to remove all logs older than the current sliding boundary (`now - WINDOW`).
- We can use `ZCARD` to count how many requests remain inside the window.

### 3. Why is `INCR` enough for Fixed Window but not for Sliding Window?
Fixed Window only counts occurrences inside a static bucket (e.g., `rl:fixed:clientIP:minute_index`). Because the bucket boundary is predefined, a single, atomic counter increment (`INCR`) is enough to keep track of total requests. 
Sliding Window, however, has a dynamic window boundary that moves with every millisecond. We cannot just increment a single number because we must know the exact arrival time of each individual past request to check if it has slid out of the active window yet.

### 4. Why did you choose Redis instead of an in-memory `Map`?
An in-memory `Map` lives inside the RAM of a single Node.js process. This approach fails in production environments for two reasons:
1. **No Shared State**: In a distributed deployment with multiple Express instances behind a load balancer, they cannot share their local memory. A client could bypass the rate limit by hitting different servers.
2. **State Loss**: If a server restarts, all rate-limiting history is lost.
Redis provides a centralized, ultra-fast memory store that allows multiple application servers to share the same rate-limit state.

### 5. What happens if two Express servers share the same Redis?
Both servers will query and update the same key prefix `rl:global:${clientIp}`. Because Redis is single-threaded and operations are executed sequentially, the rate limiting state is globally coordinated. 
Our use of Redis **pipelines** bundles multiple operations (`ZADD`, `ZREMRANGEBYSCORE`, `ZCARD`, `EXPIRE`) into single-trip executions, which reduces network overhead and ensures correct atomic evaluation across multiple server instances.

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
