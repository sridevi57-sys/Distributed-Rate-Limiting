jest.mock('../src/config/redis', () => ({}));
jest.mock('../src/services/PolicyService', () => ({}));
jest.mock('../src/services/ConfigService', () => ({}));
jest.mock('../src/db', () => ({ pool: {} }));
const { schema, summarize } = require('../src/services/TrafficService');
const client = { identity: 'test', endpoint: '/hello', rps: 10, duration: 10, concurrency: 2, label: 'legitimate' };
test('restricts workloads to internal endpoints and aggregate limits', () => {
  expect(schema.safeParse({ clients: [client] }).success).toBe(true);
  expect(schema.safeParse({ clients: [{ ...client, endpoint: 'https://example.com' }] }).success).toBe(false);
  expect(schema.safeParse({ clients: [client, {...client, identity:'b', rps: 20}, {...client, identity:'c'}] }).success).toBe(false);
});
test('reports false positives, false negatives, errors and latency from measured requests', () => {
  const rows = [
    {label:'legitimate',status:200,latencyMs:1,risk:0},
    {label:'legitimate',status:429,latencyMs:2,risk:30},
    {label:'abusive',status:200,latencyMs:3,risk:25},
    {label:'abusive',status:429,latencyMs:4,risk:70,elapsedMs:500},
    {label:'abusive',status:503,latencyMs:5},
  ];
  expect(summarize(rows,1,61)).toMatchObject({ falsePositive:0.5,falseNegative:0.5,errors:1,p95:5,p99:5,detectionMs:500 });
});
