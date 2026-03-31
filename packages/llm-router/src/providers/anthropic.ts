import Anthropic from '@anthropic-ai/sdk';
import type { ILLMProvider, LLMMessage, LLMResponse } from '../types.js';

export class AnthropicProvider implements ILLMProvider {
  readonly name = 'anthropic' as const;

  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async isAvailable(): Promise<boolean> {
    try {
      // Lightweight check — list models doesn't burn tokens
      await this.client.models.list({ limit: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async call(
    model:    string,
    messages: LLMMessage[],
    options:  { maxTokens: number; temperature: number; timeoutMs: number }
  ): Promise<Omit<LLMResponse, 'provider' | 'usedFallback' | 'fallbackProvider'>> {
    const start = Date.now();

    // Extract system message if present (Anthropic uses a separate field)
    const systemMsg = messages.find(m => m.role === 'system');
    const chatMessages = messages
      .filter(m => m.role !== 'system')
      .map(m => ({
        role:    m.role as 'user' | 'assistant',
        content: m.content,
      }));

    const response = await this.client.messages.create(
      {
        model,
        max_tokens:  options.maxTokens,
        temperature: options.temperature,
        system:      systemMsg?.content,
        messages:    chatMessages,
      },
      { timeout: options.timeoutMs }
    );

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as { type: 'text'; text: string }).text)
      .join('');

    return {
      text,
      model,
      usage: {
        inputTokens:  response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
      stopReason: response.stop_reason ?? null,
      latencyMs:  Date.now() - start,
    };
  }
}
