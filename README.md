# Distributed Rate Limiter

A robust, enterprise-grade, Redis-backed rate limiting service built with Node.js and Express. This project demonstrates the implementation of **distributed rate limiting** where multiple application server instances share a unified rate limiting state using a single, centralized Redis store.

---

## 1. System Architecture

Below is the design layout of the distributed rate limiting network:

```text
                        Client
                          │
                          ▼
                  ┌───────────────┐
                  │ Load Balancer │
                  │  (Simulated)  │
                  └───────┬───────┘
                          │
          ┌───────────────┴───────────────┐
          │                               │
          ▼                               ▼
  ┌───────────────┐               ┌───────────────┐
  │ Express App A │               │ Express App B │
  │ Port: 3000    │               │ Port: 3001    │
  │ Instance: A   │               │ Instance: B   │
  └───────┬───────┘               └───────┬───────┘
          │                               │
          └───────────────┬───────────────┘
                          │
                          ▼
                  ┌───────────────┐
                  │  Redis Store  │
                  │ (Single Truth)│
                  └───────────────┘
```

---

## 2. Request Flow Lifecycle

The following sequence diagram shows how a single request travels from the client, through middleware and the central `RateLimiter` service, triggers sliding or fixed window validations, and updates state in Redis:

```mermaid
sequenceDiagram
    autonumber
    Client->>Express App: HTTP Request (e.g. GET /expensive)
    activate Express App
    Express App->>Middleware: Trigger rateLimiter middleware
    activate Middleware
    Note over Middleware: Generate short Request ID (e.g. 9c42e8)
    Note over Middleware: Extract Client IP (e.g. ::1)
    Middleware->>RateLimiter Service: RateLimiter.check(req, clientIp)
    activate RateLimiter Service
    Note over RateLimiter Service: Resolve Config (Limit & Window for /expensive)
    Note over RateLimiter Service: Call KeyGenerator (rl:expensive:::1)
    RateLimiter Service->>Selected Strategy: allowRequest(key, limit, window)
    activate Selected Strategy
    Note over Selected Strategy: Execute Redis command (pipeline or incr)
    Selected Strategy->>Redis Store: Query and update window bucket
    Redis Store-->>Selected Strategy: Return count / set details
    Selected Strategy-->>RateLimiter Service: Return result { allowed, remaining, retryAfter }
    deactivate Selected Strategy
    RateLimiter Service-->>Middleware: Return validation state
    deactivate RateLimiter Service
    Note over Middleware: Write X-RateLimit-* headers
    alt Allowed
        Note over Middleware: Log: [A] ALLOW ID: 9c42e8 | IP: ::1 | Route: /expensive | Remaining: 4
        Middleware-->>Express App: next()
        Express App-->>Client: 200 OK
    else Blocked
        Note over Middleware: Log: [A] BLOCK ID: 8f23c1 | IP: ::1 | Route: /expensive | Retry After: 60s
        Middleware-->>Client: 429 Too Many Requests + Retry-After
    end
    deactivate Middleware
    deactivate Express App
```

---

## 3. Why Redis for Distributed Rate Limiting?

In a multi-instance production deployment behind a load balancer, standard in-memory rate limiting (e.g. using a local JavaScript `Map`) fails for two reasons:
1. **No Shared State**: If Instance A allows 5 requests and Instance B allows 5 requests, a user hitting the load balancer could receive 10 requests total before getting blocked on either instance, bypassing the strict rate limit of 5.
2. **State Loss**: If a node restarts or autoscale processes spin up new nodes, all rate limiting history is lost, causing sudden traffic surges to downstream APIs.

**Redis solves this** by acting as an external, centralized, single source of truth:
* **High Throughput**: Redis runs entirely in memory, offering sub-millisecond read/write latencies.
* **Concurrency Safe**: Since Redis processes operations sequentially on a single thread, race conditions are avoided.
* **Pipelines**: By bundling multiple commands (`ZADD`, `ZREMRANGEBYSCORE`, `ZCARD`, `EXPIRE`) into a single network trip, we ensure atomic-like evaluations without blocking other processes.

---

## 4. Algorithms: Fixed vs. Sliding Window

This project implements two algorithms, toggleable via configuration:

### Fixed Window
Divides time into static, discrete slots (e.g., 60-second intervals). Each incoming request increments a counter in the current slot. Once the count exceeds the limit, subsequent requests in that slot are rejected.
* **Pros**: Simple, highly performant, minimal memory overhead (uses one Redis integer key per client).
* **Cons**: **Boundary Bursts**. A client can exhaust their limit at the very end of Window 1, and exhaust it again at the very beginning of Window 2. This allows $2 \times L$ requests in a very short span, defeating rate limiting.

### Sliding Window
Calculates request rates dynamically over a rolling window relative to the *exact current millisecond*. Each client request timestamp is logged inside a Redis Sorted Set (ZSET).
* **Pros**: Prevents boundary bursts by looking at a true rolling time period.
* **Cons**: Slightly higher memory usage (stores timestamps in a sorted set) and slightly more Redis operations.

---

## 5. Folder Structure

The project has been structured according to clean, modular architectural guidelines:

```text
src/
├── config/
│   ├── redis.js                # Redis connection configuration
│   └── rateLimiterConfig.js    # Global and route-specific limit rules
│
├── middleware/
│   └── rateLimiter.js          # Express middleware (Request IDs, headers, and console logging)
│
├── services/
│   └── RateLimiter.js          # Main service mapping routes and executing checks
│
├── strategies/
│   ├── fixedWindow.js          # Fixed Window implementation
│   ├── slidingWindow.js        # Sliding Window implementation (ZSET)
│   └── strategyRegistry.js     # Algorithm configuration selector
│
├── utils/
│   ├── keyGenerator.js         # Single utility formatting keys
│   └── requestId.js            # Node crypto utility to generate Request IDs
│
├── routes/
│   ├── hello.js                # GET /hello (100 requests / minute)
│   ├── health.js               # GET /health (1000 requests / minute)
│   └── expensive.js            # GET /expensive (5 requests / minute)
│
├── app.js                      # Express App initialization
└── server.js                   # Application startup entrypoint with Redis PING readiness
```

---

## 6. How to Run and Verify Multi-Instance Execution

### Prerequisites
Make sure you have a local Redis server running on default port `6379`.

### 1. Install Dependencies
```bash
npm install
```

### 3. Launch Instance A & Instance B
Open two separate terminal windows and run:

* **Terminal A (Instance A on Port 3000)**:
  ```bash
  npm run start:a
  ```
* **Terminal B (Instance B on Port 3001)**:
  ```bash
  npm run start:b
  ```

Upon starting, both servers will connect to Redis, issue a `PING` command, and log `Redis Ping Response: PONG` before binding to their respective ports.

### 4. Verify Rate Limiting Distribution

To verify that the rate limit is enforced globally across both instances, execute requests using curl:

#### A. Health check endpoints (Independent Port Identity)
```bash
curl -i http://localhost:3000/health
# Returns: { "status": "UP", "instance": "A", "algorithm": "sliding" }

curl -i http://localhost:3001/health
# Returns: { "status": "UP", "instance": "B", "algorithm": "sliding" }
```

#### B. Proof of Distributed Enforcement (GET `/expensive`)
The expensive endpoint is strictly limited to **5 requests per minute**.

1. Send 3 requests to Instance A (`localhost:3000`):
   ```bash
   for i in {1..3}; do curl -i http://localhost:3000/expensive; echo ""; done
   ```
   * *Status*: All 3 requests succeed (`200 OK`).
   * *Instance A Console Logs*: Show `[A] ALLOW ID: ...` and decrementing quota.

2. Immediately send 3 requests to Instance B (`localhost:3001`):
   ```bash
   for i in {1..3}; do curl -i http://localhost:3001/expensive; echo ""; done
   ```
   * *Status*: First 2 requests succeed (`200 OK`). The 3rd request fails with `429 Too Many Requests` and a `Retry-After` header.
   * *Instance B Console Logs*: Show `[B] ALLOW ID: ...` followed by `[B] BLOCK ID: ...`.

This demonstrates that both servers are reading and writing to the exact same rate limit quota counter.

### 5. Direct Redis Inspection
Verify keys stored in Redis using the non-blocking `SCAN` command (never use `KEYS` in production to prevent thread blocking):

```bash
redis-cli
127.0.0.1:6379> SCAN 0 MATCH rl:*
```
You should see a single key generated for the expensive endpoint:
`rl:expensive:::1` (assuming localhost IP client).

---

## 7. Future Production Improvements

1. **Token Bucket & Leaky Bucket Strategies**: Add support for smoothing out traffic bursts using queueing or token consumption algorithms.
2. **Lua Scripting**: Implement atomic checks using Redis Lua scripts (e.g., executing all Sliding Window commands inside an atomic server-side script) to eliminate transaction pipeline overhead.
3. **Redis Cluster Mode**: Add support for client routing when Redis is partitioned across multiple instances.
