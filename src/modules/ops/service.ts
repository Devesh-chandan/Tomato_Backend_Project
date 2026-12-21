import type { Database } from '../../platform/db.js';
import { OpsRepository } from './repository.js';

export class OpsService {
  private readonly repo: OpsRepository;

  constructor(db: Database) {
    this.repo = new OpsRepository(db);
  }

  async getInvariants() {
    const [
      doubleAssigned,
      overCapacity,
      loadMismatch,
      stuckReady,
    ] = await Promise.all([
      this.repo.countDoubleAssignedOrders(),
      this.repo.countOverCapacityRiders(),
      this.repo.countLoadMismatchRiders(),
      this.repo.countStuckReadyOrders(),
    ]);

    return {
      double_assigned_orders: doubleAssigned,
      over_capacity_riders: overCapacity,
      load_mismatch_riders: loadMismatch,
      stuck_ready_orders: stuckReady,
      total_violations:
        doubleAssigned + overCapacity + loadMismatch + stuckReady,
    };
  }

  async getOrderTimeline(orderId: string) {
    const rows = await this.repo.getOrderTimeline(orderId);
    return {
      order_id: orderId,
      events: rows.map((r) => ({
        id: Number(r.id),
        type: r.type,
        data: r.data,
        created_at: r.created_at.toISOString(),
      })),
    };
  }
}
