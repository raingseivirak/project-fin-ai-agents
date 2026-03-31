-- CreateEnum
CREATE TYPE "GoalStatus" AS ENUM ('PROPOSED', 'APPROVED', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "TradeStatus" AS ENUM ('OPEN', 'CLOSED', 'PARTIAL');

-- CreateEnum
CREATE TYPE "OrderSide" AS ENUM ('BUY', 'SELL');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PARTIAL', 'FILLED', 'CANCELLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PendingActionStatus" AS ENUM ('PENDING_USER', 'AUTO_APPROVED', 'USER_APPROVED', 'USER_REJECTED', 'EXPIRED', 'EXECUTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('NEW_ENTRY', 'SCANNER_ENTRY', 'ROUTINE_EXIT', 'TARGET_HIT', 'STOP_HIT', 'TRAILING_STOP_HIT', 'THESIS_INVALIDATED', 'EARNINGS_REDUCTION', 'OVERNIGHT_REDUCTION', 'POSITION_SIZE_ADJUST', 'GOAL_APPROVE');

-- CreateEnum
CREATE TYPE "AlertSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AgentStatus" AS ENUM ('IDLE', 'RUNNING', 'WAITING', 'ERROR', 'DISABLED');

-- CreateEnum
CREATE TYPE "SignalDirection" AS ENUM ('LONG', 'SHORT', 'NEUTRAL');

-- CreateTable
CREATE TABLE "symbol_registry" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "exchange" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "sector" TEXT,
    "industry" TEXT,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "orderbookId" INTEGER,
    "isin" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "symbol_registry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trading_goals" (
    "id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "thesis" TEXT NOT NULL,
    "targetSymbols" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "horizon" TEXT NOT NULL,
    "status" "GoalStatus" NOT NULL DEFAULT 'PROPOSED',
    "riskParams" JSONB NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "pnl" DECIMAL(12,2),
    "pnlPct" DECIMAL(8,4),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trading_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_gameplans" (
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "marketBias" TEXT NOT NULL,
    "vixLevel" DECIMAL(6,2) NOT NULL,
    "riskTolerance" TEXT NOT NULL,
    "maxNewPositions" INTEGER NOT NULL,
    "sectorFocus" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "avoidSectors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "keyLevels" JSONB NOT NULL DEFAULT '{}',
    "watchlistJson" JSONB NOT NULL DEFAULT '[]',
    "activeGoalIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT NOT NULL DEFAULT '',
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "daily_gameplans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "watchlist_entries" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "exchange" TEXT NOT NULL,
    "thesis" TEXT NOT NULL,
    "entryTrigger" TEXT NOT NULL,
    "entryPrice" DECIMAL(12,4),
    "stopPrice" DECIMAL(12,4),
    "targetPrice" DECIMAL(12,4),
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "goalId" TEXT,

    CONSTRAINT "watchlist_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trades" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "goalId" TEXT,
    "status" "TradeStatus" NOT NULL DEFAULT 'OPEN',
    "side" "OrderSide" NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL,
    "avgEntryPrice" DECIMAL(12,4) NOT NULL,
    "avgExitPrice" DECIMAL(12,4),
    "realisedPnl" DECIMAL(12,2),
    "realisedPct" DECIMAL(8,4),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "entryTranches" JSONB NOT NULL DEFAULT '[]',
    "exitTranches" JSONB NOT NULL DEFAULT '[]',
    "compositePnl" DECIMAL(12,2),
    "stopPrice" DECIMAL(12,4),
    "targetPrice" DECIMAL(12,4),
    "trailingStopPct" DECIMAL(6,2),
    "thesis" TEXT,
    "exitPlan" JSONB,
    "openedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "maxDrawdownPct" DECIMAL(6,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT,
    "symbol" TEXT NOT NULL,
    "side" "OrderSide" NOT NULL,
    "type" "OrderType" NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL,
    "filledQty" DECIMAL(12,4),
    "limitPrice" DECIMAL(12,4),
    "stopPrice" DECIMAL(12,4),
    "fillPrice" DECIMAL(12,4),
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "brokerOrderId" TEXT,
    "clientRef" TEXT,
    "goalId" TEXT,
    "error" TEXT,
    "filledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_evaluations" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "researchQuality" DECIMAL(4,1) NOT NULL,
    "signalQuality" DECIMAL(4,1) NOT NULL,
    "riskDiscipline" DECIMAL(4,1) NOT NULL,
    "executionQuality" DECIMAL(4,1) NOT NULL,
    "overallScore" DECIMAL(4,1) NOT NULL,
    "lessons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_evaluations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_actions" (
    "id" TEXT NOT NULL,
    "actionType" "ActionType" NOT NULL,
    "status" "PendingActionStatus" NOT NULL DEFAULT 'PENDING_USER',
    "description" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "proposedBy" TEXT NOT NULL,
    "symbol" TEXT,
    "payload" JSONB NOT NULL,
    "autoExecuteWindowMs" INTEGER NOT NULL DEFAULT 60000,
    "scheduledFor" TIMESTAMP(3),
    "autoExecuteAt" TIMESTAMP(3),
    "origin" TEXT NOT NULL DEFAULT 'agent',
    "batchId" UUID,
    "goalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "pending_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portfolio_snapshots" (
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "totalValue" DECIMAL(14,2) NOT NULL,
    "cashBalance" DECIMAL(14,2) NOT NULL,
    "investedValue" DECIMAL(14,2) NOT NULL,
    "dailyPnl" DECIMAL(12,2) NOT NULL,
    "dailyPnlPct" DECIMAL(8,4) NOT NULL,
    "totalPnl" DECIMAL(12,2) NOT NULL,
    "drawdownPct" DECIMAL(6,2) NOT NULL,
    "peakValue" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "positionsJson" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "portfolio_snapshots_pkey" PRIMARY KEY ("timestamp")
);

-- CreateTable
CREATE TABLE "price_bars" (
    "symbol" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "timeframe" TEXT NOT NULL,
    "open" DECIMAL(12,4) NOT NULL,
    "high" DECIMAL(12,4) NOT NULL,
    "low" DECIMAL(12,4) NOT NULL,
    "close" DECIMAL(12,4) NOT NULL,
    "volume" BIGINT NOT NULL,

    CONSTRAINT "price_bars_pkey" PRIMARY KEY ("symbol","timestamp","timeframe")
);

-- CreateTable
CREATE TABLE "signal_records" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" "SignalDirection" NOT NULL,
    "confidence" DECIMAL(4,2) NOT NULL,
    "timeframe" TEXT NOT NULL,
    "entryPrice" DECIMAL(12,4),
    "stopPrice" DECIMAL(12,4),
    "targetPrice" DECIMAL(12,4),
    "rationale" TEXT NOT NULL,
    "technicalDetails" TEXT NOT NULL,
    "indicators" JSONB NOT NULL DEFAULT '{}',
    "goalId" TEXT,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "actedOn" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "signal_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_log" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "emitter" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "goalId" TEXT,
    "traceId" TEXT,
    "correlationId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_logs" (
    "id" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "goalId" TEXT,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "llm_call_logs" (
    "id" TEXT NOT NULL,
    "caller" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "usedFallback" BOOLEAN NOT NULL DEFAULT false,
    "goalId" TEXT,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "llm_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" TEXT NOT NULL,
    "severity" "AlertSeverity" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "symbol" TEXT,
    "goalId" TEXT,
    "source" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learned_lessons" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "lesson" TEXT NOT NULL,
    "sourceTradeId" TEXT,
    "confidence" DECIMAL(4,2) NOT NULL,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learned_lessons_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "symbol_registry_symbol_key" ON "symbol_registry"("symbol");

-- CreateIndex
CREATE INDEX "symbol_registry_exchange_idx" ON "symbol_registry"("exchange");

-- CreateIndex
CREATE INDEX "symbol_registry_isin_idx" ON "symbol_registry"("isin");

-- CreateIndex
CREATE INDEX "trading_goals_status_idx" ON "trading_goals"("status");

-- CreateIndex
CREATE UNIQUE INDEX "daily_gameplans_date_key" ON "daily_gameplans"("date");

-- CreateIndex
CREATE INDEX "watchlist_entries_symbol_active_idx" ON "watchlist_entries"("symbol", "active");

-- CreateIndex
CREATE INDEX "watchlist_entries_goalId_idx" ON "watchlist_entries"("goalId");

-- CreateIndex
CREATE INDEX "trades_status_idx" ON "trades"("status");

-- CreateIndex
CREATE INDEX "trades_symbol_idx" ON "trades"("symbol");

-- CreateIndex
CREATE INDEX "trades_goalId_idx" ON "trades"("goalId");

-- CreateIndex
CREATE INDEX "orders_tradeId_idx" ON "orders"("tradeId");

-- CreateIndex
CREATE INDEX "orders_symbol_status_idx" ON "orders"("symbol", "status");

-- CreateIndex
CREATE INDEX "orders_brokerOrderId_idx" ON "orders"("brokerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_evaluations_tradeId_key" ON "trade_evaluations"("tradeId");

-- CreateIndex
CREATE INDEX "pending_actions_status_idx" ON "pending_actions"("status");

-- CreateIndex
CREATE INDEX "pending_actions_goalId_idx" ON "pending_actions"("goalId");

-- CreateIndex
CREATE INDEX "pending_actions_autoExecuteAt_idx" ON "pending_actions"("autoExecuteAt");

-- CreateIndex
CREATE INDEX "price_bars_symbol_timeframe_idx" ON "price_bars"("symbol", "timeframe");

-- CreateIndex
CREATE INDEX "signal_records_symbol_generatedAt_idx" ON "signal_records"("symbol", "generatedAt");

-- CreateIndex
CREATE INDEX "signal_records_goalId_idx" ON "signal_records"("goalId");

-- CreateIndex
CREATE INDEX "event_log_type_createdAt_idx" ON "event_log"("type", "createdAt");

-- CreateIndex
CREATE INDEX "event_log_goalId_idx" ON "event_log"("goalId");

-- CreateIndex
CREATE INDEX "event_log_correlationId_idx" ON "event_log"("correlationId");

-- CreateIndex
CREATE INDEX "agent_logs_agentName_createdAt_idx" ON "agent_logs"("agentName", "createdAt");

-- CreateIndex
CREATE INDEX "agent_logs_level_createdAt_idx" ON "agent_logs"("level", "createdAt");

-- CreateIndex
CREATE INDEX "llm_call_logs_caller_createdAt_idx" ON "llm_call_logs"("caller", "createdAt");

-- CreateIndex
CREATE INDEX "llm_call_logs_provider_createdAt_idx" ON "llm_call_logs"("provider", "createdAt");

-- CreateIndex
CREATE INDEX "alerts_severity_createdAt_idx" ON "alerts"("severity", "createdAt");

-- CreateIndex
CREATE INDEX "alerts_readAt_idx" ON "alerts"("readAt");

-- CreateIndex
CREATE INDEX "learned_lessons_category_idx" ON "learned_lessons"("category");

-- AddForeignKey
ALTER TABLE "watchlist_entries" ADD CONSTRAINT "watchlist_entries_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "trading_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchlist_entries" ADD CONSTRAINT "watchlist_entries_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "symbol_registry"("symbol") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "trading_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_symbol_fkey" FOREIGN KEY ("symbol") REFERENCES "symbol_registry"("symbol") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_evaluations" ADD CONSTRAINT "trade_evaluations_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trades"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "trading_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
