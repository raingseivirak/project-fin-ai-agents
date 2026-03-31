import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import type { LLMRequest, LLMResponse } from '../types.js';

const KEY_PREFIX = 'llm:cache:';
const DEFAULT_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

export interface LLMCacheStats {
  hits:    number;
  misses:  number;
  hitRate: number;
  enabled: boolean;
}

export class LLMCache {
  private static instance: LLMCache | null = null;

  private redis: Redis;
  private ttlMs: number;
  private enabled: boolean;
  private hits  = 0;
  private misses = 0;

  private constructor() {
    this.enabled = (process.env['LLM_CACHE_ENABLED'] ?? 'true') !== 'false';
    this.ttlMs   = parseInt(process.env['LLM_CACHE_TTL_MS'] ?? '', 10) || DEFAULT_TTL_MS;

    this.redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
      keyPrefix:       KEY_PREFIX,
      maxRetriesPerRequest: 1,
      lazyConnect:     true,
    });
    this.redis.on('error', () => {});

    if (this.enabled) {
      void this.redis.connect().catch(() => {
        console.warn('[llm-cache] Redis connect failed — cache disabled');
        this.enabled = false;
      });
      console.log(
        `[llm-cache] Initialized — TTL ${(this.ttlMs / 3_600_000).toFixed(1)}h | Redis: ${process.env['REDIS_URL'] ?? 'localhost:6379'}`,
      );
    } else {
      console.log('[llm-cache] Disabled via LLM_CACHE_ENABLED=false');
    }
  }

  static getInstance(): LLMCache {
    if (!LLMCache.instance) {
      LLMCache.instance = new LLMCache();
    }
    return LLMCache.instance;
  }

  static reset(): void {
    if (LLMCache.instance) {
      LLMCache.instance.redis.disconnect();
    }
    LLMCache.instance = null;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Build a deterministic cache key from the request fields that affect the response.
   * Excludes caller/goalId/traceId since they're metadata — same prompt = same result.
   */
  buildKey(request: LLMRequest): string {
    const payload = JSON.stringify({
      t: request.taskType,
      m: request.messages,
      mt: request.maxTokens  ?? 2048,
      tp: request.temperature ?? 0.3,
      fp: request.forceProvider,
      fm: request.forceModel,
    });
    return createHash('sha256').update(payload).digest('hex');
  }

  async get(key: string): Promise<LLMResponse | null> {
    if (!this.enabled) return null;
    try {
      const raw = await this.redis.get(key);
      if (!raw) {
        this.misses++;
        return null;
      }
      this.hits++;
      return JSON.parse(raw) as LLMResponse;
    } catch {
      this.misses++;
      return null;
    }
  }

  async set(key: string, response: LLMResponse): Promise<void> {
    if (!this.enabled) return;
    try {
      await this.redis.set(key, JSON.stringify(response), 'PX', this.ttlMs);
    } catch {
      // Redis write failed — non-fatal
    }
  }

  async flush(): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const keys = await this.redis.keys('*');
      if (keys.length === 0) return 0;
      // Keys already have prefix stripped by ioredis keyPrefix,
      // so we need to delete using the raw keys
      const deleted = await this.redis.del(...keys);
      this.hits = 0;
      this.misses = 0;
      console.log(`[llm-cache] Flushed ${deleted} entries`);
      return deleted;
    } catch {
      return 0;
    }
  }

  getStats(): LLMCacheStats {
    const total = this.hits + this.misses;
    return {
      hits:    this.hits,
      misses:  this.misses,
      hitRate: total > 0 ? this.hits / total : 0,
      enabled: this.enabled,
    };
  }
}
