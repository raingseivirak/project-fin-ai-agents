// ─────────────────────────────────────────────────────────────────────────────
// ADK Observability Callbacks
//
// beforeAgentCallback: Log agent start
// afterAgentCallback:  Log agent completion
// afterModelCallback:  Log LLM calls to DB
// afterToolCallback:   Log tool executions
// ─────────────────────────────────────────────────────────────────────────────

import type { Context } from '@google/adk';
import type { Content } from '@google/genai';
import type { LlmRequest, LlmResponse, BaseTool } from '@google/adk';
import { db } from '@finai/database';
import { Redis } from 'ioredis';
import { REDIS_CHANNELS } from '@finai/shared-types';

const redisPub = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
redisPub.on('error', () => {});

// Cycle tracking — set by the runner at the start of each cycle
let _currentCycleId: string | null = null;

export function setCurrentCycleId(id: string | null): void {
  _currentCycleId = id;
}

export function getCurrentCycleId(): string | null {
  return _currentCycleId;
}

const AGENT_COLORS: Record<string, string> = {
  overnight_intelligence: '\x1b[32m',
  morning_briefing: '\x1b[36m',
  goal_proposer: '\x1b[34m',
  risk_budget_manager: '\x1b[33m',
  macro_analyst: '\x1b[35m',
  sector_rotation: '\x1b[95m',
  fx_monitor: '\x1b[96m',
  fundamental_analyst: '\x1b[32m',
  news_analyst: '\x1b[92m',
  social_intelligence: '\x1b[94m',
  earnings_tracker: '\x1b[93m',
  technical_analyst: '\x1b[91m',
  multi_timeframe: '\x1b[31m',
  signal_aggregator: '\x1b[97m',
  position_sizer: '\x1b[33m',
  portfolio_risk: '\x1b[91m',
  correlation_guard: '\x1b[35m',
  execution: '\x1b[92m',
  order_router: '\x1b[32m',
  slippage_monitor: '\x1b[93m',
  price_watcher: '\x1b[96m',
  watchlist_monitor: '\x1b[94m',
  trailing_stop: '\x1b[91m',
  thesis_validator: '\x1b[95m',
  bad_day_protocol: '\x1b[31m',
  circuit_breaker: '\x1b[97m',
  trade_evaluator: '\x1b[36m',
  pattern_learner: '\x1b[34m',
  lesson_synthesizer: '\x1b[92m',
};

const RESET = '\x1b[0m';

function logAgent(
  agentName: string,
  level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR',
  message: string,
  meta?: Record<string, unknown>,
): void {
  const color = AGENT_COLORS[agentName] ?? '\x1b[37m';
  const ts = new Date().toISOString().slice(11, 23);
  const metaStr = meta ? ` ${JSON.stringify(meta)}` : '';
  const logFn =
    level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
  logFn(`${ts} ${color}[${agentName}]${RESET} ${message}${metaStr}`);

  void db.agentLog
    .create({
      data: {
        agentName,
        level,
        message,
        metadata: meta as object | undefined,
        cycleId:  _currentCycleId,
      },
    })
    .then((record) => {
      void redisPub.publish(
        REDIS_CHANNELS.AGENT_LOG,
        JSON.stringify({
          id:        record.id,
          agentName: record.agentName,
          level:     record.level,
          message:   record.message,
          goalId:    null,
          createdAt: record.createdAt.toISOString(),
        }),
      );
    })
    .catch(() => {});
}

// ── Before Agent Callback ───────────────────────────────────────────────────
// Signature: (context: Context) => Promise<Content | undefined>

export async function beforeAgentCallback(
  context: Context,
): Promise<Content | undefined> {
  const agentName = context.agentName ?? 'unknown';
  logAgent(agentName, 'INFO', 'Agent starting');
  return undefined;
}

// ── After Agent Callback ────────────────────────────────────────────────────
// Signature: (context: Context) => Promise<Content | undefined>

export async function afterAgentCallback(
  context: Context,
): Promise<Content | undefined> {
  const agentName = context.agentName ?? 'unknown';
  logAgent(agentName, 'INFO', 'Agent completed');
  return undefined;
}

// ── Before Model Callback ────────────────────────────────────────────────────
// Saves the full LLM request (prompt) to DB before calling the model

export async function beforeModelCallback(params: {
  context: Context;
  request: LlmRequest;
}): Promise<LlmResponse | undefined> {
  const agentName = params.context.agentName ?? 'unknown';

  // Extract prompt text from request contents
  const promptParts: string[] = [];
  for (const content of params.request.contents ?? []) {
    for (const part of content.parts ?? []) {
      if (part.text) promptParts.push(`[${content.role ?? 'unknown'}] ${part.text}`);
      if (part.functionCall) promptParts.push(`[tool_call] ${part.functionCall.name}(${JSON.stringify(part.functionCall.args)})`);
      if (part.functionResponse) promptParts.push(`[tool_result] ${part.functionResponse.name}: ${(JSON.stringify(part.functionResponse.response) ?? '').slice(0, 500)}`);
    }
  }

  // Also capture system instruction
  const sysInstruction = params.request.config?.systemInstruction;
  let systemText = '';
  if (typeof sysInstruction === 'string') {
    systemText = sysInstruction;
  } else if (sysInstruction && 'parts' in sysInstruction) {
    systemText = (sysInstruction as any).parts?.map((p: any) => p.text ?? '').join('\n') ?? '';
  }

  void db.eventLog.create({
    data: {
      type:    'LLM_REQUEST',
      emitter: agentName,
      cycleId: _currentCycleId,
      payload: {
        systemPrompt: systemText.slice(0, 2000),
        messages:     promptParts.slice(-20),
        tools:        Object.keys(params.request.toolsDict ?? {}),
      },
    },
  }).catch(() => {});

  return undefined;
}

// ── After Model Callback ────────────────────────────────────────────────────
// Saves the full LLM response to DB

export async function afterModelCallback(params: {
  context: Context;
  response: LlmResponse;
}): Promise<LlmResponse | undefined> {
  const agentName = params.context.agentName ?? 'unknown';
  const meta = params.response.customMetadata ?? {};

  // Extract response text and tool calls
  const responseParts: string[] = [];
  const toolCalls: Array<{ name: string; args: unknown }> = [];
  for (const part of params.response.content?.parts ?? []) {
    if (part.text) responseParts.push(part.text);
    if (part.functionCall) {
      toolCalls.push({ name: part.functionCall.name ?? 'unknown', args: part.functionCall.args });
    }
  }

  logAgent(agentName, 'DEBUG', 'LLM call completed', {
    provider: meta['provider'],
    model: meta['model'],
    latencyMs: meta['latencyMs'],
    inputTokens: meta['inputTokens'],
    outputTokens: meta['outputTokens'],
  });

  void db.eventLog.create({
    data: {
      type:    'LLM_RESPONSE',
      emitter: agentName,
      cycleId: _currentCycleId,
      payload: {
        provider:     String(meta['provider'] ?? 'unknown'),
        model:        String(meta['model'] ?? 'unknown'),
        latencyMs:    Number(meta['latencyMs'] ?? 0),
        inputTokens:  Number(meta['inputTokens'] ?? 0),
        outputTokens: Number(meta['outputTokens'] ?? 0),
        responseText: responseParts.join('\n').slice(0, 5000),
        toolCalls:    toolCalls.map(tc => ({ name: tc.name, args: JSON.parse(JSON.stringify(tc.args ?? {})) })),
        stopReason:   String(params.response.finishReason ?? 'unknown'),
      },
    },
  }).catch(() => {});

  void db.llmCallLog.create({
    data: {
      caller:       agentName,
      taskType:     (meta['taskType'] as string) ?? 'general',
      provider:     (meta['provider'] as string) ?? 'unknown',
      model:        (meta['model'] as string) ?? 'unknown',
      inputTokens:  (meta['inputTokens'] as number) ?? 0,
      outputTokens: (meta['outputTokens'] as number) ?? 0,
      latencyMs:    (meta['latencyMs'] as number) ?? 0,
      usedFallback: (meta['usedFallback'] as boolean) ?? false,
      cycleId:      _currentCycleId,
    },
  }).catch(() => {});

  return undefined;
}

// ── Before Tool Callback ─────────────────────────────────────────────────────
// Saves tool call request to DB

export async function beforeToolCallback(params: {
  tool: BaseTool;
  args: Record<string, unknown>;
  context: Context;
}): Promise<Record<string, unknown> | undefined> {
  const agentName = params.context.agentName ?? 'unknown';
  const toolName = params.tool.name ?? 'unknown';

  void db.eventLog.create({
    data: {
      type:    'TOOL_CALL',
      emitter: agentName,
      cycleId: _currentCycleId,
      payload: {
        tool: toolName,
        args: JSON.parse(JSON.stringify(params.args)).slice?.(0, 2000) ?? params.args,
      },
    },
  }).catch(() => {});

  return undefined;
}

// ── After Tool Callback ─────────────────────────────────────────────────────
// Saves tool result to DB

export async function afterToolCallback(params: {
  tool: BaseTool;
  args: Record<string, unknown>;
  context: Context;
  response: Record<string, unknown>;
}): Promise<Record<string, unknown> | undefined> {
  const agentName = params.context.agentName ?? 'unknown';
  const toolName = params.tool.name ?? 'unknown';

  logAgent(agentName, 'DEBUG', `Tool executed: ${toolName}`, {
    resultPreview: JSON.stringify(params.response)?.slice(0, 200),
  });

  void db.eventLog.create({
    data: {
      type:    'TOOL_RESULT',
      emitter: agentName,
      cycleId: _currentCycleId,
      payload: {
        tool:   toolName,
        result: (JSON.stringify(params.response) ?? '').slice(0, 5000),
      },
    },
  }).catch(() => {});

  return undefined;
}
