import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { cacheKeys, readCache, replaceCache, REPLACE_CACHE_SCRIPT } from '../src/cache.js';
import type { Config } from '../src/config.js';
const config = { REDIS_KEY_PREFIX: 'hotel-orchestrator:test', CACHE_TTL_SECONDS: 300, PARTIAL_CACHE_TTL_SECONDS: 15 } as Config;
const search = { city: 'delhi' };
const offer = { name: 'Holtin', supplier: 'Supplier B', price: 5340, commissionPct: 20 };
describe('Redis cache', () => {
  it('uses a new key version and atomic partial replacement with TTL', async () => {
    const evalMock = vi.fn().mockResolvedValue(1);
    await replaceCache({ eval: evalMock } as unknown as Redis, config, search, { offers: [offer], partial: true, failedSuppliers: ['Supplier A'] });
    const keys = cacheKeys(config, search);
    expect(keys.offers).toContain(':hotels:v2:');
    expect(evalMock).toHaveBeenCalledWith(REPLACE_CACHE_SCRIPT, 2, keys.offers, keys.metadata, '15',
      JSON.stringify({ count: 1, partial: true, failedSuppliers: ['Supplier A'] }), '5340', JSON.stringify(offer));
  });
  it('passes inclusive lower and upper bounds to ZRANGEBYSCORE', async () => {
    const get = vi.fn().mockResolvedValue(JSON.stringify({ count: 5, partial: false, failedSuppliers: [] }));
    const zrangebyscore = vi.fn().mockResolvedValue([JSON.stringify(offer)]);
    const result = await readCache({ get, zrangebyscore } as unknown as Redis, config, search, 5000, 7000);
    expect(zrangebyscore).toHaveBeenCalledWith(cacheKeys(config, search).offers, 5000, 7000);
    expect(result?.offers).toEqual([offer]);
  });
  it('preserves cached empty results without extra Redis reads', async () => {
    const get = vi.fn().mockResolvedValue(JSON.stringify({ count: 0, partial: false, failedSuppliers: [] }));
    const zrangebyscore = vi.fn();
    expect(await readCache({ get, zrangebyscore } as unknown as Redis, config, search, '-inf', '+inf'))
      .toEqual({ offers: [], partial: false, failedSuppliers: [], cache: 'hit' });
    expect(zrangebyscore).not.toHaveBeenCalled();
  });
});
