'use strict';

const express = require('express');
const { OandaStore, Instrument } = require('./models');
const oanda = require('./oanda');
const notifications = require('./notifications');
const instruments = require('./instruments');
const credentials = require('./utils/credentials');
const terminalInput = require('./utils/terminalInput');
const { publicOandaStatus, decryptOandaDoc, credsFromStoreDoc, getOandaStore } = require('./utils/oandaStore');
const { getMarketDataProvider } = require('./marketData');
const forexData = require('./forexData');
const { roundUnits, marginRateFor, selfQuoteToAccountRate, lotsToUnits } = require('./utils/forexMath');
const idempotency = require('./utils/idempotency');

const router = express.Router();

function connectedStore(req, res) {
    return getOandaStore(req.session.userId).then((store) => {
        if (!store) {
            res.status(400).json({ ok: false, error: 'OANDA is not connected. Add your live OANDA account in Settings → Integrations.' });
            return null;
        }
        return store;
    });
}

// OANDA Practice was removed; live OANDA is the only OANDA environment (use
// the Scanr demo account for risk-free trading).
function assertTradingAllowed(store) {
    if (!store?.connected) throw new Error('OANDA is not connected. Add your live OANDA account in Settings → Integrations.');
}

function cleanAccountId(value) {
    return String(value || '').trim().replace(/\s+/g, '');
}

// Tiny read cache for hot OANDA account endpoints (kept conservative; the
// frontend polls positions/orders every 8-10 seconds).
const readCache = new Map();
async function cached(key, ttlMs, loader) {
    const hit = readCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = await loader();
    readCache.set(key, { at: Date.now(), value });
    if (readCache.size > 1000) {
        const cutoff = Date.now() - 10 * 60 * 1000;
        for (const [k, v] of readCache) if (v.at < cutoff) readCache.delete(k);
    }
    return value;
}

// ── Connection store ────────────────────────────────────────────────────
router.get('/oanda-store', async (req, res) => {
    try {
        const doc = await OandaStore.findOne({ userId: req.session.userId }).lean();
        res.json(publicOandaStatus(doc));
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.delete('/oanda-store', async (req, res) => {
    try {
        await OandaStore.deleteOne({ userId: req.session.userId });
        readCache.clear();
        res.json({ ok: true, oanda: publicOandaStatus(null) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/settings/oanda/save', async (req, res) => {
    try {
        const body = req.body || {};
        if (body.disconnect === true) {
            await OandaStore.deleteOne({ userId: req.session.userId });
            readCache.clear();
            return res.json({ ok: true, oanda: publicOandaStatus(null) });
        }
        const accountId = cleanAccountId(body.accountId);
        // OANDA Practice was removed: connections are always live accounts.
        const practice = false;
        if (body.confirmLive !== true) {
            return res.status(400).json({ ok: false, error: 'Tick the Live confirmation before connecting a live OANDA account.' });
        }
        if (!/^[0-9A-Za-z-]{6,40}$/.test(accountId)) {
            return res.status(400).json({ ok: false, error: 'Enter a valid OANDA account ID (for example 101-004-1234567-001).' });
        }
        let doc = await OandaStore.findOne({ userId: req.session.userId });
        const incomingToken = String(body.apiToken || '').trim();
        if (incomingToken) {
            if (incomingToken.length < 12) return res.status(400).json({ ok: false, error: 'That does not look like a valid OANDA API token.' });
            if (!doc) doc = new OandaStore({ userId: req.session.userId });
            doc.accountId = accountId;
            doc.apiToken = credentials.encrypt(incomingToken, credentials.aadFor(req.session.userId, 'oanda', 'apiToken'));
            doc.practice = practice;
            doc.connected = true;
            doc.lastTestOk = null;
            doc.lastTestMessage = '';
        } else if (doc) {
            doc.accountId = accountId;
            doc.practice = practice;
        } else {
            return res.status(400).json({ ok: false, error: 'Enter your OANDA account ID and API token first.' });
        }
        await doc.save();
        readCache.clear();
        res.json({ ok: true, oanda: publicOandaStatus(doc) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/settings/oanda/test', async (req, res) => {
    try {
        const body = req.body || {};
        const saved = await OandaStore.findOne({ userId: req.session.userId });
        const accountId = cleanAccountId(body.accountId) || saved?.accountId || '';
        const incomingToken = String(body.apiToken || '').trim();
        const apiToken = incomingToken || (saved ? credentials.decrypt(saved.apiToken, credentials.aadFor(req.session.userId, 'oanda', 'apiToken')) : '');
        const practice = false;
        if (!accountId || !apiToken) return res.json({ ok: false, error: 'Enter your OANDA account ID and API token first.' });
        const store = { accountId, apiToken, practice };
        const result = await oanda.testConnection(store);
        if (result.ok) {
            try { await oanda.syncInstruments(store); } catch (_) { /* connection still valid; sync can retry */ }
            if (saved) {
                saved.currency = result.account?.currency || saved.currency || 'USD';
                saved.lastBalance = Number(result.account?.balance) || 0;
                saved.lastEquity = Number(result.account?.equity) || 0;
            }
        }
        if (saved) {
            saved.lastTestedAt = new Date();
            saved.lastTestOk = Boolean(result.ok);
            saved.lastTestMessage = result.ok ? (result.message || '') : (result.error || 'Connection failed');
            await saved.save().catch(() => {});
        }
        res.json({ ok: Boolean(result.ok), ...result, error: result.ok ? undefined : result.error });
    } catch (e) { res.json({ ok: false, error: e.message }); }
});

router.post('/oanda/instruments/sync', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        const result = await oanda.syncInstruments(store);
        res.json({ ok: true, ...result });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ── Instrument registry + market data (forex/crypto) ────────────────────
router.get('/instruments', async (req, res) => {
    try {
        const assetClass = String(req.query.assetClass || '').toLowerCase();
        const list = await instruments.listInstruments(assetClass === 'forex' || assetClass === 'crypto' ? assetClass : '');
        res.json({ ok: true, instruments: list });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Market data is free and never requires an OANDA connection; OANDA is only
// used for trading (orders, positions, account, history).
router.get('/market/tickers', async (req, res) => {
    try {
        const symbols = String(req.query.symbols || '').split(',').map((s) => instruments.normalizeForexSymbol(s)).filter(Boolean).slice(0, 80);
        if (!symbols.length) return res.json({ ok: true, tickers: [] });
        const rows = await forexData.getTickers(symbols, { allowStale: true }); // display path: stale rows flagged stale/asOf (SCAN-16)
        res.json({ ok: true, tickers: rows.map((r) => ({ ...r, instrument: r.symbol })), source: 'yahoo' });
    } catch (e) { res.status(502).json({ ok: false, error: e.message || 'Forex market data is unavailable right now.' }); }
});

router.get('/market/candles', async (req, res) => {
    try {
        const rawSymbol = String(req.query.symbol || '').trim();
        const timeframe = String(req.query.timeframe || '15m').trim();
        const limit = Math.min(5000, Math.max(2, Number(req.query.limit) || 200));
        const assetClass = String(req.query.assetClass || '').toLowerCase() === 'crypto' || String(req.query.assetClass || '').toLowerCase() === 'forex'
            ? String(req.query.assetClass).toLowerCase()
            : (rawSymbol.includes('_') ? 'forex' : 'crypto');
        let provider;
        let symbol;
        if (assetClass === 'forex') {
            symbol = instruments.normalizeForexSymbol(rawSymbol);
            if (!symbol) return res.status(400).json({ ok: false, error: 'Enter a valid forex pair such as EUR_USD.' });
            provider = getMarketDataProvider({ venue: 'forex' });
        } else {
            symbol = rawSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
            provider = getMarketDataProvider({ venue: 'binance' });
        }
        const fromMs = req.query.from ? new Date(req.query.from).getTime() : null;
        const toMs = req.query.to ? new Date(req.query.to).getTime() : Date.now();
        let rangeMeta = null;
        const candles = fromMs && Number.isFinite(fromMs)
            ? await provider.getCandlesRange(symbol, timeframe, fromMs, toMs, { maxBars: limit > 200 ? limit : 20000, onMeta: (m) => { rangeMeta = m; } })
            : await provider.getCandles(symbol, timeframe, { limit });
        // SCAN-16: freshness/provenance is explicit in the response meta.
        const lastCandle = candles[candles.length - 1] || null;
        const meta = assetClass === 'forex'
            ? {
                stale: Boolean(lastCandle?.stale),
                synthetic: Boolean(lastCandle?.synthetic),
                asOf: lastCandle?.asOf ?? lastCandle?.time ?? null,
                bucketAlignment: 'UTC',
                truncated: Boolean(rangeMeta?.truncated),
                partial: Boolean(rangeMeta?.partial),
                spreadEstimated: true,
            }
            : undefined;
        res.json({ ok: true, symbol, timeframe, assetClass, venue: provider.venue, candles, ...(meta ? { meta } : {}) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ── OANDA terminal ──────────────────────────────────────────────────────
router.get('/oanda/terminal/account', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        const account = await cached(`${req.session.userId}:account`, 3000, () => oanda.getAccountSummary(store));
        OandaStore.updateOne({ userId: req.session.userId }, { $set: { currency: account.currency, lastBalance: account.balance, lastEquity: account.equity } }).catch(() => {});
        res.json({ ok: true, account: { ...account, practice: store.practice } });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/oanda/terminal/positions', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        const positions = await cached(`${req.session.userId}:positions`, 3000, () => oanda.getPositions(store));
        res.json({ ok: true, positions, exchange: 'oanda', venue: 'live', updatedAt: Date.now() });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/oanda/terminal/orders', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        const orders = await cached(`${req.session.userId}:orders`, 3000, () => oanda.getOpenOrders(store));
        res.json({ ok: true, orders });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/oanda/terminal/history', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        const days = Math.min(180, Math.max(1, Number(req.query.days) || 90));
        const history = await cached(`${req.session.userId}:history:${days}`, 30000, () => oanda.getHistory(store, { days }));
        res.json({ ok: true, ...history });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/oanda/terminal/order', async (req, res) => {
    let claimRecord = null;
    try {
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode: 'forex', allowed: ['oanda:live'] });
        if (!acct) return undefined;
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        assertTradingAllowed(store);
        const body = req.body || {};
        const symbol = instruments.normalizeForexSymbol(body.symbol);
        if (!symbol) return res.status(400).json({ ok: false, error: 'Choose a valid OANDA instrument.' });
        const inst = await instruments.getInstrument(symbol);
        if (!inst || inst.assetClass !== 'forex') return res.status(400).json({ ok: false, error: `Unknown OANDA instrument ${symbol}.` });
        // TERM-09: strict allow-lists — an unknown side/type is rejected, never coerced.
        let side; let orderType; let sl; let tp; let idemKey;
        try {
            side = terminalInput.parseOrderSide(body.side);
            orderType = terminalInput.parseOrderType(body.orderType);
            sl = terminalInput.parseProtectionValue(body.sl, 'Stop loss');
            tp = terminalInput.parseProtectionValue(body.tp, 'Take profit');
            idemKey = idempotency.normalizeKey(body.idempotencyKey);
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        // TERM-19: lots convert via the instrument contract size (XAU=100,
        // XAG=5000, FX=100000) — never a hard-coded 100000. Units+lots must agree.
        let units = Number(body.units);
        if (Number(body.lots) > 0) {
            const fromLots = lotsToUnits(Number(body.lots), inst);
            if (fromLots == null) return res.status(400).json({ ok: false, error: `Contract size for ${symbol} is unknown; enter size in units.` });
            if (units > 0 && Math.abs(units - fromLots) > 1e-9) {
                return res.status(400).json({ ok: false, error: 'Units and lots disagree for this instrument. Send only one size.' });
            }
            units = fromLots;
        }
        if (!Number.isFinite(units) || units <= 0) return res.status(400).json({ ok: false, error: 'Enter a positive trade size in units (or lots).' });
        units = roundUnits(units, inst);
        if (!(units > 0)) return res.status(400).json({ ok: false, error: `Minimum trade size for ${symbol} is ${inst.minSize || 1} units.` });
        const price = Number(body.price) || 0;
        if (orderType === 'Limit' && !(price > 0)) return res.status(400).json({ ok: false, error: 'Limit price is required.' });
        // TERM-07/11: market orders need a fresh executable quote — for the
        // priceBound and for SL/TP side validation. If it cannot be read the
        // order is rejected, never sent unbounded/unvalidated.
        let quote = null;
        let priceBound = null;
        let referencePrice = price || null;
        if (orderType !== 'Limit') {
            const rows = await oanda.getPricing(store, [symbol]).catch(() => null);
            quote = (rows || []).find((r) => r.symbol === symbol) || (rows || [])[0] || null;
            const executable = side === 'Buy' ? Number(quote?.ask) : Number(quote?.bid);
            if (!(executable > 0)) {
                return res.status(400).json({ ok: false, error: 'No current OANDA price is available, so the order was not sent. Retry when pricing is live.' });
            }
            referencePrice = executable;
            const maxSlippagePips = body.maxSlippagePips === undefined ? 10 : Number(body.maxSlippagePips);
            if (!Number.isFinite(maxSlippagePips) || maxSlippagePips < 0 || maxSlippagePips > 1000) {
                return res.status(400).json({ ok: false, error: 'maxSlippagePips must be between 0 and 1000.' });
            }
            const pip = Number(inst.pipSize) > 0 ? Number(inst.pipSize) : 0.0001;
            priceBound = side === 'Buy' ? executable + maxSlippagePips * pip : executable - maxSlippagePips * pip;
            if (!(priceBound > 0)) return res.status(400).json({ ok: false, error: 'Computed price bound is invalid; order not sent.' });
        }
        if (sl > 0 || tp > 0) {
            // Round first, then validate side + minimum distance (TERM-11).
            try {
                oanda._internal.validateProtectionSide({
                    side,
                    sl: sl > 0 ? Number(oanda.formatPrice(sl, inst, symbol)) : 0,
                    tp: tp > 0 ? Number(oanda.formatPrice(tp, inst, symbol)) : 0,
                    reference: referencePrice,
                    tickSize: Number(inst.tickSize) > 0 ? Number(inst.tickSize) : 10 ** -(Number(inst.displayPrecision) || 5),
                });
            } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        }
        // TERM-07: claim the idempotency key before any venue call. A duplicate
        // replays the original result; an unknown outcome is a 409, not a re-place.
        if (idemKey) {
            const claim = await idempotency.claim({
                userId: req.appUserId || req.session.userId, key: idemKey, scope: 'oanda-terminal-order',
                payload: { symbol, side, orderType, units, price, sl, tp },
            });
            if (!claim.claimed) {
                const outcome = idempotency.duplicateOutcome(claim.record);
                if (outcome.kind === 'result') return res.json({ ...outcome.result, duplicate: true });
                return res.status(outcome.statusCode).json({ ok: false, error: outcome.message, unknownOutcome: Boolean(outcome.unknownOutcome) });
            }
            claimRecord = claim.record;
        }
        let result;
        try {
            result = await oanda.placeOrder(store, {
                symbol, side, type: orderType, units, price: price || null, sl: sl || null, tp: tp || null,
                instrument: inst, clientOrderId: idemKey || '', priceBound, referencePrice,
            });
        } catch (e) {
            if (claimRecord) {
                const unknown = /timed out|timeout|network|fetch failed|ECONN|socket/i.test(String(e?.message || e));
                await idempotency.fail({ record: claimRecord, error: e, unknown }).catch(() => {});
                claimRecord = null;
            }
            throw e;
        }
        readCache.delete(`${req.session.userId}:positions`);
        readCache.delete(`${req.session.userId}:orders`);
        readCache.delete(`${req.session.userId}:account`);
        // TERM-08/49: report the venue outcome verbatim. A fill whose on-fill
        // protection was rejected is an explicit partial failure, not success.
        const protectionFailed = Boolean(result?.protectionFailed);
        const responseBody = {
            ok: !protectionFailed, order: result, symbol, side, orderType, sl: sl || null, tp: tp || null,
            ...(protectionFailed ? { error: 'Order filled but OANDA rejected the stop-loss/take-profit. The position is UNPROTECTED — set SL/TP now.' } : {}),
        };
        if (claimRecord) await idempotency.complete({ record: claimRecord, result: responseBody }).catch(() => {});
        try {
            const uid = String(req.appUserId || req.session.userId || '');
            const filled = result?.filled === true || result?.status === 'FILLED' || protectionFailed;
            const bits = [
                orderType,
                `${result?.units ?? units} units`,
                result?.price ? `price ${Number(result.price).toLocaleString('en-US', { maximumFractionDigits: 6 })}` : '',
                'OANDA Live',
                sl ? `SL ${sl}` : '',
                tp ? `TP ${tp}` : '',
                protectionFailed ? 'SL/TP REJECTED — unprotected' : '',
            ].filter(Boolean).join(' · ');
            notifications.notifyTrade(uid, {
                title: `${filled ? 'Order filled' : 'Order placed'}: ${side === 'Sell' ? 'Sell' : 'Buy'} ${notifications.displaySymbol(symbol)}`,
                body: bits,
                link: `/terminal?symbol=${encodeURIComponent(symbol)}`,
                data: { symbol, side, orderType, units: result?.units ?? units, price: result?.price || 0, sl: sl || 0, tp: tp || 0, market: 'forex' },
            }).catch(() => {});
        } catch (_) { /* never block the order response */ }
        // SYS-18: receipt so any order-summary notification is server-verified.
        await require('./utils/orderReceipts').recordOrderReceipt(req.appUserId || req.session.userId, {
            orderId: result?.orderId, symbol, side: side === 'Sell' ? 'Sell' : 'Buy', orderType: orderType === 'LIMIT' ? 'Limit' : 'Market',
            qty: result?.units ?? units, price: result?.price || 0, sl: sl || 0, tp: tp || 0, leverage: 1, market: 'forex',
        }).catch(() => {});
        res.json(responseBody);
    } catch (e) { res.status(e.statusCode || 400).json({ ok: false, error: e.message }); }
});

router.post('/oanda/terminal/close', async (req, res) => {
    try {
        // Stale-tab guard: close only while OANDA Live is still the active
        // forex account the client saw (same binding as order/protection).
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode: 'forex', allowed: ['oanda:live'] });
        if (!acct) return undefined;
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        assertTradingAllowed(store);
        const symbol = instruments.normalizeForexSymbol(req.body?.symbol);
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const units = req.body?.units === undefined || req.body?.units === 'ALL' || req.body?.units === '' ? 'ALL' : Number(req.body.units);
        if (units !== 'ALL' && (!Number.isInteger(units) || units <= 0)) return res.status(400).json({ ok: false, error: 'Units must be ALL or a positive whole number.' });
        const result = await oanda.closePosition(store, symbol, { side: req.body?.side || '', units });
        readCache.delete(`${req.session.userId}:positions`);
        readCache.delete(`${req.session.userId}:orders`);
        readCache.delete(`${req.session.userId}:account`);
        res.json({ ok: true, result, symbol });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/oanda/terminal/cancel', async (req, res) => {
    try {
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode: 'forex', allowed: ['oanda:live'] });
        if (!acct) return undefined;
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        assertTradingAllowed(store);
        const orderId = String(req.body?.orderId || '').trim();
        if (!orderId) return res.status(400).json({ ok: false, error: 'orderId is required.' });
        const result = await oanda.cancelOrder(store, orderId, { confirmProtection: req.body?.confirmProtection === true });
        readCache.delete(`${req.session.userId}:orders`);
        res.json({ ok: true, result });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/oanda/terminal/amend', async (req, res) => {
    try {
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        assertTradingAllowed(store);
        const orderId = String(req.body?.orderId || '').trim();
        if (!orderId) return res.status(400).json({ ok: false, error: 'orderId is required.' });
        const price = Number(req.body?.price) || undefined;
        const units = Number(req.body?.units) || undefined;
        const result = await oanda.amendOrder(store, orderId, { price, units });
        readCache.delete(`${req.session.userId}:orders`);
        res.json({ ok: true, result });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/oanda/terminal/protection', async (req, res) => {
    try {
        // DASH-01: must target the active live OANDA account (demo edits go to the demo route).
        const acct = await require('./utils/accountGuard').verifyProtectionAccount(req, res, { mode: 'forex', allowed: ['oanda:live'] });
        if (!acct) return undefined;
        const store = await connectedStore(req, res);
        if (!store) return undefined;
        assertTradingAllowed(store);
        const symbol = instruments.normalizeForexSymbol(req.body?.symbol);
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        // TERM-12/13 + DASH-06: blank = keep the stored leg, null/clearSl|clearTp = remove only
        // that leg, invalid values = 400 before any OANDA call (never coerced to 0/delete).
        let parsed;
        try { parsed = require('./utils/protectionInput').parseProtectionBody(req.body || {}); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        const sl = parsed.sl.mode === 'keep' ? undefined : parsed.sl.value; // 0 = explicit clear
        const tp = parsed.tp.mode === 'keep' ? undefined : parsed.tp.value;
        const result = await oanda.setProtection(store, symbol, {
            sl, tp, side: req.body?.side || '',
        });
        readCache.delete(`${req.session.userId}:positions`);
        res.json({ ok: true, ...result });
    } catch (e) {
        // TERM-14: on a partial protection failure the response lists which trades changed,
        // which one failed, and the restore outcome for the changed trades.
        const body = { ok: false, error: e.message };
        if (e.partialResult) body.partialResult = e.partialResult;
        res.status(400).json(body);
    }
});

module.exports = router;
module.exports.connectedStore = connectedStore;
module.exports.assertTradingAllowed = assertTradingAllowed;
module.exports._internal = { cleanAccountId, readCache };
