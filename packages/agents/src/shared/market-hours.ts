import { TradingCalendar } from '@finai/calendar';
import type { ExchangeCode } from '@finai/shared-types';

const EXCHANGE_TO_MIC: Record<string, ExchangeCode> = {
  XNYS: 'XNYS', XNAS: 'XNAS', XSTO: 'XSTO', XNGM: 'XNGM',
  XCSE: 'XCSE', XOSE: 'XOSE',
  // Country codes map to their primary exchange
  US: 'XNYS', SE: 'XSTO', DK: 'XCSE', NO: 'XOSE',
};

export function isExchangeOpen(exchange: string, now = new Date()): boolean {
  const mic = EXCHANGE_TO_MIC[exchange.toUpperCase()];
  if (!mic) return true; // unknown exchange — assume open to be safe
  try {
    const cal = new TradingCalendar(mic);
    const status = cal.getSessionStatus(now);
    return status.isOpen || status.sessionType === 'pre_market';
  } catch {
    return true;
  }
}

export function getOpenExchanges(now = new Date()): ExchangeCode[] {
  const active = (process.env['ACTIVE_EXCHANGES'] ?? 'XSTO').split(',').map(e => e.trim());
  return active.filter(ex => isExchangeOpen(ex, now)) as ExchangeCode[];
}
