/**
 * Mock EventBus for agent tests.
 *
 * Captures all emitted events for assertions instead of hitting Redis.
 */

import { vi } from 'vitest';

export interface CapturedEvent {
  type: string;
  data: unknown;
  timestamp: Date;
}

export function createMockEventBus() {
  const captured: CapturedEvent[] = [];

  const instance = {
    emit: vi.fn().mockImplementation((type: string, data: unknown) => {
      captured.push({ type, data, timestamp: new Date() });
    }),
    on:    vi.fn(),
    off:   vi.fn(),
    once:  vi.fn(),
  };

  return {
    getInstance: vi.fn().mockReturnValue(instance),
    reset:       vi.fn(),
    instance,
    captured,
  };
}

export type MockEventBus = ReturnType<typeof createMockEventBus>;
