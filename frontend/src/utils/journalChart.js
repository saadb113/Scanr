// Chart screenshots for auto-journaled trades.
//
// - captureLiveTerminalChartPng() grabs the Scanr terminal chart canvases as
//   they are on screen right now (one click, no library).
// - renderChartSnapshotPng(chart) draws a standalone candlestick snapshot
//   (candles + volume + EMA 20/50 + entry/exit/SL/TP lines) on a canvas and
//   returns a PNG. It is used when the live chart cannot be captured — the
//   terminal is on the TradingView chart (an iframe we cannot read), or the
//   trade was closed by SL/TP while no terminal was open. The backend keeps
//   the candles for that and the journal page calls this to make the PNG.

import { fetchBinanceKlines, fetchBinanceSpotKlines, fetchBybitKlines } from './bybit';

export const REASON_LABEL = {
    SL: 'Stop loss',
    TP: 'Take profit',
    sl_hit: 'Stop loss',
    tp_hit: 'Take profit',
    manual: 'Manual close',
    liquidation: 'Liquidated',
    canceled: 'Canceled',
    grid: 'Grid cycle',
    unknown: 'Close reason unknown',
    other: 'Other',
};

const BYBIT_TF = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };

export function activeTerminalTimeframe() {
    try {
        const label = document.querySelector('.term-chart-tfs button.active')?.textContent?.trim();
        if (label && BYBIT_TF[label]) return label;
    } catch { /* ignore */ }
    return '5m';
}

export function venueLabel(exchange, venue) {
    if (exchange === 'binance') return venue === 'demo' ? 'Binance Demo' : 'Binance';
    if (exchange === 'bybit') return venue === 'demo' ? 'Bybit Demo' : 'Bybit';
    if (exchange === 'oanda') return venue === 'demo' ? 'OANDA Demo' : venue === 'practice' ? 'OANDA Practice' : 'OANDA';
    if (exchange === 'demo') return 'Demo';
    return exchange ? String(exchange) : '';
}

// What is on the screen in the terminal right now, as a PNG data URL. Only the
// Scanr chart (canvas based) can be read — TradingView's iframe is off limits,
// and the caller falls back to a rendered candle snapshot in that case.
export function captureLiveTerminalChartPng() {
    try {
        const el = document.querySelector('.term-chart-col');
        if (!el) return '';
        const canvases = [...el.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0);
        if (!canvases.length) return '';
        const rect = el.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) return '';
        const scale = Math.min(2, window.devicePixelRatio || 1);
        // Keep the PNG comfortably under the API's 4 MB JSON limit.
        const maxSide = 2200;
        const fit = Math.min(1, maxSide / Math.max(rect.width * scale, rect.height * scale));
        const out = document.createElement('canvas');
        out.width = Math.round(rect.width * scale * fit);
        out.height = Math.round(rect.height * scale * fit);
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#08090d';
        ctx.fillRect(0, 0, out.width, out.height);
        const k = scale * fit;
        for (const canvas of canvases) {
            const r = canvas.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            try {
                ctx.drawImage(canvas, (r.left - rect.left) * k, (r.top - rect.top) * k, r.width * k, r.height * k);
            } catch { /* skip a canvas we cannot read */ }
        }
        const url = out.toDataURL('image/png');
        return url.length > 2000 ? url : '';
    } catch {
        return '';
    }
}

function normalizeBinanceRows(rows) {
    return (Array.isArray(rows) ? rows : [])
        .map((r) => [
            Math.floor(Number(r[0]) / 1000),
            Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5]),
        ])
        .filter((c) => c[0] > 0 && c[4] > 0);
}

// Candles from the exchange's public klines, in the same compact shape the
// backend stores: [timeSec, open, high, low, close, volume].
export async function fetchSnapshotCandles({ exchange, market = 'futures', testnet = false, symbol, timeframe = '5m', limit = 160 }) {
    const sym = String(symbol || '').toUpperCase();
    if (!sym) return [];
    if (exchange === 'binance') {
        if (market === 'spot') {
            try {
                return normalizeBinanceRows(await fetchBinanceSpotKlines(sym, timeframe, limit, Boolean(testnet)));
            } catch {
                return normalizeBinanceRows(await fetchBinanceKlines(sym, timeframe, limit, Boolean(testnet)));
            }
        }
        return normalizeBinanceRows(await fetchBinanceKlines(sym, timeframe, limit, Boolean(testnet)));
    }
    if (exchange === 'bybit') {
        const rows = await fetchBybitKlines(sym, BYBIT_TF[timeframe] || '5', limit, Boolean(testnet));
        return (rows || []).map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]);
    }
    return [];
}

function fmtPrice(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    const digits = Math.abs(n) >= 1000 ? 2 : Math.abs(n) >= 1 ? 4 : 6;
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtSignedMoney(value) {
    const n = Number(value) || 0;
    return `${n > 0 ? '+' : n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDateTime(value) {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtClock(value, withDate = false) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return withDate
        ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
        : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function calcEma(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let ema = null;
    for (let i = 0; i < values.length; i += 1) {
        if (ema == null) {
            if (i >= period - 1) {
                let sum = 0;
                for (let j = i - period + 1; j <= i; j += 1) sum += values[j];
                ema = sum / period;
                out[i] = ema;
            }
        } else {
            ema = values[i] * k + ema * (1 - k);
            out[i] = ema;
        }
    }
    return out;
}

function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
}

// Draws a full chart screenshot from a chart snapshot. Returns a PNG data URL,
// or '' when there is nothing to draw.
export function renderChartSnapshotPng(chart) {
    try {
        const raw = Array.isArray(chart?.candles) ? chart.candles : [];
        const candles = raw
            .map((c) => (Array.isArray(c)
                ? { time: Number(c[0]), open: Number(c[1]), high: Number(c[2]), low: Number(c[3]), close: Number(c[4]), volume: Number(c[5]) || 0 }
                : { time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume) || 0 }))
            .filter((c) => c.time > 0 && [c.open, c.high, c.low, c.close].every(Number.isFinite));
        if (candles.length < 2) return '';

        const W = 1280;
        const H = 690;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        const font = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
        const mono = '"IBM Plex Mono", "Consolas", monospace';

        // Background
        ctx.fillStyle = '#08090d';
        ctx.fillRect(0, 0, W, H);

        const kind = chart.kind === 'exit' ? 'exit' : 'entry';
        const side = chart.side === 'SHORT' ? 'SHORT' : 'LONG';
        const isExit = kind === 'exit';
        const entryPrice = Number(chart.entryPrice) || 0;
        const exitPrice = isExit ? (Number(chart.exitPrice) || 0) : 0;
        const stopLoss = Number(chart.stopLoss) || 0;
        const takeProfit = Number(chart.takeProfit) || 0;
        const pnl = Number(chart.pnl) || 0;
        const fees = Number(chart.fees) || 0;
        const reason = REASON_LABEL[chart.reason] || chart.reason || '';
        const venue = venueLabel(chart.exchange, chart.venue);
        const tf = chart.timeframe || '5m';
        const accent = isExit ? (pnl >= 0 ? '#22c585' : '#f4495f') : '#2b7fff';

        // Header
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#e7ecf3';
        ctx.font = `700 21px ${font}`;
        ctx.textAlign = 'left';
        ctx.fillText(`${chart.symbol || ''} · ${side}`, 24, 32);
        ctx.fillStyle = '#8a94a6';
        ctx.font = `500 12px ${font}`;
        const subParts = [
            isExit ? 'Exit chart' : 'Entry chart',
            venue,
            tf,
            isExit ? fmtDateTime(chart.exitTime) : fmtDateTime(chart.entryTime),
        ].filter(Boolean);
        ctx.fillText(subParts.join('  ·  '), 24, 51);

        // Right-hand badge + P&L line
        const badgeText = isExit
            ? `EXIT  ${fmtPrice(exitPrice)}${reason ? `  ·  ${reason}` : ''}`
            : `ENTRY  ${fmtPrice(entryPrice)}`;
        ctx.font = `700 12px ${font}`;
        const badgeW = Math.max(150, ctx.measureText(badgeText).width + 28);
        const badgeX = W - 24 - badgeW;
        ctx.fillStyle = isExit ? (pnl >= 0 ? 'rgba(34,197,133,0.16)' : 'rgba(244,73,95,0.16)') : 'rgba(43, 127, 255, 0.18)';
        roundRect(ctx, badgeX, 14, badgeW, 26, 13);
        ctx.fill();
        ctx.strokeStyle = isExit ? (pnl >= 0 ? 'rgba(34,197,133,0.55)' : 'rgba(244,73,95,0.55)') : 'rgba(43, 127, 255, 0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = isExit ? (pnl >= 0 ? '#4ade80' : '#fb7185') : '#aacaff';
        ctx.textAlign = 'center';
        ctx.fillText(badgeText, badgeX + badgeW / 2, 31);
        if (isExit) {
            ctx.textAlign = 'right';
            ctx.font = `600 12px ${mono}`;
            ctx.fillStyle = accent;
            const pnlText = `${fmtSignedMoney(pnl)} net  ·  fees $${fees.toFixed(2)}`;
            ctx.fillText(pnlText, W - 24, 56);
        }

        // Plot geometry
        const padL = 22;
        const padR = 132;
        const plotTop = 76;
        const plotBottom = H - 54;
        const volH = 64;
        const priceTop = plotTop;
        const priceBottom = plotBottom - volH - 12;
        const plotLeft = padL;
        const plotRight = W - padR;
        const plotW = plotRight - plotLeft;
        const n = candles.length;

        let lo = Infinity;
        let hi = -Infinity;
        for (const c of candles) { if (c.low < lo) lo = c.low; if (c.high > hi) hi = c.high; }
        const baseRange = Math.max(hi - lo, Math.abs(hi) * 0.0005, 1e-9);
        const consider = [entryPrice, exitPrice, stopLoss, takeProfit].filter((v) => v > 0);
        for (const v of consider) {
            if (v >= lo - baseRange * 0.45 && v <= hi + baseRange * 0.45) {
                if (v < lo) lo = v;
                if (v > hi) hi = v;
            }
        }
        const pad = (hi - lo) * 0.07 || hi * 0.002;
        lo -= pad;
        hi += pad;
        const range = hi - lo;
        const yOf = (price) => priceTop + ((hi - price) / range) * (priceBottom - priceTop);
        const xOf = (index) => plotLeft + ((index + 0.5) / n) * plotW;
        const slot = plotW / n;
        const bodyW = Math.max(2, Math.min(13, slot * 0.62));

        // Price levels: entry, exit, SL, TP. Pills on the right axis are laid
        // out first so the regular price tick labels can step around them.
        const levels = [];
        if (entryPrice > 0) levels.push({ key: 'ENTRY', price: entryPrice, color: '#2b7fff', dashed: [5, 4] });
        if (exitPrice > 0) levels.push({ key: 'EXIT', price: exitPrice, color: '#f0b90b', dashed: [5, 4] });
        if (stopLoss > 0 && stopLoss >= lo && stopLoss <= hi) levels.push({ key: 'SL', price: stopLoss, color: '#f4495f', dashed: [3, 4] });
        if (takeProfit > 0 && takeProfit >= lo && takeProfit <= hi) levels.push({ key: 'TP', price: takeProfit, color: '#22c585', dashed: [3, 4] });
        const pillW = padR - 10;
        const pillH = 19;
        const pills = levels
            .map((lv) => ({ ...lv, y: yOf(lv.price) }))
            .filter((lv) => lv.y >= priceTop - 2 && lv.y <= priceBottom + 2)
            .sort((a, b) => a.y - b.y);
        for (let i = 1; i < pills.length; i += 1) {
            if (pills[i].y - pills[i - 1].y < pillH + 3) pills[i].y = pills[i - 1].y + pillH + 3;
        }
        const overflow = pills.length ? pills[pills.length - 1].y - (priceBottom + 8) : 0;
        if (overflow > 0) for (const p of pills) p.y -= overflow;
        for (const p of pills) p.y = Math.max(priceTop + pillH / 2, p.y);

        // Grid + price ticks (skip a tick whose label would sit under a pill)
        ctx.font = `500 11px ${mono}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i += 1) {
            const price = hi - (range * i) / 4;
            const y = Math.round(yOf(price)) + 0.5;
            ctx.strokeStyle = 'rgba(255,255,255,0.055)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(plotLeft, y);
            ctx.lineTo(plotRight, y);
            ctx.stroke();
            const hiddenByPill = pills.some((p) => Math.abs(p.y - y) < pillH / 2 + 8);
            if (hiddenByPill) continue;
            ctx.fillStyle = '#6f7a8d';
            ctx.fillText(fmtPrice(price), plotRight + 8, y);
        }

        // Time ticks
        const tickCount = Math.min(6, n);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const withDate = tf === '4h' || tf === '1d' || (candles[n - 1].time - candles[0].time) > 20 * 3600;
        const usedIdx = new Set();
        for (let i = 0; i < tickCount; i += 1) {
            const idx = Math.round((i * (n - 1)) / Math.max(1, tickCount - 1));
            if (usedIdx.has(idx)) continue;
            usedIdx.add(idx);
            const x = xOf(idx);
            ctx.strokeStyle = 'rgba(255,255,255,0.045)';
            ctx.beginPath();
            ctx.moveTo(Math.round(x) + 0.5, plotTop);
            ctx.lineTo(Math.round(x) + 0.5, plotBottom);
            ctx.stroke();
            ctx.fillStyle = '#6f7a8d';
            ctx.fillText(fmtClock(candles[idx].time * 1000, withDate), Math.min(Math.max(x, plotLeft + 34), plotRight - 34), plotBottom + 8);
        }

        // Volume
        let maxVol = 0;
        for (const c of candles) if (c.volume > maxVol) maxVol = c.volume;
        const volTop = priceBottom + 12;
        for (let i = 0; i < n; i += 1) {
            const c = candles[i];
            if (!(maxVol > 0) || !(c.volume > 0)) continue;
            const h = Math.max(1, (c.volume / maxVol) * (volH - 4));
            const x = xOf(i);
            ctx.fillStyle = c.close >= c.open ? 'rgba(34,197,133,0.34)' : 'rgba(244,73,95,0.34)';
            ctx.fillRect(x - bodyW / 2, volTop + (volH - h), bodyW, h);
        }

        // EMA 20 / 50
        const closes = candles.map((c) => c.close);
        const emas = [
            { values: calcEma(closes, 20), color: 'rgba(43, 127, 255, 0.9)' },
            { values: calcEma(closes, 50), color: 'rgba(43, 127, 255, 0.85)' },
        ];
        for (const { values, color } of emas) {
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            let started = false;
            for (let i = 0; i < n; i += 1) {
                if (values[i] == null) continue;
                const x = xOf(i);
                const y = yOf(values[i]);
                if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        // Candles
        for (let i = 0; i < n; i += 1) {
            const c = candles[i];
            const x = Math.round(xOf(i)) + 0.5;
            const up = c.close >= c.open;
            const color = up ? '#22c585' : '#f4495f';
            ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, yOf(c.high));
            ctx.lineTo(x, Math.min(yOf(c.open), yOf(c.close)));
            ctx.moveTo(x, Math.max(yOf(c.open), yOf(c.close)));
            ctx.lineTo(x, yOf(c.low));
            ctx.stroke();
            ctx.fillStyle = color;
            const top = Math.min(yOf(c.open), yOf(c.close));
            const h = Math.max(1.2, Math.abs(yOf(c.open) - yOf(c.close)));
            ctx.fillRect(x - bodyW / 2, top, bodyW, h);
        }

        // Level lines at their true price, then the nudged pills on the axis.
        for (const lv of levels) {
            const y = yOf(lv.price);
            if (y < priceTop - 2 || y > priceBottom + 2) continue;
            ctx.save();
            ctx.strokeStyle = lv.color;
            ctx.globalAlpha = 0.85;
            ctx.lineWidth = 1;
            ctx.setLineDash(lv.dashed);
            ctx.beginPath();
            ctx.moveTo(plotLeft, Math.round(y) + 0.5);
            ctx.lineTo(plotRight, Math.round(y) + 0.5);
            ctx.stroke();
            ctx.restore();
        }
        for (const p of pills) {
            const py = p.y;
            const px = plotRight + 6;
            ctx.fillStyle = p.color;
            roundRect(ctx, px, py - pillH / 2, pillW, pillH, 4);
            ctx.fill();
            ctx.fillStyle = '#08090d';
            ctx.font = `700 10px ${mono}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`${p.key} ${fmtPrice(p.price)}`, px + pillW / 2, py + 0.5);
        }

        // Entry / exit arrows over the matching candles.
        const firstT = candles[0].time;
        const lastT = candles[n - 1].time;
        const indexNear = (value) => {
            const t = new Date(value).getTime() / 1000;
            const tfSec = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[tf] || 300;
            if (!Number.isFinite(t) || t < firstT || t > lastT + tfSec) return -1;
            let best = 0;
            let bestD = Infinity;
            for (let i = 0; i < n; i += 1) {
                const d = Math.abs(candles[i].time - t);
                if (d < bestD) { bestD = d; best = i; }
            }
            return best;
        };
        const drawMarker = (idx, label, color, above) => {
            if (idx < 0) return;
            const c = candles[idx];
            const x = xOf(idx);
            ctx.fillStyle = color;
            ctx.font = `700 10px ${font}`;
            ctx.textAlign = 'center';
            const tagW = ctx.measureText(label).width + 12;
            if (above) {
                const y = Math.max(plotTop + 14, yOf(c.high) - 12);
                ctx.beginPath();
                ctx.moveTo(x, y + 5);
                ctx.lineTo(x - 5, y - 4);
                ctx.lineTo(x + 5, y - 4);
                ctx.closePath();
                ctx.fill();
                ctx.fillText(label, Math.min(Math.max(x, plotLeft + tagW / 2 + 2), plotRight - tagW / 2 - 2), y - 8);
            } else {
                const y = Math.min(priceBottom - 14, yOf(c.low) + 12);
                ctx.beginPath();
                ctx.moveTo(x, y - 5);
                ctx.lineTo(x - 5, y + 4);
                ctx.lineTo(x + 5, y + 4);
                ctx.closePath();
                ctx.fill();
                ctx.fillText(label, Math.min(Math.max(x, plotLeft + tagW / 2 + 2), plotRight - tagW / 2 - 2), y + 17);
            }
        };
        drawMarker(indexNear(chart.entryTime), 'ENTRY', '#aacaff', false);
        if (isExit) drawMarker(indexNear(chart.exitTime), 'EXIT', accent, true);

        // Footer legend + watermark
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.font = `500 11px ${font}`;
        const legend = [
            { label: 'EMA 20', color: '#5598ff' },
            { label: 'EMA 50', color: '#2b7fff' },
            { label: 'Volume', color: '#8a94a6' },
        ];
        let lx = plotLeft;
        const ly = H - 11;
        for (const item of legend) {
            ctx.fillStyle = item.color;
            ctx.fillRect(lx, ly - 8, 10, 2.5);
            ctx.fillStyle = '#6f7a8d';
            ctx.fillText(item.label, lx + 15, ly);
            lx += 24 + ctx.measureText(item.label).width;
        }
        ctx.textAlign = 'right';
        ctx.fillStyle = '#4d5666';
        ctx.fillText(`Scanr Journal · ${fmtClock(chart.capturedAt || Date.now(), true)}`, plotRight, ly);

        return canvas.toDataURL('image/png');
    } catch {
        return '';
    }
}
