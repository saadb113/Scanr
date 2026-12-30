'use strict';

// Per-user chart preferences for the Scanr chart module: indicator selection,
// last timeframe and drawing style. Drawings themselves live in /api/drawings.

const express = require('express');
const { ChartPrefs } = require('./models');

const router = express.Router();

const HEX_RE = /^#[0-9a-f]{3,8}$/i;
const TF_RE = /^(1m|5m|15m|30m|1h|4h|1d)$/;
const CHART_TYPES = new Set([
    'ohlc', 'candle_solid', 'candle_up_stroke', 'line', 'line_markers', 'step_line',
    'area', 'hlc_area', 'baseline', 'column', 'high_low', 'heikin_ashi',
]);

function cleanPrefs(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    if (Array.isArray(src.indicators)) {
        const seen = new Set();
        out.indicators = [];
        for (const item of src.indicators.slice(0, 40)) {
            const id = String(item || '').trim().slice(0, 48);
            if (!id || seen.has(id) || !/^[a-zA-Z0-9_:.-]+$/.test(id)) continue;
            seen.add(id);
            out.indicators.push(id);
        }
    }
    if (typeof src.timeframe === 'string' && TF_RE.test(src.timeframe)) out.timeframe = src.timeframe;
    if (typeof src.drawColor === 'string' && HEX_RE.test(src.drawColor)) out.drawColor = src.drawColor;
    if (Number.isFinite(Number(src.drawWidth))) out.drawWidth = Math.max(1, Math.min(4, Math.round(Number(src.drawWidth))));
    if (typeof src.drawingsVisible === 'boolean') out.drawingsVisible = src.drawingsVisible;
    if (typeof src.drawingsLocked === 'boolean') out.drawingsLocked = src.drawingsLocked;
    if (Number.isFinite(Number(src.historyCandles))) out.historyCandles = Math.max(300, Math.min(20000, Math.round(Number(src.historyCandles))));
    if (typeof src.chartType === 'string' && CHART_TYPES.has(src.chartType)) out.chartType = src.chartType;
    const TF_LABELS = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d']);
    if (Array.isArray(src.tfFavorites)) {
        const seenTf = new Set();
        out.tfFavorites = [];
        for (const item of src.tfFavorites.slice(0, 12)) {
            const id = String(item || '');
            if (TF_LABELS.has(id) && !seenTf.has(id)) { seenTf.add(id); out.tfFavorites.push(id); }
        }
    }
    if (Array.isArray(src.chartFavorites)) {
        const seenTypes = new Set();
        out.chartFavorites = [];
        for (const item of src.chartFavorites.slice(0, 16)) {
            const id = String(item || '');
            if (CHART_TYPES.has(id) && !seenTypes.has(id)) { seenTypes.add(id); out.chartFavorites.push(id); }
        }
    }
    return out;
}

router.get('/prefs', async (req, res) => {
    try {
        const doc = await ChartPrefs.findOne({ userId: req.appUserId }).lean();
        res.json({ ok: true, prefs: doc?.prefs || {} });
    } catch (e) { res.status(500).json({ error: 'Could not load chart preferences.' }); }
});

router.put('/prefs', async (req, res) => {
    try {
        const prefs = cleanPrefs(req.body?.prefs);
        await ChartPrefs.findOneAndUpdate(
            { userId: req.appUserId },
            { $set: { prefs } },
            { upsert: true, new: true }
        );
        res.json({ ok: true, prefs });
    } catch (e) { res.status(500).json({ error: 'Could not save chart preferences.' }); }
});

module.exports = router;
