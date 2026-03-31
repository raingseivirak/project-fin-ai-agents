// ─────────────────────────────────────────────────────────────────────────────
// Montrose API Test Client
//
// Run: npx tsx packages/market-data/test-client.ts
// Run single test: npx tsx packages/market-data/test-client.ts discovery
//
// Tests: discovery | quote | bars | news | events | overview | financials |
//        orderbook | trades | all
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from 'fs';
import { resolve } from 'path';

// Load .env from project root
try {
  const envPath = resolve(import.meta.dirname ?? process.cwd(), '../../.env');
  const lines = readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key && !(key in process.env)) process.env[key] = val;
  }
} catch { /* .env not found — rely on existing env vars */ }

import { MontroseMarketDataAdapter } from './src/adapters/montrose.js';

const adapter = new MontroseMarketDataAdapter();

// ── Test symbols ──────────────────────────────────────────────────────────────

const SE_SYMBOL  = 'ERIC B';   // Ericsson — known orderbookId 454
const US_SYMBOL  = 'NVDA';     // NVIDIA — known orderbookId 1118

// ── Helpers ───────────────────────────────────────────────────────────────────

const GREEN  = '\x1b[32m✓\x1b[0m';
const RED    = '\x1b[31m✗\x1b[0m';
const YELLOW = '\x1b[33m⚠\x1b[0m';
const BOLD   = '\x1b[1m';
const RESET  = '\x1b[0m';

let passed = 0;
let failed = 0;

function pass(name: string, detail: string) {
  console.log(`  ${GREEN} ${name}: ${detail}`);
  passed++;
}

function fail(name: string, err: unknown) {
  console.log(`  ${RED} ${name}: ${(err as Error).message ?? String(err)}`);
  failed++;
}

function warn(name: string, detail: string) {
  console.log(`  ${YELLOW} ${name}: ${detail}`);
}

function section(title: string) {
  console.log(`\n${BOLD}── ${title} ${'─'.repeat(Math.max(0, 50 - title.length))}${RESET}`);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

async function testDiscovery() {
  section('Discovery Screen');
  try {
    const results = await adapter.getDiscoveryScreen({ factName: 'MKT_VAL', countryCode: 'SE', additionalFactNames: ['PERFORMANCE_1D'] });
    pass('SE universe',  `${results.length} instruments | top: ${results.slice(0,3).map(r=>`${r.symbol}(perf=${((r.performance1d ?? 0)*100).toFixed(2)}%, mktCap=${r.marketCap})`).join(', ')}`);
  } catch (e) { fail('SE universe', e); }

  try {
    const results = await adapter.getDiscoveryScreen({ factName: 'MKT_VAL', countryCode: 'US', additionalFactNames: ['PERFORMANCE_1D'] });
    pass('US universe', `${results.length} instruments | top: ${results.slice(0,3).map(r=>`${r.symbol}(perf=${((r.performance1d ?? 0)*100).toFixed(2)}%, mktCap=${r.marketCap})`).join(', ')}`);
  } catch (e) { fail('US universe', e); }
}

async function testQuote() {
  section('Quotes');
  try {
    const q = await adapter.getQuote(SE_SYMBOL);
    pass(`getQuote(${SE_SYMBOL})`, `last=${q.last} bid=${q.bid} ask=${q.ask} vol=${q.volume}`);
  } catch (e) { fail(`getQuote(${SE_SYMBOL})`, e); }

  try {
    const q = await adapter.getQuote(US_SYMBOL);
    pass(`getQuote(${US_SYMBOL})`, `last=${q.last} bid=${q.bid} ask=${q.ask}`);
  } catch (e) { fail(`getQuote(${US_SYMBOL})`, e); }

  try {
    const map = await adapter.getQuotes([SE_SYMBOL, US_SYMBOL]);
    pass(`getQuotes batch`, `${map.size}/${[SE_SYMBOL, US_SYMBOL].length} resolved | ${[...map.entries()].map(([s,q])=>`${s}=${q.last}`).join(', ')}`);
  } catch (e) { fail('getQuotes batch', e); }
}

async function testBars() {
  section('Price History (getBars)');
  const from30d = new Date(Date.now() - 30 * 86_400_000);
  const today   = new Date();
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);

  try {
    const bars = await adapter.getBars(SE_SYMBOL, '1d', from30d, today);
    if (bars.length === 0) warn(`getBars ${SE_SYMBOL} 1d`, 'returned 0 bars (market may be closed)');
    else pass(`getBars ${SE_SYMBOL} 1d`, `${bars.length} bars | last: ${bars[bars.length-1]!.close} on ${bars[bars.length-1]!.timestamp.toISOString().slice(0,10)}`);
  } catch (e) { fail(`getBars ${SE_SYMBOL} 1d`, e); }

  try {
    const bars = await adapter.getBars(SE_SYMBOL, '5m', todayStart, today, 50);
    if (bars.length === 0) warn(`getBars ${SE_SYMBOL} 5m`, 'returned 0 bars (outside market hours?)');
    else pass(`getBars ${SE_SYMBOL} 5m`, `${bars.length} bars | last close: ${bars[bars.length-1]!.close}`);
  } catch (e) { fail(`getBars ${SE_SYMBOL} 5m`, e); }

  try {
    const bars = await adapter.getBars(US_SYMBOL, '1d', from30d, today);
    if (bars.length === 0) warn(`getBars ${US_SYMBOL} 1d`, 'returned 0 bars');
    else pass(`getBars ${US_SYMBOL} 1d`, `${bars.length} bars | last: ${bars[bars.length-1]!.close}`);
  } catch (e) { fail(`getBars ${US_SYMBOL} 1d`, e); }
}

async function testNews() {
  section('News');
  try {
    const news = await adapter.getNews(SE_SYMBOL, 3);
    if (news.length === 0) warn(`getNews(${SE_SYMBOL})`, 'no news returned');
    else pass(`getNews(${SE_SYMBOL})`, `${news.length} items | latest: "${news[0]!.headline.slice(0, 60)}"`);
  } catch (e) { fail(`getNews(${SE_SYMBOL})`, e); }

  try {
    const news = await adapter.getNews(US_SYMBOL, 3);
    if (news.length === 0) warn(`getNews(${US_SYMBOL})`, 'no news returned');
    else pass(`getNews(${US_SYMBOL})`, `${news.length} items | latest: "${news[0]!.headline.slice(0, 60)}"`);
  } catch (e) { fail(`getNews(${US_SYMBOL})`, e); }
}

async function testEvents() {
  section('Company Events (Earnings)');
  const today    = new Date().toISOString().slice(0, 10);
  const sixMonth = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);

  try {
    const events = await adapter.getCompanyEvents([SE_SYMBOL, US_SYMBOL], {
      fromDate: today, toDate: sixMonth, count: 8,
    });
    if (events.length === 0) warn('getCompanyEvents', 'no upcoming events found');
    else {
      pass('getCompanyEvents', `${events.length} events`);
      for (const e of events.slice(0, 4)) {
        console.log(`     ${e.date}  ${e.projected ? '(projected)' : '          '}  ${e.title.slice(0, 50)}`);
      }
    }
  } catch (e) { fail('getCompanyEvents', e); }
}

async function testOverview() {
  section('Company Overview');
  try {
    const ov = await adapter.getCompanyOverview(SE_SYMBOL);
    pass(`getCompanyOverview(${SE_SYMBOL})`, `"${ov.companyName}" | consensus=${ov.consensus} target=${ov.targetPrice} PE=${ov.pe}`);
  } catch (e) { fail(`getCompanyOverview(${SE_SYMBOL})`, e); }

  try {
    const ov = await adapter.getCompanyOverview(US_SYMBOL);
    pass(`getCompanyOverview(${US_SYMBOL})`, `"${ov.companyName}" | consensus=${ov.consensus} target=${ov.targetPrice?.toFixed(0)} PE=${ov.pe}`);
  } catch (e) { fail(`getCompanyOverview(${US_SYMBOL})`, e); }
}

async function testFinancials() {
  section('Financial Facts');
  try {
    const facts = await adapter.getFinancialFacts(SE_SYMBOL, {
      factNames: ['SALES', 'OPER_MGN', 'EPS_BASIC'], resolution: 'YEAR', totalValues: 4, totalEstimates: 2,
    });
    if (facts.length === 0) warn(`getFinancialFacts(${SE_SYMBOL})`, 'no data returned');
    else {
      pass(`getFinancialFacts(${SE_SYMBOL})`, `${facts.length} metrics`);
      for (const f of facts) {
        const latest = f.periods[f.periods.length - 1];
        console.log(`     ${f.factName.padEnd(20)} ${latest ? `${latest.date.slice(0,4)}: ${latest.value.toFixed(2)} ${f.unit}${latest.isEstimate ? ' (est)' : ''}` : 'no data'}`);
      }
    }
  } catch (e) { fail(`getFinancialFacts(${SE_SYMBOL})`, e); }
}

async function testOrderBook() {
  section('Order Book');
  try {
    const ob = await adapter.getOrderBook(SE_SYMBOL, 1);
    pass(`getOrderBook(${SE_SYMBOL}) L1`, `${ob.bids.length} bids, ${ob.asks.length} asks | best bid=${ob.bids[0]?.price} ask=${ob.asks[0]?.price}`);
  } catch (e) { fail(`getOrderBook(${SE_SYMBOL}) L1`, e); }

  try {
    const ob = await adapter.getOrderBook(SE_SYMBOL, 5);
    pass(`getOrderBook(${SE_SYMBOL}) L2`, `${ob.bids.length} bid levels, ${ob.asks.length} ask levels`);
  } catch (e) { fail(`getOrderBook(${SE_SYMBOL}) L2`, e); }
}

async function testTrades() {
  section('Recent Trades');
  try {
    const trades = await adapter.getRecentTrades(SE_SYMBOL);
    if (trades.length === 0) warn(`getRecentTrades(${SE_SYMBOL})`, 'no trades (market may be closed)');
    else pass(`getRecentTrades(${SE_SYMBOL})`, `${trades.length} trades | latest: price=${trades[0]!.price} vol=${trades[0]!.volume} at ${trades[0]!.timestamp.toISOString().slice(11,19)}`);
  } catch (e) { fail(`getRecentTrades(${SE_SYMBOL})`, e); }
}

async function testHealthCheck() {
  section('Health Check');
  try {
    const ok = await adapter.healthCheck();
    if (ok) pass('healthCheck', 'OK');
    else fail('healthCheck', new Error('returned false'));
  } catch (e) { fail('healthCheck', e); }
}

// ── Runner ────────────────────────────────────────────────────────────────────

const ALL_TESTS: Record<string, () => Promise<void>> = {
  discovery:  testDiscovery,
  quote:      testQuote,
  bars:       testBars,
  news:       testNews,
  events:     testEvents,
  overview:   testOverview,
  financials: testFinancials,
  orderbook:  testOrderBook,
  trades:     testTrades,
  health:     testHealthCheck,
};

async function main() {
  const arg = process.argv[2] ?? 'all';

  console.log(`${BOLD}Montrose API Test Client${RESET}`);
  console.log(`Adapter: ${adapter.name}`);
  console.log(`Test:    ${arg}`);

  const start = Date.now();

  if (arg === 'all') {
    for (const fn of Object.values(ALL_TESTS)) {
      await fn();
    }
  } else {
    const fn = ALL_TESTS[arg];
    if (!fn) {
      console.error(`Unknown test "${arg}". Available: ${Object.keys(ALL_TESTS).join(', ')}, all`);
      process.exit(1);
    }
    await fn();
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`\n${'─'.repeat(52)}`);
  console.log(`${GREEN} ${passed} passed  ${failed > 0 ? `${RED} ${failed} failed` : ''}  (${elapsed}s)`);

  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
