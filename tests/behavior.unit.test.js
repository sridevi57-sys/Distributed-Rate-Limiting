jest.mock('../src/services/ConfigService', () => ({ getRouteConfig: jest.fn() }));
jest.mock('../src/services/PolicyService', () => ({ get: jest.fn() }));
jest.mock('../src/services/BehaviorService', () => ({ decide: jest.fn(), identify: jest.fn(() => 'client-identity') }));
jest.mock('../src/services/TrafficService', () => ({ readToken: jest.fn(() => null) }));
jest.mock('../src/strategies/strategyRegistry', () => ({ luaSliding: {} }));

const RateLimiter = require('../src/services/RateLimiter');
const ConfigService = require('../src/services/ConfigService');
const PolicyService = require('../src/services/PolicyService');
const BehaviorService = require('../src/services/BehaviorService');
const config = require('../src/config/rateLimiterConfig');

describe('atomic decision coordinator', () => {
  beforeEach(() => {
    config.ALGORITHM = 'luaSliding';
    ConfigService.getRouteConfig.mockResolvedValue({ limit: 100, window: 60 });
    PolicyService.get.mockResolvedValue({ adaptiveEnabled: true, defaultLimit: 10, defaultWindow: 60 });
  });
  test('passes policy and configured quota to the atomic Redis decision', async () => {
    BehaviorService.decide.mockResolvedValue({ allowed: false, limit: 40, remaining: 0, retryAfter: 30 });
    const result = await RateLimiter.check({ path: '/hello' }, 'client-identity');
    expect(result.limit).toBe(40);
    expect(BehaviorService.decide).toHaveBeenCalledWith('client-identity', 'hello',
      expect.objectContaining({ adaptiveEnabled: true }), expect.stringContaining('client-identity'), 'luaSliding', 100, 60);
  });
});
