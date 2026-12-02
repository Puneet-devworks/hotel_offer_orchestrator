import { randomUUID } from 'node:crypto';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { Connection, Client } from '@temporalio/client';
import { z } from 'zod';
import { cacheKeys, readCache, readOffersByPrice, replaceCache } from './cache.js';
import { loadConfig } from './config.js';
import { closeRedis, pingRedis, redisClient } from './redis.js';
import { supplierFixtures } from './fixtures.js';
import type { SearchRequest, SearchResult } from './types.js';
import type { Config } from './config.js';
import type { Redis } from 'ioredis';

const requestSchema = z.object({
  city: z.string().trim().min(1).transform((value) => value.toLowerCase()),
  minPrice: z.coerce.number().finite().nonnegative().optional(),
  maxPrice: z.coerce.number().finite().nonnegative().optional(),
  simulateSupplierDown: z.enum(['supplierA', 'supplierB']).optional(),
}).refine((value) => value.minPrice === undefined || value.maxPrice === undefined || value.minPrice <= value.maxPrice,
  'minPrice must not exceed maxPrice');
const openapi = {
  openapi: '3.0.3', info: { title: 'Hotel Offer Orchestrator', version: '2.0.0' },
  paths: { '/api/hotels': { get: {
    summary: 'Cheapest hotel offers by city',
    parameters: ['city', 'minPrice', 'maxPrice'].map((name) => ({
      name, in: 'query', required: name === 'city', schema: { type: name === 'city' ? 'string' : 'number' },
    })),
    responses: { '200': { description: 'Plain hotel array; X-Cache, X-Partial-Result and X-Failed-Suppliers headers',
      content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string' }, price: { type: 'number' }, supplier: { type: 'string' }, commissionPct: { type: 'number' },
      } } } } } }, '400': { description: 'Invalid search' }, '503': { description: 'Dependency unavailable' } },
  } } },
};
type ExecuteSearch = (search: SearchRequest) => Promise<SearchResult>;
export function createApp(config: Config, redis: Redis, executeSearch: ExecuteSearch) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  for (const supplier of ['supplierA', 'supplierB']) {
    app.get(`/${supplier}/hotels`, (req, res) => {
      if (config.NODE_ENV !== 'production' && req.query.simulateSupplierDown === supplier) {
        res.status(503).json({ error: 'Simulated supplier outage' }); return;
      }
      const city = String(req.query.city ?? '').trim().toLowerCase();
      res.json(city === 'delhi' ? supplierFixtures[supplier] : []);
    });
  }
  app.get('/api/hotels', async (req, res) => {
    const parsed = requestSchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.flatten() }); return; }
    const { minPrice = '-inf', maxPrice = '+inf', ...search } = parsed.data;
    if (search.simulateSupplierDown && config.NODE_ENV === 'production') {
      res.status(400).json({ error: 'Supplier simulation is available only in development and test' }); return;
    }
    try {
      const cached = await readCache(redis, config, search, minPrice, maxPrice);
      let result: SearchResult;
      if (cached) result = cached;
      else {
        result = await executeSearch(search);
        await replaceCache(redis, config, search, result);
        result = { ...result, offers: result.offers.length
          ? await readOffersByPrice(redis, cacheKeys(config, search).offers, minPrice, maxPrice) : [] };
      }
      res.set({ 'X-Cache': cached ? 'hit' : 'miss', 'X-Partial-Result': String(result.partial),
        'X-Failed-Suppliers': result.failedSuppliers.join(',') });
      res.json(result.offers);
    } catch {
      console.error('Hotel search failed');
      res.status(503).json({ error: 'Hotel search temporarily unavailable' });
    }
  });
  return app;
}
export async function main(): Promise<void> {
  const config = loadConfig();
  const redis = redisClient(config);
  await pingRedis(redis);
  const temporalConnection = await Connection.connect({ address: config.TEMPORAL_ADDRESS });
  const temporal = new Client({ connection: temporalConnection, namespace: config.TEMPORAL_NAMESPACE });
  const app = createApp(config, redis, async (search) => await temporal.workflow.execute('hotelSearch', {
    taskQueue: config.TEMPORAL_TASK_QUEUE, workflowId: `hotel-search-${randomUUID()}`, args: [search],
  }) as SearchResult);
  const server = app.listen(config.PORT, '0.0.0.0', () => console.log(`API listening on port ${config.PORT}`));
  const shutdown = async () => { server.close(); await temporalConnection.close(); await closeRedis(); };
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
}
if (process.env.NODE_ENV !== 'test') {
  main().catch((error: unknown) => {
    console.error(error instanceof Error && error.message.startsWith('Invalid configuration:')
      ? error.message : 'API startup failed; check Redis and Temporal connectivity');
    process.exitCode = 1;
  });
}
