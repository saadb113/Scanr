'use strict';

const express = require('express');
const router = express.Router();
const { Strategy, StrategyBacktest } = require('./models');
const engine = require('./strategyBacktest');

const VALID_TFS = new Set(Object.keys(engine.TF_MS));

function clampNumber(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function cleanSymbol(value) {
    let symbol = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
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

        const symbol = cleanSymbol(req.body.symbol || (strategy.coins || [])[0] || 'BTCUSDT');
        if (!symbol || symbol.length < 5) {
            return res.status(400).json({ ok: false, error: 'Choose a valid symbol.' });
        }

        const timeframe = String(req.body.timeframe || strategy.timeframe || '15m').toLowerCase();
        if (!VALID_TFS.has(timeframe)) {
            return res.status(400).json({ ok: false, error: 'Unsupported timeframe.' });
        }

        const from = new Date(req.body.from);
        const to = new Date(req.body.to);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
            return res.status(400).json({ ok: false, error: 'Choose a valid date range.' });
        }

        const config = {
            symbol,
            timeframe,
            from: from.toISOString(),
            to: to.toISOString(),
            startBalance: clampNumber(req.body.startBalance, 10000, 100, 10000000),
            riskPct: clampNumber(req.body.riskPct, 1, 0.01, 100),
            feeRate: clampNumber(req.body.feeRate, 0.0005, 0, 0.02),
            slippageRate: clampNumber(req.body.slippageRate, 0.0002, 0, 0.02),
            maxTradesPerDay: clampNumber(req.body.maxTradesPerDay, strategy.maxTradesPerDay || 3, 1, 100),
            dailyDrawdownLimit: clampNumber(req.body.dailyDrawdownLimit, strategy.dailyDrawdownLimit ?? 50, 0, 1000000),
            bothPolicy: ['worst', 'best', 'nearest'].includes(req.body.bothPolicy) ? req.body.bothPolicy : 'worst',
        };

        const strategySnapshot = JSON.parse(JSON.stringify({
            blocks: strategy.blocks,
            timeframe: strategy.timeframe,
            extraTimeframes: strategy.extraTimeframes,
            coins: strategy.coins,
            maxTradesPerDay: strategy.maxTradesPerDay,
            dailyDrawdownLimit: strategy.dailyDrawdownLimit,
            tradingHoursFrom: strategy.tradingHoursFrom,
            tradingHoursTo: strategy.tradingHoursTo,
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
