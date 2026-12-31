'use strict';

const express = require('express');
const router = express.Router();
const { Strategy, StrategyBacktest } = require('./models');
const engine = require('./strategyBacktest');
const instruments = require('./instruments');
const forexData = require('./forexData');
const { getOandaStore } = require('./utils/oandaStore');

const VALID_TFS = new Set(Object.keys(engine.TF_MS));
const FX_VALID_TFS = new Set(['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w']);
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isValidId = (value) => OBJECT_ID.test(String(value || ''));

function clampNumber(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function cleanSymbol(value, assetClass = 'crypto') {
    if (assetClass === 'forex') return instruments.normalizeForexSymbol(value);
    let symbol = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (symbol.length > 20) return '';
    if (symbol && !symbol.endsWith('USDT') && symbol.length <= 10) symbol += 'USDT';
    return symbol;
}

function publicRun(run, job = null) {
    if (!run) return null;
    const doc = typeof run.toObject === 'function' ? run.toObject() : { ...run };
    if (job) {
        doc.progress = job.progress;
        doc.message = job.message;
        doc.status = job.cancelled ? 'error' : (doc.status === 'queued' ? 'running' : doc.status);
    }
    return doc;
}

// GET /api/backtest/strategy — history for this user (optionally one strategy)
router.get('/', async (req, res) => {
    try {
        const filter = { userId: req.session.userId };
        if (req.query.strategyId) filter.strategyId = String(req.query.strategyId);
        // No cap that hides older runs: a deleted row used to "come back" after
        // a reload because the 60-row window slid and an older run filled the gap.
        const runs = await StrategyBacktest.find(filter)
            .sort({ createdAt: -1 })
            .limit(500)
            .select('-trades -equityCurve -drawdownCurve -strategySnapshot')
            .lean();
        const list = runs.map((run) => {
            const job = engine.getJob(run._id);
            return job
                ? { ...run, progress: job.progress, message: job.message, status: job.cancelled ? 'error' : 'running' }
                : run;
        });
        res.json({ ok: true, runs: list });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// POST /api/backtest/strategy — queue an automated strategy run
router.post('/', async (req, res) => {
    try {
        const userId = req.session.userId;
        const strategyId = String(req.body.strategyId || '').trim();
        if (!strategyId) return res.status(400).json({ ok: false, error: 'Choose a saved strategy.' });
        if (!/^[a-f0-9]{24}$/i.test(strategyId)) {
            return res.status(404).json({ ok: false, error: 'Strategy not found. Pick one from the list.' });
        }

        const strategy = await Strategy.findOne({ _id: strategyId, userId }).lean();
        if (!strategy) return res.status(404).json({ ok: false, error: 'Strategy not found.' });

        const running = engine.isUserRunning(userId);
        if (running) {
            return res.status(409).json({
                ok: false,
                error: 'A strategy backtest is already running. Wait for it to finish.',
                runId: running.runId,
            });
        }

        const assetClass = (strategy.assetClass === 'forex' || strategy.venue === 'oanda' || strategy.exchange === 'oanda') ? 'forex' : 'crypto';
        const venue = assetClass === 'forex' ? 'oanda' : 'binance';
        const instrument = assetClass === 'forex' ? await instruments.getInstrument(cleanSymbol(req.body.symbol || (strategy.coins || [])[0] || 'EUR_USD', assetClass)) : null;
        const symbol = cleanSymbol(req.body.symbol || (strategy.coins || [])[0] || 'EUR_USD', assetClass);
        const minLength = assetClass === 'forex' ? 6 : 5;
        if (!symbol || symbol.length < minLength) {
            return res.status(400).json({ ok: false, symbol: undefined, error: 'Choose a valid symbol.' });
        }
        if (assetClass === 'forex' && (!instrument || instrument.assetClass !== 'forex')) {
            return res.status(400).json({ ok: false, error: `Unknown forex pair ${symbol}.` });
        }

        // OANDA is optional here: it only provides the account currency when
        // connected. Candles and prices come from the free forex data feed.
        let oandaStore = null;
        if (assetClass === 'forex') {
            oandaStore = await getOandaStore(userId).catch(() => null);
        }

        const timeframe = String(req.body.timeframe || strategy.timeframe || (assetClass === 'forex' ? '15m' : '15m')).toLowerCase();
        const validTfs = assetClass === 'forex' ? FX_VALID_TFS : VALID_TFS;
        if (!validTfs.has(timeframe)) {
            return res.status(400).json({ ok: false, error: assetClass === 'forex' ? 'Unsupported timeframe for forex. Use 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d or 1w.' : 'Unsupported timeframe.' });
        }

        const from = new Date(req.body.from);
        const to = new Date(req.body.to);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
            return res.status(400).json({ ok: false, error: 'Choose a valid date range.' });
        }

        let quoteToAccountRate = 1;
        let currentPrice = 0;
        const accountCurrency = assetClass === 'forex' ? String(oandaStore?.currency || 'USD').toUpperCase() : 'USDT';
        if (assetClass === 'forex') {
            try {
                const ticker = await forexData.getTicker(symbol);
                currentPrice = Number(ticker.price) || 0;
                const rate = await forexData.getQuoteToAccountRate(instrument, currentPrice, accountCurrency);
                quoteToAccountRate = Number(rate) > 0 ? Number(rate) : 1;
            } catch (e) {
                return res.status(400).json({ ok: false, error: `Could not load forex pricing for ${symbol}: ${e.message}` });
            }
        }

        const config = {
            symbol,
            timeframe,
            from: from.toISOString(),
            to: to.toISOString(),
            startBalance: clampNumber(req.body.startBalance, 10000, 100, 10000000),
            riskPct: clampNumber(req.body.riskPct, 1, 0.01, 100),
            feeRate: clampNumber(req.body.feeRate, assetClass === 'forex' ? 0 : 0.0005, 0, 0.02),
            slippageRate: clampNumber(req.body.slippageRate, assetClass === 'forex' ? 0 : 0.0002, 0, 0.02),
            maxTradesPerDay: clampNumber(req.body.maxTradesPerDay, strategy.maxTradesPerDay || 3, 1, 100),
            dailyDrawdownLimit: clampNumber(req.body.dailyDrawdownLimit, strategy.dailyDrawdownLimit ?? 50, 0, 1000000),
            maxDrawdownLimit: clampNumber(req.body.maxDrawdownLimit, strategy.maxDrawdownLimit ?? 0, 0, 1000000),
            bothPolicy: ['worst', 'best', 'nearest'].includes(req.body.bothPolicy) ? req.body.bothPolicy : 'worst',
            assetClass,
            venue,
            accountCurrency,
            quoteToAccountRate,
            spreadPips: assetClass === 'forex'
                ? clampNumber(req.body.spreadPips, instrument.spreadPips != null ? instrument.spreadPips : 1, 0, 1000)
                : 0,
        };

        const strategySnapshot = JSON.parse(JSON.stringify({
            blocks: strategy.blocks,
            timeframe: strategy.timeframe,
            extraTimeframes: strategy.extraTimeframes,
            coins: strategy.coins,
            maxTradesPerDay: strategy.maxTradesPerDay,
            dailyDrawdownLimit: strategy.dailyDrawdownLimit,
            maxDrawdownLimit: strategy.maxDrawdownLimit,
            tradingHoursFrom: strategy.tradingHoursFrom,
            tradingHoursTo: strategy.tradingHoursTo,
            assetClass,
            venue,
        }));

        const run = await StrategyBacktest.create({
            userId,
            strategyId,
            strategyName: strategy.name || 'Untitled Strategy',
            strategySnapshot,
            symbol,
            timeframe,
            dateFrom: from,
            dateTo: to,
            settings: config,
            status: 'running',
            progress: 0,
            message: 'Queued',
        });

        engine.startRun(String(run._id), { ...strategy, userId }, config);
        res.json({ ok: true, runId: String(run._id), run: publicRun(run) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// GET /api/backtest/strategy/:id — run status + full results
router.get('/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Backtest not found.' });
        const userId = req.session.userId;
        let run = await StrategyBacktest.findOne({ _id: req.params.id, userId }).lean();
        if (!run) return res.status(404).json({ ok: false, error: 'Backtest not found.' });

        const job = engine.getJob(req.params.id);
        if (run.status === 'running' || run.status === 'queued') {
            if (job) return res.json({ ok: true, run: publicRun(run, job) });
            const age = Date.now() - new Date(run.updatedAt).getTime();
            if (age > 120000) {
                await StrategyBacktest.updateOne({ _id: run._id }, {
                    $set: {
                        status: 'error',
                        error: 'This run was interrupted. Start a new backtest.',
                        message: 'Interrupted',
                    },
                });
                run = { ...run, status: 'error', error: 'This run was interrupted. Start a new backtest.', message: 'Interrupted' };
            }
        }
        res.json({ ok: true, run: publicRun(run, job) });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// DELETE /api/backtest/strategy/:id
router.delete('/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(404).json({ ok: false, error: 'Backtest not found.' });
        const userId = req.session.userId;
        const run = await StrategyBacktest.findOne({ _id: req.params.id, userId }).lean();
        if (!run) return res.status(404).json({ ok: false, error: 'Backtest not found.' });
        engine.cancelRun(req.params.id);
        await StrategyBacktest.deleteOne({ _id: run._id, userId });
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

module.exports = router;
