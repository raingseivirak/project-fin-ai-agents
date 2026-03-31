-- Shareville Social Pulse: aggregated discussion metrics per instrument per day
CREATE TABLE "shareville_pulses" (
    "id"                TEXT NOT NULL,
    "symbol"            TEXT NOT NULL,
    "instrumentId"      INTEGER NOT NULL,
    "date"              DATE NOT NULL,
    "threadCount"       INTEGER NOT NULL DEFAULT 0,
    "replyCount"        INTEGER NOT NULL DEFAULT 0,
    "uniqueCommenters"  INTEGER NOT NULL DEFAULT 0,
    "totalLikes"        INTEGER NOT NULL DEFAULT 0,
    "maxLikes"          INTEGER NOT NULL DEFAULT 0,
    "highFollowerPosts" INTEGER NOT NULL DEFAULT 0,
    "velocityRatio"     DOUBLE PRECISION,
    "updatedAt"         TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shareville_pulses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "shareville_pulses_symbol_date_key" ON "shareville_pulses"("symbol", "date");
CREATE INDEX "shareville_pulses_symbol_idx" ON "shareville_pulses"("symbol");

-- Shareville notable posts: high-signal only (followers >= 50, likes >= 5, or replies >= 5)
CREATE TABLE "shareville_posts" (
    "id"            TEXT NOT NULL,
    "externalId"    TEXT NOT NULL,
    "symbol"        TEXT NOT NULL,
    "instrumentId"  INTEGER NOT NULL,
    "username"      TEXT NOT NULL,
    "followerCount" INTEGER NOT NULL DEFAULT 0,
    "message"       TEXT NOT NULL,
    "likes"         INTEGER NOT NULL DEFAULT 0,
    "replies"       INTEGER NOT NULL DEFAULT 0,
    "publishedAt"   TIMESTAMP(3) NOT NULL,
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shareville_posts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "shareville_posts_externalId_key" ON "shareville_posts"("externalId");
CREATE INDEX "shareville_posts_symbol_publishedAt_idx" ON "shareville_posts"("symbol", "publishedAt");
