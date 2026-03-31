.PHONY: up down nuke dev dev-init build db-init db-migrate db-migrate-new db-reset db-cold-start db-studio db-generate typecheck test test-watch test-live install format

# ── Load .env ─────────────────────────────────────────────────────────────────
# We extract individual vars with sed so inline comments (# ...) don't confuse
# Make's parser. Each var is exported into every recipe's environment.
ifneq (,$(wildcard ./.env))
  # Strip key prefix and trailing inline comments, then export.
  # Uses two-step sed (no captured groups) so it works on both GNU Make 3.81
  # (macOS default) and GNU Make 4.x (Linux). \( \) inside $(shell ...) causes
  # premature paren-close on Make 3.81.
  export DATABASE_URL  := $(shell sed -n '/^DATABASE_URL=/{ s/^DATABASE_URL=//; s/[[:space:]]*\#.*//; p; q; }' .env | xargs)
  export REDIS_URL     := $(shell sed -n '/^REDIS_URL=/{ s/^REDIS_URL=//; s/[[:space:]]*\#.*//; p; q; }' .env | xargs)
  export LLM_PROVIDER  := $(shell sed -n '/^LLM_PROVIDER=/{ s/^LLM_PROVIDER=//; s/[[:space:]]*\#.*//; p; q; }' .env | xargs)
  export BROKER_ADAPTER:= $(shell sed -n '/^BROKER_ADAPTER=/{ s/^BROKER_ADAPTER=//; s/[[:space:]]*\#.*//; p; q; }' .env | xargs)
endif

# ── Infrastructure ────────────────────────────────────────────────────────────

up:
	docker compose up -d
	@echo "Waiting for Postgres..."
	@until docker compose exec postgres pg_isready -U finai -q; do sleep 1; done
	@echo "Postgres ready."

down:
	docker compose down

nuke:
	docker compose down -v
	@echo "All volumes destroyed."

# ── Database ──────────────────────────────────────────────────────────────────

## First-time only: enable TimescaleDB + create initial migration + hypertables
db-init:
	@bash scripts/db-setup.sh

## Apply existing migrations (use after db-init, or on CI)
db-migrate:
	pnpm --filter @finai/database exec prisma migrate deploy

## Create a new named migration after editing schema.prisma
##   e.g.  make db-migrate-new ARGS=add-positions-index
db-migrate-new:
	pnpm --filter @finai/database exec prisma migrate dev --name $(ARGS)

db-reset:
	pnpm --filter @finai/database exec prisma migrate reset --force

## Full cold start: wipe DB, replay migrations, regenerate client, flush Redis
db-cold-start:
	@echo "╔══════════════════════════════════════════════════════════╗"
	@echo "║  FinAI Cold Start — wiping DB + Redis for clean slate   ║"
	@echo "╚══════════════════════════════════════════════════════════╝"
	@echo ""
	@echo "→ Resetting PostgreSQL database (drop all + replay migrations)..."
	pnpm --filter @finai/database exec prisma migrate reset --force
	@echo ""
	@echo "→ Flushing Redis state..."
	@docker exec finai-redis redis-cli FLUSHALL 2>/dev/null || echo "  (Redis container not running — skipped)"
	@echo ""
	@echo "→ Building packages..."
	pnpm build
	@echo ""
	@echo "✔ Cold start complete. Run 'make dev' or 'pnpm dev' to start."

db-studio:
	pnpm --filter @finai/database exec prisma studio

## Regenerate Prisma client without running migrations
db-generate:
	pnpm --filter @finai/database exec prisma generate

# ── Development ───────────────────────────────────────────────────────────────

## FIRST RUN: start infra, run db-init, then start all dev servers
dev-init: up db-init
	pnpm dev

## Normal dev start (after db-init has been run at least once)
dev: up db-migrate
	pnpm dev

build:
	pnpm build

# ── Type checking ─────────────────────────────────────────────────────────────

typecheck:
	pnpm --filter @finai/shared-types exec tsc --noEmit
	pnpm --filter @finai/llm-router   exec tsc --noEmit
	pnpm --filter @finai/calendar     exec tsc --noEmit
	pnpm --filter @finai/database     exec tsc --noEmit
	pnpm --filter @finai/broker       exec tsc --noEmit
	pnpm --filter @finai/agents       exec tsc --noEmit
	pnpm --filter @finai/api          exec tsc --noEmit
	pnpm --filter dashboard           exec tsc --noEmit

# ── Testing ───────────────────────────────────────────────────────────────

## Run all agent tests (scripted LLM — fast, CI-safe)
test:
	pnpm test

## Run agent tests in watch mode (re-runs on file change)
test-watch:
	pnpm --filter @finai/agents test:watch

## Run agent tests with real LLM (requires OPENAI_API_KEY)
test-live:
	pnpm --filter @finai/agents test:live

# ── Utilities ─────────────────────────────────────────────────────────────────

install:
	pnpm install

format:
	pnpm format
