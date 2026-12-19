const mongoose = require('mongoose');

// ── Scanner card (one chart tile: symbol + its own timeframe) ──
const ScannerCardSchema = new mongoose.Schema({
    id:        { type: String, required: true },
    symbol:    { type: String, required: true },
    timeframe: { type: String, default: '15m' },
    // How many candles the card chart shows (zoom level). Without this field
    // Mongoose strips it and every card snaps back to the default on reload.
    candles:   { type: Number },
}, { _id: false });

// ── Scanner settings (timeframe, RSI/MACD params, colors, symbol list, etc.) ──
const SettingsSchema = new mongoose.Schema({
    userId:         { type: String, default: 'default' },
    timeframe:      String,
    rsiLen:         Number,
    fastLen:        Number,
    slowLen:        Number,
    signalLen:      Number,
    cellSize:       Number,
    symbols:        [String],
    scannerCards:   { type: [ScannerCardSchema], default: [] },
    activeSort:     String,
    colors:         mongoose.Schema.Types.Mixed,
    visibility:     mongoose.Schema.Types.Mixed,
    priceType:      String,
    // Profile fields
    firstName:      String,
    lastName:       String,
    displayName:    String,
    profilePicture: String,
    appPin:         String,
    appPassword:    String,
    accentColor:    String,
    discord: {
        webhookUrl: { type: String, default: '' },
        alerts: {
            priceAlert:          { type: Boolean, default: true },
            orderSummary:        { type: Boolean, default: true },
            autopilotMilestone:  { type: Boolean, default: true },
            tpSlHit:             { type: Boolean, default: true },
            strategyBotAlerts:   { type: Boolean, default: true },
            aiAgentAlerts:       { type: Boolean, default: true },
        },
    },
    telegram: {
        botToken: { type: String, default: '' },
        chatId: { type: String, default: '' },
        alerts: {
            priceAlert:          { type: Boolean, default: true },
            orderSummary:        { type: Boolean, default: true },
            autopilotMilestone:  { type: Boolean, default: true },
            tpSlHit:             { type: Boolean, default: true },
            strategyBotAlerts:   { type: Boolean, default: true },
            aiAgentAlerts:       { type: Boolean, default: true },
        },
    },
    ai: {
        provider:     { type: String, default: 'glm' },   // 'glm' | 'kimi' | 'claude'
        kimiApiKey:   { type: String, default: '' },
        glmApiKey:    { type: String, default: '' },
        claudeApiKey: { type: String, default: '' },
    },
    defaultExchange: { type: String, default: 'binance' },
    // Crypto Economic Calendar alert subscription (uses the Discord/Telegram
    // channels configured above).
    calendarAlerts: {
        enabled:     { type: Boolean, default: false },
        windowHours: { type: Number, default: 24 },
        impacts:     { type: [String], default: ['high'] },
    },
}, { timestamps: true });
SettingsSchema.index({ userId: 1 }, { unique: true });

// ── Price Alerts ──
const PriceAlertSchema = new mongoose.Schema({
    userId:              { type: String, required: true },
    symbol:              { type: String, required: true },
    targetPrice:         { type: Number, required: true },
    direction:           { type: String, required: true }, // 'above' | 'below'
    currentPriceWhenSet: { type: Number, default: 0 },
    triggered:           { type: Boolean, default: false },
    triggeredAt:         { type: Date, default: null },
    createdAt:           { type: Date, default: Date.now },
});

// ── Watchlist ──
const WatchlistSchema = new mongoose.Schema({
    userId:  { type: String, default: 'default' },
    symbols: [String],
}, { timestamps: true });
WatchlistSchema.index({ userId: 1 }, { unique: true });

// ── Filter visibility toggles ──
const FilterVisSchema = new mongoose.Schema({
    userId: { type: String, default: 'default' },
    state:  mongoose.Schema.Types.Mixed,   // { fAll: true, fOB: false, ... }
}, { timestamps: true });
FilterVisSchema.index({ userId: 1 }, { unique: true });

// ── Position calculator settings ──
const PosSettingsSchema = new mongoose.Schema({
    userId:        { type: String, default: 'default' },
    capital:       Number,
    riskPerTrade:  Number,
    risk:          Number,   // legacy alias — prefer riskPerTrade
    feeRate:       Number,
    accountType:   String,
}, { timestamps: true });
PosSettingsSchema.index({ userId: 1 }, { unique: true });

// ── Chart drawings — one doc per user, all symbols nested inside ──
// Structure: { userId, drawings: { "BTCUSDT": { "1h": [...objs] } } }
const DrawingsSchema = new mongoose.Schema({
    userId:   { type: String, default: 'default' },
    drawings: mongoose.Schema.Types.Mixed,
}, { timestamps: true });
DrawingsSchema.index({ userId: 1 }, { unique: true });

// ── Kimi AI settings ──
const KimiSettingsSchema = new mongoose.Schema({
    userId:  { type: String, default: 'default' },
    apiKey:  String,
    model:   String,
    baseUrl: String,
}, { timestamps: true });
KimiSettingsSchema.index({ userId: 1 }, { unique: true });

// ── Kimi AI analysis cache — keyed by "SYM:TF" ──
const KimiCacheSchema = new mongoose.Schema({
    userId: { type: String, default: 'default' },
    cache:  mongoose.Schema.Types.Mixed,   // { "BTCUSDT:1h": { dir, tp, sl, ... } }
}, { timestamps: true });
KimiCacheSchema.index({ userId: 1 }, { unique: true });

// ── Bybit credentials & active account ──
const BybitStoreSchema = new mongoose.Schema({
    userId:    { type: String, default: 'default' },
    activeEnv: String,
    mainnet:   mongoose.Schema.Types.Mixed,   // { apiKey, apiSecret }
    testnet:   mongoose.Schema.Types.Mixed,
}, { timestamps: true });
BybitStoreSchema.index({ userId: 1 }, { unique: true });

// ── Binance credentials ──
const BinanceStoreSchema = new mongoose.Schema({
    userId:      { type: String, default: 'default' },
    // Both fields are encrypted at rest by utils/credentials.js.
    apiKey:      { type: String, default: '' },
    apiSecret:   { type: String, default: '' },
    apiKeyMasked:{ type: String, default: '' },
    scope:       { type: String, enum: ['spot_futures', 'spot', 'futures'], default: 'futures' },
    testnet:     { type: Boolean, default: true },
    connected:   { type: Boolean, default: false },
    lastTestedAt:{ type: Date, default: null },
    lastTestOk:  { type: Boolean, default: null },
    lastTestMessage: { type: String, default: '' },
}, { timestamps: true });
BinanceStoreSchema.index({ userId: 1 }, { unique: true });

// ── Autopilot persistent state ──
const AutopilotStateSchema = new mongoose.Schema({
    userId:    { type: String, default: 'default' },
    running:   { type: Boolean, default: false },
    position:  mongoose.Schema.Types.Mixed,   // { sym, entry, sl, initSl, tp, side, size, isLong }
    triggered: mongoose.Schema.Types.Mixed,   // { tp40, tp50, sl60 }
    livePrice: { type: Number, default: 0 },
    logs:      { type: [mongoose.Schema.Types.Mixed], default: [] },
    startedAt: Date,
}, { timestamps: true });
AutopilotStateSchema.index({ userId: 1 }, { unique: true });

// ── User-connected AI providers (Build with AI + AI analysis) ──
// One user can connect any number of OpenAI-compatible or Anthropic-compatible
// endpoints; exactly one may be the default at a time.
const AiProviderSchema = new mongoose.Schema({
    userId:    { type: String, required: true },
    label:     { type: String, required: true },
    baseUrl:   { type: String, required: true },
    apiKey:    { type: String, default: '' },
    model:     { type: String, required: true },
    apiStyle:  { type: String, enum: ['openai', 'anthropic'], default: 'openai' },
    temperature: { type: Number, default: 0.4 },
    maxTokens: { type: Number, default: 1024 },
    isDefault: { type: Boolean, default: false },
    lastTestOk:      { type: Boolean, default: null },
    lastTestMessage: { type: String, default: '' },
    lastTestedAt:    { type: Date, default: null },
}, { timestamps: true });
AiProviderSchema.index({ userId: 1, updatedAt: -1 });

// Daily free-AI usage counters — one document per user per UTC day. This
// gives every account its own independent daily cap; nothing is shared
// between users. The TTL index cleans old counters up automatically.
const AiUsageSchema = new mongoose.Schema({
    userId: { type: String, required: true },
    day:    { type: String, required: true }, // YYYY-MM-DD (UTC)
    count:  { type: Number, default: 0 },
}, { timestamps: true });
AiUsageSchema.index({ userId: 1, day: 1 }, { unique: true });
AiUsageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 45 });

// ── Visual Strategy Builder ──
const StrategySchema = new mongoose.Schema({
    userId:          { type: String, required: true },
    name:            { type: String, default: 'My Strategy' },
    blocks:          { type: mongoose.Schema.Types.Mixed, default: { filters: [], conditions: [], actions: [] } },
    pineScript:      { type: String, default: '' },
    isActive:        { type: Boolean, default: false },
    isPaused:        { type: Boolean, default: false },
    coins:           { type: [String], default: [] },
    timeframe:       { type: String, default: '5m' },
    // Up to two additional signal timeframes (primary + extras = max 3).
    extraTimeframes: { type: [String], default: [] },
    scanInterval:    { type: Number, default: 30 },
    maxTradesPerDay:     { type: Number, default: 3 },
    dailyDrawdownLimit:  { type: Number, default: 50 },
    // Per-deployment closed-trade drawdown cap for this strategy (USD). 0 = off.
    maxDrawdownLimit:    { type: Number, default: 0 },
    // Start of the current deployment run. The max-drawdown guardrail only
    // counts closed trades from this point, so redeploying a stopped bot gets
    // a fresh budget instead of immediately inheriting the previous run's DD.
    runStartedAt:        { type: Date, default: null },
    // How many symbols this bot may hold at the same time. One position per
    // symbol; 1 keeps the old one-at-a-time behaviour.
    maxConcurrentPositions: { type: Number, default: 1 },
    tradingHoursFrom: { type: String, default: '' },
    tradingHoursTo:   { type: String, default: '' },
    exchange:         { type: String, default: 'binance' },
    // Exact connected account used for execution, e.g. "bybit:testnet" or
    // "binance:mainnet". Empty keeps the legacy behaviour (active Bybit env /
    // the single Binance store) for strategies saved before account selection.
    exchangeAccount:  { type: String, default: '' },
}, { timestamps: true });

const BotTradeSchema = new mongoose.Schema({
    userId:        { type: String, required: true },
    strategyId:    { type: String, required: true },
    exchange:      { type: String, enum: ['bybit', 'binance'], default: 'binance' },
    symbol:        { type: String, required: true },
    side:          { type: String, required: true },
    entryPrice:    { type: Number, default: 0 },
    exitPrice:     { type: Number, default: null },
    sl:            { type: Number, default: null },
    tp:            { type: Number, default: null },
    quantity:      { type: Number, default: 0 },
    leverage:      { type: Number, default: 1 },
    pnl:           { type: Number, default: 0 },
    status:        { type: String, default: 'open' },
    conditionsMet: { type: mongoose.Schema.Types.Mixed, default: {} },
    openedAt:      { type: Date, default: Date.now },
    closedAt:      { type: Date, default: null },
}, { timestamps: true });

// ── Agent settings (user config) ──
const AgentSettingsSchema = new mongoose.Schema({
    userId:                { type: String, default: 'default' },
    startTime:             { type: String, default: '08:00' },
    endTime:               { type: String, default: '18:00' },
    maxTrades:             { type: Number, default: 3 },
    scanInterval:          { type: Number, default: 30 },
    cooldownMinutes:       { type: Number, default: 15 },
    minScore:              { type: Number, default: 75 },
    basePositionSize:      { type: Number, default: 0 },
    maxLossPerTradePct:    { type: Number, default: 1 },
    dailyDrawdownPct:      { type: Number, default: 5 },
    maxConsecutiveLosses:  { type: Number, default: 3 },
    minVolume:             { type: Number, default: 30 },
    atrMin:                { type: Number, default: 0 },
    atrMax:                { type: Number, default: 9999999 },
    timeframe:             { type: String, default: '5m' },
    customCoins:           { type: String, default: '' },
    demoMode:              { type: Boolean, default: false },
    whatsappRecipient:     String,
    emailRecipient:        String,
    notifyOnTradePlaced:   { type: Boolean, default: true },
    notifyOnTradeClosed:   { type: Boolean, default: true },
    notifyOnAgentShutdown: { type: Boolean, default: true },
    notifyOnDailySummary:  { type: Boolean, default: true },
}, { timestamps: true });
AgentSettingsSchema.index({ userId: 1 }, { unique: true });

// ── Agent day sessions ──
const AgentSessionSchema = new mongoose.Schema({
    userId:            { type: String, default: 'default' },
    date:              String,
    tradesTaken:       { type: Number, default: 0 },
    wins:              { type: Number, default: 0 },
    losses:            { type: Number, default: 0 },
    totalPnl:          { type: Number, default: 0 },
    startBalance:      Number,
    endBalance:        Number,
    maxTrades:         { type: Number, default: 3 },
    consecutiveLosses: { type: Number, default: 0 },
    startedAt:         String,
    endedAt:           String,
    endReason:         String,
}, { timestamps: true });

// ── Agent individual trades ──
const AgentTradeSchema = new mongoose.Schema({
    userId:        { type: String, default: 'default' },
    sessionId:     String,
    symbol:        String,
    side:          String,
    entryPrice:    Number,
    closePrice:    Number,
    sl:            Number,
    tp:            Number,
    pnl:           Number,
    pnlPercent:    Number,
    aiScore:       Number,
    aiConfidence:  String,
    aiReasoning:   String,
    dcaCount:      { type: Number, default: 0 },
    openedAt:      String,
    closedAt:      String,
}, { timestamps: true });

// ── Agent runtime state (for resume on boot) ──
const AgentStateSchema = new mongoose.Schema({
    userId:       { type: String, default: 'default' },
    running:      { type: Boolean, default: false },
    status:       { type: String, default: 'idle' },
    sessionId:    String,
    date:         String,
    tradesTaken:  { type: Number, default: 0 },
    startBalance: { type: Number, default: 0 },
    lastScanAt:   { type: String, default: '' },
}, { timestamps: true });
AgentStateSchema.index({ userId: 1 }, { unique: true });

// ── Backtest / chart-replay sessions (manual backtesting tool) ──
const BacktestTradeSchema = new mongoose.Schema({
    direction:   { type: String, enum: ['long', 'short'], required: true },
    entryPrice:  { type: Number, required: true },
    entryTime:   { type: Number, required: true }, // candle open time, unix seconds
    exitPrice:   { type: Number, default: null },
    exitTime:    { type: Number, default: null },   // unix seconds
    size:        { type: Number, required: true },
    sl:          { type: Number, default: null },
    tp:          { type: Number, default: null },
    pnl:         { type: Number, default: 0 },
    rMultiple:   { type: Number, default: null },
    closeReason: { type: String, default: 'manual' }, // 'sl' | 'tp' | 'manual'
    notes:       { type: String, default: '' },
}, { timestamps: true });

const BacktestOpenPositionSchema = new mongoose.Schema({
    positionId:  { type: String, default: null },
    direction:   { type: String, enum: ['long', 'short'], required: true },
    entryPrice:  { type: Number, required: true },
    entryTime:   { type: Number, required: true },
    size:        { type: Number, required: true },
    sl:          { type: Number, default: null },
    tp:          { type: Number, default: null },
    initialRisk: { type: Number, default: null },
}, { _id: false });

const BacktestSessionSchema = new mongoose.Schema({
    userId:        { type: String, required: true },
    name:          { type: String, default: '' }, // user-facing session label ("Session name" in the create wizard)
    symbol:        { type: String, required: true },
    timeframe:     { type: String, default: '15m' },
    startDate:     { type: Date, required: true },
    startBalance:  { type: Number, default: 10000 },
    currentEquity: { type: Number, default: 10000 },
    cursorIndex:   { type: Number, default: 0 }, // how many candles have been revealed — lets a session resume where it left off
    cursorTime:    { type: Number, default: null }, // close time (unix seconds) of the last revealed candle - the timeframe-independent replay position, so switching timeframes keeps you at the same point in time
    viewFrom:      { type: Number, default: null }, // first visible chart time (unix seconds) - restores the user's last pan/zoom
    viewTo:        { type: Number, default: null }, // last visible chart time (unix seconds)
    openPosition:  { type: BacktestOpenPositionSchema, default: null }, // legacy single-position field
    openPositions: { type: [BacktestOpenPositionSchema], default: [] }, // concurrent paper positions
    status:        { type: String, enum: ['active', 'finished'], default: 'active' },
    trades:        { type: [BacktestTradeSchema], default: [] },
}, { timestamps: true });
BacktestSessionSchema.index({ userId: 1, updatedAt: -1 });

// ── Strategy backtests (automated rule simulation) ─────────────
const StrategyBacktestTradeSchema = new mongoose.Schema({
    direction:    { type: String, enum: ['LONG', 'SHORT'], required: true },
    entryBar:     { type: Number, default: 0 },
    exitBar:      { type: Number, default: 0 },
    entryTime:    { type: Number, required: true },
    exitTime:     { type: Number, required: true },
    entryPrice:   { type: Number, required: true },
    exitPrice:    { type: Number, required: true },
    size:         { type: Number, required: true },
    notional:     { type: Number, default: 0 },
    sl:           { type: Number, default: null },
    tp:           { type: Number, default: null },
    pnl:          { type: Number, default: 0 },
    pnlPct:       { type: Number, default: 0 },
    rMultiple:    { type: Number, default: null },
    fees:         { type: Number, default: 0 },
    closeReason:  { type: String, default: 'manual' },
    ambiguousExit:{ type: Boolean, default: false },
    gapExit:      { type: Boolean, default: false },
    holdBars:     { type: Number, default: 0 },
}, { _id: false });

const StrategyBacktestSchema = new mongoose.Schema({
    userId:        { type: String, required: true, index: true },
    strategyId:    { type: String, required: true, index: true },
    strategyName:  { type: String, default: '' },
    strategySnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    symbol:        { type: String, required: true },
    timeframe:     { type: String, default: '15m' },
    dateFrom:      { type: Date, required: true },
    dateTo:        { type: Date, required: true },
    settings:      { type: mongoose.Schema.Types.Mixed, default: {} },
    status:        { type: String, enum: ['queued', 'running', 'complete', 'error'], default: 'queued' },
    progress:      { type: Number, default: 0 }, // 0..100
    message:       { type: String, default: '' },
    error:         { type: String, default: '' },
    stats:         { type: mongoose.Schema.Types.Mixed, default: {} },
    equityCurve:   { type: [mongoose.Schema.Types.Mixed], default: [] },
    drawdownCurve: { type: [mongoose.Schema.Types.Mixed], default: [] },
    trades:        { type: [StrategyBacktestTradeSchema], default: [] },
    warnings:      { type: [String], default: [] },
    candleCount:   { type: Number, default: 0 },
    truncated:     { type: Boolean, default: false },
    stoppedReason: { type: String, default: '' },
    completedAt:   { type: Date, default: null },
}, { timestamps: true });
StrategyBacktestSchema.index({ userId: 1, createdAt: -1 });
StrategyBacktestSchema.index({ userId: 1, strategyId: 1, createdAt: -1 });

// ── Auth: Users ──
const UserSchema = new mongoose.Schema({
    firstName:           { type: String, required: true },
    lastName:            { type: String, default: '' },
    email:               { type: String, required: true, unique: true, lowercase: true, trim: true },
    password:            { type: String, required: true },
    phone:               { type: String, default: '' },
    role:                { type: String, enum: ['user', 'admin'], default: 'user' },
    accountTier:         { type: String, enum: ['free', 'premium'], default: 'free' },
    licenseKey:          { type: String, default: null },
    licenseStatus:       { type: String, enum: ['inactive', 'active', 'suspended'], default: 'inactive' },
    licenseActivatedAt:  { type: Date, default: null },
    licenseExpiresAt:    { type: Date, default: null },
    deviceFingerprint:   { type: String, default: null },
    lastIp:              { type: String, default: null },
    lastLogin:           { type: Date, default: null },
    // Single-session enforcement
    activeSessionToken:  { type: String, default: null },
    activeSessionAt:     { type: Date, default: null },
    // Security tracking
    loginHistory:        { type: [{ ip: String, userAgent: String, timestamp: Date, fingerprint: String, fingerprintMatch: Boolean }], default: [] },
    blockedAttempts:     { type: [{ timestamp: Date, ip: String, fingerprint: String }], default: [] },
    suspiciousActivity:  { type: Boolean, default: false },
}, { timestamps: true });
UserSchema.index({ email: 1 }, { unique: true });

// ── Auth: Licenses ──
const LicenseSchema = new mongoose.Schema({
    licenseKey:          { type: String, required: true, unique: true },
    buyerName:           { type: String, required: true },
    buyerContact:        { type: String, required: true },
    purchaseDate:        { type: String, required: true },
    price:               { type: Number, required: true },
    currency:            { type: String, default: 'USD' },
    status:              { type: String, enum: ['inactive', 'active', 'suspended'], default: 'inactive' },
    activatedByUserId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    activatedAt:         { type: Date, default: null },
    deviceFingerprint:   { type: String, default: null },
    ipHistory:           { type: [String], default: [] },
    notes:               { type: String, default: '' },
    expiresAt:           { type: Date, default: null },
    // Transfer tracking
    transferCount:       { type: Number, default: 0 },
    maxTransfers:        { type: Number, default: 2 },
    transferHistory:     { type: [{ date: Date, adminId: mongoose.Schema.Types.ObjectId, oldFingerprint: String }], default: [] },
}, { timestamps: true });
LicenseSchema.index({ licenseKey: 1 }, { unique: true });

// ── Auth: Admin app-level settings (key/value store) ──
const AppSettingsSchema = new mongoose.Schema({
    key:   { type: String, required: true },
    value: { type: String, default: '' },
}, { timestamps: true });
AppSettingsSchema.index({ key: 1 }, { unique: true });

// ── Public contact form submissions ───────────────────────────
const ContactSchema = new mongoose.Schema({
    name:      { type: String, required: true },
    email:     { type: String, required: true },
    phone:     { type: String, default: '' },
    message:   { type: String, required: true },
    read:      { type: Boolean, default: false },
}, { timestamps: true });

// ── Funded Account Challenges ──
const FundedChallengeSchema = new mongoose.Schema({
    userId:              { type: String, default: 'default' },
    title:               { type: String, default: 'My Challenge' },
    accountSize:         { type: Number, required: true },
    profitTargetPct:     { type: Number, default: 10 },
    maxDailyDrawdownPct: { type: Number, default: 5 },
    maxTotalDrawdownPct: { type: Number, default: 10 },
    startDate:           String,
    durationDays:        { type: Number, default: 30 },
    active:              { type: Boolean, default: true },
    status:              { type: String, default: 'active' }, // 'active' | 'passed' | 'failed'
    totalPnl:            { type: Number, default: 0 },
    dailyPnl:            { type: Number, default: 0 },
    dailyDate:           String,           // date string for dailyPnl reset
    dailyDrawdown:       { type: Number, default: 0 }, // worst daily loss (negative)
    totalDrawdown:       { type: Number, default: 0 }, // worst total drawdown from peak (negative)
    peakPnl:             { type: Number, default: 0 },
    tradesCount:         { type: Number, default: 0 },
    wins:                { type: Number, default: 0 },
    losses:              { type: Number, default: 0 },
}, { timestamps: true });

const ChallengeTradeSchema = new mongoose.Schema({
    userId:      { type: String, required: true },
    challengeId: { type: String, required: true },
    symbol:      { type: String, required: true },
    side:        { type: String, required: true }, // 'long' | 'short'
    orderType:   { type: String, default: 'market' },
    entryPrice:  { type: Number, required: true },
    exitPrice:   { type: Number, default: null },
    quantity:    { type: Number, required: true },
    leverage:    { type: Number, default: 1 },
    sl:          { type: Number, default: null },
    tp:          { type: Number, default: null },
    pnl:         { type: Number, default: 0 },
    rrAchieved:  { type: Number, default: null },
    status:      { type: String, default: 'open' }, // 'open' | 'closed'
    openedAt:    { type: Date, default: Date.now },
    closedAt:    { type: Date, default: null },
}, { timestamps: true });

// ── TradingView webhook signals ───────────────────────────────
// External TradingView alerts can call a per-user webhook URL. This lets a
// trader use any indicator that exists in TradingView even when Scanr does
// not have a matching block in its visual strategy builder.
const TradingViewWebhookSchema = new mongoose.Schema({
    userId:       { type: String, required: true },
    token:        { type: String, required: true },
    enabled:      { type: Boolean, default: true },
    // 'alert' = notify only, 'trade' = execute directly against Bybit,
    // 'strategy' = queue the signal for a strategy's TradingView Signal block.
    mode:         { type: String, enum: ['alert', 'trade', 'strategy'], default: 'alert' },
    defaultSymbol:{ type: String, default: '' },
    defaultQty:   { type: Number, default: 0 },
    maxQty:       { type: Number, default: 0 },
    lastAlertAt:  { type: Date, default: null },
    lastAction:   { type: String, default: '' },
    lastSymbol:   { type: String, default: '' },
    lastSignalName: { type: String, default: '' },
    lastError:    { type: String, default: '' },
    alertCount:   { type: Number, default: 0 },
}, { timestamps: true });
TradingViewWebhookSchema.index({ userId: 1 }, { unique: true });
TradingViewWebhookSchema.index({ token: 1 }, { unique: true });

// Inbound external signals, consumed once by the strategy engine.
// `signal` is the alert name (e.g. "my-squeeze"), so one webhook can feed
// several strategy rules while each alert stays distinguishable.
const ExternalSignalSchema = new mongoose.Schema({
    userId:      { type: String, required: true },
    source:      { type: String, default: 'tradingview' },
    signal:      { type: String, default: 'default' },
    symbol:      { type: String, required: true },
    action:      { type: String, enum: ['buy', 'sell', 'close'], required: true },
    price:       { type: Number, default: null },
    sl:          { type: Number, default: null },
    tp:          { type: Number, default: null },
    message:     { type: String, default: '' },
    strategyId:  { type: String, default: '' },
    receivedAt:  { type: Date, default: Date.now },
    expiresAt:   { type: Date, required: true },
    consumedAt:  { type: Date, default: null },
    consumedBy:  { type: String, default: '' },
}, { timestamps: true });
ExternalSignalSchema.index({ userId: 1, symbol: 1, consumedAt: 1, expiresAt: 1 });
ExternalSignalSchema.index({ receivedAt: -1 });
// Housekeeping: old signals do not need to stay around forever.
ExternalSignalSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86400 });

module.exports = {
    Settings:       mongoose.model('Settings',       SettingsSchema),
    Watchlist:      mongoose.model('Watchlist',      WatchlistSchema),
    FilterVis:      mongoose.model('FilterVis',      FilterVisSchema),
    PosSettings:    mongoose.model('PosSettings',    PosSettingsSchema),
    Drawings:       mongoose.model('Drawings',       DrawingsSchema),
    KimiSettings:   mongoose.model('KimiSettings',  KimiSettingsSchema),
    KimiCache:      mongoose.model('KimiCache',      KimiCacheSchema),
    BybitStore:     mongoose.model('BybitStore',     BybitStoreSchema),
    BinanceStore:   mongoose.model('BinanceStore',   BinanceStoreSchema),
    AutopilotState: mongoose.model('AutopilotState', AutopilotStateSchema),
    AgentSettings:  mongoose.model('AgentSettings', AgentSettingsSchema),
    AgentSession:   mongoose.model('AgentSession',  AgentSessionSchema),
    AgentTrade:     mongoose.model('AgentTrade',    AgentTradeSchema),
    AgentState:     mongoose.model('AgentState',    AgentStateSchema),
    User:             mongoose.model('User',             UserSchema),
    License:          mongoose.model('License',          LicenseSchema),
    AppSettings:      mongoose.model('AppSettings',      AppSettingsSchema),
    Contact:          mongoose.model('Contact',          ContactSchema),
    FundedChallenge:  mongoose.model('FundedChallenge',  FundedChallengeSchema),
    ChallengeTrade:   mongoose.model('ChallengeTrade',   ChallengeTradeSchema),
    Strategy:         mongoose.model('Strategy',         StrategySchema),
    AiProvider:       mongoose.model('AiProvider',       AiProviderSchema),
    AiUsage:          mongoose.model('AiUsage',          AiUsageSchema),
    BotTrade:         mongoose.model('BotTrade',         BotTradeSchema),
    BotLog:           mongoose.model('BotLog',           new mongoose.Schema({
        userId:     { type: String, required: true, index: true },
        strategyId: { type: String, default: null },
        timestamp:  { type: Date, default: Date.now },
        level:      { type: String, default: 'info' }, // info|warn|error|trade|signal
        message:    { type: String, required: true },
    }, { timestamps: false }).index({ userId: 1, timestamp: -1 })),
    PriceAlert:       mongoose.model('PriceAlert',       PriceAlertSchema),
    BacktestSession:  mongoose.model('BacktestSession',  BacktestSessionSchema),
    StrategyBacktest: mongoose.model('StrategyBacktest', StrategyBacktestSchema),
    TradingViewWebhook: mongoose.model('TradingViewWebhook', TradingViewWebhookSchema),
    ExternalSignal:   mongoose.model('ExternalSignal',   ExternalSignalSchema),

    // Trading journal: one record per trade a trader logs by hand, or that the
    // terminal journals automatically when an order is placed.
    JournalTrade: mongoose.model('JournalTrade', new mongoose.Schema({
        userId:      { type: String, required: true, index: true },
        source:      { type: String, enum: ['manual', 'terminal', 'bot'], default: 'manual' },
        symbol:      { type: String, required: true, uppercase: true, trim: true },
        side:        { type: String, enum: ['LONG', 'SHORT'], required: true },
        market:      { type: String, default: 'futures' },   // futures | spot
        orderType:   { type: String, default: '' },          // Market | Limit
        // pending = a limit order still waiting for its entry fill
        status:      { type: String, enum: ['pending', 'open', 'closed', 'cancelled'], default: 'open' },
        exchange:    { type: String, default: '' },          // binance | bybit
        venue:       { type: String, default: '' },          // demo | live
        timeframe:   { type: String, default: '5m' },        // chart timeframe at entry
        closeReason: { type: String, default: '' },          // SL | TP | manual | liquidation | canceled | other
        closeOrderId:{ type: String, default: '' },
        filledAt:    { type: Date, default: null },          // when the entry actually filled
        botTradeId:  { type: String, default: '' },          // one journal entry per strategy-bot trade
        exitChart:   { type: mongoose.Schema.Types.Mixed, default: null }, // candles captured at close
        entryChart:  { type: mongoose.Schema.Types.Mixed, default: null }, // candles captured at entry
        syncedAt:    { type: Date, default: null },
        entryPrice:  { type: Number, default: 0 },
        exitPrice:   { type: Number, default: 0 },
        quantity:    { type: Number, default: 0 },
        leverage:    { type: Number, default: 1 },
        stopLoss:    { type: Number, default: 0 },
        takeProfit:  { type: Number, default: 0 },
        openedAt:    { type: Date, default: Date.now },
        closedAt:    { type: Date, default: null },
        pnl:         { type: Number, default: 0 },
        fees:        { type: Number, default: 0 },
        rMultiple:   { type: Number, default: null },
        setup:       { type: String, default: '' },
        emotion:     { type: String, default: '' },
        rating:      { type: Number, default: 0 },
        tags:        [{ type: String }],
        mistakes:    { type: String, default: '' },
        notes:       { type: String, default: '' },
        screenshots: [{
            id:      { type: String, required: true },
            url:     { type: String, required: true },
            kind:    { type: String, default: 'entry' },
            caption: { type: String, default: '' },
            takenAt: { type: Date, default: Date.now },
        }],
        // Chart kinds ('entry' / 'exit') the user deleted on purpose, so the
        // page never draws the auto chart screenshot again for that entry.
        dismissedCharts: [{ type: String }],
        orderId:     { type: String, default: '' },
        strategyId:  { type: String, default: '' },
    }, { timestamps: true })
        .index({ userId: 1, openedAt: -1 })
        // One journal entry per strategy-bot trade, enforced by the database so
        // two sync passes can never journal the same bot trade twice.
        .index({ userId: 1, botTradeId: 1 }, {
            unique: true,
            partialFilterExpression: { botTradeId: { $gt: '' } },
            name: 'userId_1_botTradeId_1_unique',
        })
        // One auto-journal entry per terminal order id (retries / racing
        // requests can never duplicate the same order).
        .index({ userId: 1, orderId: 1 }, {
            unique: true,
            partialFilterExpression: { orderId: { $gt: '' } },
            name: 'userId_1_orderId_1_unique',
        })),

    // Auto-journal entries the user deleted on purpose (a strategy-bot trade
    // would otherwise be mirrored again by the next sync pass).
    JournalDismissal: mongoose.model('JournalDismissal', new mongoose.Schema({
        userId: { type: String, required: true, index: true },
        kind:   { type: String, default: 'bot' },
        refId:  { type: String, required: true },
    }, { timestamps: true }).index({ userId: 1, kind: 1, refId: 1 }, { unique: true })),

    // Custom Indicator Builder: user-defined pipeline of transform steps ending
    // in one Output block. Steps are the builder's own JSON definition.
    CustomIndicator: mongoose.model('CustomIndicator', new mongoose.Schema({
        userId:      { type: String, required: true, index: true },
        name:        { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: '', maxlength: 400 },
        icon:        { type: String, default: '', maxlength: 8 },
        steps:       { type: [mongoose.Schema.Types.Mixed], default: [] },
        isActive:    { type: Boolean, default: true },
    }, { timestamps: true }).index({ userId: 1, name: 1 })),

    // Crypto Economic Calendar: market-wide scheduled events (token unlocks,
    // macro releases, exchange listings/delistings, upgrades, ETF/regulatory
    // deadlines, expiries, governance votes). Structured for chart badges,
    // alerts, admin curation and future bot blackout checks.
    EconomicEvent: mongoose.model('EconomicEvent', new mongoose.Schema({
        title:          { type: String, required: true, trim: true, maxlength: 180 },
        type:           { type: String, enum: ['token_unlock', 'macro', 'exchange', 'network_upgrade', 'etf_regulatory', 'expiry', 'governance'], required: true, index: true },
        impact:         { type: String, enum: ['low', 'medium', 'high'], default: 'medium', index: true },
        startsAt:       { type: Date, required: true, index: true },
        endsAt:         { type: Date, default: null },
        allDay:         { type: Boolean, default: false },
        // Uppercase base tickers (BTC, ETH). Empty array = market-wide event.
        coins:          { type: [String], default: [], index: true },
        description:    { type: String, default: '', maxlength: 2000 },
        volatilityNote: { type: String, default: '', maxlength: 500 },
        // Type-specific fields: project, unlockAmount, percentOfCirculating,
        // exchanges[], source, sourceUrl, etc.
        details:        { type: mongoose.Schema.Types.Mixed, default: {} },
        source:         { type: String, default: 'manual' },
        sourceUrl:      { type: String, default: '' },
        // Stable key for static-seed events (e.g. annual macro schedule).
        seedKey:        { type: String, default: '', index: true },
        isActive:       { type: Boolean, default: true, index: true },
        createdBy:      { type: String, default: '' },
    }, { timestamps: true }).index({ isActive: 1, startsAt: 1 })),

    // Dedupe log so a user receives each calendar event alert only once.
    CalendarAlertSent: mongoose.model('CalendarAlertSent', new mongoose.Schema({
        userId:  { type: String, required: true },
        eventId: { type: String, required: true },
        sentAt:  { type: Date, default: Date.now },
    }, { timestamps: true }).index({ userId: 1, eventId: 1 }, { unique: true })),

    // Normalized token unlock rows synced from DefiLlama's public unlocks
    // dataset (defillama-datasets.llama.fi). Internal calendar API reads only
    // from this table — frontend never calls DefiLlama directly.
    TokenUnlock: mongoose.model('TokenUnlock', new mongoose.Schema({
        external_id:          { type: String, required: true, unique: true },
        protocol_slug:        { type: String, default: '', index: true },
        symbol:               { type: String, default: '', index: true },
        name:                 { type: String, default: '' },
        unlock_date:          { type: Date, required: true, index: true },
        amount_tokens:        { type: Number, default: 0 },
        usd_value:            { type: Number, default: null },
        pct_of_supply:        { type: Number, default: null },
        unlock_type:          { type: String, enum: ['cliff', 'linear'], default: 'cliff' },
        allocation_breakdown: { type: mongoose.Schema.Types.Mixed, default: [] },
        price_usd:            { type: Number, default: null },
        source:               { type: String, default: 'defillama' },
        source_url:           { type: String, default: '' },
        fetched_at:           { type: Date, default: Date.now, index: true },
    }, { timestamps: true }).index({ unlock_date: 1, symbol: 1 })),

    // Normalized CryptoPanic news posts (per-filter rows, deduped by external
    // id + category_filter). Internal /api/calendar/news reads only this table.
    NewsItem: mongoose.model('NewsItem', new mongoose.Schema({
        external_id:     { type: String, required: true },
        headline:        { type: String, required: true, maxlength: 600 },
        source_title:    { type: String, default: '' },
        source_domain:   { type: String, default: '' },
        source_url:      { type: String, default: '' },
        coins:           { type: [String], default: [], index: true },
        sentiment_votes: { type: mongoose.Schema.Types.Mixed, default: {} },
        published_at:    { type: Date, required: true, index: true },
        category_filter: { type: String, default: 'latest', index: true },
        fetched_at:      { type: Date, default: Date.now, index: true },
    }, { timestamps: true })
        .index({ external_id: 1, category_filter: 1 }, { unique: true })
        .index({ category_filter: 1, published_at: -1 })),

    // Health/status record for scheduled calendar data jobs (unlocks, news).
    CalendarJobStatus: mongoose.model('CalendarJobStatus', new mongoose.Schema({
        key:            { type: String, required: true, unique: true },
        lastRunAt:      { type: Date, default: null },
        lastSuccessAt:  { type: Date, default: null },
        lastError:      { type: String, default: '' },
        lastCount:      { type: Number, default: 0 },
        lastDurationMs: { type: Number, default: 0 },
        lastDetails:    { type: mongoose.Schema.Types.Mixed, default: {} },
    }, { timestamps: true })),

    // AI Copilot saved conversations (recent chats in the sidebar).
    CopilotChat: mongoose.model('CopilotChat', new mongoose.Schema({
        userId:            { type: String, required: true, index: true },
        title:             { type: String, default: 'New conversation' },
        messages:          { type: mongoose.Schema.Types.Mixed, default: [] },
        editingStrategyId: { type: String, default: '' },
    }, { timestamps: true }).index({ userId: 1, updatedAt: -1 })),
};
