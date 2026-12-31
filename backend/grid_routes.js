'use strict';

const express = require('express');
const router = express.Router();
const gridBot = require('./gridBot');
const spotGrid = require('./spotGrid');
const backtest = require('./spotGridBacktest');
const forexGrid = require('./forexGrid');
const binanceApi = require('./binance');
const brokerLib = require('./botBroker');
const strategyBot = require('./strategyBot');
const { GridBot, GridLevel, GridFill, BotLog, OandaStore, DemoAccount } = require('./models');
const { requireProAccess, num, clamp, isObjectId, normalizeAccount } = require('./botRouteUtils');
const idempotency = require('./utils/idempotency');

const notFound = (res) => res.status(404).json({ ok: false, error: 'Not found' });
const SYMBOL_RE = /^[A-Z0-9_]{5,24}$/;
const SPOT_SYMBOL_RE = /^[A-Z0-9]{5,20}$/;
const BEHAVIORS = new Set(['convert_quote', 'convert_base', 'cancel']);

function parseSpotConfig(body = {}) {
    const rawSymbol = String(body.symbol || '').trim().toUpperCase();
    if (!SPOT_SYMBOL_RE.test(rawSymbol)) throw new Error('Choose a valid Binance spot pair (e.g. SOLUSDT).');
    const rawAcct = String(body.exchangeAccount || '').trim().toLowerCase();
    if (rawAcct && rawAcct !== 'demo:paper' && rawAcct !== 'demo' && rawAcct !== 'binance:mainnet') {
        throw new Error(`Account "${body.exchangeAccount}" is not a valid Binance Spot account for this bot.`);
    }
    if (!rawAcct && body.accountKind !== 'demo') throw new Error('Choose an execution account (Binance Spot live or Scanr Demo paper).');
    const demoTarget = rawAcct === 'demo:paper' || rawAcct === 'demo' || body.accountKind === 'demo';
    const venue = 'binance';
    const exchangeAccount = demoTarget ? 'demo:paper' : 'binance:mainnet';
    const lowerPrice = num(body.lowerPrice, 0);
    const upperPrice = num(body.upperPrice, 0);
    if (!(lowerPrice > 0)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    if (!(upperPrice > lowerPrice)) throw new Error(`Grid range is invalid: lower price must be positive and below upper price.`);
    const rawGridCount = Number(body.gridCount ?? 15);
    if (!Number.isFinite(rawGridCount) || rawGridCount < 2 || rawGridCount > 100) throw new Error('Grid quantity must be between 2 and 100.');
    const gridCount = Math.round(rawGridCount);
    const investmentAmount = clamp(num(body.investmentAmount, 0), 0, 1e9);
    if (!(investmentAmount > 0)) throw new Error('Investment amount must be greater than 0.');
    const gridMode = body.gridMode === 'arithmetic' ? 'arithmetic' : 'geometric';
    const takeProfitEnabled = body.takeProfitEnabled !== false;
    const stopLossEnabled = body.stopLossEnabled !== false;
    const takeProfitPrice = num(body.takeProfitPrice, 0);
    const stopLossPrice = num(body.stopLossPrice, 0);
    if (takeProfitEnabled && takeProfitPrice > 0 && takeProfitPrice <= upperPrice) throw new Error('Take profit price must be higher than the upper price.');
    if (stopLossEnabled && stopLossPrice > 0 && stopLossPrice >= lowerPrice) throw new Error('Stop loss price must be lower than the lower price.');
    if (takeProfitEnabled && stopLossEnabled && takeProfitPrice > 0 && stopLossPrice > 0 && takeProfitPrice <= stopLossPrice) throw new Error('Take profit must be above stop loss.');
    const autoCloseHours = clamp(num(body.autoCloseHours, 24), 1, 8760);
    const { base, quote } = brokerLib.splitSpotSymbol(rawSymbol);
    // GRID-28: spot economics (budgets, balances, demo wallet, labels) are
    // USDT-denominated; non-USDT pairs are rejected, never mis-sized.
    if (quote !== 'USDT' || !rawSymbol.endsWith('USDT')) throw new Error(`Spot grids support USDT-quoted pairs only (e.g. SOLUSDT); ${rawSymbol} is ${quote}-quoted.`);
    const rawName = String(body.name || '').trim().slice(0, 80);
    return {
        name: rawName || `${rawSymbol} Grid Bot`,
        venue: 'binance', exchangeAccount, symbol: rawSymbol, direction: 'long', // GRID-14: spot grid is long-only; 'neutral' was a mislabel
        lowerPrice, upperPrice, gridCount, investmentAmount, gridMode, leverage: 1,
        trailingUp: body.trailingUp === true, trailingDown: body.trailingDown === true,
        spotGrid: true, baseAsset: base, quoteAsset: quote,
        takeProfitEnabled, takeProfitPrice, stopLossEnabled, stopLossPrice,
        autoCloseEnabled: body.autoCloseEnabled === true, autoCloseHours,
        autoTopUpFees: body.autoTopUpFees === true,
        feeRate: clamp(num(body.feeRate, 0.001), 0, 0.05),
        behaviorOnTp: BEHAVIORS.has(body.behaviorOnTp) ? body.behaviorOnTp : 'convert_quote',
        behaviorOnSl: BEHAVIORS.has(body.behaviorOnSl) ? body.behaviorOnSl : 'convert_quote',
        behaviorOnAutoClose: BEHAVIORS.has(body.behaviorOnAutoClose) ? body.behaviorOnAutoClose : 'convert_quote',
        fundingMode: (body.fundingMode === 'both' || body.fundingMode === 'base') ? 'both' : 'quote',
        costBasisPrice: Math.max(0, num(body.costBasisPrice, 0)), // GRID-43 declared basis for both/base funding
    };
}

function parseConfig(body = {}) {
    if (body.spotGrid === true || body.spotGrid === 'true') return parseSpotConfig(body);
    const rawSymbol = String(body.symbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(rawSymbol)) throw new Error('Choose a valid symbol (e.g. BTCUSDT or EUR_USD).');
    const { venue, exchangeAccount } = normalizeAccount(body.venue, body.exchangeAccount, { defaultVenue: 'binance' });
    if (!['long', 'short', 'neutral'].includes(body.direction)) throw new Error('Choose a grid direction: long or short.');
    // GRID-14: 'neutral' always ran the long ladder; store/display it as long.
    const direction = body.direction === 'neutral' ? 'long' : body.direction;
    const gridMode = body.gridMode === 'geometric' ? 'geometric' : 'arithmetic';
    const lowerPrice = num(body.lowerPrice, 0);
    const upperPrice = num(body.upperPrice, 0);
    if (!(lowerPrice > 0) || !(upperPrice > lowerPrice)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    // Legacy futures grids clamp 2–200; range grids use 2–100 (same as the Spot Grid).
    const gridCount = Math.round(clamp(num(body.gridCount, 20), 2, 200));
    const investmentAmount = clamp(num(body.investmentAmount, 0), 0, 1e9);
    if (!(investmentAmount > 0)) throw new Error('Investment amount must be greater than 0.');
    {
        const tpOn = body.takeProfitEnabled === true && num(body.takeProfitPrice, 0) > 0;
        const slOn = body.stopLossEnabled === true && num(body.stopLossPrice, 0) > 0;
        const tp = num(body.takeProfitPrice, 0); const sl = num(body.stopLossPrice, 0);
        // Short grids make money when price falls, so their whole-grid exits mirror the
        // long/neutral layout: take profit BELOW the range, stop loss ABOVE it.
        if (direction === 'short') {
            if (tpOn && !(tp > 0 && tp < lowerPrice)) throw new Error('For a short grid, take profit must be below the lower price.');
            if (slOn && !(sl > upperPrice)) throw new Error('For a short grid, stop loss must be above the upper price.');
            if (tpOn && slOn && sl <= tp) throw new Error('Stop loss must be above take profit.');
        } else {
            if (tpOn && !(tp > upperPrice)) throw new Error('Take profit price must be higher than the upper price.');
            if (slOn && !(sl > 0 && sl < lowerPrice)) throw new Error('Stop loss price must be lower than the lower price.');
            if (tpOn && slOn && tp <= sl) throw new Error('Take profit must be above stop loss.');
        }
    }
    const tpEnabled = body.takeProfitEnabled === true && num(body.takeProfitPrice, 0) > 0;
    const slEnabled = body.stopLossEnabled === true && num(body.stopLossPrice, 0) > 0;
    const cfg = {
        name: String(body.name || '').trim().slice(0, 80) || `${rawSymbol} Grid`,
        venue, exchangeAccount, symbol: rawSymbol, direction,
        upperPrice, lowerPrice, gridCount, investmentAmount, gridMode,
        leverage: Math.round(clamp(num(body.leverage, 1), 1, 125)),
        trailingUp: body.trailingUp === true, trailingDown: body.trailingDown === true,
        // Whole-grid exits (used by the OANDA forex grid setup; off by default for legacy tickets)
        takeProfitEnabled: tpEnabled, takeProfitPrice: num(body.takeProfitPrice, 0),
        stopLossEnabled: slEnabled, stopLossPrice: num(body.stopLossPrice, 0),
        autoCloseEnabled: body.autoCloseEnabled === true, autoCloseHours: clamp(num(body.autoCloseHours, 24), 1, 8760),
        autoTopUpFees: false,
        feeRate: clamp(num(body.feeRate, 0), 0, 0.05),
        behaviorOnTp: BEHAVIORS.has(body.behaviorOnTp) ? body.behaviorOnTp : 'convert_quote',
        behaviorOnSl: BEHAVIORS.has(body.behaviorOnSl) ? body.behaviorOnSl : 'convert_quote',
        behaviorOnAutoClose: BEHAVIORS.has(body.behaviorOnAutoClose) ? body.behaviorOnAutoClose : 'convert_quote',
        fundingMode: 'quote',
    };
    if (venue === 'binance' && !/^[A-Z0-9]+(USDT|USDC)$/.test(rawSymbol)) throw new Error(`"${rawSymbol}" is not a Binance futures symbol (expected e.g. BTCUSDT). Forex symbols like EUR_USD belong on the OANDA venue.`);
    if (venue === 'oanda' && !/^[A-Z]{3}_[A-Z]{3}$/.test(rawSymbol)) throw new Error('OANDA symbols look like EUR_USD.');
    if (venue === 'oanda' && !/_USD$/.test(rawSymbol)) throw new Error('OANDA grid bots support USD-quoted pairs like EUR_USD, GBP_USD or XAU_USD.');
    if (cfg.direction === 'short' && venue === 'binance' && cfg.leverage < 1) throw new Error('Short grids need leverage ≥ 1.');
    return cfg;
}

// Fill default TP/SL (2.5% of price beyond the range) and tick-round the bounds.
async function applySpotDefaults(cfg, { skipPriceRangeCheck = false } = {}) {
    let price = 0; let tickSize = 0;
    try { price = await backtest.spotPrice(cfg.symbol); } catch (_) {}
    try { tickSize = num((await binanceApi.getExchangeFilters(cfg.symbol, false, 'spot')).tickSize, 0); }
    catch (e) { if (/not found/i.test(e.message)) throw new Error(`Binance spot symbol ${cfg.symbol} not found.`); } // GRID-50
    if (price > 0) {
        if (!skipPriceRangeCheck && !(price > cfg.lowerPrice && price < cfg.upperPrice)) { // GRID-48: edits save regardless of price; start validates
            throw new Error(`Current ${cfg.symbol} price ${price} is outside the grid range ${cfg.lowerPrice}–${cfg.upperPrice}. Widen the range so it covers the market.`);
        }
        const d = spotGrid.defaultTakeProfitStopLoss({ lowerPrice: cfg.lowerPrice, upperPrice: cfg.upperPrice, price, tickSize });
        if (cfg.takeProfitEnabled && !(cfg.takeProfitPrice > 0)) cfg.takeProfitPrice = d.takeProfitPrice;
        if (cfg.stopLossEnabled && !(cfg.stopLossPrice > 0)) cfg.stopLossPrice = d.stopLossPrice;
    } else {
        if (cfg.takeProfitEnabled && !(cfg.takeProfitPrice > 0)) cfg.takeProfitPrice = Number((cfg.upperPrice * 1.03).toPrecision(10));
        if (cfg.stopLossEnabled && !(cfg.stopLossPrice > 0)) cfg.stopLossPrice = Number((cfg.lowerPrice * 0.97).toPrecision(10));
    }
    if (cfg.takeProfitEnabled && !(cfg.takeProfitPrice > cfg.upperPrice)) throw new Error('Take profit price must be higher than the upper price.');
    if (cfg.stopLossEnabled && !(cfg.stopLossPrice > 0 && cfg.stopLossPrice < cfg.lowerPrice)) throw new Error('Stop loss price must be lower than the lower price.');
    if (tickSize > 0) {
        const r = (v) => Number((Math.round(v / tickSize) * tickSize).toFixed(10));
        cfg.lowerPrice = r(cfg.lowerPrice); cfg.upperPrice = r(cfg.upperPrice);
        if (cfg.takeProfitPrice > 0) cfg.takeProfitPrice = r(cfg.takeProfitPrice);
        if (cfg.stopLossPrice > 0) cfg.stopLossPrice = r(cfg.stopLossPrice);
    }
    return cfg;
}

// ── Spot market helpers (chart, defaults, picks, presets, backtest) ──────────
router.get('/spot/context', async (req, res) => {
    try {
        const symbol = String(req.query.symbol || 'SOLUSDT').toUpperCase();
        if (!SPOT_SYMBOL_RE.test(symbol)) return res.status(400).json({ ok: false, error: 'Choose a valid spot pair.' });
        let price = 0; let filters = { tickSize: 0.01, stepSize: 0.001, minNotional: 5, minQty: 0.001 };
        try { price = await backtest.spotPrice(symbol); } catch (_) {}
        try { filters = await binanceApi.getExchangeFilters(symbol, false, 'spot'); } catch (_) {}
        let liveConnected = false; let demoAvailable = false; let balances = null;
        try {
            const ta = await require('./demo_routes').resolveTradingAccounts(req.session.userId, 'crypto');
            liveConnected = !!ta.connections?.binance; demoAvailable = !!ta.connections?.demo;
            if (liveConnected) {
                try { const broker = await brokerLib.getSpotBroker(req.session.userId, 'binance:mainnet'); balances = await broker.getSpotBalances(symbol); } catch (_) { balances = null; }
            } else if (demoAvailable) {
                try { const broker = await brokerLib.getSpotBroker(req.session.userId, 'demo:paper'); balances = await broker.getSpotBalances(symbol); } catch (_) { balances = null; }
            }
        } catch (_) { liveConnected = false; demoAvailable = false; }
        // Account selection rule: a connected live Binance account wins and is the
        // only selectable account; otherwise an existing Scanr Demo account is used.
        const activeKind = liveConnected ? 'live' : demoAvailable ? 'demo' : 'none';
        const activeAccount = activeKind === 'live' ? 'binance:mainnet' : activeKind === 'demo' ? 'demo:paper' : '';
        res.json({ ok: true, symbol, price, filters, connected: liveConnected, liveConnected, demoAvailable, activeKind, activeAccount, balances, account: activeKind === 'demo' ? 'Scanr Demo' : 'Binance Spot' });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/spot/klines', async (req, res) => {
    try {
        const symbol = String(req.query.symbol || '').toUpperCase();
        const interval = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].includes(String(req.query.interval)) ? String(req.query.interval) : '1h';
        const limit = Math.round(clamp(num(req.query.limit, 120), 10, 1000));
        const rows = await backtest.fetchSpotKlines(symbol, interval, limit);
        res.json({ ok: true, symbol, interval, candles: rows.map((r) => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/spot/picks', async (req, res) => {
    try { res.json(await backtest.picks(String(req.query.risk || 'medium'))); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/spot/presets', async (req, res) => {
    try {
        const feeRate = clamp(num(req.query.feeRate, 0.001), 0, 0.05);
        res.json(await backtest.presetsFor(String(req.query.symbol || ''), num(req.query.days, 14), feeRate));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/spot/backtest', async (req, res) => {
    try { res.json(await backtest.backtest(req.body || {})); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ── Forex market helpers (OANDA setup: context, picks, presets, backtest) ────
router.get('/forex/context', async (req, res) => {
    try {
        const symbol = forexGrid.normalizeSymbol(req.query.symbol || 'EUR_USD');
        const specs = await forexGrid.specsFor(symbol);
        let price = 0; let source = '';
        try {
            const tk = await require('./forexData').getTicker(symbol);
            price = num(tk?.price, 0);
            if (price > 0) source = 'yahoo';
        } catch (_) { price = 0; }
        if (!(price > 0)) {
            // Ticker hiccup → fall back to the latest 15m candle close so build/backtest still works.
            try {
                const rows = await require('./forexData').getCandles(symbol, '15m', { limit: 3 });
                const last = rows[rows.length - 1];
                if (last && num(last.close, 0) > 0) { price = num(last.close); source = 'yahoo-candles'; }
            } catch (_) { price = 0; }
        }
        const feeRate = forexGrid.feeRateFor(price || 1, specs);
        const filters = {
            tickSize: specs.tickSize, lotSize: specs.lotSize, stepSize: specs.lotSize, minQty: specs.minQty, minNotional: 0,
            pipSize: specs.pipSize, spreadPips: specs.spreadPips, precision: specs.precision, feeRate,
        };
        let connected = false; let demoAvailable = false; let balances = null;
        try {
            const ta = await require('./demo_routes').resolveTradingAccounts(req.session.userId, 'forex');
            connected = !!ta.connections?.oanda;
            demoAvailable = !!ta.connections?.demo;
            if (connected) {
                try {
                    const store = await OandaStore.findOne({ userId: req.session.userId }).lean();
                    if (store) {
                        const s = await require('./oanda').getAccountSummary(store);
                        balances = {
                            balance: num(s.balance), marginAvailable: num(s.marginAvailable), equity: num(s.equity),
                            currency: s.currency || 'USD',
                        };
                    }
                } catch (_) { balances = null; }
            } else if (demoAvailable) {
                // Paper forex wallet on Scanr Demo (virtual USD, whole-unit orders, half-spread costs).
                try {
                    const acc = await DemoAccount.findOne({ userId: req.session.userId }).lean();
                    const w = acc?.forexWallet;
                    const bal = Number(w?.quote);
                    let used = 0;
                    if (w) {
                        for (const key of Object.keys(w.positions || {})) { const p = w.positions[key]; if (p) used += Math.abs(Number(p.qty) || 0) * (Number(p.avgPrice) || 0); }
                        for (const o of w.orders || []) { if (o && o.status === 'NEW' && !o.reduceOnly) used += (Number(o.qty) || 0) * (Number(o.price) || 0); }
                    }
                    const balance = Number.isFinite(bal) ? bal : 10000;
                    balances = { balance, marginAvailable: Math.max(0, balance - used), equity: balance, currency: 'USD' };
                } catch (_) { balances = null; }
            }
        } catch (_) { connected = false; demoAvailable = false; }
        // Same account rule as crypto: a connected live OANDA account wins; otherwise
        // the existing Scanr Demo account is used for paper forex trading.
        const activeKind = connected ? 'live' : demoAvailable ? 'demo' : 'none';
        const activeAccount = connected ? 'oanda:live' : demoAvailable ? 'demo:paper' : '';
        res.json({
            ok: true, venue: 'oanda', symbol, displaySymbol: specs.displaySymbol, price, source,
            filters, connected, liveConnected: connected, demoAvailable, activeKind, activeAccount, balances, currency: 'USD',
            account: connected ? 'OANDA Live' : demoAvailable ? 'Scanr Demo' : 'OANDA', spreadPips: specs.spreadPips,
        });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/forex/picks', async (req, res) => {
    try { res.json(await forexGrid.picks(String(req.query.risk || 'medium'))); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/forex/presets', async (req, res) => {
    try { res.json(await forexGrid.presetsFor(String(req.query.symbol || ''), num(req.query.days, 14))); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/forex/backtest', async (req, res) => {
    try { res.json(await forexGrid.backtest(req.body || {})); }
    catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Round an OANDA grid config to the instrument tick before it is stored.
async function applyForexDefaults(cfg) {
    if (cfg.venue !== 'oanda') return cfg;
    // GRID-50: reject instruments the registry does not know instead of
    // inventing tick/pip/lot specs for them.
    const known = await require('./instruments').getInstrument(cfg.symbol).catch(() => null);
    if (!known) throw new Error(`OANDA instrument ${cfg.symbol} is not recognised. Choose a USD-quoted pair like EUR_USD, GBP_USD or XAU_USD.`);
    const specs = await forexGrid.specsFor(cfg.symbol);
    const tk = specs.tickSize;
    const r = (v) => {
        if (!(tk > 0)) return Number(Number(v).toPrecision(10));
        const d = Math.max(0, Math.min(10, Math.ceil(-Math.log10(tk) - 1e-9)));
        return Number((Math.round(v / tk) * tk).toFixed(d));
    };
    cfg.lowerPrice = r(cfg.lowerPrice); cfg.upperPrice = r(cfg.upperPrice);
    if (!(cfg.lowerPrice > 0) || !(cfg.upperPrice > cfg.lowerPrice)) throw new Error('Grid range is invalid: lower price must be positive and below upper price.');
    if (cfg.direction === 'short') {
        if (cfg.takeProfitEnabled) {
            cfg.takeProfitPrice = r(num(cfg.takeProfitPrice, 0));
            if (!(cfg.takeProfitPrice > 0 && cfg.takeProfitPrice < cfg.lowerPrice)) throw new Error('For a short grid, take profit must be below the lower price.');
        } else cfg.takeProfitPrice = 0;
        if (cfg.stopLossEnabled) {
            cfg.stopLossPrice = r(num(cfg.stopLossPrice, 0));
            if (!(cfg.stopLossPrice > cfg.upperPrice)) throw new Error('For a short grid, stop loss must be above the upper price.');
        } else cfg.stopLossPrice = 0;
        if (cfg.takeProfitEnabled && cfg.stopLossEnabled && cfg.stopLossPrice <= cfg.takeProfitPrice) throw new Error('Stop loss must be above take profit.');
    } else {
        if (cfg.takeProfitEnabled) {
            cfg.takeProfitPrice = r(num(cfg.takeProfitPrice, 0));
            if (!(cfg.takeProfitPrice > cfg.upperPrice)) throw new Error('Take profit price must be higher than the upper price.');
        } else cfg.takeProfitPrice = 0;
        if (cfg.stopLossEnabled) {
            cfg.stopLossPrice = r(num(cfg.stopLossPrice, 0));
            if (!(cfg.stopLossPrice > 0 && cfg.stopLossPrice < cfg.lowerPrice)) throw new Error('Stop loss price must be lower than the lower price.');
        } else cfg.stopLossPrice = 0;
        if (cfg.takeProfitEnabled && cfg.stopLossEnabled && cfg.takeProfitPrice <= cfg.stopLossPrice) throw new Error('Take profit must be above stop loss.');
    }
    cfg.autoCloseHours = clamp(num(cfg.autoCloseHours, 24), 1, 8760);
    cfg.feeRate = forexGrid.feeRateFor(cfg.upperPrice, specs);
    return cfg;
}

// ── legacy helpers ───────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
    try {
        const bots = await GridBot.find({ userId: req.session.userId }).sort({ createdAt: -1 }).lean();
        const ids = bots.map((b) => String(b._id));
        const fills = ids.length ? await GridFill.find({ userId: req.session.userId, gridBotId: { $in: ids } }).sort({ filledAt: -1 }).limit(100).lean() : [];
        res.json({ ok: true, bots, recentFills: fills });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/preview', async (req, res) => {
    try {
        const cfg = parseConfig(req.body);
        const price = num(req.body.currentPrice, 0) || (cfg.lowerPrice + cfg.upperPrice) / 2;
        if (cfg.spotGrid) {
            const filters = { tickSize: num(req.body.tickSize, 0), minNotional: num(req.body.minNotional, 5) };
            return res.json({ ok: true, preview: spotGrid.previewSpotGrid(cfg, price, filters) });
        }
        res.json({ ok: true, preview: gridBot.previewGrid(cfg, price) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/suggest-range', async (req, res) => {
    try {
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{5,20}$/.test(symbol)) return res.status(400).json({ ok: false, error: 'Enter a Binance symbol like BTCUSDT.' });
        const days = Math.round(clamp(num(req.body?.days, 30), 7, 90));
        const rows = await binanceApi.publicRequest({ path: '/fapi/v1/klines', params: { symbol, interval: '1d', limit: days } });
        if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ ok: false, error: `No candles returned for ${symbol}.` });
        let low = Infinity; let high = -Infinity; let last = 0;
        for (const r of rows) { low = Math.min(low, Number(r[3])); high = Math.max(high, Number(r[4])); last = Number(r[4]); }
        const pad = (high - low) * 0.04;
        const lowerPrice = Math.max(1e-9, low - pad); const upperPrice = high + pad;
        res.json({ ok: true, symbol, days, low: Number(low.toPrecision(10)), high: Number(high.toPrecision(10)), last, lowerPrice: Number(lowerPrice.toPrecision(10)), upperPrice: Number(upperPrice.toPrecision(10)) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ── create ───────────────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
    const isSpot = req.body?.spotGrid === true || req.body?.spotGrid === 'true';
    if (!(await requireProAccess(req, res, 'Grid Bot'))) return;
    let cfg;
    try { cfg = parseConfig(req.body); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    // GRID-52: create idempotency — one key per deploy intent; a retry
    // replays the original bot instead of deploying a second live grid.
    let idem = null;
    try {
        const key = idempotency.normalizeKey(req.body?.idempotencyKey || req.headers['idempotency-key']);
        if (key) {
            const claim = await idempotency.claim({ userId: req.session.userId, key, scope: 'grid-create', payload: cfg });
            if (!claim.claimed) {
                const botId = claim.record?.result?.botId;
                const bot = botId ? await GridBot.findOne({ _id: botId, userId: req.session.userId }).lean() : null;
                if (bot) return res.json({ ok: true, bot, duplicate: true });
                return res.status(409).json({ ok: false, error: 'This deploy is already in progress or its outcome is unknown. Check your bots before deploying again.' });
            }
            idem = claim.record;
        }
    } catch (e) { return res.status(e.statusCode || 400).json({ ok: false, error: e.message }); }
    const idemDone = async (botId) => { if (idem) await idempotency.complete({ record: idem, result: { botId: String(botId) } }).catch(() => {}); };
    const idemFail = async (e) => { if (idem) await idempotency.fail({ record: idem, error: e }).catch(() => {}); };
    if (isSpot) {
        try { cfg = await applySpotDefaults(cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        let bot = null;
        try {
            await spotGrid.assertNoConflict(req.session.userId, cfg.symbol, cfg.exchangeAccount);
            bot = await GridBot.create({ userId: req.session.userId, ...cfg, status: 'stopped' });
            const result = await spotGrid.startBot(req.session.userId, bot._id);
            await idemDone(bot._id);
            return res.json({ ok: true, ...result });
        } catch (e) {
            if (bot) {
                // If rollback could not cancel/sell everything, the engine keeps the bot
                // in `error` state with the live order IDs — never delete that record.
                const fresh = await GridBot.findById(bot._id).lean().catch(() => null);
                if (fresh && fresh.status === 'error') { await idemDone(bot._id); return res.status(400).json({ ok: false, error: e.message, bot: fresh }); }
                await GridLevel.deleteMany({ gridBotId: String(bot._id) }).catch(() => {});
                await GridBot.deleteOne({ _id: bot._id }).catch(() => {});
            }
            await idemFail(e);
            return res.status(400).json({ ok: false, error: e.message });
        }
    }
    if (cfg.venue === 'oanda') {
        try { cfg = await applyForexDefaults(cfg); }
        catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    }
    // Never silently trade paper money when live was chosen. A live request without
    // a connected live account fails with a clear message; Scanr Demo is an explicit choice.
    if ((cfg.venue === 'oanda' && cfg.exchangeAccount === 'oanda:live') || (cfg.venue === 'binance' && cfg.exchangeAccount === 'binance:mainnet')) {
        const liveAccount = cfg.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet';
        const liveStore = await strategyBot.getExecutionStore(req.session.userId, cfg.venue, liveAccount).catch(() => null);
        if (!liveStore || liveStore.demo) {
            return res.status(400).json({ ok: false, error: `Connect ${cfg.venue === 'oanda' ? 'OANDA Live' : 'Binance'} in Settings → Integrations, or choose Scanr Demo (paper) as the account to paper-trade this bot.` });
        }
    }
    let bot = null;
    try {
        bot = await GridBot.create({ userId: req.session.userId, ...cfg, status: 'stopped' });
        const result = await gridBot.startBot(req.session.userId, bot._id);
        await idemDone(bot._id);
        res.json({ ok: true, ...result });
    } catch (e) {
        if (bot) {
            // If rollback could not cancel everything, the engine keeps the bot in `error`
            // state with the live order IDs — never delete that record.
            const fresh = await GridBot.findById(bot._id).lean().catch(() => null);
            if (fresh && fresh.status === 'error') { await idemDone(bot._id); return res.status(400).json({ ok: false, error: e.message, bot: fresh }); }
            await GridLevel.deleteMany({ gridBotId: String(bot._id) }).catch(() => {});
            await GridBot.deleteOne({ _id: bot._id }).catch(() => {});
        }
        await idemFail(e);
        res.status(400).json({ ok: false, error: e.message });
    }
});

router.put('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'Grid Bot'))) return;
    try {
        const existing = await GridBot.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!existing) return notFound(res);
        if (existing.status !== 'stopped') return res.status(400).json({ ok: false, error: 'Stop the bot before changing its settings.' });
        // GRID-48: identity/range/investment edits while kept inventory
        // exists would orphan it on restart. Label/TP/SL/behaviour edits
        // remain allowed; price-in-range is validated at start, not save.
        const heldLevels = await GridLevel.find({ gridBotId: String(existing._id) }).lean();
        const heldQty = heldLevels.reduce((s, l) => s + num(l.lotQty, 0), 0);
        const hasInventory = heldQty > 0 || Math.abs(num(existing.inventoryQty, 0)) > 0 || num(existing.reservedBaseQty, 0) > 0;
        const guardInventoryEdit = (cfg) => {
            if (!hasInventory) return null;
            const identityChanged = cfg.symbol !== existing.symbol || cfg.venue !== existing.venue
                || cfg.exchangeAccount !== existing.exchangeAccount || !!cfg.spotGrid !== !!existing.spotGrid
                || cfg.direction !== (existing.direction === 'neutral' ? 'long' : existing.direction);
            const rangeChanged = num(cfg.lowerPrice) !== num(existing.lowerPrice) || num(cfg.upperPrice) !== num(existing.upperPrice)
                || num(cfg.investmentAmount) !== num(existing.investmentAmount) || num(cfg.gridCount) !== num(existing.gridCount);
            if (identityChanged || rangeChanged) return `This bot still holds kept inventory (${heldQty || Math.abs(num(existing.inventoryQty, 0))} ${existing.symbol}). Close it first — changing symbol/venue/account/range/investment now would orphan it on restart. Name, TP/SL and behaviour edits are allowed.`;
            return null;
        };
        if (existing.spotGrid) {
            let cfg;
            try {
                const merged = { ...existing, ...req.body, spotGrid: true };
                // Edits coming from the Settings tab always carry explicit prices; an emptied price falls back to the default.
                cfg = parseSpotConfig(merged);
                const blocked = guardInventoryEdit(cfg);
                if (blocked) return res.status(400).json({ ok: false, error: blocked });
                cfg = await applySpotDefaults(cfg, { skipPriceRangeCheck: true });
                await spotGrid.assertNoConflict(req.session.userId, cfg.symbol, cfg.exchangeAccount, existing._id);
            } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
            await GridBot.updateOne({ _id: existing._id }, { $set: cfg });
            return res.json({ ok: true, bot: await GridBot.findById(existing._id).lean() });
        }
        let cfg;
        try { cfg = parseConfig({ ...existing, ...req.body }); if (cfg.venue === 'oanda') cfg = await applyForexDefaults(cfg); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        const blockedClassic = guardInventoryEdit(cfg);
        if (blockedClassic) return res.status(400).json({ ok: false, error: blockedClassic });
        await GridBot.updateOne({ _id: existing._id }, { $set: cfg });
        res.json({ ok: true, bot: await GridBot.findById(existing._id).lean() });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

async function findOwned(req, res) {
    const bot = await GridBot.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
    if (!bot) { notFound(res); return null; }
    return bot;
}

router.post('/:id/start', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'Grid Bot'))) return;
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        res.json(bot.spotGrid ? await spotGrid.startBot(req.session.userId, req.params.id) : await gridBot.startBot(req.session.userId, req.params.id));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
// Kill switches (pause / stop / close-all / delete) are never licence-gated.
router.post('/:id/pause', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        res.json(bot.spotGrid ? await spotGrid.pauseBot(req.session.userId, req.params.id) : await gridBot.pauseBot(req.session.userId, req.params.id));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/resume', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    if (!(await requireProAccess(req, res, 'Grid Bot'))) return;
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        res.json(bot.spotGrid ? await spotGrid.resumeBot(req.session.userId, req.params.id) : await gridBot.resumeBot(req.session.userId, req.params.id));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/stop', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        if (bot.spotGrid) return res.json(await spotGrid.stopBot(req.session.userId, req.params.id, { closePosition: req.body?.closePosition === true }));
        res.json(await gridBot.stopBot(req.session.userId, req.params.id, { closePosition: req.body?.closePosition === true }));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post('/:id/close-all', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        if (bot.spotGrid) return res.json(await spotGrid.stopBot(req.session.userId, req.params.id, { closePosition: true }));
        res.json(await gridBot.closeAllNow(req.session.userId, req.params.id));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
router.delete('/:id', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const bot = await findOwned(req, res); if (!bot) return;
        res.json(bot.spotGrid ? await spotGrid.deleteBot(req.session.userId, req.params.id) : await gridBot.deleteBot(req.session.userId, req.params.id));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/:id/levels', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const bot = await GridBot.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!bot) return notFound(res);
        const levels = await GridLevel.find({ gridBotId: String(bot._id) }).sort({ levelIndex: 1 }).lean();
        res.json({ ok: true, levels });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/:id/fills', async (req, res) => {
    if (!isObjectId(req.params.id)) return notFound(res);
    try {
        const limit = Math.max(1, Math.min(500, parseInt(req.query.limit, 10) || 200));
        const bot = await GridBot.findOne({ _id: req.params.id, userId: req.session.userId }).select('entryFills').lean();
        const fills = await GridFill.find({ userId: req.session.userId, gridBotId: req.params.id }).sort({ filledAt: -1 }).limit(limit).lean();
        // entryFills = buy entries (initial market buy + filled grid buys) for the green entry arrows.
        res.json({ ok: true, fills, entries: Array.isArray(bot?.entryFills) ? bot.entryFills : [] });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get('/logs', async (req, res) => {
    try {
        const filter = { userId: req.session.userId, botType: 'grid' };
        if (req.query.botId && isObjectId(req.query.botId)) filter.botId = String(req.query.botId);
        const limit = Math.max(1, Math.min(500, parseInt(req.query.limit, 100) || 100));
        const logs = await BotLog.find(filter).sort({ timestamp: -1 }).limit(limit).lean();
        logs.reverse();
        res.json({ ok: true, logs });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
module.exports.parseConfig = parseConfig;
module.exports.parseSpotConfig = parseSpotConfig;
