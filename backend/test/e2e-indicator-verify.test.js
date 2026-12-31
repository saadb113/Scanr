'use strict';

// Regression tests for the post-Tier-1 verification fixes (indicator
// C1-C10). Adapted from /tmp/verify-indicator probes; deterministic and
// offline. Frontend indicator math is imported directly (ESM).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const engine = require('../utils/customIndicators');
const ind = require('../utils/indicators');

function makeCandles(count = 160) {
    return Array.from({ length: count }, (_, i) => {
        const close = 100 + Math.sin(i / 7) * 4 + i * 0.05;
        return { time: i * 300000, open: close, high: close + 1, low: close - 1, close, volume: 1000 + (i % 13) * 40 };
    });
}
const flatCandles = (count = 80) => Array.from({ length: count }, (_, i) => ({
    time: i * 300000, open: 100, high: 100, low: 100, close: 100, volume: 0,
}));
function pipe(steps, outParams = { style: 'line' }, outInputs = null) {
    return {
        name: 'Verify',
        steps: [...steps, {
            id: 'out', type: 'OUTPUT', params: outParams,
            inputs: outInputs || { input: steps[steps.length - 1].id },
        }],
    };
}
const bandDef = (read) => pipe([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 's', type: 'SMA', params: { period: 10 }, inputs: { input: 'i' } },
    { id: 'c', type: 'CONSTANT', params: { value: 2 } },
    { id: 'up', type: 'ADD', params: {}, inputs: { a: 's', b: 'c' } },
    { id: 'dn', type: 'SUBTRACT', params: {}, inputs: { a: 's', b: 'c' } },
], { style: 'band', bandRead: read }, { upper: 'up', lower: 'dn' });

// ── C7: custom EMA/MACD warmup parity ────────────────────────────────────
test('C7 custom EMA is null until period bars, matching chart warmup', () => {
    const candles = makeCandles();
    const def = pipe([
        { id: 'i', type: 'INPUT', params: { source: 'close' } },
        { id: 'e', type: 'EMA', params: { period: 20 }, inputs: { input: 'i' } },
    ]);
    const { values } = engine.computeIndicator(def, candles);
    assert.equal(values.findIndex((v) => v != null), 19);
    assert.ok(values.slice(0, 19).every((v) => v == null));
});

test('C7 custom MACD histogram starts at slow+signal-2 and matches backend calcMACD', () => {
    const candles = makeCandles();
    const def = pipe([
        { id: 'b', type: 'BUILTIN', params: { indicator: 'MACD', fast: 12, slow: 26, signal: 9 } },
    ]);
    const { values } = engine.computeIndicator(def, candles);
    assert.equal(values.findIndex((v) => v != null), 26 + 9 - 2);
    const backend = ind.calcMACD(candles.map((c) => c.close));
    assert.ok(Math.abs(values.at(-1) - backend.hist) < 1e-9,
        `custom ${values.at(-1)} vs backend ${backend.hist}`);
});

test('C7 indicator Pine MACD/EMA use seeded/masked construction, not ta.macd', () => {
    const macdPine = engine.generatePine(pipe([
        { id: 'b', type: 'BUILTIN', params: { indicator: 'MACD', fast: 12, slow: 26, signal: 9 } },
    ]));
    assert.doesNotMatch(macdPine, /ta\.macd/);
    assert.match(macdPine, /seedema_\d+_sum \+=/);
    const emaPine = engine.generatePine(pipe([
        { id: 'i', type: 'INPUT', params: { source: 'close' } },
        { id: 'e', type: 'EMA', params: { period: 20 }, inputs: { input: 'i' } },
    ]));
    assert.match(emaPine, /ta\.cum\(na\(s1_i\) \? 0 : 1\) >= 20/);
});

// ── C8: frontend Supertrend parity ───────────────────────────────────────
test('C8 frontend Supertrend direction matches backend, including flat market', async () => {
    const fe = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend/src/utils/indicators.js')).href);
    const candles = makeCandles(120);
    const backend = ind.calcSupertrendSeries(candles, 10, 3).directions;
    const frontend = fe.supertrendSeries(candles, 10, 3).direction
        .map((d) => (d === 'neutral' ? null : d));
    assert.deepEqual(frontend, backend);

    const flat = flatCandles();
    assert.equal(fe.supertrendSeries(flat, 10, 3).direction.at(-1), 'bearish');
    assert.equal(ind.calcSupertrendSeries(flat, 10, 3).directions.at(-1), 'bearish');
});

// ── C10: flat ADX is null everywhere ─────────────────────────────────────
test('C10 flat-market ADX is null in backend, frontend and custom engine', async () => {
    const flat = flatCandles();
    assert.equal(ind.calcADX(flat, 14).adx, null);
    const fe = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend/src/utils/indicators.js')).href);
    assert.ok(fe.adxSeries(flat, 14).adx.every((v) => v == null));
    const def = pipe([{ id: 'b', type: 'BUILTIN', params: { indicator: 'ADX', period: 14 } }]);
    const { values } = engine.computeIndicator(def, flat);
    assert.ok(values.every((v) => v == null), JSON.stringify(values.slice(-5)));
});

// ── C9: indicator Pine na semantics ──────────────────────────────────────
test('C9 indicator Pine guards na for EQUALS/CLAMP/MIN/MAX', () => {
    const cases = [
        ['EQUALS', { tolerance: 0.1 }, { a: 'i', b: 'c' }, /\(na\(s1_i\) or na\(s2_c\)\) \? na/],
        ['CLAMP', { min: 0, max: 100 }, { input: 'i' }, /na\(s1_i\) \? na : math\.max/],
        ['MIN', {}, { a: 'i', b: 'c' }, /\(na\(s1_i\) or na\(s2_c\)\) \? na : math\.min/],
        ['MAX', {}, { a: 'i', b: 'c' }, /\(na\(s1_i\) or na\(s2_c\)\) \? na : math\.max/],
    ];
    for (const [type, params, inputs, pattern] of cases) {
        const pine = engine.generatePine(pipe([
            { id: 'i', type: 'INPUT', params: { source: 'close' } },
            { id: 'c', type: 'CONSTANT', params: { value: 50 } },
            { id: 'x', type, params, inputs },
        ]));
        assert.match(pine, pattern, `${type} missing na guard:\n${pine}`);
    }
});

test('C9 indicator Pine partial windows are na for SUM/HIGHEST/LOWEST/NORMALIZE/VWAP', () => {
    for (const type of ['SUM', 'HIGHEST', 'LOWEST', 'NORMALIZE']) {
        const pine = engine.generatePine(pipe([
            { id: 'i', type: 'INPUT', params: { source: 'close' } },
            { id: 'x', type, params: { period: 10 }, inputs: { input: 'i' } },
        ]));
        assert.match(pine, /math\.sum\(na\(s1_i\) \? 0 : 1, 10\) == 10/, `${type} missing valid-window guard:\n${pine}`);
    }
    const vwapPine = engine.generatePine(pipe([
        { id: 'b', type: 'BUILTIN', params: { indicator: 'VWAP', period: 20 } },
    ]));
    assert.match(vwapPine, /math\.sum\(na\(hlc3\) \? 0 : 1, 20\) == 20/);
    assert.match(vwapPine, /math\.sum\(volume, 20\) > 0/);
});

// ── C2: custom embed (SMC stub, bandRead, unique vars) ───────────────────
test('C2 pineEmbed SMC is an honest unsupported stub', () => {
    const smc = pipe([
        { id: 'z', type: 'SMC_FVG', params: {}, inputs: {} },
        { id: 'c', type: 'SMC_ZONE_COUNT', params: {}, inputs: { zone: 'z' } },
    ]);
    const embed = engine.pineEmbed(smc, 'caaa111_');
    assert.equal(embed.unsupported, true);
    assert.match(embed.reason, /Smart Money Concepts/);
    assert.match(embed.lines.join('\n'), /caaa111_out = na \/\/ WARNING/);
});

test('C2 pineEmbed honours bandRead lower/midpoint/percentB', () => {
    const lower = engine.pineEmbed(bandDef('lower'), 'cbbb222_');
    assert.equal(lower.unsupported, false);
    assert.match(lower.lines.at(-1), /cbbb222_out = cbbb222_s5_dn/);
    const mid = engine.pineEmbed(bandDef('midpoint'), 'cmid_');
    assert.match(mid.lines.at(-1), /\(cmid_s4_up \+ cmid_s5_dn\) \/ 2/);
    const pct = engine.pineEmbed(bandDef('percentB'), 'cpct_');
    assert.match(pct.lines.at(-1), /\(close - cpct_s5_dn\) \/ \(cpct_s4_up - cpct_s5_dn\) \* 100/);
    assert.match(engine.pineOutputVariable(bandDef('lower'), 'cbbb222_'), /cbbb222_s5_dn/);
});

test('C2 two embeds with same step ids have no shared variables', () => {
    const a = engine.pineEmbed(bandDef('upper'), 'caaa_');
    const b = engine.pineEmbed(bandDef('upper'), 'cbbb_');
    const varsA = new Set(a.lines.map((l) => l.split('=')[0].trim()));
    for (const line of b.lines) {
        assert.ok(!varsA.has(line.split('=')[0].trim()), `shared var in: ${line}`);
    }
});

// ── C9/C6: session VWAP warning + RSI pane routing ───────────────────────
test('C9 session VWAP Pine carries the UTC-reset WARNING', () => {
    const pine = engine.generatePine(pipe([
        { id: 'b', type: 'BUILTIN', params: { indicator: 'Session VWAP' } },
    ]));
    assert.match(pine, /WARNING.*UTC|UTC.*WARNING/i);
});

test('indicator Pine non-price line exports to its own pane', () => {
    const pine = engine.generatePine(pipe([
        { id: 'b', type: 'BUILTIN', params: { indicator: 'RSI', period: 14 } },
    ]));
    assert.match(pine, /overlay=false/);
});
