// ─────────────────────────────────────────────────────────────────────────────
// LLM Router — Type Definitions
// ─────────────────────────────────────────────────────────────────────────────

export type ProviderName = 'anthropic' | 'openai' | 'groq' | 'ollama';

/**
 * Task types used for routing. Each maps to a preferred provider + model.
 *
 * strategic_reasoning  → high-stakes planning, DailyGameplan, goal proposals
 * research_analysis    → deep research, news synthesis, fundamentals
 * signal_generation    → technical signal interpretation, structured output
 * risk_assessment      → position sizing, drawdown checks, stress tests
 * execution_decision   → order type/timing, slippage assessment
 * fast_classification  → quick binary decisions (target < 200 ms)
 * local_sentiment      → privacy-sensitive NLP, runs on Ollama only
 * evaluation           → post-trade scoring, lesson extraction
 * general              → fallback for uncategorised calls
 */
export type TaskType =
  | 'strategic_reasoning'
  | 'research_analysis'
  | 'signal_generation'
  | 'risk_assessment'
  | 'execution_decision'
  | 'fast_classification'
  | 'local_sentiment'
  | 'evaluation'
  | 'general';

export interface LLMMessage {
  role:    'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  /** Calling agent name — used for logging & cost attribution */
  caller:          string;
  /** Drives model selection */
  taskType:        TaskType;
  /** Full conversation (system message first if needed) */
  messages:        LLMMessage[];
  maxTokens?:      number;
  temperature?:    number;
  /** For log correlation */
  goalId?:         string;
  traceId?:        string;
  /** Override routing */
  forceProvider?:  ProviderName;
  forceModel?:     string;
  /** Skip the response cache for this call */
  skipCache?:      boolean;
}

export interface LLMResponse {
  text:           string;
  provider:       ProviderName;
  model:          string;
  usage: {
    inputTokens:  number | null;
    outputTokens: number | null;
  };
  stopReason:     string | null;
  latencyMs:      number;
  usedFallback:   boolean;
  fallbackProvider?: ProviderName;
}

export interface RouteEntry {
  provider:  ProviderName;
  model:     string;
  fallbacks: Array<{ provider: ProviderName; model: string }>;
}

export type RoutingTable = Record<TaskType, RouteEntry>;

/** Provider adapter — each provider implements this */
export interface ILLMProvider {
  readonly name: ProviderName;
  isAvailable(): Promise<boolean>;
  call(
    model:    string,
    messages: LLMMessage[],
    options:  { maxTokens: number; temperature: number; timeoutMs: number }
  ): Promise<Omit<LLMResponse, 'provider' | 'usedFallback' | 'fallbackProvider'>>;
}
