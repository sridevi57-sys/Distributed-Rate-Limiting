# Distributed Rate Limiter

A high-performance, enterprise-grade, Redis-backed rate limiting service built with Node.js, Express, and Redis Lua scripts. This project demonstrates the implementation of **distributed rate limiting** where multiple application instances share a unified rate limiting state using a single, centralized Redis store.

---

## 1. Overview

This rate limiter is designed for modern, cloud-native architectures where backend servers are scaled horizontally behind a load balancer. By centralizing rate limiting state in Redis, we prevent clients from bypassing quota limits by hitting different server instances. The service leverages Strategy Pattern design, custom Redis Lua scripts for atomic evaluations, detailed metrics tracking, health checks, multi-instance logging, and complete Swagger API documentation.

---

## 2. Features

* ** 중앙 집중식 Redis 상태 관리**: Multiple node instances coordinate limits seamlessly.
* **4가지 처리 알고리즘 (Strategy Pattern)**:
  * **Fixed Window**: Extremely fast, low overhead.
  * **Sliding Window (Pipeline)**: Rolling window evaluation via Redis pipeline.
  * **Lua Sliding Window**: Single-trip atomic rolling window using an optimized Lua script.
  * **Token Bucket (Advanced)**: Dynamic token refills using a Redis Hash and custom Lua script.
* **Production-Grade Observability**:
  * **Metrics Endpoint (`GET /metrics`)**: In-memory statistics (allowed, blocked requests, uptime, Redis state).
  * **Health Check Endpoint (`GET /health`)**: Live status monitoring showing Redis health, active instance name, active algorithm, and uptime.
  * **Structured Logs**: Multi-line, parser-friendly production log format.
* **Swagger OpenAPI Docs**: Comprehensive API schemas, query parameters, custom headers, and error codes served at `/api-docs`.
* **Centralized Error Handling**: Express middleware capturing and formatting exceptions gracefully.

---

## 3. Architecture

In a horizontally-scaled backend infrastructure, local memory limits are insufficient because instances do not share state.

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

### Request Flow Lifecycle

```mermaid
sequenceDiagram
    autonumber
    Client->>Express App: HTTP Request (e.g. GET /expensive)
    activate Express App
    Express App->>Middleware: Trigger rateLimiter middleware
    activate Middleware
    Note over Middleware: Generate Request ID (e.g. 7f84c3)
    Note over Middleware: Extract Client IP (e.g. ::1)
    Middleware->>RateLimiter Service: RateLimiter.check(req, clientIp)
    activate RateLimiter Service
    Note over RateLimiter Service: Resolve Config (Limit/Window based on route)
    Note over RateLimiter Service: Call KeyGenerator (rl:algorithm:expensive:::1)
    RateLimiter Service->>Selected Strategy: allowRequest(key, limit, window)
    activate Selected Strategy
    Note over Selected Strategy: Execute Redis/Lua Command
    Selected Strategy->>Redis Store: Evaluate rate limit atomically
    Redis Store-->>Selected Strategy: Return allowed (1/0), remaining, retryAfter
    Selected Strategy-->>RateLimiter Service: Format strategy result
    deactivate Selected Strategy
    RateLimiter Service-->>Middleware: Return validation state
    deactivate RateLimiter Service
    Note over Middleware: Set X-RateLimit-* headers
    alt Allowed
        Middleware-->>Express App: next()
        Express App-->>Client: 200 OK
    else Blocked
        Note over Middleware: Set Retry-After header
        Middleware-->>Client: 429 Too Many Requests
    end
    deactivate Middleware
    Note over Express App: Log request details upon 'finish' event
    deactivate Express App
```

---

## 4. Algorithms

### Fixed Window
Divides time into static, discrete slots (e.g. 60-second intervals). It uses a single integer key in Redis per client.
* **Pros**: Simple, minimal memory overhead.
* **Cons**: **Boundary Bursts**. A client can exhaust their limit at the very end of Window 1, and exhaust it again at the very beginning of Window 2. This allows double the quota in a short span, defeating rate limiting.

### Sliding Window
Calculates request rates dynamically over a rolling window relative to the exact current millisecond by storing each request timestamp inside a Redis Sorted Set (ZSET).
* **Pros**: Prevents boundary bursts by inspecting a true rolling time period.
* **Cons**: Higher memory usage (ZSET member per request) and multiple commands.

### Lua Sliding Window
Runs the sliding window logic (adding timestamp, clearing expired logs, counting valid records, updating TTL) inside an **atomic Lua script** executed directly on the Redis server.
* **Pros**:
  * **Atomicity**: Prevents race conditions from concurrent requests.
  * **Performance**: Consolidates 4 network round-trips into 1 round-trip.

---

## 5. Folder Structure

```text
src/
│
├── config/
│     redis.js                  # Redis connection initialization (lazyConnect)
│     rateLimiterConfig.js      # Central rate limiting configuration & route settings
│
├── middleware/
│     rateLimiter.js            # Express rate limiter middleware & structured logger
│     errorHandler.js           # Centralized Express error handler
│
├── services/
│     RateLimiter.js            # Service managing route matching and strategy selection
│     MetricsService.js         # In-memory metrics tracking service
│
├── strategies/
│     fixedWindow.js            # Fixed Window strategy implementation
│     slidingWindow.js          # Pipeline-based Sliding Window strategy
│     luaSlidingWindow.js        # Lua-based Sliding Window strategy
│     tokenBucket.js            # Lua-based Token Bucket strategy
│     strategyRegistry.js       # Strategy pattern registry mapping algorithms
│
├── routes/
│     hello.js                  # GET /hello (100 req/min)
│     health.js                 # GET /health (Health & Redis connectivity status)
│     metrics.js                # GET /metrics (Accesses MetricsService)
│     expensive.js              # GET /expensive (5 req/min)
│
├── utils/
│     keyGenerator.js           # Redis key formatting (appends algorithm prefix)
│     requestId.js              # Unique request ID generator (crypto)
│
├── lua/
│     slidingWindow.lua         # Lua script for sliding window
│     tokenBucket.lua           # Lua script for token bucket
│
├── app.js                      # Express application assembly
└── server.js                   # Main application entry point
```

---

## 6. Running Multiple Instances

### Prerequisites
Make sure you have Redis installed and running on default port `6379`. (On Windows with WSL, run: `redis-server`).

### 1. Install Dependencies
```bash
npm install
```

### 2. Launch Instances
Open two separate terminal windows:

* **Terminal A (Instance A on Port 3000)**:
  ```bash
  npm run start:a
  ```
* **Terminal B (Instance B on Port 3001)**:
  ```bash
  npm run start:b
  ```

Upon startup, both servers will connect to Redis, ping the database, and bind to their respective ports.

---

## 7. API Reference

All API routes are documented via Swagger UI. Visit **`http://localhost:3000/api-docs`** in your browser to access the interactive API docs.

### Summarized Routes:
* **`GET /hello`**: Basic route. Default limit is 100 req/min.
* **`GET /expensive`**: Simulated resource-heavy route. Default limit is 5 req/min.
* **`GET /health`**: Health status route.
* **`GET /metrics`**: In-memory metrics route.

---

## 8. Benchmarks

We use `autocannon` to perform load-testing against the rate limiter. Run the benchmark tool via npm scripts. Make sure to specify the algorithm you wish to test:

```bash
# Test Fixed Window
npx cross-env RATE_LIMIT_ALGORITHM=fixed npm run benchmark

# Test Pipeline-based Sliding Window
npx cross-env RATE_LIMIT_ALGORITHM=sliding npm run benchmark

# Test Lua-based Sliding Window
npx cross-env RATE_LIMIT_ALGORITHM=luaSliding npm run benchmark

# Test Token Bucket
npx cross-env RATE_LIMIT_ALGORITHM=tokenBucket npm run benchmark
```

The benchmark fires **100 concurrent connections** to complete **1,000 total requests** to the `/hello` endpoint and outputs latency and requests/sec results.

---

## 9. Performance Results

Tested locally against a Redis server running in WSL2 Ubuntu:

| Algorithm | Total Requests | Requests/Sec (Avg) | Average Latency | Successful (2xx) | Rate Limited (429) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fixed Window** | 1,000 | 500.00 | 195.01 ms | 100 | 900 |
| **Sliding Window** | 1,000 | 333.34 | 207.16 ms | 100 | 900 |
| **Lua Sliding Window** | 1,000 | 333.34 | 201.41 ms | 100 | 900 |
| **Token Bucket** | 1,000 | 333.34 | 205.03 ms | 103 | 897 |

### Analysis:
* **Fixed Window** delivers the highest raw throughput (500 RPS) because it only performs a simple numeric increment in Redis. However, it suffers from the boundary-burst vulnerabilities.
* **Lua Sliding Window** improves latency compared to the pipeline-based **Sliding Window** (201.41 ms vs 207.16 ms) by executing all operations atomically in a single round-trip on the Redis server, eliminating client-side pipeline compilation and execution overhead.
* **Token Bucket** allows smooth, continuous traffic flow by refilling tokens at a constant rate, preventing boundary spikes.

---

## 10. Production Scalability & Reliability

This project is built to mirror a production environment by focusing on architectural scaling, system resilience, and runtime visibility.

### 10.1 Caching & Dynamic Configurations
* **Cache-Aside Caching Strategy**: Rather than querying Redis on every single request (which introduces high latency and network pressure on Redis), limits are cached locally in-memory with a **30-second TTL**.
* **Redis Pub/Sub Configuration Updates**: When a rate limit configuration is updated via the administrative API (`PUT /config/:route`), the server updates the Redis configuration key and publishes a broadcast message to the `rl:config:updates` Pub/Sub channel. All active Express instances instantly receive the message, invalidating and updating their local configuration cache without requiring service restarts.
* **Administrative Configuration API**: Exposes `PUT /config/:route` to dynamically change the limit and window. The payload is validated at runtime using `zod` to prevent malformed values from corrupting the config store.

### 10.2 Reliability & Failure Handling
* **Fail-Closed (HTTP 503)**: Rate limiting is a security and capacity boundary. If Redis becomes unavailable (e.g. network failure, crash), the middleware fails closed, blocking requests with `503 Service Unavailable`. This protects downstream backend databases and microservices from a sudden, unthrottled traffic spike.
* **Resilient Startup (Degraded Mode)**: If Redis is offline when the server boots up, the bootstrap sequence logs a warning and proceeds to start the Express server in a degraded state instead of crashing. This ensures other vital endpoints (such as static content or diagnostics) remain reachable.
* **Exponential Backoff Reconnection**: Configured with a custom `retryStrategy` on the `ioredis` client that utilizes exponential backoff capped at 3 seconds, retrying connections automatically in the background until Redis is restored.

### 10.3 Graceful Shutdown
The application handles termination signals (`SIGINT`, `SIGTERM`) systematically:
1. **Stops accepting new connections**: Calls Node's `server.close()` to stop accepting new requests, allowing existing inflight requests to finish processing.
2. **Closes external resources**: Orderly quits the primary and subscriber Redis client connections.
3. **Safety Timeout**: Registers a 10-second timeout to force process termination if active operations hang during cleanup.

### 10.4 Observability & Structured Logging
* **Correlation IDs**: Inspects incoming request headers for `X-Correlation-ID`. If missing, generates a high-entropy UUID. The Correlation ID is set on the response header and propagates through all internal processes.
* **Structured JSON Logging**: Logs exactly one structured JSON line per request containing:
  - `timestamp` (ISO-8601)
  - `requestId` (Correlation ID)
  - `instance` (A or B node identifier)
  - `method` and `path`
  - `status` (HTTP status code)
  - `remaining` (Remaining request quota)
  - `latencyMs` (Precise response latency measured via `process.hrtime`)
* **Concurrency Telemetry**: Tracks active requests in-flight, peak concurrent requests (`maxConcurrent`), average latency, and Redis reconnection counts.

---

## 11. Future Improvements

1. **Prometheus & Grafana Integration**: Export metrics in a Prometheus-scrapable format (using `prom-client`) to visualize rate limiter load.
2. **Redis Cluster Mode**: Add support for Redis Cluster, using hashes tags (e.g. `{rl:clientIP}`) to map client keys to the same Redis shard.
3. **Consistent Hashing**: Use consistent hashing algorithms to distribute rate-limit checks across a cluster of Redis nodes.


