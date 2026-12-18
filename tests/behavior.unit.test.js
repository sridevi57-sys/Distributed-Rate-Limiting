jest.mock('../src/services/ConfigService', () => ({ getRouteConfig: jest.fn() }));
jest.mock('../src/services/PolicyService', () => ({ get: jest.fn() }));
jest.mock('../src/services/BehaviorService', () => ({ observe: jest.fn(), identify: jest.fn(() => 'client-identity') }));
jest.mock('../src/strategies/strategyRegistry', () => ({ luaSliding: { allowRequest: jest.fn() } }));

const RateLimiter = require('../src/services/RateLimiter');
const ConfigService = require('../src/services/ConfigService');
const PolicyService = require('../src/services/PolicyService');
const BehaviorService = require('../src/services/BehaviorService');
const registry = require('../src/strategies/strategyRegistry');
const config = require('../src/config/rateLimiterConfig');

describe('adaptive distributed policy', () => {
  beforeEach(() => {
    config.ALGORITHM = 'luaSliding';
    ConfigService.getRouteConfig.mockResolvedValue({ limit: 100, window: 60 });
    PolicyService.get.mockResolvedValue({ adaptiveEnabled: true, defaultLimit: 10, defaultWindow: 60, mediumMultiplier: 0.7, highMultiplier: 0.4, criticalMultiplier: 0.15 });
    registry.luaSliding.allowRequest.mockImplementation(async (_, limit) => ({ allowed: true, limit, remaining: limit - 1, retryAfter: 0 }));
  });

  test.each([['Low', 100], ['Medium', 70], ['High', 40], ['Critical', 15]])('%s risk selects %i request quota', async (level, expected) => {
    BehaviorService.observe.mockResolvedValue({ level, score: 50, restrictionSeconds: 0 });
    const result = await RateLimiter.check({ path: '/hello' }, 'client-identity');
    expect(result.limit).toBe(expected);
    expect(registry.luaSliding.allowRequest).toHaveBeenCalledWith(expect.stringContaining('client-identity'), expected, 60);
  });

  test('manual restriction blocks before the strategy', async () => {
    registry.luaSliding.allowRequest.mockClear();
    BehaviorService.observe.mockResolvedValue({ level: 'Low', score: 0, restrictionSeconds: 90 });
    const result = await RateLimiter.check({ path: '/hello' }, 'client-identity');
    expect(result.allowed).toBe(false);
    expect(result.retryAfter).toBe(90);
    expect(registry.luaSliding.allowRequest).not.toHaveBeenCalled();
  });

  test('disabled adaptation preserves original route limit', async () => {
    PolicyService.get.mockResolvedValue({ adaptiveEnabled: false, defaultLimit: 10, defaultWindow: 60 });
    BehaviorService.observe.mockResolvedValue({ level: 'Critical', score: 100, restrictionSeconds: 0 });
    const result = await RateLimiter.check({ path: '/hello' }, 'client-identity');
    expect(result.limit).toBe(100);
  });
});
