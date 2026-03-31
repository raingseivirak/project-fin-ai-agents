export const typeDefs = /* GraphQL */ `
  scalar JSON
  scalar DateTime

  # ── Enums ──────────────────────────────────────────────────────────────────

  enum GoalStatus       { PROPOSED APPROVED ACTIVE PAUSED COMPLETED ABANDONED }
  enum TradeStatus      { OPEN CLOSED PARTIAL }
  enum OrderSide        { BUY SELL }
  enum OrderStatus      { PENDING PARTIAL FILLED CANCELLED REJECTED }
  enum MarketPhase      { CLOSED PRE_MARKET_PREP MARKET_OPEN INTRADAY_NORMAL INTRADAY_VOLATILE MARKET_CRISIS POWER_HOUR MARKET_CLOSE POST_MARKET }
  enum AlertSeverity    { INFO WARNING CRITICAL }
  enum AgentStatus      { IDLE RUNNING WAITING ERROR DISABLED }
  enum PendingActionStatus { PENDING_USER AUTO_APPROVED USER_APPROVED USER_REJECTED EXPIRED EXECUTED CANCELLED }

  # ── Types ──────────────────────────────────────────────────────────────────

  type TradingGoal {
    id:            ID!
    description:   String!
    thesis:        String!
    status:        GoalStatus!
    horizon:       String!
    riskParams:    JSON!
    targetSymbols: [String!]!
    pnl:           Float
    pnlPct:        Float
    createdAt:     DateTime!
    activatedAt:   DateTime
    closedAt:      DateTime
    trades:        [Trade!]!
  }

  type Trade {
    id:             ID!
    symbol:         String!
    goalId:         String
    status:         TradeStatus!
    side:           OrderSide!
    quantity:       Float!
    avgEntryPrice:  Float!
    avgExitPrice:   Float
    realisedPnl:    Float
    realisedPct:    Float
    currency:       String!
    stopPrice:      Float
    targetPrice:    Float
    thesis:         String
    exitPlan:       JSON
    openedAt:       DateTime
    closedAt:       DateTime
    evaluation:     TradeEvaluation
  }

  type TradeEvaluation {
    id:               ID!
    overallScore:     Float!
    researchQuality:  Float!
    signalQuality:    Float!
    riskDiscipline:   Float!
    executionQuality: Float!
    lessons:          [String!]!
    evaluatedAt:      DateTime!
  }

  type Position {
    symbol:        String!
    quantity:      Float!
    avgEntryPrice: Float!
    currentPrice:  Float!
    marketValue:   Float!
    unrealisedPnl: Float!
    unrealisedPct: Float!
    currency:      String!
  }

  type PortfolioSnapshot {
    timestamp:     DateTime!
    totalValue:    Float!
    cashBalance:   Float!
    investedValue: Float!
    dailyPnl:      Float!
    dailyPnlPct:   Float!
    totalPnl:      Float!
    drawdownPct:   Float!
    peakValue:     Float!
    currency:      String!
    positions:     [Position!]!
  }

  type PendingAction {
    id:                  ID!
    actionType:          String!
    status:              PendingActionStatus!
    description:         String!
    rationale:           String!
    proposedBy:          String!
    symbol:              String
    payload:             JSON!
    autoExecuteWindowMs: Int!
    autoExecuteAt:       DateTime
    goalId:              String
    createdAt:           DateTime!
    resolvedAt:          DateTime
  }

  type AgentInfo {
    id:          ID!
    name:        String!
    status:      AgentStatus!
    lastRunAt:   DateTime
    currentTask: String
  }

  type AgentLogEntry {
    id:        ID!
    agentName: String!
    level:     String!
    message:   String!
    metadata:  JSON
    goalId:    String
    cycleId:   String
    createdAt: DateTime!
  }

  type Alert {
    id:        ID!
    severity:  AlertSeverity!
    title:     String!
    message:   String!
    symbol:    String
    goalId:    String
    source:    String!
    createdAt: DateTime!
    readAt:    DateTime
  }

  type DailyGameplan {
    date:            String!
    marketBias:      String!
    vixLevel:        Float!
    riskTolerance:   String!
    maxNewPositions: Int!
    sectorFocus:     [String!]!
    avoidSectors:    [String!]!
    notes:           String!
    generatedAt:     DateTime!
  }

  type MarketPhaseInfo {
    exchange:    String!
    phase:       MarketPhase!
    isOpen:      Boolean!
    localTime:   String!
    nextOpenAt:  DateTime
    nextCloseAt: DateTime
  }

  type EventLogEntry {
    id:            ID!
    type:          String!
    emitter:       String!
    payload:       JSON
    goalId:        String
    correlationId: String
    cycleId:       String
    createdAt:     DateTime!
  }

  type BrokerHealthEntry {
    broker:    String!
    healthy:   Boolean!
    lastCheck: DateTime!
    latencyMs: Int!
  }

  enum CalendarEventType { EARNINGS DIVIDEND MACRO CORPORATE }
  enum MacroImportance { HIGH MEDIUM LOW }
  enum MacroCategory { CENTRAL_BANK ECONOMIC_DATA EMPLOYMENT INFLATION }

  type CalendarEvent {
    id:        ID!
    symbol:    String
    eventType: CalendarEventType!
    title:     String!
    date:      DateTime!
    details:   JSON
  }

  type LLMRouteEntry {
    taskType:  String!
    provider:  String!
    model:     String!
    fallbacks: [LLMFallback!]!
  }

  type LLMFallback {
    provider: String!
    model:    String!
  }

  type ExchangeMapping {
    exchange: String!
    adapter:  String!
  }

  type AgentRunnerStatus {
    running:             Boolean!
    phase:               String!
    phases:              JSON
    startedAt:           DateTime
    stoppedAt:           DateTime
    cycleCount:          Int!
    lastCycleAt:         DateTime
    lastCycleDurationMs: Int
  }

  type SystemConfig {
    brokerAdapter:       String!
    exchangeMappings:    [ExchangeMapping!]!
    llmRouting:          [LLMRouteEntry!]!
    marketDataProvider:  String!
    paperTradingMode:    Boolean!
    initialCash:         Float!
    currency:            String!
    activeExchanges:     [String!]!
    orchestratorMode:    String!
    cycleIntervalMs:     Int!
    priceWatcherIntervalMs: Int!
  }

  # ── Watchlist ──────────────────────────────────────────────────────────────

  type WatchlistEntry {
    id:           ID!
    symbol:       String!
    exchange:     String!
    thesis:       String!
    entryTrigger: String!
    entryPrice:   Float
    stopPrice:    Float
    targetPrice:  Float
    priority:     String!
    active:       Boolean!
    addedAt:      DateTime!
    removedAt:    DateTime
    goalId:       String
  }

  # ── Cycle Debrief ──────────────────────────────────────────────────────────

  type CycleDebrief {
    id:             ID!
    cycleId:        String!
    cycleNumber:    Int!
    marketPhase:    String!
    startedAt:      DateTime!
    completedAt:    DateTime!
    durationMs:     Int!
    gameplan:       JSON
    overnightIntel: JSON
    macroView:      JSON
    sectorView:     JSON
    scannerResults: JSON
    technicalView:  JSON
    researchView:   JSON
    goalProposals:  JSON
    riskView:       JSON
    executionView:  JSON
    monitoringView: JSON
    learningView:   JSON
    llmCallCount:   Int!
    toolCallCount:  Int!
    totalTokens:    Int!
    agentsActive:   Int!
    errorsCount:    Int!
    createdAt:      DateTime!
  }

  # ── Montrose Session ──────────────────────────────────────────────────────

  type MontroseSessionStatus {
    connected:     Boolean!
    expired:       Boolean!
    lastRefreshAt: String
    refreshCount:  Int!
    cookiePreview: String
  }

  # ── LLM Cache ───────────────────────────────────────────────────────────

  type LLMCacheStats {
    hits:    Int!
    misses:  Int!
    hitRate: Float!
    enabled: Boolean!
  }

  # ── Nordnet News ──────────────────────────────────────────────────────

  type NordnetNewsArticle {
    id:            ID!
    externalId:    String!
    headline:      String!
    intro:         String
    body:          String
    agencyId:      String
    agencyName:    String
    agencyLogoUrl: String
    newsType:      String
    language:      String
    tags:          [String!]!
    symbols:       [String!]!
    instrumentData: JSON
    originalLink:  String
    publishedAt:   DateTime!
    views:         Int!
    bodyFetchedAt: DateTime
    createdAt:     DateTime!
  }

  type NewsRefreshStatus {
    running:      Boolean!
    lastRefresh:  String
    articleCount: Int!
  }

  # ── Shareville Social Pulse ────────────────────────────────────────────

  type SharevillePulse {
    id:                ID!
    symbol:            String!
    instrumentId:      Int!
    date:              DateTime!
    threadCount:       Int!
    replyCount:        Int!
    uniqueCommenters:  Int!
    totalLikes:        Int!
    maxLikes:          Int!
    highFollowerPosts: Int!
    velocityRatio:     Float
  }

  type SharevillePost {
    id:            ID!
    externalId:    String!
    symbol:        String!
    instrumentId:  Int!
    username:      String!
    followerCount: Int!
    message:       String!
    likes:         Int!
    replies:       Int!
    publishedAt:   DateTime!
  }

  type SharevillePulseStatus {
    running:          Boolean!
    lastRefresh:      String
    pulseCount:       Int!
    postCount:        Int!
    lastCycleSymbols: [String!]!
    lastCyclePulses:  Int!
    lastCyclePosts:   Int!
  }

  # ── Nordnet Instrument Fundamentals ─────────────────────────────────────

  type InstrumentFundamentals {
    id:                    ID!
    symbol:                String!
    provider:              String!
    name:                  String
    longName:              String
    isin:                  String
    currency:              String
    exchange:              String
    sector:                String
    instrumentType:        String
    instrumentGroupType:   String
    isTradable:            Boolean
    isShortable:           Boolean
    issuerName:            String
    pawnPercentage:        Float
    iconUrl:               String
    pe:                    Float
    ps:                    Float
    eps:                   Float
    pb:                    Float
    dividendYield:         Float
    dividendPerShare:      Float
    marketCap:             Float
    dividendDate:          DateTime
    dividendAmount:        Float
    dividendCurrency:      String
    excludingDate:         DateTime
    reportDate:            DateTime
    reportType:            String
    reportDescription:     String
    numberOfOwners:        Int
    return1d:              Float
    return1w:              Float
    return1m:              Float
    return3m:              Float
    returnYtd:             Float
    return1y:              Float
    return3y:              Float
    return5y:              Float
    return10y:             Float
    priceLast:             Float
    priceOpen:             Float
    priceClose:            Float
    priceHigh:             Float
    priceLow:              Float
    priceBid:              Float
    priceAsk:              Float
    volume:                Float
    turnover:              Float
    tradingStatus:         String
    nordnetInstrId:        Int
    nnxInstrumentId:       String
    displaySlug:           String
    exchangeCountry:       String
    exchangeLists:         [String!]!
    companyDescription:    String
    updatedAt:             DateTime!
    createdAt:             DateTime!
    priceUpdatedAt:        DateTime
    fundamentalsUpdatedAt: DateTime
  }

  type NordnetRefreshStatus {
    running:            Boolean!
    lastFullBootstrap:  String
    lastFundamentals:   String
    lastPriceRefresh:   String
    instrumentsCached:  Int!
    isMarketHours:      Boolean!
  }

  type NordnetRefreshResult {
    total:   Int!
    errors:  Int!
    message: String!
  }

  # ── Live Instrument Data (proxied from Nordnet APIs) ──────────────────────

  type LiveNewsPreview {
    id:            String!
    headline:      String!
    agencyName:    String
    agencyLogoUrl: String
    newsType:      String
    publishedAt:   DateTime!
    symbols:       [String!]!
    instrumentIds: [String!]!
    originalLink:  String
  }

  type LiveSharevilleThread {
    id:            String!
    message:       String!
    username:      String!
    avatarUrl:     String
    likes:         Int!
    replies:       Int!
    publishedAt:   DateTime!
  }

  type InstrumentLiveData {
    newsPreviews:       [LiveNewsPreview!]!
    sharevilleThreads:  [LiveSharevilleThread!]!
    newsTotal:          Int!
    companySummary:     String
    companyDescription: String
  }

  # ── Queries ────────────────────────────────────────────────────────────────

  type Query {
    # Goals
    goals(status: GoalStatus):       [TradingGoal!]!
    goal(id: ID!):                   TradingGoal

    # Trades
    trades(status: TradeStatus, limit: Int): [Trade!]!
    trade(id: ID!):                  Trade

    # Portfolio
    portfolio:                       PortfolioSnapshot!

    # Pending actions (transparency layer)
    pendingActions(status: PendingActionStatus): [PendingAction!]!

    # Agents
    agents:                          [AgentInfo!]!
    agentLogs(agentName: String, level: String, limit: Int): [AgentLogEntry!]!

    # Alerts
    alerts(unreadOnly: Boolean, limit: Int): [Alert!]!

    # Gameplan
    todayGameplan:                   DailyGameplan

    # Market
    marketPhase(exchange: String!):  MarketPhaseInfo!

    # Event log / trace
    eventLog(limit: Int, agentName: String, eventType: String, symbol: String, after: DateTime): [EventLogEntry!]!

    # Broker health
    brokerHealth: [BrokerHealthEntry!]!

    # Calendar events
    calendarEvents(symbols: [String!], withinDays: Int): [CalendarEvent!]!

    # System configuration (read-only)
    systemConfig: SystemConfig!

    # Agent runner control
    agentRunnerStatus: AgentRunnerStatus!

    # Watchlist
    watchlist(activeOnly: Boolean): [WatchlistEntry!]!

    # Cycle debriefs
    cycleDebriefs(limit: Int): [CycleDebrief!]!
    cycleDebrief(id: ID!): CycleDebrief

    # Montrose session
    montroseSessionStatus: MontroseSessionStatus!

    # LLM cache
    llmCacheStats: LLMCacheStats!

    # Nordnet news
    newsArticles(symbols: [String], tags: [String], newsType: String, search: String, limit: Int, offset: Int): [NordnetNewsArticle!]!
    newsArticle(id: ID!): NordnetNewsArticle
    newsRefreshStatus: NewsRefreshStatus!

    # Nordnet instrument data
    nordnetRefreshStatus: NordnetRefreshStatus!
    instrumentFundamentals(symbol: String, exchange: String, sector: String, limit: Int): [InstrumentFundamentals!]!

    # Shareville social pulse
    sharevillePulse(symbol: String!, days: Int): [SharevillePulse!]!
    sharevillePosts(symbol: String!, limit: Int): [SharevillePost!]!
    sharevillePulseStatus: SharevillePulseStatus!

    # Live instrument data (proxied from Nordnet)
    instrumentLiveData(nordnetInstrId: Int!, name: String, symbol: String, exchange: String): InstrumentLiveData!
  }

  # ── Mutations ─────────────────────────────────────────────────────────────

  type Mutation {
    # Goal management
    approveGoal(id: ID!):  TradingGoal!
    pauseGoal(id: ID!):    TradingGoal!
    abandonGoal(id: ID!, reason: String!):  TradingGoal!

    # Pending action responses
    approveAction(id: ID!):         PendingAction!
    rejectAction(id: ID!, reason: String): PendingAction!

    # Alerts
    markAlertRead(id: ID!):         Alert!
    markAllAlertsRead:               Boolean!

    # Agent runner control
    startAgents:   AgentRunnerStatus!
    stopAgents:    AgentRunnerStatus!
    restartAgents: AgentRunnerStatus!

    # Montrose session management
    updateMontroseCredentials(
      atCookie:      String!
      authCookie:    String
      csrfCookie:    String
      sessionCookie: String
    ): MontroseSessionStatus!
    testMontroseConnection:  Boolean!
    refreshMontroseSession:  MontroseSessionStatus!

    # LLM cache
    flushLlmCache: Int!

    # Nordnet data refresh
    refreshNordnetData: NordnetRefreshResult!

    # Nordnet news refresh
    refreshNews: NordnetRefreshResult!

    # Shareville pulse refresh
    refreshSharevillePulse: NordnetRefreshResult!
  }

  # ── Subscriptions ─────────────────────────────────────────────────────────

  type Subscription {
    # Real-time portfolio updates
    portfolioUpdated:    PortfolioSnapshot!
    # New pending action requiring attention
    pendingActionCreated: PendingAction!
    # Agent activity feed
    agentLog:            AgentLogEntry!
    # Alerts
    alertCreated:        Alert!
    # Goal status changes
    goalUpdated:         TradingGoal!
    # Market phase changes
    marketPhaseChanged:  MarketPhaseInfo!
  }
`;
