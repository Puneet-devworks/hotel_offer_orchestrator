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
const hotelArraySchema = {
  type: 'array',
  items: { type: 'object', required: ['name', 'price', 'supplier', 'commissionPct'], properties: {
    name: { type: 'string' }, price: { type: 'number' }, supplier: { type: 'string' }, commissionPct: { type: 'number' },
  } },
};
const hotelExample = [
  { name: 'Holtin', price: 5340, supplier: 'Supplier B', commissionPct: 20 },
  { name: 'Radison', price: 5900, supplier: 'Supplier A', commissionPct: 13 },
  { name: 'Taj', price: 8500, supplier: 'Supplier B', commissionPct: 18 },
  { name: 'Hyatt', price: 7200, supplier: 'Supplier A', commissionPct: 12 },
  { name: 'Marriott', price: 7800, supplier: 'Supplier B', commissionPct: 15 },
];
const openapi = {
  openapi: '3.0.3',
  info: { title: 'Hotel Offer Orchestrator', version: '2.0.0', description: 'Hotel search, supplier fixtures, and health check.' },
  servers: [{ url: '/', description: 'Current host (localhost or Railway)' }],
  paths: {
    '/api/hotels': { get: {
      summary: 'Search hotels by city', operationId: 'getHotels',
      description: 'Returns a plain array. Filters are inclusive and applied by Redis on cache hits and misses. Supplier failure simulation is available only when NODE_ENV is development or test; start the local stack with npm run dev or docker compose up --build.',
      parameters: [
        { name: 'city', in: 'query', required: true, description: 'City to search. Currently seeded fixtures are available for Delhi; unknown cities return [].', schema: { type: 'string', example: 'delhi' }, examples: {
          'Delhi overlapping hotels': { summary: 'Valid city with overlapping hotels', value: 'delhi' },
          'City with no results': { summary: 'City with no results', value: 'unknown' },
        } },
        { name: 'minPrice', in: 'query', required: false, description: 'Inclusive minimum price. Redis ZRANGEBYSCORE applies the lower bound.', schema: { type: 'number' }, examples: {
          'Price range filtering': { summary: 'Price range filtering: lower bound', value: 5000 },
          'Exact price boundary': { summary: 'Exact price boundary', value: 5340 },
          'Invalid price range': { summary: 'Invalid range: minimum', value: 9000 },
        } },
        { name: 'maxPrice', in: 'query', required: false, description: 'Inclusive maximum price. Redis ZRANGEBYSCORE applies the upper bound.', schema: { type: 'number' }, examples: {
          'Price range filtering': { summary: 'Price range filtering: upper bound', value: 7000 },
          'Exact price boundary': { summary: 'Exact price boundary', value: 5340 },
          'Invalid price range': { summary: 'Invalid range: maximum', value: 1000 },
        } },
        { name: 'simulateSupplierDown', in: 'query', required: false, description: 'Local development/test only. Set supplierA or supplierB to simulate its HTTP endpoint returning 503. Omit in production.', schema: { type: 'string', enum: ['supplierA', 'supplierB'] }, examples: {
          'One supplier unavailable': { summary: 'One supplier unavailable (local only)', value: 'supplierB' },
        } },
      ],
      responses: {
        '200': { description: 'Hotel array. X-Cache indicates hit/miss; partial-result headers describe supplier failures.', headers: {
          'X-Cache': { description: 'Cache status', schema: { type: 'string', enum: ['hit', 'miss'] }, example: 'miss' },
          'X-Partial-Result': { description: 'true when any supplier failed', schema: { type: 'string', enum: ['true', 'false'] }, example: 'false' },
          'X-Failed-Suppliers': { description: 'Comma-separated supplier names that failed; empty when none failed', schema: { type: 'string' }, example: '' },
        }, content: { 'application/json': { schema: hotelArraySchema, examples: {
          'Valid city with overlapping hotels': { summary: 'Five deduplicated cheapest offers', value: hotelExample },
          'Price range filtering': { summary: 'Holtin and Radison', value: hotelExample.slice(0, 2) },
          'City with no results': { summary: 'Empty array', value: [] },
          'One supplier unavailable': { summary: 'Four Supplier A offers when Supplier B is down', value: [
            { name: 'Holtin', price: 6000, supplier: 'Supplier A', commissionPct: 10 },
            { name: 'Radison', price: 5900, supplier: 'Supplier A', commissionPct: 13 },
            { name: 'Taj', price: 9000, supplier: 'Supplier A', commissionPct: 15 },
            { name: 'Hyatt', price: 7200, supplier: 'Supplier A', commissionPct: 12 },
          ] },
          'Exact price boundary': { summary: 'Holtin at inclusive 5340', value: hotelExample.slice(0, 1) },
        } } } },
        '400': { description: 'Invalid parameters, including minPrice greater than maxPrice', content: { 'application/json': { example: { error: { formErrors: ['minPrice must not exceed maxPrice'], fieldErrors: {} } } } } },
        '503': { description: 'Hotel search temporarily unavailable' },
      },
    } },
    '/supplierA/hotels': { get: {
      summary: 'Supplier A mock hotels', operationId: 'getSupplierAHotels', parameters: [
        { name: 'city', in: 'query', required: true, description: 'Supplier city filter', schema: { type: 'string', example: 'delhi' }, example: 'delhi' },
        { name: 'simulateSupplierDown', in: 'query', required: false, description: 'Development/test only; set supplierA to return HTTP 503.', schema: { type: 'string', enum: ['supplierA'] } },
      ], responses: { '200': { description: 'Supplier A fixture records', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } }, example: [
        { hotelId: 'a-holtin', name: 'Holtin', price: 6000, city: 'delhi', commissionPct: 10 },
        { hotelId: 'a-radison', name: 'Radison', price: 5900, city: 'delhi', commissionPct: 13 },
        { hotelId: 'a-taj', name: 'Taj', price: 9000, city: 'delhi', commissionPct: 15 },
        { hotelId: 'a-hyatt', name: 'Hyatt', price: 7200, city: 'delhi', commissionPct: 12 },
      ] } } }, '503': { description: 'Local failure simulation when simulateSupplierDown=supplierA' } },
    } },
    '/supplierB/hotels': { get: {
      summary: 'Supplier B mock hotels', operationId: 'getSupplierBHotels', parameters: [
        { name: 'city', in: 'query', required: true, description: 'Supplier city filter', schema: { type: 'string', example: 'delhi' }, example: 'delhi' },
        { name: 'simulateSupplierDown', in: 'query', required: false, description: 'Development/test only; set supplierB to return HTTP 503.', schema: { type: 'string', enum: ['supplierB'] } },
      ], responses: { '200': { description: 'Supplier B fixture records', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } }, example: [
        { hotelId: 'b-holtin', name: 'Holtin', price: 5340, city: 'delhi', commissionPct: 20 },
        { hotelId: 'b-radison', name: 'Radison', price: 6400, city: 'delhi', commissionPct: 12 },
        { hotelId: 'b-taj', name: 'Taj', price: 8500, city: 'delhi', commissionPct: 18 },
        { hotelId: 'b-marriott', name: 'Marriott', price: 7800, city: 'delhi', commissionPct: 15 },
      ] } } }, '503': { description: 'Local failure simulation when simulateSupplierDown=supplierB' } },
    } },
    '/health': { get: { summary: 'Health check', operationId: 'getHealth', responses: {
      '200': { description: 'API process is healthy', content: { 'application/json': { example: { status: 'ok' } } } },
    } } },
  },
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
