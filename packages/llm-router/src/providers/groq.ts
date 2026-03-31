import Groq from 'groq-sdk';
import type { ILLMProvider, LLMMessage, LLMResponse } from '../types.js';

export class GroqProvider implements ILLMProvider {
  readonly name = 'groq' as const;

  private client: Groq;

  constructor(apiKey: string) {
    this.client = new Groq({ apiKey });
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

    // Groq accepts system messages inline
    const groqMessages = messages.map(m => ({
      role:    m.role as 'system' | 'user' | 'assistant',
      content: m.content,
    }));

    const response = await this.client.chat.completions.create({
      model,
      max_tokens:  options.maxTokens,
      temperature: options.temperature,
      messages:    groqMessages,
    });

    const choice = response.choices[0];
    if (!choice) throw new Error('[groq] Empty response — no choices returned');

    return {
      text:  choice.message.content ?? '',
      model,
      usage: {
        inputTokens:  response.usage?.prompt_tokens     ?? null,
        outputTokens: response.usage?.completion_tokens ?? null,
      },
      stopReason: choice.finish_reason ?? null,
      latencyMs:  Date.now() - start,
    };
  }
}
