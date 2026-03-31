// ─────────────────────────────────────────────────────────────────────────────
// Multi-Tranche P&L Calculation — Gap #14
//
// Handles multiple partial fills (tranches) on both entry and exit sides,
// computing accurate composite P&L using weighted averages.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single tranche (partial fill) with quantity and price.
 */
export interface TrancheEntry {
  quantity: number;
  price: number;
}

/**
 * Composite P&L result across multiple tranches.
 */
export interface TranchePnL {
  /** Total cost basis (sum of entry quantity * entry price for each tranche) */
  totalCostBasis: number;
  /** Total proceeds from exits (sum of exit quantity * exit price for each tranche) */
  totalProceeds: number;
  /** Net P&L in absolute terms (totalProceeds - totalCostBasis) */
  netPnl: number;
  /** Net P&L as a percentage of cost basis */
  netPnlPct: number;
  /** Weighted average entry price */
  weightedAvgEntry: number;
  /** Weighted average exit price */
  weightedAvgExit: number;
}

/**
 * Calculate composite P&L from multiple entry and exit tranches.
 *
 * Uses a weighted average approach:
 * - weightedAvgEntry = sum(qty_i * price_i) / sum(qty_i) for entries
 * - weightedAvgExit  = sum(qty_j * price_j) / sum(qty_j) for exits
 * - P&L is computed on the matched (closed) quantity only
 *
 * @param entries - Array of entry tranches (buys for long positions)
 * @param exits   - Array of exit tranches (sells for long positions)
 * @returns Composite P&L breakdown
 */
export function calculateCompositePnl(
  entries: TrancheEntry[],
  exits: TrancheEntry[],
): TranchePnL {
  // Handle edge cases
  if (entries.length === 0) {
    return {
      totalCostBasis: 0,
      totalProceeds: 0,
      netPnl: 0,
      netPnlPct: 0,
      weightedAvgEntry: 0,
      weightedAvgExit: 0,
    };
  }

  // Calculate weighted average entry price
  let totalEntryQty = 0;
  let totalCostBasis = 0;
  for (const entry of entries) {
    totalEntryQty += entry.quantity;
    totalCostBasis += entry.quantity * entry.price;
  }
  const weightedAvgEntry = totalEntryQty > 0 ? totalCostBasis / totalEntryQty : 0;

  // Calculate weighted average exit price
  let totalExitQty = 0;
  let totalProceeds = 0;
  for (const exit of exits) {
    totalExitQty += exit.quantity;
    totalProceeds += exit.quantity * exit.price;
  }
  const weightedAvgExit = totalExitQty > 0 ? totalProceeds / totalExitQty : 0;

  // P&L is computed only on the matched (closed) quantity
  // The matched quantity is the minimum of total entries and total exits
  const matchedQty = Math.min(totalEntryQty, totalExitQty);

  // Cost basis for the matched portion (using weighted average entry)
  const matchedCostBasis = matchedQty * weightedAvgEntry;
  // Proceeds for the matched portion (using weighted average exit)
  const matchedProceeds = matchedQty * weightedAvgExit;

  const netPnl = matchedProceeds - matchedCostBasis;
  const netPnlPct = matchedCostBasis > 0 ? (netPnl / matchedCostBasis) * 100 : 0;

  return {
    totalCostBasis: matchedCostBasis,
    totalProceeds: matchedProceeds,
    netPnl,
    netPnlPct,
    weightedAvgEntry,
    weightedAvgExit,
  };
}
