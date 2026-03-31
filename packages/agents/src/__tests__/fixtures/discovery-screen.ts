/**
 * Discovery screen fixtures for tests.
 * Simulates results from Montrose/Nordnet discovery screen API.
 */

import type { DiscoveryScreenResult } from '@finai/market-data';

export const DISCOVERY_SCREEN_US: DiscoveryScreenResult[] = [
  {
    orderbookId: 1001, symbol: 'AAPL', name: 'Apple Inc.',
    countryCode: 'US', currency: 'USD',
    performance1d: 0.012, performanceYtd: 0.08, performance1y: 0.25,
    marketCap: 2_800_000, volume: 52_000_000,
  },
  {
    orderbookId: 1002, symbol: 'MSFT', name: 'Microsoft Corporation',
    countryCode: 'US', currency: 'USD',
    performance1d: -0.005, performanceYtd: 0.12, performance1y: 0.30,
    marketCap: 3_100_000, volume: 18_000_000,
  },
  {
    orderbookId: 1003, symbol: 'XOM', name: 'Exxon Mobil Corporation',
    countryCode: 'US', currency: 'USD',
    performance1d: -0.018, performanceYtd: -0.05, performance1y: 0.02,
    marketCap: 480_000, volume: 11_000_000,
  },
  {
    orderbookId: 1004, symbol: 'NVDA', name: 'NVIDIA Corporation',
    countryCode: 'US', currency: 'USD',
    performance1d: 0.035, performanceYtd: 0.45, performance1y: 0.90,
    marketCap: 2_500_000, volume: 45_000_000,
  },
  {
    orderbookId: 1005, symbol: 'JPM', name: 'JPMorgan Chase & Co.',
    countryCode: 'US', currency: 'USD',
    performance1d: 0.008, performanceYtd: 0.15, performance1y: 0.40,
    marketCap: 550_000, volume: 8_000_000,
  },
];

export const DISCOVERY_SCREEN_SE: DiscoveryScreenResult[] = [
  {
    orderbookId: 2001, symbol: 'ERIC-B', name: 'Telefonaktiebolaget LM Ericsson',
    countryCode: 'SE', currency: 'SEK',
    performance1d: 0.015, performanceYtd: 0.10, performance1y: 0.35,
    marketCap: 280_000, volume: 3_200_000,
  },
  {
    orderbookId: 2002, symbol: 'VOLV-B', name: 'AB Volvo',
    countryCode: 'SE', currency: 'SEK',
    performance1d: 0.022, performanceYtd: 0.06, performance1y: 0.18,
    marketCap: 540_000, volume: 2_800_000,
  },
  {
    orderbookId: 2003, symbol: 'ESSITY-A', name: 'Essity AB',
    countryCode: 'SE', currency: 'SEK',
    performance1d: -0.008, performanceYtd: -0.02, performance1y: 0.05,
    marketCap: 190_000, volume: 1_500_000,
  },
  {
    orderbookId: 2004, symbol: 'SEB-A', name: 'Skandinaviska Enskilda Banken',
    countryCode: 'SE', currency: 'SEK',
    performance1d: 0.005, performanceYtd: 0.20, performance1y: 0.42,
    marketCap: 310_000, volume: 4_100_000,
  },
];

export const DISCOVERY_SCREEN_ALL = [...DISCOVERY_SCREEN_US, ...DISCOVERY_SCREEN_SE];
