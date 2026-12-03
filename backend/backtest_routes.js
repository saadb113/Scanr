'use strict';

const express   = require('express');
const router    = express.Router();
const { BacktestSession } = require('./models');

// Timeframes a session may replay on. Kept in sync with the frontend's
// TIMEFRAMES list (Backtest.jsx) — Binance USDT-M futures intervals.
const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
const DEFAULT_TIMEFRAME = '15m';

// GET /api/backtest — list this user's sessions (most recently updated first)
router.get('/', async (req, res) => {
    try {
        const list = await BacktestSession.find({ userId: req.session.userId })
            .sort({ updatedAt: -1 })
            .limit(100)
            .select('symbol name timeframe startDate startBalance currentEquity status cursorIndex cursorTime createdAt updatedAt trades')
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
        const { symbol, name, timeframe, startDate, startBalance } = req.body;
        if (!symbol || !startDate) {
            return res.status(400).json({ ok: false, error: 'symbol and startDate are required' });
        }
        const balance = Number(startBalance) > 0 ? Number(startBalance) : 10000;
        // Timeframe is optional at creation — a session can start with no
        // timeframe chosen and switch freely inside the replay screen. All
        // that's stored is the initial one (also updated when the user
        // switches), purely so the session list and resume show something.
        const tf = TIMEFRAMES.includes(timeframe) ? timeframe : DEFAULT_TIMEFRAME;
        const session = await BacktestSession.create({
            userId:        req.session.userId,
            name:          String(name || '').trim().slice(0, 60),
            symbol:        String(symbol).toUpperCase(),
            timeframe:     tf,
            startDate:     new Date(startDate),
            startBalance:  balance,
            currentEquity: balance,
            status:        'active',
            trades:        [],
        });
        res.json({ ok: true, session });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/backtest/:id — load one session (full trade log included)
router.get('/:id', async (req, res) => {
    try {
        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true, session });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// PUT /api/backtest/:id — update session-level fields (status / equity / replay cursor / timeframe)
router.put('/:id', async (req, res) => {
    try {
        const allowed = ['currentEquity', 'status', 'cursorIndex', 'cursorTime', 'viewFrom', 'viewTo', 'timeframe', 'name', 'openPosition', 'openPositions'];
        const set = {};
        allowed.forEach((k) => { if (req.body[k] !== undefined) set[k] = req.body[k]; });
        if (set.timeframe !== undefined && !TIMEFRAMES.includes(set.timeframe)) delete set.timeframe;
        if (set.name !== undefined) set.name = String(set.name).trim().slice(0, 60);
        ['viewFrom', 'viewTo'].forEach((key) => {
            if (set[key] === undefined || set[key] === null) return;
            const value = Number(set[key]);
            if (Number.isFinite(value)) set[key] = value;
            else delete set[key];
        });
        const sanitizePosition = (p) => {
            if (!p || typeof p !== 'object') return null;
            const entryPrice = Number(p.entryPrice);
            const entryTime = Number(p.entryTime);
            const size = Number(p.size);
            if (!['long', 'short'].includes(p.direction) || !Number.isFinite(entryPrice) || !Number.isFinite(entryTime) || !Number.isFinite(size) || size <= 0) {
                return null;
            }
            return {
                positionId: p.positionId ? String(p.positionId) : null,
                direction: p.direction,
                entryPrice,
                entryTime,
                size,
                sl: p.sl == null ? null : Number(p.sl),
                tp: p.tp == null ? null : Number(p.tp),
                initialRisk: p.initialRisk == null ? null : Number(p.initialRisk),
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
            else set.openPositions = set.openPositions.map(sanitizePosition).filter(Boolean);
        }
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
        const { direction, entryPrice, entryTime, exitPrice, exitTime, size, sl, tp, pnl, rMultiple, closeReason, notes } = req.body;
        if (!direction || entryPrice == null || entryTime == null || exitPrice == null || exitTime == null || size == null) {
            return res.status(400).json({ ok: false, error: 'direction, entryPrice, entryTime, exitPrice, exitTime and size are required' });
        }
        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });

        const tradePnl = Number(pnl) || 0;
        session.trades.push({
            direction, entryPrice, entryTime, exitPrice, exitTime, size,
            sl: sl ?? null, tp: tp ?? null, pnl: tradePnl, rMultiple: rMultiple ?? null,
            closeReason: closeReason || 'manual', notes: notes || '',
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
        const session = await BacktestSession.findOne({ _id: req.params.id, userId: req.session.userId });
        if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
        const trade = session.trades.id(req.params.tradeId);
        if (!trade) return res.status(404).json({ ok: false, error: 'Trade not found' });
        if (req.body.notes !== undefined) trade.notes = String(req.body.notes);
        await session.save();
        res.json({ ok: true, trade });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
