// ─────────────────────────────────────────────────────────────────────────────
// GraphQL client — HTTP + WebSocket
// ─────────────────────────────────────────────────────────────────────────────

import { GraphQLClient } from 'graphql-request';
import { createClient } from 'graphql-ws';

const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/graphql';
const WS_URL  = process.env['NEXT_PUBLIC_WS_URL']  ?? 'ws://localhost:4000/graphql';

export const gqlClient = new GraphQLClient(API_URL, {
  headers: { 'Content-Type': 'application/json' },
});

export async function gql<T = unknown>(
  query:      string,
  variables?: Record<string, unknown>
): Promise<T> {
  return gqlClient.request<T>(query, variables);
}

// Lazy singleton — only created in the browser
let _wsClient: ReturnType<typeof createClient> | null = null;

export function getWsClient() {
  if (typeof window === 'undefined') return null;
  if (!_wsClient) {
    _wsClient = createClient({ url: WS_URL, retryAttempts: 10 });
  }
  return _wsClient;
}
