// ─────────────────────────────────────────────────────────────────────────────
// GraphQL queries & mutations used across the dashboard
// ─────────────────────────────────────────────────────────────────────────────

// ── Portfolio ──────────────────────────────────────────────────────────────

export const PORTFOLIO_QUERY = `
  query Portfolio {
    portfolio {
      timestamp
      totalValue
      cashBalance
      investedValue
      dailyPnl
      dailyPnlPct
      totalPnl
      drawdownPct
      peakValue
      currency
      positions {
        symbol
        quantity
        avgEntryPrice
        currentPrice
        marketValue
        unrealisedPnl
        unrealisedPct
        currency
      }
    }
  }
`;

// ── Trades ─────────────────────────────────────────────────────────────────

export const TRADES_QUERY = `
  query Trades($status: TradeStatus, $limit: Int) {
    trades(status: $status, limit: $limit) {
      id
      symbol
      side
      status
      quantity
      avgEntryPrice
      avgExitPrice
      realisedPnl
      realisedPct
      stopPrice
      targetPrice
      thesis
      openedAt
      closedAt
      goalId
    }
  }
`;

// ── Goals ──────────────────────────────────────────────────────────────────

export const GOALS_QUERY = `
  query Goals($status: GoalStatus) {
    goals(status: $status) {
      id
      description
      thesis
      targetSymbols
      horizon
      status
      pnl
      pnlPct
      activatedAt
      closedAt
      createdAt
    }
  }
`;

export const APPROVE_GOAL_MUTATION = `
  mutation ApproveGoal($id: ID!) {
    approveGoal(id: $id) {
      id
      status
    }
  }
`;

export const ABANDON_GOAL_MUTATION = `
  mutation AbandonGoal($id: ID!, $reason: String!) {
    abandonGoal(id: $id, reason: $reason) {
      id
      status
    }
  }
`;

// ── Pending Actions ────────────────────────────────────────────────────────

export const PENDING_ACTIONS_QUERY = `
  query PendingActions {
    pendingActions {
      id
      actionType
      status
      description
      rationale
      proposedBy
      symbol
      goalId
      autoExecuteWindowMs
      autoExecuteAt
      createdAt
    }
  }
`;

export const APPROVE_ACTION_MUTATION = `
  mutation ApproveAction($id: ID!) {
    approveAction(id: $id) {
      id
      status
    }
  }
`;

export const REJECT_ACTION_MUTATION = `
  mutation RejectAction($id: ID!) {
    rejectAction(id: $id) {
      id
      status
    }
  }
`;

// ── Agent Logs ─────────────────────────────────────────────────────────────

export const AGENT_LOGS_QUERY = `
  query AgentLogs($agentName: String, $level: String, $limit: Int) {
    agentLogs(agentName: $agentName, level: $level, limit: $limit) {
      id
      agentName
      level
      message
      metadata
      goalId
      cycleId
      createdAt
    }
  }
`;

export const AGENTS_QUERY = `
  query Agents {
    agents {
      id
      name
      status
      lastRunAt
    }
  }
`;

// ── Alerts ─────────────────────────────────────────────────────────────────

export const ALERTS_QUERY = `
  query Alerts($unreadOnly: Boolean, $limit: Int) {
    alerts(unreadOnly: $unreadOnly, limit: $limit) {
      id
      severity
      title
      message
      symbol
      source
      readAt
      createdAt
    }
  }
`;

export const MARK_ALERT_READ_MUTATION = `
  mutation MarkAlertRead($id: ID!) {
    markAlertRead(id: $id) {
      id
      readAt
    }
  }
`;

export const MARK_ALL_ALERTS_READ_MUTATION = `
  mutation MarkAllAlertsRead {
    markAllAlertsRead
  }
`;

// ── Market Phase ───────────────────────────────────────────────────────────

export const MARKET_PHASE_QUERY = `
  query MarketPhase($exchange: String!) {
    marketPhase(exchange: $exchange) {
      exchange
      phase
      isOpen
      localTime
      nextOpenAt
      nextCloseAt
    }
  }
`;

// ── Event Log / Trace ─────────────────────────────────────────────────────

export const EVENT_LOG_QUERY = `
  query EventLog($limit: Int, $agentName: String, $eventType: String, $symbol: String, $after: DateTime) {
    eventLog(limit: $limit, agentName: $agentName, eventType: $eventType, symbol: $symbol, after: $after) {
      id
      type
      emitter
      payload
      goalId
      correlationId
      cycleId
      createdAt
    }
  }
`;

// ── Calendar Events ──────────────────────────────────────────────────

export const CALENDAR_EVENTS_QUERY = `
  query CalendarEvents($symbols: [String!], $withinDays: Int) {
    calendarEvents(symbols: $symbols, withinDays: $withinDays) {
      id
      symbol
      eventType
      title
      date
      details
    }
  }
`;

// ── System Config ───────────────────────────────────────────────────

export const SYSTEM_CONFIG_QUERY = `
  query SystemConfig {
    systemConfig {
      brokerAdapter
      exchangeMappings {
        exchange
        adapter
      }
      llmRouting {
        taskType
        provider
        model
        fallbacks {
          provider
          model
        }
      }
      marketDataProvider
      paperTradingMode
      initialCash
      currency
      activeExchanges
      orchestratorMode
      cycleIntervalMs
      priceWatcherIntervalMs
    }
  }
`;

// ── Broker Health ─────────────────────────────────────────────────────────

export const BROKER_HEALTH_QUERY = `
  query BrokerHealth {
    brokerHealth {
      broker
      healthy
      lastCheck
      latencyMs
    }
  }
`;

// ── Gameplan ───────────────────────────────────────────────────────────────

export const TODAY_GAMEPLAN_QUERY = `
  query TodayGameplan {
    todayGameplan {
      date
      marketBias
      vixLevel
      riskTolerance
      maxNewPositions
      sectorFocus
      avoidSectors
      notes
      generatedAt
    }
  }
`;

// ── Watchlist ─────────────────────────────────────────────────────────────

export const WATCHLIST_QUERY = `
  query Watchlist($activeOnly: Boolean) {
    watchlist(activeOnly: $activeOnly) {
      id
      symbol
      exchange
      thesis
      entryTrigger
      entryPrice
      stopPrice
      targetPrice
      priority
      active
      addedAt
      goalId
    }
  }
`;

// ── Cycle Debriefs ────────────────────────────────────────────────────────

export const CYCLE_DEBRIEFS_QUERY = `
  query CycleDebriefs($limit: Int) {
    cycleDebriefs(limit: $limit) {
      id
      cycleId
      cycleNumber
      marketPhase
      startedAt
      completedAt
      durationMs
      llmCallCount
      toolCallCount
      totalTokens
      agentsActive
      errorsCount
      createdAt
    }
  }
`;

export const CYCLE_DEBRIEF_DETAIL_QUERY = `
  query CycleDebrief($id: ID!) {
    cycleDebrief(id: $id) {
      id
      cycleId
      cycleNumber
      marketPhase
      startedAt
      completedAt
      durationMs
      gameplan
      overnightIntel
      macroView
      sectorView
      scannerResults
      technicalView
      researchView
      goalProposals
      riskView
      executionView
      monitoringView
      learningView
      llmCallCount
      toolCallCount
      totalTokens
      agentsActive
      errorsCount
      createdAt
    }
  }
`;

// ── Montrose Session ─────────────────────────────────────────────────────

export const MONTROSE_SESSION_STATUS_QUERY = `
  query MontroseSessionStatus {
    montroseSessionStatus {
      connected
      expired
      lastRefreshAt
      refreshCount
      cookiePreview
    }
  }
`;

export const UPDATE_MONTROSE_CREDENTIALS_MUTATION = `
  mutation UpdateMontroseCredentials(
    $atCookie: String!
    $authCookie: String
    $csrfCookie: String
    $sessionCookie: String
  ) {
    updateMontroseCredentials(
      atCookie: $atCookie
      authCookie: $authCookie
      csrfCookie: $csrfCookie
      sessionCookie: $sessionCookie
    ) {
      connected
      expired
      lastRefreshAt
      refreshCount
      cookiePreview
    }
  }
`;

export const TEST_MONTROSE_CONNECTION_MUTATION = `
  mutation TestMontroseConnection {
    testMontroseConnection
  }
`;

export const REFRESH_MONTROSE_SESSION_MUTATION = `
  mutation RefreshMontroseSession {
    refreshMontroseSession {
      connected
      expired
      lastRefreshAt
      refreshCount
      cookiePreview
    }
  }
`;

// ── LLM Cache ────────────────────────────────────────────────────────────

export const LLM_CACHE_STATS_QUERY = `
  query LLMCacheStats {
    llmCacheStats {
      hits
      misses
      hitRate
      enabled
    }
  }
`;

export const FLUSH_LLM_CACHE_MUTATION = `
  mutation FlushLlmCache {
    flushLlmCache
  }
`;

// ── Nordnet News ─────────────────────────────────────────────────────────

export const NEWS_ARTICLES_QUERY = `
  query NewsArticles($symbols: [String], $tags: [String], $newsType: String, $search: String, $limit: Int, $offset: Int) {
    newsArticles(symbols: $symbols, tags: $tags, newsType: $newsType, search: $search, limit: $limit, offset: $offset) {
      id
      externalId
      headline
      intro
      agencyId
      agencyName
      agencyLogoUrl
      newsType
      language
      tags
      symbols
      instrumentData
      originalLink
      publishedAt
      views
      createdAt
    }
  }
`;

export const NEWS_ARTICLE_QUERY = `
  query NewsArticle($id: ID!) {
    newsArticle(id: $id) {
      id
      externalId
      headline
      intro
      body
      agencyId
      agencyName
      agencyLogoUrl
      newsType
      language
      tags
      symbols
      instrumentData
      originalLink
      publishedAt
      views
      bodyFetchedAt
      createdAt
    }
  }
`;

export const NEWS_REFRESH_STATUS_QUERY = `
  query NewsRefreshStatus {
    newsRefreshStatus {
      running
      lastRefresh
      articleCount
    }
  }
`;

export const REFRESH_NEWS_MUTATION = `
  mutation RefreshNews {
    refreshNews {
      total
      errors
      message
    }
  }
`;

// ── Shareville Social Pulse ──────────────────────────────────────────────

export const SHAREVILLE_PULSE_QUERY = `
  query SharevillePulse($symbol: String!, $days: Int) {
    sharevillePulse(symbol: $symbol, days: $days) {
      id
      symbol
      date
      threadCount
      replyCount
      uniqueCommenters
      totalLikes
      maxLikes
      highFollowerPosts
      velocityRatio
    }
  }
`;

export const SHAREVILLE_POSTS_QUERY = `
  query SharevillePosts($symbol: String!, $limit: Int) {
    sharevillePosts(symbol: $symbol, limit: $limit) {
      id
      externalId
      symbol
      username
      followerCount
      message
      likes
      replies
      publishedAt
    }
  }
`;

// ── Live Instrument Data (proxied from Nordnet) ─────────────────────────

export const INSTRUMENT_LIVE_DATA_QUERY = `
  query InstrumentLiveData($nordnetInstrId: Int!, $name: String, $symbol: String, $exchange: String) {
    instrumentLiveData(nordnetInstrId: $nordnetInstrId, name: $name, symbol: $symbol, exchange: $exchange) {
      newsPreviews {
        id
        headline
        agencyName
        agencyLogoUrl
        newsType
        publishedAt
        symbols
        originalLink
      }
      sharevilleThreads {
        id
        message
        username
        avatarUrl
        likes
        replies
        publishedAt
      }
      newsTotal
      companySummary
      companyDescription
    }
  }
`;

// ── Nordnet Instrument Data ──────────────────────────────────────────────

export const NORDNET_REFRESH_STATUS_QUERY = `
  query NordnetRefreshStatus {
    nordnetRefreshStatus {
      running
      lastFullBootstrap
      lastFundamentals
      lastPriceRefresh
      instrumentsCached
      isMarketHours
    }
  }
`;

export const REFRESH_NORDNET_DATA_MUTATION = `
  mutation RefreshNordnetData {
    refreshNordnetData {
      total
      errors
      message
    }
  }
`;

export const INSTRUMENT_FUNDAMENTALS_QUERY = `
  query InstrumentFundamentals($symbol: String, $exchange: String, $sector: String, $limit: Int) {
    instrumentFundamentals(symbol: $symbol, exchange: $exchange, sector: $sector, limit: $limit) {
      id
      symbol
      provider
      name
      longName
      isin
      currency
      exchange
      sector
      instrumentType
      iconUrl
      isTradable
      isShortable
      pe
      ps
      eps
      pb
      dividendYield
      dividendPerShare
      marketCap
      dividendDate
      dividendAmount
      reportDate
      reportType
      reportDescription
      numberOfOwners
      return1d
      return1w
      return1m
      return3m
      returnYtd
      return1y
      return3y
      return5y
      priceLast
      priceOpen
      priceClose
      priceHigh
      priceLow
      priceBid
      priceAsk
      volume
      turnover
      tradingStatus
      nordnetInstrId
      updatedAt
      priceUpdatedAt
      fundamentalsUpdatedAt
    }
  }
`;
