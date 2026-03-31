/**
 * Shared helpers for real-LLM integration tests.
 *
 * Extracts system instructions and tool schemas from ACTUAL production agent
 * code so tests stay in sync with prod rather than using hardcoded copies.
 */

import type { LlmAgent } from '@google/adk';

const TOOL_CALL_REGEX = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;

/**
 * Extract the system instruction and tool descriptions from a real LlmAgent
 * instance, matching what FinAILlm builds in production.
 */
export function extractAgentConfig(agent: LlmAgent): {
  instruction: string;
  model: string;
  toolNames: string[];
} {
  const instruction = typeof agent.instruction === 'string'
    ? agent.instruction
    : '';

  const model = typeof agent.model === 'string' ? agent.model : 'finai/strategic_reasoning';

  const toolNames = (agent.tools ?? [])
    .map((t: any) => {
      try { return t._getDeclaration?.()?.name ?? t.name; } catch { return null; }
    })
    .filter(Boolean) as string[];

  return { instruction, model, toolNames };
}

/**
 * Build a full system prompt from a real LlmAgent — includes the agent's own
 * instruction plus tool descriptions in the same format FinAILlm uses in prod.
 *
 * Only includes the specific tools listed in `toolFilter` (output tools the
 * LLM should call). Loading/data tools are excluded since we provide the
 * data directly in the user message.
 */
export function buildSystemPrompt(agent: LlmAgent, toolFilter: string[]): string {
  const { instruction } = extractAgentConfig(agent);
  const { descriptions, examples } = buildToolDescriptionsAndExamples(agent, toolFilter);

  // Strip "Steps:" blocks that reference loading tools — data is provided directly.
  // Keep the rest of the production instruction (domain knowledge, scoring criteria, etc.)
  const cleanedInstruction = instruction
    .replace(/Steps:\s*\n([\s\S]*?)(?=\n[A-Z]|\n\n[A-Z]|$)/m, (_, stepsBlock: string) => {
      // Keep lines that don't reference loading/gathering tools
      const keptLines = stepsBlock
        .split('\n')
        .filter(line => !/^\s*\d+\.\s*(?:Call|First,?\s*call)\s+(?:load|gather|fetch|get_market)/i.test(line))
        .join('\n')
        .trim();
      return keptLines ? `${keptLines}\n` : '';
    })
    .trim();

  return `${cleanedInstruction}

The data has already been loaded and is provided in the user message.
You MUST respond by calling the tool below using <tool_call> XML tags.
Do NOT write a text-only analysis — you MUST output a <tool_call>.

${examples}

Tools:
${descriptions}

Call the tool when your analysis warrants it.`;
}

/**
 * Build tool descriptions and concrete format examples from a real agent's
 * FunctionTool instances, filtered to only include the specified tool names.
 */
function buildToolDescriptionsAndExamples(
  agent: LlmAgent,
  toolFilter: string[],
): { descriptions: string; examples: string } {
  const descLines: string[] = [];
  const exampleLines: string[] = [];
  const filterSet = new Set(toolFilter);

  for (const tool of agent.tools ?? []) {
    try {
      const decl = (tool as any)._getDeclaration?.();
      if (!decl || !filterSet.has(decl.name)) continue;

      const normalizedParams = normalizeSchema(decl.parameters);
      const params = normalizedParams
        ? JSON.stringify(normalizedParams, null, 2)
        : '{}';
      descLines.push(
        `- ${decl.name}: ${decl.description ?? 'No description'}\n  Parameters: ${params}`,
      );

      const exampleArgs = buildExampleArgs(normalizedParams);
      exampleLines.push(
        `CORRECT format (you MUST use this exact XML format):\n<tool_call>{"name":"${decl.name}","arguments":${JSON.stringify(exampleArgs)}}</tool_call>`,
      );
    } catch { /* skip */ }
  }

  return {
    descriptions: descLines.join('\n'),
    examples: exampleLines.join('\n\n'),
  };
}

/**
 * Normalize ADK/Gemini-format schema types (UPPERCASE) to standard JSON Schema
 * (lowercase) so OpenAI models interpret them correctly.
 */
function normalizeSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const result: any = Array.isArray(schema) ? [] : {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') {
      result[key] = value.toLowerCase();
    } else if (typeof value === 'object' && value !== null) {
      result[key] = normalizeSchema(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Build minimal example arguments from a JSON schema for format demonstration.
 */
function buildExampleArgs(schema: any): Record<string, any> {
  if (!schema?.properties) return {};
  const args: Record<string, any> = {};
  for (const [key, prop] of Object.entries<any>(schema.properties)) {
    if (prop.enum) args[key] = prop.enum[0];
    else if (prop.type === 'string') args[key] = '...';
    else if (prop.type === 'number') args[key] = 0;
    else if (prop.type === 'array') args[key] = [];
    else if (prop.type === 'object') args[key] = {};
    else args[key] = '...';
  }
  return args;
}

/**
 * Call FinAILlm with a system instruction and user message, returning the
 * full text response with any functionCall parts re-serialized as <tool_call> XML.
 */
export async function callAgentLlm(
  systemInstruction: string,
  userMessage: string,
  taskType: string,
  maxTokens = 1500,
): Promise<string> {
  const { FinAILlm } = await import('../../adk/finai-llm.js');
  const llm = new FinAILlm({ model: `finai/${taskType}` });

  let fullText = '';
  for await (const resp of llm.generateContentAsync({
    contents: [{ role: 'user', parts: [{ text: userMessage }] }],
    config: { systemInstruction, maxOutputTokens: maxTokens, temperature: 0.3 } as any,
  })) {
    for (const p of resp.content?.parts ?? []) {
      if (p.text) fullText += p.text;
      if (p.functionCall) {
        fullText += `<tool_call>${JSON.stringify({
          name: p.functionCall.name,
          arguments: p.functionCall.args,
        })}</tool_call>`;
      }
    }
  }
  return fullText;
}

/**
 * Parse <tool_call> XML tags from LLM response text into structured objects.
 */
export function parseToolCalls(text: string): Array<{ name: string; arguments: any }> {
  const calls: Array<{ name: string; arguments: any }> = [];
  let match: RegExpExecArray | null;
  const regex = new RegExp(TOOL_CALL_REGEX.source, 'g');
  while ((match = regex.exec(text)) !== null) {
    try { calls.push(JSON.parse(match[1]!)); } catch { /* skip */ }
  }
  return calls;
}

/**
 * Extract the task type from a model string like "finai/strategic_reasoning".
 */
export function getTaskType(agent: LlmAgent): string {
  const model = typeof agent.model === 'string' ? agent.model : '';
  return model.replace('finai/', '');
}
