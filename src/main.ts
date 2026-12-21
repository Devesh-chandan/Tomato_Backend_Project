import { loadEnv } from './config/env.js';
import { Database } from './platform/db.js';
import { createRedisClient } from './platform/redis.js';
import { DispatchQueue } from './platform/queue.js';
import { buildApp } from './app.js';
import { LocationsService } from './modules/locations/service.js';
import { DispatchService } from './modules/dispatch/service.js';
import { startDispatchWorker } from './workers/dispatch-worker.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const db = new Database(env.DATABASE_URL);
  const redis = createRedisClient(env.REDIS_URL);
  const queue = new DispatchQueue(redis);

  if (env.ROLE === 'api') {
    const app = await buildApp({ env, db, redis, queue });
    await app.listen({ port: env.PORT, host: env.HOST });

    const shutdown = async (signal: string) => {
      app.log.info({ signal }, 'Shutting down API server');
      await app.close();
      await queue.close();
      await redis.quit();
      await db.close();
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } else {
    const locations = new LocationsService(db, redis, env.RIDER_STALE_S);
    const dispatch = new DispatchService(db, redis, locations, queue, env);
    const workerHandle = startDispatchWorker(redis, dispatch);
    console.log('Dispatch worker and sweeper started');

    const shutdown = async () => {
      await workerHandle.close();
      await queue.close();
      await redis.quit();
      await db.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  }
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
