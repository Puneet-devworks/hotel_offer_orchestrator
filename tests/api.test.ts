import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import type { Config } from '../src/config.js';
import { createApp } from '../src/api.js';
import type { SearchResult } from '../src/types.js';
const config = { NODE_ENV: 'test', REDIS_KEY_PREFIX: 'hotels:test', CACHE_TTL_SECONDS: 300, PARTIAL_CACHE_TTL_SECONDS: 15 } as Config;
const hotels = [
  { name: 'Holtin', price: 5340, supplier: 'Supplier B', commissionPct: 20 },
  { name: 'Radison', price: 5900, supplier: 'Supplier A', commissionPct: 13 },
];
async function withApi(result: SearchResult, run: (base: string, redis: { get: ReturnType<typeof vi.fn>; eval: ReturnType<typeof vi.fn>; zrangebyscore: ReturnType<typeof vi.fn> }, execute: ReturnType<typeof vi.fn>) => Promise<void>) {
  const redis = { get: vi.fn().mockResolvedValue(null), eval: vi.fn().mockResolvedValue(1), zrangebyscore: vi.fn().mockResolvedValue(hotels.map((h) => JSON.stringify(h))) };
  const execute = vi.fn().mockResolvedValue(result);
  const server = createApp(config, redis as unknown as Redis, execute).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  try { await run(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, redis, execute); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}
describe('hotel HTTP contract', () => {
  it('filters a cold cache through Redis and returns only an array with metadata headers', async () => {
    await withApi({ offers: hotels, partial: false, failedSuppliers: [] }, async (base, redis, execute) => {
      const response = await fetch(`${base}/api/hotels?city=Delhi&minPrice=5000&maxPrice=7000`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(hotels);
      expect(response.headers.get('x-cache')).toBe('miss');
      expect(response.headers.get('x-partial-result')).toBe('false');
      expect(execute).toHaveBeenCalledWith({ city: 'delhi' });
      expect(redis.zrangebyscore).toHaveBeenCalledWith(expect.stringContaining(':hotels:v2:'), 5000, 7000);
      redis.get.mockResolvedValue(JSON.stringify({ count: 2, partial: false, failedSuppliers: [] }));
      const repeated = await fetch(`${base}/api/hotels?city=delhi&minPrice=5340&maxPrice=5900`);
      expect(repeated.headers.get('x-cache')).toBe('hit');
      expect(await repeated.json()).toEqual(hotels);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(redis.zrangebyscore).toHaveBeenLastCalledWith(expect.stringContaining(':hotels:v2:'), 5340, 5900);
    });
  });
  it('returns an empty array for an unknown city', async () => {
    await withApi({ offers: [], partial: false, failedSuppliers: [] }, async (base) => {
      const response = await fetch(`${base}/api/hotels?city=unknown`);
      expect(await response.json()).toEqual([]);
      expect(await (await fetch(`${base}/supplierA/hotels?city=unknown`)).json()).toEqual([]);
    });
  });
  it('exposes partial metadata in headers and validates price ranges', async () => {
    await withApi({ offers: hotels, partial: true, failedSuppliers: ['Supplier B'] }, async (base) => {
      const response = await fetch(`${base}/api/hotels?city=delhi`);
      expect(response.headers.get('x-partial-result')).toBe('true');
      expect(response.headers.get('x-failed-suppliers')).toBe('Supplier B');
      expect((await fetch(`${base}/api/hotels?city=delhi&minPrice=7000&maxPrice=5000`)).status).toBe(400);
    });
  });
});
