# FinAI v2 — Scenario Walkthroughs & Gap Analysis

> Each scenario traces the full agent interaction chain from trigger to outcome, as if watching the system run in real-time. Gaps are called out inline and consolidated at the end.

---

## Scenario 1: Morning Routine → First Trade of the Day

**Context:** No open positions. One active goal: "XSTO momentum plays." It's 06:30 CET, XSTO opens at 09:00.

```
06:30  OvernightIntelligenceAgent wakes up (scheduled, triggered by market phase = CLOSED)
       Reads: overnight S&P futures, OMX futures, global markets (Tokyo, London open)
       Reads: USD/SEK, EUR/SEK from Riksbank feed
       Reads: news from past 8 hours (Nordnet news + Di.se RSS + Google News)
       Reads: any earnings released overnight (US after-hours)
       Output → OvernightBriefing { marketMood, fxMoves, keyHeadlines, earningsResults }

07:00  MorningGameplanAgent runs
       Reads: OvernightBriefing
       Reads: FI short data (yesterday 15:30 release)
       Reads: EarningsCalendar (today + next 3 days for watchlist symbols)
       Reads: MacroCalendar (Riksbank meeting? FOMC? Swedish SCB data?)
       Reads: yesterday's SessionReview (what worked/failed, standing lessons)
       Reads: active goal parameters
       LLM call (claude-sonnet — strategic_reasoning)
       Output → DailyGameplan {
         bias: 'BULL',
         biasRationale: 'Futures +0.4%, OMX above 200-day MA, no macro risk today',
         topSetups: ['ERIC B ORB watch', 'VOLV B pullback to support'],
         ifThenRules: [
           'If OMXS30 opens below 2390 → switch to NEUTRAL, reduce sizes 50%',
           'If VIX spikes above 20 → go defensive immediately'
         ],
         maxDailyLoss: 2000,   // SEK
         riskAppetite: 'FULL',
         avoidList: ['SAND — earnings in 2 days, too risky']
       }
       ✅ Gameplan stored in DB, visible in dashboard

08:00  PreMarketScannerAgent runs (XSTO pre-market)
       Reads: Shareville trending stocks
       Reads: Avanza most-watched this morning
       Reads: Nordnet pre-market activity
       Reads: any overnight gap candidates (price vs yesterday close)
       Output → ScanResults { gapCandidates: [], trendingOnSocial: ['ERIC B', 'KINV B'], volumeLeaders: [] }

08:45  TechnicalAnalystAgent runs on top 5 watchlist symbols (parallel)
       For each symbol: fetches OHLCV daily + 1h + 15m bars
       Calculates: key levels (prev day H/L, VWAP, pivot, support/resistance)
       Calculates: RSI, MACD, Bollinger, ATR
       Computes: multi-timeframe alignment score
       Output → TechnicalBriefing per symbol, stored in DB

       ⚠️  GAP #1: Who triggers the 08:45 pre-open technical run?
           The market phase is still CLOSED at 08:45 (XSTO opens 09:00).
           Need a PRE_MARKET_PREP phase that starts 15 min before open.
           Phase transition: CLOSED → PRE_MARKET_PREP (at 08:45) → MARKET_OPEN (at 09:00)

09:00  XSTO opens → MarketOpenedEvent fired
       Phase transitions: PRE_MARKET_PREP → MARKET_OPEN
       MarketContextAgent activates fully (was in standby)
       PortfolioMonitorAgent activates (no positions to watch yet, but monitors index)
       WatchlistMonitorAgent activates ← starts watching entry trigger levels

       ⚠️  GAP #2: WatchlistMonitorAgent does not exist in the current agent roster.
           Position Monitor watches HELD positions. But who watches ENTRY triggers
           on watchlist symbols? If ERIC B needs to break above 96.20, something
           must watch for that price level continuously.
           → Need: WatchlistMonitorAgent (always-on, polls watchlist symbols on same
             tick schedule as PositionMonitor, fires EntryTriggerEvent when level crossed)

09:00–09:30  OBSERVATION PHASE — no trades
       MarketContextAgent: tracks OMXS30 direction, A/D ratio, VIX
       TechnicalAnalyst: observes opening range formation (first 30 min H/L = ORB)
       RiskGuard: MARKET_OPEN phase rule active — no new entries for 30 min

       ⚠️  GAP #3: The "no trades in first 30 min" rule is mentioned in the trader
           mindset section but never formally encoded. Where does it live?
           → Add to RiskGuard as a configurable MarketPhaseRule:
             { phase: MARKET_OPEN, durationMinutes: 30, rule: NO_NEW_ENTRIES }

09:30  Opening range established
       TechnicalAnalystAgent: "ERIC B ORB: high 96.20, low 94.80. ATR 1.40. VWAP 95.70."
       WatchlistMonitorAgent: sets price alert: ERIC B entry trigger = 96.25 (above ORB high with buffer)

09:47  ERIC B crosses 96.25 on volume 2.1x average
       WatchlistMonitorAgent fires: EntryTriggerEvent { symbol: 'ERIC B', price: 96.27, volume: 'HIGH' }

       HypothesisAgent receives event
       Reads: TechnicalBriefing (already computed at 08:45), social signal, gameplan
       LLM: "ORB breakout confirmed with volume. Gameplan says ERIC B is top setup.
              Timeframe alignment: 4/5. Thesis: momentum continuation post Q4 beat."
       Output → TradeHypothesis { direction: LONG, entryZone: '96.20–96.40',
                                   stop: 94.70 (below ORB low), target1: 99.00,
                                   target2: 101.50, confidence: 0.81, pattern: 'ORB_BREAKOUT' }

       SignalScorerAgent: scores hypothesis, checks vs gameplan bias ✅, vs avoidList ✅
       Output: Signal approved, score 0.81

       CorrelationCheckerAgent: no open positions → no correlation risk ✅

       RiskGuard (hard):
         - Market hours ✅
         - Phase = INTRADAY_NORMAL (30-min observation passed) ✅
         - Daily loss = 0 ✅
         - Max positions: 0/5 ✅
       RiskGuard (soft/LLM):
         - Position size: ATR-based = 8,500 SEK (88 shares @ 96.27) ✅
         - Risk amount: 88 × (96.27 - 94.70) = 138 SEK ✅
       Output: APPROVED

       EntryTimingAgent: "Price just broke — enter at market now, don't wait"
       BrokerRouterAgent: ERIC B is XSTO → route to Nordnet

       ⚠️  GAP #4: BrokerRouterAgent needs the exchange→broker routing table
           AND a fallback. If Nordnet session is expired at this moment,
           what happens? Currently: order fails silently.
           → Need: BrokerRouter to check broker health before routing.
             If primary broker unavailable: try backup broker (Avanza/Mock),
             AND emit CriticalAlert to user immediately.

       ExecutionAgent: submits BUY 88 ERIC B @ market to Nordnet
       OrderStateManager: PENDING → SUBMITTED → FILLED @ 96.30

       ⚠️  GAP #5: OrderStateManager is not in the architecture.
           Orders need a proper state machine: PENDING → SUBMITTED →
           PARTIAL_FILL → FILLED | REJECTED | CANCELLED | EXPIRED
           Each transition is an event. PositionMonitor only activates
           once order reaches FILLED state.
           → Add OrderStateManager as a core service (not an agent — it's deterministic)

       Trade created in DB. PositionMonitor picks up new position.
       User sees in Live Activity Feed:
         ✅ "Bought 88 ERIC B @ 96.30. Stop: 94.70. Target 1: 99.00. Risk: 141 SEK."
```

**Gaps found in Scenario 1:** #1 (PRE_MARKET_PREP phase), #2 (WatchlistMonitorAgent), #3 (ORB no-trade rule encoding), #4 (BrokerRouter health check + fallback), #5 (OrderStateManager)

---

## Scenario 2: Breaking News on a Held Position

**Context:** ERIC B position is open, entered at 96.30, currently at 97.80 (+1.6%). Time: 11:15.

```
11:15  NewsWatcherAgent (polls every 2 min for held symbols)
       Finds headline: "Ericsson varnar för svagare Q1-marginaler" (Nordnet news)
       Sentiment analysis (local Ollama): NEGATIVE, confidence 0.87
       Symbol extraction: maps 'Ericsson' → 'ERIC B' via registry
       Fires: BreakingNewsEvent { symbol: 'ERIC B', headline: '...',
                                   sentiment: NEGATIVE, urgency: HIGH, source: 'Nordnet' }

       ⚠️  GAP #6: Company → symbol mapping.
           "Ericsson" appears in news, but the symbol is "ERIC B" (or "ERIC A").
           Registry has company name → symbols mapping, but it needs to be bidirectional
           and handle common variations: "Ericsson", "LM Ericsson", "Telefonaktiebolaget".
           → symbol_registry needs a `aliases: string[]` field.
           → NewsWatcher uses alias lookup before emitting events.

11:15  PortfolioMonitorAgent receives BreakingNewsEvent
       Immediately triggers ThesisCheckerAgent for ERIC B (overrides 15-min schedule)

11:15  ThesisCheckerAgent
       Reads: original thesis (stored at trade creation):
         "Q4 earnings beat + ORB breakout with volume. Entry pattern: ORB_BREAKOUT."
       Reads: new headline
       LLM (claude-sonnet — research_analysis):
         "Q1 margin warning is forward-looking and directly contradicts the bullish
          thesis. The Q4 beat was priced in at entry; Q1 warning creates new downside
          risk. Thesis is invalidated. Recommend exit."
       Output → ThesisResult { valid: false, reason: 'Q1 guidance negative',
                                recommendation: 'EXIT_FULL', urgency: 'HIGH' }

11:15  PendingAction created (HIGH priority):
         "ERIC B thesis invalidated — Q1 margin warning. Recommend selling 88 shares
          @ market. Current P&L: +132 SEK. Auto-executes in 45 seconds."
       User notification fired (push + in-app): 🟠 HIGH PRIORITY

       ⚠️  GAP #7: The 30-second auto-execute window from the original plan
           is too short for a user who may not be at their desk.
           "Breaking news" situations are exactly when you might be away.
           → The window should be configurable per action type:
             - STOP_HIT: 0 seconds (instant)
             - THESIS_INVALIDATED: 45 seconds (short — market is moving)
             - TARGET_HIT: 60 seconds (less urgent)
             - ROUTINE_EXIT: 120 seconds (user usually watching)
           → If window expires and user hasn't responded: execute for THESIS_INVALIDATED
             (default safe action is to exit a thesis-dead trade)

11:16  (No user response in 45 seconds — user is on a call)
       ExecutionAgent: SELL 88 ERIC B @ market
       Fill: 97.45 (slight slippage — stock already moving on news)
       Trade closed. P&L: +101 SEK (after slippage from news move)
       SlippageTracker records: expected 97.80, actual 97.45, slippage 0.36%

       ⚠️  GAP #8: The user returns and wants to understand WHY the system sold.
           The Decision Audit must show: News event → Thesis check → LLM reasoning →
           Auto-execution after timeout. The full chain must be queryable.
           This is already in the architecture (Decision Audit Trail) — but the
           BreakingNewsEvent → ThesisCheck → PendingAction linkage must be
           explicitly stored with a shared correlationId.
           → All events in a causal chain share a correlationId field.

       EvaluatorAgent queued (async, runs post-session or immediately if configured)
```

**Gaps found in Scenario 2:** #6 (company→symbol alias mapping), #7 (configurable auto-execute windows), #8 (correlationId on causal event chains)

---

## Scenario 3: Stop-Loss Hit — Hard Exit

**Context:** Different day. VOLV B position, entered at 281.50, stop at 278.00. Market is choppy.

```
14:22  PriceWatcherAgent: polls VOLV B
       Price: 279.80 — not yet at stop

14:23  PriceWatcherAgent: polls VOLV B
       Price: 277.60 — BELOW stop 278.00
       Fires: StopHitEvent { symbol: 'VOLV B', stopPrice: 278.00,
                              currentPrice: 277.60, gapBelow: 0.40 }

       ⚠️  GAP #9: Price gapped through the stop (277.60, not 278.00).
           Stop was at 278.00 but execution will be at market (~277.50 realistically).
           The system must NOT try to sell at exactly 278.00 — it should SELL AT MARKET
           and record the slippage.
           → StopHitEvent must include gapBelow field.
           → ExecutionAgent on StopHitEvent: always MARKET order, never LIMIT.
           → SlippageTracker records stop_price vs fill_price.

14:23  HARD REACTION — no LLM, no approval window, no pending action
       ExecutionAgent: SELL 71 VOLV B @ market immediately
       Fill: 277.40 (2 seconds after event)

       ⚠️  GAP #10: If there's an existing pending order on this position
           (e.g., a partial profit-taking order submitted earlier is still open),
           the stop execution must CANCEL IT FIRST before placing the stop sell.
           Otherwise: two conflicting sell orders, potential oversell.
           → ExecutionAgent on StopHitEvent: first call cancelAllPendingOrders(symbol),
             then place the stop sell. OrderStateManager handles this.

14:23  Trade closed. Loss recorded.
       BadDayProtocol checks: total loss today = 420 SEK.
         → maxDailyLoss = 2000 SEK. 420/2000 = 21%. Protocol not triggered yet.
       SessionReviewAgent updates running stats: 1 loss today.
       User notification: 🔴 CRITICAL "STOP HIT: Sold 71 VOLV B @ 277.40. Loss: -296 SEK."

       ⚠️  GAP #11: After a stop hit, the WatchlistMonitorAgent should
           automatically remove VOLV B from the active watchlist and
           cancel any pending entry orders for VOLV B under the same goal.
           If the thesis is dead enough to stop out, we don't want to re-enter
           5 minutes later automatically.
           → StopHitEvent should trigger: remove symbol from watchlist for N minutes
             (configurable cool-down period, e.g., 60 min).
```

**Gaps found in Scenario 3:** #9 (gap-through-stop handling), #10 (cancel pending orders before stop execution), #11 (post-stop watchlist cooldown)

---

## Scenario 4: Target Hit — Staged Exit Management

**Context:** ERIC B (new position after the morning). Entered 96.30. Now at 99.05, Target 1 = 99.00.

```
13:41  PriceWatcherAgent: ERIC B crosses 99.00
       Fires: TargetHitEvent { symbol: 'ERIC B', target: TARGET_1,
                                price: 99.08, entryPrice: 96.30 }

       This is a SOFT REACTION — LLM evaluates, 60-second approval window.

13:41  PortfolioMonitorAgent receives event
       Current position: 88 shares. Target 1 plan: sell 1/3 (29 shares),
       move stop to breakeven, let 59 shares run to Target 2 (101.50).

       ⚠️  GAP #12: Where is the staged exit plan stored?
           When the trade was opened, the hypothesis defined:
             target1: 99.00, target2: 101.50, exitPlan: { t1: '1/3', t2: '1/3', runner: '1/3' }
           But this exit plan needs to be stored ON THE TRADE RECORD and readable
           by PortfolioMonitor. Currently the trade just has target1 and target2 fields.
           → Trade record needs: exitPlan: ExitPlan { t1Fraction, t2Fraction,
             runnerFraction, trailingStopDistance }

13:41  Pending Action (60s window):
         "ERIC B hit Target 1 (99.00). Plan: sell 29 shares @ 99.08 (+2.9%),
          move stop from 94.70 → 96.30 (breakeven). 59 shares continue to Target 2 (101.50).
          Auto-executes in 60 seconds."

       User approves immediately. (Or auto-executes after 60s.)

13:41  ExecutionAgent: SELL 29 ERIC B @ market. Fill @ 99.05.
       PortfolioMonitorAgent: updates position to 59 shares.
       TrailingStopAgent: moves stop from 94.70 → 96.30 (breakeven).
       User sees: "Sold 29 ERIC B @ 99.05. +2.7%. Stop moved to breakeven. Runner: 59 shares."

       ⚠️  GAP #13: TrailingStopAgent is in the architecture but its trigger
           mechanism isn't defined. It shouldn't wait for a poll — it should
           be triggered by TargetHitEvent directly.
           → TargetHitEvent.T1 → TrailingStopAgent subscribes and moves stop automatically.
           → TrailingStopAgent also handles: "move stop to +2% after target 2 hit."
           → All stop movements are logged as StopAdjustedEvent with reason.

14:55  ERIC B continues rising, now at 101.60. Target 2 = 101.50 hit.
       TargetHitEvent { target: TARGET_2, price: 101.63 }
       Plan: sell another 29 shares, trail remaining 30 shares with 2% trailing stop.

       ExecutionAgent: SELL 29 ERIC B @ 101.60. Fill @ 101.55. +5.4% on this tranche.
       TrailingStopAgent: activates trailing stop on final 30 shares.
         Trailing stop distance: 2% → initial trail stop = 101.55 × 0.98 = 99.52

15:20  ERIC B peaks at 103.20, then pulls back.
       PriceWatcherAgent: price 101.10. Trailing stop was last adjusted to 103.20 × 0.98 = 101.14.
       Price 101.10 < trailing stop 101.14 → fires TrailingStopHitEvent.
       ExecutionAgent: SELL 30 ERIC B @ 101.08.
       Trade fully closed. Total P&L recorded across all 3 tranches.

       ⚠️  GAP #14: P&L calculation across multiple partial fills is non-trivial.
           The trade record needs to aggregate:
           entry cost (88 × 96.30) vs proceeds (29 × 99.05 + 29 × 101.55 + 30 × 101.08).
           Net P&L, commission per tranche, FX adjustment if applicable.
           → TradeService needs a calculateCompositePnl() method that handles
             multi-tranche entries and exits correctly.
```

**Gaps found in Scenario 4:** #12 (exit plan stored on trade), #13 (TrailingStopAgent trigger mechanism), #14 (composite P&L across tranches)

---

## Scenario 5: Scanner Finds an Unexpected Setup Mid-Day

**Context:** 10:30. No active setups from the morning watchlist triggered. ScannerAgent is running.

```
10:31  ScannerAgent (intraday, runs every 5 min)
       Scans: unusual volume, VWAP reclaims, ORB breakouts, social spikes
       Finds: KINV B — volume 3.4x average, price reclaiming VWAP after morning dip,
              Shareville discussion velocity 280% above 7-day average
       Fires: ScanAlertEvent { symbol: 'KINV B', trigger: 'VOLUME_VWAP_RECLAIM',
                                socialSpike: true, urgency: 'MEDIUM' }

       ⚠️  GAP #15: KINV B is NOT in the active goal's watchlist.
           The Scanner found it independently. Who decides whether to research it?
           Currently the Orchestrator only acts on its known watchlist.
           → ScanAlertEvent should go to Orchestrator, which checks:
             (a) Is the symbol in the symbol_registry? (must be)
             (b) Is it in the avoidList? (check gameplan)
             (c) Does it fit the active goal's criteria? (sector, exchange, etc.)
             If yes to a, no to b, yes to c → trigger a mini research cycle.

10:32  Orchestrator decides: research KINV B
       Triggers ResearchBatchAgent with [KINV B] — mini cycle, not full cycle

       ⚠️  GAP #16: ResearchBatch can currently only run on a pre-defined symbol list.
           It needs to accept dynamic, single-symbol requests triggered mid-session.
           → Add: ResearchBatchAgent.runOnDemand(symbols: string[], triggerReason: string)
           This is a common need — scanner, news alerts, and goal proposer all need
           to trigger ad-hoc research on specific symbols.

10:33  Research results: KINV B fundamentals sound, Carnegie (Montrose) has BUY recommendation,
       technical setup is VWAP reclaim with strong volume.
       HypothesisAgent: score 0.74. Above threshold (0.70). Trade-able.

       RiskGuard: checks correlation — KINV B is Swedish investment company,
       low correlation with ERIC B (already held). ✅

       PortfolioMonitor: checks max positions. Currently 1 position (ERIC B). Max 5. ✅

       Gameplan check: KINV B not on avoidList, not earnings this week. ✅

       Pending Action (120s — routine entry):
         "New setup found by scanner: KINV B VWAP reclaim. Buy 52 shares @ 194.50.
          Stop: 191.00. Target: 199.00. Confidence: 0.74."
       User notification: 🔵 MEDIUM "Scanner found: KINV B setup"

       ⚠️  GAP #17: The user might want to review scanner-originated trades more carefully
           than gameplan trades (since these are "surprises").
           → ScannerOriginated flag on PendingAction. Dashboard can filter/highlight these.
           → Configurable: requireApprovalForScannerTrades (default true).
```

**Gaps found in Scenario 5:** #15 (scanner → orchestrator symbol eligibility check), #16 (on-demand research trigger), #17 (scanner-originated trade approval flag)

---

## Scenario 6: Market-Wide Selloff Mid-Day

**Context:** 14:00. Holding ERIC B (+2.1%) and KINV B (+0.8%). Suddenly OMXS30 drops hard.

```
14:01  MarketContextAgent (refreshes every 60s):
       OMXS30: -2.3% from open in 8 minutes. A/D ratio: 0.12. VIX equivalent rising.
       RegimeDetectorAgent: shifts INTRADAY_NORMAL → INTRADAY_VOLATILE
       Fires: RegimeChangedEvent { from: NORMAL, to: VOLATILE, severity: HIGH }
             MarketSelloffEvent { indexDrop: 2.3%, duration: '8min', breadth: 0.12 }

14:01  Orchestrator receives both events simultaneously.
       Bad day protocol check: current loss = 0 (both positions positive). Not triggered yet.

       PortfolioMonitorAgent receives events.
       For each held position, evaluates:
         ERIC B: thesis = "XSTO momentum." Is XSTO selloff invalidating? LLM: "Broad selloff
                  may be temporary. ERIC B up on its own catalyst. Recommend tightening stop
                  from 94.70 → 96.30 (lock in breakeven) rather than full exit."
         KINV B: thesis = "VWAP reclaim momentum." LLM: "Pure momentum thesis is fragile in
                  a selloff. This trade has less individual catalyst. Recommend tightening
                  stop from 191.00 → 193.00 or exiting at breakeven."

       Pending Actions (batch — both at once):
         [1] "Tighten ERIC B stop: 94.70 → 96.30 (breakeven). Market selloff detected."
         [2] "Tighten KINV B stop: 191.00 → 193.50, OR exit at 194.50 (breakeven).
              Scanner trade — less conviction. Auto-executes in 60s."

       ⚠️  GAP #18: Two pending actions fire simultaneously for different positions.
           The dashboard must show BOTH at the same time, not sequentially.
           User needs to see the full picture and decide on all at once.
           → Introduce BatchPendingAction: a group of related pending actions
             from the same trigger event, displayed together in the dashboard
             with "Approve All" / "Reject All" / individual controls.

14:02  User approves both (or 60s expires, auto-executes tighter stops).
       TrailingStopAgent: updates both stops.

14:10  Selloff deepens. OMXS30 now -3.1%.
       RegimeDetectorAgent: stays VOLATILE.

       ⚠️  GAP #19: At what point does the system say "this is no longer a normal selloff,
           this is a crisis — exit everything"?
           There needs to be a MARKET_CRISIS threshold distinct from VOLATILE:
             INTRADAY_NORMAL → INTRADAY_VOLATILE (index -1.5% in 15 min)
             INTRADAY_VOLATILE → MARKET_CRISIS (index -3%+ in 30 min, or circuit breaker)
           On MARKET_CRISIS: close all long positions immediately, halt new entries.
           This is a hard rule, not LLM-assisted.

14:10  New tighter stops hit as market falls:
       ERIC B: stop 96.30 hit. Sells at 96.18. P&L: near breakeven after commissions.
       KINV B: stop 193.50 hit. Sells at 193.30. Small loss.

       Both positions closed. System goes to cash.
       User notification: 🔴 "Market selloff: both stops hit. Portfolio in cash."
       Bad day protocol: checks daily P&L. Small loss but within limits.
       Orchestrator: no new entries while VOLATILE regime is active.
```

**Gaps found in Scenario 6:** #18 (BatchPendingAction for simultaneous alerts), #19 (MARKET_CRISIS threshold and hard exit rule)

---

## Scenario 7: Earnings Approaching on Held Position

**Context:** VOLV B entered 3 days ago, currently +3.8% unrealized. Earnings in 2 days (after market close).

```
08:45  CalendarContextAgent (runs in pre-market prep)
       Checks earnings calendar for all held symbols.
       Finds: VOLV B reports in 2 days, after market close.
       Historical earnings reaction: avg ±5.8% move (last 8 quarters).
       Current unrealized gain: +3.8%.

       Fires: EarningsApproachingEvent { symbol: 'VOLV B', daysUntil: 2,
                                          timing: 'AFTER_CLOSE',
                                          avgHistoricalMove: 5.8,
                                          currentGain: 3.8 }

       ⚠️  GAP #20: CalendarContextAgent currently runs only in pre-market.
           But what if a position was opened MID-SESSION when earnings were already 2 days away?
           The earnings alert would only fire the next morning, missing a same-day check.
           → CalendarContextAgent should also run immediately when a new position is opened
             (triggered by OrderFilledEvent). "You just bought VOLV B — note: earnings in 2 days."

09:00  MorningGameplanAgent incorporates EarningsApproachingEvent:
       "VOLV B holds: reduce to 50% before market close today. Never hold full position
        through earnings. Add to avoidList for new entries."

10:30  Pending Action (generated during gameplan, to execute by 15:00):
         "Reduce VOLV B by 50% today — earnings in 2 days.
          Suggested: sell 35 shares, keep 35 running with tight stop.
          Execute before 15:00 for best liquidity."

       ⚠️  GAP #21: Time-based pending actions.
           This action was generated at 09:00 but should execute around 14:30–15:00
           (not immediately). The PendingAction system needs a scheduledFor field:
           PendingAction { ..., scheduledFor: Date, autoExecuteAt: Date }
           → User sees it in "Upcoming Actions" panel, not in the urgent queue.
           → Reminder fires at scheduledFor time. Auto-executes at autoExecuteAt.

14:30  Reminder fires: "VOLV B earnings reduction — execute now for best liquidity"
       User approves. Execution: SELL 35 VOLV B @ 292.40.
       Remaining 35 shares held with tight stop at 288.00 (below support).

17:35  VOLV B earnings released (after XSTO close): beat by 4%, guidance raised.
       After-hours trading: VOLV B +4.2% on US OTC markets.
       NewsWatcherAgent picks this up even in MARKET_CLOSED phase.
       Fires: EarningsResultEvent { symbol: 'VOLV B', result: 'BEAT',
                                     afterHoursMove: +4.2% }

       OvernightIntelligenceAgent picks it up in tomorrow's briefing.
       MorningGameplanAgent tomorrow: "VOLV B beat — gap up likely.
         Plan: sell remaining 35 shares in first 30 min if opens above 295,
         OR add more on any pullback to VWAP after open."

       ⚠️  GAP #22: The system held 35 shares into earnings (by design — reduced, not exited).
           Tomorrow morning it has a specific plan for those shares. But the original
           trade's stop (288.00) was set pre-earnings. Post-earnings, the stop needs to
           be adjusted (gap up likely means 288.00 is now too far away).
           → After EarningsResultEvent (positive): TrailingStopAgent recalculates stop
             based on expected gap price, not pre-earnings close.
             New stop = expected open × 0.97 (3% trail from gap price).
```

**Gaps found in Scenario 7:** #20 (CalendarContext runs on new position open), #21 (time-based scheduled pending actions), #22 (post-earnings stop recalculation)

---

## Scenario 8: Multi-Goal Conflict + Competing Signals

**Context:** Two active goals: Goal A ("XSTO momentum"), Goal B ("Swedish value plays"). Both want ERIC B.

```
10:15  Goal A: HypothesisAgent generates BUY signal for ERIC B. Confidence 0.79.
10:16  Goal B: FundamentalAnalystAgent also generates BUY signal for ERIC B. Confidence 0.71.

       ⚠️  GAP #23: Two goals want to buy the same symbol simultaneously.
           This is a multi-goal coordination problem.
           Current architecture: each goal runs its own orchestrator loop independently.
           They could both submit orders for ERIC B without knowing about each other.
           Result: double position in same symbol under two different goals.

           This is a real problem for several reasons:
           - Position size limits: each goal sizes independently → combined may breach limit
           - Stop management: two separate stops on same symbol is chaotic
           - Exit conflicts: Goal A wants to sell, Goal B wants to hold

           → Need a SymbolLockManager (cross-goal coordination service):
             Before any goal can open a position: acquire a symbol lock.
             If ERIC B is locked by Goal A, Goal B cannot open a new position.
             Goal B can SHARE the existing position (attributed to both goals)
             OR wait until Goal A's position is closed.

           → Simplest rule: one active position per symbol across ALL goals.
             If a goal wants a symbol already held by another goal, it's blocked.
             GoalProposer is informed: "ERIC B already held under Goal A."

10:16  SymbolLockManager: Goal A acquired ERIC B lock first.
       Goal B's signal for ERIC B → BLOCKED. Logged. Goal B moves on.

14:00  Goal A exits ERIC B (stop hit during selloff scenario).
       SymbolLockManager: ERIC B lock released.
       Goal B: notified that ERIC B is now available.
       Goal B re-evaluates: is the entry thesis still valid after the selloff?
       → Fresh mini research cycle on ERIC B before re-entry.
```

**Gaps found in Scenario 8:** #23 (SymbolLockManager for cross-goal coordination)

---

## Scenario 9: Bad Day Protocol + Session Shutdown

**Context:** It's been a rough day. Three consecutive losses. 15:00.

```
14:58  Third stop hit of the day. Total loss: 1,850 SEK. maxDailyLoss: 2,000 SEK.
       BadDayProtocolService evaluates:
         consecutiveLosses: 3 → triggers Step 2 (minimal trading)
         dailyLossPct: 1,850/50,000 = 3.7% → triggers Step 3 (FULL STOP)

       Step 3 activates:
         - noNewPositions: true (all new entry signals are rejected by RiskGuard)
         - WatchlistMonitor: paused (no entry triggers will fire)
         - Scanner: paused (no new setups surfaced)
         - Orchestrator: suspended for remainder of session

       User notification: 🔴 CRITICAL "Bad day protocol STEP 3 active.
         Daily loss: 3.7%. No new trades for the rest of the session.
         Existing positions (if any) continue to be monitored."

       ⚠️  GAP #24: What about open positions when Step 3 triggers?
           If there are still open positions: PortfolioMonitor STAYS active.
           RiskGuard stays active for those positions.
           But should Step 3 also close all open positions immediately?
           → Make this configurable: closeOpenPositionsOnStep3: boolean (default false)
           → User can also manually trigger "Close All" from the dashboard.

15:30  Session close approaching.
       OvernightRiskAssessment runs (no open positions today → nothing to assess).
       SessionReviewAgent runs:
         trades: 3 losses, 0 wins. winRate: 0%.
         P&L: -1,850 SEK.
         Mistakes identified: "All 3 trades were entered too early in MARKET_OPEN phase
           before setup was fully confirmed. Entry pattern discipline failure."
         Recommendation: "Tomorrow: wait for full confirmation. Raise entry signal threshold
           to 0.85 for first trade of day."

       SessionReview stored in DB.
       MorningGameplanAgent tomorrow will read this and incorporate the lesson.

       ⚠️  GAP #25: The SessionReviewAgent's recommendations are stored but who
           acts on them? "Raise threshold to 0.85" — does the system actually change
           the SignalScorerAgent's threshold? Or is it just a suggestion to the user?
           → Two modes:
             (a) Soft: shown to user in dashboard, user decides to apply
             (b) Hard: automatically applied to tomorrow's gameplan config
           → Start with (a) — always show recommendations, let user toggle auto-apply.
           → Add: GameplanConfig { signalThresholdOverride, maxPositionSizeOverride, etc. }
             that MorningGameplanAgent can write to and other agents read from.
```

**Gaps found in Scenario 9:** #24 (open position handling when Step 3 triggers), #25 (session review recommendation application)

---

## Scenario 10: Social Intelligence Drives a Setup

**Context:** 11:00. SocialIntelligenceAgent fires on SWMA (Swedish Match, hypothetical).

```
11:00  SocialIntelligenceAgent refresh:
       SWMA: Shareville discussion velocity +340% vs 7-day average.
             Long ratio jumped from 62% → 71% in 2 hours.
             Appearing on Nordnet most-bought list (#4).
       FI data (yesterday): new short position opened by Gladiator Asset Management (0.8%).
       Telegram mention velocity: +280% in 1 hour.

       SocialSignal output:
         crowdPositioningRisk: MEDIUM (71% long — not extreme yet)
         squeezeScore: 6.2/10 (significant short + rising retail interest)
         unusualActivityFlag: true
         summary: "Retail piling in. New institutional short. Discussion spike.
                   Potential squeeze setup OR distribution — needs fundamental check."

       Fires: UnusualSocialActivityEvent { symbol: 'SWMA', squeezeScore: 6.2 }

11:01  Orchestrator receives event.
       SWMA is in symbol_registry ✅. Not in avoidList ✅.
       Triggers: on-demand ResearchBatch for SWMA.

11:02  ResearchBatch runs:
       FundamentalAnalyst: solid balance sheet, no obvious negative catalyst.
       TechnicalAnalyst: price near 52-week high resistance. RSI 67. Volume elevated.
       SentimentAnalyst: news neutral. Shareville commentary mostly speculative.
       CalendarContext: no earnings for 45 days. No known catalyst.

       HypothesisAgent:
         LLM: "Social spike + new institutional short + price near resistance =
               ambiguous setup. Squeeze potential exists but no fundamental catalyst.
               The institutional short (Gladiator) knows something retail doesn't, OR
               they're wrong and about to get squeezed. Without a fundamental catalyst
               I cannot construct a high-confidence thesis. Score: 0.61."

       Score 0.61 < threshold 0.70. Signal rejected.

       ⚠️  GAP #26: A rejected signal should still be WATCHLISTED, not discarded.
           "Score too low today but situation is developing" is useful information.
           → Add: WatchAndMonitor action — signal rejected but symbol added to watchlist
             with a "developing situation" flag. SocialIntelligenceAgent continues
             monitoring. If squeeze score rises to 8.0+ OR a fundamental catalyst appears,
             trigger a fresh research cycle automatically.

11:02  SWMA added to monitored watchlist with status: DEVELOPING.
       User sees in dashboard: "SWMA flagged — developing social situation. Score: 6.2/10.
         Watching for catalyst or squeeze acceleration."

12:45  SocialIntelligenceAgent: SWMA squeeze score now 8.1. Long ratio 79%.
       Price broke above 52-week high resistance on volume.
       Fires: SqueezeAccelerationEvent { symbol: 'SWMA', squeezeScore: 8.1 }

       Triggers fresh research cycle. This time TechnicalAnalyst sees breakout above resistance.
       New hypothesis score: 0.78 ✅. Signal approved.
       Trade enters as a short squeeze play with specific exit rule:
         exit if squeeze score drops back below 6.0 OR RSI reaches 80 (overbought).
```

**Gaps found in Scenario 10:** #26 (watch-and-monitor for below-threshold signals)

---

## Consolidated Gap List

| # | Gap | Severity | Where to fix |
|---|---|---|---|
| 1 | Missing PRE_MARKET_PREP phase (08:45 before XSTO open) | High | MarketPhaseStateMachine |
| 2 | No WatchlistMonitorAgent — who watches entry triggers on non-held symbols? | **Critical** | New agent: WatchlistMonitorAgent |
| 3 | "No trades in first 30 min" rule not formally encoded | Medium | RiskGuard → MarketPhaseRules |
| 4 | BrokerRouter has no health check or fallback broker logic | High | BrokerRouterAgent + BrokerAdapter.healthCheck() |
| 5 | No OrderStateManager — orders have no state machine | **Critical** | New service: OrderStateManager |
| 6 | Company → symbol alias mapping missing in registry | High | symbol_registry.aliases + NewsWatcher alias lookup |
| 7 | Auto-execute window not configurable per action type | Medium | PendingAction.autoExecuteWindowMs per ActionType |
| 8 | Causal event chains have no correlationId for audit | Medium | All events get correlationId field |
| 9 | Price gap through stop — system must sell at market, not at stop price | High | ExecutionAgent on StopHitEvent |
| 10 | Pending orders not cancelled before stop execution → oversell risk | **Critical** | ExecutionAgent: cancelAllPending before stop sell |
| 11 | No post-stop watchlist cooldown (risk of re-entering stopped-out trade) | Medium | StopHitEvent → WatchlistMonitor cooldown |
| 12 | Exit plan (staged exits) not stored on trade record | High | Trade schema + ExitPlan field |
| 13 | TrailingStopAgent trigger not defined — needs to subscribe to TargetHitEvent | High | TrailingStopAgent event subscriptions |
| 14 | Composite P&L across multiple partial fills not calculated | High | TradeService.calculateCompositePnl() |
| 15 | Scanner results not routed through symbol eligibility check | Medium | Orchestrator: scanner → eligibility gate |
| 16 | ResearchBatchAgent can't accept on-demand single-symbol requests | High | ResearchBatchAgent.runOnDemand() |
| 17 | Scanner-originated trades not flagged for special approval | Low | PendingAction.origin field |
| 18 | Simultaneous pending actions on multiple positions not shown as a batch | Medium | BatchPendingAction concept |
| 19 | No MARKET_CRISIS phase distinct from VOLATILE (no hard-exit rule) | High | New phase + hard rule in RiskGuard |
| 20 | CalendarContext only runs pre-market, not on new position open | Medium | CalendarContext subscribes to OrderFilledEvent |
| 21 | No time-based scheduled pending actions | Medium | PendingAction.scheduledFor + autoExecuteAt |
| 22 | Post-earnings stop recalculation not handled | Medium | TrailingStopAgent subscribes to EarningsResultEvent |
| 23 | Two goals can open conflicting positions in same symbol | **Critical** | New service: SymbolLockManager |
| 24 | Bad day Step 3 behavior for open positions not defined | Medium | BadDayProtocol.closeOpenPositionsOnStep3 config |
| 25 | Session review recommendations not actioned automatically | Low | GameplanConfig + optional auto-apply toggle |
| 26 | Below-threshold signals are discarded, not monitored | Medium | WatchAndMonitor status on watchlist entries |

---

## New Components Required (from Gap Analysis)

Beyond what was in the original architecture, these need to be added:

**New Agents:**
- `WatchlistMonitorAgent` — watches entry trigger levels on non-held watchlist symbols (Gap #2)

**New Services (deterministic, not LLM):**
- `OrderStateManager` — order state machine: PENDING → SUBMITTED → PARTIAL_FILL → FILLED | REJECTED | CANCELLED (Gap #5)
- `SymbolLockManager` — cross-goal symbol coordination, prevents duplicate positions (Gap #23)

**Schema additions:**
- `symbol_registry.aliases[]` — company name variations for news matching (Gap #6)
- `trades.exitPlan` — structured staged exit definition (Gap #12)
- `watchlist_entries.status` — ACTIVE | DEVELOPING | COOLING_DOWN (Gaps #11, #26)
- `pending_actions.scheduledFor` + `autoExecuteAt` (Gap #21)
- All events: `correlationId` field (Gap #8)

**Phase machine additions:**
- `PRE_MARKET_PREP` phase (08:45 before exchange open) (Gap #1)
- `MARKET_CRISIS` phase with hard-exit rule (Gap #19)

**Config additions:**
- `RiskGuard.marketPhaseRules[]` — no-trade rules per phase (Gap #3)
- `PendingAction.autoExecuteWindowMs` per ActionType (Gap #7)
- `BadDayProtocol.closeOpenPositionsOnStep3` (Gap #24)
- `GameplanConfig` — daily overrides that agents read (Gap #25)
