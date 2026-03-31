// ─────────────────────────────────────────────────────────────────────────────
// Position Sizing — Kelly Criterion, Fixed-Fractional
//
// Pure functions: inputs → recommended position size.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Kelly Criterion — optimal fraction of capital to bet.
 *
 * @param winRate - Probability of winning (0 to 1)
 * @param avgWin - Average win amount (or win-to-loss ratio if avgLoss = 1)
 * @param avgLoss - Average loss amount (positive number)
 * @returns Recommended fraction of capital (0 to 1). Clamped to [0, 1].
 *
 * Formula: f* = (p * b - q) / b
 * where p = winRate, q = 1 - p, b = avgWin / avgLoss
 */
export function kellyCriterion(
  winRate: number,
  avgWin: number,
  avgLoss: number,
): number {
  if (avgLoss <= 0 || avgWin <= 0 || winRate < 0 || winRate > 1) return 0;

  const b = avgWin / avgLoss;
  const q = 1 - winRate;
  const kelly = (winRate * b - q) / b;

  return Math.max(0, Math.min(1, kelly));
}

/**
 * Half-Kelly — a more conservative variant of Kelly Criterion.
 * Used in practice because full Kelly is too aggressive.
 */
export function halfKelly(
  winRate: number,
  avgWin: number,
  avgLoss: number,
): number {
  return kellyCriterion(winRate, avgWin, avgLoss) / 2;
}

/**
 * Fixed-fractional position sizing.
 *
 * @param accountEquity - Total account equity
 * @param riskPct - Maximum risk per trade as fraction (e.g. 0.02 = 2%)
 * @param entryPrice - Planned entry price
 * @param stopPrice - Planned stop-loss price
 * @returns Number of shares/units to trade, and the dollar risk.
 */
export interface FixedFractionalResult {
  shares: number;
  dollarRisk: number;
  positionValue: number;
  positionPct: number;
}

export function fixedFractional(
  accountEquity: number,
  riskPct: number,
  entryPrice: number,
  stopPrice: number,
): FixedFractionalResult {
  if (accountEquity <= 0 || entryPrice <= 0 || stopPrice <= 0 || riskPct <= 0) {
    return { shares: 0, dollarRisk: 0, positionValue: 0, positionPct: 0 };
  }

  const riskPerShare = Math.abs(entryPrice - stopPrice);
  if (riskPerShare === 0) {
    return { shares: 0, dollarRisk: 0, positionValue: 0, positionPct: 0 };
  }

  const dollarRisk = accountEquity * riskPct;
  const shares = Math.floor(dollarRisk / riskPerShare);
  const positionValue = shares * entryPrice;
  const positionPct = positionValue / accountEquity;

  return { shares, dollarRisk, positionValue, positionPct };
}

/**
 * Maximum shares given a position size limit (% of equity).
 *
 * @param accountEquity - Total account equity
 * @param maxPositionPct - Maximum position size as fraction (e.g. 0.10 = 10%)
 * @param entryPrice - Planned entry price
 * @returns Maximum shares allowed
 */
export function maxSharesByPositionLimit(
  accountEquity: number,
  maxPositionPct: number,
  entryPrice: number,
): number {
  if (accountEquity <= 0 || entryPrice <= 0 || maxPositionPct <= 0) return 0;
  return Math.floor((accountEquity * maxPositionPct) / entryPrice);
}
