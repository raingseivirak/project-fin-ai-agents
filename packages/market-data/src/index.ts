// ─────────────────────────────────────────────────────────────────────────────
// @finai/market-data — public API
// ─────────────────────────────────────────────────────────────────────────────

export type { IMarketDataAdapter, Timeframe, MarketDataSubscription, DiscoveryScreenResult, CompanyEvent, CompanyEventType, CompanyOverview, FinancialFact, RecentTrade } from './adapter.js';
export { MarketDataRouter }     from './market-data-router.js';
export { MockMarketDataAdapter }    from './adapters/mock.js';
export { StooqMarketDataAdapter }   from './adapters/stooq.js';
export { PolygonMarketDataAdapter } from './adapters/polygon.js';
export { AvanzaMarketDataAdapter }  from './adapters/avanza.js';
export { NordnetMarketDataAdapter } from './adapters/nordnet.js';
export type { NordnetInstrumentMeta } from './adapters/nordnet.js';
export { MontroseSessionManager }   from './adapters/montrose-session.js';
export type { MontroseCookies }     from './adapters/montrose-session.js';
export { NordnetDataRefreshService } from './services/nordnet-refresh-service.js';
export { NordnetNewsRefreshService } from './services/nordnet-news-service.js';
export type { PriceSnapshot }       from './adapters/nordnet.js';
export type { InstrumentFundamentalsDb, NordnetRefreshConfig } from './services/nordnet-refresh-service.js';
export type { NewsArticleDb, NordnetNewsRefreshConfig } from './services/nordnet-news-service.js';
export { SharevillePulseService } from './services/shareville-pulse-service.js';
export type { SharevillePulseDb, SharevillePulseConfig } from './services/shareville-pulse-service.js';
export { fetchScreeningData, fetchSharevilleThreads } from './services/nordnet-screening-cache.js';
