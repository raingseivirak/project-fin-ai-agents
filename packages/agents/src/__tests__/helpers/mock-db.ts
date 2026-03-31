/**
 * Mock Prisma DB client for agent tests.
 *
 * Returns empty arrays / null by default. Tests override specific methods
 * with vi.fn().mockResolvedValue() for their scenarios.
 */

import { vi } from 'vitest';

function createMockModel() {
  return {
    findMany:      vi.fn().mockResolvedValue([]),
    findFirst:     vi.fn().mockResolvedValue(null),
    findUnique:    vi.fn().mockResolvedValue(null),
    create:        vi.fn().mockImplementation((args: { data: unknown }) => Promise.resolve({ id: 'mock-id', ...args.data as Record<string, unknown> })),
    createMany:    vi.fn().mockResolvedValue({ count: 0 }),
    update:        vi.fn().mockImplementation((args: { data: unknown }) => Promise.resolve(args.data)),
    updateMany:    vi.fn().mockResolvedValue({ count: 0 }),
    upsert:        vi.fn().mockImplementation((args: { create: unknown }) => Promise.resolve(args.create)),
    delete:        vi.fn().mockResolvedValue(null),
    deleteMany:    vi.fn().mockResolvedValue({ count: 0 }),
    count:         vi.fn().mockResolvedValue(0),
    aggregate:     vi.fn().mockResolvedValue({}),
    groupBy:       vi.fn().mockResolvedValue([]),
  };
}

export function createMockDb() {
  return {
    watchlistEntry:    createMockModel(),
    symbolRegistry:    createMockModel(),
    dailyGameplan:     createMockModel(),
    tradingGoal:       createMockModel(),
    trade:             createMockModel(),
    portfolioSnapshot: createMockModel(),
    agentLog:          createMockModel(),
    eventLog:          createMockModel(),
    llmCallLog:        createMockModel(),
    pendingAction:     createMockModel(),
    signal:            createMockModel(),
    signalRecord:      createMockModel(),
    alertRecord:       createMockModel(),
    tradeEvaluation:   createMockModel(),
    learnedLesson:     createMockModel(),
    lesson:            createMockModel(),
    priceBar:          createMockModel(),
    $transaction:      vi.fn().mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(createMockDb())),
    $queryRaw:         vi.fn().mockResolvedValue([]),
    $executeRaw:       vi.fn().mockResolvedValue(0),
  };
}

export type MockDb = ReturnType<typeof createMockDb>;
