import { PrismaClient } from '@prisma/client';

// ── Singleton Prisma client ───────────────────────────────────────────────────

const globalForPrisma = globalThis as unknown as { _prisma?: PrismaClient };

export const db: PrismaClient =
  globalForPrisma._prisma ??
  new PrismaClient({
    log: process.env['NODE_ENV'] === 'development'
      ? ['query', 'warn', 'error']
      : ['warn', 'error'],
  });

if (process.env['NODE_ENV'] !== 'production') {
  globalForPrisma._prisma = db;
}

export { PrismaClient };
export type { Prisma } from '@prisma/client';
