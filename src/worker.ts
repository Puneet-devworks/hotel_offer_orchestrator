import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { NativeConnection, Worker } from '@temporalio/worker';
import * as activities from './activities.js';
import { loadConfig } from './config.js';
import { closeRedis, pingRedis, redisClient } from './redis.js';

export async function main(): Promise<void> {
  const config = loadConfig();
  await pingRedis(redisClient(config));
  const connection = await NativeConnection.connect({ address: config.TEMPORAL_ADDRESS });
  const compiledPath = resolve(dirname(fileURLToPath(import.meta.url)), 'workflows.js');
  const workflowsPath = existsSync(compiledPath) ? compiledPath : resolve(dirname(fileURLToPath(import.meta.url)), 'workflows.ts');
  const worker = await Worker.create({
    connection,
    namespace: config.TEMPORAL_NAMESPACE,
    taskQueue: config.TEMPORAL_TASK_QUEUE,
    workflowsPath,
    activities,
  });
  const shutdown = async () => { worker.shutdown(); await closeRedis(); };
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
  console.log('Temporal worker started');
  try { await worker.run(); } finally { await connection.close(); await closeRedis(); }
}

if (process.env.NODE_ENV !== 'test') {
  main().catch((error: unknown) => {
    const message = error instanceof Error && error.message.startsWith('Invalid configuration:')
      ? error.message : 'Worker startup failed; check Redis and Temporal connectivity';
    console.error(message);
    process.exitCode = 1;
  });
}
