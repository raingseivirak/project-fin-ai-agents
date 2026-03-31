// ─────────────────────────────────────────────────────────────────────────────
// MontroseSessionManager — auto-refreshes Montrose cookies before expiry
//
// Montrose sessions expire every ~30 minutes. The browser refreshes them by
// calling POST /oauth-agent/refresh with the current cookies + CSRF token.
// This service replicates that flow server-side on a 20-minute timer.
//
// Usage:
//   const mgr = MontroseSessionManager.getInstance();
//   const cookies = mgr.getCookies();    // always returns latest cookies
//   await mgr.forceRefresh();            // trigger immediate refresh (e.g. on 401)
//
// Required env vars:
//   MONTROSE_AT_COOKIE        — montrose-at access token cookie
//   MONTROSE_AUTH_COOKIE       — montrose-auth refresh credential cookie
//   MONTROSE_CSRF_COOKIE       — montrose-csrf cookie
//   MONTROSE_SESSION_COOKIE    — __session cookie (contains CSRF in JSON)
// ─────────────────────────────────────────────────────────────────────────────

const BASE_URL = 'https://app.montrose.io';
const REFRESH_PATH = '/oauth-agent/refresh';
const DEFAULT_REFRESH_INTERVAL_MS = 20 * 60 * 1000; // 20 minutes
const SESSION_TYPE_VALUE = 'ImV4dGVuZGVkIg%3D%3D'; // base64 of "extended"

export interface MontroseCookies {
  atCookie:      string;
  authCookie:    string;
  csrfCookie:    string;
  sessionCookie: string;
}

function extractCsrfFromSession(sessionCookie: string): string | null {
  try {
    // __session format: base64json.signature (may be URL-encoded)
    const decoded = decodeURIComponent(sessionCookie);
    const jsonPart = decoded.split('.')[0]!;
    const json = JSON.parse(Buffer.from(jsonPart, 'base64').toString('utf8'));
    return (json.csrf as string) ?? null;
  } catch {
    return null;
  }
}

function parseCookieValue(setCookieHeader: string): { name: string; value: string } | null {
  const [nameVal] = setCookieHeader.split(';');
  if (!nameVal) return null;
  const eq = nameVal.indexOf('=');
  if (eq < 0) return null;
  return {
    name:  nameVal.slice(0, eq).trim(),
    value: nameVal.slice(eq + 1).trim(),
  };
}

export class MontroseSessionManager {
  private static instance: MontroseSessionManager | null = null;

  private atCookie:      string;
  private authCookie:    string;
  private csrfCookie:    string;
  private sessionCookie: string;
  private csrfToken:     string | null;

  private timer:         ReturnType<typeof setInterval> | null = null;
  private refreshing:    Promise<void> | null = null;
  private lastRefreshAt: Date | null = null;
  private refreshCount = 0;
  private expired = false;

  private constructor(cookies: MontroseCookies) {
    this.atCookie      = cookies.atCookie;
    this.authCookie    = cookies.authCookie;
    this.csrfCookie    = cookies.csrfCookie;
    this.sessionCookie = cookies.sessionCookie;
    this.csrfToken     = extractCsrfFromSession(this.sessionCookie);

    const interval = parseInt(process.env['MONTROSE_REFRESH_INTERVAL_MS'] ?? '', 10) || DEFAULT_REFRESH_INTERVAL_MS;

    console.log(
      `[montrose-session] Manager initialized — refresh every ${(interval / 60_000).toFixed(0)}m` +
      (this.csrfToken ? ` | CSRF extracted from __session` : ` | WARN: could not extract CSRF from __session`),
    );

    // First refresh after half the interval (give adapters time to init)
    setTimeout(() => void this.refresh(), Math.min(interval / 2, 60_000));

    this.timer = setInterval(() => void this.refresh(), interval);
    // Don't prevent process exit
    if (this.timer.unref) this.timer.unref();
  }

  static getInstance(): MontroseSessionManager {
    if (!MontroseSessionManager.instance) {
      const atCookie      = process.env['MONTROSE_AT_COOKIE'];
      const authCookie    = process.env['MONTROSE_AUTH_COOKIE'];
      const csrfCookie    = process.env['MONTROSE_CSRF_COOKIE'] ?? '';
      const sessionCookie = process.env['MONTROSE_SESSION_COOKIE'] ?? '';

      if (!atCookie) {
        throw new Error('[montrose-session] MONTROSE_AT_COOKIE is required');
      }
      if (!authCookie) {
        console.warn(
          '[montrose-session] MONTROSE_AUTH_COOKIE not set — auto-refresh DISABLED. ' +
          'Session will expire after ~30 minutes. Copy the montrose-auth cookie from browser DevTools.',
        );
        // Still create the instance so getCookies() works, just without refresh
        MontroseSessionManager.instance = new MontroseSessionManager({
          atCookie, authCookie: '', csrfCookie, sessionCookie,
        });
        MontroseSessionManager.instance.stopTimer();
        return MontroseSessionManager.instance;
      }

      MontroseSessionManager.instance = new MontroseSessionManager({
        atCookie, authCookie, csrfCookie, sessionCookie,
      });
    }
    return MontroseSessionManager.instance;
  }

  /** Reset the singleton (for testing or re-init after manual cookie update) */
  static reset(): void {
    MontroseSessionManager.instance?.stopTimer();
    MontroseSessionManager.instance = null;
  }

  getCookies(): MontroseCookies {
    return {
      atCookie:      this.atCookie,
      authCookie:    this.authCookie,
      csrfCookie:    this.csrfCookie,
      sessionCookie: this.sessionCookie,
    };
  }

  /** Build the Cookie header string for Montrose API requests */
  buildCookieHeader(): string {
    const parts: string[] = [`montrose-at=${this.atCookie}`];
    if (this.authCookie)    parts.push(`montrose-auth=${this.authCookie}`);
    if (this.csrfCookie)    parts.push(`montrose-csrf=${this.csrfCookie}`);
    if (this.sessionCookie) parts.push(`__session=${this.sessionCookie}`);
    parts.push(`montrose-session-type-persistent=${SESSION_TYPE_VALUE}`);
    return parts.join('; ');
  }

  /** Get the CSRF token for x-montrose-csrf header */
  getCsrfToken(): string | null {
    return this.csrfToken;
  }

  isExpired(): boolean {
    return this.expired;
  }

  getStatus(): { lastRefreshAt: Date | null; refreshCount: number; expired: boolean } {
    return { lastRefreshAt: this.lastRefreshAt, refreshCount: this.refreshCount, expired: this.expired };
  }

  /** Force an immediate refresh (e.g. after a 401 response) */
  async forceRefresh(): Promise<boolean> {
    if (!this.authCookie) return false;
    return this.refresh();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async refresh(): Promise<boolean> {
    // Coalesce concurrent refresh calls
    if (this.refreshing) {
      await this.refreshing;
      return !this.expired;
    }

    let resolve!: () => void;
    this.refreshing = new Promise<void>(r => { resolve = r; });

    try {
      return await this.doRefresh();
    } finally {
      this.refreshing = null;
      resolve();
    }
  }

  private async doRefresh(): Promise<boolean> {
    if (!this.authCookie) {
      console.warn('[montrose-session] No auth cookie — cannot refresh.');
      return false;
    }

    const url = `${BASE_URL}${REFRESH_PATH}`;

    const cookieHeader = this.buildCookieHeader();
    const csrfHeader = this.csrfToken ?? '';

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept':              '*/*',
          'Content-Type':        'application/json',
          'Cookie':              cookieHeader,
          'x-montrose-csrf':     csrfHeader,
          'Origin':              BASE_URL,
          'x-montrose-language': 'en',
          'x-montrose-platform': 'web',
        },
        body: JSON.stringify({
          haapiConfigurationOverride: {
            clientId:    'montrose-app-web-extended',
            redirectUri: `${BASE_URL}/refresh/callback`,
          },
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        console.error(`[montrose-session] Refresh failed: HTTP ${res.status} ${res.statusText}`, body.slice(0, 300));
        if (res.status === 401 || res.status === 403) {
          this.expired = true;
          this.stopTimer();
          console.error(
            '[montrose-session] Session fully expired — cannot auto-refresh. ' +
            'Re-login in browser and update MONTROSE_AUTH_COOKIE + MONTROSE_AT_COOKIE in .env',
          );
        }
        return false;
      }

      // Parse Set-Cookie headers for new cookie values
      // Node 20+ supports getSetCookie() on the Headers object
      const setCookies: string[] = (res.headers as any).getSetCookie?.() ?? [];

      if (setCookies.length === 0) {
        // Fallback: try raw header parsing
        const raw = res.headers.get('set-cookie');
        if (raw) setCookies.push(...raw.split(/,(?=[^ ])/));
      }

      let updated = 0;
      for (const sc of setCookies) {
        const parsed = parseCookieValue(sc);
        if (!parsed) continue;

        switch (parsed.name) {
          case 'montrose-at':
            this.atCookie = parsed.value;
            updated++;
            break;
          case 'montrose-auth':
            this.authCookie = parsed.value;
            updated++;
            break;
          case 'montrose-csrf':
            this.csrfCookie = parsed.value;
            updated++;
            break;
          case '__session':
            this.sessionCookie = parsed.value;
            this.csrfToken = extractCsrfFromSession(parsed.value);
            updated++;
            break;
        }
      }

      this.lastRefreshAt = new Date();
      this.refreshCount++;
      this.expired = false;

      console.log(
        `[montrose-session] Refresh #${this.refreshCount} OK — ${updated} cookies updated` +
        ` | at=${this.atCookie.slice(0, 12)}... | csrf=${this.csrfToken?.slice(0, 12) ?? 'N/A'}...`,
      );

      // Persist to .env so cookies survive process restart
      void this.persistToEnv();

      return true;
    } catch (err) {
      console.error('[montrose-session] Refresh error:', (err as Error).message);
      return false;
    }
  }

  private async persistToEnv(): Promise<void> {
    try {
      const { readFileSync, writeFileSync } = require('fs') as typeof import('fs');
      const { resolve } = require('path') as typeof import('path');
      const envPath = resolve(process.cwd(), '.env');

      let content = readFileSync(envPath, 'utf8');

      const replacements: Record<string, string> = {
        'MONTROSE_AT_COOKIE':      this.atCookie,
        'MONTROSE_AUTH_COOKIE':     this.authCookie,
        'MONTROSE_CSRF_COOKIE':     this.csrfCookie,
        'MONTROSE_SESSION_COOKIE':  this.sessionCookie,
      };

      for (const [key, value] of Object.entries(replacements)) {
        const regex = new RegExp(`^${key}=.*$`, 'm');
        if (regex.test(content)) {
          content = content.replace(regex, `${key}=${value}`);
        }
      }

      writeFileSync(envPath, content, 'utf8');
    } catch {
      // .env not writable — fine, cookies are still in memory
    }
  }
}
