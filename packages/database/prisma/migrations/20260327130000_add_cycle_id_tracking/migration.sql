-- Add cycleId column to event_log, agent_logs, and llm_call_logs
-- This links every log entry to the specific runner cycle that produced it.

ALTER TABLE "event_log" ADD COLUMN "cycleId" TEXT;
ALTER TABLE "agent_logs" ADD COLUMN "cycleId" TEXT;
ALTER TABLE "llm_call_logs" ADD COLUMN "cycleId" TEXT;

CREATE INDEX "event_log_cycleId_idx" ON "event_log"("cycleId");
CREATE INDEX "agent_logs_cycleId_idx" ON "agent_logs"("cycleId");
CREATE INDEX "llm_call_logs_cycleId_idx" ON "llm_call_logs"("cycleId");
