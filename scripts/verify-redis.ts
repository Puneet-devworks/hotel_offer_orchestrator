import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { cacheKeys, readCache, replaceCache } from '../src/cache.js';
import { loadConfig } from '../src/config.js';
import { pingRedis } from '../src/redis.js';

// Run only with a real REDIS_URL. All writes are limited to one unique test namespace.
const namespace = `hotel-orchestrator:test:${randomUUID()}`;
const config = loadConfig({ ...process.env, NODE_ENV: 'test', REDIS_KEY_PREFIX: namespace });
const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true, connectTimeout: 5000, commandTimeout: 5000,
  maxRetriesPerRequest: 1, retryStrategy: (attempt) => attempt <= 3 ? attempt * 200 : null,
});
const request = { city: 'test' };
const keys = cacheKeys(config, request);
const transactionKey = `${namespace}:transaction`;
try {
  await pingRedis(redis);
  const transaction = await redis.multi().set(transactionKey, 'ok', 'EX', 30).get(transactionKey).exec();
  if (transaction?.[1]?.[1] !== 'ok') throw new Error('Redis transaction failed');
  await replaceCache(redis, config, request, {
    offers: [
      { name: 'Low', supplier: 'Supplier A', price: 90, commissionPct: 10 },
      { name: 'High', supplier: 'Supplier B', price: 150, commissionPct: 20 },
    ], partial: false, failedSuppliers: [],
  });
  const filtered = await readCache(redis, config, request, 90, 100);
  if (filtered?.offers.length !== 1 || filtered.offers[0].name !== 'Low') throw new Error('Sorted-set price filtering failed');
  await replaceCache(redis, config, request, { offers: [], partial: true, failedSuppliers: ['test'] });
  const empty = await readCache(redis, config, request, 90, 100);
  if (empty?.offers.length !== 0 || !empty.partial) throw new Error('Atomic empty replacement failed');
  const ttl = await redis.ttl(keys.metadata);
  if (ttl < 0 || ttl > config.PARTIAL_CACHE_TTL_SECONDS) throw new Error('Partial TTL failed');
  console.log('Redis PING, transaction, Lua replacement, TTL, and ZRANGEBYSCORE passed');
} finally {
  try {
    if (redis.status === 'ready') await redis.del(keys.offers, keys.metadata, transactionKey);
  } finally {
    redis.disconnect();
  }
}
