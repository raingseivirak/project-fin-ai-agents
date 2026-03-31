export * from './types.js';
export { MockBrokerAdapter }       from './adapters/mock.js';
export { NordnetBrokerAdapter }    from './adapters/nordnet.js';
export { MontroseBrokerAdapter }   from './adapters/montrose.js';
export { MontrosePaperAdapter }    from './adapters/montrose-paper.js';
export { IBKBrokerAdapter }        from './adapters/ibk.js';
export { AvanzaBrokerAdapter }     from './adapters/avanza.js';

import type { IBrokerAdapter } from './types.js';
import { MockBrokerAdapter }       from './adapters/mock.js';
import { NordnetBrokerAdapter }    from './adapters/nordnet.js';
import { MontroseBrokerAdapter }   from './adapters/montrose.js';
import { MontrosePaperAdapter }    from './adapters/montrose-paper.js';
import { IBKBrokerAdapter }        from './adapters/ibk.js';
import { AvanzaBrokerAdapter }     from './adapters/avanza.js';
import type { Currency } from '@finai/shared-types';

type BrokerName = 'mock' | 'nordnet' | 'montrose' | 'ibk' | 'avanza';

/**
 * Factory — reads BROKER_ADAPTER env var and constructs the right adapter.
 *
 * Paper trading behaviour per broker:
 *  - montrose: uses MontrosePaperAdapter (real data + local simulation)
 *  - ibk:      uses native IBKR paper account (DU-prefix account via gateway)
 *  - others:   no paper-specific path yet; PAPER_TRADING flag is informational
 */
export function createBrokerAdapter(): IBrokerAdapter {
  const name         = (process.env['BROKER_ADAPTER'] ?? 'mock').toLowerCase() as BrokerName;
  const paperTrading = (process.env['PAPER_TRADING'] ?? 'true').toLowerCase() === 'true';
  const currency     = (process.env['SIM_CURRENCY'] ?? 'SEK') as Currency;
  const cash         = Number(process.env['SIM_INITIAL_CASH'] ?? 100_000);

  switch (name) {
    case 'nordnet': {
      const cookie = process.env['NORDNET_SESSION_COOKIE'];
      if (!cookie) throw new Error('[broker] NORDNET_SESSION_COOKIE is required for nordnet adapter');
      return new NordnetBrokerAdapter({ sessionCookie: cookie });
    }

    case 'montrose': {
      if (paperTrading) {
        console.log(
          `[broker] Using montrose-paper adapter (real Montrose data + paper trading, ${currency}, ${cash.toLocaleString()} initial cash)`,
        );
        return new MontrosePaperAdapter(cash, currency);
      }
      const atCookie = process.env['MONTROSE_AT_COOKIE'];
      if (!atCookie) throw new Error('[broker] MONTROSE_AT_COOKIE is required for montrose adapter');
      return new MontroseBrokerAdapter({
        atCookie,
        csrfCookie:    process.env['MONTROSE_CSRF_COOKIE'],
        sessionCookie: process.env['MONTROSE_SESSION_COOKIE'],
        apiUrl:        process.env['MONTROSE_API_URL'],
        signalRUrl:    process.env['MONTROSE_SIGNALR_URL'],
        accountId:     process.env['MONTROSE_ACCOUNT_ID'],
      });
    }

    case 'ibk': {
      const accountId = process.env['IBK_ACCOUNT_ID'];
      if (paperTrading && accountId && !accountId.startsWith('DU')) {
        throw new Error(
          `[broker] PAPER_TRADING=true but IBK_ACCOUNT_ID "${accountId}" looks like a live account (paper accounts start with "DU"). Refusing to start.`,
        );
      }
      console.log(
        `[broker] Using IBKR adapter (${paperTrading ? 'PAPER' : 'LIVE'}, account: ${accountId ?? 'auto-detect'})`,
      );
      return new IBKBrokerAdapter({
        baseUrl:   process.env['IBK_BASE_URL'],
        accountId,
      });
    }

    case 'avanza': {
      const session = process.env['AVANZA_AUTHENTICATION_SESSION'];
      if (!session) throw new Error('[broker] AVANZA_AUTHENTICATION_SESSION is required for avanza adapter');
      return new AvanzaBrokerAdapter({
        authenticationSession:    session,
        pushSubscriptionSession:  process.env['AVANZA_PUSH_SUBSCRIPTION_SESSION'],
      });
    }

    case 'mock':
    default: {
      console.log(`[broker] Using mock adapter (${currency}, ${cash.toLocaleString()} initial cash)`);
      return new MockBrokerAdapter(cash, currency);
    }
  }
}
