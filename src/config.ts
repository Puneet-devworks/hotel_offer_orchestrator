import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  REDIS_URL: z.string().min(1).refine((value) => {
    try {
      const url = new URL(value);
      return ['redis:', 'rediss:'].includes(url.protocol) && Boolean(url.hostname);
    } catch { return false; }
  }, 'must be a redis:// or rediss:// URL with a host'),
  REDIS_KEY_PREFIX: z.string().regex(/^[a-zA-Z0-9:_-]+$/).min(1),
  TEMPORAL_ADDRESS: z.string().min(1),
  TEMPORAL_NAMESPACE: z.string().min(1).default('default'),
  TEMPORAL_TASK_QUEUE: z.string().min(1).default('hotel-search-queue'),
  SUPPLIER_BASE_URL: z.string().url().refine((value) => ['http:', 'https:'].includes(new URL(value).protocol)),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  PARTIAL_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(15),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  const config = result.data;
  // A shared database must never mix test, development, and production keys.
  const expectedSegment = config.NODE_ENV === 'development' ? ['development', 'dev'] : [config.NODE_ENV];
  if (!config.REDIS_KEY_PREFIX.split(/[:-]/).some((segment) => expectedSegment.includes(segment))) {
    throw new Error('Invalid configuration: REDIS_KEY_PREFIX must contain the current environment as a segment');
  }
  return config;
}
