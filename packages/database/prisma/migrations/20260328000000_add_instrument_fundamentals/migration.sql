-- CreateTable: instrument_fundamentals
-- Provider-agnostic storage for rich instrument data (key ratios, company info,
-- price snapshots, historical returns).

CREATE TABLE "instrument_fundamentals" (
    "id"                    TEXT NOT NULL,
    "symbol"                TEXT NOT NULL,
    "provider"              TEXT NOT NULL DEFAULT 'nordnet',

    -- Instrument identity
    "name"                  TEXT,
    "longName"              TEXT,
    "isin"                  TEXT,
    "currency"              TEXT,
    "exchange"              TEXT,
    "sector"                TEXT,
    "instrumentType"        TEXT,
    "instrumentGroupType"   TEXT,
    "isTradable"            BOOLEAN,
    "isShortable"           BOOLEAN,
    "issuerName"            TEXT,
    "pawnPercentage"        DOUBLE PRECISION,
    "iconUrl"               TEXT,

    -- Key ratios
    "pe"                    DOUBLE PRECISION,
    "ps"                    DOUBLE PRECISION,
    "eps"                   DOUBLE PRECISION,
    "pb"                    DOUBLE PRECISION,
    "dividendYield"         DOUBLE PRECISION,
    "dividendPerShare"      DOUBLE PRECISION,

    -- Company info
    "marketCap"             DECIMAL(18, 2),
    "dividendDate"          TIMESTAMP(3),
    "dividendAmount"        DOUBLE PRECISION,
    "dividendCurrency"      TEXT,
    "excludingDate"         TIMESTAMP(3),
    "reportDate"            TIMESTAMP(3),
    "reportType"            TEXT,
    "reportDescription"     TEXT,

    -- Statistical
    "numberOfOwners"        INTEGER,

    -- Historical returns (API percentages, e.g. 2.43 = +2.43%)
    "return1d"              DOUBLE PRECISION,
    "return1w"              DOUBLE PRECISION,
    "return1m"              DOUBLE PRECISION,
    "return3m"              DOUBLE PRECISION,
    "returnYtd"             DOUBLE PRECISION,
    "return1y"              DOUBLE PRECISION,
    "return3y"              DOUBLE PRECISION,
    "return5y"              DOUBLE PRECISION,
    "return10y"             DOUBLE PRECISION,

    -- Latest price snapshot
    "priceLast"             DECIMAL(12, 4),
    "priceOpen"             DECIMAL(12, 4),
    "priceClose"            DECIMAL(12, 4),
    "priceHigh"             DECIMAL(12, 4),
    "priceLow"              DECIMAL(12, 4),
    "priceBid"              DECIMAL(12, 4),
    "priceAsk"              DECIMAL(12, 4),
    "volume"                BIGINT,
    "turnover"              DECIMAL(18, 2),
    "tradingStatus"         TEXT,

    -- Provider-specific IDs
    "nordnetInstrId"        INTEGER,

    -- Timestamps
    "updatedAt"             TIMESTAMP(3) NOT NULL,
    "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "priceUpdatedAt"        TIMESTAMP(3),
    "fundamentalsUpdatedAt" TIMESTAMP(3),

    CONSTRAINT "instrument_fundamentals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "instrument_fundamentals_symbol_key" ON "instrument_fundamentals"("symbol");
CREATE INDEX "instrument_fundamentals_exchange_idx" ON "instrument_fundamentals"("exchange");
CREATE INDEX "instrument_fundamentals_sector_idx" ON "instrument_fundamentals"("sector");
CREATE INDEX "instrument_fundamentals_nordnetInstrId_idx" ON "instrument_fundamentals"("nordnetInstrId");
CREATE INDEX "instrument_fundamentals_provider_idx" ON "instrument_fundamentals"("provider");
