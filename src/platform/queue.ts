import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

export const DISPATCH_QUEUE_NAME = 'dispatch-queue';

export type DispatchJobData =
  | { kind: 'dispatch'; orderId: string }
  | { kind: 'expire'; offerId: string };

export class DispatchQueue {
  public readonly queue: Queue<DispatchJobData>;

  constructor(redis: Redis) {
    this.queue = new Queue<DispatchJobData>(DISPATCH_QUEUE_NAME, {
      connection: redis,
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: 100,
      },
    });
  }

  async enqueueDispatch(orderId: string, delayMs = 0): Promise<void> {
    // Intentionally no fixed jobId: duplicates are harmless, and a retained ID could block retries.
    await this.queue.add(
      'dispatch',
      { kind: 'dispatch', orderId },
      delayMs > 0 ? { delay: delayMs } : undefined
    );
  }

  async enqueueExpireOffer(offerId: string, delayMs: number): Promise<void> {
    await this.queue.add(
      'expire',
      { kind: 'expire', offerId },
      { delay: Math.max(0, delayMs) }
    );
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
