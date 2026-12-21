import type { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import type { Database } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { DispatchQueue } from '../../platform/queue.js';
import type { LocationsService } from '../locations/service.js';
import { prioritizeBatchCandidates } from './domain/batching.js';
import { DispatchRepository } from './repository.js';

export class DispatchService {
  private readonly repo: DispatchRepository;

  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    private readonly locations: LocationsService,
    private readonly queue: DispatchQueue,
    private readonly env: Env
  ) {
    this.repo = new DispatchRepository(db);
  }

  async dispatchOrder(orderId: string): Promise<{ offered: boolean; offerId?: string }> {
    const info = await this.repo.getOrderRestaurantLocation(orderId);
    if (!info) return { offered: false };

    let radiusM = this.env.DISPATCH_RADIUS_M;
    let surgeApplied = false;

    if (this.env.SURGE_ENABLED) {
      const [waiting, freeSlots] = await Promise.all([
        this.repo.countWaitingReadyOrders(),
        this.repo.countFreeRiderSlots(),
      ]);
      if (waiting > freeSlots) {
        radiusM = Math.max(radiusM, 5000);
        surgeApplied = true;
      }
    }

    const rawCandidates = await this.locations.findNearbyFreshRiders(
      info.rest_lat,
      info.rest_lng,
      radiusM,
      20
    );

    const activeSameRest = this.env.BATCHING_ENABLED
      ? await this.repo.findActiveSameRestaurantOrders(
          info.restaurant_id,
          orderId
        )
      : [];

    const candidates = prioritizeBatchCandidates({
      candidates: rawCandidates,
      orderDrop:
        info.drop_lat !== null && info.drop_lng !== null
          ? { lat: info.drop_lat, lng: info.drop_lng }
          : null,
      activeSameRestaurantOrders: activeSameRest,
    });

    const txRes = await this.db.withTransaction(async (client) => {
      const order = await this.repo.lockOrderForDispatch(client, orderId);
      if (!order || order.status !== 'READY' || order.rider_id !== null) {
        return { action: 'STOP' as const };
      }
      if (await this.repo.hasPendingOffer(client, orderId)) {
        return { action: 'STOP' as const };
      }

      const { round, triedRiderIds } = await this.repo.getRoundAndTriedRiders(
        client,
        orderId
      );

      let untried = candidates.filter((c) => !triedRiderIds.has(c.id));
      let activeRound = round;
      if (candidates.length > 0 && untried.length === 0) {
        activeRound = round + 1;
        untried = candidates;
      }

      for (const candidate of untried) {
        const reserved = await this.repo.reserveRiderSlot(client, candidate.id);
        if (!reserved) continue;

        const offerId = crypto.randomUUID();
        await this.repo.insertPendingOffer(client, {
          id: offerId,
          orderId,
          riderId: candidate.id,
          distanceM: candidate.distanceMeters,
          round: activeRound,
          ttlSeconds: this.env.OFFER_TTL_S,
        });

        await this.repo.insertOrderEvent(client, orderId, 'OFFER_CREATED', {
          offer_id: offerId,
          rider_id: candidate.id,
          distance_m: candidate.distanceMeters,
          round: activeRound,
          radius_m: radiusM,
          surge: surgeApplied,
          batched: candidate.batched,
        });

        return { action: 'OFFERED' as const, offerId };
      }

      const recentNoRider = await this.repo.hasRecentNoRiderEvent(
        client,
        orderId
      );
      if (!recentNoRider) {
        await this.repo.insertOrderEvent(client, orderId, 'NO_RIDER', {
          candidates_checked: candidates.length,
          radius_m: radiusM,
          surge: surgeApplied,
        });
      }
      return { action: 'RETRY' as const };
    });

    if (txRes.action === 'OFFERED') {
      await this.queue.enqueueExpireOffer(
        txRes.offerId,
        this.env.OFFER_TTL_S * 1000
      );
      return { offered: true, offerId: txRes.offerId };
    }

    if (txRes.action === 'RETRY') {
      await this.queue.enqueueDispatch(orderId, 4000);
    }

    return { offered: false };
  }

  async listRiderOffers(
    riderId: string,
    actorId: string
  ): Promise<{ offers: Array<{ offer_id: string; order_id: string }> }> {
    if (riderId !== actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only view your own offers');
    }
    const offers = await this.repo.listPendingOffersForRider(riderId);
    return { offers };
  }

  async acceptOffer(
    riderId: string,
    offerId: string,
    actorId?: string
  ): Promise<{
    accepted: true;
    offer_id: string;
    order_id: string;
    rider_id: string;
  }> {
    if (actorId && riderId !== actorId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You can only accept offers assigned to you'
      );
    }

    const summary = await this.repo.getOfferSummary(offerId);
    if (!summary) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    }
    if (summary.rider_id !== riderId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'This offer belongs to another rider'
      );
    }

    const result = await this.db.withTransaction(async (client) => {
      // Lock orders row first to maintain global lock ordering (orders -> offers/riders)
      await this.repo.lockOrderForDispatch(client, summary.order_id);

      const acceptRes = await this.repo.acceptOfferAtomic(
        client,
        offerId,
        riderId
      );
      if (acceptRes.outcome === 'ACCEPTED') {
        await this.repo.insertOrderEvent(
          client,
          acceptRes.orderId,
          'OFFER_ACCEPTED',
          {
            offer_id: offerId,
            rider_id: riderId,
          }
        );
        await this.repo.insertOrderEvent(
          client,
          acceptRes.orderId,
          'RIDER_ASSIGNED',
          {
            rider_id: riderId,
          }
        );
      }
      return acceptRes;
    });

    if (result.outcome === 'EXPIRED') {
      throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
    }
    if (result.outcome === 'NOT_AVAILABLE') {
      throw new AppError(
        409,
        'OFFER_NOT_AVAILABLE',
        'Offer is no longer available'
      );
    }

    await this.locations.attachRiderToOrder(riderId, result.orderId);

    return {
      accepted: true,
      offer_id: offerId,
      order_id: result.orderId,
      rider_id: riderId,
    };
  }

  async expireOffer(offerId: string): Promise<boolean> {
    const summary = await this.repo.getOfferSummary(offerId);
    if (!summary) return false;

    const expired = await this.db.withTransaction(async (client) => {
      // Lock orders row first before offers/riders
      await this.repo.lockOrderForDispatch(client, summary.order_id);
      return this.repo.expireOfferAtomic(client, offerId);
    });

    if (expired) {
      await this.queue.enqueueDispatch(expired.orderId);
      return true;
    }
    return false;
  }

  async runSweeperTick(): Promise<void> {
    // 1. Remove stale riders from Redis GEO
    await this.locations.removeStaleRiders();

    // 2. Expire overdue PENDING offers and re-queue dispatch
    const overdueOffers = await this.repo.findOverduePendingOfferIds(100);
    for (const offerId of overdueOffers) {
      await this.expireOffer(offerId);
    }

    // 3. Re-queue READY orders with no rider and no PENDING offer
    const readyOrders = await this.repo.findReadyOrdersNeedingDispatch(100);
    for (const orderId of readyOrders) {
      await this.queue.enqueueDispatch(orderId);
    }

    // 4. Detect silent riders on active orders (90s grace before pickup)
    const activeAssigned = await this.repo.findActiveAssignedOrders();
    for (const order of activeAssigned) {
      const fresh = await this.locations.isRiderFresh(order.rider_id, 90);
      if (fresh) continue;

      if (order.status === 'READY') {
        const revoked = await this.db.withTransaction((client) =>
          this.repo.revokeStaleRiderBeforePickup(
            client,
            order.id,
            order.rider_id
          )
        );
        if (revoked) {
          await this.locations.detachRiderFromOrder(order.rider_id, order.id);
          await this.queue.enqueueDispatch(order.id);
        }
      } else if (order.status === 'PICKED_UP') {
        await this.repo.recordRiderOfflineAfterPickup(
          order.id,
          order.rider_id
        );
      }
    }

    // 5. Outbox relay: publish unpublished order_events to Redis pub/sub
    const unpublished = await this.repo.fetchUnpublishedEvents(200);
    if (unpublished.length > 0) {
      const pipeline = this.redis.pipeline();
      const ids: string[] = [];
      for (const ev of unpublished) {
        ids.push(ev.id);
        pipeline.publish(
          `order:${ev.order_id}`,
          JSON.stringify({
            id: ev.id,
            type: ev.type,
            data: ev.data,
          })
        );
      }
      await pipeline.exec();
      await this.repo.markEventsPublished(ids);
    }
  }
}
