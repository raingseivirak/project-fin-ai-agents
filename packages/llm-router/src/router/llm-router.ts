import type {
  ILLMProvider,
  LLMRequest,
  LLMResponse,
  ProviderName,
  RoutingTable,
} from '../types.js';
import { AnthropicProvider } from '../providers/anthropic.js';
import { OpenAIProvider }    from '../providers/openai.js';
import { GroqProvider }      from '../providers/groq.js';
import { OllamaProvider }    from '../providers/ollama.js';
import { DEFAULT_ROUTING_TABLE, applyEnvOverrides } from './routing-table.js';
import { LLMCache } from '../cache/llm-cache.js';
import type { LLMCacheStats } from '../cache/llm-cache.js';

const DEFAULT_MAX_TOKENS  = 2048;
const DEFAULT_TEMPERATURE = 0.3;
const DEFAULT_TIMEOUT_MS  = 30_000;

/**
 * Reads LLM_ENABLED_PROVIDERS from env.
 * If set, only those providers will be registered and used (including in fallbacks).
 * Example: LLM_ENABLED_PROVIDERS=ollama,groq
 * If unset, all providers with API keys are enabled.
 */
function getEnabledProviders(): Set<ProviderName> | null {
  const raw = process.env['LLM_ENABLED_PROVIDERS'];
  if (!raw?.trim()) return null; // null = all enabled
  return new Set(raw.split(',').map(s => s.trim() as ProviderName));
}

interface RouterConfig {
  anthropicApiKey?: string;
  openaiApiKey?:    string;
  groqApiKey?:      string;
  ollamaBaseUrl?:   string;
  /** Override the full routing table */
  routingTable?:    RoutingTable;
  /** Override timeout per provider (ms) */
  timeoutMs?:       number;
}

/**
 * LLMRouter — single entry point for all LLM calls across the system.
 *
 * Usage:
 *   const router = LLMRouter.getInstance();
 *   const response = await router.call({
 *     caller:   'signal-aggregator',
 *     taskType: 'signal_generation',
 *     messages: [{ role: 'user', content: '...' }],
 *   });
 */
export class LLMRouter {
  private static instance: LLMRouter | null = null;

  private providers:        Map<ProviderName, ILLMProvider> = new Map();
  private disabledProviders: Set<ProviderName> = new Set();
  private routingTable:     RoutingTable;
  private timeoutMs:        number;

  private constructor(config: RouterConfig) {
    this.timeoutMs    = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.routingTable = applyEnvOverrides(config.routingTable ?? DEFAULT_ROUTING_TABLE);
    this.registerProviders(config);
  }

  private registerProviders(config: RouterConfig): void {
    const enabled = getEnabledProviders(); // null = all enabled

    const register = (name: ProviderName, factory: () => ILLMProvider) => {
      if (enabled && !enabled.has(name)) {
        this.disabledProviders.add(name);
        return; // explicitly disabled — skip silently
      }
      this.providers.set(name, factory());
    };

    // Anthropic
    const anthropicKey = config.anthropicApiKey ?? process.env['ANTHROPIC_API_KEY'];
    if (anthropicKey) register('anthropic', () => new AnthropicProvider(anthropicKey));

    // OpenAI
    const openaiKey = config.openaiApiKey ?? process.env['OPENAI_API_KEY'];
    if (openaiKey) register('openai', () => new OpenAIProvider(openaiKey));

    // Groq
    const groqKey = config.groqApiKey ?? process.env['GROQ_API_KEY'];
    if (groqKey) register('groq', () => new GroqProvider(groqKey));

    // Ollama (no key needed)
    const ollamaUrl = config.ollamaBaseUrl ?? process.env['OLLAMA_BASE_URL'] ?? 'http://localhost:11434';
    register('ollama', () => new OllamaProvider(ollamaUrl));

    const active = [...this.providers.keys()];
    const skipped = [...this.disabledProviders];
    console.log(`[llm-router] Active providers: ${active.join(', ') || 'none'}`);
    if (skipped.length) console.log(`[llm-router] Disabled providers: ${skipped.join(', ')}`);
  }

  // ── Singleton factory ──────────────────────────────────────────────────────

  static getInstance(config?: RouterConfig): LLMRouter {
    if (!LLMRouter.instance) {
      LLMRouter.instance = new LLMRouter(config ?? {});
    }
    return LLMRouter.instance;
  }

  /** Reset the singleton — useful for testing */
  static reset(): void {
    LLMRouter.instance = null;
  }

  // ── Core call method ───────────────────────────────────────────────────────

  async call(request: LLMRequest): Promise<LLMResponse> {
    const {
      caller,
      taskType,
      messages,
      maxTokens   = DEFAULT_MAX_TOKENS,
      temperature = DEFAULT_TEMPERATURE,
      goalId,
      traceId,
      forceProvider,
      forceModel,
      skipCache,
    } = request;

    // ── Cache check ─────────────────────────────────────────────────────────
    const cache = LLMCache.getInstance();
    const cacheKey = cache.buildKey(request);

    if (!skipCache) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        console.log(
          `[llm-router] CACHE HIT | ${caller} | ${taskType} | ${cached.provider}/${cached.model} | ` +
          `${cached.usage.inputTokens}+${cached.usage.outputTokens} tokens saved`,
        );
        return { ...cached, latencyMs: 0 };
      }
    }

    // ── Provider call ───────────────────────────────────────────────────────

    // Resolve route
    const route = this.routingTable[taskType];
    const primaryProvider = forceProvider ?? route.provider;
    const primaryModel    = forceModel    ?? route.model;

    // Build attempt chain: primary first, then fallbacks
    const attempts: Array<{ provider: ProviderName; model: string }> = [
      { provider: primaryProvider, model: primaryModel },
      ...(forceProvider ? [] : route.fallbacks),
    ];

    let lastError: Error | null = null;

    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      if (!attempt) continue;

      const { provider: providerName, model } = attempt;
      const provider = this.providers.get(providerName);

      if (!provider) {
        if (!this.disabledProviders.has(providerName)) {
          console.warn(`[llm-router] Provider "${providerName}" not configured (no API key?) — skipping`);
        }
        continue;
      }

      try {
        const result = await provider.call(model, messages, {
          maxTokens,
          temperature,
          timeoutMs: this.timeoutMs,
        });

        const isFirstAttempt = i === 0;
        const response: LLMResponse = {
          ...result,
          provider:         providerName,
          usedFallback:     !isFirstAttempt,
          fallbackProvider: !isFirstAttempt ? providerName : undefined,
        };

        this.logCall(caller, taskType, response, goalId, traceId);

        // Store in cache (fire-and-forget)
        if (!skipCache) {
          void cache.set(cacheKey, response);
        }

        return response;

      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        console.error(
          `[llm-router] ${caller} | ${taskType} | attempt ${i + 1}/${attempts.length} ` +
          `failed on ${providerName}/${model}: ${lastError.message}`
        );
      }
    }

    throw new Error(
      `[llm-router] All ${attempts.length} attempts failed for task "${taskType}" ` +
      `(caller: ${caller}). Last error: ${lastError?.message ?? 'unknown'}`
    );
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private logCall(
    caller:   string,
    taskType: string,
    response: LLMResponse,
    goalId?:  string,
    traceId?: string,
  ): void {
    const tokens = response.usage.inputTokens !== null
      ? `${response.usage.inputTokens}+${response.usage.outputTokens} tokens`
      : 'tokens n/a';
    const fallback = response.usedFallback ? ` [fallback:${response.provider}]` : '';

    console.log(
      `[llm-router] ${caller} | ${taskType} | ${response.provider}/${response.model} | ` +
      `${tokens} | ${response.latencyMs}ms${fallback}` +
      (goalId  ? ` | goal:${goalId}`   : '') +
      (traceId ? ` | trace:${traceId}` : '')
    );
  }

  /** Check which providers are reachable right now */
  async healthCheck(): Promise<Record<ProviderName, boolean>> {
    const results = await Promise.allSettled(
      Array.from(this.providers.entries()).map(async ([name, p]) => ({
        name,
        ok: await p.isAvailable(),
      }))
    );

    const health: Partial<Record<ProviderName, boolean>> = {};
    for (const r of results) {
      if (r.status === 'fulfilled') {
        health[r.value.name] = r.value.ok;
      }
    }
    return health as Record<ProviderName, boolean>;
  }

  /** Returns the resolved route for a task type (useful for debugging) */
  getRoute(taskType: string): { provider: ProviderName; model: string } | null {
    const route = this.routingTable[taskType as keyof RoutingTable];
    return route ? { provider: route.provider, model: route.model } : null;
  }

  /** Cache statistics for observability */
  getCacheStats(): LLMCacheStats {
    return LLMCache.getInstance().getStats();
  }

  /** Flush all cached LLM responses */
  async flushCache(): Promise<number> {
    return LLMCache.getInstance().flush();
  }
}
