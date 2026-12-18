# Distributed Rate Limiter

![CI Pipeline Status](https://github.com/pradeep-git-dev/distributed-rate-limiter/workflows/CI/badge.svg)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Node.js Version](https://img.shields.io/badge/node-v20.x-green.svg)
![Docker Support](https://img.shields.io/badge/Docker-supported-blue.svg)

A high-performance, enterprise-grade, Redis-backed rate limiting service built with Node.js, Express, and Redis Lua scripts. This project demonstrates the implementation of **distributed rate limiting** where multiple application instances share a unified rate limiting state using a single, centralized Redis store.

---

## 1. Project Overview

This rate limiter is designed for modern, cloud-native architectures where backend servers are scaled horizontally behind a load balancer. By centralizing rate limiting state in Redis, we prevent clients from bypassing quota limits by hitting different server instances. The service leverages the Strategy Pattern, custom Redis Lua scripts for atomic evaluations, detailed metrics tracking, health checks, multi-instance logging, and complete Swagger API documentation.

---

## 2. Features

* **Centralized Redis State Management**: Multiple node instances coordinate limits seamlessly.
* **4 Rate Limiting Algorithms (Strategy Pattern)**:
  * **Fixed Window**: Extremely fast, low overhead.
  * **Sliding Window (Pipeline)**: Rolling window evaluation via Redis pipeline.
  * **Lua Sliding Window**: Single-trip atomic rolling window using an optimized Lua script.
  * **Token Bucket**: Dynamic token refills using a Redis Hash and custom Lua script.
* **Production-Grade Observability**:
  * **Metrics Endpoint (`GET /metrics`)**: Live statistics (allowed, blocked requests, active in-flight requests, uptime, Redis state).
  * **Health Check Endpoint (`GET /health`)**: Live status monitoring showing Redis health, active instance name, active algorithm, and uptime.
  * **Structured JSON Logs**: Production log format printed directly to stdout for log aggregators.
* **Dynamic Configurations (Pub/Sub)**: Invalidate/update configuration caches instantly across all instances using Redis Pub/Sub when modifying limits dynamically via administration API.
* **Fail-Closed Design**: If Redis fails, the middleware blocks traffic (HTTP 503) to protect downstream servers.
* **Swagger OpenAPI Docs**: Comprehensive API schemas, response headers, and error codes served at `/api-docs`.

---

## 3. Architecture

In a horizontally-scaled backend infrastructure, local memory limits are insufficient because instances do not share state. This project coordinates state using a central Redis engine:

```text
           Client
              â”‚
              â–¼
      Load Balancer
         â”‚      â”‚
         â–¼      â–¼
    Express A Express B
     (3000)    (3001)
         â”‚      â”‚
         â””â”€â”€â”¬â”€â”€â”€â”˜
            â–¼
          Redis
```

---

## 4. Algorithms

### 4.1 Fixed Window
Divides time into static, discrete slots (e.g., 60-second intervals). It uses a single integer key in Redis per client.
* **Pros**: Simple, minimal memory overhead.
* **Cons**: **Boundary Bursts**. A client can exhaust their limit at the very end of Window 1, and exhaust it again at the very beginning of Window 2. This allows double the quota in a short span, defeating rate limiting.

### 4.2 Sliding Window
Calculates request rates dynamically over a rolling window relative to the exact current millisecond by storing each request timestamp inside a Redis Sorted Set (ZSET).
* **Flow**:
```text
Request

â†“

Redis Sorted Set

â†“

Remove Expired

â†“

Count

â†“

Allow / Reject
```

### 4.3 Lua Strategy (Lua Sliding Window)
Runs the sliding window logic (adding timestamp, clearing expired logs, counting valid records, updating TTL) inside an **atomic Lua script** executed directly on the Redis server.
* **Flow**:
```text
Express

â†“

Lua Script

â†“

Redis

â†“

Single Atomic Operation
```
* **Pros**: Prevents race conditions from concurrent requests and avoids network pipeline latency.

### 4.4 Token Bucket
Refills tokens continuously at a constant rate using a Redis Hash storing the last request timestamp and current token count.
* **Pros**: Smooths traffic spikes while accommodating temporary bursts of traffic.

---

## 5. Request Flow

```mermaid
sequenceDiagram
    autonumber
    Client->>Express App: HTTP Request (e.g. GET /expensive)
    activate Express App
    Express App->>Middleware: Trigger rateLimiter middleware
    activate Middleware
    Note over Middleware: Generate Correlation ID (e.g. 7f84c3)
    Note over Middleware: Extract Client IP
    Middleware->>RateLimiter Service: RateLimiter.check(req, clientIp)
    activate RateLimiter Service
    Note over RateLimiter Service: Resolve Config (Limit/Window based on route)
    Note over RateLimiter Service: Call KeyGenerator
    RateLimiter Service->>Selected Strategy: allowRequest(key, limit, window)
    activate Selected Strategy
    Note over Selected Strategy: Execute Redis/Lua Command
    Selected Strategy->>Redis Store: Evaluate rate limit atomically
    Redis Store-->>Selected Strategy: Return allowed (1/0), remaining, retryAfter
    Selected Strategy-->>RateLimiter Service: Format strategy result
    deactivate Selected Strategy
    RateLimiter Service-->>Middleware: Return validation state
    deactivate RateLimiter Service
    Note over Middleware: Set X-RateLimit-* & X-Correlation-ID headers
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

## 6. Running Locally

### Prerequisites
Make sure you have Redis installed and running on default port `6379`.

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

---

## 7. Docker

The application is dockerized and can be run with a single command. The Docker configuration enforces security guidelines by using the lightweight `node:20-alpine` base image and running the process under the non-privileged `node` user (rather than root).

Start the entire distributed system (Redis, Express App Instance A, Express App Instance B) with:
```bash
docker compose up
```

Docker Compose spins up:
- **Redis** on port `6379` with a built-in health check.
- **Express App A** on port `3000` (starts only after Redis is healthy).
- **Express App B** on port `3001` (starts only after Redis is healthy).

---

## 8. API Docs

Interactive OpenAPI/Swagger documentation is served at `/api-docs`. You can access it in your browser:
* **Instance A**: `http://localhost:3000/api-docs`
* **Instance B**: `http://localhost:3001/api-docs`

### Central API Endpoints:
* `GET /hello`: Basic endpoint. Default limit: 100 requests / minute.
* `GET /expensive`: Resource-heavy endpoint. Default limit: 5 requests / minute.
* `GET /health`: Returns service health, instance name, active algorithm, Redis connectivity, and uptime.
* `GET /metrics`: Observability statistics including concurrency and latencies.
* `PUT /config/:route`: Administrative route to dynamically adjust limit and window values.

---

## 9. Benchmarks

We use `autocannon` to perform local load-testing. The benchmark fires **100 concurrent connections** to complete **1,000 total requests** to the `/hello` endpoint.

Run benchmarks with:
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

### Real Benchmark Results

| Algorithm | Average Latency | p97.5 Latency | Max Latency | Throughput | Atomic |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Fixed Window** | 204.18 ms | 535 ms | 537 ms | 500 req/s | âŒ |
| **Sliding Window** | 261.02 ms | 632 ms | 646 ms | 333 req/s | âŒ |
| **Lua Sliding** | 252.74 ms | 612 ms | 613 ms | 333 req/s | âœ… |
| **Token Bucket** | 310.96 ms | 1012 ms | 1127 ms | 333 req/s | âœ… |

---

## 10. Screenshots

The following assets are saved in the [assets/](file:///c:/Users/srinivas/Desktop/rate-limiter/assets) directory:

### Architecture Diagram
![System Architecture Diagram](assets/architecture.png)

### Swagger OpenAPI Interface
![Swagger UI](assets/swagger.png)

### Observability Metrics Output
![Metrics Endpoint](assets/metrics.png)

### Benchmark Statistics Graph
![Benchmark Chart](assets/benchmark.png)

---

## 11. Design Decisions (Lessons Learned)

### 11.1 Race Conditions & Lua Atomicity
In a distributed environment, rate limiting requests require multiple read-and-write operations (e.g., fetching a transaction history, removing old logs, and saving the current event). Running these operations via individual Redis client calls or pipelines is prone to race conditions when multiple concurrent requests hit different server instances at the same millisecond. 
By moving the transaction history check inside a **Lua script**, Redis executes the entire set of commands as a **single atomic operation** blocking other clients. This guarantees correct evaluation without double-spends of request quota.

### 11.2 In-Memory Caching & Redis Pub/Sub
Querying Redis on every single request increases latency and puts unnecessary load on the central Redis server. To optimize throughput:
1. Every Express node caches active rate limit configurations in local memory with a **30-second TTL**.
2. When configurations are modified on one instance via the admin endpoint (`PUT /config/:route`), that instance publishes an invalidation event to the Redis Pub/Sub channel `rl:config:updates`.
3. All other instances subscribed to the channel receive the broadcast instantly, updating their local cache in real-time without polling Redis or requiring service restarts.

---

## 12. Future Improvements

1. **Prometheus & Grafana Export**: Standardize the custom `/metrics` endpoint to Prometheus-compatible formats using `prom-client` to build telemetry dashboards.
2. **Redis Cluster Integration**: Utilize Redis hashtags (`{rl:clientIP}`) to map rate limit keys to the same node in a Redis Cluster.
3. **Consistent Hashing**: Load-balance clients across a pool of Redis instances dynamically to scale the rate limiting database state layer horizontally.
