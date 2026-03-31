// ─────────────────────────────────────────────────────────────────────────────
// FinAI API Server — Apollo Server 4 + Express + WebSocket subscriptions
// ─────────────────────────────────────────────────────────────────────────────

import http            from 'node:http';
import express         from 'express';
import cors            from 'cors';
import { ApolloServer }from '@apollo/server';
import { expressMiddleware } from '@apollo/server/express4';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import { WebSocketServer } from 'ws';
import { useServer }   from 'graphql-ws/lib/use/ws';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { PubSub }      from 'graphql-subscriptions';

import { typeDefs }    from './schema/typedefs.js';
import { resolvers }   from './resolvers/index.js';
import { db }          from '@finai/database';
import { REDIS_CHANNELS } from '@finai/shared-types';
import { Redis }       from 'ioredis';
import { NordnetMarketDataAdapter, NordnetDataRefreshService, NordnetNewsRefreshService, SharevillePulseService } from '@finai/market-data';

// ── PubSub (Redis-bridged) ────────────────────────────────────────────────────
export const pubsub = new PubSub();

// Bridge Redis events → GraphQL PubSub
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const redisSub  = new Redis(REDIS_URL);

// Maps Redis channel → { trigger, fieldName }
// fieldName must match the GraphQL subscription field name exactly
const CHANNEL_MAP: Record<string, { trigger: string; field: string }> = {
  [REDIS_CHANNELS.PORTFOLIO_UPDATED]: { trigger: 'PORTFOLIO_UPDATED',    field: 'portfolioUpdated'    },
  [REDIS_CHANNELS.PENDING_ACTION]:    { trigger: 'PENDING_ACTION_CREATED', field: 'pendingActionCreated' },
  [REDIS_CHANNELS.AGENT_LOG]:         { trigger: 'AGENT_LOG',             field: 'agentLog'            },
  [REDIS_CHANNELS.ALERT]:             { trigger: 'ALERT_CREATED',         field: 'alertCreated'        },
  [REDIS_CHANNELS.GOAL_UPDATED]:      { trigger: 'GOAL_UPDATED',          field: 'goalUpdated'         },
  [REDIS_CHANNELS.MARKET_PHASE]:      { trigger: 'MARKET_PHASE_CHANGED',  field: 'marketPhaseChanged'  },
};

for (const channel of Object.keys(CHANNEL_MAP)) {
  redisSub.subscribe(channel).catch(console.error);
}

redisSub.on('message', (channel: string, message: string) => {
  const entry = CHANNEL_MAP[channel];
  if (!entry) return;
  try {
    const payload = JSON.parse(message) as unknown;
    void pubsub.publish(entry.trigger, { [entry.field]: payload });
  } catch {
    /* ignore malformed messages */
  }
});

// ── Express + Apollo ──────────────────────────────────────────────────────────

const PORT   = Number(process.env['API_PORT'] ?? 4000);
const ORIGIN = process.env['CORS_ORIGIN']     ?? 'http://localhost:3000';

async function startServer(): Promise<void> {
  const app        = express();
  const httpServer = http.createServer(app);

  // WebSocket server for subscriptions
  const wsServer = new WebSocketServer({ server: httpServer, path: '/graphql' });

  const schema = makeExecutableSchema({ typeDefs, resolvers });

  // graphql-ws subscription server — must provide same context as HTTP middleware
  const serverCleanup = useServer(
    {
      schema,
      context: () => ({ db, pubsub }),
    },
    wsServer as unknown as Parameters<typeof useServer>[1],
  );

  const apollo = new ApolloServer({
    schema,
    plugins: [
      ApolloServerPluginDrainHttpServer({ httpServer }),
      {
        async serverWillStart() {
          return {
            async drainServer() {
              await serverCleanup.dispose();
            },
          };
        },
      },
    ],
  });

  await apollo.start();

  app.use(
    '/graphql',
    cors<cors.CorsRequest>({ origin: ORIGIN, credentials: true }),
    express.json(),
    expressMiddleware(apollo, {
      context: async ({ req }) => ({
        db,
        pubsub,
        headers: req.headers,
      }),
    })
  );

  // Health check
  app.get('/health', (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

  await new Promise<void>(resolve => httpServer.listen({ port: PORT }, resolve));

  console.log(`[api] GraphQL ready at http://localhost:${PORT}/graphql`);
  console.log(`[api] WebSocket ready at ws://localhost:${PORT}/graphql`);

  // ── Nordnet Data Refresh Service ────────────────────────────────────────────
  // Runs independently of MARKET_DATA_PROVIDER — the Nordnet public APIs provide
  // instrument fundamentals (PE, market cap, owners, etc.) regardless of which
  // adapter is used for live trading (Montrose, Nordnet, etc.).
  try {
    const nordnetAdapter = new NordnetMarketDataAdapter();

    // Seed the adapter's instrument cache from the symbol_registry DB
    const registryEntries = await db.symbolRegistry.findMany({
      where: { orderbookId: { not: null } },
      select: { symbol: true, orderbookId: true },
    });
    const seedEntries = registryEntries
      .filter((e): e is typeof e & { orderbookId: number } => e.orderbookId !== null)
      .map(e => ({ symbol: e.symbol, orderbookId: e.orderbookId }));
    if (seedEntries.length > 0) {
      nordnetAdapter.seedCache(seedEntries);
      console.log(`[api] Seeded Nordnet adapter with ${seedEntries.length} instruments from symbol_registry`);
    }

    const refreshSvc = NordnetDataRefreshService.create(nordnetAdapter, db as any);
    refreshSvc.start();
    console.log('[api] Nordnet data refresh service started (fundamentals: 4h, prices: 15min)');
  } catch (err) {
    console.warn('[api] Nordnet refresh service init failed:', (err as Error).message);
  }

  // ── Nordnet News Refresh Service ───────────────────────────────────────────
  try {
    const newsSvc = NordnetNewsRefreshService.create(db as any);
    newsSvc.start();
    console.log('[api] Nordnet news refresh service started (interval: 15min)');
  } catch (err) {
    console.warn('[api] News refresh service init failed:', (err as Error).message);
  }

  // ── Shareville Pulse Service ──────────────────────────────────────────────
  try {
    const nordnetAdapterForShareville = new NordnetMarketDataAdapter();
    const sharevilleSvc = SharevillePulseService.create(nordnetAdapterForShareville, db as any);
    sharevilleSvc.start();
    console.log('[api] Shareville pulse service started (interval: 30min)');
  } catch (err) {
    console.warn('[api] Shareville pulse service init failed:', (err as Error).message);
  }
}

startServer().catch(err => {
  console.error('[api] Fatal error:', err);
  process.exit(1);
});
