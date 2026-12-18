# BehaviorGuard

BehaviorGuard extends the original distributed rate limiter with behavioral risk scoring, adaptive quotas, PostgreSQL history, protected administration, and a React dashboard. The four original strategies remain available: `fixed`, `sliding`, `luaSliding`, and `tokenBucket`. `luaSliding` remains the default.

## Quick start

1. Copy `.env.example` to `.env`. Replace `JWT_SECRET` with a random value of at least 32 characters and set a unique `ADMIN_PASSWORD` of at least 12 characters. Set `POSTGRES_PASSWORD` too.
2. Run `docker compose up --build`.
3. Open [the dashboard](http://localhost:5173), then sign in using `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Open **Traffic Playground** to create real load using the authenticated administration session. The gateway is available at [localhost:8080](http://localhost:8080); direct loopback ports 3000 and 3001 remain available for troubleshooting.

For local development, start Redis 7 and PostgreSQL 16, set the variables in `.env`, run `npm ci && npm start`, then run `cd frontend && npm ci && npm run dev`. The Vite dev server proxies `/api` and `/socket.io` to port 3000. Node.js 20 or newer is required.

## Architecture

```mermaid
flowchart LR
  C[API clients] --> G[NGINX gateway :8080]
  D[React dashboard :5173] --> G
  G --> A[Express instance A]
  G --> B[Express instance B]
  A --> R[(Redis shared policy, counters and quota)]
  B --> R
  A --> P[(PostgreSQL request history)]
  B --> P
  R --> S[Redis Pub/Sub]
  S --> A
  S --> B
  A --> D
  B --> D
```

The Lua decision uses Redis server time and executes observation, scoring, restriction lookup, and quota reservation atomically. The selected fixed-window, sliding-window, Lua sliding-window, or token-bucket algorithm uses its existing Redis key format. Sliding windows count accepted requests and return the expiry of the request that must leave the window when a quota shrinks.

| Indicator | Contribution | Condition |
| --- | ---: | --- |
| High request frequency | 35 | Ten-second count exceeds the larger of the configured frequency threshold and 150% of the equivalent route quota |
| Repeated endpoint | 30 | Endpoint accounts for at least 80% of traffic and the minute count exceeds 115% of route quota and repetition threshold |
| Baseline spike | 25 | Minute count exceeds the configured baseline multiplier and equivalent route quota after three clean minute samples |
| Sustained excess | 15 | Frequency and sustained minute-volume conditions are both present |

The score rises immediately to the combined signal total (maximum 100), and decays in five-second steps when signals subside. Suspicious or elevated-risk minute samples cannot update the exponentially weighted baseline. Rate-limit rejections and application errors do not feed back into scoring. Recovery is evaluated on the next request; an idle dashboard profile shows its last observed score. Default bands and adaptive quota multipliers are Low 0–30 (100%), Medium 31–60 (70%), High 61–80 (40%), and Critical 81–100 (15%).

Each persisted request includes the previous/new risk, signal contributions, base and effective limit, remaining quota, decision reason, instance, recovery status, and observed time. PostgreSQL receives profile, request, behavior, and risk history in one atomic statement per completed decision, with a bounded 200 pending writes per instance. Excess history writes are logged and dropped after that bound. Redis remains the request decision authority. Alerts are delivered through Redis Pub/Sub and authenticated WebSocket connections, with request-triggered dashboard refreshes coalesced every two seconds.

## Security and operation

- Admin credentials are bootstrapped from environment variables only when the email is new. Passwords use bcrypt. Login returns an eight-hour HS256 JWT. All `/api/admin` endpoints except login require it; the original `PUT /config/:route` is also protected. Dashboard endpoints use a separate Redis-backed per-IP quota.
- `X-API-Key` is a client identifier, not an authorization credential. Issue and validate real API credentials at the application gateway if exposing protected upstream resources. Compose trusts only the configured gateway address (172.29.87.10); NGINX overwrites incoming forwarded client IP headers. The direct loopback ports are intended for local debugging. API keys remain logical identifiers and must be issued by an identity authority before public deployment.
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
| POST | `/traffic` | Start a bounded playground or experiment job |
| GET | `/traffic/:id` | Fetch job status, observations and results |
| POST | `/traffic/:id/stop` | Stop scheduling further traffic |

The Socket.IO connection authenticates with `{auth: {token}}` and emits `request`, `alert`, and `policy` events. The public `/hello`, `/expensive`, `/health`, `/metrics`, and `/api-docs` routes remain available. Health and readiness requests bypass behavioral analysis. The original `PUT /config/:route` now requires a JWT.

## Testing

Run `npm test` for the Redis integration suite and `npm run lint` for backend lint. Run `cd frontend && npm run build` for the dashboard build. The integration suite clears its Redis database. Use a dedicated test Redis and PostgreSQL database; never point it at a shared deployment. For a full environment, run `docker compose up --build` first, then use two instances on ports 3000 and 3001 to check shared quotas. Generate repeated requests with the same `X-API-Key` to raise risk, inspect the client and alert views, apply and remove a restriction, and confirm new events appear without refreshing.

For a dedicated Compose verification project, set `VERIFICATION_PROJECT` and administrator environment variables, then run `node scripts/verify-failover.js`. The script checks gateway distribution, backend failover/rejoin, Redis fail-closed behavior, and recovery. It temporarily stops containers in the named project.

Verification completed on ARM64 macOS: **20 backend tests across 4 suites passed**, lint passed, the dashboard production build passed, Compose started, and all five failover checks passed. An authenticated browser session exercised both the playground and experiment pages with real requests. Vite reported a large bundle warning. Windows compatibility was not executed on a Windows host.

Original limiter documentation is preserved in [docs/legacy.md](docs/legacy.md).


## Research workflow

The playground accepts up to four clients, 30 aggregate requests/second, 120 seconds per workload, and five concurrent connections per client. It targets only the internal `/hello` and `/expensive` routes. A single distributed job lock prevents overlapping laboratory runs; a signed, short-lived identity isolates each client and experiment arm. The controls can stop scheduling traffic or reset the local display. Under concurrency saturation, missed workload slots are counted separately and are never issued after the configured duration. Completed jobs remain downloadable for one hour.

The experiment module replays the same labeled client schedule in static and adaptive modes, snapshots the policy and route configuration, and creates fresh identities per trial and mode. Trial order alternates to mitigate order effects. Static mode uses equivalent base quotas and shadow risk observation for comparison. Labels are assigned by the experiment configuration. They are ground truth for these constructed workloads, rather than a classifier validation on real-world traffic.

- False positive = 429 responses among labeled legitimate requests; false negative = 200 responses among labeled abusive requests. Infrastructure errors are separately counted and excluded from these rates.
- Detection = first time an abusive client reaches the High threshold. Recovery probes, when enabled, sample the same identity every five seconds after its workload; recovery is the first observed score below High following detection. Missing measurements indicate a censored or unavailable observation.
- Throughput = completed workload observations per elapsed workload second. Latency is client-side end-to-end time; Redis decision latency measures the atomic decision round trip. P95 and P99 use nearest rank.
- Redis command and PostgreSQL transaction/row deltas are shared-instance measurements. They include background activity, polling and delayed writes; they are indicative rather than isolated per-request attribution.
- JSON exports preserve all observations and settings; CSV exports support per-request and per-trial analysis.

Reproduce the included short experiment with administrator credentials in the environment:

```sh
node scripts/research.js research-reproduction.json
```

For the default 100-request / 60-second hello quota, set `RESEARCH_HELLO_LIMIT=100` before running the script. This updates that route's live configuration, so use a dedicated demonstration deployment.

## Measured local results

Measured on ARM64 macOS using Docker Desktop, two Express containers, NGINX, Redis 7 and PostgreSQL 16. Each condition contains three paired trials (168 workload requests per arm and trial, 1,008 total observations per condition). Each trial used one legitimate client at 1 RPS for eight seconds and one abusive client at 20 RPS for eight seconds. The configured algorithm was Lua sliding window. The first run used the 3-request quota left by an integration test, and the second used the normal 100-request quota; both datasets are retained.

| Quota / 60s | Mode | Legitimate acceptance | Abusive rejection | False positive | False negative |
| ---: | --- | ---: | ---: | ---: | ---: |
| 3 | Static | 37.50% | 98.13% | 62.50% | 1.88% |
| 3 | Adaptive | 37.50% | 98.13% | 62.50% | 1.88% |
| 100 | Static | 100% | 37.50% | 0% | 62.50% |
| 100 | Adaptive | 100% | 56.25% | 0% | 43.75% |

All proportions had zero sample standard deviation across the three trials in their respective conditions. All 2,016 observations returned 200 or 429. The gateway served 1,006 requests via A and 1,010 via B. At the constrained three-request quota, both modes reject most legitimate requests, demonstrating the importance of adequate base quotas. At the default quota, adaptation increased abusive rejection by 18.75 percentage points while preserving acceptance of this legitimate workload. This result applies to these schedules and settings.

Mean ± sample standard deviation across three trials:

| Metric | Quota 3 static | Quota 3 adaptive | Quota 100 static | Quota 100 adaptive |
| --- | ---: | ---: | ---: | ---: |
| Throughput (requests/s) | 21.12 ± 0.01 | 21.11 ± 0.01 | 21.12 ± 0.01 | 21.12 ± 0.00 |
| Mean latency (ms) | 5.81 ± 0.69 | 5.70 ± 0.26 | 5.50 ± 0.21 | 5.37 ± 0.47 |
| P95 (ms) | 7.67 ± 1.15 | 7.67 ± 0.58 | 7.33 ± 0.58 | 7.33 ± 0.58 |
| P99 (ms) | 9.00 ± 1.73 | 9.00 ± 1.00 | 9.67 ± 0.58 | 11.33 ± 2.52 |
| Detection time (ms) | 1253 ± 1 | 1251 ± 1 | 5702 ± 1 | 5701 ± 2 |
| Redis decision latency (ms) | 0.80 ± 0.11 | 0.79 ± 0.06 | 0.75 ± 0.08 | 0.73 ± 0.10 |
| Redis commands | 2395 ± 3 | 2396 ± 1 | 2394 ± 2 | 2396 ± 1 |
| PostgreSQL commits | 169 ± 4 | 171 ± 2 | 164 ± 11 | 182 ± 10 |
| PostgreSQL inserted rows | 489 ± 23 | 503 ± 3 | 479 ± 38 | 525 ± 34 |
| PostgreSQL updated rows | 160 ± 8 | 164 ± 1 | 157 ± 13 | 183 ± 17 |

The initial short trials disabled recovery probes, so those two datasets contain no recovery-time observations. A separate recovery experiment used the default hello quota and configured 20 recovery points per five-second step (the normal setting is 2), with two five-second probes after each abusive workload. The observed latency and overhead variation does not establish a performance improvement; static trials use shadow risk evaluation and the database statistics may include delayed work from a preceding trial.

The recovery experiment completed three paired trials (1,008 workload requests plus 12 probes). All 1,020 observations returned HTTP 200 or 429. Both modes retained the default-quota acceptance/rejection proportions from the preceding experiment.

| Recovery condition | Static | Adaptive |
| --- | ---: | ---: |
| Detection (ms) | 5703 ± 3 | 5702 ± 3 |
| Observed recovery (ms) | 5007 ± 7 | 5004 ± 1 |
| Mean latency (ms) | 6.00 ± 0.28 | 5.89 ± 0.13 |
| P95 (ms) | 8.00 ± 0.00 | 8.00 ± 0.00 |
| P99 (ms) | 11.00 ± 2.00 | 9.33 ± 0.58 |
| Throughput (requests/s) | 21.11 ± 0.00 | 21.11 ± 0.01 |
| Mean Redis decision latency (ms) | 0.77 ± 0.01 | 0.78 ± 0.07 |

Every abusive identity was below the High risk threshold at the first recovery probe. The resolution is five seconds, so a precise underlying crossing time cannot be inferred. Reproduce this separate condition with `RESEARCH_HELLO_LIMIT=100 RESEARCH_RECOVERY_POINTS=20 RESEARCH_RECOVERY_SECONDS=10 node scripts/research.js research-recovery-reproduction.json`; the script restores the prior recovery policy on exit.

Raw measurements: [3-request quota](docs/research-results.json), [100-request quota](docs/research-results-default.json), and [recovery-focused trials](docs/research-results-recovery.json).

## College demonstration sequence

1. Start Compose and sign in to the dashboard. Open Overview and inspect both infrastructure services.
2. Open Traffic Playground, start normal and sustained-abuse clients simultaneously, and observe real status codes, scores, effective quotas, and instances.
3. Open Request Logs or Client Management and expand a request decision to show the indicator-to-quota pipeline. Apply and remove a manual restriction.
4. Run Research Experiments with three repetitions and download the raw JSON and CSV. Compare each trial and its mean outcomes; discuss latency, errors, and workload labels.
5. Send repeated requests with one API identity to gateway port 8080. During the workload, run `docker compose stop app-b` and observe A continuing to enforce shared quotas. Run `docker compose start app-b` and observe both instances again.
6. In the isolated demonstration stack, stop Redis and verify protected requests return 503. Restart Redis and verify readiness and traffic recovery.

## Limitations

- The learning and traffic windows use fixed-duration counters; boundary effects and benign bursts can still cause classification errors. Legitimate and abusive workloads with indistinguishable patterns cannot be reliably separated without additional identity or application evidence.
- The local gateway and Redis are single points of failure. Docker Compose demonstrates the distributed backend, not multi-region or highly available cloud operation.
- Quota identity depends on source IP or a user-supplied API key; key rotation can bypass per-identity limits if gateway authentication is absent. Production deployment requires authenticated identity provisioning. The laboratory uses server-generated signed identities.
- The job runner lives in one backend process. A runner crash interrupts its experiment; completed observations already saved in Redis remain available. A worker lease expires within 30 seconds of a crash and the job is marked interrupted on its next read.
- Redis and PostgreSQL overhead counters include shared traffic. During database overload, bounded history can lose observations even while enforcement remains available; request-history totals can therefore diverge from actual HTTP outcomes.
- The 1,000-request-scale paired experiment is a local controlled demonstration. It cannot establish research novelty, broad detection accuracy, or performance at production scale.
