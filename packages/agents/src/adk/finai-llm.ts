// ─────────────────────────────────────────────────────────────────────────────
// FinAILlm — ADK BaseLlm adapter that routes through the existing LLMRouter
//
// Model string format: "finai/<taskType>" e.g. "finai/strategic_reasoning"
// Converts ADK Content[] ↔ LLMMessage[] and parses tool calls from text.
// ─────────────────────────────────────────────────────────────────────────────

import { BaseLlm, LLMRegistry } from '@google/adk';
import type { LlmRequest, LlmResponse, BaseLlmConnection } from '@google/adk';
import type { Content, Part, FunctionCall } from '@google/genai';
import { LLMRouter } from '@finai/llm-router';
import type { LLMMessage, TaskType } from '@finai/llm-router';

// Matches both closed tags and unclosed (model forgets the closing tag)
const TOOL_CALL_REGEX = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;

export class FinAILlm extends BaseLlm {
  static override readonly supportedModels: Array<string | RegExp> = [/^finai\/.+/];

  constructor({ model }: { model: string }) {
    super({ model });
  }

  override async *generateContentAsync(
    llmRequest: LlmRequest,
    _stream?: boolean,
  ): AsyncGenerator<LlmResponse, void> {
    const router = LLMRouter.getInstance();

    // ── Extract task type from model name ──
    const taskType = this.model.replace('finai/', '') as TaskType;

    // ── Extract system instruction ──
    let systemText = '';
    const sysInstr = llmRequest.config?.systemInstruction;
    if (sysInstr) {
      if (typeof sysInstr === 'string') {
        systemText = sysInstr;
      } else {
        // Content object
        const c = sysInstr as Content;
        systemText = (c.parts ?? [])
          .map((p: Part) => p.text ?? '')
          .filter(Boolean)
          .join('\n');
      }
    }

    // ── Build tool descriptions if tools are available ──
    const toolNames = Object.keys(llmRequest.toolsDict ?? {});
    let toolInstructions = '';
    if (toolNames.length > 0) {
      const toolDescriptions: string[] = [];
      for (const [name, tool] of Object.entries(llmRequest.toolsDict)) {
        try {
          const decl = (tool as any)._getDeclaration?.();
          if (decl) {
            const params = decl.parameters
              ? JSON.stringify(normalizeSchemaTypes(decl.parameters), null, 2)
              : '{}';
            toolDescriptions.push(
              `- ${name}: ${decl.description ?? 'No description'}\n  Parameters: ${params}`,
            );
          } else {
            toolDescriptions.push(`- ${name}`);
          }
        } catch {
          toolDescriptions.push(`- ${name}`);
        }
      }

      toolInstructions = `

## Available Tools — IMPORTANT
You MUST call tools using <tool_call> XML tags. Do NOT describe what you would do — actually call the tool.

CORRECT (do this):
<tool_call>{"name": "tool_name", "arguments": {"key": "value"}}</tool_call>

WRONG (never do this):
"I will begin by loading..." or "Let's proceed with..."

Tools:
${toolDescriptions.join('\n')}

Always call at least one tool per turn. If you have no data to act on, call a loading/discovery tool first.`;
    }

    // ── Convert ADK Content[] → LLMMessage[] ──
    const messages: LLMMessage[] = [];

    if (systemText || toolInstructions) {
      messages.push({
        role: 'system',
        content: systemText + toolInstructions,
      });
    }

    for (const content of llmRequest.contents ?? []) {
      const role = content.role === 'model' ? 'assistant' : 'user';
      const textParts: string[] = [];

      for (const part of content.parts ?? []) {
        if (part.text) {
          textParts.push(part.text);
        } else if (part.functionCall) {
          textParts.push(
            `<tool_call>${JSON.stringify({ name: part.functionCall.name, arguments: part.functionCall.args })}</tool_call>`,
          );
        } else if (part.functionResponse) {
          textParts.push(
            `[Tool Result] ${part.functionResponse.name} returned:\n${JSON.stringify(part.functionResponse.response)}\n\nProceed with your next step. Use <tool_call> tags.`,
          );
        }
      }

      if (textParts.length > 0) {
        messages.push({ role, content: textParts.join('\n') });
      }
    }

    // ── Call LLMRouter ──
    const response = await router.call({
      caller: 'finai-llm',
      taskType,
      messages,
      maxTokens: (llmRequest.config as any)?.maxOutputTokens ?? 1200,
      temperature: (llmRequest.config as any)?.temperature,
    });

    // ── Parse response for tool calls ──
    const parts: Part[] = [];
    const functionCalls: FunctionCall[] = [];

    let textContent = response.text;
    let match: RegExpExecArray | null;
    const regex = new RegExp(TOOL_CALL_REGEX.source, 'g');

    while ((match = regex.exec(response.text)) !== null) {
      try {
        const parsed = JSON.parse(match[1]!);
        functionCalls.push({
          name: parsed.name,
          args: parsed.arguments ?? {},
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
      } catch {
        // Skip malformed tool calls
      }
    }

    // Remove tool call tags from text
    textContent = textContent.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '').trim();

    if (textContent) {
      parts.push({ text: textContent });
    }

    for (const fc of functionCalls) {
      parts.push({ functionCall: fc });
    }

    // If no parts at all, add empty text
    if (parts.length === 0) {
      parts.push({ text: '' });
    }

    const llmResponse: LlmResponse = {
      content: {
        role: 'model',
        parts,
      },
      turnComplete: functionCalls.length === 0,
      customMetadata: {
        taskType,
        provider: response.provider,
        model: response.model,
        latencyMs: response.latencyMs,
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
      },
    };

    yield llmResponse;
  }

  override async connect(_llmRequest: LlmRequest): Promise<BaseLlmConnection> {
    throw new Error(
      'FinAILlm does not support live/streaming connections. Use generateContentAsync instead.',
    );
  }
}

/**
 * ADK's _getDeclaration() returns Gemini-style UPPERCASE types ("STRING", "NUMBER").
 * OpenAI models expect standard JSON Schema lowercase types ("string", "number").
 */
function normalizeSchemaTypes(schema: unknown): unknown {
  if (schema === null || schema === undefined) return schema;
  if (Array.isArray(schema)) return schema.map(normalizeSchemaTypes);
  if (typeof schema !== 'object') return schema;

  const obj = schema as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (key === 'type' && typeof value === 'string') {
      result[key] = value.toLowerCase();
    } else {
      result[key] = normalizeSchemaTypes(value);
    }
  }

  return result;
}

// Register with ADK's LLM registry
LLMRegistry.register(FinAILlm);
