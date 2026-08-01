const redis = require('../src/config/redis');
const app = require('../src/app');
const autocannon = require('autocannon');
const config = require('../src/config/rateLimiterConfig');

async function run() {
  console.log(`\nStarting benchmark for strategy: ${config.ALGORITHM}...`);

  // Ensure Redis is connected
  if (redis.status !== 'ready' && redis.status !== 'connecting') {
    try {
      console.log('Connecting to Redis for benchmarking...');
      await redis.connect();
    } catch (err) {
      console.error('Failed to connect to Redis:', err.message);
      process.exit(1);
    }
  }

  // Bind server listener
  const server = app.listen(3000, async () => {
    console.log('Benchmarking server started on http://localhost:3000');

    try {
      const result = await autocannon({
        url: 'http://localhost:3000/hello',
        connections: 100,
        amount: 1000,
      });

      console.log('\n==================================================');
      console.log(`  BENCHMARK RESULTS FOR: ${config.ALGORITHM.toUpperCase()}`);
      console.log('==================================================');
      console.log(`  Total Requests Sent:   ${result.requests.sent}`);
      console.log(`  Requests/Sec (Avg):    ${result.requests.average}`);
      console.log(`  Average Latency:       ${result.latency.average} ms`);
      console.log(`  p97.5 Latency:         ${result.latency.p97_5} ms`);
      console.log(`  Max Latency:           ${result.latency.max} ms`);
      console.log(`  Successful (2xx):      ${result.requests.sent - result.non2xx}`);
      console.log(`  Rate Limited (4xx/5xx):${result.non2xx}`);
      console.log('==================================================\n');
    } catch (err) {
      console.error('Autocannon benchmark execution failed:', err);
    } finally {
      server.close(() => {
        console.log('Benchmarking server stopped.');
        redis.disconnect();
        process.exit(0);
      });
    }
  });
}

run().catch((err) => {
  console.error('Unhandled benchmark error:', err);
  process.exit(1);
});
