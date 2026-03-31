#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# db-setup.sh — one-time database bootstrap
#
# Enables the timescaledb extension (required before Prisma migrations run),
# then runs prisma migrate dev --name init to create the initial migration.
#
# Usage: ./scripts/db-setup.sh
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

# Load .env
if [ -f .env ]; then
  set -o allexport
  source .env
  set +o allexport
fi

echo "→ Enabling TimescaleDB extension..."
psql "$DATABASE_URL" -c "CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE;"

echo "→ Running Prisma initial migration..."
pnpm --filter @finai/database exec prisma migrate dev --name init

echo "→ Generating Prisma client..."
pnpm --filter @finai/database exec prisma generate

echo "→ Converting time-series tables to TimescaleDB hypertables..."
psql "$DATABASE_URL" << 'SQL'
  -- price_bars: partitioned by timestamp (primary time dimension)
  SELECT create_hypertable('price_bars',        'timestamp', if_not_exists => TRUE);
  -- portfolio_snapshots: partitioned by timestamp
  SELECT create_hypertable('portfolio_snapshots','timestamp', if_not_exists => TRUE);
  -- event_log: partitioned by created_at
  SELECT create_hypertable('event_log',          'created_at', if_not_exists => TRUE);
  -- agent_logs: partitioned by created_at
  SELECT create_hypertable('agent_logs',         'created_at', if_not_exists => TRUE);
  -- llm_call_logs: partitioned by created_at
  SELECT create_hypertable('llm_call_logs',      'created_at', if_not_exists => TRUE);
SQL

echo "✓ Database ready. Hypertables configured."
