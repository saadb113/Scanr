'use strict';

// Smart Orders - persistence, venue/price plumbing, wallet settlement, journal
// mirroring, audit notifications and the background paper engine.
//
// The pure trade-plan state machine lives in ./smartOrderEngine.js. This file
// loads live prices and venue filters (Scanr Demo paper mode), persists every
// engine step with optimistic concurrency, and turns important audit events
// into in-app notifications.

const crypto = require('crypto');
const mongoose = require('mongoose');
const engine = require('./smartOrderEngine');
const { SmartOrder, DemoAccount, DemoPosition, DemoOrder, JournalTrade } = require('./models');
const forexMath = require('./utils/forexMath');
const binance = require('./binance');
const instruments = require('./instruments');
const demoBroker = require('./demo_broker');
const forexData = require('./forexData');
const notifications = require('./notifications');

const ACTIVE_STATUSES = ['pending_entry', 'partially_filled_entry', 'open', 'partially_taken_profit', 'trailing_active', 'paused', 'closing'];
const HISTORY_STATUSES = ['closed', 'cancelled', 'expired', 'failed'];
const UNFINISHED_STATUSES = [...ACTIVE_STATUSES, 'draft', 'validating'];
const STARTING_BALANCE = 10000;
const DEFAULT_FEE_RATE = engine.DEFAULT_FEE_RATE;
const MAX_LIST = 250;
const TF_MS = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };

class ServiceError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.name = 'SmartOrderError';
    this.status = status;
    Object.assign(this, extra);
  }
}

const isId = (id) => mongoose.Types.ObjectId.isValid(String(id || ''));
const newClientId = () => `so_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
const toDateOrNull = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

// ── Per-order in-process lock ───────────────────────────────────────────
const locks = new Map();
function withOrderLock(key, fn) {
  const k = String(key);
  const prev = locks.get(k) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const settled = run.catch(() => {});
  locks.set(k, settled);
  settled.finally(() => { if (locks.get(k) === settled) locks.delete(k); });
  return run;
}

// ── Accounts / balance / venue metadata ─────────────────────────────────
async function getAccount(userId) {
  try {
    const account = await DemoAccount.findOneAndUpdate(
      { userId: String(userId) },
      { $setOnInsert: { userId: String(userId), balance: STARTING_BALANCE, startingBalance: STARTING_BALANCE, currency: 'USD' } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
    if (!account) throw new ServiceError('Paper account could not be loaded. Try again.', 503);
    return account;
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError('Paper account could not be loaded. Try again.', 503);
  }
}

async function reservedMarginFor(userId, excludeId = null) {
  const query = { userId: String(userId), status: { $in: ACTIVE_STATUSES } };
  if (excludeId && isId(excludeId)) query._id = { $ne: excludeId };
  const [rows, positions, orders] = await Promise.all([
    SmartOrder.find(query).select('marginUsed').lean(),
    DemoPosition.find({ userId: String(userId) }).select('margin').lean().catch(() => []),
    DemoOrder.find({ userId: String(userId), status: 'open' }).select('reservedMargin').lean().catch(() => []),
  ]);
  return rows.reduce((sum, row) => sum + (Number(row.marginUsed) || 0), 0)
    + positions.reduce((sum, row) => sum + (Number(row.margin) || 0), 0)
    + orders.reduce((sum, row) => sum + (Number(row.reservedMargin) || 0), 0);
}

function normalizeSymbolFor(assetClass, raw) {
  const value = String(raw || '').trim().toUpperCase();
  if (assetClass === 'forex') return instruments.normalizeForexSymbol(value) || value;
  return value.replace(/[^A-Z0-9]/g, '');
}

async function constraintsFor(assetClass, market, symbol) {
  if (assetClass === 'forex') {
    const inst = await instruments.getInstrument(symbol);
    if (!inst || inst.assetClass !== 'forex') throw new Error(`"${symbol}" is not a known forex instrument.`);
    return {
      qtyStep: Number(inst.lotStep) || Number(inst.minSize) || 1,
      minQty: Number(inst.minSize) || 1,
      maxQty: 0,
      tickSize: Number(inst.tickSize) || 0.00001,
      minNotional: 0,
      displayPrecision: Number(inst.displayPrecision) || 5,
      base: inst.base, quote: inst.quote,
      marginRate: forexMath.marginRateFor(inst),
      maxLeverage: forexMath.marginRateFor(inst) ? Math.floor(1 / forexMath.marginRateFor(inst)) : 0,
      source: 'Scanr instrument registry',
    };
  }
  try {
    const filters = await binance.getExchangeFilters(symbol, false, market === 'spot' ? 'spot' : 'futures');
    return {
      qtyStep: Number(filters.stepSize) || 0,
      minQty: Number(filters.minQty) || 0,
      maxQty: Number(filters.maxQty) || 0,
      tickSize: Number(filters.tickSize) || 0,
      minNotional: Number(filters.minNotional) || 0,
      source: `Binance ${market === 'spot' ? 'spot' : 'futures'} exchange filters`,
    };
  } catch (e) {
    throw new Error(`Venue filters for ${symbol} (${market === 'spot' ? 'Binance spot' : 'Binance futures'}) are unavailable: ${e.message || 'unknown error'}`);
  }
}

async function marketContext(userId, input = {}, { excludeId = null, allowMissingPrice = false, markOverride = null } = {}) {
  const assetClass = input.assetClass === 'forex' ? 'forex' : 'crypto';
  const market = assetClass === 'forex' ? 'forex' : (input.market === 'spot' ? 'spot' : 'futures');
  const symbol = normalizeSymbolFor(assetClass, input.symbol);
  const errors = [];
  if (!symbol) errors.push('Symbol is required.');
  else if (assetClass === 'forex' && !/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(symbol)) errors.push('Forex symbol must look like EUR_USD.');
  else if (assetClass === 'crypto' && !/^[A-Z0-9]{4,20}$/.test(symbol)) errors.push('Crypto symbol must look like BTCUSDT.');
  if (errors.length) throw new ServiceError(errors[0], 400, { errors });

  let constraints = {};
  let constraintWarning = '';
  try {
    constraints = await constraintsFor(assetClass, market, symbol);
  } catch (e) {
    throw new ServiceError(e.message, 400, { errors: [e.message] });
  }

  let mark = Number(markOverride) > 0 ? Number(markOverride) : null;
  if (mark == null) {
    try {
      mark = Number(await demoBroker.getPrice(assetClass, symbol, market));
    } catch (e) {
      if (!allowMissingPrice) {
        const msg = `No live market price is available for ${symbol} right now${e.message ? ` (${e.message})` : ''}.`;
        throw new ServiceError(msg, 400, { errors: [msg] });
      }
      mark = null;
    }
  }
  if (!(mark > 0)) mark = null;

  let quoteToAccountRate = 1;
  if (assetClass === 'forex') {
    if (!(mark > 0)) throw new ServiceError(`No live market price is available for ${symbol} right now.`, 400);
    quoteToAccountRate = forexMath.selfQuoteToAccountRate({ base: constraints.base, quote: constraints.quote, accountCurrency: 'USD', price: mark });
    if (quoteToAccountRate == null) {
      quoteToAccountRate = await forexData.getQuoteToAccountRate({ base: constraints.base, quote: constraints.quote }, mark, 'USD').catch(() => null);
    }
    if (!(Number(quoteToAccountRate) > 0)) throw new ServiceError(`Could not convert ${symbol} profits to USD right now. Try again when pricing is live.`, 400);
    quoteToAccountRate = Number(quoteToAccountRate);
  }
  const account = await getAccount(userId);
  const reserved = await reservedMarginFor(userId, excludeId);
  const balance = Math.max(0, Number(account.balance || 0) - reserved);
  return {
    mark, balance, feeRate: DEFAULT_FEE_RATE, constraints, now: Date.now(), quoteToAccountRate,
    accountBalance: Number(account.balance || 0), reservedMargin: reserved, constraintWarning,
    assetClass, market, symbol,
  };
}

// ── Response shaping / persistence ───────────────────────────────────────
function publicOrder(doc) {
  if (!doc) return null;
  const state = doc.state || doc;
  const id = String(doc._id || state.id || '');
  return {
    ...state,
    id,
    nextAction: engine.nextAction(state),
  };
}

function topLevelFields(order) {
  return {
    state: order,
    status: order.status,
    assetClass: order.assetClass,
    market: order.market,
    symbol: order.symbol,
    side: order.side,
    venue: order.venue,
    name: order.name || '',
    realizedPnl: Number(order.realizedPnl) || 0,
    plannedQty: Number(order.plannedQty) || 0,
    filledQty: Number(order.filledQty) || 0,
    remainingQty: Number(order.remainingQty) || 0,
    marginUsed: Number(order.marginUsed) || 0,
    openedAt: toDateOrNull(order.openedAt),
    closedAt: toDateOrNull(order.closedAt),
  };
}

async function saveDoc(doc, order) {
  const update = await SmartOrder.updateOne(
    { _id: doc._id, userId: doc.userId, version: Number(doc.version) || 0 },
    {
      $set: { ...topLevelFields(order), actionReceipts: Array.isArray(doc.actionReceipts) ? doc.actionReceipts : [] },
      $inc: { version: 1 },
    },
  );
  if (!update || !update.matchedCount) {
    throw new ServiceError('This Smart Order changed on another request. Reload it and try again.', 409, { code: 'CONFLICT' });
  }
  doc.version = (Number(doc.version) || 0) + 1;
  doc.state = order;
  return doc;
}

async function loadDoc(userId, id) {
  if (!isId(id)) throw new ServiceError('Smart Order not found.', 404);
  const doc = await SmartOrder.findOne({ _id: id, userId: String(userId) }).lean();
  if (!doc) throw new ServiceError('Smart Order not found.', 404);
  return doc;
}

// ── Notifications ────────────────────────────────────────────────────────
const EVENT_NOTIFY = {
  created: () => 'Smart Order created',
  order_started: () => 'Smart Order started',
  timeout_exit: () => 'Smart Order stop-loss timeout triggered',
  entry_filled: (e) => (e.data?.partial ? 'Smart Order entry partially filled' : 'Smart Order entry filled'),
  protection_placed: (e, order) => (order.stopLoss?.enabled ? 'Smart Order stop loss placed' : 'Smart Order protection placed'),
  protection_rejected: () => 'Smart Order protection REJECTED - position unprotected',
  break_even_activated: () => 'Smart Order break-even activated - stop moved',
  break_even_blocked: () => 'Smart Order break-even waiting for price to return in profit',
  trailing_stop_activated: () => 'Smart Order trailing stop activated',
  trailing_stop_updated: () => 'Smart Order trailing stop moved',
  trailing_tp_activated: () => 'Smart Order trailing take-profit activated',
  trailing_tp_triggered: () => 'Smart Order trailing take-profit triggered',
  tp_filled: () => 'Smart Order take-profit filled',
  tp_partially_filled: () => 'Smart Order take-profit partially filled',
  sl_triggered: () => 'Smart Order stop loss triggered',
  sl_filled: () => 'Smart Order stop loss filled',
  order_closed: () => 'Smart Order closed',
  order_cancelled: () => 'Smart Order cancelled',
  order_expired: () => 'Smart Order expired',
  order_failed: () => 'Smart Order failed',
  reconciliation_mismatch: () => 'Smart Order reconciliation mismatch',
  manual_close_detected: () => 'Smart Order external close detected',
};

async function notifyEvents(userId, orderId, order, events = []) {
  if (!Array.isArray(events) || !events.length) return;
  const tasks = [];
  for (const ev of events) {
    const titleFn = EVENT_NOTIFY[ev.type];
    if (!titleFn) continue;
    let title = titleFn(ev, order);
    if (ev.type === 'created' && order.status === 'draft') title = 'Smart Order draft saved';
    tasks.push(notifications.createNotification(userId, {
      type: 'trade',
      title: `${title} - ${order.symbol || 'Smart Order'}`,
      body: ev.message || '',
      link: `/terminal?smartOrder=${orderId}`,
      data: {
        kind: 'smart_order', smartOrderId: String(orderId), eventId: ev.id, eventType: ev.type,
        symbol: order.symbol, status: order.status, price: ev.price ?? null, qty: ev.qty ?? null,
      },
    }).catch(() => null));
    if (tasks.length >= 20) break;
  }
  await Promise.allSettled(tasks);
}

// ── Journal mirroring + paper wallet settlement ──────────────────────────
function journalCloseReason(order) {
  switch (order.closeReason) {
    case 'sl': return 'SL';
    case 'tp': return 'TP';
    case 'manual': return 'manual';
    case 'cancelled': return 'canceled';
    case 'expired': return 'expired';
    case 'failed':
    case 'venue_rejected': return 'failed';
    default: return 'other';
  }
}

async function ensureJournalTrade(userId, orderId, order) {
  if (!(Number(order.filledQty) > 0)) return null;
  const detail = `${engine.reasonLabel(order.closeReason)}${order.closeDetail ? ` (${String(order.closeDetail).replace(/_/g, ' ')})` : ''}`;
  const tags = [...new Set([
    'smart order',
    ...(Array.isArray(order.tags) ? order.tags : []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean),
  ])].slice(0, 12);
  const openedAt = toDateOrNull(order.openedAt) || toDateOrNull(order.createdAt) || new Date();
  const closedAt = toDateOrNull(order.closedAt) || new Date();
  const entryPrice = Number(order.avgEntryPrice) || 0;
  const exitPrice = Number(order.exitAvgPrice) || (Number(order.remainingQty) <= 1e-9 ? Number(order.lastPrice) || 0 : 0);
  const firstTp = Array.isArray(order.takeProfits) && order.takeProfits.length ? Number(order.takeProfits[0].price) || 0 : 0;
  const insert = {
    userId: String(userId),
    source: 'smart_order',
    symbol: order.symbol,
    side: order.side === 'short' ? 'SHORT' : 'LONG',
    market: order.market,
    orderType: String(order.entry?.type || 'market').replace(/^./, (c) => c.toUpperCase()),
    status: 'closed',
    exchange: '',
    venue: 'demo',
    assetClass: order.assetClass,
    accountCurrency: 'USD',
    tradeId: '',
    timeframe: '5m',
    closeReason: journalCloseReason(order),
    closeOrderId: `smart_order:${orderId}`,
    filledAt: openedAt,
    botTradeId: '',
    smartOrderId: String(orderId),
    smartOrderDetail: detail,
    entryPrice,
    exitPrice,
    quantity: Number(order.filledQty) || 0,
    leverage: Number(order.leverage) || 1,
    stopLoss: Number(order.stopLoss?.initialPrice || order.stopLoss?.price) || 0,
    takeProfit: firstTp,
    openedAt,
    closedAt,
    pnl: Number(order.realizedPnl) || 0,
    fees: Math.abs(Number(order.fees) || 0),
    setup: 'Smart Order',
    emotion: '',
    rating: 0,
    tags,
    mistakes: '',
    notes: `Smart Order${order.name ? ` "${order.name}"` : ''}. Closure: ${detail}. `
      + `Entry: ${order.entry?.type || 'market'} ${order.entry?.type === 'ladder' ? `${order.entry.levels.length} ladder levels` : ''}; `
      + `planned ${order.plannedQty} ${order.symbol}, filled ${order.filledQty}. `
      + `Stop ${order.stopLoss?.enabled ? order.stopLoss.initialPrice : 'none'}; ${order.takeProfits?.length || 0} fixed take-profit target(s). `
      + `Fees ${Number(order.fees || 0).toFixed(4)}.`,
    orderId: `smart_order:${orderId}`,
    strategyId: '',
  };
  const doc = await JournalTrade.findOneAndUpdate(
    { userId: String(userId), smartOrderId: String(orderId) },
    { $setOnInsert: insert },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return doc ? String(doc._id) : null;
}

async function settleWallet(userId, order, orderId) {
  const pnl = Number(order.realizedPnl) || 0;
  if (!Number.isFinite(pnl)) throw new Error('Invalid realized PnL for settlement.');
  // Idempotent by order id: only credit if this order was never settled.
  const key = `smartSettled:${orderId}`;
  const res = await DemoAccount.updateOne(
    { userId: String(userId), settledSmartOrders: { $ne: key } },
    { $inc: { balance: pnl }, $addToSet: { settledSmartOrders: key } },
  );
  if (!res || !res.matchedCount) {
    const exists = await DemoAccount.exists({ userId: String(userId), settledSmartOrders: key });
    if (!exists) throw new Error('Paper account not found for settlement.');
  }
}

// Commit an engine state change, then apply terminal side effects. The caller
// passes the pre-step wallet/journal flags so a crash/retry can never double
// credit the paper balance. Journal creation itself is an idempotent upsert.
async function commitState(doc, order, { prevEventsLen = 0, prevWalletSettled = false, prevJournalId = null, notify = true } = {}) {
  const terminal = engine.TERMINAL.has(order.status);
  // walletSettled is only persisted AFTER settlement succeeds (see below);
  // a crash before that leaves it false so recovery can retry idempotently.
  order.updatedAt = new Date().toISOString();
  const newEvents = Array.isArray(order.events) ? order.events.slice(prevEventsLen) : [];
  await saveDoc(doc, order);

  if (terminal) {
    if (!prevWalletSettled) {
      await settleWallet(doc.userId, order, doc._id);
      order.walletSettled = true;
      await SmartOrder.updateOne({ _id: doc._id, userId: doc.userId }, { $set: { 'state.walletSettled': true } }).catch(() => {});
    }
    if (Number(order.filledQty) > 0 && !prevJournalId) {
      try {
        const jid = await ensureJournalTrade(doc.userId, doc._id, order);
        if (jid) {
          order.journalTradeId = jid;
          await SmartOrder.updateOne({ _id: doc._id, userId: doc.userId }, { $set: { 'state.journalTradeId': jid } }).catch(() => {});
        }
      } catch (e) {
        console.warn('[smart-orders] journal mirror failed:', e.message);
      }
    }
  }
  if (notify && newEvents.length) await notifyEvents(doc.userId, doc._id, order, newEvents);
  return newEvents;
}

// ── Capabilities / preview / create ──────────────────────────────────────
function capabilities() {
  return engine.CAPABILITIES;
}

async function previewOrder(userId, input = {}) {
  const assetClass = input.assetClass === 'forex' ? 'forex' : 'crypto';
  const market = assetClass === 'forex' ? 'forex' : (input.market === 'spot' ? 'spot' : 'futures');
  let ctx;
  try {
    ctx = await marketContext(userId, input, {});
  } catch (e) {
    return {
      ok: false, errors: e.errors || [e.message], warnings: [],
      capabilities: engine.capabilitiesFor(assetClass, market), preview: null,
      constraints: null, mark: null, availableBalance: null,
    };
  }
  const res = engine.previewOrder(input, ctx);
  return {
    ...res,
    constraints: ctx.constraints,
    mark: ctx.mark,
    availableBalance: Math.round(ctx.balance * 100) / 100,
    accountBalance: Math.round(ctx.accountBalance * 100) / 100,
    reservedMargin: Math.round(ctx.reservedMargin * 100) / 100,
  };
}

function validationError(res, message) {
  return new ServiceError(message || (res.errors && res.errors[0]) || 'Smart Order validation failed.', 400, {
    errors: res.errors || [message], warnings: res.warnings || [],
  });
}

async function createOrder(userId, input = {}, opts = {}) {
  return withOrderLock(`create:${userId}`, () => createOrderInner(userId, input, opts));
}
async function createOrderInner(userId, input = {}, opts = {}) {
  const clientOrderId = String(input.clientOrderId || opts.idempotencyKey || '').trim().slice(0, 64) || newClientId();
  const existing = await SmartOrder.findOne({ userId: String(userId), clientOrderId }).lean();
  if (existing) return { ok: true, duplicate: true, order: publicOrder(existing), warnings: [], errors: [] };

  const draft = input.draft === true;
  if (draft) {
    const assetClass = input.assetClass === 'forex' ? 'forex' : 'crypto';
    const market = assetClass === 'forex' ? 'forex' : (input.market === 'spot' ? 'spot' : 'futures');
    const symbol = normalizeSymbolFor(assetClass, input.symbol);
    const normInput = { ...input, assetClass, market, symbol, clientOrderId, venue: input.venue || 'demo' };
    if (assetClass === 'forex' && input.market && input.market !== 'forex') {
      // Let the engine report the forex-market mismatch instead of silently fixing it.
      normInput.market = input.market;
    }
    let ctx = { mark: null, balance: STARTING_BALANCE, feeRate: DEFAULT_FEE_RATE, constraints: {}, now: Date.now() };
    try {
      ctx = await marketContext(userId, normInput, { allowMissingPrice: true });
    } catch (_) { /* drafts may be saved before a symbol/venue is chosen */ }
    const res = engine.planOrder(normInput, ctx);
    const order = res.order;
    order.clientOrderId = clientOrderId;
    order.status = 'draft';
    order.pausedFromStatus = null;
    order.protectionStatus = 'none';
    order.events = [];
    order.createdAt = new Date().toISOString();
    order.updatedAt = order.createdAt;
    order.walletSettled = false;
    order.journalTradeId = null;
    engine.logEvent(order, 'created', `Smart Order draft saved: ${order.side.toUpperCase()} ${order.symbol || 'symbol not set'} (${order.entry?.type || 'market'} entry).`, {
      price: ctx.mark || null, qty: Number(order.plannedQty) || 0, draft: true,
    }, Date.now());
    let doc;
    try {
      doc = await SmartOrder.create({ userId: String(userId), clientOrderId, actionReceipts: [], ...topLevelFields(order) });
    } catch (e) {
      if (e && e.code === 11000) {
        const dup = await SmartOrder.findOne({ userId: String(userId), clientOrderId }).lean();
        if (dup) return { ok: true, duplicate: true, order: publicOrder(dup), warnings: res.warnings || [], errors: [] };
      }
      throw e;
    }
    const plain = doc.toObject();
    await notifyEvents(userId, plain._id, order, order.events);
    return { ok: true, duplicate: false, order: publicOrder(plain), warnings: res.warnings || [], errors: res.errors || [] };
  }

  let ctx;
  try {
    ctx = await marketContext(userId, input, {});
  } catch (e) {
    throw e instanceof ServiceError ? e : new ServiceError(e.message, 400, { errors: [e.message] });
  }
  const normInput = { ...input, clientOrderId, venue: input.venue || 'demo' };
  let built;
  try {
    built = engine.buildOrder(normInput, ctx, Date.now());
  } catch (e) {
    if (e.code === 'VALIDATION') throw validationError({ errors: e.errors, warnings: e.warnings });
    throw e;
  }
  const prevEventsLen = Math.max(0, built.events.length - 1); // created event
  let doc;
  try {
    doc = await SmartOrder.create({ userId: String(userId), clientOrderId, actionReceipts: [], ...topLevelFields(built) });
  } catch (e) {
    if (e && e.code === 11000) {
      const dup = await SmartOrder.findOne({ userId: String(userId), clientOrderId }).lean();
      if (dup) return { ok: true, duplicate: true, order: publicOrder(dup), warnings: [], errors: [] };
    }
    throw e;
  }
  const plain = doc.toObject();
  await notifyEvents(userId, plain._id, built, built.events.slice(prevEventsLen));
  return { ok: true, duplicate: false, order: publicOrder(plain), warnings: [], errors: [] };
}

// ── Draft activation ─────────────────────────────────────────────────────
async function activateOrder(userId, id, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const receipt = opts.actionKey ? (doc.actionReceipts || []).find((r) => r.key === opts.actionKey && r.action === 'activate') : null;
    if (receipt) return { ok: true, order: publicOrder(doc), idempotent: true, warnings: [] };
    if (doc.state.status !== 'draft' && doc.state.status !== 'validating') {
      throw new ServiceError('Only a draft Smart Order can be activated.', 400);
    }
    const state = doc.state;
    const now = Date.now();
    // Draft -> Validating, persisted so a crash during validation is visible.
    if (state.status !== 'validating') {
      const from = state.status;
      state.status = 'validating';
      state.updatedAt = new Date(now).toISOString();
      engine.logEvent(state, 'state_changed', `Status changed: ${from} -> validating (activation requested)`, { from, to: 'validating', reason: 'activation_requested' }, now);
    }
    await saveDoc(doc, state);

    const planInput = engine.orderToPlan(state);
    // A relative expiry must restart when the draft is activated, not fire
    // immediately because the draft was saved hours ago.
    if (planInput.expiration && planInput.expiration.enabled && planInput.expiration.type === 'time'
      && Number(planInput.expiration.durationMinutes) > 0) {
      planInput.expiration = { enabled: true, type: 'time', durationMinutes: planInput.expiration.durationMinutes, exitPosition: !!planInput.expiration.exitPosition };
    }
    let ctx = null;
    let res = null;
    let validationMessage = '';
    try {
      ctx = await marketContext(userId, planInput, { excludeId: doc._id });
      res = engine.planOrder({ ...planInput, assetClass: state.assetClass, market: state.market, symbol: state.symbol }, ctx);
    } catch (e) {
      validationMessage = e.message || 'Validation failed.';
      res = { ok: false, errors: e.errors || [validationMessage], warnings: [] };
    }
    if (!res.ok) {
      const errors = res.errors && res.errors.length ? res.errors : [validationMessage || 'Validation failed.'];
      engine.logEvent(state, 'validation_failed', `Validation failed: ${errors.join(' ')}`, { errors }, Date.now());
      engine.logEvent(state, 'state_changed', 'Status changed: validating -> draft (validation failed)', { from: 'validating', to: 'draft', reason: 'validation_failed' }, Date.now());
      state.status = 'draft';
      state.updatedAt = new Date().toISOString();
      await saveDoc(doc, state);
      throw new ServiceError(errors[0], 400, { errors, warnings: res.warnings || [], order: publicOrder(doc) });
    }
    const fresh = res.order;
    fresh.clientOrderId = state.clientOrderId;
    fresh.name = state.name;
    fresh.notes = state.notes;
    fresh.tags = state.tags;
    fresh.createdAt = state.createdAt || fresh.createdAt;
    fresh.updatedAt = new Date().toISOString();
    fresh.events = state.events.slice();
    fresh.status = 'validating';
    fresh._feeRate = ctx.feeRate;
    fresh.walletSettled = false;
    fresh.journalTradeId = null;
    const prevEventsLen = fresh.events.length;
    engine.logEvent(fresh, 'state_changed', 'Status changed: validating -> pending_entry (activated)', { from: 'validating', to: 'pending_entry', reason: 'activated' }, Date.now());
    fresh.status = 'pending_entry';
    fresh.pausedFromStatus = null;
    fresh.protectionStatus = 'none';
    fresh.protectionError = '';
    engine.logEvent(fresh, 'activated', `Smart Order activated and waiting for entry${fresh.expiration.enabled && fresh.expiration.type === 'time' ? `; expires ${fresh.expiration.expiresAt}` : ''}.`, {
      price: ctx.mark, qty: fresh.plannedQty,
    }, Date.now());
    if (opts.actionKey) doc.actionReceipts = [...(doc.actionReceipts || []), { key: opts.actionKey, action: 'activate', at: new Date().toISOString(), ok: true }].slice(-30);
    await commitState(doc, fresh, { prevEventsLen, prevWalletSettled: false, prevJournalId: null, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state: fresh }), warnings: res.warnings || [], errors: [] };
  });
}

// ── Edit / control actions ───────────────────────────────────────────────
function receiptKeyOf(opts = {}) {
  return opts.actionKey ? String(opts.actionKey).slice(0, 128) : '';
}
function existingReceipt(doc, key, action) {
  if (!key) return null;
  return (doc.actionReceipts || []).find((r) => r.key === key && (!action || r.action === action)) || null;
}
function addReceipt(doc, key, action, extra = {}) {
  if (!key) return;
  doc.actionReceipts = [...(doc.actionReceipts || []), { key, action, at: new Date().toISOString(), ok: true, ...extra }].slice(-30);
}
async function currentPriceOrNull(assetClass, symbol, market) {
  try { const p = Number(await demoBroker.getPrice(assetClass, symbol, market)); return p > 0 ? p : null; } catch (_) { return null; }
}

async function editOrder(userId, id, patch = {}, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    const receipt = existingReceipt(doc, key);
    if (receipt) return { ok: true, order: publicOrder(doc), idempotent: true, warnings: [], changed: {} };
    const state = doc.state;
    if (engine.TERMINAL.has(state.status)) throw new ServiceError('This Smart Order is finished and cannot be edited.', 400);
    const hasPosition = (Number(state.filledQty) || 0) > 1e-9 || (Number(state.remainingQty) || 0) > 1e-9;
    let ctx;
    try {
      ctx = await marketContext(userId, state, { excludeId: doc._id, allowMissingPrice: state.status === 'draft' });
    } catch (e) {
      if (state.status !== 'draft') throw e;
      ctx = { mark: null, balance: Math.max(STARTING_BALANCE, (await getAccount(userId)).balance || 0), feeRate: DEFAULT_FEE_RATE, constraints: state.constraints || {}, now: Date.now() };
    }
    const prevEventsLen = state.events.length;
    const prevWalletSettled = !!state.walletSettled;
    const prevJournalId = state.journalTradeId || null;
    const res = engine.editOrder(state, { ...patch, reason: patch.reason || '' }, ctx);
    if (!res.ok) throw new ServiceError(res.errors[0] || 'Smart Order edit failed.', 400, { errors: res.errors, warnings: res.warnings, order: publicOrder(doc) });
    // Validate protection against the venue immediately after a protection edit
    // so the UI never shows an unaccepted stop as active.
    if (hasPosition && ctx.mark > 0) {
      engine.advanceOrder(state, { price: ctx.mark, now: Date.now() });
    }
    if (key) addReceipt(doc, key, 'edit');
    await commitState(doc, state, { prevEventsLen, prevWalletSettled, prevJournalId, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }), warnings: res.warnings || [], errors: [], changed: res.changed || {} };
  });
}

async function pauseOrder(userId, id, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    if (existingReceipt(doc, key, 'edit')) return { ok: true, order: publicOrder(doc), idempotent: true };
    const state = doc.state;
    if (state.status === 'draft' || state.status === 'validating') throw new ServiceError('Activate the draft before pausing it.', 400);
    if (engine.TERMINAL.has(state.status)) throw new ServiceError('This Smart Order is finished and cannot be paused.', 400);
    const prevEventsLen = state.events.length;
    const r = engine.pauseOrder(state, Date.now());
    if (!r.ok) throw new ServiceError(r.error || 'Could not pause this Smart Order.', 400);
    if (key) addReceipt(doc, key, 'pause');
    await commitState(doc, state, { prevEventsLen, prevWalletSettled: !!state.walletSettled, prevJournalId: state.journalTradeId || null, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }) };
  });
}

async function resumeOrder(userId, id, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    if (existingReceipt(doc, key, 'pause')) return { ok: true, order: publicOrder(doc), idempotent: true };
    const state = doc.state;
    if (engine.TERMINAL.has(state.status) || state.status === 'draft' || state.status === 'validating') {
      throw new ServiceError('This Smart Order cannot be resumed.', 400);
    }
    if (state.status !== 'paused') throw new ServiceError('Smart Order is not paused.', 400);
    const prevEventsLen = state.events.length;
    const r = engine.resumeOrder(state, Date.now());
    if (!r.ok) throw new ServiceError(r.error || 'Could not resume this Smart Order.', 400);
    // Immediate venue pass: re-submits protection and may reject it again if
    // the user did not actually fix the invalid tick/size.
    const price = await currentPriceOrNull(state.assetClass, state.symbol, state.market);
    if (price > 0) engine.advanceOrder(state, { price, now: Date.now() });
    if (key) addReceipt(doc, key, 'resume');
    await commitState(doc, state, { prevEventsLen, prevWalletSettled: !!state.walletSettled, prevJournalId: state.journalTradeId || null, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }) };
  });
}

async function cancelOrder(userId, id, body = {}, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    if (existingReceipt(doc, key, 'resume')) return { ok: true, order: publicOrder(doc), idempotent: true };
    const state = doc.state;
    if (engine.TERMINAL.has(state.status)) throw new ServiceError('This Smart Order is already finished.', 400);
    const prevEventsLen = state.events.length;
    const prevWalletSettled = !!state.walletSettled;
    const prevJournalId = state.journalTradeId || null;
    const price = await currentPriceOrNull(state.assetClass, state.symbol, state.market);
    const r = engine.cancelOrder(state, { action: body.action || '' }, { mark: price, now: Date.now() });
    if (!r.ok) throw new ServiceError(r.error || 'Could not cancel this Smart Order.', 400, { order: publicOrder(doc) });
    if (r.unchanged) return { ok: true, order: publicOrder(doc), unchanged: true };
    if (key) addReceipt(doc, key, 'cancel', { action: body.action || 'before_entry' });
    await commitState(doc, state, { prevEventsLen, prevWalletSettled, prevJournalId, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }) };
  });
}

async function closeOrder(userId, id, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    if (existingReceipt(doc, key, 'cancel')) return { ok: true, order: publicOrder(doc), idempotent: true };
    const state = doc.state;
    if (engine.TERMINAL.has(state.status)) throw new ServiceError('This Smart Order is already finished.', 400);
    if ((Number(state.remainingQty) || 0) <= 1e-9) throw new ServiceError('There is no open position to close.', 400);
    const price = await currentPriceOrNull(state.assetClass, state.symbol, state.market);
    if (!(price > 0)) throw new ServiceError('No live market price is available right now - cannot close at market.', 400);
    const prevEventsLen = state.events.length;
    const prevWalletSettled = !!state.walletSettled;
    const prevJournalId = state.journalTradeId || null;
    const r = engine.closePositionManually(state, { mark: price, now: Date.now() });
    if (!r.ok) throw new ServiceError(r.error || 'Could not close this Smart Order.', 400, { order: publicOrder(doc) });
    if (key) addReceipt(doc, key, 'close');
    await commitState(doc, state, { prevEventsLen, prevWalletSettled, prevJournalId, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }) };
  });
}

// Paper venue adapter. Tests (and a future live venue bridge) can swap this
// for a function that reads the real venue position size.
let venuePositionProvider = null; // paper venue has no external position source
function setVenuePositionProvider(fn) {
  venuePositionProvider = typeof fn === 'function' ? fn : null;
}

async function reconcileOrder(userId, id, opts = {}) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    const key = receiptKeyOf(opts);
    if (existingReceipt(doc, key, 'close')) return { ok: true, order: publicOrder(doc), idempotent: true, changed: false };
    const state = doc.state;
    if (engine.TERMINAL.has(state.status)) return { ok: true, order: publicOrder(doc), changed: false };
    if (!venuePositionProvider) {
      return { ok: true, order: publicOrder(doc), changed: false, verified: false, note: 'Paper positions are tracked by Scanr itself; there is no external venue position to sync against.' };
    }
    let actual;
    try { actual = await venuePositionProvider(state); } catch (e) {
      throw new ServiceError(`Venue position reconciliation failed: ${e.message}`, 400);
    }
    const prevEventsLen = state.events.length;
    const prevWalletSettled = !!state.walletSettled;
    const prevJournalId = state.journalTradeId || null;
    const r = engine.reconcilePosition(state, actual, Date.now());
    if (!r.changed) return { ok: true, order: publicOrder(doc), changed: false };
    if (key) addReceipt(doc, key, 'reconcile');
    await commitState(doc, state, { prevEventsLen, prevWalletSettled, prevJournalId, notify: true });
    return { ok: true, order: publicOrder({ ...doc, state }), changed: true };
  });
}

// ── Listing / detail ─────────────────────────────────────────────────────
async function listOrders(userId, query = {}) {
  const view = String(query.view || 'all').toLowerCase();
  const filter = { userId: String(userId) };
  if (view === 'active') filter.status = { $in: UNFINISHED_STATUSES.filter((s) => s !== 'draft') };
  else if (view === 'history') filter.status = { $in: HISTORY_STATUSES };
  else if (view === 'drafts') filter.status = 'draft';
  if (query.assetClass === 'crypto' || query.assetClass === 'forex') filter.assetClass = query.assetClass;
  if (query.status && engine.STATES.includes(String(query.status))) filter.status = String(query.status);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), MAX_LIST);
  const docs = await SmartOrder.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  const countBase = { userId: String(userId) };
  if (query.assetClass === 'crypto' || query.assetClass === 'forex') countBase.assetClass = query.assetClass;
  const [total, activeCount, draftCount, historyCount] = await Promise.all([
    SmartOrder.countDocuments({ ...countBase }),
    SmartOrder.countDocuments({ ...countBase, status: { $in: UNFINISHED_STATUSES.filter((s) => s !== 'draft') } }),
    SmartOrder.countDocuments({ ...countBase, status: 'draft' }),
    SmartOrder.countDocuments({ ...countBase, status: { $in: HISTORY_STATUSES } }),
  ]);
  return {
    ok: true,
    orders: docs.map(publicOrder),
    counts: { all: total, active: activeCount, drafts: draftCount, history: historyCount },
    capabilities: engine.CAPABILITIES,
  };
}

async function getOrder(userId, id) {
  const doc = await loadDoc(userId, id);
  return { ok: true, order: publicOrder(doc), capabilities: engine.CAPABILITIES };
}

async function deleteOrder(userId, id) {
  return withOrderLock(id, async () => {
    const doc = await loadDoc(userId, id);
    if (!engine.TERMINAL.has(doc.state.status) && doc.state.status !== 'draft') {
      throw new ServiceError('Only drafts or finished Smart Orders can be deleted. Cancel an active Smart Order first.', 400);
    }
    await SmartOrder.deleteOne({ _id: doc._id, userId: String(userId) });
    return { ok: true, deleted: true };
  });
}

// ── Candle confirmation + engine ticks ───────────────────────────────────
async function lastClosedCandle(state, now) {
  const confirmation = state.stopLoss && state.stopLoss.confirmation;
  if (!confirmation || confirmation.mode !== 'candle' || !state.stopLoss.breachStartedAt) return null;
  const tf = TF_MS[confirmation.timeframe] ? confirmation.timeframe : '5m';
  const tfMs = TF_MS[tf];
  try {
    let candle = null;
    if (state.assetClass === 'forex') {
      const bars = await forexData.getCandles(state.symbol, tf, { limit: 6 });
      for (const b of bars || []) {
        const t = Number(b.time);
        if (Number.isFinite(t) && t + tfMs <= now + 50 && Number(b.close) > 0) candle = { time: t, close: Number(b.close) };
      }
    } else {
      const spot = state.market === 'spot';
      const rows = await binance.publicRequest({
        testnet: false, market: spot ? 'spot' : 'futures',
        path: spot ? '/api/v3/klines' : '/fapi/v1/klines',
        params: { symbol: state.symbol, interval: tf, limit: 6 },
      });
      for (const r of rows || []) {
        const closeTime = Number(r[6]);
        if (Number.isFinite(closeTime) && closeTime < now && Number(r[4]) > 0) candle = { time: closeTime - tfMs + 1, close: Number(r[4]) };
      }
    }
    if (!candle) return null;
    const lastEvaluated = Number(state.stopLoss.lastCandleTime) || 0;
    if (candle.time <= lastEvaluated) return null;
    return candle;
  } catch (_) {
    return null;
  }
}

function materialStateKey(state) {
  const { lastPrice, updatedAt, ...rest } = state || {};
  return JSON.stringify(rest);
}

async function tickLoadedDoc(doc, price, now = Date.now()) {
  return withOrderLock(String(doc._id), async () => {
    const fresh = await SmartOrder.findOne({ _id: doc._id, userId: doc.userId }).lean();
    if (!fresh || !fresh.state || !ACTIVE_STATUSES.includes(fresh.state.status)) return null;
    const state = fresh.state;
    const prevEventsLen = state.events.length;
    const prevWalletSettled = !!state.walletSettled;
    const prevJournalId = state.journalTradeId || null;
    const candle = await lastClosedCandle(state, now);
    const market = { price, now, feeRate: state._feeRate };
    if (candle) {
      market.candleClosed = true;
      market.candleClose = candle.close;
      state.stopLoss.lastCandleTime = candle.time;
    }
    // Perf: snapshot before advancing so a tick that changes nothing
    // material (only lastPrice/updatedAt) skips the full-state rewrite.
    // lastCandleTime IS material (confirmation counting), so candle-close
    // ticks still persist exactly as before.
    const before = materialStateKey(state);
    engine.advanceOrder(state, market);
    if (materialStateKey(state) === before && !engine.TERMINAL.has(state.status)) {
      return publicOrder({ ...fresh, state });
    }
    await commitState(fresh, state, { prevEventsLen, prevWalletSettled, prevJournalId, notify: true });
    return publicOrder({ ...fresh, state });
  });
}

async function tickOrder(userId, id, { price = null, now = Date.now() } = {}) {
  if (!isId(id)) throw new ServiceError('Smart Order not found.', 404);
  const doc = await loadDoc(userId, id);
  if (!ACTIVE_STATUSES.includes(doc.state.status)) return { ok: true, order: publicOrder(doc), skipped: true };
  let px = Number(price);
  if (!(px > 0)) px = Number(await demoBroker.getPrice(doc.assetClass, doc.symbol, doc.market).catch(() => 0));
  if (!(px > 0)) return { ok: true, order: publicOrder(doc), skipped: true, reason: 'No live price available.' };
  await tickLoadedDoc(doc, px, now);
  const fresh = await loadDoc(userId, id);
  return { ok: true, order: publicOrder(fresh) };
}

let tickRunning = false;
let lastValidatingRecoveryAt = 0;
async function tickAll({ now = Date.now() } = {}) {
  if (tickRunning) return { ok: true, skipped: true };
  tickRunning = true;
  try {
    // Recover orders stuck in validating (crash during activation) to draft.
    // Perf: this sweep only needs minute cadence, not every 5s tick.
    if (now - lastValidatingRecoveryAt >= 60000) {
      lastValidatingRecoveryAt = now;
      await SmartOrder.updateMany(
        { status: 'validating', updatedAt: { $lt: new Date(now - 120000) } },
        { $set: { status: 'draft', 'state.status': 'draft' } },
      ).catch(() => {});
    }
    const docs = await SmartOrder.find({ status: { $in: ACTIVE_STATUSES } }).lean();
    if (!docs.length) return { ok: true, ticked: 0 };
    const rows = docs.map((d) => ({ assetClass: d.assetClass, symbol: d.symbol, market: d.market }));
    const prices = await demoBroker.getPriceMap(rows).catch(() => new Map());
    const priceKey = demoBroker._internal && demoBroker._internal.priceKey;
    let ticked = 0;
    // Perf: bounded concurrency (orders are independent; per-order lock in
    // tickLoadedDoc still serializes same-order work).
    let cursor = 0;
    const worker = async () => {
      while (cursor < docs.length) {
        const doc = docs[cursor];
        cursor += 1;
        const key = priceKey ? priceKey(doc.assetClass, doc.symbol, doc.market) : `${doc.assetClass}:${doc.symbol}`;
        const px = Number(prices.get(key)) || 0;
        if (!(px > 0)) continue;
        try {
          const res = await tickLoadedDoc(doc, px, now);
          if (res) ticked += 1;
        } catch (e) {
          if (e.code !== 'CONFLICT' && e.status !== 409) console.warn(`[smart-orders] tick ${doc._id} failed:`, e.message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, docs.length) }, () => worker()));
    return { ok: true, ticked };
  } catch (e) {
    console.warn('[smart-orders] tick failed:', e.message);
    return { ok: false, error: e.message };
  } finally {
    tickRunning = false;
  }
}

let engineTimer = null;
function startEngine(intervalMs = 5000) {
  if (engineTimer) return engineTimer;
  engineTimer = setInterval(() => { tickAll().catch(() => {}); }, Math.max(1000, Number(intervalMs) || 5000));
  engineTimer.unref?.();
  return engineTimer;
}
function stopEngine() {
  if (engineTimer) clearInterval(engineTimer);
  engineTimer = null;
}

module.exports = {
  ServiceError,
  ACTIVE_STATUSES, HISTORY_STATUSES, UNFINISHED_STATUSES,
  capabilities, previewOrder, createOrder, activateOrder, editOrder,
  pauseOrder, resumeOrder, cancelOrder, closeOrder, reconcileOrder,
  listOrders, getOrder, deleteOrder, tickOrder, tickAll, startEngine, stopEngine,
  setVenuePositionProvider,
  _internal: { ensureJournalTrade, notifyEvents, journalCloseReason, marketContext, constraintsFor, lastClosedCandle },
};
