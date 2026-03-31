// ─────────────────────────────────────────────────────────────────────────────
// In-memory cache for Nordnet instrument-screening API responses.
//
// Prevents hammering the screening API when multiple consumers (dashboard,
// agents) request the same instrument within a short window.
// ─────────────────────────────────────────────────────────────────────────────

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ENTRIES  = 200;

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const COMMON_HEADERS: Record<string, string> = {
  Accept:       '*/*',
  Origin:       'https://www.nordnet.se',
  Referer:      'https://www.nordnet.se/',
  'User-Agent': BROWSER_UA,
  'x-locale':   'sv-SE',
};

interface CacheEntry {
  data: Record<string, unknown>;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();

function evictStale(): void {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.fetchedAt > CACHE_TTL_MS) {
      cache.delete(key);
    }
  }
  // Hard cap to prevent unbounded growth
  if (cache.size > MAX_ENTRIES) {
    const oldest = [...cache.entries()]
      .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
      .slice(0, cache.size - MAX_ENTRIES);
    for (const [key] of oldest) cache.delete(key);
  }
}

/**
 * Fetch instrument screening data with in-memory caching.
 * Returns null if the slug is missing or the API returns non-200.
 */
export async function fetchScreeningData(
  slug: string,
): Promise<Record<string, unknown> | null> {
  if (!slug) return null;

  const cached = cache.get(slug);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    console.log(`[nordnet:screening] CACHE HIT  ${slug} (age ${Math.round((Date.now() - cached.fetchedAt) / 1000)}s)`);
    return cached.data;
  }

  try {
    console.log(`[nordnet:screening] FETCH      ${slug}`);
    const t0 = Date.now();
    const res = await fetch(
      `https://api.prod.nntech.io/instrument-screening/v3/stocks/web/${slug}`,
      { headers: COMMON_HEADERS },
    );
    const elapsed = Date.now() - t0;
    if (!res.ok) {
      console.warn(`[nordnet:screening] HTTP ${res.status} for ${slug} (${elapsed}ms)`);
      return null;
    }

    const data = await res.json() as Record<string, unknown>;
    cache.set(slug, { data, fetchedAt: Date.now() });
    evictStale();
    console.log(`[nordnet:screening] OK         ${slug} (${elapsed}ms, cache: ${cache.size} entries)`);
    return data;
  } catch (e) {
    console.warn(`[screening-cache] Failed for ${slug}:`, (e as Error).message);
    return null;
  }
}

/**
 * Fetch shareville threads directly for an instrument.
 * Only called as fallback when screening API didn't return them.
 */
export async function fetchSharevilleThreads(
  legacyInstrumentId: number,
): Promise<Array<Record<string, unknown>>> {
  if (legacyInstrumentId <= 0) return [];

  try {
    console.log(`[nordnet:shareville] FETCH      instrumentId=${legacyInstrumentId}`);
    const t0 = Date.now();
    const res = await fetch(
      `https://api.prod.nntech.io/shareville/v3/contents?instrumentId=${legacyInstrumentId}&limit=15&childLimit=3&language=sv`,
      { headers: COMMON_HEADERS },
    );
    const elapsed = Date.now() - t0;
    if (!res.ok) {
      console.warn(`[nordnet:shareville] HTTP ${res.status} instrumentId=${legacyInstrumentId} (${elapsed}ms)`);
      return [];
    }
    const data = await res.json() as Record<string, unknown>;
    const threads = (data.threads as Array<Record<string, unknown>>) ?? [];
    console.log(`[nordnet:shareville] OK         instrumentId=${legacyInstrumentId} — ${threads.length} threads (${elapsed}ms)`);
    return threads;
  } catch (e) {
    console.warn(`[nordnet:shareville] FAIL       instrumentId=${legacyInstrumentId}:`, (e as Error).message);
    return [];
  }
}

export function getScreeningCacheStats(): { size: number; ttlMs: number } {
  return { size: cache.size, ttlMs: CACHE_TTL_MS };
}
