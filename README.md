# Distributed Rate Limiter - Day 1: Fixed Window Rate Limiter

A simple and robust Redis-backed Fixed Window Rate Limiter implemented in Node.js and Express.

## Objective

Limit requests to **10 requests per minute** per IP client. The 11th request will return a standard **HTTP 429 Too Many Requests** response.

---

## Tech Stack

* Node.js
* Express.js
* Redis (via `ioredis`)

---

## Getting Started

### 1. Prerequisites

Make sure you have [Node.js](https://nodejs.org/) installed and a local Redis instance running.
* **Windows Users:** Install Redis locally using Memurai or Redis for Windows and ensure the service is running on default port `6379`.

### 2. Installation

Clone the repository and install the dependencies:

```bash
npm install
```

### 3. Environment Setup

Create a `.env` file in the root directory (based on `.env.example`):

```env
PORT=3000
REDIS_URL=redis://127.0.0.1:6379
```

---

## Running the Application

Start the server in development mode (hot reloading enabled):

```bash
npm run dev
```

You should see the following output on startup:
```text
Connecting to Redis...
Connected to Redis
Server is running on port 3000
```

---

## API Testing & Verification

### 1. Manual API Testing via curl

Execute the following script to fire 15 consecutive requests in a loop:

```bash
# In Bash (Git Bash / Linux / macOS)
for i in {1..15}; do curl -i http://localhost:3000/hello; echo ""; done
```

#### Expected Output:
- **Requests 1–10:** Return `200 OK` with headers showing decrementing values:
  ```text
  HTTP/1.1 200 OK
  X-RateLimit-Limit: 10
  X-RateLimit-Remaining: 9  (down to 0)
  ```
- **Requests 11–15:** Return `429 Too Many Requests` with payload and headers:
  ```text
  HTTP/1.1 429 Too Many Requests
  Retry-After: 57  (seconds remaining)

  {"error":"Too Many Requests","limit":10,"window":"60 seconds"}
  ```

After waiting for 60 seconds from the first request, sending another request should return `200 OK`.

---

### 2. Redis Key Verification via CLI

Open your Redis CLI:
```bash
redis-cli
```

1. **List keys:**
   ```redis
   KEYS *
   ```
   You should see:
   `rate_limit:::1:global` (representing the IPv6 loopback client address `::1`).

2. **Check Time-To-Live (TTL):**
   ```redis
   TTL rate_limit:::1:global
   ```
   Verify that the TTL is a value between `0` and `60` and counting down.
