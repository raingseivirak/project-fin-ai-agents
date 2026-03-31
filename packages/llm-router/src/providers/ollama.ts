// ─────────────────────────────────────────────────────────────────────────────
// OllamaProvider — OpenAI-compatible local LLM provider
//
// Works with:
//   - Ollama (http://localhost:11434/v1)
//   - project-locai / vLLM / any OpenAI-compatible server
//
// Env vars:
//   OLLAMA_BASE_URL — base URL (default http://localhost:11434)
//   LOCAL_LLM_BASE_URL — override base URL (takes priority, for project-locai)
//   LOCAL_LLM_API_KEY — API key if required (default: "ollama")
//
// Uses OpenAI-compatible /v1/chat/completions endpoint for full tool calling
// support, streaming with fallback to blocking on connection errors.
// ─────────────────────────────────────────────────────────────────────────────

import type { ILLMProvider, LLMMessage, LLMResponse } from '../types.js';

export class OllamaProvider implements ILLMProvider {
  readonly name = 'ollama' as const;

  private baseUrl:   string;
  private apiKey:    string;
  private streaming: boolean;

  constructor(baseUrl?: string) {
    // LOCAL_LLM_BASE_URL takes priority (project-locai / remote Ollama)
    this.baseUrl = process.env['LOCAL_LLM_BASE_URL']
      ?? baseUrl
      ?? process.env['OLLAMA_BASE_URL']
      ?? 'http://localhost:11434';

    // Ensure we use the /v1 endpoint for OpenAI compat
    if (!this.baseUrl.endsWith('/v1')) {
      this.baseUrl = this.baseUrl.replace(/\/$/, '') + '/v1';
    }

    this.apiKey    = process.env['LOCAL_LLM_API_KEY'] ?? 'ollama';
    // Streaming is opt-in — only enable if the server is known to support SSE
    this.streaming = process.env['LOCAL_LLM_STREAM'] === 'true';
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${this.apiKey}` },
        signal:  AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      // Fallback: try Ollama native endpoint
      try {
        const base = this.baseUrl.replace(/\/v1$/, '');
        const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
        return res.ok;
      } catch {
        return false;
      }
    }
  }

  async call(
    model:    string,
    messages: LLMMessage[],
    options:  { maxTokens: number; temperature: number; timeoutMs: number }
  ): Promise<Omit<LLMResponse, 'provider' | 'usedFallback' | 'fallbackProvider'>> {
    const start = Date.now();

    const body = {
      model,
      max_tokens:  options.maxTokens,
      temperature: options.temperature,
      stream:      false,
      messages:    messages.map(m => ({ role: m.role, content: m.content })),
    };

    if (this.streaming) {
      // Streaming keeps connections alive past proxy idle timeouts — opt-in via LOCAL_LLM_STREAM=true
      try {
        return await this.callStreaming(model, body, options.timeoutMs, start);
      } catch {
        // Fall through to blocking
      }
    }

    return await this.callBlocking(model, body, options.timeoutMs, start);
  }

  private async callBlocking(
    model:     string,
    body:      Record<string, unknown>,
    timeoutMs: number,
    start:     number,
  ): Promise<Omit<LLMResponse, 'provider' | 'usedFallback' | 'fallbackProvider'>> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body:   JSON.stringify({ ...body, stream: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`[ollama] HTTP ${res.status}: ${text}`);
    }

    const data = await res.json() as {
      choices: Array<{ message: { content: string | null }; finish_reason: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };

    return {
      text:      data.choices[0]?.message.content ?? '',
      model:     data.model ?? model,
      usage: {
        inputTokens:  data.usage?.prompt_tokens     ?? null,
        outputTokens: data.usage?.completion_tokens  ?? null,
      },
      stopReason: data.choices[0]?.finish_reason ?? 'end_turn',
      latencyMs:  Date.now() - start,
    };
  }

  private async callStreaming(
    model:     string,
    body:      Record<string, unknown>,
    timeoutMs: number,
    start:     number,
  ): Promise<Omit<LLMResponse, 'provider' | 'usedFallback' | 'fallbackProvider'>> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body:   JSON.stringify({ ...body, stream: true }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`[ollama] HTTP ${res.status}: ${text}`);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('[ollama] No response body for streaming');

    const decoder = new TextDecoder();
    const textParts: string[] = [];
    let finishReason = 'end_turn';
    let promptTokens = 0;
    let completionTokens = 0;
    let modelId = model;

    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        const payload = trimmed.slice(6);
        if (payload === '[DONE]') continue;

        try {
          const chunk = JSON.parse(payload) as {
            model?: string;
            choices?: Array<{ delta?: { content?: string }; finish_reason?: string }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };

          modelId = chunk.model ?? modelId;
          const choice = chunk.choices?.[0];
          if (choice?.delta?.content) textParts.push(choice.delta.content);
          if (choice?.finish_reason)  finishReason = choice.finish_reason;
          if (chunk.usage) {
            promptTokens     = chunk.usage.prompt_tokens     ?? promptTokens;
            completionTokens = chunk.usage.completion_tokens ?? completionTokens;
          }
        } catch {
          // Skip malformed SSE lines
        }
      }
    }

    return {
      text:      textParts.join(''),
      model:     modelId,
      usage: {
        inputTokens:  promptTokens  || null,
        outputTokens: completionTokens || null,
      },
      stopReason: finishReason,
      latencyMs:  Date.now() - start,
    };
  }
}
