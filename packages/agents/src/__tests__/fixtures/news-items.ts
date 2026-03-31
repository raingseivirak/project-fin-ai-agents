/**
 * News item fixtures for tests.
 */

import type { NewsItem } from '@finai/shared-types';

export const NEWS_ITEMS: NewsItem[] = [
  {
    id: 'n-1', headline: 'Apple reports record Q1 revenue driven by iPhone sales',
    summary: 'Apple Inc. posted record first-quarter revenue of $124.3 billion.',
    source: 'Reuters', symbols: ['AAPL'], sentiment: 'POSITIVE', score: 0.8,
    url: 'https://reuters.com/apple-q1', publishedAt: new Date('2026-03-27T12:00:00Z'),
  },
  {
    id: 'n-2', headline: 'Ericsson secures 5G deal with Deutsche Telekom',
    summary: 'Ericsson AB has been awarded a multi-year 5G infrastructure contract.',
    source: 'Finwire', symbols: ['ERIC-B'], sentiment: 'POSITIVE', score: 0.6,
    url: 'https://finwire.se/ericsson-dt', publishedAt: new Date('2026-03-27T08:30:00Z'),
  },
  {
    id: 'n-3', headline: 'Oil prices fall on OPEC+ supply uncertainty',
    summary: 'Brent crude dropped 2% amid concerns over OPEC+ production quotas.',
    source: 'Bloomberg', symbols: ['XOM'], sentiment: 'NEGATIVE', score: -0.5,
    url: 'https://bloomberg.com/oil-opec', publishedAt: new Date('2026-03-27T13:00:00Z'),
  },
  {
    id: 'n-4', headline: 'Swedish inflation falls to 1.8%, below expectations',
    summary: 'CPI data came in below the Riksbank\'s 2% target.',
    source: 'Nordnet', symbols: [], sentiment: 'NEUTRAL', score: 0.1,
    publishedAt: new Date('2026-03-27T07:00:00Z'),
  },
  {
    id: 'n-5', headline: 'Volvo reports strong truck orders in Europe',
    summary: 'Volvo Group sees a 15% increase in European truck orders.',
    source: 'Finwire', symbols: ['VOLV-B'], sentiment: 'POSITIVE', score: 0.7,
    url: 'https://finwire.se/volvo-trucks', publishedAt: new Date('2026-03-27T09:00:00Z'),
  },
];

export const US_NEWS = NEWS_ITEMS.filter(n =>
  n.symbols.some(s => ['AAPL', 'MSFT', 'XOM'].includes(s)) || n.symbols.length === 0,
);

export const SE_NEWS = NEWS_ITEMS.filter(n =>
  n.symbols.some(s => ['ERIC-B', 'VOLV-B', 'ESSITY-A'].includes(s)) || n.symbols.length === 0,
);
