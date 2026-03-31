-- Add cycleId to cycle_debriefs so each debrief links to its source cycle.
-- Backfill existing rows (if any) with their row id as a placeholder.

ALTER TABLE "cycle_debriefs" ADD COLUMN "cycleId" TEXT;
UPDATE "cycle_debriefs" SET "cycleId" = "id" WHERE "cycleId" IS NULL;
ALTER TABLE "cycle_debriefs" ALTER COLUMN "cycleId" SET NOT NULL;
CREATE UNIQUE INDEX "cycle_debriefs_cycleId_key" ON "cycle_debriefs"("cycleId");
