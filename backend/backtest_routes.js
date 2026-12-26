'use strict';

const express   = require('express');
const router    = express.Router();
const { BacktestSession } = require('./models');
const instruments = require('./instruments');

// Timeframes a replay session may use. Crypto uses Binance USDT-M intervals;
// forex uses the subset OANDA supports.
const TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];
const FX_TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];
const DEFAULT_TIMEFRAME = '15m';
const SESSION_STATUSES = ['active', 'finished'];
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isValidId = (value) => OBJECT_ID.test(String(value || ''));
// A closed-trade note is a free-text label, not a journal — keep it bounded
// so one request cannot grow a session document without limit.
const MAX_NOTE_LENGTH = 2000;

// GET /api/backtest — list this user's sessions (most recently updated first)
router.get('/', async (req, res) => {
    try {
        const list = await BacktestSession.find({ userId: req.session.userId })
            .sort({ updatedAt: -1 })
            .limit(100)
            .select('symbol name timeframe startDate startBalance currentEquity status cursorIndex cursorTime createdAt updatedAt trades assetClass venue')
            .lean();
        // Trim trades down to a count + pnl sum for the list view — the full
        // trade log is only needed once a session is actually opened (GET /:id).
        // A cumulative equity series is derived for the card sparkline.
        const sessions = list.map((s) => {
            const trades = s.trades || [];
            const totalPnl = trades.reduce((sum, t) => sum + (t.pnl || 0), 0);
            let running = s.startBalance || 0;
            const equityCurve = [running];
            trades.forEach((t) => { running += t.pnl || 0; equityCurve.push(running); });
            return {
                ...s,
                trades: undefined,
                tradeCount: trades.length,
                winCount: trades.filter((t) => (t.pnl || 0) > 0).length,
                totalPnl,
                equityCurve: equityCurve.slice(-40),
            };
        });
        res.json({ ok: true, sessions });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/backtest — create a new session
router.post('/', async (req, res) => {
    try {
        const { symbol: rawSymbol, name, timeframe, startDate, startBalance, assetClass: rawClass } = req.body || {};
        if (!rawSymbol || !startDate) {
            return res.status(400).json({ ok: false, error: 'symbol and startDate are required' });
        }
        const start = new Date(startDate);
        if (Number.isNaN(start.getTime())) {
            return res.status(400).json({ ok: false, error: 'Choose a valid start date.' });
        }
        const assetClass = rawClass === 'forex' ? 'forex' : 'crypto';
        let symbol;
        if (assetClass === 'forex') {
            symbol = instruments.normalizeForexSymbol(rawSymbol);
            if (!symbol) return res.status(400).json({ ok: false, error: 'Enter a valid forex pair such as EUR_USD.' });
        } else {
            symbol = String(rawSymbol).trim().toUpperCase();
            // Only plain ticker characters: the symbol is echoed in the replay
            // header and used to build Binance candle URLs.
            if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
                return res.status(400).json({ ok: false, error: 'Enter a valid symbol such as BTCUSDT.' });
            }
        }
        let balance = 10000;
        if (startBalance !== undefined && startBalance !== null && startBalance !== '') {
            balance = Number(startBalance);
            if (!Number.isFinite(balance) || balance < 100 || balance > 1e9) {
                return res.status(400).json({ ok: false, error: 'Starting virtual balance must be between 100 and 1,000,000,000.' });
            }
        }
        // Timeframe is optional at creation — a session can start with no
        // timeframe chosen and switch freely inside the replay screen. All
        // that's stored is the initial one (also updated when the user
        // switches), purely so the session list and resume show something.
        const validTfs = assetClass === 'forex' ? FX_TIMEFRAMES : TIMEFRAMES;
        const tf = validTfs.includes(timeframe) ? timeframe : DEFAULT_TIMEFRAME;
        const session = await BacktestSession.create({
            userId:        req.session.userId,
            name:          String(name || '').trim().slice(0, 60),
            symbol,
            timeframe:     tf,
            startDate:     start,
            startBalance:  balance,
            currentEquity: balance,
            assetClass,
            venue:         assetClass === 'forex' ? 'oanda' : 'binance',
            status:        'active',
            trades:        [],
        });
        res.json({ ok: true, session });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/backtest/:id — load one session (full trade log included)
router.get('/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Not found' });
        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true, session });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/backtest/:id — update session-level fields (status / equity / replay cursor / timeframe)
router.put('/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Not found' });
        const allowed = ['currentEquity', 'status', 'cursorIndex', 'cursorTime', 'viewFrom', 'viewTo', 'timeframe', 'name', 'openPosition', 'openPositions'];
        const set = {};
        allowed.forEach((k) => { if (req.body[k] !== undefined) set[k] = req.body[k]; });
        if (set.timeframe !== undefined) {
            const sessionClass = (await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId }).select('assetClass').lean())?.assetClass === 'forex' ? 'forex' : 'crypto';
            const valid = sessionClass === 'forex' ? FX_TIMEFRAMES : TIMEFRAMES;
            if (!valid.includes(set.timeframe)) delete set.timeframe;
        }
        if (set.status !== undefined && !SESSION_STATUSES.includes(set.status)) delete set.status;
        if (set.name !== undefined) {
            const clean = String(set.name).trim().slice(0, 60);
            if (clean) set.name = clean;
            else delete set.name;
        }
        ['currentEquity', 'cursorIndex', 'cursorTime', 'viewFrom', 'viewTo'].forEach((key) => {
            if (set[key] === undefined) return;
            if (set[key] === null) {
                if (key === 'viewFrom' || key === 'viewTo') set[key] = null;
                else delete set[key];
                return;
            }
            const value = Number(set[key]);
            // Never hand Mongoose a non-numeric value: it used to throw a cast
            // error (500), and a bad enum status could be stored and poison
            // every later save on the session.
            const min = key === 'cursorIndex' || key === 'cursorTime' ? 0 : -Infinity;
            if (Number.isFinite(value) && value >= min) set[key] = value;
            else delete set[key];
        });
        const finiteOrNull = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
        const sanitizePosition = (p) => {
            if (!p || typeof p !== 'object') return null;
            const entryPrice = Number(p.entryPrice);
            const entryTime = Number(p.entryTime);
            const size = Number(p.size);
            if (!['long', 'short'].includes(p.direction) || !Number.isFinite(entryPrice) || !Number.isFinite(entryTime) || !Number.isFinite(size) || size <= 0) {
                return null;
            }
            return {
                positionId: p.positionId ? String(p.positionId).slice(0, 64) : null,
                direction: p.direction,
                entryPrice,
                entryTime,
                size,
                sl: finiteOrNull(p.sl),
                tp: finiteOrNull(p.tp),
                initialRisk: finiteOrNull(p.initialRisk),
            };
        };
        if (set.openPosition !== undefined) {
            if (set.openPosition === null) set.openPosition = null;
            else {
                const position = sanitizePosition(set.openPosition);
                if (position) set.openPosition = position;
                else delete set.openPosition;
            }
        }
        if (set.openPositions !== undefined) {
            if (!Array.isArray(set.openPositions)) delete set.openPositions;
            else set.openPositions = set.openPositions.slice(0, 50).map(sanitizePosition).filter(Boolean);
        }
        if (!Object.keys(set).length) return res.status(400).json({ ok: false, error: 'Nothing to update.' });
        const session = await BacktestSession.findOneAndUpdate(
            { _id: req.params.id, userId: req.session.userId },
            { $set: set },
            { new: true }
        );
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true, session });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// DELETE /api/backtest/:id — delete a session
router.delete('/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Not found' });
        const result = await BacktestSession.deleteOne({ _id: req.params.id, userId: req.session.userId });
        if (!result.deletedCount) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/backtest/:id/trades — append a closed simulated trade to the journal.
// Trades are only persisted once closed (the open position itself lives purely in
// frontend replay state — see Backtest.jsx) so this also nudges currentEquity by
// the trade's realized pnl.
router.post('/:id/trades', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Not found' });
        const { direction, entryPrice, entryTime, exitPrice, exitTime, size, sl, tp, pnl, rMultiple, closeReason, notes } = req.body || {};
        const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
        const dir = String(direction || '').toLowerCase();
        if (!['long', 'short'].includes(dir)) {
            return res.status(400).json({ ok: false, error: 'direction must be long or short' });
        }
        const entryPriceN = num(entryPrice), entryTimeN = num(entryTime), exitPriceN = num(exitPrice), exitTimeN = num(exitTime), sizeN = num(size);
        if (![entryPriceN, entryTimeN, exitPriceN, exitTimeN, sizeN].every(Number.isFinite)) {
            return res.status(400).json({ ok: false, error: 'entryPrice, entryTime, exitPrice, exitTime and size must be numbers' });
        }
        if (entryPriceN < 0 || exitPriceN < 0 || entryTimeN < 0 || exitTimeN < 0 || sizeN <= 0) {
            return res.status(400).json({ ok: false, error: 'Prices and times cannot be negative, and size must be above zero.' });
        }
        if (pnl !== undefined && pnl !== null && !Number.isFinite(num(pnl))) {
            return res.status(400).json({ ok: false, error: 'pnl must be a number.' });
        }
        const finiteOrNull = (v) => (Number.isFinite(num(v)) ? num(v) : null);
        const reason = ['manual', 'sl', 'tp'].includes(String(closeReason || '').toLowerCase()) ? String(closeReason).toLowerCase() : 'manual';
        const tradePnl = Number.isFinite(num(pnl)) ? num(pnl) : 0;

        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });

        session.trades.push({
            direction: dir, entryPrice: entryPriceN, entryTime: entryTimeN, exitPrice: exitPriceN, exitTime: exitTimeN, size: sizeN,
            sl: finiteOrNull(sl), tp: finiteOrNull(tp), pnl: tradePnl, rMultiple: finiteOrNull(rMultiple),
            closeReason: reason, notes: String(notes ?? '').slice(0, MAX_NOTE_LENGTH),
        });
        session.currentEquity = (session.currentEquity || session.startBalance) + tradePnl;
        await session.save();
        const trade = session.trades[session.trades.length - 1];
        res.json({ ok: true, session, trade });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/backtest/:id/trades/:tradeId — edit a trade's free-text notes
router.put('/:id/trades/:tradeId', async (req, res) => {
    try {
        if (!isValidId(req.params.id) || !isValidId(req.params.tradeId)) {
            return res.status(404).json({ ok: false, error: 'Trade not found' });
        }
        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
        const trade = session.trades.id(req.params.tradeId);
        if (!trade) return res.status(404).json({ ok: false, error: 'Trade not found' });
        if (req.body?.notes !== undefined) trade.notes = String(req.body.notes ?? '').slice(0, MAX_NOTE_LENGTH);
        await session.save();
        res.json({ ok: true, trade });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
