import OpenAI from 'openai';
import type { ILLMProvider, LLMMessage, LLMResponse } from '../types.js';

export class OpenAIProvider implements ILLMProvider {
  readonly name = 'openai' as const;

  private client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey });
  }

  async isAvailable(): Promise<boolean> {
    try {
      await this.client.models.list();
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

    const response = await this.client.chat.completions.create({
      model,
      max_tokens:  options.maxTokens,
      temperature: options.temperature,
      messages:    messages.map(m => ({ role: m.role, content: m.content })),
    }, { timeout: options.timeoutMs });

    const text = response.choices[0]?.message.content ?? '';

    return {
      text,
      model: response.model ?? model,
      usage: {
        inputTokens:  response.usage?.prompt_tokens     ?? null,
        outputTokens: response.usage?.completion_tokens  ?? null,
      },
      stopReason: response.choices[0]?.finish_reason ?? 'stop',
      latencyMs:  Date.now() - start,
    };
  }
}
