import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Config } from './config.js';
import type { Offer, SearchRequest, SearchResult, SearchResponse } from './types.js';

export function cacheKeys(config: Config, request: SearchRequest): { offers: string; metadata: string } {
  const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const base = `${config.REDIS_KEY_PREFIX}:hotels:v2:${digest}`;
  return { offers: `${base}:prices`, metadata: `${base}:metadata` };
}

// EVAL, DEL, ZADD, SET EX, and EXPIRE are standard Redis commands supported by Upstash.
// One script replaces offers and metadata atomically, including an empty offer list.
export const REPLACE_CACHE_SCRIPT = `
local offers = KEYS[1]
local metadata = KEYS[2]
local ttl = tonumber(ARGV[1])
redis.call('DEL', offers)
for i = 3, #ARGV, 2 do
  redis.call('ZADD', offers, ARGV[i], ARGV[i + 1])
end
if #ARGV > 2 then
  redis.call('EXPIRE', offers, ttl)
end
redis.call('SET', metadata, ARGV[2], 'EX', ttl)
return 1
`;

interface CacheMetadata {
  count: number;
  partial: boolean;
  failedSuppliers: string[];
}

export async function replaceCache(redis: Redis, config: Config, request: SearchRequest, result: SearchResult): Promise<void> {
  const keys = cacheKeys(config, request);
  const ttl = result.partial ? config.PARTIAL_CACHE_TTL_SECONDS : config.CACHE_TTL_SECONDS;
  const metadata: CacheMetadata = {
    count: result.offers.length,
    partial: result.partial,
    failedSuppliers: result.failedSuppliers,
  };
  const args = result.offers.flatMap((offer) => [String(offer.price), JSON.stringify(offer)]);
  await redis.eval(REPLACE_CACHE_SCRIPT, 2, keys.offers, keys.metadata, String(ttl), JSON.stringify(metadata), ...args);
}

export async function readCache(redis: Redis, config: Config, request: SearchRequest, minPrice: number | string, maxPrice: number | string): Promise<SearchResponse | null> {
  const keys = cacheKeys(config, request);
  const raw = await redis.get(keys.metadata);
  if (raw === null) return null;
  const metadata = JSON.parse(raw) as CacheMetadata;
  if (metadata.count === 0) return { offers: [], partial: metadata.partial, failedSuppliers: metadata.failedSuppliers, cache: 'hit' };
  // The price limit is applied on the Redis server, without fetching all offers.
  const offers = await readOffersByPrice(redis, keys.offers, minPrice, maxPrice);
  return {
    offers,
    partial: metadata.partial,
    failedSuppliers: metadata.failedSuppliers,
    cache: 'hit',
  };
}

export async function readOffersByPrice(redis: Redis, offersKey: string, minPrice: number | string, maxPrice: number | string): Promise<Offer[]> {
  const rows = await redis.zrangebyscore(offersKey, minPrice, maxPrice);
  return rows.map((row) => JSON.parse(row) as Offer);
}
