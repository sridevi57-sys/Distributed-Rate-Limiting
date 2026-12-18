# BehaviorGuard

BehaviorGuard extends the original distributed rate limiter with behavioral risk scoring, adaptive quotas, PostgreSQL history, protected administration, and a React dashboard. The four original strategies remain available: `fixed`, `sliding`, `luaSliding`, and `tokenBucket`. `luaSliding` remains the default.

## Quick start

1. Copy `.env.example` to `.env`. Replace `JWT_SECRET` with a random value of at least 32 characters and set a unique `ADMIN_PASSWORD` of at least 12 characters. Set `POSTGRES_PASSWORD` too.
2. Run `docker compose up --build`.
3. Open [the dashboard](http://localhost:5173), then sign in using `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Send traffic to `http://localhost:3000/hello` or `http://localhost:3001/hello` to populate the dashboard. Use a distinct `X-API-Key` header of at least 16 characters for each logical client. Without one, an HMAC-SHA-256 hash of the source IP is used as the client ID; raw keys and IPs are not stored.

For local development, start Redis 7 and PostgreSQL 16, set the variables in `.env`, run `npm ci && npm start`, then run `cd frontend && npm ci && npm run dev`. The Vite dev server proxies `/api` and `/socket.io` to port 3000. Node.js 20 or newer is required.

## Architecture

```mermaid
flowchart LR
  C[API clients] --> A[Express instance A]
  C --> B[Express instance B]
  A --> R[(Redis counters, policy, restrictions)]
  B --> R
  A --> P[(PostgreSQL history)]
  B --> P
  R --> S[Redis Pub/Sub]
  S --> A
  S --> B
  A --> W[React dashboard]
  B --> W
```

Each request uses an API key hash or IP hash as its identity. A Redis Lua script atomically increments 10-second, 60-second, and endpoint counters, compares them with an exponentially weighted client baseline, evaluates recent failures, and updates a risk score. Reasons are stored with the score. A clean request gradually lowers the score. The score selects a quota multiplier; the original selected strategy performs the actual distributed rate-limit check. Redis restrictions override the strategy. On completion, PostgreSQL receives request, metric, and score history. Alerts are published through Redis Pub/Sub to Socket.IO subscribers on every instance. The dashboard reads PostgreSQL aggregates and shared Redis policy; it contains no seeded statistics.

Risk defaults: Low 0-30 (100% quota), Medium 31-60 (70%), High 61-80 (40%), Critical 81-100 (15%). Frequency, endpoint repetition, deviation, failures, thresholds, multipliers, recovery rate, and retention are adjustable on the dashboard. The traffic estimate is a 10-minute moving average, not a trained ML model.

## Security and operation

- Admin credentials are bootstrapped from environment variables only when the email is new. Passwords use bcrypt. Login returns an eight-hour HS256 JWT. All `/api/admin` endpoints except login require it; the original `PUT /config/:route` is also protected. Dashboard endpoints use a separate Redis-backed per-IP quota.
- `X-API-Key` is a client identifier, not an authorization credential. Issue and validate real API credentials at the application gateway if exposing protected upstream resources. Set `TRUST_PROXY_HOPS` only to the number of trusted reverse proxies.
- PostgreSQL is the durable analytics store. Redis keys for active windows and alert cooldowns expire within minutes; client baseline state expires after 24 hours of inactivity. A daily job removes history older than `retentionDays` (default 30). Client profiles remain for audit and may be removed administratively at the database level.
- Redis failure denies protected application traffic. Startup requires PostgreSQL and a configured JWT secret. Keep database and Redis ports internal in deployed environments and use TLS at the ingress.

## Dashboard API

All endpoints below are prefixed with `/api/admin`. Except login, send `Authorization: Bearer <token>`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/login` | Exchange email and password for JWT |
| GET | `/me` | Verify session |
| GET | `/overview` | Totals, latency, RPS, traffic and risk distribution |
| GET | `/analytics` | Client risk, timeline, moving-average estimate |
| GET | `/clients?search=&risk=&limit=&offset=` | Search and filter clients |
| GET | `/clients/:id` | Profile, request, metric, risk and restriction history |
| POST | `/clients/:id/restriction` | Apply restriction with `{seconds,reason}` |
| DELETE | `/clients/:id/restriction` | Remove restriction |
| GET | `/alerts?limit=&offset=` | Alert history |
| PATCH | `/alerts/:id/acknowledge` | Acknowledge alert |
| GET | `/logs?search=&status=&limit=&offset=` | Filter request logs |
| GET, PUT | `/policy` | Read or replace adaptive policy |
| GET | `/route-config` | Read original route quotas |
| PUT | `/route-config/:route` | Update `{limit,window}` for original route |
| GET | `/settings` | Service status and retention policy |

The Socket.IO connection authenticates with `{auth: {token}}` and emits `request`, `alert`, and `policy` events. The public `/hello`, `/expensive`, `/health`, `/metrics`, and `/api-docs` behavior of the original project remains available. The original `PUT /config/:route` now requires a JWT.

## Testing

Run `npm test` for the Redis integration suite and `npm run lint` for backend lint. Run `cd frontend && npm run build` for the dashboard build. For a full environment, run `docker compose up --build` first, then use two instances on ports 3000 and 3001 to check shared quotas. Generate repeated requests with the same `X-API-Key` to raise risk, inspect the client and alert views, apply and remove a restriction, and confirm new events appear without refreshing.

Original limiter documentation is preserved in [docs/legacy.md](docs/legacy.md).
