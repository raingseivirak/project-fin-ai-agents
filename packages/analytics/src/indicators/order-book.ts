// ─────────────────────────────────────────────────────────────────────────────
// Order Book / Level 2 Indicators — depth analysis and imbalance detection
//
// Pure functions: input order book levels → output metrics. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

export interface BookLevel {
  price: number;
  quantity: number;
}

export interface SpreadResult {
  absolute: number;
  percentage: number;
}

export interface LargeOrderDetection {
  side: 'bid' | 'ask';
  price: number;
  quantity: number;
}

/**
 * Calculate the bid/ask volume imbalance ratio.
 *
 * Ratio > 1 indicates more buying pressure (bullish).
 * Ratio < 1 indicates more selling pressure (bearish).
 * Ratio = 1 indicates balanced order book.
 *
 * @param bids - Array of bid levels (price + quantity)
 * @param asks - Array of ask levels (price + quantity)
 * @returns Imbalance ratio (totalBidVolume / totalAskVolume)
 */
export function calculateBidAskImbalance(
  bids: BookLevel[],
  asks: BookLevel[],
): number {
  const totalBidVolume = bids.reduce((sum, level) => sum + level.quantity, 0);
  const totalAskVolume = asks.reduce((sum, level) => sum + level.quantity, 0);

  if (totalAskVolume === 0) {
    return totalBidVolume > 0 ? Infinity : 1;
  }

  return Math.round((totalBidVolume / totalAskVolume) * 1000) / 1000;
}

/**
 * Calculate the bid-ask spread in both absolute and percentage terms.
 *
 * @param bestBid - Highest bid price
 * @param bestAsk - Lowest ask price
 * @returns Object with absolute spread and percentage spread
 */
export function calculateSpread(
  bestBid: number,
  bestAsk: number,
): SpreadResult {
  const absolute = Math.round((bestAsk - bestBid) * 10000) / 10000;
  const midpoint = (bestBid + bestAsk) / 2;
  const percentage = midpoint > 0
    ? Math.round((absolute / midpoint) * 10000) / 10000
    : 0;

  return { absolute, percentage };
}

/**
 * Detect large orders (walls) in the order book that may act as
 * support/resistance levels.
 *
 * A "large order" is defined as one whose quantity exceeds the median
 * quantity of all levels by a given multiplier threshold.
 *
 * @param levels - All order book levels (both bids and asks with side info)
 * @param bids - Bid levels
 * @param asks - Ask levels
 * @param threshold - Multiplier above median to consider "large" (default 3)
 * @returns Array of detected large orders with side, price, and quantity
 */
export function detectLargeOrders(
  bids: BookLevel[],
  asks: BookLevel[],
  threshold = 3,
): LargeOrderDetection[] {
  const allLevels = [
    ...bids.map((b) => ({ ...b, side: 'bid' as const })),
    ...asks.map((a) => ({ ...a, side: 'ask' as const })),
  ];

  if (allLevels.length === 0) return [];

  // Calculate median quantity
  const quantities = allLevels.map((l) => l.quantity).sort((a, b) => a - b);
  const mid = Math.floor(quantities.length / 2);
  const median = quantities.length % 2 === 0
    ? (quantities[mid - 1]! + quantities[mid]!) / 2
    : quantities[mid]!;

  if (median === 0) return [];

  const cutoff = median * threshold;

  return allLevels
    .filter((level) => level.quantity >= cutoff)
    .map((level) => ({
      side: level.side,
      price: level.price,
      quantity: level.quantity,
    }))
    .sort((a, b) => b.quantity - a.quantity);
}
