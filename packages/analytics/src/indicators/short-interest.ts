// ─────────────────────────────────────────────────────────────────────────────
// Short Interest Indicators — squeeze detection and coverage analysis
//
// Pure functions: input values → output values. No side effects.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Calculate a squeeze score from 0 to 10 based on short interest, RSI, and volume.
 *
 * The score combines three factors:
 * - Short interest percentage: higher SI = more squeeze potential (0-4 points)
 * - RSI oversold bounce: RSI rising from oversold = squeeze fuel (0-3 points)
 * - Volume ratio: above-average volume = institutional interest (0-3 points)
 *
 * @param shortInterestPct - Short interest as percentage of float (e.g. 15 for 15%)
 * @param rsi - Current RSI value (0-100)
 * @param volumeRatio - Current volume / average volume (e.g. 2.0 = 2x average)
 * @returns Squeeze score from 0 to 10
 */
export function calculateSqueezeScore(
  shortInterestPct: number,
  rsi: number,
  volumeRatio: number,
): number {
  // Short interest component (0-4 points)
  // 0% → 0, 5% → 1, 10% → 2, 20% → 3, 30%+ → 4
  let siScore: number;
  if (shortInterestPct >= 30) siScore = 4;
  else if (shortInterestPct >= 20) siScore = 3;
  else if (shortInterestPct >= 10) siScore = 2;
  else if (shortInterestPct >= 5) siScore = 1;
  else siScore = shortInterestPct / 5; // linear 0-1 for < 5%

  // RSI component (0-3 points)
  // RSI < 30 (oversold) or RSI crossing above 30 = high squeeze potential
  // RSI 30-40 = moderate, RSI 40-50 = some, RSI > 50 = low squeeze fuel
  let rsiScore: number;
  if (rsi <= 25) rsiScore = 3;
  else if (rsi <= 30) rsiScore = 2.5;
  else if (rsi <= 35) rsiScore = 2;
  else if (rsi <= 40) rsiScore = 1.5;
  else if (rsi <= 50) rsiScore = 1;
  else if (rsi <= 60) rsiScore = 0.5;
  else rsiScore = 0; // high RSI = no squeeze fuel

  // Volume component (0-3 points)
  // 1x → 0, 1.5x → 1, 2x → 2, 3x+ → 3
  let volScore: number;
  if (volumeRatio >= 3) volScore = 3;
  else if (volumeRatio >= 2) volScore = 2;
  else if (volumeRatio >= 1.5) volScore = 1;
  else volScore = Math.max(0, (volumeRatio - 1) * 2); // linear 0-1 for 1x-1.5x

  const raw = siScore + rsiScore + volScore;
  return Math.min(10, Math.max(0, Math.round(raw * 10) / 10));
}

/**
 * Calculate days to cover based on short shares and average daily volume.
 *
 * Days to cover = short shares outstanding / average daily volume.
 * Higher values indicate shorts would take longer to close, increasing squeeze risk.
 *
 * @param shortShares - Total number of shares sold short
 * @param avgDailyVolume - Average daily trading volume
 * @returns Number of days to cover all short positions
 */
export function calculateDaysToCover(
  shortShares: number,
  avgDailyVolume: number,
): number {
  if (avgDailyVolume <= 0) return Infinity;
  if (shortShares <= 0) return 0;
  return Math.round((shortShares / avgDailyVolume) * 100) / 100;
}

/**
 * Determine if a stock is a short squeeze candidate.
 *
 * Default thresholds:
 * - Short interest > 10% of float
 * - RSI < 40 (oversold territory)
 * - Volume > 1.5x average
 * - Combined squeeze score > threshold (default 5.0)
 *
 * @param shortInterestPct - Short interest as percentage of float
 * @param rsi - Current RSI value (0-100)
 * @param volumeRatio - Current volume / average volume
 * @param threshold - Minimum squeeze score to qualify (default 5.0)
 * @returns True if the stock meets squeeze candidate criteria
 */
export function isSqueezeCandidate(
  shortInterestPct: number,
  rsi: number,
  volumeRatio: number,
  threshold = 5.0,
): boolean {
  const score = calculateSqueezeScore(shortInterestPct, rsi, volumeRatio);
  return score >= threshold;
}
