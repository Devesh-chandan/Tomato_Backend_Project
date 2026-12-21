import { loadEnv } from './config/env.js';
import { Database } from './platform/db.js';
import { createRedisClient } from './platform/redis.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const db = new Database(env.DATABASE_URL);
  const redis = createRedisClient(env.REDIS_URL);

  if (env.ROLE === 'api') {
    const app = await buildApp({ env, db, redis });
    await app.listen({ port: env.PORT, host: env.HOST });

    const shutdown = async (signal: string) => {
      app.log.info({ signal }, 'Shutting down API server');
      await app.close();
      await redis.quit();
      await db.close();
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } else {
    console.log('Worker role initialized (workers will be added in Phase 4)');
    const shutdown = async () => {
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
