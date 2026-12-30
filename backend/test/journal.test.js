'use strict';
// JRNL-01..23 regression tests. Mock fixtures only — no live trading/keys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const logic = require('../journal_logic');

const T = (d) => new Date(d).getTime();
const entry = (id, qty, openedAt, extra = {}) => ({ id, side: 'LONG', quantity: qty, openedAt, orderId: `o-${id}`, ...extra });
const fill = (id, qty, price, time, extra = {}) => ({
    id, orderId: `c-${id}`, side: 'SELL', qty, price, time: T(time),
    realizedPnl: 0, commission: 0, ...extra,
});

test('JRNL-01 scale-in entries share one position close exactly once', () => {
    const entries = [entry('a', 1, '2026-01-01T00:00:00Z'), entry('b', 2, '2026-01-01T01:00:00Z')];
    const fills = [fill('f1', 3, 110, '2026-01-02T00:00:00Z', { realizedPnl: 30, commission: 3 })];
    const { results } = logic.allocateClosingFills(entries, fills);
    const totalPnl = [...results.values()].reduce((s, r) => s + r.realized - r.fees, 0);
    assert.equal(totalPnl, 27); // exchange realised once, not per entry
    assert.equal(results.get('a').exitQty, 1);
    assert.equal(results.get('b').exitQty, 2);
    assert.ok(results.get('a').complete && results.get('b').complete);
    const pos = logic.allocatePosition(entries, 3);
    assert.equal([...pos.values()].reduce((a, b) => a + b, 0), 3);
});

test('JRNL-02 hedge sides, flips and consumed fills are not cross-attributed', () => {
    const entries = [
        entry('long', 1, '2026-01-01T00:00:00Z'),
        entry('short', 1, '2026-01-01T00:00:00Z', { side: 'SHORT' }),
    ];
    const fills = [
        fill('h1', 1, 90, '2026-01-02T00:00:00Z', { positionSide: 'SHORT' }), // closes short? SELL closes long only
        { ...fill('h2', 1, 90, '2026-01-02T01:00:00Z'), side: 'BUY', positionSide: 'SHORT', realizedPnl: 10 },
        fill('flip', 3, 120, '2026-01-02T02:00:00Z', { positionSide: 'LONG', reduceOnly: false, realizedPnl: 60 }),
    ];
    const { results } = logic.allocateClosingFills(entries, fills);
    assert.equal(results.get('short').exitQty, 1);
    assert.equal(results.get('long').exitQty, 1); // flip excess 2 not forced in
    assert.equal(results.get('long').realized, 20); // pro-rata 1/3 of 60
    // Consumed fill from another entry is excluded.
    const again = logic.allocateClosingFills([entry('c', 1, '2026-01-01T00:00:00Z')], fills, { consumed: { flip: 3, h1: 1 } });
    assert.equal(again.results.get('c').exitQty, 0);
    // Fill before entry cannot close it.
    const early = logic.allocateClosingFills(entries, [fill('e', 1, 1, '2025-12-31T00:00:00Z')]);
    assert.equal(early.results.get('long').exitQty, 0);
});

test('JRNL-03 Bybit partial closes 30/70 sum to full quantity; unrelated ignored', () => {
    const entries = [entry('a', 100, '2026-01-01T00:00:00Z')];
    const records = [
        { orderId: 'x1', side: 'Buy', qty: 30, avgExitPrice: 110, closedPnl: 300, openFee: 1, exitFee: 1, createdTime: T('2026-01-02T00:00:00Z') },
        { orderId: 'x2', side: 'Buy', qty: 70, avgExitPrice: 120, closedPnl: 1400, openFee: 2, exitFee: 2, createdTime: T('2026-01-03T00:00:00Z') },
        { orderId: 'x3', side: 'Sell', qty: 50, avgExitPrice: 1, closedPnl: 9999, createdTime: T('2026-01-03T01:00:00Z') },
        { orderId: 'x0', side: 'Buy', qty: 10, avgExitPrice: 1, closedPnl: 9999, createdTime: T('2025-12-31T00:00:00Z') },
    ];
    const { results } = logic.allocateBybitClosed(entries, records);
    const r = results.get('a');
    assert.equal(r.exitQty, 100);
    assert.equal(r.realized, 1700);
    assert.ok(r.complete);
});

test('JRNL-04 pagination walks all pages; incomplete close cannot finalise', async () => {
    const pages = [Array(1000).fill(1), Array(1000).fill(2), Array(5).fill(3)];
    let i = 0;
    const rows = await logic.paginate(async () => pages[i++], { pageSize: 1000, nextCursor: (b, c) => (c || 0) + 1 });
    assert.equal(rows.length, 2005);
    assert.equal(logic.canFinaliseClose(0.5, 1), false);
    assert.equal(logic.canFinaliseClose(1, 1), true);
});

test('JRNL-05 income fallback refuses ambiguous/claimed rows', () => {
    const rows = [{ tranId: '1', income: 50 }];
    assert.equal(logic.selectUnclaimedIncome(rows, { candidateCount: 2 }).usable, false);
    assert.equal(logic.selectUnclaimedIncome(rows, { claimedIds: new Set(['1']) }).usable, false);
    assert.equal(logic.selectUnclaimedIncome(rows, {}).usable, true);
    const src = fs.readFileSync(path.join(__dirname, '..', 'journal_sync.js'), 'utf8');
    assert.ok(!src.includes("incomeType: 'REALIZED_PNL'"), 'symbol-wide realised income fallback removed');
});

test('JRNL-06 funding allocated pro-rata with sign, included in net', () => {
    const entries = [entry('a', 1, '2026-01-01T00:00:00Z', { closedAt: '2026-01-03T00:00:00Z' }),
        entry('b', 3, '2026-01-01T00:00:00Z', { closedAt: '2026-01-03T00:00:00Z' })];
    const totals = logic.allocateFunding(entries, [
        { time: T('2026-01-02T00:00:00Z'), income: -8 }, // long pays
        { time: T('2026-01-04T00:00:00Z'), income: 100 }, // after close: excluded
    ]);
    assert.equal(totals.get('a'), -2);
    assert.equal(totals.get('b'), -6);
});

test('JRNL-07 partial closes keep own dates; daily PnL splits Mon/Tue', () => {
    const allocations = [
        { fillId: '1', orderId: 'c1', qty: 0.5, price: 110, time: T('2026-01-05T12:00:00Z'), realizedPnl: 5, fees: 0 },
        { fillId: '2', orderId: 'c2', qty: 0.5, price: 90, time: T('2026-01-06T12:00:00Z'), realizedPnl: -5, fees: 0 },
    ];
    const events = logic.partialCloseEvents(allocations, { entryPrice: 100, side: 'LONG' });
    const daily = logic.dailyPnlFromPartials([{ status: 'closed', partialCloses: events, pnl: 0 }]);
    assert.deepEqual(daily, { '2026-01-05': 5, '2026-01-06': -5 });
});

test('JRNL-08 order identity scoped by source/exchange/market/venue', () => {
    const a = logic.orderIdentityKey({ userId: 'u', source: 'terminal', exchange: 'binance', market: 'futures', venue: 'live', orderId: '123' });
    const b = logic.orderIdentityKey({ userId: 'u', source: 'terminal', exchange: 'binance', market: 'futures', venue: 'demo', orderId: '123' });
    const c = logic.orderIdentityKey({ userId: 'u', source: 'bot', exchange: 'binance', market: 'futures', venue: 'live', orderId: '123' });
    assert.notEqual(a, b); assert.notEqual(a, c);
    const models = fs.readFileSync(path.join(__dirname, '..', 'models.js'), 'utf8');
    assert.ok(models.includes('userId_source_exchange_market_venue_orderId_unique'));
    assert.ok(models.includes('dropIndex'), 'migration note present');
});

test('JRNL-09 exit screenshot identity first; ambiguous fallback refused', () => {
    const candidates = [
        { _id: '1', orderId: 'o1', exitPrice: 110, quantity: 1, screenshots: [] },
        { _id: '2', orderId: 'o2', exitPrice: 110, quantity: 1, screenshots: [] },
    ];
    assert.equal(logic.selectExitShotTarget(candidates, { journalId: '2' }).trade._id, '2');
    assert.equal(logic.selectExitShotTarget(candidates, { orderId: 'o1' }).trade._id, '1');
    assert.ok(logic.selectExitShotTarget(candidates, { exitPrice: 110 }).error.includes('Ambiguous'));
    assert.equal(logic.selectExitShotTarget([candidates[0]], {}).trade._id, '1');
});

test('JRNL-10 screenshot ownership proof required', () => {
    assert.equal(logic.screenshotOwnedBy({ ownerId: 'alice' }, 'bob'), false);
    assert.equal(logic.screenshotOwnedBy({ ownerId: 'alice' }, 'alice'), true);
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.ok(server.includes("'screenshots.url': url"), 'uploads middleware checks ownership');
    const routes = fs.readFileSync(path.join(__dirname, '..', 'journal_routes.js'), 'utf8');
    assert.ok(routes.includes('removeScreenshotFilesIfUnreferenced'), 'refcounted delete');
});

test('JRNL-11 server pagination params cover 250 entries', () => {
    const p1 = logic.parsePagination({ limit: '12', page: '1' });
    const p21 = logic.parsePagination({ limit: '12', page: '21' });
    assert.equal(p1.offset, 0); assert.equal(p21.offset, 240);
    assert.ok(p21.offset + 12 >= 250);
    const routes = fs.readFileSync(path.join(__dirname, '..', 'journal_routes.js'), 'utf8');
    assert.ok(routes.includes('countDocuments(filter)') && routes.includes('pageCount'));
    const ui = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/pages/Journal.jsx'), 'utf8');
    assert.ok(ui.includes("params.set('page'"), 'frontend requests server pages');
    assert.ok(ui.includes('Select page'), 'select-all scope labelled as page');
});

test('JRNL-12 bot window keyed on close/update; terminal batches oldest-first', () => {
    const since = T('2026-01-20T00:00:00Z');
    assert.equal(logic.botTradeInWindow({ status: 'closed', openedAt: '2025-12-21T00:00:00Z', closedAt: '2026-01-20T12:00:00Z' }, since), true);
    assert.equal(logic.botTradeInWindow({ status: 'open', openedAt: '2025-01-01T00:00:00Z' }, since), true);
    const bot = fs.readFileSync(path.join(__dirname, '..', 'journal_bot.js'), 'utf8');
    assert.ok(bot.includes('JournalSyncState') && bot.includes('closedAt: { $gte: since }'));
    const sync = fs.readFileSync(path.join(__dirname, '..', 'journal_sync.js'), 'utf8');
    assert.ok(sync.includes('sort({ openedAt: 1, _id: 1 })'));
});

test('JRNL-13 manual forex PnL converts quote to account (hand-calculated)', () => {
    // EUR_GBP long 10,000 units 0.8500 -> 0.8600: +100 GBP, GBPUSD 1.27 => $127 - $2 fees
    const a = logic.forexPnl({ symbol: 'EUR_GBP', side: 'LONG', entryPrice: 0.85, exitPrice: 0.86, quantity: 10000, fees: 2, accountCurrency: 'USD', rate: 1.27 });
    assert.equal(a.pnl, 125);
    // USD_JPY long 10,000 units 150 -> 151: +10,000 JPY / 151 = $66.23
    const b = logic.forexPnl({ symbol: 'USD_JPY', side: 'LONG', entryPrice: 150, exitPrice: 151, quantity: 10000, fees: 0, accountCurrency: 'USD' });
    assert.equal(b.pnl, 66.23);
    // Third-currency without rate: refused, never guessed.
    assert.equal(logic.forexPnl({ symbol: 'EUR_GBP', side: 'LONG', entryPrice: 0.85, exitPrice: 0.86, quantity: 10000 }).pnl, null);
    assert.equal(logic.contractSizeFor('XAU_USD'), 100);
    assert.equal(logic.contractSizeFor('EUR_USD'), 100000);
});

test('JRNL-14 validation rejects impossible trades; source forged check in routes', () => {
    const bad = logic.validateJournalTrade({
        entryPrice: 0, quantity: -1, fees: -5, status: 'closed', exitPrice: 0,
        openedAt: '2026-01-02T00:00:00Z', closedAt: '2026-01-01T00:00:00Z',
        side: 'LONG', stopLoss: 0, takeProfit: 0,
    });
    assert.ok(bad.entryPrice && bad.quantity && bad.fees && bad.exitPrice && bad.closedAt);
    const slBad = logic.validateJournalTrade({ entryPrice: 100, quantity: 1, status: 'open', side: 'LONG', stopLoss: 110, takeProfit: 90 });
    assert.ok(slBad.stopLoss && slBad.takeProfit);
    const routes = fs.readFileSync(path.join(__dirname, '..', 'journal_routes.js'), 'utf8');
    assert.ok(routes.includes("payload.source = 'manual'"));
});

test('JRNL-15 auto entries: user fields editable, sync fields rejected', () => {
    const existing = { source: 'terminal', pnl: 10, entryPrice: 100, notes: 'old' };
    assert.deepEqual(logic.autoEditViolations(existing, { notes: 'new', tags: ['a'] }), []);
    assert.deepEqual(logic.autoEditViolations(existing, { pnl: 999 }), ['pnl']);
    assert.deepEqual(logic.autoEditViolations(existing, { pnl: 10 }), []); // unchanged resend ok
    const bot = fs.readFileSync(path.join(__dirname, '..', 'journal_bot.js'), 'utf8');
    assert.ok(bot.includes('user fields) are never overwritten'));
});

test('JRNL-16 R uses frozen initial risk; reopened trade has no stale R', () => {
    const trade = {
        status: 'closed', pnl: 50, entryPrice: 100, stopLoss: 100, // moved to breakeven
        initialStopLoss: 90, initialRisk: 10, quantity: 1,
    };
    assert.equal(logic.rMultipleFor(trade), 5);
    assert.equal(logic.rMultipleFor({ ...trade, status: 'open' }), null);
    assert.equal(logic.initialRisk({ entryPrice: 100, initialStopLoss: 90, quantity: 2 }), 20);
});

test('JRNL-17 stats definitions: BE excluded, pending/cancelled separate, PF infinite', () => {
    const stats = logic.summarizeTrades([
        { status: 'closed', pnl: 100, setup: 'a' },
        { status: 'closed', pnl: 0, setup: 'a' },
        { status: 'pending', pnl: 0 },
        { status: 'cancelled', pnl: 0 },
        { status: 'open', pnl: 999 },
    ]);
    assert.equal(stats.total, 4);
    assert.equal(stats.open, 1); assert.equal(stats.pending, 1); assert.equal(stats.cancelled, 1);
    assert.equal(stats.breakevens, 1);
    assert.equal(stats.winRate, 100);
    assert.equal(stats.profitFactor, null);
    assert.equal(stats.profitFactorInfinite, true);
    assert.equal(stats.netPnl, 100);
});

test('JRNL-18 stats iterative max over 50k entries, aggregation in routes', () => {
    const many = Array.from({ length: 50000 }, (_, i) => ({ status: 'closed', pnl: i - 25000, setup: 'x' }));
    const stats = logic.summarizeTrades(many);
    assert.equal(stats.bestTrade, 24999);
    assert.equal(stats.worstTrade, -25000);
    const routes = fs.readFileSync(path.join(__dirname, '..', 'journal_routes.js'), 'utf8');
    assert.ok(routes.includes('JournalTrade.aggregate'));
    assert.ok(!routes.includes('Math.max(...'));
});

test('JRNL-19 spot sells FIFO partial then full with correct PnL', () => {
    const entries = [entry('s', 2, '2026-01-01T00:00:00Z')];
    const sells = [fill('sp1', 1, 110, '2026-01-02T00:00:00Z', { commission: 1 })];
    let { results } = logic.allocateClosingFills(entries, sells, { spot: true });
    assert.equal(results.get('s').complete, false);
    assert.equal(results.get('s').remainingQty, 1);
    sells.push(fill('sp2', 1, 90, '2026-01-03T00:00:00Z', { commission: 1 }));
    ({ results } = logic.allocateClosingFills(entries, sells, { spot: true }));
    const events = logic.partialCloseEvents(results.get('s').allocations, { entryPrice: 100, side: 'LONG', spot: true });
    assert.equal(events.reduce((sum, e) => sum + e.pnl, 0), -2); // +9 and -11
    assert.ok(results.get('s').complete);
});

test('JRNL-20 OANDA all closed legs + commission; demo partials aggregated', () => {
    const agg = logic.aggregateOandaFill({
        price: 1.1, commission: -2, time: '2026-01-02T00:00:00Z',
        tradesClosed: [
            { tradeID: '1', units: -5000, realizedPL: 50, financing: -1 },
            { tradeID: '2', units: -5000, realizedPL: 30, financing: 0 },
        ],
    });
    assert.equal(agg.closedUnits, 10000);
    assert.equal(agg.realizedPL, 80);
    assert.equal(agg.commission, 2);
    const demo = logic.aggregateDemoCloses([
        { qty: 0.5, exitPrice: 110, pnl: 5, fee: 0.1, closedAt: '2026-01-02T00:00:00Z', closeReason: 'tp' },
        { qty: 0.5, exitPrice: 90, pnl: -5, fee: 0.1, closedAt: '2026-01-03T00:00:00Z', closeReason: 'sl' },
    ], { qty: 0 });
    assert.equal(demo.pnl, 0);
    assert.equal(demo.exitPrice, 100);
    assert.equal(demo.closeReason, 'SL');
    assert.equal(logic.aggregateDemoCloses([{ qty: 1, pnl: 1, closedAt: '2026-01-02T00:00:00Z' }], { qty: 2 }).partial, true);
    const sync = fs.readFileSync(path.join(__dirname, '..', 'journal_sync.js'), 'utf8');
    assert.ok(sync.includes('days: 180') && sync.includes('closingCommission'));
    assert.ok(!sync.includes("status: 'cancelled', closedAt: new Date(), closeReason: 'canceled', syncedAt: new Date() },\n            }).catch"), 'demo missing order no longer cancels');
});

test('JRNL-21 close reason: far beyond TP is not TP; demo codes normalised', () => {
    assert.equal(logic.classifyClose({ rawType: '', side: 'LONG', exitPrice: 200, stopLoss: 90, takeProfit: 110 }), 'unknown');
    assert.equal(logic.classifyClose({ rawType: 'MARKET', side: 'LONG', exitPrice: 200, takeProfit: 110 }), 'manual');
    assert.equal(logic.classifyClose({ rawType: '', side: 'LONG', exitPrice: 110.05, takeProfit: 110 }), 'TP');
    assert.equal(logic.classifyClose({ rawType: 'TAKE_PROFIT_MARKET', side: 'LONG', exitPrice: 200 }), 'TP');
    assert.equal(logic.normalizeCloseReason('sl_hit'), 'SL');
    assert.equal(logic.normalizeCloseReason('tp'), 'TP');
    const chart = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/utils/journalChart.js'), 'utf8');
    assert.ok(chart.includes("SL: 'Stop loss'"));
});

test('JRNL-22 strict image validation, quota, atomic updates', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
    const ok = logic.decodeDataUrlImage(`data:image/png;base64,${png.toString('base64')}`);
    assert.equal(ok.ext, 'png');
    assert.ok(logic.decodeDataUrlImage('data:image/png;base64,!!!not-base64!!!').error);
    const fakeWebp = Buffer.concat([Buffer.from('XXXX'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(80)]);
    assert.ok(logic.decodeDataUrlImage(`data:image/webp;base64,${fakeWebp.toString('base64')}`).error, 'WebP without RIFF rejected');
    const big = `data:image/png;base64,${'A'.repeat(5 * 1024 * 1024)}`;
    assert.ok(logic.decodeDataUrlImage(big).error, 'oversize rejected pre-decode');
    assert.ok(logic.quotaExceeded({ count: logic.MAX_SCREENSHOTS_PER_USER, bytes: 0, addBytes: 1 }));
    assert.ok(logic.quotaExceeded({ count: 0, bytes: logic.MAX_SCREENSHOT_BYTES_PER_USER, addBytes: 1 }));
    const routes = fs.readFileSync(path.join(__dirname, '..', 'journal_routes.js'), 'utf8');
    assert.ok(routes.includes('$push: { screenshots:') && routes.includes('$pull: { screenshots:'));
});

test('JRNL-23 UI date/race/share guards present in source', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/pages/Journal.jsx'), 'utf8');
    assert.ok(ui.includes('loadSeqRef'), 'request sequencing');
    assert.ok(ui.includes('pad(d.getSeconds())'), 'seconds preserved');
    assert.ok(ui.includes('setHours(23, 59, 59, 999)'), 'inclusive day end');
    assert.ok(ui.includes("flat ? 'flat'") || ui.includes("flat ? ' flat'"), 'breakeven neutral');
    const share = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/utils/tradeShare.js'), 'utf8');
    assert.ok(share.includes('safeIso'), 'invalid dates guarded');
    assert.ok(share.includes("rawSide === 'LONG'"), 'journal side never inverted');
    assert.ok(share.includes('pnlIsGross'), 'gross not captioned net');
    const chart = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/utils/journalChart.js'), 'utf8');
    assert.ok(chart.includes('tfSec'), 'timeframe-aware marker window');
    assert.ok(chart.includes("exchange === 'oanda'"), 'OANDA venue label');
    const charts = fs.readFileSync(path.join(__dirname, '..', 'journal_charts.js'), 'utf8');
    assert.ok(charts.includes('Snapshot invalidation'), 'corrected trade chart regenerates');
});
