-- Add enrichment fields to InstrumentFundamentals
ALTER TABLE "instrument_fundamentals" ADD COLUMN "nnxInstrumentId" TEXT;
ALTER TABLE "instrument_fundamentals" ADD COLUMN "displaySlug" TEXT;
ALTER TABLE "instrument_fundamentals" ADD COLUMN "exchangeCountry" TEXT;
ALTER TABLE "instrument_fundamentals" ADD COLUMN "exchangeLists" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "instrument_fundamentals" ADD COLUMN "companyDescription" TEXT;

-- Index for fast slug lookups
CREATE INDEX "instrument_fundamentals_displaySlug_idx" ON "instrument_fundamentals"("displaySlug");
