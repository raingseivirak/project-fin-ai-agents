-- CreateTable
CREATE TABLE "cycle_debriefs" (
    "id" TEXT NOT NULL,
    "cycleNumber" INTEGER NOT NULL,
    "marketPhase" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "gameplan" JSONB,
    "overnightIntel" JSONB,
    "macroView" JSONB,
    "sectorView" JSONB,
    "scannerResults" JSONB,
    "technicalView" JSONB,
    "researchView" JSONB,
    "goalProposals" JSONB,
    "riskView" JSONB,
    "executionView" JSONB,
    "monitoringView" JSONB,
    "learningView" JSONB,
    "llmCallCount" INTEGER NOT NULL DEFAULT 0,
    "toolCallCount" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "agentsActive" INTEGER NOT NULL DEFAULT 0,
    "errorsCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cycle_debriefs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cycle_debriefs_createdAt_idx" ON "cycle_debriefs"("createdAt");
CREATE INDEX "cycle_debriefs_cycleNumber_idx" ON "cycle_debriefs"("cycleNumber");
