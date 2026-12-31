'use strict';

// Order-routing adapter shared by the DCA and Grid bot engines.
//
// Wraps the existing Scanr broker plumbing (strategyBot.getExecutionStore for
// encrypted Binance / OANDA credentials, binance.js signed REST helper and
// oanda.js order API) behind one small interface:
//
//   getPrice(), getFilters(), getBalance(), setLeverage(lev), getPosition(),
//   placeMarket({ side, quantity, reduceOnly }), placeLimit({ side, price, quantity, reduceOnly }),
//   placeStopMarket({ side, stopPrice }), getOrder(orderId), cancelOrder(orderId),
//   getOpenOrders(), closeMarket()
//
// `side` is always 'buy' | 'sell'. Position direction is managed by the engine
// (one-way reduceOnly orders, or hedge-mode positionSide where the account uses it).

const strategyBot = require('./strategyBot');
const { isBinanceErrorPayload } = require('./utils/binanceResult');
const binanceApi = require('./binance');
const oanda = require('./oanda');
const { DemoAccount, DemoOrder } = require('./models');
const leverageGuard = require('./utils/leverageGuard');

const TERMINAL_ORDER_STATES = new Set(['FILLED', 'CANCELED', 'CANCELLED', 'EXPIRED', 'REJECTED', 'EXPIRED_IN_MATCH']);

// Client order IDs make every placement idempotent: the same logical order always
// carries the same ID, so a timeout/retry can adopt the existing order instead of
// creating a second one [BOT-02, DCA-06, GRID-03].
function clientIdFor(clientOrderId, maxLen = 36) {
    if (clientOrderId == null || clientOrderId === '') return '';
    const clean = String(clientOrderId).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, maxLen);
    return clean || '';
}
function isDuplicateClientIdError(error) {
    const msg = String(error?.message || '');
    const code = Number(error?.code);
    return code === -4116 || code === -2010 || code === 10001 || /duplicate.*(client|order)|client.*(order)?id.*(already|duplicate|used)/i.test(msg);
}

// Fail closed: an unknown side must never silently become a BUY.
function normalizeSide(side) {
    const s = String(side == null ? '' : side).trim().toLowerCase();
    if (s === 'buy' || s === 'long') return 'buy';
    if (s === 'sell' || s === 'short') return 'sell';
    throw new Error(`Unknown order side "${side}" — expected buy or sell.`);
}

// DCA-27: an explicit hedge positionSide must agree with side+reduceOnly.
// Inference alone could silently target the wrong leg; inconsistency fails
// closed before anything is sent.
function resolvePositionSide({ side, reduceOnly = false, positionSide = '', stop = false }) {
    const inferred = stop
        ? (side === 'buy' ? 'SHORT' : 'LONG')
        : (reduceOnly ? (side === 'buy' ? 'SHORT' : 'LONG') : (side === 'buy' ? 'LONG' : 'SHORT'));
    if (positionSide == null || positionSide === '') return inferred;
    const explicit = String(positionSide).trim().toUpperCase();
    if (explicit !== 'LONG' && explicit !== 'SHORT') throw new Error(`Unknown positionSide "${positionSide}" — expected LONG or SHORT. No order was sent.`);
    if (explicit !== inferred) throw new Error(`positionSide ${explicit} is inconsistent with a ${reduceOnly || stop ? 'reduce-only ' : ''}${side} order (expected ${inferred}) — refusing to target the wrong hedge leg. No order was sent.`);
    return explicit;
}
function isTerminalStatus(status) {
    return TERMINAL_ORDER_STATES.has(String(status || '').toUpperCase());
}

// Per-wallet async mutex for the Scanr Demo paper brokers. Every public broker
// call that reads or mutates a paper wallet runs through this lock, so concurrent
// bots, polls and cancel/fill calls serialize instead of overwriting each other.
const walletLocks = new Map();
function withWalletLock(key, fn) {
    const k = String(key);
    const prev = walletLocks.get(k) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    walletLocks.set(k, tail);
    tail.finally(() => { if (walletLocks.get(k) === tail) walletLocks.delete(k); });
    return run;
}
function lockBrokerMethods(api, lockKey, names) {
    const wrapped = { ...api };
    for (const name of names) {
        if (typeof api[name] !== 'function') continue;
        wrapped[name] = (...args) => withWalletLock(lockKey, () => api[name](...args));
    }
    return wrapped;
}
const DEMO_LEVERAGE_LOCKED = ['getBalance', 'getAvailableBalance', 'getQuoteBalance', 'getBaseBalance', 'getPosition', 'setLeverage', 'placeMarket', 'placeLimit', 'placeStopMarket', 'getOrder', 'getOrderByClientId', 'cancelOrder', 'getOpenOrders'];
const DEMO_SPOT_LOCKED = ['getSpotBalances', 'getBalance', 'getQuoteBalance', 'getBaseBalance', 'placeMarket', 'placeLimit', 'getOrder', 'getOrderByClientId', 'cancelOrder', 'getOpenOrders'];

function normalizeOrderStatus(status) {
    const s = String(status || '').toUpperCase();
    if (s === 'FILLED') return 'FILLED';
    if (s === 'PARTIALLY_FILLED') return 'PARTIALLY_FILLED';
    if (s === 'NEW' || s === 'PENDING' || s === 'ACCEPTED' || s === 'OPEN') return 'OPEN';
    if (s === 'CANCELED' || s === 'CANCELLED') return 'CANCELED';
    if (s === 'EXPIRED' || s === 'EXPIRED_IN_MATCH') return 'EXPIRED';
    if (s === 'REJECTED') return 'REJECTED';
    return s || 'UNKNOWN';
}

// BOT-54: commission is only a quote-currency fee when it was actually charged
// in the quote asset. BNB-denominated fees are reported by asset and flagged,
// never summed into the USDT commission engines book as fees/PnL.
function summarizeCommission(fills, quoteAsset = 'USDT') {
    const byAsset = {};
    for (const f of Array.isArray(fills) ? fills : []) {
        const asset = String(f?.commissionAsset || quoteAsset).toUpperCase();
        const amount = Math.abs(Number(f?.commission) || 0);
        if (amount > 0) byAsset[asset] = (byAsset[asset] || 0) + amount;
    }
    const quote = String(quoteAsset || 'USDT').toUpperCase();
    return {
        commission: byAsset[quote] || 0,
        commissionByAsset: byAsset,
        feesIgnoredNonQuote: Object.keys(byAsset).some((a) => a !== quote),
    };
}

// BOT-55/TERM-30: shared side-aware rounding + pre-send filter validation
// (utils/orderFilters) — same checks the manual terminal routes run.
const { roundLimitPrice, roundStopPrice, validateOrderFilters, percentPriceReference } = require('./utils/orderFilters');

// ── Binance USDⓈ-M futures ────────────────────────────────────────────────────
function makeBinanceBroker(store) {
    const signed = async (method, path, params = {}) => {
        const result = await binanceApi.signedRequest({
            apiKey: store.apiKey, apiSecret: store.apiSecret, testnet: false, market: 'futures', method, path, params,
        });
        if (!result.ok || isBinanceErrorPayload(result.data)) {
            const error = new Error(result.data?.msg || `Binance request failed (${result.status})`);
            error.code = result.data?.code;
            throw error;
        }
        return result.data;
    };

    let dualCache = null;
    // GRID-22: a position-mode error from the venue means the cached mode is
    // stale (user flipped hedge/one-way) — drop it so the next order re-reads.
    const invalidateDualOnModeError = (error) => {
        const code = Number(error && error.code);
        if ([-4060, -4061, -4062, -4059].includes(code) || /position side|hedge mode|dual.?side/i.test(String(error && error.message || ''))) dualCache = null;
    };
    // BOT-51: hedge/one-way mode must be KNOWN before any order is sent.
    // Treating a lookup failure as one-way silently misroutes hedge orders
    // (missing positionSide), so unknown mode fails closed and is not cached.
    const dualMode = async () => {
        if (dualCache != null && Date.now() - dualCache.at < 300000) return dualCache.dual;
        let data;
        try {
            data = await signed('GET', '/fapi/v1/positionSide/dual');
        } catch (error) {
            throw new Error(`Could not verify the Binance position mode (hedge vs one-way) — no order was sent. Retry when the account API is reachable. (${error.message})`);
        }
        if (typeof data?.dualSidePosition !== 'boolean') {
            throw new Error('Could not verify the Binance position mode (hedge vs one-way): unexpected response — no order was sent.');
        }
        dualCache = { dual: data.dualSidePosition === true, at: Date.now() };
        return dualCache.dual;
    };

    // BOT-55: no broker-level cache — binance.js caches filters with a TTL.
    const filtersFor = async (symbol) => binanceApi.getExchangeFilters(symbol, false);

    return {
        venue: 'binance',
        async getPrice(symbol) {
            return Number(await strategyBot.getLastPrice(symbol, store));
        },
        // DCA-39: executable quote for sizing decisions (book ticker).
        async getBidAsk(symbol) {
            const data = await binanceApi.publicRequest({ path: '/fapi/v1/ticker/bookTicker', params: { symbol } });
            const bid = Number(data?.bidPrice) || 0; const ask = Number(data?.askPrice) || 0;
            return { bid, ask, mid: bid > 0 && ask > 0 ? (bid + ask) / 2 : 0 };
        },
        async getFilters(symbol) {
            return filtersFor(symbol);
        },
        async getBalance() {
            const account = await signed('GET', '/fapi/v2/account');
            return Number(account.availableBalance) || 0;
        },
        async getAvailableBalance() { return this.getBalance(); },
        // DCA-15: funding actually charged/credited for a symbol window.
        // Binance income FUNDING_FEE: positive income = received by user,
        // so paid = -sum(income).
        async getFunding(symbol, sinceMs, untilMs = Date.now()) {
            const rows = await signed('GET', '/fapi/v1/income', {
                symbol, incomeType: 'FUNDING_FEE',
                startTime: Math.max(0, Math.round(Number(sinceMs) || 0)),
                endTime: Math.round(Number(untilMs) || Date.now()), limit: 1000,
            });
            const list = Array.isArray(rows) ? rows : [];
            const received = list.reduce((sum, r) => sum + (Number(r.income) || 0), 0);
            return { paid: -received, received, entries: list.length };
        },
        async setLeverage(symbol, leverage, notional = 0) {
            // BOT-19: never mutate leverage under an open position, respect the
            // symbol bracket, serialize per account+symbol, fail closed.
            const lev = leverageGuard.normalizeLeverage(leverage);
            return leverageGuard.withSymbolLock(leverageGuard.accountSymbolKey(store.apiKey, symbol), async () => {
                const rows = await signed('GET', '/fapi/v2/positionRisk', { symbol });
                const plan = leverageGuard.planLeverageChange(rows, symbol, lev);
                if (plan.action === 'noop') return { ok: true, changed: false, leverage: lev, marginType: plan.marginType };
                const brackets = await signed('GET', '/fapi/v1/leverageBracket', { symbol });
                const max = leverageGuard.bracketMaxLeverage(brackets, symbol, Number(notional) || 0);
                if (max == null) throw new Error(`Could not verify the Binance leverage bracket for ${symbol} — leverage was not changed and no order should be placed.`);
                if (lev > max) throw new Error(`Leverage ${lev}x exceeds the Binance bracket maximum of ${max}x for ${symbol}${Number(notional) > 0 ? ' at this order size' : ''}. Lower the bot leverage.`);
                await signed('POST', '/fapi/v1/leverage', { symbol, leverage: lev });
                return { ok: true, changed: true, leverage: lev, marginType: plan.marginType, bracketMax: max };
            });
        },
        async getPosition(symbol) {
            const rows = await signed('GET', '/fapi/v2/positionRisk', { symbol });
            const list = Array.isArray(rows) ? rows : [];
            // BOT-51: report every leg. Netting a hedge long+short to "flat"
            // made engines cancel protection / skip closes while both legs
            // were open. `size` stays the net for compatibility; `legs`,
            // `longQty`/`shortQty` and `hedged` are authoritative.
            const legs = [];
            let size = 0;
            let pnl = 0;
            for (const row of list) {
                if (String(row.symbol).toUpperCase() !== String(symbol).toUpperCase()) continue;
                const amt = Number(row.positionAmt) || 0;
                if (amt === 0) continue;
                size += amt;
                pnl += Number(row.unRealizedProfit) || 0;
                legs.push({
                    positionSide: String(row.positionSide || (amt > 0 ? 'LONG' : 'SHORT')).toUpperCase(),
                    side: amt > 0 ? 'long' : 'short',
                    size: amt,
                    qty: Math.abs(amt),
                    entryPrice: Number(row.entryPrice) || 0,
                    unrealizedPnl: Number(row.unRealizedProfit) || 0,
                    leverage: Number(row.leverage) || null,
                    marginType: row.marginType ? String(row.marginType).toLowerCase() : null,
                });
            }
            const longQty = legs.filter((l) => l.size > 0).reduce((a, l) => a + l.qty, 0);
            const shortQty = legs.filter((l) => l.size < 0).reduce((a, l) => a + l.qty, 0);
            const hedged = longQty > 0 && shortQty > 0;
            const dominant = legs.slice().sort((a, b) => b.qty - a.qty)[0] || null;
            return {
                size,
                side: hedged ? 'hedged' : size > 0 ? 'long' : size < 0 ? 'short' : 'flat',
                entryPrice: dominant ? dominant.entryPrice : 0,
                unrealizedPnl: pnl,
                legs, longQty, shortQty, hedged,
            };
        },
        async placeMarket({ symbol, side, quantity, reduceOnly = false, clientOrderId = '', positionSide = '' }) {
            const s = normalizeSide(side);
            const leg = resolvePositionSide({ side: s, reduceOnly, positionSide });
            const filters = await filtersFor(symbol);
            const qty = binanceApi.roundDownToStep(quantity, filters.marketStepSize > 0 ? filters.marketStepSize : filters.stepSize);
            if (!(Number(qty) > 0)) throw new Error('Order quantity is too small after exchange lot-size rounding.');
            validateOrderFilters({ filters, qty: Number(qty), symbol, market: true });
            const dual = await dualMode();
            const cid = clientIdFor(clientOrderId, 36);
            const params = {
                symbol, side: s === 'buy' ? 'BUY' : 'SELL', type: 'MARKET',
                quantity: qty, newOrderRespType: 'RESULT',
            };
            if (cid) params.newClientOrderId = cid;
            if (dual) {
                params.positionSide = leg; // DCA-27 explicit/validated hedge leg
            } else {
                if (reduceOnly) params.reduceOnly = 'true';
            }
            let order;
            try { order = await signed('POST', '/fapi/v1/order', params); } catch (error) {
                invalidateDualOnModeError(error);
                if (cid && isDuplicateClientIdError(error)) order = await signed('GET', '/fapi/v1/order', { symbol, origClientOrderId: cid });
                else throw error;
            }
            const detail = await signed('GET', '/fapi/v1/order', { symbol, orderId: order.orderId }).catch(() => order);
            // BOT-54: report only what the venue proved. Missing executedQty /
            // avgPrice / status is an unknown fill to re-query, never the
            // requested quantity, the limit price, or an assumed FILLED.
            const avgPrice = Number(detail.avgPrice) || Number(order.avgPrice) || 0;
            const executedRaw = detail.executedQty ?? order.executedQty;
            const executedQty = executedRaw == null || executedRaw === '' ? 0 : (Number(executedRaw) || 0);
            const status = normalizeOrderStatus(detail.status || order.status);
            const fillUnknown = status === 'UNKNOWN' || executedRaw == null || executedRaw === '' || !(avgPrice > 0);
            // Futures order queries do not reliably include the fee: sum the order's fills instead.
            let fees = { commission: 0, commissionByAsset: {}, feesIgnoredNonQuote: false };
            try {
                const trades = await signed('GET', '/fapi/v1/userTrades', { symbol, orderId: order.orderId });
                if (Array.isArray(trades) && trades.length) fees = summarizeCommission(trades, 'USDT');
            } catch (_) { /* fall back to the order's own commission if provided */ }
            if (!Object.keys(fees.commissionByAsset).length && (detail.commission != null || order.commission != null)) {
                fees = summarizeCommission([{ commission: detail.commission ?? order.commission, commissionAsset: detail.commissionAsset || order.commissionAsset || 'USDT' }], 'USDT');
            }
            return {
                orderId: String(order.orderId || detail.orderId || ''),
                status,
                avgPrice, executedQty, price: avgPrice, origQty: Number(qty),
                commission: fees.commission, commissionByAsset: fees.commissionByAsset,
                feesIgnoredNonQuote: fees.feesIgnoredNonQuote, fillUnknown,
                side: s, type: 'MARKET',
            };
        },
        async placeLimit({ symbol, side, price, quantity, reduceOnly = false, clientOrderId = '', positionSide = '' }) {
            const s = normalizeSide(side);
            const leg = resolvePositionSide({ side: s, reduceOnly, positionSide });
            const filters = await filtersFor(symbol);
            const qty = binanceApi.roundDownToStep(quantity, filters.stepSize);
            const px = roundLimitPrice(price, filters.tickSize, s);
            if (!(Number(qty) > 0) || !(Number(px) > 0)) throw new Error('Limit order price / quantity is too small after exchange rounding.');
            validateOrderFilters({ filters, qty: Number(qty), price: Number(px), symbol, referencePrice: await percentPriceReference(filters, () => strategyBot.getLastPrice(symbol, store)) });
            const dual = await dualMode();
            const cid = clientIdFor(clientOrderId, 36);
            const params = {
                symbol, side: s === 'buy' ? 'BUY' : 'SELL', type: 'LIMIT', timeInForce: 'GTC',
                quantity: qty, price: px, newOrderRespType: 'RESULT',
            };
            if (cid) params.newClientOrderId = cid;
            if (dual) params.positionSide = leg;
            else if (reduceOnly) params.reduceOnly = 'true';
            let order;
            try { order = await signed('POST', '/fapi/v1/order', params); } catch (error) {
                invalidateDualOnModeError(error);
                if (cid && isDuplicateClientIdError(error)) order = await signed('GET', '/fapi/v1/order', { symbol, origClientOrderId: cid });
                else throw error;
            }
            return {
                orderId: String(order.orderId || ''),
                status: normalizeOrderStatus(order.status || 'NEW'),
                price: Number(order.price) || Number(px),
                origQty: Number(order.origQty) || Number(qty),
                executedQty: Number(order.executedQty) || 0,
                avgPrice: Number(order.avgPrice) || 0,
                side: s, type: 'LIMIT',
            };
        },
        async placeStopMarket({ symbol, side, stopPrice, quantity, clientOrderId = '', positionSide = '' }) {
            const s = normalizeSide(side);
            const leg = resolvePositionSide({ side: s, reduceOnly: true, positionSide, stop: true });
            const filters = await filtersFor(symbol);
            const trigger = roundStopPrice(stopPrice, filters.tickSize, s);
            // Position-scoped stop: always sized to the bot's own quantity. Never
            // `closePosition=true`, which would flatten unrelated/manual positions.
            const qty = binanceApi.roundDownToStep(quantity, filters.stepSize);
            if (!(Number(qty) > 0) || !(Number(trigger) > 0)) throw new Error('Stop-loss quantity is required and must be above the exchange lot size.');
            validateOrderFilters({ filters, qty: Number(qty), price: Number(trigger), symbol });
            const dual = await dualMode();
            const cid = clientIdFor(clientOrderId, 36);
            const params = {
                symbol, side: s === 'buy' ? 'BUY' : 'SELL', type: 'STOP_MARKET',
                stopPrice: trigger, workingType: 'MARK_PRICE', quantity: qty,
            };
            if (cid) params.newClientOrderId = cid;
            if (dual) {
                // Hedge mode: positionSide selects the leg to close. Binance rejects
                // reduceOnly in hedge mode; positionSide + the opposite side is already reduce-only.
                params.positionSide = leg;
            } else {
                params.reduceOnly = 'true';
            }
            let order;
            try { order = await signed('POST', '/fapi/v1/order', params); } catch (error) {
                invalidateDualOnModeError(error);
                if (cid && isDuplicateClientIdError(error)) order = await signed('GET', '/fapi/v1/order', { symbol, origClientOrderId: cid });
                else throw error;
            }
            return { orderId: String(order.orderId || ''), status: normalizeOrderStatus(order.status || 'NEW'), stopPrice: Number(trigger), origQty: Number(order.origQty) || Number(qty), side: s, type: 'STOP_MARKET', reduceOnly: true };
        },
        async getOrder(symbol, orderId) {
            const order = await signed('GET', '/fapi/v1/order', { symbol, orderId });
            const status = normalizeOrderStatus(order.status);
            // BOT-54: partial fills have real commission too — report it from
            // the fills (quote asset only), not 0 until FILLED.
            let fees = { commission: 0, commissionByAsset: {}, feesIgnoredNonQuote: false };
            if (Number(order.executedQty) > 0 || status === 'FILLED' || status === 'PARTIALLY_FILLED') {
                try {
                    const trades = await signed('GET', '/fapi/v1/userTrades', { symbol, orderId: order.orderId || orderId });
                    if (Array.isArray(trades) && trades.length) fees = summarizeCommission(trades, 'USDT');
                } catch (_) { /* fall back below */ }
                if (!Object.keys(fees.commissionByAsset).length && order.commission != null) {
                    fees = summarizeCommission([{ commission: order.commission, commissionAsset: order.commissionAsset || 'USDT' }], 'USDT');
                }
            }
            return {
                orderId: String(order.orderId || orderId),
                status,
                price: Number(order.price) || 0,
                avgPrice: Number(order.avgPrice) || 0,
                origQty: Number(order.origQty) || 0,
                executedQty: Number(order.executedQty) || 0,
                commission: fees.commission, commissionByAsset: fees.commissionByAsset,
                feesIgnoredNonQuote: fees.feesIgnoredNonQuote,
                side: /sell/i.test(order.side) ? 'sell' : 'buy',
                type: String(order.type || ''),
                updateTime: Number(order.updateTime) || Date.now(),
            };
        },
        async cancelOrder(symbol, orderId) {
            try {
                await signed('DELETE', '/fapi/v1/order', { symbol, orderId });
                return { ok: true, orderId: String(orderId) };
            } catch (error) {
                if (Number(error.code) === -2011 || /unknown order|not found|already/i.test(error.message)) {
                    return { ok: false, gone: true, orderId: String(orderId) };
                }
                throw error;
            }
        },
        async getOpenOrders(symbol) {
            const rows = await signed('GET', '/fapi/v1/openOrders', { symbol });
            const regular = (Array.isArray(rows) ? rows : []).map((o) => ({
                orderId: String(o.orderId), side: /sell/i.test(o.side) ? 'sell' : 'buy', price: Number(o.price) || 0,
                origQty: Number(o.origQty) || 0, executedQty: Number(o.executedQty) || 0, type: String(o.type || ''),
                stopPrice: Number(o.stopPrice) || 0, status: normalizeOrderStatus(o.status || 'NEW'),
                clientOrderId: String(o.clientOrderId || ''), isAlgo: false, source: 'regular',
            }));
            // BOT-68: conditional/algo orders (SL/TP protection) live on a
            // different endpoint. Merge them with type tagging so engines
            // reconciling open orders can see their own protection instead
            // of re-arming duplicates. A failed algo lookup fails closed —
            // silently returning regular orders only would hide protection.
            let algoRows;
            try {
                algoRows = await signed('GET', '/fapi/v1/openAlgoOrders', { symbol });
            } catch (error) {
                throw new Error(`Could not read Binance algo/conditional open orders for ${symbol} — protection state is unknown (${error.message}).`);
            }
            const algoList = Array.isArray(algoRows) ? algoRows : (Array.isArray(algoRows?.orders) ? algoRows.orders : []);
            const seen = new Set(regular.map((o) => o.orderId));
            for (const o of algoList) {
                const id = String(o.algoId ?? o.orderId ?? '');
                if (!id || seen.has(id)) continue;
                if (symbol && o.symbol && String(o.symbol).toUpperCase() !== String(symbol).toUpperCase()) continue;
                seen.add(id);
                regular.push({
                    orderId: id, algoId: id,
                    side: /sell/i.test(o.side) ? 'sell' : 'buy',
                    price: Number(o.price) || 0,
                    origQty: Number(o.quantity ?? o.origQty) || 0,
                    executedQty: Number(o.executedQty) || 0,
                    type: String(o.orderType || o.type || ''),
                    stopPrice: Number(o.triggerPrice ?? o.stopPrice) || 0,
                    status: normalizeOrderStatus(o.algoStatus || o.status || 'NEW'),
                    clientOrderId: String(o.clientAlgoId || o.clientOrderId || ''),
                    isAlgo: true, source: 'algo',
                });
            }
            return regular;
        },
        // Look an order up by the deterministic client ID (used to reconcile after a timeout/restart).
        async getOrderByClientId(symbol, clientOrderId) {
            const cid = clientIdFor(clientOrderId, 36);
            if (!cid) return null;
            try {
                const order = await signed('GET', '/fapi/v1/order', { symbol, origClientOrderId: cid });
                return order ? await this.getOrder(symbol, order.orderId) : null;
            } catch (error) {
                if (Number(error?.code) === -2013 || /unknown order|order does not exist|not found/i.test(String(error?.message || ''))) return null;
                throw error;
            }
        },
    };
}

// ── Binance Spot (used by the Altrady-style spot grid bot) ───────────────────
function splitSpotSymbol(symbol) {
    const s = String(symbol || '').toUpperCase();
    const quotes = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'TUSD', 'BTC', 'ETH', 'BNB', 'TRY', 'EUR'];
    for (const q of quotes) if (s.length > q.length && s.endsWith(q)) return { base: s.slice(0, -q.length), quote: q };
    return { base: s.slice(0, -4) || s, quote: s.slice(-4) || 'USDT' };
}

function makeBinanceSpotBroker(store) {
    const signed = async (method, path, params = {}) => {
        const result = await binanceApi.signedRequest({
            apiKey: store.apiKey, apiSecret: store.apiSecret, testnet: false, market: 'spot', method, path, params,
        });
        if (!result.ok || isBinanceErrorPayload(result.data)) {
            const error = new Error(result.data?.msg || `Binance Spot request failed (${result.status})`);
            error.code = result.data?.code;
            throw error;
        }
        return result.data;
    };
    const filtersFor = async (symbol) => binanceApi.getExchangeFilters(symbol, false, 'spot');
    const mapSpotOrder = (order) => {
        const executedQty = Number(order.executedQty) || 0;
        const quoteQty = Number(order.cummulativeQuoteQty) || 0;
        // BOT-54: avgPrice only from executed quote qty / fills — never the
        // resting limit price of an unfilled order.
        let avgPrice = executedQty > 0 && quoteQty > 0 ? quoteQty / executedQty : 0;
        if (!(avgPrice > 0) && executedQty > 0 && Array.isArray(order.fills) && order.fills.length) {
            const filledQty = order.fills.reduce((a, f) => a + (Number(f.qty) || 0), 0);
            const filledQuote = order.fills.reduce((a, f) => a + (Number(f.price) || 0) * (Number(f.qty) || 0), 0);
            if (filledQty > 0 && filledQuote > 0) avgPrice = filledQuote / filledQty;
        }
        const quoteAsset = splitSpotSymbol(order.symbol || '').quote || 'USDT';
        const fees = summarizeCommission(order.fills, quoteAsset);
        return {
            orderId: String(order.orderId || ''), status: normalizeOrderStatus(order.status),
            price: Number(order.price) || 0, avgPrice, origQty: Number(order.origQty) || 0,
            executedQty, quoteQty, commission: fees.commission, commissionByAsset: fees.commissionByAsset,
            feesIgnoredNonQuote: fees.feesIgnoredNonQuote,
            fillUnknown: normalizeOrderStatus(order.status) === 'UNKNOWN' || (executedQty > 0 && !(avgPrice > 0)),
            side: /sell/i.test(order.side || '') ? 'sell' : 'buy',
            type: String(order.type || ''), updateTime: Number(order.updateTime) || Date.now(),
        };
    };
    return {
        venue: 'binance', spot: true,
        async getPrice(symbol) {
            const data = await binanceApi.publicRequest({ market: 'spot', path: '/api/v3/ticker/price', params: { symbol } });
            return Number(data?.price) || 0;
        },
        async getFilters(symbol) { return filtersFor(symbol); },
        async getBalance() { return this.getQuoteBalance('USDT'); },
        async getSpotBalances(symbol) {
            const { base, quote } = splitSpotSymbol(symbol);
            const account = await signed('GET', '/api/v3/account', { omitZeroBalances: 'true' });
            const rows = Array.isArray(account.balances) ? account.balances : [];
            const free = (asset) => { const row = rows.find((b) => b.asset === asset); return row ? Number(row.free) || 0 : 0; };
            return { baseAsset: base, quoteAsset: quote, baseFree: free(base), quoteFree: free(quote) };
        },
        async getBaseBalance(asset) {
            const account = await signed('GET', '/api/v3/account', { omitZeroBalances: 'true' });
            const row = (Array.isArray(account.balances) ? account.balances : []).find((b) => b.asset === asset);
            return row ? Number(row.free) || 0 : 0;
        },
        async getQuoteBalance(asset) {
            const account = await signed('GET', '/api/v3/account', { omitZeroBalances: 'true' });
            const row = (Array.isArray(account.balances) ? account.balances : []).find((b) => b.asset === asset);
            return row ? Number(row.free) || 0 : 0;
        },
        async placeMarket({ symbol, side, quantity, clientOrderId = '' }) {
            const s = normalizeSide(side);
            const filters = await filtersFor(symbol);
            const qty = binanceApi.roundDownToStep(quantity, filters.marketStepSize > 0 ? filters.marketStepSize : filters.stepSize);
            if (!(Number(qty) > 0)) throw new Error('Order quantity is too small after exchange lot-size rounding.');
            validateOrderFilters({ filters, qty: Number(qty), symbol, market: true });
            const cid = clientIdFor(clientOrderId, 36);
            const params = { symbol, side: s === 'buy' ? 'BUY' : 'SELL', type: 'MARKET', quantity: qty, newOrderRespType: 'FULL' };
            if (cid) params.newClientOrderId = cid;
            let order;
            try { order = await signed('POST', '/api/v3/order', params); } catch (error) {
                if (cid && isDuplicateClientIdError(error)) order = await signed('GET', '/api/v3/order', { symbol, origClientOrderId: cid });
                else throw error;
            }
            // BOT-54: no ticker-price fallback — an unproven fill price stays
            // 0 with fillUnknown set so engines re-query instead of booking it.
            return mapSpotOrder(order);
        },
        async placeLimit({ symbol, side, price, quantity, clientOrderId = '' }) {
            const s = normalizeSide(side);
            const filters = await filtersFor(symbol);
            const qty = binanceApi.roundDownToStep(quantity, filters.stepSize);
            const px = roundLimitPrice(price, filters.tickSize, s);
            if (!(Number(qty) > 0) || !(Number(px) > 0)) throw new Error('Limit order price / quantity is too small after exchange rounding.');
            validateOrderFilters({ filters, qty: Number(qty), price: Number(px), symbol, referencePrice: await percentPriceReference(filters, async () => Number((await binanceApi.publicRequest({ market: 'spot', path: '/api/v3/ticker/price', params: { symbol } }))?.price) || 0) });
            const cid = clientIdFor(clientOrderId, 36);
            const params = { symbol, side: s === 'buy' ? 'BUY' : 'SELL', type: 'LIMIT', timeInForce: 'GTC', quantity: qty, price: px, newOrderRespType: 'RESULT' };
            if (cid) params.newClientOrderId = cid;
            let order;
            try { order = await signed('POST', '/api/v3/order', params); } catch (error) {
                if (cid && isDuplicateClientIdError(error)) order = await signed('GET', '/api/v3/order', { symbol, origClientOrderId: cid });
                else throw error;
            }
            return { orderId: String(order.orderId || ''), status: normalizeOrderStatus(order.status || 'NEW'), price: Number(order.price) || Number(px), origQty: Number(order.origQty) || Number(qty), executedQty: Number(order.executedQty) || 0, avgPrice: Number(order.executedQty) > 0 ? (Number(order.avgPrice) || 0) : 0, side: s, type: 'LIMIT' };
        },
        async getOrder(symbol, orderId) { return mapSpotOrder(await signed('GET', '/api/v3/order', { symbol, orderId })); },
        async getOrderByClientId(symbol, clientOrderId) {
            const cid = clientIdFor(clientOrderId, 36);
            if (!cid) return null;
            try { return mapSpotOrder(await signed('GET', '/api/v3/order', { symbol, origClientOrderId: cid })); } catch (error) {
                if (Number(error?.code) === -2013 || /unknown order|order does not exist|not found/i.test(String(error?.message || ''))) return null;
                throw error;
            }
        },
        async cancelOrder(symbol, orderId) {
            try { await signed('DELETE', '/api/v3/order', { symbol, orderId }); return { ok: true, orderId: String(orderId) }; }
            catch (error) {
                if (Number(error.code) === -2011 || /unknown order|not found|already/i.test(error.message)) return { ok: false, gone: true, orderId: String(orderId) };
                throw error;
            }
        },
        async getOpenOrders(symbol) {
            const rows = await signed('GET', '/api/v3/openOrders', { symbol });
            return (Array.isArray(rows) ? rows : []).map(mapSpotOrder);
        },
    };
}

// ── OANDA v20 (best-effort parity for forex / metals DCA & grid) ──────────────
function makeOandaBroker(store) {
    const instrumentCache = new Map();
    const instrumentFor = async (symbol) => {
        if (!instrumentCache.has(symbol)) {
            let found = null;
            try {
                // getRawInstruments returns the raw array of instrument objects.
                const raw = await oanda.getRawInstruments(store);
                const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.instruments) ? raw.instruments : []);
                found = list.find((i) => String(i?.name || '').toUpperCase() === String(symbol || '').toUpperCase()) || null;
            } catch (_) { found = null; }
            // BOT-67: never cache a failed lookup — retry next call so a
            // transient failure cannot pin wrong precision for the session.
            if (found) instrumentCache.set(symbol, found);
        }
        return instrumentCache.get(symbol);
    };
    // Bot engines size orders in base-currency units (quote size ÷ price), which is
    // exactly how OANDA orders are denominated. Round DOWN to the instrument's own
    // tradeUnitsPrecision step (whole units for EUR_USD, fractional for metals/crypto)
    // and reject anything below minimumTradeSize — never round 1.6 units up to 2.
    const unitsFor = async (symbol, quantity) => {
        const raw = await instrumentFor(symbol);
        // GRID-21: unknown instrument metadata must fail closed — defaulting
        // to whole units silently mis-sizes fractional instruments.
        if (!raw) throw new Error(`Could not verify OANDA instrument metadata for ${symbol} (precision/minimum unknown) — no order was sent. Retry when the instrument list is reachable.`);
        const rawPrecision = Number(raw?.tradeUnitsPrecision);
        const precision = Number.isInteger(rawPrecision) && rawPrecision >= 0 && rawPrecision <= 4 ? rawPrecision : 0;
        const step = 10 ** -precision;
        const minSize = Number(raw?.minimumTradeSize) > 0 ? Number(raw.minimumTradeSize) : Math.max(step, 1);
        const q = Number(quantity) || 0;
        if (!Number.isFinite(q) || !(q > 0)) throw new Error(`Order size for ${symbol} must be greater than zero.`);
        let units = Math.floor((q + 1e-9) / step) * step;
        units = Number(units.toFixed(precision));
        if (!(units > 0)) throw new Error(`Order size ${q} ${symbol} rounds down to zero at this instrument's precision.`);
        if (units + 1e-12 < minSize) throw new Error(`Order size ${units} is below OANDA's minimum trade size of ${minSize} for ${symbol}.`);
        return units;
    };
    const mapOrder = (row) => ({
        orderId: String(row.id || row.orderId || ''), status: normalizeOrderStatus(row.state || row.status), price: Number(row.price) || 0,
        avgPrice: Number(row.avgFillPrice || row.price) || 0, origQty: Math.abs(Number(row.units) || 0),
        executedQty: Math.abs(Number(row.filledUnits || 0)), side: Number(row.units) < 0 ? 'sell' : 'buy',
        commission: Math.abs(Number(row.commission) || 0),
        type: String(row.type || ''), updateTime: row.time ? Date.parse(row.time) : Date.now(),
    });
    return {
        venue: 'oanda',
        async getPrice(symbol) {
            const rows = await oanda.getPricing(store, [symbol]);
            const row = rows?.[0];
            return Number(row?.price ?? row?.bid ?? row?.ask) || 0;
        },
        // GRID-21/DCA-38: executable bid/ask for sizing/trigger decisions.
        async getBidAsk(symbol) {
            const rows = await oanda.getPricing(store, [symbol]);
            const row = rows?.[0] || {};
            const bid = Number(row.bid ?? row.closeoutBid) || 0;
            const ask = Number(row.ask ?? row.closeoutAsk) || 0;
            return { bid, ask, mid: bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(row.price) || 0 };
        },
        async getFilters(symbol) {
            // Use the instrument's own display precision (EUR_USD 5dp, XAU_USD 2dp)
            // and OANDA minimum trade size so level prices and order sizes round
            // exactly the way the venue expects.
            const raw = symbol ? await instrumentFor(symbol) : null;
            const sym = String(symbol || '').toUpperCase();
            const precision = Number(raw?.displayPrecision);
            const tickSize = Number.isFinite(precision) && precision >= 0 && precision <= 8
                ? Number((10 ** -precision).toPrecision(8))
                : (/^XAU_/.test(sym) ? 0.01 : /^XAG_/.test(sym) ? 0.001 : /_JPY$/.test(sym) ? 0.001 : 0.00001);
            const minSize = Number(raw?.minimumTradeSize);
            const unitsPrecision = Number(raw?.tradeUnitsPrecision);
            const stepSize = Number.isFinite(unitsPrecision) && unitsPrecision > 0 && unitsPrecision <= 4 ? 10 ** -unitsPrecision : 1;
            return { stepSize, minQty: Number.isFinite(minSize) && minSize > 0 ? minSize : Math.max(1, stepSize), tickSize, minNotional: 0, oandaUnits: true };
        },
        async getBalance() {
            const summary = await oanda.getAccountSummary(store);
            return Number(summary?.marginAvailable ?? summary?.availableBalance ?? summary?.balance) || 0;
        },
        async setLeverage() { /* OANDA leverage is account-level */ },
        async getPosition(symbol) {
            const rows = await oanda.getPositions(store);
            let size = 0; let entry = 0; let pnl = 0; let biggest = -1;
            for (const p of rows || []) {
                if (String(p.symbol).toUpperCase() !== String(symbol).toUpperCase()) continue;
                const signed = (p.side === 'Sell' ? -1 : 1) * Math.abs(Number(p.size) || 0);
                size += signed;
                // Entry price of the dominant side (the leg that defines the net position).
                if (Math.abs(signed) > biggest) { biggest = Math.abs(signed); entry = Number(p.entryPrice || p.avgPrice) || entry; }
                pnl += Number(p.unrealizedPnl ?? p.unrealisedPnl ?? p.unrealizedPL ?? 0) || 0;
            }
            return { size, side: size > 0 ? 'long' : size < 0 ? 'short' : 'flat', entryPrice: entry, unrealizedPnl: pnl };
        },
        // GRID-19: reduce-only exits are capped to the CURRENT position and
        // refused when flat/wrong-side, on top of venue REDUCE_ONLY, so an
        // exit can never open or flip a position.
        async capReduceOnly(symbol, s, quantity) {
            const pos = await this.getPosition(symbol);
            const size = Number(pos.size) || 0;
            const closable = s === 'sell' ? Math.max(0, size) : Math.max(0, -size);
            if (!(closable > 0)) {
                const err = new Error(`Reduce-only ${s} for ${symbol} refused: no ${s === 'sell' ? 'long' : 'short'} position to reduce (position ${size}). No order was sent.`);
                err.code = 'REDUCE_ONLY_NO_POSITION';
                throw err;
            }
            return Math.min(Number(quantity), closable);
        },
        async placeMarket({ symbol, side, quantity, reduceOnly = false, clientOrderId = '' }) {
            const s = normalizeSide(side);
            const capped = reduceOnly ? await this.capReduceOnly(symbol, s, Number(quantity)) : Number(quantity);
            const units = await unitsFor(symbol, capped);
            const res = await oanda.placeOrder(store, { symbol, side: s, type: 'MARKET', units, instrument: await instrumentFor(symbol), reduceOnly: !!reduceOnly, clientOrderId });
            return { orderId: String(res.orderId || res.tradeId || ''), status: normalizeOrderStatus(res.status || 'FILLED'), avgPrice: Number(res.price) || 0, executedQty: Math.abs(Number(res.units)) || units, commission: Math.abs(Number(res.commission) || 0), side: s, type: 'MARKET', reduceOnly: !!reduceOnly };
        },
        async placeLimit({ symbol, side, price, quantity, reduceOnly = false, clientOrderId = '' }) {
            const s = normalizeSide(side);
            const capped = reduceOnly ? await this.capReduceOnly(symbol, s, Number(quantity)) : Number(quantity);
            const units = await unitsFor(symbol, capped);
            const res = await oanda.placeOrder(store, { symbol, side: s, type: 'LIMIT', units, price, instrument: await instrumentFor(symbol), reduceOnly: !!reduceOnly, clientOrderId });
            return { orderId: String(res.orderId || ''), status: normalizeOrderStatus(res.status || 'PENDING'), price: Number(res.price) || Number(price), origQty: Number(res.units) || units, executedQty: 0, avgPrice: 0, side: s, type: 'LIMIT', reduceOnly: !!reduceOnly };
        },
        async placeStopMarket({ symbol, side, stopPrice, quantity, clientOrderId = '' }) {
            const s = normalizeSide(side);
            const capped = await this.capReduceOnly(symbol, s, Number(quantity));
            const units = await unitsFor(symbol, capped);
            // A bot stop is always an exit: REDUCE_ONLY means it can never open or flip a position.
            const res = await oanda.placeOrder(store, { symbol, side: s, type: 'STOP', units, price: stopPrice, instrument: await instrumentFor(symbol), reduceOnly: true, clientOrderId, triggerCondition: s === 'sell' ? 'BID' : 'ASK' }); // DCA-51
            return { orderId: String(res.orderId || ''), status: normalizeOrderStatus(res.status || 'PENDING'), stopPrice: Number(stopPrice), price: Number(stopPrice), origQty: Number(res.units) || units, executedQty: 0, avgPrice: 0, side: s, type: 'STOP', reduceOnly: true };
        },
        async getOrder(symbol, orderId) {
            let row = null;
            try { row = await oanda.getOrder(store, orderId); } catch (error) {
                // Only a "no such pending order" answer may fall through to the fill lookup.
                // Network / timeout / auth errors must surface: the engine would otherwise
                // mistake an unreachable OANDA for a vanished order and re-arm it.
                const missing = error?.orderMissing || Number(error?.status) === 404
                    || /order not found|does not exist|doesn.t exist|no such order/i.test(String(error?.message || ''));
                if (!missing) throw error;
                row = null;
            }
            if (row) return mapOrder(row);
            // Filled/cancelled orders leave the open-orders endpoint quickly. Scan the
            // full transaction history (no 30-minute window) and only report a terminal
            // state when the venue actually proves it. Any lookup failure or unknown
            // outcome is thrown as a non-"missing" error, so engines re-check on the
            // next poll instead of re-arming or duplicating an order.
            const outcome = await oanda.findOrderOutcome(store, orderId);
            if (outcome?.outcome === 'filled' && outcome.fill) {
                const fill = outcome.fill;
                const units = Number(fill.units) || 0;
                return {
                    orderId: String(orderId), status: 'FILLED', price: Number(fill.price) || 0, avgPrice: Number(fill.price) || 0,
                    origQty: Math.abs(units), executedQty: Math.abs(units), side: units < 0 ? 'sell' : 'buy',
                    commission: Math.abs(Number(fill.commission) || 0), type: String(fill.type || 'ORDER_FILL'), updateTime: fill.time ? Date.parse(fill.time) : Date.now(),
                };
            }
            if (outcome?.outcome === 'cancelled' && outcome.transaction) {
                const t = outcome.transaction;
                return {
                    orderId: String(orderId), status: 'CANCELED', price: 0, avgPrice: 0, origQty: 0, executedQty: 0,
                    side: 'buy', commission: 0, type: 'ORDER_CANCEL', cancelReason: String(t.reason || ''),
                    updateTime: t.time ? Date.parse(t.time) : Date.now(),
                };
            }
            const error = new Error(`OANDA could not confirm the state of order ${orderId} (it may have filled or been cancelled while disconnected); re-checking next poll.`);
            error.outcomeUnknown = true;
            throw error;
        },
        async cancelOrder(symbol, orderId) {
            try { await oanda.cancelOrder(store, orderId); return { ok: true, orderId: String(orderId) }; } catch (error) {
                // Cancel of an order that already filled/cancelled/expired is a typed
                // terminal result, not a transient failure. Network/auth errors still throw.
                const msg = String(error?.message || '');
                const bad = /order.*(already|no longer)|already.*(filled|cancell|expired)|order.*(not found|does not exist|cannot be cancelled)|ORDER_DOESNT_EXIST|NO_SUCH_ORDER/i.test(msg);
                if (bad || error?.orderMissing || Number(error?.status) === 404) return { ok: false, gone: true, alreadyTerminal: true, orderId: String(orderId) };
                throw error;
            }
        },
        async getOpenOrders(symbol) {
            const rows = await oanda.getOpenOrders(store);
            return (rows || []).filter((o) => !symbol || o.symbol === symbol).map((o) => ({
                orderId: String(o.orderId || o.id || ''), side: /sell/i.test(o.side) ? 'sell' : 'buy',
                price: Number(o.price) || 0, origQty: Number(o.qty ?? o.units) || 0, executedQty: 0,
                type: String(o.orderType || 'LIMIT'), stopPrice: 0, status: normalizeOrderStatus(o.orderStatus || 'PENDING'),
                clientOrderId: String(o.clientOrderId || o.clientExtensions?.id || ''),
            }));
        },
        async getOrderByClientId(symbol, clientOrderId) {
            const row = await oanda.findOpenOrderByClientId(store, clientOrderId);
            if (!row) return null;
            if (symbol && String(row.symbol || '').toUpperCase() !== String(symbol).toUpperCase()) return null;
            return {
                orderId: String(row.orderId || row.id || ''), status: normalizeOrderStatus(row.orderStatus || 'PENDING'),
                price: Number(row.price) || 0, avgPrice: 0, origQty: Number(row.qty ?? row.units) || 0, executedQty: 0,
                side: /sell/i.test(row.side) ? 'sell' : 'buy', commission: 0, type: String(row.orderType || 'LIMIT'),
                stopPrice: 0, clientOrderId: String(clientOrderId || ''),
            };
        },
    };
}

// Returns the broker adapter for a bot config, or throws with a clear message.
async function getBroker(userId, venue, exchangeAccount = '') {
    const v = venue === 'oanda' ? 'oanda' : 'binance';
    const account = String(exchangeAccount || '').trim().toLowerCase();
    if (account.startsWith('demo')) {
        // Scanr Demo paper trading works for both markets: Binance-Futures style for
        // crypto, OANDA style (whole units, USD, half-spread cost) for forex & metals.
        return makeDemoLeverageBroker(userId, v === 'oanda' ? 'forex' : 'crypto');
    }
    // GRID-45: never default an empty/unknown stored account to live.
    const expected = v === 'oanda' ? 'oanda:live' : 'binance:mainnet';
    if (account !== expected) throw new Error(`Bot execution account "${exchangeAccount || '(missing)'}" is not valid for ${v}; expected demo:paper or ${expected}. Refusing to guess a live account.`);
    let store;
    if (v === 'oanda') {
        store = await strategyBot.getExecutionStore(userId, 'oanda', account);
        if (!store) throw new Error('Connect OANDA Live in Settings → Integrations before deploying this bot.');
        return makeOandaBroker(store);
    }
    store = await strategyBot.getExecutionStore(userId, 'binance', account);
    if (!store || store.demo) throw new Error('Connect Binance in Settings → Integrations before deploying this bot.');
    return makeBinanceBroker(store);
}

// Spot broker for the Altrady-style spot grid bot. Same credentials as the
// Binance connection, routed to api.binance.com (/api/v3/*) instead of futures.
// ── Scanr Demo: paper spot broker for the market-entry tester ────────────────
// Uses live Binance Spot prices and a virtual wallet (10,000 USDT + base
// assets) kept in DemoAccount.spotWallet; orders are simulated in DemoOrder
// (market: 'spot', source: 'gridbot'). Limit orders fill when price crosses.
const DEMO_SPOT_FEE = 0.001;
function makeDemoSpotBroker(userId) {
    const uid = String(userId);
    async function loadWallet() {
        let acc = await DemoAccount.findOne({ userId: uid });
        if (!acc) acc = await DemoAccount.create({ userId: uid });
        if (!acc.spotWallet || typeof acc.spotWallet !== 'object') {
            acc.spotWallet = { quote: 10000, assets: {}, lockedQuote: 0, lockedAssets: {} };
            await DemoAccount.updateOne({ userId: uid }, { $set: { spotWallet: acc.spotWallet } });
        }
        const w = acc.spotWallet;
        w.assets = w.assets && typeof w.assets === 'object' ? w.assets : {};
        w.lockedAssets = w.lockedAssets && typeof w.lockedAssets === 'object' ? w.lockedAssets : {};
        w.quote = Number(w.quote) || 0; w.lockedQuote = Number(w.lockedQuote) || 0;
        return w;
    }
    async function saveWallet(w) { await DemoAccount.updateOne({ userId: uid }, { $set: { spotWallet: w } }); }
    async function nextSeq() { const acc = await DemoAccount.findOneAndUpdate({ userId: uid }, { $inc: { orderSeq: 1 } }, { new: true }).lean(); return Number(acc?.orderSeq) || Date.now(); }
    async function spotPrice(symbol) {
        const data = await binanceApi.publicRequest({ market: 'spot', path: '/api/v3/ticker/price', params: { symbol: String(symbol || '').toUpperCase() } });
        const p = Number(data?.price) || 0; if (!(p > 0)) throw new Error(`No spot price for ${symbol}.`); return p;
    }
    const clean = (v) => Number(Number(v).toFixed(10));
    const mapOrder = (o) => ({ orderId: String(o.orderId), status: o.status === 'filled' ? 'FILLED' : o.status === 'canceled' ? 'CANCELED' : 'NEW', price: Number(o.price) || 0, avgPrice: o.status === 'filled' ? Number(o.avgPrice || o.price) || 0 : 0, origQty: Number(o.qty) || 0, executedQty: o.status === 'filled' ? Number(o.qty) || 0 : 0, side: String(o.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy', type: String(o.orderType || 'limit').toUpperCase(), updateTime: new Date(o.updatedAt || o.createdAt || Date.now()).getTime() });
    async function tryFill(order) {
        if (order.status !== 'open') return order;
        let market = 0; try { market = await spotPrice(order.symbol); } catch (_) { return order; }
        const isBuy = String(order.side).toLowerCase() === 'buy'; const px = Number(order.price) || 0; const qty = Number(order.qty) || 0;
        const crossed = isBuy ? market <= px + 1e-12 : market >= px - 1e-12;
        if (!crossed) return order;
        const { base } = splitSpotSymbol(order.symbol); const w = await loadWallet();
        if (isBuy) {
            const cost = px * qty; w.lockedQuote = clean(Math.max(0, w.lockedQuote - cost)); w.assets[base] = clean((Number(w.assets[base]) || 0) + qty * (1 - DEMO_SPOT_FEE));
        } else {
            w.lockedAssets[base] = clean(Math.max(0, (Number(w.lockedAssets[base]) || 0) - qty)); w.quote = clean(w.quote + px * qty * (1 - DEMO_SPOT_FEE));
        }
        // Mark the order filled first; if that write fails the wallet is untouched and
        // the still-open order can be settled on the next poll (exactly once).
        const flipped = await DemoOrder.updateOne({ userId: uid, orderId: order.orderId, status: 'open' }, { $set: { status: 'filled', avgPrice: px } });
        if (!flipped.modifiedCount) { order.status = 'filled'; order.avgPrice = px; return order; }
        await saveWallet(w);
        order.status = 'filled'; order.avgPrice = px;
        return order;
    }
    const api = {
        venue: 'binance', spot: true, paper: true,
        async getPrice(symbol) { return spotPrice(symbol); },
        async getFilters(symbol) { return binanceApi.getExchangeFilters(symbol, false, 'spot'); },
        async getSpotBalances(symbol) {
            const w = await loadWallet(); const { base, quote } = splitSpotSymbol(symbol);
            return { baseAsset: base, quoteAsset: quote, baseFree: Number(w.assets?.[base]) || 0, quoteFree: Number(w.quote) || 0 };
        },
        async getBalance() { const w = await loadWallet(); return Number(w.quote) || 0; },
        async getQuoteBalance() { const w = await loadWallet(); return Number(w.quote) || 0; },
        async getBaseBalance(asset) { const w = await loadWallet(); return Number(w.assets?.[asset]) || 0; },
        async placeMarket({ symbol, side, quantity, clientOrderId = '' }) {
            const sym = String(symbol).toUpperCase(); const { base } = splitSpotSymbol(sym); const s = normalizeSide(side);
            if (clientOrderId) {
                const prior = await DemoOrder.findOne({ userId: uid, orderId: String(clientOrderId).slice(0, 64), market: 'spot' }).lean();
                if (prior) return mapOrder(prior);
            }
            const filters = await binanceApi.getExchangeFilters(sym, false, 'spot');
            const qty = Number(binanceApi.roundDownToStep(quantity, filters.stepSize));
            if (!(qty > 0)) throw new Error('Order quantity is too small after exchange lot-size rounding.');
            const fill = await spotPrice(sym); const w = await loadWallet();
            if (s === 'buy') {
                const cost = fill * qty; if (w.quote + 1e-9 < cost) throw new Error('Insufficient Scanr Demo USDT balance.');
                w.quote = clean(w.quote - cost); w.assets[base] = clean((Number(w.assets[base]) || 0) + qty * (1 - DEMO_SPOT_FEE));
            } else {
                if ((Number(w.assets[base]) || 0) + 1e-9 < qty) throw new Error(`Insufficient Scanr Demo ${base} balance.`);
                w.assets[base] = clean((Number(w.assets[base]) || 0) - qty); w.quote = clean(w.quote + qty * fill * (1 - DEMO_SPOT_FEE));
            }
            const orderId = clientOrderId ? String(clientOrderId).slice(0, 64) : `DSP-${await nextSeq()}-${Math.random().toString(36).slice(2, 6)}`;
            // Persist the executed order BEFORE moving the paper wallet, so a DB
            // failure cannot leave funds moved with no order record.
            await DemoOrder.create({ userId: uid, orderId, symbol: sym, assetClass: 'crypto', market: 'spot', side: s === 'buy' ? 'Buy' : 'Sell', orderType: 'Market', price: fill, qty, leverage: 1, status: 'filled', source: 'gridbot', avgPrice: fill });
            await saveWallet(w);
            return { orderId, status: 'FILLED', avgPrice: fill, price: fill, origQty: qty, executedQty: qty, commission: 0, side: s, type: 'MARKET' };
        },
        async placeLimit({ symbol, side, price, quantity, clientOrderId = '' }) {
            const sym = String(symbol).toUpperCase(); const { base } = splitSpotSymbol(sym); const s = normalizeSide(side);
            if (clientOrderId) {
                const prior = await DemoOrder.findOne({ userId: uid, orderId: String(clientOrderId).slice(0, 64), market: 'spot' }).lean();
                if (prior) return mapOrder(prior);
            }
            const filters = await binanceApi.getExchangeFilters(sym, false, 'spot');
            const qty = Number(binanceApi.roundDownToStep(quantity, filters.stepSize));
            const px = Number(roundLimitPrice(price, filters.tickSize, s));
            if (!(qty > 0) || !(px > 0)) throw new Error('Limit order price / quantity is too small after exchange rounding.');
            const w = await loadWallet();
            if (s === 'buy') {
                const cost = px * qty; if (w.quote + 1e-9 < cost) throw new Error('Insufficient Scanr Demo USDT balance for this buy order.');
                w.quote = clean(w.quote - cost); w.lockedQuote = clean(w.lockedQuote + cost);
            } else {
                if ((Number(w.assets[base]) || 0) + 1e-9 < qty) throw new Error(`Insufficient Scanr Demo ${base} balance for this sell order.`);
                w.assets[base] = clean(w.assets[base] - qty); w.lockedAssets[base] = clean((Number(w.lockedAssets[base]) || 0) + qty);
            }
            const orderId = clientOrderId ? String(clientOrderId).slice(0, 64) : `DSL-${await nextSeq()}-${Math.random().toString(36).slice(2, 6)}`;
            await DemoOrder.create({ userId: uid, orderId, symbol: sym, assetClass: 'crypto', market: 'spot', side: s === 'buy' ? 'Buy' : 'Sell', orderType: 'Limit', price: px, qty, leverage: 1, status: 'open', source: 'gridbot' });
            await saveWallet(w);
            return { orderId, status: 'NEW', price: px, origQty: qty, executedQty: 0, avgPrice: 0, side: s, type: 'LIMIT' };
        },
        async getOrder(symbol, orderId) {
            const order = await DemoOrder.findOne({ userId: uid, orderId: String(orderId), market: 'spot' }).lean();
            if (!order) throw new Error('Order not found ' + orderId);
            const filled = await tryFill(order);
            return mapOrder(filled);
        },
        async getOrderByClientId(_symbol, clientOrderId) {
            const order = await DemoOrder.findOne({ userId: uid, orderId: String(clientOrderId || '').slice(0, 64), market: 'spot' }).lean();
            if (!order) return null;
            const settled = await tryFill(order);
            return mapOrder(settled);
        },
        async cancelOrder(_symbol, orderId) {
            const order = await DemoOrder.findOne({ userId: uid, orderId: String(orderId), market: 'spot' }).lean();
            if (!order) return { ok: false, gone: true };
            if (order.status !== 'open') return { ok: false };
            const w = await loadWallet(); const { base } = splitSpotSymbol(order.symbol); const qty = Number(order.qty) || 0; const px = Number(order.price) || 0;
            if (String(order.side).toLowerCase() === 'buy') { w.lockedQuote = clean(Math.max(0, w.lockedQuote - px * qty)); w.quote = clean(w.quote + px * qty); }
            else { w.lockedAssets[base] = clean(Math.max(0, (Number(w.lockedAssets[base]) || 0) - qty)); w.assets[base] = clean((Number(w.assets[base]) || 0) + qty); }
            // Only the call that actually flips open→canceled touches the wallet.
            const flipped = await DemoOrder.updateOne({ userId: uid, orderId: order.orderId, status: 'open' }, { $set: { status: 'canceled' } });
            if (!flipped.modifiedCount) return { ok: false, alreadyTerminal: true, orderId: String(orderId) };
            await saveWallet(w);
            return { ok: true, orderId: String(orderId) };
        },
        async getOpenOrders(symbol) {
            const rows = await DemoOrder.find({ userId: uid, market: 'spot', status: 'open', symbol: String(symbol).toUpperCase() }).lean();
            return rows.map(mapOrder);
        },
    };
    return lockBrokerMethods(api, `spot:${uid}`, DEMO_SPOT_LOCKED);
}

// ── Scanr Demo: paper futures broker for DCA bots ────────────────────────────
// Simulates the bracket a DCA deal needs (base market order, safety limit
// orders, take-profit limit and stop-market) against live market prices with a
// $10,000 virtual wallet kept in DemoAccount.dcaWallet. Separate from the
// spot-grid wallet and the Terminal demo account so the paper bots never mix.
const DEMO_DCA_FEE = 0.001;
const DEMO_DCA_START = 10000;
// OANDA-style contract specs for forex paper trading (whole units, instrument tick).
function demoForexFilters(symbol) {
    const s = String(symbol || '').toUpperCase();
    let tickSize = 0.00001;
    if (/^XAU_/.test(s)) tickSize = 0.01;
    else if (/^XAG_/.test(s)) tickSize = 0.001;
    else if (/_JPY$/.test(s)) tickSize = 0.001;
    return { tickSize, stepSize: 1, minQty: 1, minNotional: 0, oandaUnits: true };
}

// Scanr Demo paper broker for DCA and classic Grid bots, for BOTH markets:
//   crypto → Binance-futures style wallet (dcaWallet, USDT, optional leverage, 0.1% fee)
//   forex  → OANDA style USD wallet (forexWallet, whole base-currency units, no leverage,
//            half-spread cost per fill, live forex prices)
// Fill / position / margin logic is shared; only price feed, contract specs and cost differ.
function makeDemoLeverageBroker(userId, assetClass = 'crypto') {
    const uid = String(userId);
    const fxPaper = assetClass === 'forex';
    const walletField = fxPaper ? 'forexWallet' : 'dcaWallet';
    const unit = fxPaper ? 'USD' : 'USDT';
    const clean = (v, d = 10) => Number(Number(v).toFixed(d));
    async function loadWallet() {
        let acc = await DemoAccount.findOne({ userId: uid });
        if (!acc) acc = await DemoAccount.create({ userId: uid });
        if (!acc[walletField] || typeof acc[walletField] !== 'object') {
            acc[walletField] = { quote: DEMO_DCA_START, positions: {}, orders: [], seq: 0, leverage: 1 };
            await DemoAccount.updateOne({ userId: uid }, { $set: { [walletField]: acc[walletField] } });
        }
        const w = acc[walletField];
        w.quote = Number.isFinite(Number(w.quote)) ? Number(w.quote) : DEMO_DCA_START;
        w.positions = w.positions && typeof w.positions === 'object' ? w.positions : {};
        w.orders = Array.isArray(w.orders) ? w.orders : [];
        w.seq = Number(w.seq) || 0;
        w.leverage = Math.max(1, Number(w.leverage) || 1);
        return w;
    }
    async function saveWallet(w) {
        // GRID-24: archive only TERMINAL history; resting/open orders are
        // never truncated away (they must stay pollable/cancellable).
        if (w.orders.length > 2000) {
            const open = w.orders.filter((o) => o && (o.status === 'NEW' || o.status === 'PENDING' || o.status === 'PARTIALLY_FILLED'));
            const terminal = w.orders.filter((o) => !(o && (o.status === 'NEW' || o.status === 'PENDING' || o.status === 'PARTIALLY_FILLED')));
            w.orders = [...terminal.slice(-1500), ...open];
        }
        await DemoAccount.updateOne({ userId: uid }, { $set: { [walletField]: w } });
    }
    async function markPrice(symbol) {
        const sym = String(symbol || '').toUpperCase();
        let p = 0;
        try { p = Number(await require('./demo_broker').getPrice(fxPaper ? 'forex' : 'crypto', sym)) || 0; } catch (_) { p = 0; }
        if (!(p > 0)) throw new Error(`No live market price for ${sym} right now.`);
        return p;
    }
    async function getFilters(symbol) {
        const sym = String(symbol || '').toUpperCase();
        if (fxPaper) return demoForexFilters(sym);
        return binanceApi.getExchangeFilters(sym, false, 'futures');
    }
    // Per-fill cost rate: crypto = flat 0.1% taker fee; forex = half of the reference
    // spread (the same cost model the forex grid backtester uses).
    async function feeRateFor(symbol, price) {
        if (!fxPaper) return DEMO_DCA_FEE;
        try {
            const specs = await require('./forexGrid').specsFor(symbol);
            const p = Number(price) || 1;
            const rate = (Number(specs.spreadPips) * Number(specs.pipSize) / 2) / p;
            return rate > 0 && rate < 0.05 ? rate : 0.00005;
        } catch (_) { return 0.00005; }
    }
    const orderLeverage = (w) => (fxPaper ? 1 : Math.max(1, Number(w.leverage) || 1));
    function usedMargin(w) {
        let used = 0;
        for (const key of Object.keys(w.positions)) {
            const pos = w.positions[key]; if (!pos) continue;
            const lev = fxPaper ? 1 : Math.max(1, Number(pos.leverage) || 1);
            used += (Math.abs(Number(pos.qty) || 0) * (Number(pos.avgPrice) || 0)) / lev;
        }
        return used;
    }
    // Margin already committed to resting entry orders (safety orders, grid buys/sells),
    // so a paper ladder can never commit more virtual capital than a real account could.
    function reservedMargin(w) {
        let reserved = 0;
        for (const o of w.orders) {
            if (!o || o.status !== 'NEW' || o.reduceOnly) continue;
            const px = Number(o.type === 'stop' ? o.stopPrice : o.price) || 0;
            const qty = Number(o.qty) || 0;
            reserved += (qty * px) / orderLeverage(w);
        }
        return reserved;
    }
    function availableMargin(w) { return w.quote - usedMargin(w) - reservedMargin(w); }
    // DCA-21: positions are owner-scoped (bot/deal identity), never just
    // symbol-keyed, so concurrent DCA/grid bots cannot consume each other's
    // inventory. Legacy symbol-only positions remain readable as fallback.
    const ownerFromClientId = (cid) => {
        const m = String(cid || '').match(/^(dca|grid)-([A-Za-z0-9]+)-/);
        return m ? `${m[1]}:${m[2]}` : '';
    };
    const resolveOwner = (ownerId, clientOrderId) => String(ownerId || ownerFromClientId(clientOrderId) || '');
    const posKey = (symbol, ownerId) => (ownerId ? `${symbol}#${ownerId}` : symbol);
    const positionFor = (w, symbol, ownerId) => {
        if (ownerId && w.positions[posKey(symbol, ownerId)]) return w.positions[posKey(symbol, ownerId)];
        if (ownerId) {
            // Legacy pre-owner position: only adopt it if no owner-scoped
            // position exists for this symbol at all.
            const anyOwner = Object.keys(w.positions).some((k) => k.startsWith(`${symbol}#`));
            if (!anyOwner) return w.positions[symbol] || null;
            return null;
        }
        // No owner: aggregate view for legacy callers (net across owners).
        let qty = 0; let cost = 0;
        for (const [key, pos] of Object.entries(w.positions)) {
            if (key !== symbol && !key.startsWith(`${symbol}#`)) continue;
            const q = Number(pos?.qty) || 0;
            qty += q; cost += Math.abs(q) * (Number(pos?.avgPrice) || 0);
        }
        if (!qty) return w.positions[symbol] || null;
        const totalAbs = Object.entries(w.positions).filter(([k]) => k === symbol || k.startsWith(`${symbol}#`))
            .reduce((a, [, pos]) => a + Math.abs(Number(pos?.qty) || 0), 0);
        return { qty, avgPrice: totalAbs > 0 ? cost / totalAbs : 0, leverage: w.leverage };
    };
    async function unrealizedPnl(w) {
        let total = 0;
        const marks = {};
        for (const [key, pos] of Object.entries(w.positions)) {
            const sym = key.split('#')[0];
            if (!(sym in marks)) { try { marks[sym] = await markPrice(sym); } catch (_) { marks[sym] = 0; } }
            if (marks[sym] > 0) total += (marks[sym] - (Number(pos.avgPrice) || 0)) * (Number(pos.qty) || 0);
        }
        return total;
    }
    // Mark-to-market available margin: unrealised losses constrain new orders.
    async function availableMarginMtm(w) {
        return w.quote + (await unrealizedPnl(w)) - usedMargin(w) - reservedMargin(w);
    }
    // Isolated-margin liquidation/stop-out: when unrealised loss reaches 90%
    // of posted margin the owner position is closed at the liquidation
    // price, loss capped at posted margin, resting exits for that owner
    // cancelled. Mirrors the demo terminal's model.
    async function checkLiquidations(w) {
        const liquidated = [];
        for (const key of Object.keys(w.positions)) {
            const pos = w.positions[key];
            const qty = Number(pos?.qty) || 0;
            if (!qty) continue;
            const sym = key.split('#')[0];
            let mark = 0;
            try { mark = await markPrice(sym); } catch (_) { continue; }
            if (!(mark > 0)) continue;
            const lev = fxPaper ? 1 : Math.max(1, Number(pos.leverage) || 1);
            const margin = (Math.abs(qty) * (Number(pos.avgPrice) || 0)) / lev;
            const upnl = (mark - (Number(pos.avgPrice) || 0)) * qty;
            if (margin > 0 && upnl <= -0.9 * margin) {
                const liqPrice = qty > 0
                    ? (Number(pos.avgPrice) || 0) * (1 - 0.9 / lev)
                    : (Number(pos.avgPrice) || 0) * (1 + 0.9 / lev);
                const loss = Math.max(-margin, (liqPrice - (Number(pos.avgPrice) || 0)) * qty);
                const fee = clean(Math.abs(qty) * liqPrice * (fxPaper ? 0.00005 : DEMO_DCA_FEE));
                w.quote = clean(w.quote + loss - fee);
                const ownerId = key.includes('#') ? key.split('#').slice(1).join('#') : '';
                for (const o of w.orders) {
                    if (o.status === 'NEW' && o.symbol === sym && (o.ownerId || '') === ownerId) {
                        o.status = 'CANCELED'; o.updatedAt = Date.now(); o.cancelReason = 'liquidation';
                    }
                }
                w.orders.push({
                    orderId: nextOrderId(w, ''), symbol: sym, side: qty > 0 ? 'sell' : 'buy', type: 'liquidation',
                    price: liqPrice, qty: Math.abs(qty), leverage: lev, reduceOnly: true, status: 'FILLED',
                    avgPrice: liqPrice, executedQty: Math.abs(qty), commission: fee, ownerId,
                    createdAt: Date.now(), updatedAt: Date.now(),
                });
                delete w.positions[key];
                liquidated.push({ symbol: sym, ownerId, qty, liqPrice, loss });
            }
        }
        return liquidated;
    }
    function nextOrderId(w, clientOrderId = '') { if (clientOrderId) return String(clientOrderId).slice(0, 64); w.seq += 1; return `DPM-${w.seq}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`; }
    function mapOrder(o) {
        const raw = String(o.status || 'NEW').toUpperCase();
        const status = raw === 'FILLED' ? 'FILLED' : (raw === 'CANCELED' || raw === 'CANCELLED' ? 'CANCELED' : 'NEW');
        return {
            orderId: o.orderId, status, price: Number(o.price) || 0, avgPrice: Number(o.avgPrice) || 0,
            origQty: Number(o.qty) || 0, executedQty: Number(o.executedQty) || 0, commission: Number(o.commission) || 0,
            side: o.side, type: String(o.type || 'limit').toUpperCase(), stopPrice: Number(o.stopPrice) || 0,
            updateTime: Number(o.updatedAt) || Date.now(),
        };
    }
    // Fill an order against the live mark, updating the virtual position and cash.
    function applyFill(w, order, price, qtyOverride, feeRate = DEMO_DCA_FEE) {
        const qty = qtyOverride > 0 ? qtyOverride : order.qty;
        const delta = order.side === 'buy' ? qty : -qty;
        const sym = order.symbol;
        const key = posKey(sym, order.ownerId || '');
        const prev = w.positions[key] || (!order.ownerId ? null : (Object.keys(w.positions).some((k) => k.startsWith(`${sym}#`)) ? null : w.positions[sym]));
        const prevQty = prev ? Number(prev.qty) || 0 : 0;
        const prevAvg = prev ? Number(prev.avgPrice) || 0 : 0;
        let newQty = prevQty + delta;
        let newAvg = price;
        if (prevQty !== 0 && Math.sign(prevQty) === Math.sign(delta)) {
            newAvg = (Math.abs(prevQty) * prevAvg + Math.abs(delta) * price) / (Math.abs(prevQty) + Math.abs(delta));
        } else if (prevQty !== 0 && Math.sign(prevQty) !== Math.sign(delta)) {
            const closeQty = Math.min(Math.abs(delta), Math.abs(prevQty));
            const pnl = (price - prevAvg) * closeQty * Math.sign(prevQty);
            w.quote = clean(w.quote + pnl);
            if (Math.abs(newQty) < 1e-12) { newQty = 0; newAvg = 0; }
            else if (Math.sign(newQty) !== Math.sign(prevQty)) newAvg = price;
            else newAvg = prevAvg;
        }
        if (prev && !w.positions[key]) delete w.positions[sym]; // adopted legacy position moves to owner key
        if (Math.abs(newQty) < 1e-12) delete w.positions[key];
        else w.positions[key] = { qty: clean(newQty, 10), avgPrice: newAvg, leverage: Math.max(1, Number(order.leverage) || Number(w.leverage) || 1), ownerId: order.ownerId || '' };
        const fee = clean(qty * price * feeRate);
        w.quote = clean(w.quote - fee);
        order.status = 'FILLED'; order.avgPrice = price; order.executedQty = qty; order.commission = fee;
        order.filledAt = Date.now(); order.updatedAt = Date.now();
    }
    // Try to fill one resting order at the current mark. Reduce-only exits only
    // fill when the virtual position is on the side they are meant to close.
    function tryFill(w, order, mark, feeRate = DEMO_DCA_FEE) {
        if (!order || order.status !== 'NEW') return false;
        const pos = positionFor(w, order.symbol, order.ownerId || '');
        const posQty = pos ? Number(pos.qty) || 0 : 0;
        if (order.reduceOnly) {
            if (!(Math.abs(posQty) > 1e-12)) return false;
            if (order.side === 'sell' && !(posQty > 0)) return false;
            if (order.side === 'buy' && !(posQty < 0)) return false;
        }
        let fillPrice = 0; let qty = order.qty;
        // DCA-45 documented demo fill policy: limit fills limit-or-better on
        // a gap (real limit semantics); stop fills at the gapped mark plus
        // 1bp adverse slippage. Market fills pay the same slippage below.
        const slip = 0.0001;
        if (order.type === 'limit') {
            const crossed = order.side === 'buy' ? mark <= order.price + 1e-12 : mark >= order.price - 1e-12;
            if (!crossed) return false;
            fillPrice = order.side === 'buy' ? Math.min(order.price, mark) : Math.max(order.price, mark);
        } else if (order.type === 'stop') {
            const crossed = order.side === 'buy' ? mark >= order.stopPrice - 1e-12 : mark <= order.stopPrice + 1e-12;
            if (!crossed) return false;
            fillPrice = mark * (order.side === 'buy' ? 1 + slip : 1 - slip);
        } else return false;
        if (order.reduceOnly) qty = Math.min(qty, Math.abs(posQty));
        if (!(qty > 0)) return false;
        applyFill(w, order, fillPrice, qty, feeRate);
        return true;
    }
    const api = {
        venue: fxPaper ? 'oanda' : 'binance', paper: true, assetClass: fxPaper ? 'forex' : 'crypto', currency: unit,
        async getPrice(symbol) { return markPrice(symbol); },
        // DCA-38: demo quote = mark ± half the modelled spread. Demo forex
        // marks are Yahoo-derived (labelled in UI), not OANDA pricing.
        async getBidAsk(symbol) {
            const mark = await markPrice(symbol);
            const half = mark * (await feeRateFor(symbol, mark));
            return { bid: mark - half, ask: mark + half, mid: mark, source: fxPaper ? 'yahoo-derived demo mark' : 'demo mark' };
        },
        async getFilters(symbol) { return getFilters(symbol); },
        async getBalance() { const w = await loadWallet(); return Number(w.quote) || 0; },
        async getAvailableBalance() { const w = await loadWallet(); const liq = await checkLiquidations(w); if (liq.length) await saveWallet(w); return Number(await availableMarginMtm(w)) || 0; },
        async getQuoteBalance() { const w = await loadWallet(); return Number(w.quote) || 0; },
        async getBaseBalance(asset) {
            const w = await loadWallet();
            const want = String(asset || '').toUpperCase();
            for (const key of Object.keys(w.positions)) if (key.startsWith(want)) return Math.abs(Number(w.positions[key].qty) || 0);
            return 0;
        },
        async getPosition(symbol, ownerId = '') {
            const w = await loadWallet();
            const liq = await checkLiquidations(w); if (liq.length) await saveWallet(w);
            const sym = String(symbol || '').toUpperCase();
            const pos = positionFor(w, sym, String(ownerId || ''));
            const qty = pos ? Number(pos.qty) || 0 : 0;
            const lev = fxPaper ? 1 : Math.max(1, Number(pos?.leverage) || Number(w.leverage) || 1);
            return {
                size: qty, entryPrice: pos ? Number(pos.avgPrice) || 0 : 0,
                // SYS-34: stop-out at 90% of posted margin — expose the price
                // so UI estimates match the engine (was avg*(1-1/lev)).
                liquidationPrice: qty && pos ? Number(pos.avgPrice) * (qty > 0 ? (1 - 0.9 / lev) : (1 + 0.9 / lev)) : 0,
                side: qty < 0 ? 'short' : qty > 0 ? 'long' : 'flat',
                legs: qty ? [{ positionSide: qty > 0 ? 'LONG' : 'SHORT', size: qty, qty: Math.abs(qty), entryPrice: Number(pos.avgPrice) || 0 }] : [],
                liquidated: liq,
            };
        },
        async setLeverage(_symbol, leverage) {
            const w = await loadWallet();
            const lev = leverageGuard.normalizeLeverage(leverage);
            // BOT-19 (paper): wallet leverage is shared; do not change it under
            // an open demo position (it would re-margin that position).
            const hasOpen = Object.values(w.positions || {}).some((pos) => Math.abs(Number(pos?.qty) || 0) > 0);
            if (hasOpen && lev !== Math.round(Number(w.leverage) || 1)) {
                throw new Error(`Refusing to change Scanr Demo leverage to ${lev}x while a demo position is open at ${Math.round(Number(w.leverage) || 1)}x. Close the demo position first, or match its leverage.`);
            }
            const changed = lev !== Math.round(Number(w.leverage) || 1);
            w.leverage = lev;
            await saveWallet(w);
            return { ok: true, changed, leverage: w.leverage };
        },
        async placeMarket({ symbol, side, quantity, reduceOnly = false, clientOrderId = '', ownerId = '' }) {
            const sym = String(symbol || '').toUpperCase();
            const s = normalizeSide(side);
            const owner = resolveOwner(ownerId, clientOrderId);
            const filters = await getFilters(sym);
            let qty = Number(binanceApi.roundDownToStep(Number(quantity) || 0, filters.stepSize));
            if (!(qty > 0)) throw new Error('Order quantity is too small after exchange lot-size rounding.');
            const mark = await markPrice(sym);
            const w = await loadWallet();
            // Idempotent retry: the same client order ID returns the existing order
            // instead of filling a second time.
            if (clientOrderId) { const prior = w.orders.find((o) => o.orderId === String(clientOrderId).slice(0, 64)); if (prior) return { ...mapOrder(prior), type: 'MARKET' }; }
            await checkLiquidations(w);
            const leverage = orderLeverage(w);
            if (reduceOnly) {
                const pos = positionFor(w, sym, owner);
                const posQty = Number(pos?.qty) || 0;
                if (!(Math.abs(posQty) > 0)) throw new Error(`No open Scanr Demo position for ${sym} to reduce.`);
                const closesPosition = (s === 'sell' && posQty > 0) || (s === 'buy' && posQty < 0);
                if (!closesPosition) throw new Error(`Reduce-only ${s} for ${sym} would increase or flip the Scanr Demo position — rejected.`);
                qty = Math.min(qty, Math.abs(posQty));
            } else {
                const required = (qty * mark) / leverage;
                const free = await availableMarginMtm(w);
                if (required > free + 0.01) throw new Error(`Insufficient Scanr Demo balance: this order needs ${required.toFixed(2)} ${unit} margin, ${Math.max(0, free).toFixed(2)} ${unit} is available.`);
            }
            const order = {
                orderId: nextOrderId(w, clientOrderId), symbol: sym, side: s, type: 'market', price: mark, qty,
                leverage, reduceOnly: !!reduceOnly, status: 'NEW', avgPrice: 0, executedQty: 0, commission: 0, ownerId: owner,
                createdAt: Date.now(), updatedAt: Date.now(),
            };
            const fr = await feeRateFor(sym, mark);
            // DCA-45: market fills pay 1bp adverse slippage vs the sampled mark.
            const fillMark = mark * (s === 'buy' ? 1.0001 : 0.9999);
            order.price = fillMark;
            applyFill(w, order, fillMark, qty, fr);
            w.orders.push(order);
            await saveWallet(w);
            return { ...mapOrder(order), status: 'FILLED', price: fillMark, avgPrice: fillMark, type: 'MARKET' };
        },
        async placeLimit({ symbol, side, price, quantity, reduceOnly = false, clientOrderId = '', ownerId = '' }) {
            const sym = String(symbol || '').toUpperCase();
            const s = normalizeSide(side);
            const owner = resolveOwner(ownerId, clientOrderId);
            const filters = await getFilters(sym);
            let qty = Number(binanceApi.roundDownToStep(Number(quantity) || 0, filters.stepSize));
            const px = Number(roundLimitPrice(Number(price) || 0, filters.tickSize, s));
            if (!(qty > 0) || !(px > 0)) throw new Error('Limit order price / quantity is too small after exchange rounding.');
            const w = await loadWallet();
            if (clientOrderId) { const prior = w.orders.find((o) => o.orderId === String(clientOrderId).slice(0, 64)); if (prior) return mapOrder(prior); }
            const leverage = orderLeverage(w);
            await checkLiquidations(w);
            if (!reduceOnly) {
                const required = (qty * px) / leverage;
                const free = await availableMarginMtm(w);
                if (required > free + 0.01) throw new Error(`Insufficient Scanr Demo balance: the ${s} order at ${px} needs ${required.toFixed(2)} ${unit} margin, ${Math.max(0, free).toFixed(2)} ${unit} is available.`);
            } else {
                // A reduce-only exit must already have an opposite position to close,
                // and may never exceed it — otherwise it could open or flip a position.
                const posQty = Number(positionFor(w, sym, owner)?.qty) || 0;
                if (!(Math.abs(posQty) > 0)) throw new Error(`No open Scanr Demo position for ${sym} to reduce.`);
                const closesPosition = (s === 'sell' && posQty > 0) || (s === 'buy' && posQty < 0);
                if (!closesPosition) throw new Error(`Reduce-only ${s} order for ${sym} would increase or flip the Scanr Demo position — rejected.`);
                qty = Math.min(qty, Math.abs(posQty));
            }
            const order = {
                orderId: nextOrderId(w, clientOrderId), symbol: sym, side: s, type: 'limit', price: px, stopPrice: 0, qty,
                leverage, reduceOnly: !!reduceOnly, status: 'NEW', ownerId: owner,
                avgPrice: 0, executedQty: 0, commission: 0, createdAt: Date.now(), updatedAt: Date.now(),
            };
            w.orders.push(order);
            await saveWallet(w);
            return mapOrder(order);
        },
        async placeStopMarket({ symbol, side, stopPrice, quantity, clientOrderId = '', ownerId = '' }) {
            const sym = String(symbol || '').toUpperCase();
            const s = normalizeSide(side);
            const owner = resolveOwner(ownerId, clientOrderId);
            const filters = await getFilters(sym);
            let qty = Number(binanceApi.roundDownToStep(Number(quantity) || 0, filters.stepSize));
            const sp = Number(roundStopPrice(Number(stopPrice) || 0, filters.tickSize, s));
            if (!(qty > 0) || !(sp > 0)) throw new Error('Stop order price / quantity is too small after exchange rounding.');
            const w = await loadWallet();
            if (clientOrderId) { const prior = w.orders.find((o) => o.orderId === String(clientOrderId).slice(0, 64)); if (prior) return { ...mapOrder(prior), stopPrice: Number(prior.stopPrice) || sp, type: 'STOP_MARKET' }; }
            await checkLiquidations(w);
            const posQty = Number(positionFor(w, sym, owner)?.qty) || 0;
            if (!(Math.abs(posQty) > 0)) throw new Error(`No open Scanr Demo position for ${sym} to protect with a stop.`);
            const closesPosition = (s === 'sell' && posQty > 0) || (s === 'buy' && posQty < 0);
            if (!closesPosition) throw new Error(`Stop ${s} for ${sym} would increase or flip the Scanr Demo position — rejected.`);
            qty = Math.min(qty, Math.abs(posQty));
            const order = {
                orderId: nextOrderId(w, clientOrderId), symbol: sym, side: s, type: 'stop', price: sp, stopPrice: sp, qty,
                leverage: orderLeverage(w), reduceOnly: true, status: 'NEW', ownerId: owner,
                avgPrice: 0, executedQty: 0, commission: 0, createdAt: Date.now(), updatedAt: Date.now(),
            };
            w.orders.push(order);
            await saveWallet(w);
            return { ...mapOrder(order), stopPrice: sp, type: 'STOP_MARKET' };
        },
        async getOrderByClientId(_symbol, clientOrderId) {
            const w = await loadWallet();
            const order = w.orders.find((o) => o.orderId === String(clientOrderId || '').slice(0, 64));
            return order ? mapOrder(order) : null;
        },
        async getOrder(symbol, orderId) {
            const w = await loadWallet();
            const order = w.orders.find((o) => o.orderId === String(orderId));
            if (!order) throw new Error('Order not found ' + orderId);
            const liq = await checkLiquidations(w);
            if (liq.length) await saveWallet(w);
            if (order.status === 'NEW') {
                let mark = 0; try { mark = await markPrice(order.symbol); } catch (_) { mark = 0; }
                if (mark > 0) {
                    const fr = await feeRateFor(order.symbol, mark);
                    if (tryFill(w, order, mark, fr)) await saveWallet(w);
                }
            }
            return mapOrder(order);
        },
        async cancelOrder(_symbol, orderId) {
            const w = await loadWallet();
            const order = w.orders.find((o) => o.orderId === String(orderId));
            if (!order || order.status !== 'NEW') return { ok: false };
            order.status = 'CANCELED'; order.updatedAt = Date.now();
            await saveWallet(w);
            return { ok: true, orderId: String(orderId) };
        },
        async getOpenOrders(symbol) {
            const w = await loadWallet(); const sym = String(symbol || '').toUpperCase();
            return w.orders.filter((o) => o.status === 'NEW' && (!sym || o.symbol === sym)).map(mapOrder);
        },
    };
    return lockBrokerMethods(api, `lev:${walletField}:${uid}`, DEMO_LEVERAGE_LOCKED);
}

// Backwards-compatible wrappers: crypto futures paper wallet / forex paper wallet.
function makeDemoDcaBroker(userId) { return makeDemoLeverageBroker(userId, 'crypto'); }
function makeDemoForexBroker(userId) { return makeDemoLeverageBroker(userId, 'forex'); }

async function getSpotBroker(userId, exchangeAccount = '') {
    const account = String(exchangeAccount || '').trim().toLowerCase();
    if (account === 'demo:paper') return makeDemoSpotBroker(userId);
    if (account.startsWith('demo')) {
        throw new Error('Spot grid bots need a Binance Spot connection — the Scanr demo (paper) account is not supported for this engine yet.');
    }
    if (account !== 'binance:mainnet') throw new Error(`Spot bot execution account "${exchangeAccount || '(missing)'}" is not valid; expected demo:paper or binance:mainnet. Refusing to guess a live account.`);
    const store = await strategyBot.getExecutionStore(userId, 'binance', account);
    if (!store || store.demo) throw new Error('Connect Binance in Settings → Integrations before deploying this bot.');
    return makeBinanceSpotBroker(store);
}

module.exports = {
    getBroker, getSpotBroker, makeDemoDcaBroker, makeDemoForexBroker, makeDemoLeverageBroker, demoForexFilters,
    normalizeSide,
    normalizeOrderStatus,
    isTerminalStatus,
    splitSpotSymbol,
    __test: { makeBinanceBroker, makeBinanceSpotBroker, makeOandaBroker, makeDemoDcaBroker, makeDemoForexBroker, makeDemoLeverageBroker, makeDemoSpotBroker, validateOrderFilters, roundLimitPrice, roundStopPrice, resolvePositionSide },
};
