import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  DISPATCH_QUEUE_NAME,
  type DispatchJobData,
} from '../platform/queue.js';
import type { DispatchService } from '../modules/dispatch/service.js';

export interface DispatchWorkerHandle {
  close: () => Promise<void>;
}

export function startDispatchWorker(
  redis: Redis,
  dispatchService: DispatchService
): DispatchWorkerHandle {
  const worker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE_NAME,
    async (job: Job<DispatchJobData>) => {
      if (job.data.kind === 'dispatch') {
        await dispatchService.dispatchOrder(job.data.orderId);
      } else if (job.data.kind === 'expire') {
        await dispatchService.expireOffer(job.data.offerId);
      }
    },
    {
      connection: redis,
      concurrency: 10,
    }
  );

  worker.on('failed', (job, err) => {
    console.error('Dispatch worker job failed:', job?.id, err);
  });

  const sweeperTimer = setInterval(() => {
    dispatchService.runSweeperTick().catch((err) => {
      console.error('Sweeper tick failed:', err);
    });
  }, 5000);

  return {
    close: async () => {
      clearInterval(sweeperTimer);
      await worker.close();
    },
  };
}
