import type { RoutingTable } from '../types.js';

/**
 * Default routing table.
 *
 * Deep thinking:
 *   strategic_reasoning  → GPT-4o (best tool calling)    → Claude Sonnet → Ollama
 *   research_analysis    → GPT-4o                        → Claude Sonnet → Ollama
 *   evaluation           → GPT-4o (nuanced)              → Claude Sonnet → Ollama
 *
 * Fast + reliable:
 *   risk_assessment      → GPT-4o-mini (cheap + fast)    → Ollama
 *   signal_generation    → GPT-4o-mini                   → Ollama
 *   execution_decision   → GPT-4o-mini (speed)           → Ollama
 *   general              → GPT-4o-mini                   → Ollama
 *
 * Local only:
 *   fast_classification  → Ollama (free, fastest)        → GPT-4o-mini
 *   local_sentiment      → Ollama (never leaves machine) → GPT-4o-mini
 *
 * All entries can be overridden via env vars:
 *   ROUTE_<TASKTYPE_UPPER>_PROVIDER  e.g. ROUTE_SIGNAL_GENERATION_PROVIDER=anthropic
 *   ROUTE_<TASKTYPE_UPPER>_MODEL     e.g. ROUTE_SIGNAL_GENERATION_MODEL=claude-haiku-4-5-20251001
 */
export const DEFAULT_ROUTING_TABLE: RoutingTable = {
  strategic_reasoning: {
    provider:  'openai',
    model:     'gpt-4o',
    fallbacks: [
      { provider: 'anthropic', model: 'claude-sonnet-4-6' },
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
    ],
  },

  research_analysis: {
    provider:  'openai',
    model:     'gpt-4o',
    fallbacks: [
      { provider: 'anthropic', model: 'claude-sonnet-4-6' },
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
    ],
  },

  signal_generation: {
    provider:  'openai',
    model:     'gpt-4o-mini',
    fallbacks: [
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
      { provider: 'groq',      model: 'llama-3.3-70b-versatile' },
    ],
  },

  risk_assessment: {
    provider:  'openai',
    model:     'gpt-4o-mini',
    fallbacks: [
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
      { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' },
    ],
  },

  execution_decision: {
    provider:  'openai',
    model:     'gpt-4o-mini',
    fallbacks: [
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
      { provider: 'groq',      model: 'llama-3.3-70b-versatile' },
    ],
  },

  fast_classification: {
    provider:  'ollama',
    model:     'qwen2.5:7b-instruct',
    fallbacks: [
      { provider: 'openai', model: 'gpt-4o-mini' },
      { provider: 'groq',   model: 'llama-3.1-8b-instant' },
    ],
  },

  local_sentiment: {
    provider:  'ollama',
    model:     'qwen2.5:7b-instruct',
    fallbacks: [
      { provider: 'openai', model: 'gpt-4o-mini' },
    ],
  },

  evaluation: {
    provider:  'openai',
    model:     'gpt-4o',
    fallbacks: [
      { provider: 'anthropic', model: 'claude-sonnet-4-6' },
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
    ],
  },

  general: {
    provider:  'openai',
    model:     'gpt-4o-mini',
    fallbacks: [
      { provider: 'ollama',    model: 'qwen2.5:7b-instruct' },
      { provider: 'groq',      model: 'mixtral-8x7b-32768' },
    ],
  },
};

/** Apply ROUTE_<TASK_UPPER>_PROVIDER / ROUTE_<TASK_UPPER>_MODEL env overrides */
export function applyEnvOverrides(table: RoutingTable): RoutingTable {
  const result = structuredClone(table) as RoutingTable;
  for (const taskType of Object.keys(result) as (keyof RoutingTable)[]) {
    const key = taskType.toUpperCase().replace(/-/g, '_');
    const p = process.env[`ROUTE_${key}_PROVIDER`];
    const m = process.env[`ROUTE_${key}_MODEL`];
    if (p) (result[taskType] as { provider: string }).provider = p;
    if (m) (result[taskType] as { model:    string }).model    = m;
  }
  return result;
}
