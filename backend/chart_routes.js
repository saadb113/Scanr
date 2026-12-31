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
    if (Number.isFinite(Number(src.prefsUpdatedAt)) && Number(src.prefsUpdatedAt) > 0) out.prefsUpdatedAt = Math.floor(Number(src.prefsUpdatedAt));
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
    if (src.indicatorSettings && typeof src.indicatorSettings === 'object' && !Array.isArray(src.indicatorSettings)) {
        const clean = {};
        for (const [id, v] of Object.entries(src.indicatorSettings).slice(0, 120)) {
            if (!/^[a-zA-Z0-9_.-]{1,48}$/.test(id) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
            const entry = {};
            for (const section of ['inputs', 'visibility']) {
                if (!v[section] || typeof v[section] !== 'object' || Array.isArray(v[section])) continue;
                entry[section] = {};
                for (const [k, val] of Object.entries(v[section]).slice(0, 24)) {
                    if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(k)) continue;
                    if (typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) entry[section][k] = val;
                    else if (typeof val === 'string' && val.length <= 40) entry[section][k] = val;
                }
            }
            if (v.style && typeof v.style === 'object' && !Array.isArray(v.style)) {
                entry.style = {};
                for (const [k, sv] of Object.entries(v.style).slice(0, 24)) {
                    if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(k) || !sv || typeof sv !== 'object') continue;
                    const st = {};
                    if (typeof sv.color === 'string' && HEX_RE.test(sv.color)) st.color = sv.color;
                    if (Number.isFinite(Number(sv.width))) st.width = Math.max(1, Math.min(4, Math.round(Number(sv.width))));
                    if (['solid', 'dashed', 'dotted'].includes(sv.style)) st.style = sv.style;
                    if (typeof sv.visible === 'boolean') st.visible = sv.visible;
                    if (Object.keys(st).length) entry.style[k] = st;
                }
            }
            if (Object.keys(entry).length) clean[id] = entry;
        }
        out.indicatorSettings = clean;
    }
    if (Array.isArray(src.hiddenIndicators)) {
        out.hiddenIndicators = [...new Set(src.hiddenIndicators.map((v) => String(v || '').slice(0, 60)).filter((v) => /^[a-zA-Z0-9_:.-]+$/.test(v)))].slice(0, 80);
    }
    if (src.paneHeights && typeof src.paneHeights === 'object' && !Array.isArray(src.paneHeights)) {
        const clean = {};
        for (const [id, v] of Object.entries(src.paneHeights).slice(0, 40)) {
            const share = Number(v);
            if (!/^[a-zA-Z0-9_:.-]{1,60}$/.test(id) || !Number.isFinite(share)) continue;
            clean[id] = Math.round(Math.max(0.05, Math.min(0.6, share)) * 10000) / 10000;
        }
        out.paneHeights = clean;
    }
    if (Array.isArray(src.indicatorFavorites)) {
        out.indicatorFavorites = [...new Set(src.indicatorFavorites.map((v) => String(v || '').slice(0, 60)).filter((v) => /^[a-zA-Z0-9_:.-]+$/.test(v)))].slice(0, 100);
    }
    // Whitelist parity with the frontend prefs payload (was silently
    // dropping chartSettings/magnet/stay/favourites/emoji/recent/groups,
    // so they never survived a server round-trip).
    if (['off', 'weak', 'strong'].includes(src.magnetMode)) out.magnetMode = src.magnetMode;
    if (typeof src.stayInDrawing === 'boolean') out.stayInDrawing = src.stayInDrawing;
    if (typeof src.favBarVisible === 'boolean') out.favBarVisible = src.favBarVisible;
    if (typeof src.drawColorMigrated === 'boolean') out.drawColorMigrated = src.drawColorMigrated;
    if (Array.isArray(src.toolFavorites)) {
        out.toolFavorites = [...new Set(src.toolFavorites.map((v) => String(v || '').slice(0, 48))
            .filter((v) => /^[a-zA-Z0-9_:.-]+$/.test(v)))].slice(0, 24);
    }
    if (typeof src.emojiGlyph === 'string' && src.emojiGlyph.length <= 16) out.emojiGlyph = src.emojiGlyph;
    if (Array.isArray(src.recentEmojis)) {
        out.recentEmojis = src.recentEmojis.filter((v) => typeof v === 'string' && v.length <= 16).slice(0, 16);
    }
    if (Array.isArray(src.recentColors)) {
        out.recentColors = [...new Set(src.recentColors.filter((v) => typeof v === 'string' && HEX_RE.test(v)))].slice(0, 10);
    }
    if (Array.isArray(src.drawingGroups)) {
        out.drawingGroups = src.drawingGroups.slice(0, 24)
            .filter((g) => g && typeof g === 'object' && /^[a-zA-Z0-9_:.-]{1,48}$/.test(String(g.id || '')))
            .map((g) => ({ id: String(g.id), name: String(g.name || 'Group').slice(0, 48) }));
    }
    if (src.chartSettings && typeof src.chartSettings === 'object' && !Array.isArray(src.chartSettings)) {
        const cs = {};
        for (const [k, v] of Object.entries(src.chartSettings).slice(0, 80)) {
            if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(k)) continue;
            if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) cs[k] = v;
            else if (typeof v === 'string' && v.length <= 64 && /^[#a-zA-Z0-9 _/.:+-]+$/.test(v)) cs[k] = v;
        }
        out.chartSettings = cs;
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
module.exports.cleanPrefs = cleanPrefs;
