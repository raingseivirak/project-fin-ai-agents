-- CreateTable: nordnet_news_articles
-- Persisted news articles from Nordnet's public news API.
-- Deduplication by externalId (Nordnet UUID).
-- Article body is lazy-fetched on first detail read.

CREATE TABLE "nordnet_news_articles" (
    "id"              TEXT NOT NULL,
    "externalId"      TEXT NOT NULL,
    "headline"        TEXT NOT NULL,
    "intro"           TEXT,
    "body"            TEXT,
    "agencyId"        TEXT,
    "agencyName"      TEXT,
    "agencyLogoUrl"   TEXT,
    "newsType"        TEXT,
    "language"         TEXT,
    "tags"            TEXT[] DEFAULT ARRAY[]::TEXT[],
    "symbols"         TEXT[] DEFAULT ARRAY[]::TEXT[],
    "instrumentData"  JSONB,
    "originalLink"    TEXT,
    "publishedAt"     TIMESTAMP(3) NOT NULL,
    "views"           INTEGER NOT NULL DEFAULT 0,
    "bodyFetchedAt"   TIMESTAMP(3),
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"       TIMESTAMP(3) NOT NULL,

    CONSTRAINT "nordnet_news_articles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "nordnet_news_articles_externalId_key" ON "nordnet_news_articles"("externalId");
CREATE INDEX "nordnet_news_articles_publishedAt_idx" ON "nordnet_news_articles"("publishedAt");
CREATE INDEX "nordnet_news_articles_newsType_idx" ON "nordnet_news_articles"("newsType");
