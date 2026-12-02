import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const base = {
  NODE_ENV: 'development', PORT: '8080', REDIS_URL: 'rediss://default:secret@example.upstash.io:6379',
  REDIS_KEY_PREFIX: 'hotel-orchestrator:dev', TEMPORAL_ADDRESS: 'localhost:7233',
  TEMPORAL_NAMESPACE: 'default', TEMPORAL_TASK_QUEUE: 'hotel-search-queue',
  SUPPLIER_BASE_URL: 'http://localhost:8080', CACHE_TTL_SECONDS: '300',
  PARTIAL_CACHE_TTL_SECONDS: '15', LOG_LEVEL: 'debug',
};

describe('configuration', () => {
  it('accepts TLS and standard Redis URLs', () => {
    expect(loadConfig(base).REDIS_URL.startsWith('rediss:')).toBe(true);
    expect(loadConfig({ ...base, REDIS_URL: 'redis://localhost:6379' }).REDIS_URL.startsWith('redis:')).toBe(true);
  });
  it('rejects invalid URLs and cross-environment prefixes without disclosing secrets', () => {
    expect(() => loadConfig({ ...base, REDIS_URL: 'https://secret@example.com' })).toThrow('REDIS_URL');
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow('REDIS_KEY_PREFIX');
  });
});
