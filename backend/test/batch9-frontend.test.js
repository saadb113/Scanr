'use strict';
// Batch 9 frontend pure-utils: TERM-32/33/34/38/39, DASH-29/35.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const fe = (...p) => pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', ...p)).href;

test('TERM-33: chip is position value, risk capped, pnl price, honest summary', async () => {
    const m = await import(fe('utils', 'orderSizing.js'));
    // 50% chip on 1000 available = 500 position value (50 margin at 10x).
    assert.equal(m.chipCostAmount(50, 1000), 500);
    assert.match(m.CHIP_LABEL(50), /position value/);
    // Risk 1% of 10000 = 100 over distance 10 -> qty 10, capped by
    // available 50 * lev 10 / entry 100 = 5.
    const capped = m.riskQtyForPct({ equity: 10000, available: 50, leverage: 10, entry: 100, sl: 90, dir: 'Buy', riskPct: 1 });
    assert.equal(capped.qty, 5);
    assert.equal(capped.capped, true);
    const wrong = m.riskQtyForPct({ equity: 10000, available: 5000, leverage: 10, entry: 100, sl: 110, dir: 'Buy', riskPct: 1 });
    assert.equal(wrong.qty, 0);
    assert.equal(wrong.error, 'wrong-side-sl');
    // PnL target recomputes with qty: $20 loss, qty 2 -> 10 below entry;
    // qty 4 -> 5 below entry.
    assert.equal(m.pnlToPrice({ entry: 100, qty: 2, pnl: -20, dir: 'Buy', leg: 'sl' }), 90);
    assert.equal(m.pnlToPrice({ entry: 100, qty: 4, pnl: -20, dir: 'Buy', leg: 'sl' }), 95);
    const s = m.summarizeTicket({ qty: 2, entry: 100, sl: 110, tp: 120, leverage: 10, dir: 'Buy' });
    assert.equal(s.slWrongSide, true);
    assert.equal(s.maxLoss, null); // never shown as max loss
    const s2 = m.summarizeTicket({ qty: 2, entry: 100, sl: 90, tp: 120, leverage: 10, dir: 'Buy', feeRate: 0.0004 });
    // loss = 20 + fees (200*0.0004*2=0.16); profit = 40 - 0.16
    assert.ok(Math.abs(s2.maxLoss - 20.16) < 1e-9);
    assert.ok(Math.abs(s2.profit - 39.84) < 1e-9);
});

test('TERM-34: half close never closes 100% under a 50% label', async () => {
    const m = await import(fe('utils', 'orderSizing.js'));
    assert.equal(m.halfCloseQty(1, 1), null); // 1-unit forex position
    assert.equal(m.halfCloseQty(3, 1), 1);
    assert.equal(m.halfCloseQty(10000, 1), 5000);
    assert.equal(m.halfCloseQty(0.003, 0.001), 0.001);
    const dock = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'trading', 'ForexDockPanel.jsx'), 'utf8');
    assert.match(dock, /halfCloseQty\(pos\.size, 1\)/);
    assert.doesNotMatch(dock, /Math\.max\(1, Math\.floor\(Number\(pos\.size\) \/ 2\)\)/);
    const list = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'trading', 'PositionsList.jsx'), 'utf8');
    assert.match(list, /label === 'half' \? Number\(qty\) \/ 2/);
});

test('TERM-32: cross-pair preview, frozen pip stop', async () => {
    const m = await import(fe('utils', 'forexPreview.js'));
    // EUR_GBP, USD account, GBPUSD 1.27: margin = 10000*0.85*0.02*1.27
    const rate = m.quoteToAccountRate('GBP', 'USD', { GBP_USD: 1.27 });
    assert.equal(rate, 1.27);
    const p = m.forexPreview({ units: 10000, price: 0.85, pipSize: 0.0001, marginRate: 0.02, quoteToAccount: rate, slPrice: 0.84 });
    assert.ok(Math.abs(p.margin - 215.9) < 1e-9);
    assert.ok(Math.abs(p.pipVal - 1.27) < 1e-9);
    assert.ok(Math.abs(p.risk - 127) < 1e-9);
    // USD_JPY: rate = 1/150
    assert.ok(Math.abs(m.quoteToAccountRate('JPY', 'USD', { USD_JPY: 150 }) - 1 / 150) < 1e-12);
    // Frozen anchor: same absolute stop regardless of later ticks.
    const sl = m.pipProtectionPrice({ anchor: 1.10, pips: 20, pipSize: 0.0001, side: 'Buy', leg: 'sl' });
    assert.ok(Math.abs(sl - 1.098) < 1e-12);
    assert.equal(m.pipProtectionPrice({ anchor: 1.10, pips: 20, pipSize: 0, side: 'Buy', leg: 'sl' }), 0);
});

test('TERM-38: drag clamp vs mark, single-leg payload, converted PnL', async () => {
    const m = await import(fe('utils', 'chartProtection.js'));
    // Long entry 100, mark 95, drag SL to 97 (below entry, above mark):
    // clamped below mark so it cannot trigger immediately.
    const c = m.clampDragLevel({ type: 'sl', side: 'Buy', price: 97, entry: 100, mark: 95, tick: 0.01 });
    assert.equal(c.clamped, true);
    assert.ok(c.price < 95);
    const ok = m.clampDragLevel({ type: 'sl', side: 'Buy', price: 90, entry: 100, mark: 95, tick: 0.01 });
    assert.equal(ok.clamped, false);
    assert.deepEqual(m.dragSavePayload({ type: 'tp', price: 120, symbol: 'BTCUSDT', side: 'Buy' }),
        { symbol: 'BTCUSDT', side: 'Buy', tp: 120 });
    // Forex PnL conversion: (1.11-1.10)*10000 GBP * 1.27 = 127 USD
    assert.ok(Math.abs(m.pnlAtPrice({ entry: 1.10, price: 1.11, size: 10000, side: 'Buy', quoteToAccount: 1.27 }) - 127) < 1e-9);
});

test('TERM-39: SMA-seeded MACD, forming candle dropped', async () => {
    const ind = await import(fe('utils', 'indicators.js'));
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i);
    const { macd, signal } = ind.macdSeries(closes);
    assert.equal(macd[24], null); // null until slow seed (26-1=25)
    assert.ok(macd[25] != null);
    assert.equal(signal[32], null);
    const hook = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'hooks', 'useAiAnalysis.js'), 'utf8');
    assert.match(hook, /macdSeries\(closes\)/);
    assert.match(hook, /dropFormingCandles/);
    assert.doesNotMatch(hook, /function calcEMA/);
});

test('DASH-29: per-mode resolution, live never by fallback', () => {
    const { resolveActiveAccount } = require('../utils/activeAccount');
    const crypto = [{ id: 'binance:mainnet', kind: 'live' }, { id: 'demo:paper', kind: 'demo' }];
    const forex = [{ id: 'oanda:live', kind: 'live' }, { id: 'demo:paper', kind: 'demo' }];
    // Demo chosen in forex, switch to crypto: legacy demo carries to both.
    assert.equal(resolveActiveAccount({ accounts: crypto, legacyPreferred: 'demo:paper', mode: 'crypto' }).active, 'demo:paper');
    // OANDA live chosen, switch to crypto: prompt, not forced Binance live.
    const r = resolveActiveAccount({ accounts: crypto, legacyPreferred: 'oanda:live', mode: 'crypto' });
    assert.equal(r.active, '');
    assert.equal(r.needsSelection, true);
    // Per-mode memory wins.
    assert.equal(resolveActiveAccount({
        accounts: forex, activeAccounts: { crypto: 'binance:mainnet', forex: 'demo:paper' }, mode: 'forex',
    }).active, 'demo:paper');
    // Corrupt id: explicit needs-selection, never live.
    const bad = resolveActiveAccount({ accounts: crypto, activeAccounts: { crypto: 'garbage' }, mode: 'crypto' });
    assert.equal(bad.active, '');
    assert.equal(bad.needsSelection, true);
    // No preference, live+demo: prompt. Single account: that account.
    assert.equal(resolveActiveAccount({ accounts: crypto, mode: 'crypto' }).needsSelection, true);
    assert.equal(resolveActiveAccount({ accounts: [crypto[0]], mode: 'crypto' }).active, 'binance:mainnet');
});

test('DASH-35: modal timer/instance guard contract', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'trading', 'ModifyPositionModal.jsx'), 'utf8');
    assert.match(src, /timerRef/);
    assert.match(src, /instanceRef\.current !== instance/);
    assert.match(src, /clearTimeout\(timerRef\.current\)/);
    // Busy not released in finally during success window.
    assert.doesNotMatch(src, /finally \{\s*setBusy\(false\)/);
});

test('TERM-29/30 frontend: exponent rounding, ZIL universe, fail-closed symInfo', async () => {
    const bybit = await import(fe('utils', 'bybit.js'));
    assert.equal(bybit.roundQtyStr(0.00000025, 1e-7), '0.0000002');
    assert.equal(bybit.roundQtyStr(1.5, 0), '0'); // no invented step
    assert.equal(bybit.roundPriceStr(100.005, 0.01, 'Buy'), '100.00');
    assert.equal(bybit.roundPriceStr(100.005, 0.01, 'Sell'), '100.01');
    const universe = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'futuresUniverse.js'), 'utf8');
    assert.match(universe, /ZILUSDT/);
    assert.doesNotMatch(universe, /ZILLUSDT/);
    const form = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'trading', 'OrderForm.jsx'), 'utf8');
    assert.match(form, /find\(\(x\) => x\.symbol === symbol\)/);
    assert.doesNotMatch(form, /symbols\?\.\[0\]/);
    assert.match(form, /Symbol filters are still loading/);
});
