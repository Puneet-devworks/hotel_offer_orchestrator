import { Redis } from 'ioredis';
import type { Config } from './config.js';

let client: Redis | undefined;

export function redisClient(config: Config): Redis {
  if (!client) {
    client = new Redis(config.REDIS_URL, {
      lazyConnect: true,
      connectTimeout: 5000,
      commandTimeout: 5000,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt) => attempt <= 3 ? Math.min(attempt * 200, 1000) : null,
      // ioredis enables TLS for rediss://. Certificate verification stays enabled.
    });
    client.on('error', () => {
      // Do not log the error object: it can contain the connection URL.
      console.error('Redis connection error');
    });
  }
  return client;
}

export async function pingRedis(redis: Redis): Promise<void> {
  try {
    if (redis.status === 'wait') await redis.connect();
    if (await redis.ping() !== 'PONG') throw new Error('Unexpected PING response');
  } catch {
    throw new Error('Redis PING failed; check REDIS_URL and network access');
  }
}

export async function closeRedis(): Promise<void> {
  if (client) {
    client.disconnect();
    client = undefined;
  }
}
