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
    // Forex mode has its own scanner board so switching modes never overwrites
    // the crypto board. `activeMode` only changes which market the UI targets.
    activeMode:     { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    forexScannerCards: { type: [ScannerCardSchema], default: [] },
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
    // Which trading account the user last picked: '' = automatic (real
    // exchange when connected, otherwise the Scanr demo account),
    // 'binance:mainnet' | 'oanda:live' | 'demo:paper'.
    activeAccount: { type: String, default: '' },
    // Crypto Economic Calendar alert subscription (uses the Discord/Telegram
    // channels configured above).
    calendarAlerts: {
        enabled:     { type: Boolean, default: false },
        windowHours: { type: Number, default: 24 },
        impacts:     { type: [String], default: ['high'] },
    },
    // In-app notification centre preferences (per type; default all on).
    // Also used by the notification service to decide whether to create a
    // notification for the user. Keys: trade, price_alert, news, announcement, calendar.
    notifications: {
        trade:        { type: Boolean, default: true },
        price_alert:  { type: Boolean, default: true },
        news:         { type: Boolean, default: true },
        announcement: { type: Boolean, default: true },
        calendar:     { type: Boolean, default: true },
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
PriceAlertSchema.index({ userId: 1, triggered: 1, createdAt: -1 });
PriceAlertSchema.index({ triggered: 1, symbol: 1 });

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
    // Binance Demo Trading / testnet was removed. Kept for old documents only;
    // Scanr always talks to the live Binance API now.
    testnet:     { type: Boolean, default: false },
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
    // Asset-class routing. Crypto strategies keep venue 'binance' and every
    // existing field; forex strategies use canonical OANDA symbols (EUR_USD)
    // and execute through the OANDA adapter.
    assetClass:       { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    venue:            { type: String, default: 'binance' },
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
    // Forex trades are sized in OANDA units; crypto keeps using `quantity`.
    units:         { type: Number, default: 0 },
    assetClass:    { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    leverage:      { type: Number, default: 1 },
    pnl:           { type: Number, default: 0 },
    status:        { type: String, default: 'open' },
    conditionsMet: { type: mongoose.Schema.Types.Mixed, default: {} },
    openedAt:      { type: Date, default: Date.now },
    closedAt:      { type: Date, default: null },
}, { timestamps: true });
StrategySchema.index({ userId: 1, updatedAt: -1 });
StrategySchema.index({ userId: 1, isActive: 1 });
StrategySchema.index({ isActive: 1 });
BotTradeSchema.index({ userId: 1, openedAt: -1 });
BotTradeSchema.index({ userId: 1, strategyId: 1, status: 1, openedAt: -1 });

// ── DCA Bot (dedicated engine, not a Strategy Builder strategy) ──────────────
// A DCA deal opens with a base order, adds scaled safety orders at widening
// deviations from the last fill, and takes profit from the BLENDED average
// entry. Orders rest on the exchange; the engine reacts to fills.
const DcaBotSchema = new mongoose.Schema({
    userId:                  { type: String, required: true, index: true },
    name:                    { type: String, default: 'My DCA Bot' },
    venue:                   { type: String, enum: ['binance', 'oanda'], default: 'binance' },
    exchangeAccount:         { type: String, default: '' },
    symbol:                  { type: String, required: true, uppercase: true, trim: true },
    direction:               { type: String, enum: ['long', 'short'], default: 'long' },
    baseOrderSize:           { type: Number, default: 50 },          // quote currency of the first order
    safetyOrderSize:         { type: Number, default: 25 },          // quote currency of the FIRST safety order
    safetyOrderSizeScale:    { type: Number, default: 1.5 },         // size multiplier per safety order
    maxSafetyOrders:         { type: Number, default: 5, min: 0, max: 20 },
    priceDeviationPct:       { type: Number, default: 1.5 },         // % adverse move from the last fill for safety order 1
    priceDeviationScale:     { type: Number, default: 1.2 },         // deviation % multiplier per level
    takeProfitPct:           { type: Number, default: 1.5 },         // % from blended average entry
    stopLossPct:             { type: Number, default: 0 },           // optional hard stop from blended average; 0 = off
    maxActiveDeals:          { type: Number, default: 1 },           // concurrent deals for this bot (single-pair bots run 1)
    cooldownAfterCloseMinutes: { type: Number, default: 15 },        // wait before the next deal after a close
    status:                  { type: String, enum: ['running', 'paused', 'stopped'], default: 'stopped', index: true },
    startedAt:               { type: Date, default: null },
    stoppedAt:               { type: Date, default: null },
    nextDealAt:              { type: Date, default: null },
    lastPollAt:              { type: Date, default: null },
    lastError:               { type: String, default: '' },
    closedDeals:             { type: Number, default: 0 },
    realizedPnl:             { type: Number, default: 0 },
    feesPaid:                { type: Number, default: 0 },
    leverage:                { type: Number, default: 1 },
    // Entry trigger: 'immediate' opens a deal whenever the bot is idle;
    // 'indicator' waits until entryConditions become true on entryTimeframe.
    // Conditions are Strategy-Builder style blocks ({ id, type, params }) and
    // triggerState keeps the last evaluation for edge detection.
    entryTrigger:            { type: String, enum: ['immediate', 'indicator'], default: 'immediate' },
    entryTimeframe:          { type: String, default: '15m' },
    entryConditions:         { type: [mongoose.Schema.Types.Mixed], default: [] },
    triggerState:            { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });
DcaBotSchema.index({ status: 1, venue: 1 });
DcaBotSchema.index({ userId: 1, createdAt: -1 });

const DcaOrderSchema = new mongoose.Schema({
    orderId:   { type: String, default: '' },
    price:     { type: Number, default: 0 },
    qty:       { type: Number, default: 0 },
    filledAt:  { type: Date, default: null },
    level:     { type: Number, default: 0 },
    commission:{ type: Number, default: 0 },
}, { _id: false });

const DcaDealSchema = new mongoose.Schema({
    dcaBotId:            { type: String, required: true, index: true },
    userId:              { type: String, required: true, index: true },
    symbol:              { type: String, required: true, uppercase: true },
    direction:           { type: String, enum: ['long', 'short'], default: 'long' },
    status:              { type: String, enum: ['active', 'completed', 'cancelled'], default: 'active', index: true },
    safetyOrdersFilled:  { type: Number, default: 0 },
    baseOrderId:         { type: String, default: '' },
    baseOrderPrice:      { type: Number, default: 0 },
    baseOrderQty:        { type: Number, default: 0 },
    baseFilledAt:        { type: Date, default: null },
    safetyOrders:        { type: [DcaOrderSchema], default: [] },    // filled safety orders only
    pendingSafety:       { type: mongoose.Schema.Types.Mixed, default: null }, // { orderId, price, qty, level }
    safetySkippedLevel:  { type: Number, default: 0 }, // set when a safety level is below the exchange minimum (self-heal must not retry it)
    averageEntryPrice:   { type: Number, default: 0 },
    totalQty:            { type: Number, default: 0 },
    takeProfitPrice:     { type: Number, default: 0 },
    stopLossPrice:       { type: Number, default: 0 },
    tpOrderId:           { type: String, default: '' },
    tpOrderPrice:        { type: Number, default: 0 },
    slOrderId:           { type: String, default: '' },
    slOrderPrice:        { type: Number, default: 0 },
    realizedPnl:         { type: Number, default: 0 },
    fees:                { type: Number, default: 0 },
    exitPrice:           { type: Number, default: 0 },
    closeReason:         { type: String, default: '' },               // TP | SL | manual | cancelled
    openedAt:            { type: Date, default: Date.now },
    closedAt:            { type: Date, default: null },
}, { timestamps: true });
DcaDealSchema.index({ userId: 1, openedAt: -1 });
DcaDealSchema.index({ dcaBotId: 1, status: 1 });

// ── Grid Bot (dedicated engine) ──────────────────────────────────────────────
const GridBotSchema = new mongoose.Schema({
    userId:             { type: String, required: true, index: true },
    name:               { type: String, default: 'My Grid Bot' },
    venue:              { type: String, enum: ['binance', 'oanda'], default: 'binance' },
    exchangeAccount:    { type: String, default: '' },
    symbol:             { type: String, required: true, uppercase: true, trim: true },
    direction:          { type: String, enum: ['long', 'short', 'neutral'], default: 'neutral' },
    upperPrice:         { type: Number, required: true },
    lowerPrice:         { type: Number, required: true },
    gridCount:          { type: Number, default: 20, min: 2, max: 200 },
    investmentAmount:   { type: Number, default: 500 },              // total quote capital spread across the grid
    gridMode:           { type: String, enum: ['arithmetic', 'geometric'], default: 'arithmetic' },
    leverage:           { type: Number, default: 1, min: 1, max: 125 },
    trailingUp:         { type: Boolean, default: false },
    trailingDown:       { type: Boolean, default: false },
    status:             { type: String, enum: ['running', 'paused', 'stopped'], default: 'stopped', index: true },
    startedAt:          { type: Date, default: null },
    stoppedAt:          { type: Date, default: null },
    lastPollAt:         { type: Date, default: null },
    lastError:          { type: String, default: '' },
    realizedProfit:     { type: Number, default: 0 },
    totalFees:          { type: Number, default: 0 },
    completedCycles:    { type: Number, default: 0 },
    gridShiftCount:     { type: Number, default: 0 },
    inventoryQty:       { type: Number, default: 0 },                // signed net base position held by the grid
    avgInventoryCost:   { type: Number, default: 0 },
    initialPrice:       { type: Number, default: 0 },
    // ── Spot grid v2 (Altrady-style) ────────────────────────────────────────
    spotGrid:           { type: Boolean, default: false, index: true }, // true → handled by spotGrid.js (Binance Spot)
    baseAsset:          { type: String, default: 'BTC' },
    quoteAsset:         { type: String, default: 'USDT' },
    takeProfitEnabled:  { type: Boolean, default: true },
    takeProfitPrice:    { type: Number, default: 0 },
    stopLossEnabled:    { type: Boolean, default: true },
    stopLossPrice:      { type: Number, default: 0 },
    autoCloseEnabled:   { type: Boolean, default: false },
    autoCloseHours:     { type: Number, default: 24 },
    autoCloseAt:        { type: Date, default: null },
    autoTopUpFees:      { type: Boolean, default: false },
    feeRate:            { type: Number, default: 0.001 },
    feeTopUps:          { type: Number, default: 0 },
    behaviorOnTp:       { type: String, enum: ['convert_quote', 'convert_base', 'cancel'], default: 'convert_quote' },
    behaviorOnSl:       { type: String, enum: ['convert_quote', 'convert_base', 'cancel'], default: 'convert_quote' },
    behaviorOnAutoClose:{ type: String, enum: ['convert_quote', 'convert_base', 'cancel'], default: 'convert_quote' },
    fundingMode:        { type: String, enum: ['quote', 'both', 'base'], default: 'quote' },
    initialBaseQty:     { type: Number, default: 0 },
    initialBaseBudget:  { type: Number, default: 0 },
    quoteBudget:        { type: Number, default: 0 },
    closeReason:        { type: String, default: '' },
    closedAt:           { type: Date, default: null },
    pnlHistory:         { type: [{ t: Number, v: Number }], default: [] },
    // Every buy entry the grid made: initial market buy + filled grid buy orders.
    entryFills:         { type: [{ t: Number, price: Number, qty: Number, kind: String, levelIndex: Number }], default: [] },
    fillsCount:         { type: Number, default: 0 },
    buysCount:          { type: Number, default: 0 },
    sellsCount:         { type: Number, default: 0 },
}, { timestamps: true });
GridBotSchema.index({ status: 1, venue: 1 });
GridBotSchema.index({ userId: 1, createdAt: -1 });

const GridLevelSchema = new mongoose.Schema({
    gridBotId:      { type: String, required: true, index: true },
    userId:         { type: String, required: true },
    levelIndex:     { type: Number, required: true },
    price:          { type: Number, required: true },
    side:           { type: String, enum: ['buy', 'sell', ''], default: '' }, // side of the order resting here
    orderId:        { type: String, default: null },
    status:         { type: String, enum: ['pending', 'filled', 'empty'], default: 'empty' },
    qty:            { type: Number, default: 0 },                     // resting order quantity
    sourceLevel:    { type: Number, default: null },                  // entry level whose lot this exit order closes
    filledQty:      { type: Number, default: 0 },
    fillPrice:      { type: Number, default: 0 },
    filledAt:       { type: Date, default: null },
    // An entry fill held at this level until its paired exit order fills.
    lotQty:         { type: Number, default: 0 },
    lotPrice:       { type: Number, default: 0 },
    lotAt:          { type: Date, default: null },
}, { timestamps: true });
GridLevelSchema.index({ gridBotId: 1, levelIndex: 1 }, { unique: true });
GridLevelSchema.index({ gridBotId: 1, orderId: 1 });

const GridFillSchema = new mongoose.Schema({
    gridBotId:    { type: String, required: true, index: true },
    userId:       { type: String, required: true, index: true },
    symbol:       { type: String, default: '' },
    buyPrice:     { type: Number, required: true },
    sellPrice:    { type: Number, required: true },
    qty:          { type: Number, required: true },
    profit:       { type: Number, default: 0 },                       // (sellPrice − buyPrice) × qty − fees
    fees:         { type: Number, default: 0 },
    buyLevelIndex:  { type: Number, default: null },
    sellLevelIndex: { type: Number, default: null },
    side:         { type: String, default: 'long' },                  // cycle opened by buy (long) or sell (short)
    buyAt:        { type: Date, default: null },                      // when the base lot was bought (arrow anchor)
    filledAt:     { type: Date, default: Date.now },                  // when the sell closed the cycle
}, { timestamps: true });
GridFillSchema.index({ gridBotId: 1, filledAt: -1 });
GridFillSchema.index({ userId: 1, filledAt: -1 });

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
AgentSessionSchema.index({ userId: 1, date: 1 });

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
AgentTradeSchema.index({ userId: 1, closedAt: -1 });
AgentTradeSchema.index({ userId: 1, sessionId: 1 });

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
    assetClass:    { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    venue:         { type: String, default: 'binance' },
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
    margin:       { type: Number, default: 0 },
    leverage:     { type: Number, default: 1 },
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
    licenseKey:          { type: String, default: null },
    licenseStatus:       { type: String, enum: ['inactive', 'active', 'suspended'], default: 'inactive' },
    licenseActivatedAt:  { type: Date, default: null },
    licenseExpiresAt:    { type: Date, default: null },
    // Referrals: the userId of the person whose referral link brought this
    // user in (null when they signed up without one). Detailed attribution,
    // discount and reward state lives in the ReferralSignup collection.
    referredBy:          { type: String, default: null, index: true },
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
    // Post-signup onboarding wizard. `required` is only set for accounts
    // created after the wizard shipped, so existing users are never interrupted.
    onboarding: {
        required:      { type: Boolean, default: false },
        completed:     { type: Boolean, default: true },
        source:        { type: String, default: '' },   // How did you hear about us?
        sourceOther:   { type: String, default: '' },
        tradingFocus:  { type: String, default: '' },   // Crypto | Forex | Crypto & Forex
        experience:    { type: String, default: '' },   // Beginner | Some experience | Experienced
        goal:          { type: String, default: '' },   // Learn & practice | Automate with bots | ...
        accountChoice: { type: String, default: '' },   // Binance live | OANDA live | Scanr demo
        completedAt:   { type: Date, default: null },
        // Post-onboarding guided tour on the Dashboard (new accounts only).
        tourRequired:  { type: Boolean, default: false },
        tourCompleted: { type: Boolean, default: true },
        tourSkipped:   { type: Boolean, default: false },
        tourCompletedAt: { type: Date, default: null },
    },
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

// ── Referrals (user affiliate programme) ──────────────────────────────
// One Referral per user who creates a referral link. `code` is the public
// identifier that travels in the share link (/register?ref=CODE).
const ReferralSchema = new mongoose.Schema({
    userId:          { type: String, required: true, unique: true, index: true },
    code:            { type: String, required: true, unique: true, uppercase: true, trim: true },
    clicks:          { type: Number, default: 0 },
    signups:         { type: Number, default: 0 },
    paidConversions: { type: Number, default: 0 },
    rewardsEarned:   { type: Number, default: 0 },
}, { timestamps: true });

// Attribution record: one per user who registered with someone's referral
// code. Holds the referred user's 20%-off-first-purchase discount and the
// details of the purchase that converted the referral.
const ReferralSignupSchema = new mongoose.Schema({
    referralId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Referral', required: true, index: true },
    referrerUserId: { type: String, required: true, index: true },
    referredUserId: { type: String, required: true, unique: true },
    code:           { type: String, required: true, uppercase: true },
    status:         { type: String, enum: ['signed_up', 'paid'], default: 'signed_up', index: true },
    // Referred user's welcome discount: 20% off their first purchase, any plan.
    discountPct:    { type: Number, default: 20 },
    discountUsed:   { type: Boolean, default: false },
    signedUpAt:     { type: Date, default: Date.now },
    firstPurchase: {
        plan:           { type: String, default: '' },
        originalAmount: { type: Number, default: 0 },
        discountAmount: { type: Number, default: 0 },
        chargedAmount:  { type: Number, default: 0 },
        currency:       { type: String, default: 'USD' },
        orderId:        { type: String, default: '' },
        purchasedAt:    { type: Date, default: null },
    },
    convertedAt:    { type: Date, default: null },
    rewardId:       { type: mongoose.Schema.Types.ObjectId, ref: 'ReferralReward', default: null },
}, { timestamps: true });
ReferralSignupSchema.index({ referrerUserId: 1, signedUpAt: -1 });

// The referrer's reward for one paid referral: 1 month free on a paid plan.
// `earned` = banked and waiting for the paid-plan system to apply it
// (applyReward marks it `applied` once granted).
const ReferralRewardSchema = new mongoose.Schema({
    userId:         { type: String, required: true, index: true },
    signupId:       { type: mongoose.Schema.Types.ObjectId, ref: 'ReferralSignup', required: true, unique: true },
    referredUserId: { type: String, required: true },
    type:           { type: String, enum: ['free_month'], default: 'free_month' },
    title:          { type: String, default: '1 month free paid plan' },
    months:         { type: Number, default: 1 },
    status:         { type: String, enum: ['earned', 'applied', 'void'], default: 'earned', index: true },
    orderId:        { type: String, default: '' },
    earnedAt:       { type: Date, default: Date.now },
    appliedAt:      { type: Date, default: null },
    appliedPlan:    { type: String, default: '' },
    note:           { type: String, default: '' },
}, { timestamps: true });
ReferralRewardSchema.index({ userId: 1, earnedAt: -1 });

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
// Migration note (CHAL): new fields are additive with defaults; userId is now
// required (legacy docs always carry one — it was set from the session).
// The idempotencyKey unique index is partial (string keys only), so legacy
// trades without a key cannot collide; no dedupe step is needed.
const FundedChallengeSchema = new mongoose.Schema({
    userId:              { type: String, required: true },
    title:               { type: String, default: 'My Challenge', maxlength: 80 },
    accountSize:         { type: Number, required: true, min: [0.01, 'Account size must be positive'] },
    profitTargetPct:     { type: Number, default: 10, min: 0.0001, max: 10000 },
    maxDailyDrawdownPct: { type: Number, default: 5, min: 0.0001, max: 100 },
    maxTotalDrawdownPct: { type: Number, default: 10, min: 0.0001, max: 100 },
    startDate:           { type: String, required: true },
    durationDays:        { type: Number, default: 30, min: 1, max: 3650 },
    active:              { type: Boolean, default: true },
    status:              { type: String, enum: ['active', 'passed', 'failed'], default: 'active' },
    totalPnl:            { type: Number, default: 0 },
    dailyPnl:            { type: Number, default: 0 },
    dailyDate:           String,           // UTC date string for dailyPnl/dailyDrawdown
    dailyDrawdown:       { type: Number, default: 0 }, // today's worst equity drop from day-start equity (negative, UTC)
    worstDailyDrawdown:  { type: Number, default: 0 }, // worst daily equity drop ever (negative)
    totalDrawdown:       { type: Number, default: 0 }, // worst STATIC drawdown below starting balance (negative)
    totalDrawdownBasis:  { type: String, default: null }, // 'static' once recomputed under CHAL-09 rules
    peakPnl:             { type: Number, default: 0 },
    equity:              { type: Number, default: null }, // balance + unrealised, last checker evaluation
    unrealisedPnl:       { type: Number, default: 0 },
    dayStartEquity:      { type: Number, default: null },
    dayStartDate:        { type: String, default: null }, // UTC
    reservedMargin:      { type: Number, default: 0 }, // margin reserved by open/pending trades
    hasTrades:           { type: Boolean, default: false }, // rules lock once true
    terminalAt:          { type: Date, default: null },
    terminalReason:      { type: String, default: null }, // profit-target|daily-drawdown|total-drawdown|expired
    settledAt:           { type: Date, default: null },
    lastCheckedAt:       { type: Date, default: null },
    metricsVersion:      { type: Number, default: 0 }, // optimistic concurrency for recalc writes
    tradesCount:         { type: Number, default: 0 },
    wins:                { type: Number, default: 0 },
    losses:              { type: Number, default: 0 },
}, { timestamps: true });
FundedChallengeSchema.index({ userId: 1, createdAt: -1 });
FundedChallengeSchema.index({ status: 1, settledAt: 1 });

const ChallengeTradeSchema = new mongoose.Schema({
    userId:      { type: String, required: true },
    challengeId: { type: String, required: true },
    symbol:      { type: String, required: true, uppercase: true, trim: true },
    side:        { type: String, enum: ['long', 'short'], required: true },
    orderType:   { type: String, enum: ['market', 'limit'], default: 'market' },
    entryPrice:  { type: Number, required: true, min: 0.00000001 },
    limitPrice:  { type: Number, default: null },
    exitPrice:   { type: Number, default: null },
    quantity:    { type: Number, required: true, min: 0.00000001 }, // margin in USDT
    leverage:    { type: Number, default: 1, min: 1, max: 125 },
    sl:          { type: Number, default: null },
    tp:          { type: Number, default: null },
    liquidationPrice: { type: Number, default: null },
    pnl:         { type: Number, default: 0 },
    fees:        { type: Number, default: 0 },
    funding:     { type: Number, default: 0 },
    rrAchieved:  { type: Number, default: null },
    status:      { type: String, enum: ['pending', 'open', 'closed', 'cancelled'], default: 'open' },
    closeReason: { type: String, enum: [null, 'manual', 'stop-loss', 'take-profit', 'liquidation', 'deadline', 'challenge-ended', 'cancelled'], default: null },
    idempotencyKey: { type: String, default: null },
    openedAt:    { type: Date, default: Date.now },
    filledAt:    { type: Date, default: null },
    closedAt:    { type: Date, default: null },
}, { timestamps: true });
ChallengeTradeSchema.index({ challengeId: 1, userId: 1, status: 1, openedAt: -1 });
ChallengeTradeSchema.index({ userId: 1, challengeId: 1 });
ChallengeTradeSchema.index(
    { challengeId: 1, idempotencyKey: 1 },
    { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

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

// ── Scanr Demo (paper) account ──────────────────────────────────────────────
// One virtual account per user, separate from every other user's. Orders are
// filled against live public market prices; positions, pending limit orders
// and closed trades are tracked per user so the Terminal, Bots, Dashboard and
// Journal work exactly as they do with a connected live exchange.
const DemoAccountSchema = new mongoose.Schema({
    userId:          { type: String, required: true, unique: true, index: true },
    balance:         { type: Number, default: 10000 },   // realized cash balance
    startingBalance: { type: Number, default: 10000 },
    currency:        { type: String, default: 'USD' },
    orderSeq:        { type: Number, default: 0 },
    resetAt:         { type: Date, default: null },
    // Paper-trading wallet for the spot grid engine (kept apart from the futures demo balance).
    spotWallet:      { type: mongoose.Schema.Types.Mixed, default: null },
    // Paper-trading wallet for DCA bots on Scanr Demo (virtual margin, positions, simulated orders).
    dcaWallet:       { type: mongoose.Schema.Types.Mixed, default: null },
    // Paper-trading USD wallet for OANDA-style forex bots (DCA ladder + classic grid).
    forexWallet:     { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });

const DemoPositionSchema = new mongoose.Schema({
    userId:              { type: String, required: true, index: true },
    orderId:             { type: String, default: '' },
    symbol:              { type: String, required: true, uppercase: true, trim: true },
    assetClass:          { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    market:              { type: String, default: 'futures' },  // futures | spot | forex
    side:                { type: String, enum: ['Buy', 'Sell'], required: true },
    qty:                 { type: Number, required: true },      // contracts / units
    entryPrice:          { type: Number, required: true },
    leverage:            { type: Number, default: 1 },
    margin:              { type: Number, default: 0 },          // reserved margin in account currency
    marginRate:          { type: Number, default: 0 },
    quoteToAccountRate:  { type: Number, default: 1 },
    sl:                  { type: Number, default: 0 },
    tp:                  { type: Number, default: 0 },
    source:              { type: String, default: 'terminal' }, // terminal | bot | limit
    strategyId:          { type: String, default: '' },
    botTradeId:          { type: String, default: '' },
    openedAt:            { type: Date, default: Date.now },
}, { timestamps: true });
DemoPositionSchema.index({ userId: 1, symbol: 1, openedAt: -1 });

const DemoOrderSchema = new mongoose.Schema({
    userId:      { type: String, required: true, index: true },
    orderId:     { type: String, required: true },
    symbol:      { type: String, required: true, uppercase: true, trim: true },
    assetClass:  { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    market:      { type: String, default: 'futures' },
    side:        { type: String, enum: ['Buy', 'Sell'], required: true },
    orderType:   { type: String, default: 'Limit' },
    price:       { type: Number, required: true },
    qty:         { type: Number, required: true },
    leverage:    { type: Number, default: 1 },
    marginMode:  { type: String, default: 'ISOLATED' },
    sl:          { type: Number, default: 0 },
    tp:          { type: Number, default: 0 },
    source:      { type: String, default: 'terminal' },
    strategyId:  { type: String, default: '' },
    status:      { type: String, default: 'open' },
    createdAt:   { type: Date, default: Date.now },
}, { timestamps: true });
DemoOrderSchema.index({ userId: 1, orderId: 1 }, { unique: true });
DemoOrderSchema.index({ userId: 1, status: 1, createdAt: -1 });

const DemoTradeSchema = new mongoose.Schema({
    userId:             { type: String, required: true, index: true },
    tradeId:            { type: String, required: true },
    orderId:            { type: String, default: '' },   // reference to the opening order
    symbol:             { type: String, required: true, uppercase: true, trim: true },
    assetClass:         { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
    market:             { type: String, default: 'futures' },
    side:               { type: String, enum: ['Buy', 'Sell'], required: true },
    exitSide:           { type: String, default: '' },
    qty:                { type: Number, required: true },
    entryPrice:         { type: Number, required: true },
    exitPrice:          { type: Number, required: true },
    pnl:                { type: Number, default: 0 },
    fee:                { type: Number, default: 0 },
    leverage:           { type: Number, default: 1 },
    quoteToAccountRate: { type: Number, default: 1 },
    closeReason:        { type: String, default: 'manual' }, // manual | sl | tp | limit
    source:             { type: String, default: 'terminal' },
    strategyId:         { type: String, default: '' },
    botTradeId:         { type: String, default: '' },
    openedAt:           { type: Date, default: Date.now },
    closedAt:           { type: Date, default: Date.now },
}, { timestamps: true });
DemoTradeSchema.index({ userId: 1, closedAt: -1 });
DemoTradeSchema.index({ userId: 1, orderId: 1 });
DemoTradeSchema.index({ userId: 1, tradeId: 1 }, { unique: true });

// ── Public trade P&L share cards (social link previews) ──
// One document per shared card: sanitized trade snapshot, caption and the
// browser-rendered 1200x900 PNG that /s/:id serves to social crawlers.
const TradeShareSchema = new mongoose.Schema({
    _id:        { type: String },                 // short random public id
    userId:     { type: String, required: true, index: true },
    trade:      { type: mongoose.Schema.Types.Mixed, required: true },
    caption:    { type: String, default: '', maxlength: 1200 },
    image:      { type: Buffer, required: true },
    imageMime:  { type: String, default: 'image/png' },
    imageSize:  { type: Number, default: 0 },
    imageHash:  { type: String, default: '', index: true },
    verified:   { type: Boolean, default: false },
    verificationStatus: { type: String, enum: ['verified', 'unverified'], default: 'unverified' },
    journalTradeId: { type: String, default: '' },
    expiresAt:  { type: Date, default: null },
    deletedAt:  { type: Date, default: null },
    createdAt:  { type: Date, default: Date.now },
}, { versionKey: false });
TradeShareSchema.index({ userId: 1, createdAt: -1 });
TradeShareSchema.index({ userId: 1, imageHash: 1 });
TradeShareSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ── Influencer / affiliate programme (manually approved partners) ───────────
// One application per influencer. `slug` (link /r/<slug>), `couponCode` and
// `token` (private dashboard link) are only generated when an admin approves.
const AffiliateSchema = new mongoose.Schema({
    name:           { type: String, required: true, trim: true, maxlength: 80 },
    email:          { type: String, required: true, lowercase: true, trim: true, index: true, maxlength: 254 },
    socialHandles:  [{ platform: { type: String, default: 'other' }, handle: { type: String, default: '' }, followerCount: { type: Number, default: 0 } }],
    requestedSlug:  { type: String, default: '' },
    slug:           { type: String },             // omitted until approved (sparse-unique)
    couponCode:     { type: String },             // e.g. TRADEWITHALI20 (sparse-unique)
    discountPct:    { type: Number, default: 20, min: 0, max: 90 },
    commissionPct:  { type: Number, default: 20, min: 0, max: 80 }, // AFF-21: single cap, matches service MAX_COMMISSION_PCT
    status:         { type: String, enum: ['pending', 'approved', 'suspended', 'rejected'], default: 'pending', index: true },
    payoutMethod:   { type: String, enum: ['bank', 'jazzcash', 'easypaisa', 'paypal', 'crypto'], default: 'bank' },
    payoutDetails:  { type: String, default: '' }, // AES-256-GCM encrypted (utils/credentials)
    notes:          { type: String, default: '', maxlength: 2000 },
    promoPlan:      { type: String, default: '', maxlength: 800 },
    token:          { type: String },             // private dashboard token (sparse-unique)
    clicks:         { type: Number, default: 0 },
    lastClickAt:    { type: Date, default: null },
    appliedAt:      { type: Date, default: Date.now },
    approvedAt:     { type: Date, default: null },
    approvedBy:     { type: String, default: '' },
    rejectedAt:     { type: Date, default: null },
    rejectedReason: { type: String, default: '' },
    suspendedAt:    { type: Date, default: null },
    emailNormalized: { type: String, default: '', index: true },
    slugAliases:    { type: [String], default: [] },
    couponAliases:  { type: [String], default: [] },
    tokenHash:      { type: String, default: '' },
    tokenExpiresAt: { type: Date, default: null },
    tokenRevokedAt: { type: Date, default: null },
    dashboardLastAccessAt: { type: Date, default: null },
    paymentIdentityHashes: { type: [String], default: [] },
}, { timestamps: true });
AffiliateSchema.index({ slug: 1 }, { unique: true, sparse: true });
AffiliateSchema.index({ couponCode: 1 }, { unique: true, sparse: true });
AffiliateSchema.index({ token: 1 }, { unique: true, sparse: true });
AffiliateSchema.index({ tokenHash: 1 }, { unique: true, sparse: true });
// AFF-14: one live application per normalised email / requested slug.
// Migration: dedupe existing pending/approved/suspended rows and backfill
// emailNormalized before building these indexes in production.
AffiliateSchema.index({ emailNormalized: 1 }, { unique: true, partialFilterExpression: { emailNormalized: { $gt: '' }, status: { $in: ['pending', 'approved', 'suspended'] } } });
AffiliateSchema.index({ requestedSlug: 1 }, { unique: true, partialFilterExpression: { requestedSlug: { $gt: '' }, status: { $in: ['pending', 'approved'] } } });
AffiliateSchema.index({ status: 1, appliedAt: -1 });

// One attribution per referred user. The checkout coupon code wins over an
// earlier link click, so `affiliateId`/`source` are updated in place.
const AffiliateAttributionSchema = new mongoose.Schema({
    affiliateId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Affiliate', required: true, index: true },
    userId:         { type: String, required: true, unique: true, index: true },
    source:         { type: String, enum: ['link', 'code'], required: true },
    code:           { type: String, default: '' },
    status:         { type: String, enum: ['pending', 'converted', 'expired'], default: 'pending', index: true },
    attributedAt:   { type: Date, default: Date.now },
    expiresAt:      { type: Date, required: true },
    firstPaymentAt: { type: Date, default: null },
    switchCount:    { type: Number, default: 0 },
    originalExpiresAt: { type: Date, default: null },
    discountPctSnapshot: { type: Number, default: null },
    attributionDaysSnapshot: { type: Number, default: null },
    reviewRequired: { type: Boolean, default: false },
    reviewReason:   { type: String, default: '' },
    signupIpHash:   { type: String, default: '' },
    deviceFingerprintHash: { type: String, default: '' },
}, { timestamps: true });
AffiliateAttributionSchema.index({ affiliateId: 1, status: 1 });

// Commission ledger. One row per payment for a referred user (first + every
// recurring cycle). Rates and net paid are snapshots so later rate edits never
// rewrite history.
const AffiliateCommissionSchema = new mongoose.Schema({
    affiliateId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Affiliate', required: true, index: true },
    referredUserId:        { type: String, required: true, index: true },
    subscriptionPaymentId: { type: String, required: true }, // unique per user, see index below (AFF-09)
    plan:                  { type: String, default: 'pro' },
    currency:              { type: String, default: 'USD' },
    grossAmountCharged:    { type: Number, required: true },
    discountPct:           { type: Number, default: 0 },
    netAmountPaid:         { type: Number, required: true },
    commissionPct:         { type: Number, required: true },
    commissionAmount:      { type: Number, required: true },
    status:                { type: String, enum: ['pending', 'approved', 'paid', 'reversed', 'held'], default: 'pending', index: true },
    periodStart:           { type: Date, default: null },
    periodEnd:             { type: Date, default: null },
    note:                  { type: String, default: '' },
    payoutId:              { type: mongoose.Schema.Types.ObjectId, ref: 'AffiliatePayout', default: null },
    approvedAt:            { type: Date, default: null },
    paidAt:                { type: Date, default: null },
    reversedAt:            { type: Date, default: null },
    reversalReason:        { type: String, default: '' },
    provider:              { type: String, default: '' },
    isFirstPayment:        { type: Boolean, default: false },
    wasPaid:               { type: Boolean, default: false },
    clawbackAmount:        { type: Number, default: 0 },
    clawbackSettledAmount: { type: Number, default: 0 },
}, { timestamps: true });
AffiliateCommissionSchema.index({ affiliateId: 1, status: 1, createdAt: -1 });
// AFF-09 migration: drop the old global unique index on subscriptionPaymentId,
// then build this scoped one (existing rows are already globally unique).
AffiliateCommissionSchema.index({ referredUserId: 1, subscriptionPaymentId: 1 }, { unique: true });

const AffiliatePayoutSchema = new mongoose.Schema({
    affiliateId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Affiliate', required: true, index: true },
    commissionIds:   [{ type: mongoose.Schema.Types.ObjectId, ref: 'AffiliateCommission' }],
    totalAmount:     { type: Number, required: true },
    currency:        { type: String, default: 'USD' },
    payoutMethod:    { type: String, default: 'bank' },
    payoutReference: { type: String, required: true },
    note:            { type: String, default: '' },
    paidAt:          { type: Date, default: Date.now },
    paidBy:          { type: String, default: '' },
    grossTotalAmount: { type: Number, default: null },
    clawbackDeducted: { type: Number, default: 0 },
    clawbackNote:    { type: String, default: '' },
}, { timestamps: true });
AffiliatePayoutSchema.index({ affiliateId: 1, paidAt: -1 });
// AFF-04: payout reference is the idempotency key per affiliate.
// Migration: dedupe duplicate (affiliateId,payoutReference) rows first.
AffiliatePayoutSchema.index({ affiliateId: 1, payoutReference: 1 }, { unique: true });

// ── Chart preferences (persisted indicator selection / timeframe / tool style) ──
const ChartPrefsSchema = new mongoose.Schema({
    userId: { type: String, default: 'default' },
    prefs:  mongoose.Schema.Types.Mixed,
}, { timestamps: true });
ChartPrefsSchema.index({ userId: 1 }, { unique: true });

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
    DemoAccount:    mongoose.model('DemoAccount',    DemoAccountSchema),
    DemoPosition:   mongoose.model('DemoPosition',   DemoPositionSchema),
    DemoOrder:      mongoose.model('DemoOrder',      DemoOrderSchema),
    DemoTrade:      mongoose.model('DemoTrade',      DemoTradeSchema),
    OandaStore: mongoose.model('OandaStore', new mongoose.Schema({
        userId:      { type: String, required: true, unique: true, index: true },
        accountId:   { type: String, default: '' },
        // Encrypted at rest with the same AES-256-GCM helper as Binance keys.
        apiToken:    { type: String, default: '' },
        // OANDA Practice was removed; only live OANDA accounts are supported.
        // Kept for old documents only.
        practice:    { type: Boolean, default: false },
        connected:   { type: Boolean, default: false },
        currency:    { type: String, default: 'USD' },
        lastBalance: { type: Number, default: 0 },
        lastEquity:  { type: Number, default: 0 },
        lastTestedAt:{ type: Date, default: null },
        lastTestOk:  { type: Boolean, default: null },
        lastTestMessage: { type: String, default: '' },
    }, { timestamps: true })),
    Instrument: mongoose.model('Instrument', new mongoose.Schema({
        symbol:          { type: String, required: true, unique: true, index: true },
        assetClass:      { type: String, enum: ['crypto', 'forex'], required: true, index: true },
        venue:           { type: String, required: true }, // binance | oanda
        displaySymbol:   { type: String, default: '' },
        base:            { type: String, default: '' },
        quote:           { type: String, default: '' },
        pipSize:         { type: Number, default: null },   // forex only
        tickSize:        { type: Number, default: 0.01 },
        lotStep:         { type: Number, default: 0.001 },
        minSize:         { type: Number, default: 0 },
        contractSize:    { type: Number, default: 1 },      // informational; OANDA trades in units
        maxLeverage:     { type: Number, default: 125 },
        marginRate:      { type: Number, default: null },   // OANDA margin rate (e.g. 0.05)
        spreadPips:      { type: Number, default: null },   // backtest spread assumption; synced/editable
        displayPrecision:{ type: Number, default: 2 },
        marketType:      { type: String, default: '' },     // CURRENCY / METAL / CFD from OANDA
        tradingSessions: { type: mongoose.Schema.Types.Mixed, default: null },
        source:          { type: String, default: 'seed' }, // seed | binance | oanda
        active:          { type: Boolean, default: true, index: true },
    }, { timestamps: true }).index({ assetClass: 1, active: 1 })),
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
    BotTrade:         mongoose.model('BotTrade',         BotTradeSchema),
    BotLog:           mongoose.model('BotLog',           new mongoose.Schema({
        userId:     { type: String, required: true, index: true },
        strategyId: { type: String, default: null },
        botType:    { type: String, default: 'strategy' }, // strategy|dca|grid
        botId:      { type: String, default: null },
        timestamp:  { type: Date, default: Date.now },
        level:      { type: String, default: 'info' }, // info|warn|error|trade|signal
        message:    { type: String, required: true },
    }, { timestamps: false }).index({ userId: 1, timestamp: -1 })),
    DcaBot:           mongoose.model('DcaBot',           DcaBotSchema),
    DcaDeal:          mongoose.model('DcaDeal',          DcaDealSchema),
    GridBot:          mongoose.model('GridBot',          GridBotSchema),
    GridLevel:        mongoose.model('GridLevel',        GridLevelSchema),
    GridFill:         mongoose.model('GridFill',         GridFillSchema),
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
        exchange:    { type: String, default: '' },          // binance | oanda (legacy: bybit)
        venue:       { type: String, default: '' },          // demo | live | practice
        assetClass:  { type: String, enum: ['crypto', 'forex'], default: 'crypto' },
        accountCurrency: { type: String, default: '' },      // USD for OANDA; blank/USDT-style for crypto
        tradeId:     { type: String, default: '' },          // OANDA trade id for forex auto-sync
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
        fees:        { type: Number, default: 0 }, // always stored positive (JRNL-14)
        funding:     { type: Number, default: 0 }, // signed funding included in pnl (JRNL-06)
        rMultiple:   { type: Number, default: null },
        // Initial risk frozen at entry so R = pnl / initial risk even after the
        // live stop moves to breakeven (JRNL-16). stopLoss/takeProfit stay current.
        initialStopLoss:   { type: Number, default: 0 },
        initialTakeProfit: { type: Number, default: 0 },
        initialRisk:       { type: Number, default: 0 },
        quoteToAccountRate:{ type: Number, default: 0 }, // forex conversion at exit (JRNL-13)
        remainingQuantity: { type: Number, default: null }, // after partial closes (JRNL-07)
        partialCloses: [{ // one event per partial exit, own timestamp/PnL (JRNL-07)
            qty: { type: Number, default: 0 }, exitPrice: { type: Number, default: 0 },
            pnl: { type: Number, default: 0 }, fees: { type: Number, default: 0 },
            funding: { type: Number, default: 0 }, closedAt: { type: Date, default: null },
            orderId: { type: String, default: '' }, fillId: { type: String, default: '' },
        }],
        // Fill quantity already allocated to this entry, so no closing fill is
        // ever counted by two entries (JRNL-01/02).
        closingFillAllocations: [{
            fillId: { type: String, default: '' }, orderId: { type: String, default: '' },
            qty: { type: Number, default: 0 }, price: { type: Number, default: 0 },
            time: { type: Number, default: 0 },
        }],
        syncWarning: { type: String, default: '' }, // incomplete/ambiguous sync data (JRNL-04/05)
        needsReview: { type: Boolean, default: false },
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
            ownerId: { type: String, default: '' }, // file ownership proof (JRNL-10)
            sizeBytes: { type: Number, default: 0 }, // per-user quota accounting (JRNL-22)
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
        // One auto-journal entry per order id WITHIN its venue/source: the same
        // numeric id on Binance, Bybit, demo and OANDA is a different trade
        // (JRNL-08). MIGRATION: drop legacy index userId_1_orderId_1_unique
        // before/with deploy (db.journaltrades.dropIndex('userId_1_orderId_1_unique'));
        // no dedupe needed — the new key is strictly wider.
        .index({ userId: 1, source: 1, exchange: 1, market: 1, venue: 1, orderId: 1 }, {
            unique: true,
            partialFilterExpression: { orderId: { $gt: '' } },
            name: 'userId_source_exchange_market_venue_orderId_unique',
        })
        .index({ userId: 1, status: 1, openedAt: -1 })
        .index({ userId: 1, status: 1, closedAt: -1 })
        .index({ userId: 1, symbol: 1, side: 1, status: 1 })),

    // Persistent mirroring watermark so bot journal sync is eventually complete
    // regardless of hold duration or backlog size (JRNL-12).
    JournalSyncState: mongoose.model('JournalSyncState', new mongoose.Schema({
        userId: { type: String, required: true, index: true },
        kind:   { type: String, required: true }, // bot | dca | grid
        watermark: { type: Date, default: null },
    }, { timestamps: true }).index({ userId: 1, kind: 1 }, { unique: true })),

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
        image_url:       { type: String, default: '' },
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
        editingIndicatorId: { type: String, default: '' },
        pinned:            { type: Boolean, default: false },
        pinnedAt:          { type: Date, default: null },
    }, { timestamps: true }).index({ userId: 1, updatedAt: -1 })),
    // Daily Copilot message counter for the server-managed (free) AI pool.
    CopilotUsage: mongoose.model('CopilotUsage', new mongoose.Schema({
        userId: { type: String, required: true, index: true },
        day:    { type: String, required: true }, // YYYY-MM-DD (UTC)
        count:  { type: Number, default: 0 },
    }, { timestamps: true }).index({ userId: 1, day: 1 }, { unique: true })),

    // In-app notifications: one document per user per notification.
    // type: trade | price_alert | news | announcement | calendar
    Notification: mongoose.model('Notification', new mongoose.Schema({
        userId:         { type: String, required: true, index: true },
        type:           { type: String, enum: ['trade', 'price_alert', 'news', 'announcement', 'calendar'], required: true },
        title:          { type: String, required: true, maxlength: 220 },
        body:           { type: String, default: '', maxlength: 1200 },
        link:           { type: String, default: '', maxlength: 400 },
        data:           { type: mongoose.Schema.Types.Mixed, default: null },
        readAt:         { type: Date, default: null },
        announcementId: { type: String, default: null },
    }, { timestamps: true })
        .index({ userId: 1, createdAt: -1 })
        .index({ userId: 1, readAt: 1 })
        .index({ userId: 1, type: 1, createdAt: -1 })
        .index({ announcementId: 1 })),

    // Admin-sent announcements (broadcast fan-out stored as Notification docs
    // with type 'announcement' and announcementId pointing here).
    Announcement: mongoose.model('Announcement', new mongoose.Schema({
        title:      { type: String, required: true, maxlength: 120 },
        body:       { type: String, required: true, maxlength: 1000 },
        link:       { type: String, default: '', maxlength: 400 },
        sentBy:     { type: String, default: '' },
        recipients: { type: Number, default: 0 },
    }, { timestamps: true })),

    // User affiliate / referral programme.
    Referral:       mongoose.model('Referral',       ReferralSchema),
    ReferralSignup: mongoose.model('ReferralSignup', ReferralSignupSchema),
    ReferralReward: mongoose.model('ReferralReward', ReferralRewardSchema),

    // Public trade P&L share cards (social previews at /s/:id).
    TradeShare:     mongoose.model('TradeShare',     TradeShareSchema),

    // Influencer / affiliate programme.
    Affiliate:           mongoose.model('Affiliate',           AffiliateSchema),
    AffiliateAttribution: mongoose.model('AffiliateAttribution', AffiliateAttributionSchema),
    AffiliateCommission: mongoose.model('AffiliateCommission', AffiliateCommissionSchema),
    AffiliatePayout:     mongoose.model('AffiliatePayout',     AffiliatePayoutSchema),
    // AFF-08: single first-purchase claim shared by referral + affiliate hooks.
    FirstPurchaseClaim: mongoose.model('FirstPurchaseClaim', new mongoose.Schema({
        userId:    { type: String, required: true, unique: true },
        programme: { type: String, enum: ['affiliate', 'referral'], required: true },
        paymentId: { type: String, default: '' },
        claimedAt: { type: Date, default: Date.now },
    }, { timestamps: true })),
    // AFF-14: persistent (multi-instance) affiliate-apply rate-limit attempts.
    AffiliateApplyAttempt: mongoose.model('AffiliateApplyAttempt', new mongoose.Schema({
        keyHash:   { type: String, required: true, index: true },
        createdAt: { type: Date, default: Date.now, expires: 3600 },
    }, { versionKey: false })),

    // Saved chart preferences (indicators, timeframe, drawing style).
    ChartPrefs:          mongoose.model('ChartPrefs',          ChartPrefsSchema),

    // Community chat. Public channel messages have supportUserId = null; the
    // private support thread uses channel 'support' + supportUserId = the user
    // whose conversation it is (admins reply into the same thread).
    ChatMessage: mongoose.model('ChatMessage', new mongoose.Schema({
        channel:       { type: String, required: true, index: true },
        supportUserId: { type: String, default: null },
        userId:        { type: String, required: true },       // author (or 'system' for seeded team posts)
        authorName:    { type: String, default: '' },          // snapshot; hydrated on read
        authorRole:    { type: String, enum: ['user', 'admin'], default: 'user' },
        body:          { type: String, default: '', maxlength: 2000 },
        kind:          { type: String, enum: ['text', 'pnl', 'trade'], default: 'text' },
        pnl:           { type: mongoose.Schema.Types.Mixed, default: null }, // { period, closed, wins, losses, winRate, netPnl, bestTrade, worstTrade, unit }
        trade:         { type: mongoose.Schema.Types.Mixed, default: null }, // shared trade P&L card payload
        parentId:      { type: String, default: null },        // root message id when this is a thread reply
        images:        [{ id: String, url: String, name: String, width: Number, height: Number, size: Number, mime: String }],
        reactions:     [{ key: String, userId: String }],
        deletedAt:     { type: Date, default: null },
        deletedBy:     { type: String, default: null },
    }, { timestamps: true })
        .index({ channel: 1, supportUserId: 1, createdAt: -1 })
        .index({ supportUserId: 1, createdAt: -1 })
        .index({ parentId: 1, createdAt: 1 })),

    // Last-read marker per user per conversation scope (channel id, 'support'
    // for the user's own support thread, or 'support:<userId>' for an admin).
    ChatRead: mongoose.model('ChatRead', new mongoose.Schema({
        userId:     { type: String, required: true },
        scope:      { type: String, required: true },
        lastReadAt: { type: Date, default: Date.now },
    }, { timestamps: true }).index({ userId: 1, scope: 1 }, { unique: true })),
};
