// ─────────────────────────────────────────────────────────────────────────────
// Risk Metrics — Max Drawdown, Sharpe Ratio, Sortino Ratio
//
// Pure functions: input arrays of returns/equity → output numbers.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maximum Drawdown from an equity curve (array of portfolio values).
 * Returns the max drawdown as a positive fraction (e.g. 0.15 = 15% drawdown).
 */
export function maxDrawdown(equityCurve: number[]): number {
  if (equityCurve.length < 2) return 0;

  let peak = equityCurve[0]!;
  let maxDD = 0;

  for (let i = 1; i < equityCurve.length; i++) {
    const value = equityCurve[i]!;
    if (value > peak) {
      peak = value;
    }
    const dd = (peak - value) / peak;
    if (dd > maxDD) {
      maxDD = dd;
    }
  }

  return maxDD;
}

/**
 * Maximum Drawdown from an equity curve — returns the drawdown details.
 */
export interface DrawdownInfo {
  maxDrawdownPct: number;
  peakIndex: number;
  troughIndex: number;
  recoveryIndex: number | null; // null if still in drawdown
}

export function drawdownAnalysis(equityCurve: number[]): DrawdownInfo {
  if (equityCurve.length < 2) {
    return { maxDrawdownPct: 0, peakIndex: 0, troughIndex: 0, recoveryIndex: null };
  }

  let peak = equityCurve[0]!;
  let peakIdx = 0;
  let maxDD = 0;
  let bestPeakIdx = 0;
  let bestTroughIdx = 0;

  for (let i = 1; i < equityCurve.length; i++) {
    const value = equityCurve[i]!;
    if (value > peak) {
      peak = value;
      peakIdx = i;
    }
    const dd = (peak - value) / peak;
    if (dd > maxDD) {
      maxDD = dd;
      bestPeakIdx = peakIdx;
      bestTroughIdx = i;
    }
  }

  // Find recovery point (first time equity equals or exceeds the peak after the trough)
  let recoveryIdx: number | null = null;
  const peakValue = equityCurve[bestPeakIdx]!;
  for (let i = bestTroughIdx + 1; i < equityCurve.length; i++) {
    if (equityCurve[i]! >= peakValue) {
      recoveryIdx = i;
      break;
    }
  }

  return {
    maxDrawdownPct: maxDD,
    peakIndex: bestPeakIdx,
    troughIndex: bestTroughIdx,
    recoveryIndex: recoveryIdx,
  };
}

/**
 * Sharpe Ratio
 * @param returns - Array of periodic returns (e.g. daily returns as decimals: 0.01 = 1%)
 * @param riskFreeRate - Risk-free rate for the same period (e.g. daily: ~0.0002 for 5% annual)
 * @returns Sharpe ratio (annualized if periodsPerYear is provided)
 */
export function sharpeRatio(
  returns: number[],
  riskFreeRate = 0,
  periodsPerYear = 252,
): number {
  if (returns.length < 2) return 0;

  const excessReturns = returns.map((r) => r - riskFreeRate);
  const mean = excessReturns.reduce((a, b) => a + b, 0) / excessReturns.length;
  const variance =
    excessReturns.reduce((s, r) => s + (r - mean) ** 2, 0) /
    (excessReturns.length - 1);
  const stdDev = Math.sqrt(variance);

  if (stdDev === 0) return 0;

  // Annualize
  return (mean / stdDev) * Math.sqrt(periodsPerYear);
}

/**
 * Sortino Ratio — like Sharpe but only penalizes downside volatility.
 * @param returns - Array of periodic returns
 * @param riskFreeRate - Risk-free rate for the same period
 * @param periodsPerYear - Number of periods per year for annualization
 */
export function sortinoRatio(
  returns: number[],
  riskFreeRate = 0,
  periodsPerYear = 252,
): number {
  if (returns.length < 2) return 0;

  const excessReturns = returns.map((r) => r - riskFreeRate);
  const mean = excessReturns.reduce((a, b) => a + b, 0) / excessReturns.length;

  // Downside deviation: only negative excess returns
  const downsideSquares = excessReturns
    .filter((r) => r < 0)
    .map((r) => r ** 2);

  if (downsideSquares.length === 0) return mean > 0 ? Infinity : 0;

  const downsideVariance =
    downsideSquares.reduce((a, b) => a + b, 0) / excessReturns.length;
  const downsideDev = Math.sqrt(downsideVariance);

  if (downsideDev === 0) return 0;

  return (mean / downsideDev) * Math.sqrt(periodsPerYear);
}

/**
 * Profit Factor — gross profits / gross losses.
 */
export function profitFactor(returns: number[]): number {
  let grossProfit = 0;
  let grossLoss = 0;

  for (const r of returns) {
    if (r > 0) grossProfit += r;
    else if (r < 0) grossLoss += Math.abs(r);
  }

  if (grossLoss === 0) return grossProfit > 0 ? Infinity : 0;
  return grossProfit / grossLoss;
}
