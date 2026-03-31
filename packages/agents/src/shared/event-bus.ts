// ─────────────────────────────────────────────────────────────────────────────
// Internal Event Bus
//
// In-process EventEmitter + Redis pub/sub bridge so that:
//   - In-process agents subscribe directly (no serialisation overhead)
//   - Dashboard / API receive events via Redis for real-time streaming
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter }  from 'node:events';
import { randomUUID }    from 'node:crypto';
import { Redis }         from 'ioredis';
import type { BusEvent, EventType, AgentName, REDIS_CHANNELS } from '@finai/shared-types';
import { REDIS_CHANNELS as RC } from '@finai/shared-types';

type EventHandler<T = unknown> = (event: BusEvent<T>) => void | Promise<void>;

export class EventBus {
  private static instance: EventBus | null = null;

  private emitter: EventEmitter = new EventEmitter();
  private redis:   Redis | null = null;

  private constructor() {
    this.emitter.setMaxListeners(100);
    this.initRedis();
  }

  static getInstance(): EventBus {
    if (!EventBus.instance) EventBus.instance = new EventBus();
    return EventBus.instance;
  }

  static reset(): void {
    EventBus.instance?.redis?.disconnect();
    EventBus.instance = null;
  }

  private initRedis(): void {
    const url = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    try {
      this.redis = new Redis(url, { lazyConnect: true, enableOfflineQueue: false });
      this.redis.on('error', (err: Error) =>
        console.warn('[event-bus] Redis error:', err.message)
      );
    } catch {
      console.warn('[event-bus] Redis not available — events are local-only');
    }
  }

  // ── Publish ────────────────────────────────────────────────────────────────

  async emit<T>(
    type:    EventType,
    payload: T,
    meta: {
      emitter:  AgentName | 'system' | 'user';
      goalId?:  string;
      traceId?: string;
    }
  ): Promise<BusEvent<T>> {
    const event: BusEvent<T> = {
      id:        randomUUID(),
      type,
      payload,
      emitter:   meta.emitter,
      goalId:    meta.goalId,
      traceId:   meta.traceId,
      timestamp: new Date(),
    };

    // In-process subscribers
    this.emitter.emit(type, event);
    this.emitter.emit('*', event);  // wildcard

    // Bridge to Redis for dashboard / API
    if (this.redis) {
      await this.redis
        .publish(RC.BUS_EVENT, JSON.stringify(event))
        .catch(() => {});
    }

    return event;
  }

  // ── Subscribe ──────────────────────────────────────────────────────────────

  on<T>(type: EventType | '*', handler: EventHandler<T>): () => void {
    const wrapper = (event: BusEvent<T>) => void handler(event);
    this.emitter.on(type, wrapper);
    return () => this.emitter.off(type, wrapper);
  }

  once<T>(type: EventType, handler: EventHandler<T>): void {
    this.emitter.once(type, (event: BusEvent<T>) => void handler(event));
  }

  off(type: EventType | '*', handler: EventHandler): void {
    this.emitter.off(type, handler);
  }
}
