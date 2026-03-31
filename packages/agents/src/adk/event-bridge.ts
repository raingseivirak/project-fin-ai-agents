// ─────────────────────────────────────────────────────────────────────────────
// EventBridge — bridges ADK Runner events → existing EventBus → Redis
//
// Subscribes to ADK events and forwards relevant ones to the existing
// EventBus so the dashboard continues working without changes.
// ─────────────────────────────────────────────────────────────────────────────

import type { Event } from '@google/adk';
import { stringifyContent } from '@google/adk';
import { EventBus } from '../shared/event-bus.js';
import type { AgentName } from '@finai/shared-types';

const bus = EventBus.getInstance();

/**
 * Process an ADK event and forward it to the existing EventBus.
 * Called by the runner after each event is yielded.
 */
export function bridgeAdkEvent(event: Event): void {
  // Only bridge events that have content (skip empty/internal events)
  if (!event.content?.parts?.length) return;

  const author = (event.author ?? 'system') as AgentName | 'system';
  const text = stringifyContent(event);

  // Determine event type based on content/author
  const eventType = inferEventType(event, author);
  if (!eventType) return;

  void bus.emit(
    eventType as any,
    {
      author,
      text: text.slice(0, 1000),
      timestamp: new Date(event.timestamp).toISOString(),
      invocationId: event.invocationId,
      eventId: event.id,
    },
    { emitter: author },
  );
}

/**
 * Bridge all events from an async generator, yielding them through.
 */
export async function* bridgeEventStream(
  events: AsyncGenerator<Event, void, void>,
): AsyncGenerator<Event, void, void> {
  for await (const event of events) {
    bridgeAdkEvent(event);
    yield event;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function inferEventType(
  event: Event,
  author: string,
): string | null {
  // Check for function calls in the event
  const parts = event.content?.parts ?? [];
  for (const part of parts) {
    if (part.functionCall) {
      return 'AGENT_TOOL_CALL';
    }
    if (part.functionResponse) {
      return 'AGENT_TOOL_RESULT';
    }
  }

  // Check for final response
  if (event.turnComplete) {
    return 'AGENT_RESPONSE';
  }

  // Map known agent authors to event types
  const authorEventMap: Record<string, string> = {
    'morning_briefing': 'GAMEPLAN_CREATED',
    'goal_proposer': 'GOAL_PROPOSED',
    'macro_analyst': 'MARKET_PHASE_CHANGED',
    'technical_analyst': 'SIGNAL_GENERATED',
    'signal_aggregator': 'SIGNAL_CONFIRMED',
    'position_sizer': 'RISK_APPROVED',
    'execution': 'ORDER_PLACED',
    'trade_evaluator': 'TRADE_EVALUATED',
  };

  // Normalize author name (ADK uses underscores, EventBus uses dashes)
  const normalized = author.replace(/-/g, '_');
  return authorEventMap[normalized] ?? 'AGENT_RESPONSE';
}
