'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const smc = require('../utils/smc');
const engine = require('../utils/customIndicators');
const strategyBot = require('../strategyBot');

const STEP_MS = 60000;
const { evaluateBlock } = strategyBot.__test;

// Build candles from [open, high, low, close]; time is sequential.
function makeCandles(rows, startTime = 1700000000000) {
  return rows.map((r, i) => ({
    time: startTime + i * STEP_MS,
    open: r[0], high: r[1], low: r[2], close: r[3], volume: 1000 + i,
  }));
}

// Deterministic pseudo-random series with varied swings (for causality/caps).
function randomCandles(count, seed = 987654321) {
  let s = seed;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  const out = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const open = price;
    const drift = Math.sin(i / 9) * 0.5 + (rand() - 0.5) * 1.6;
    const close = Math.max(5, open + drift);
    const high = Math.max(open, close) + rand() * 1.1;
    const low = Math.min(open, close) - rand() * 1.1;
    out.push({ time: 1700000000000 + i * STEP_MS, open, high, low, close, volume: 500 + rand() * 3000 });
    price = close;
  }
  return out;
}

// ── Fixtures ─────────────────────────────────────────────────────────────

// Bullish FVG: high[0]=10 < low[2]=12. Zone [10,12] starts bar 1, detected bar 2.
// Bar 4 trades into the zone (low 10.4); bar 5 fills it fully (low 9.8).
const FVG_ROWS = [
  [9.0, 10.0, 8.0, 9.5],
  [10.0, 13.0, 9.5, 12.5],
  [12.5, 14.0, 12.0, 13.5],
  [13.5, 14.0, 12.2, 13.8],
  [13.8, 13.9, 10.4, 11.0],
  [11.0, 12.3, 9.8, 10.2],
];
const FVG_CANDLES = makeCandles(FVG_ROWS);

// Order block: 20 quiet bars (ATR ~1), then a bearish candle at bar 20 followed by
// a 2-bar impulse up. Confirmed at bar 22 (L=2). Bar 24 wicks into the zone
// (low 100.2 <= 100.6) but closes above the bottom (101.8); bar 26 closes through
// the bottom (99.2 < 99.4).
function makeObRows() {
  const rows = [];
  for (let i = 0; i < 20; i += 1) {
    const base = 100 + (i % 2 === 0 ? 0 : 0.15);
    rows.push([base, base + 0.5, base - 0.5, base + (i % 2 === 0 ? 0.1 : -0.05)]);
  }
  // bar 20: bearish candle (OB)
  rows.push([100.3, 100.6, 99.4, 99.6]);
  // bar 21: impulse up
  rows.push([99.7, 101.3, 99.6, 101.2]);
  // bar 22: continuation -> closes 2.7 above bar 20 close (>= ATR*1.5)
  rows.push([101.2, 102.6, 101.0, 102.3]);
  // bar 23: holds above the zone
  rows.push([102.3, 103.0, 101.4, 102.6]);
  // bar 24: wick into the zone, close above bottom
  rows.push([102.6, 102.9, 100.2, 101.8]);
  // bar 25: holds
  rows.push([101.8, 102.4, 100.9, 101.4]);
  // bar 26: closes through the zone bottom
  rows.push([101.4, 101.6, 99.0, 99.2]);
  // bar 27: outside
  rows.push([99.2, 99.6, 98.6, 98.9]);
  return rows;
}
const OB_CANDLES = makeCandles(makeObRows());

// Swing structure fixture (strength 2):
// pivot high at bar 2 (12.5) confirmed at bar 4; pivot low at bar 4 (10.4) confirmed at bar 6.
// bar 7 closes above 12.5 -> CHoCH bullish (first break from neutral, IND-19); bar 9 closes below 10.4 -> CHoCH bearish.
const SWING_ROWS = [
  [10.0, 10.5, 9.5, 10.0],
  [10.0, 11.5, 9.9, 11.0],
  [11.0, 12.5, 11.0, 12.0],
  [11.8, 11.8, 10.9, 11.4],
  [11.2, 11.2, 10.4, 10.8],
  [10.8, 11.0, 10.6, 10.7],
  [10.9, 11.4, 10.8, 11.2],
  [11.5, 12.9, 11.5, 12.7],
  [12.7, 13.2, 12.3, 13.0],
  [13.0, 13.1, 10.1, 10.2],
  [10.2, 10.4, 9.6, 9.9],
];
const SWING_CANDLES = makeCandles(SWING_ROWS);

// ── FVG ──────────────────────────────────────────────────────────────────

test('FVG: bullish 3-candle gap zone bounds, start bar and detection bar', () => {
  const d = smc.detectFVG(FVG_CANDLES, { minGap: 0, fillPct: 100 });
  const bulls = d.zones.filter((z) => z.kind === 'fvg' && z.direction === 'bullish');
  assert.equal(bulls.length, 1);
  const z = bulls[0];
  assert.equal(z.topPrice, 12.0);
  assert.equal(z.bottomPrice, 10.0);
  assert.equal(z.startBar, 1);
  assert.equal(z.startTime, FVG_CANDLES[1].time);
  assert.equal(z.createdBar, 2);
  assert.equal(z.createdTime, FVG_CANDLES[2].time);
  assert.equal(d.series.createdBull[2], 1);
  assert.equal(d.series.createdBull[1], 0, 'zone must not exist before the third candle closes');
});

test('FVG: full fill (100%) vs midpoint fill (50%) mitigation timing', () => {
  const full = smc.detectFVG(FVG_CANDLES, { minGap: 0, fillPct: 100 });
  assert.equal(full.series.enterBull[3], 0);
  assert.equal(full.series.enterBull[4], 1, 'bar 4 trades into [10,12]');
  assert.equal(full.series.mitigatedBull[4], 0, 'bar 4 does not reach the full fill at 10.0');
  assert.equal(full.series.mitigatedBull[5], 1, 'bar 5 low 9.8 fills the zone');
  const zFull = full.zones.find((z) => z.direction === 'bullish');
  assert.equal(zFull.status, 'mitigated');
  assert.equal(zFull.mitigatedAtBar, 5);

  const half = smc.detectFVG(FVG_CANDLES, { minGap: 0, fillPct: 50 });
  assert.equal(half.series.mitigatedBull[4], 1, '50% fill triggers at 11.0, bar 4 low is 10.4');
  assert.equal(half.series.mitigatedBull[3], 0);
  const zHalf = half.zones.find((z) => z.direction === 'bullish');
  assert.equal(zHalf.mitigatedAtBar, 4);
});

test('FVG: min gap size filter (ATR multiple and % of price)', () => {
  // Gap = 2.0 on close 13.5 => 14.81% of price.
  assert.equal(smc.detectFVG(FVG_CANDLES, { minGapMode: 'percent', minGap: 10, fillPct: 100 }).zones.filter((z) => z.direction === 'bullish').length, 1);
  assert.equal(smc.detectFVG(FVG_CANDLES, { minGapMode: 'percent', minGap: 20, fillPct: 100 }).zones.filter((z) => z.direction === 'bullish').length, 0);
  // A zone created after enough bars has an ATR: build a long flat prelude, then the gap.
  const prelude = makeCandles(Array.from({ length: 20 }, () => [100, 100.4, 99.6, 100]));
  const shifted = makeCandles(FVG_ROWS, prelude[prelude.length - 1].time + STEP_MS).map((c, i) => ({ ...c, time: prelude[prelude.length - 1].time + (i + 1) * STEP_MS }));
  const withPrelude = [...prelude, ...shifted];
  const kept = smc.detectFVG(withPrelude, { minGapMode: 'atr', minGap: 0.05, fillPct: 100 }).zones.filter((z) => z.direction === 'bullish' && z.startTime === shifted[1].time);
  const filtered = smc.detectFVG(withPrelude, { minGapMode: 'atr', minGap: 50, fillPct: 100 }).zones.filter((z) => z.direction === 'bullish' && z.startTime === shifted[1].time);
  assert.equal(kept.length, 1, 'tiny ATR multiple keeps the gap');
  assert.equal(filtered.length, 0, 'huge ATR multiple filters it out');
});

test('FVG: max active zones bounds memory (oldest expires)', () => {
  // Steady uptrend with a gap on nearly every candle.
  const rows = [];
  let p = 100;
  for (let i = 0; i < 80; i += 1) {
    const open = p;
    const close = p + 1.5;
    rows.push([open, Math.max(open, close) + 0.1, open - 0.05, close]);
    p = close + 0.6; // open next candle above the previous high -> gap
  }
  const d = smc.detectFVG(makeCandles(rows), { minGap: 0, fillPct: 100, maxZones: 3 });
  assert.ok(d.zones.length > 3);
  assert.ok(d.zones.some((z) => z.status === 'expired'), 'older zones expire');
  for (let i = 0; i < d.series.activeBull.length; i += 1) assert.ok(d.series.activeBull[i] <= 3, `active count at bar ${i}`);
  const expired = d.zones.filter((z) => z.status === 'expired');
  assert.equal(expired.length, d.zones.length - 3 - d.zones.filter((z) => z.status === 'mitigated').length);
});

test('FVG: bearish gap mirror', () => {
  const rows = [
    [10.5, 11.0, 9.5, 10.0],
    [10.0, 10.2, 8.0, 8.5],
    [8.5, 8.6, 7.0, 7.2], // low[0]=9.5 > high[2]=8.6 -> bearish FVG [8.6, 9.5]
    [7.2, 8.05, 6.9, 7.0], // high 8.05 stays below the zone and avoids a second gap
    [7.0, 9.6, 7.0, 9.4], // high trades into the zone and reaches 9.6 >= 9.5 -> mitigated
  ];
  const d = smc.detectFVG(makeCandles(rows), { minGap: 0, fillPct: 100 });
  const bears = d.zones.filter((z) => z.direction === 'bearish');
  assert.equal(bears.length, 1);
  assert.equal(bears[0].topPrice, 9.5);
  assert.equal(bears[0].bottomPrice, 8.6);
  assert.equal(bears[0].startBar, 1);
  assert.equal(bears[0].createdBar, 2);
  assert.equal(d.series.enterBear[4], 1);
  assert.equal(d.series.mitigatedBear[4], 1);
  assert.equal(bears[0].status, 'mitigated');
});

// ── Order Blocks ─────────────────────────────────────────────────────────

test('Order Block: confirmed only after the impulse window (no look-ahead)', () => {
  const d = smc.detectOrderBlocks(OB_CANDLES, { impulseMult: 1.5, lookaheadBars: 2, mitigationMode: 'wick' });
  const ob = d.zones.find((z) => z.kind === 'ob' && z.direction === 'bullish' && z.startBar === 20);
  assert.ok(ob, 'bullish OB at bar 20 exists');
  assert.equal(ob.topPrice, 100.6);
  assert.equal(ob.bottomPrice, 99.4);
  assert.equal(ob.startBar, 20);
  assert.equal(ob.startTime, OB_CANDLES[20].time);
  assert.equal(ob.createdBar, 22);
  assert.equal(ob.createdTime, OB_CANDLES[22].time);
  assert.equal(d.series.confirmedBull[22], 1);
  // Bars 20, 21 (before confirmation) must not know about the zone.
  assert.equal(d.series.confirmedBull[20], 0);
  assert.equal(d.series.confirmedBull[21], 0);
  assert.equal(d.series.activeBull[21], 0);
  // Truncating the series before confirmation yields no such zone at all.
  const early = smc.detectOrderBlocks(OB_CANDLES.slice(0, 22), { impulseMult: 1.5, lookaheadBars: 2 });
  assert.equal(early.zones.filter((z) => z.startBar === 20).length, 0);
  const confirmed = smc.detectOrderBlocks(OB_CANDLES.slice(0, 23), { impulseMult: 1.5, lookaheadBars: 2 });
  assert.equal(confirmed.zones.filter((z) => z.startBar === 20).length, 1);
});

test('Order Block: wick-touch vs close-through mitigation', () => {
  const wick = smc.detectOrderBlocks(OB_CANDLES, { impulseMult: 1.5, lookaheadBars: 2, mitigationMode: 'wick' });
  const obW = wick.zones.find((z) => z.kind === 'ob' && z.startBar === 20);
  assert.equal(wick.series.enterBull[24], 1, 'bar 24 wick enters the zone');
  assert.equal(wick.series.mitigatedBull[24], 1, 'a wick touch mitigates in wick mode');
  assert.equal(obW.mitigatedAtBar, 24);
  assert.equal(obW.status, 'mitigated');

  const closeMode = smc.detectOrderBlocks(OB_CANDLES, { impulseMult: 1.5, lookaheadBars: 2, mitigationMode: 'close' });
  const obC = closeMode.zones.find((z) => z.kind === 'ob' && z.startBar === 20);
  assert.equal(closeMode.series.mitigatedBull[24], 0, 'close 101.8 does not close through the zone');
  assert.equal(closeMode.series.activeBull[24], 1, 'zone stays active after a wick in close mode');
  assert.equal(closeMode.series.mitigatedBull[26], 1, 'bar 26 closes below the zone bottom');
  assert.equal(obC.mitigatedAtBar, 26);
});

test('Order Block: impulse threshold filters weak moves', () => {
  const d = smc.detectOrderBlocks(OB_CANDLES, { impulseMult: 50, lookaheadBars: 2 });
  assert.equal(d.zones.filter((z) => z.startBar === 20).length, 0);
});

test('Order Block: bearish mirror and zero cap', () => {
  const base = Array.from({ length: 20 }, () => [100, 100.5, 99.5, 100]);
  const rows = [
    ...base,
    [99.6, 100.6, 99.4, 100.4], // bullish candle before down impulse
    [100.3, 100.4, 98.7, 98.8],
    [98.8, 98.9, 97.4, 97.7], // close 2.7 below bar 20 close
    [97.7, 98.2, 97.0, 98.0],
    [98.0, 100.7, 97.9, 100.2], // wick into zone above bottom 100.6
  ];
  const candles = makeCandles(rows);
  const d = smc.detectOrderBlocks(candles, { impulseMult: 1.5, lookaheadBars: 2, mitigationMode: 'wick' });
  const ob = d.zones.find((z) => z.direction === 'bearish' && z.startBar === 20);
  assert.ok(ob);
  assert.equal(ob.topPrice, 100.6);
  assert.equal(ob.bottomPrice, 99.4);
  assert.equal(ob.createdBar, 22);
  assert.equal(d.series.confirmedBear[22], 1);
  assert.equal(d.series.enterBear[24], 1);
  assert.equal(d.series.mitigatedBear[24], 1);
});

// ── Swing Structure / BOS / CHoCH ───────────────────────────────────────

test('Swing structure: pivots confirm `strength` bars later (no peeking)', () => {
  const before = smc.detectSwingStructure(SWING_CANDLES.slice(0, 4), { strength: 2 });
  assert.equal(before.series.swingHigh.filter((v) => v != null).length, 0, 'pivot at bar 2 is not confirmed with only bars 0..3');
  const after = smc.detectSwingStructure(SWING_CANDLES.slice(0, 5), { strength: 2 });
  assert.equal(after.series.swingHigh[4], 12.5);
  assert.equal(after.series.swingLow[6], undefined);
  const full = smc.detectSwingStructure(SWING_CANDLES, { strength: 2 });
  assert.equal(full.series.swingLow[6], 10.4);
});

test('Swing structure: BOS continues the bias, CHoCH flips it', () => {
  const d = smc.detectSwingStructure(SWING_CANDLES, { strength: 2 });
  const s = d.series;
  assert.equal(s.bias[6], 'neutral');
  assert.equal(s.chochBull[7], 1, 'close 12.7 breaks the confirmed swing high 12.5 (first break from neutral = CHoCH, IND-19)');
  assert.equal(s.bosBull[7], 0);
  assert.equal(s.bias[7], 'bullish');
  assert.equal(s.biasValue[7], 1);
  assert.equal(s.bosBull[8], 0, 'a break fires once per swing level');
  assert.equal(s.chochBear[9], 1, 'close 10.2 breaks the swing low while bullish');
  assert.equal(s.bias[9], 'bearish');
  assert.equal(s.biasValue[9], -1);
  assert.equal(s.chochBear[10], 0, 'no repeated CHoCH while already below the level');
  assert.equal(s.bosBear[9], 0);
});

test('Liquidity sweep: wick beyond a confirmed swing and close back inside', () => {
  const rows = [
    ...SWING_ROWS.slice(0, 7),
    [10.7, 11.5, 10.1, 10.9], // low 10.1 < last swing low 10.4, close 10.9 > 10.4 -> bullish sweep
  ];
  const candles = makeCandles(rows);
  const st = smc.detectSwingStructure(candles, { strength: 2 });
  assert.equal(st.series.lastLow[7], 10.4);
  const sw = smc.detectLiquiditySweep(candles, st);
  assert.equal(sw.series.sweepBull[7], 1);
  assert.equal(sw.series.sweepBear[7], 0);
  // Without sweeping the level nothing fires.
  const plain = smc.detectSwingStructure(SWING_CANDLES, { strength: 2 });
  const sw2 = smc.detectLiquiditySweep(SWING_CANDLES, plain);
  assert.equal(sw2.series.sweepBull[7], 0);
  assert.equal(sw2.series.sweepBear[7], 0);
});

test('Premium / Discount / Equilibrium zones from the last swing range', () => {
  const st = smc.detectSwingStructure(SWING_CANDLES, { strength: 2 });
  // Bars 7-8: last swings 12.5 / 10.4 -> eq 11.45; close 12.7 is premium.
  const prem = smc.detectPremiumDiscount(SWING_CANDLES, st, { zone: 'premium', equilibriumBand: 5 });
  assert.equal(prem.series.zone[7], 'premium');
  assert.equal(prem.series.match[7], 1);
  assert.equal(prem.series.zone[9], 'discount');
  assert.equal(prem.series.match[9], 0);
  const disc = smc.detectPremiumDiscount(SWING_CANDLES, st, { zone: 'discount', equilibriumBand: 5 });
  assert.equal(disc.series.match[9], 1);
  // Equilibrium: close inside the midpoint band (47.5%..52.5% of range).
  const rows = [...SWING_ROWS.slice(0, 7), [11.5, 11.7, 11.0, 11.5]];
  const eqCandles = makeCandles(rows);
  const eqSt = smc.detectSwingStructure(eqCandles, { strength: 2 });
  const eq = smc.detectPremiumDiscount(eqCandles, eqSt, { zone: 'equilibrium', equilibriumBand: 5 });
  assert.equal(eq.series.zone[7], 'equilibrium');
  assert.equal(eq.series.match[7], 1);
});

// ── No look-ahead (causality) across every detector and block ───────────

test('SMC detectors are causal: truncated recompute matches the full-series prefix', () => {
  const candles = randomCandles(180);
  const fvgFull = smc.detectFVG(candles, { minGap: 0, fillPct: 60, maxZones: 8 });
  const obFull = smc.detectOrderBlocks(candles, { impulseMult: 1.2, lookaheadBars: 2, mitigationMode: 'wick', maxZones: 8 });
  const swFull = smc.detectSwingStructure(candles, { strength: 2 });
  const sweepFull = smc.detectLiquiditySweep(candles, swFull).series;
  const pdFull = smc.detectPremiumDiscount(candles, swFull, { zone: 'premium', equilibriumBand: 5 }).series;

  for (const k of [20, 55, 99, 140, 179]) {
    const slice = candles.slice(0, k + 1);
    const fvgK = smc.detectFVG(slice, { minGap: 0, fillPct: 60, maxZones: 8 });
    for (const key of Object.keys(fvgFull.series)) {
      assert.equal(fvgK.series[key][k], fvgFull.series[key][k], `fvg ${key} @${k}`);
      assert.deepEqual(fvgK.series[key].slice(0, k + 1), fvgFull.series[key].slice(0, k + 1), `fvg ${key} prefix @${k}`);
    }
    const obK = smc.detectOrderBlocks(slice, { impulseMult: 1.2, lookaheadBars: 2, mitigationMode: 'wick', maxZones: 8 });
    for (const key of Object.keys(obFull.series)) {
      assert.deepEqual(obK.series[key], obFull.series[key].slice(0, k + 1), `ob ${key} @${k}`);
    }
    const swK = smc.detectSwingStructure(slice, { strength: 2 });
    for (const key of Object.keys(swFull.series)) {
      assert.deepEqual(swK.series[key], swFull.series[key].slice(0, k + 1), `swing ${key} @${k}`);
    }
    const sweepK = smc.detectLiquiditySweep(slice, swK).series;
    assert.deepEqual(sweepK.sweepBull, sweepFull.sweepBull.slice(0, k + 1));
    assert.deepEqual(sweepK.sweepBear, sweepFull.sweepBear.slice(0, k + 1));
    const pdK = smc.detectPremiumDiscount(slice, swK, { zone: 'premium', equilibriumBand: 5 }).series;
    assert.deepEqual(pdK.zone, pdFull.zone.slice(0, k + 1));
    assert.deepEqual(pdK.match, pdFull.match.slice(0, k + 1));
  }
});

test('SMC detectors bound active zone memory on long random series', () => {
  const candles = randomCandles(400);
  const fvg = smc.detectFVG(candles, { minGap: 0, fillPct: 100, maxZones: 5 });
  assert.ok(Math.max(...fvg.series.activeBull) <= 5);
  assert.ok(Math.max(...fvg.series.activeBear) <= 5);
  const ob = smc.detectOrderBlocks(candles, { impulseMult: 0.5, lookaheadBars: 2, maxZones: 4 });
  assert.ok(Math.max(...ob.series.activeBull) <= 4);
  assert.ok(Math.max(...ob.series.activeBear) <= 4);
});

// ── Indicator Builder integration ───────────────────────────────────────

function pipeline(steps, out = {}, outInput = null) {
  const list = steps.map((s) => ({ id: s.id, type: s.type, params: s.params || {}, inputs: s.inputs || {} }));
  const last = list[list.length - 1].id;
  const output = {
    id: 'out', type: 'OUTPUT',
    params: { style: 'line', label: 'Test', color: '#8b7cff', thickness: 2, lineStyle: 'solid', fillOpacity: 0.15, min: 0, max: 100, ...out },
    inputs: outInput || { input: last },
  };
  return { name: 'SMC Test', steps: [...list, output] };
}

test('Indicator Builder: SMC category and blocks are registered', () => {
  assert.ok(engine.BLOCK_CATEGORIES.includes('SMC'));
  for (const key of ['SMC_FVG', 'SMC_OB', 'SMC_SWING', 'SMC_SWEEP', 'SMC_BOS', 'SMC_BIAS', 'SMC_PREMIUM_DISCOUNT', 'SMC_ZONE_ENTER', 'SMC_ZONE_MITIGATED', 'SMC_ZONE_COUNT']) {
    assert.ok(engine.BLOCK_DEFS[key], `${key} exists`);
    assert.equal(engine.BLOCK_DEFS[key].category, 'SMC');
  }
  const outp = engine.BLOCK_DEFS.OUTPUT.params.find((p) => p.key === 'style');
  assert.ok(outp.options.some((o) => o.value === 'zone'));
});

test('Indicator Builder: zone output validates and returns zones', () => {
  const def = pipeline([
    { id: 'f', type: 'SMC_FVG', params: { minGap: 0, fillPct: 50, maxZones: 20 } },
  ], { style: 'zone', label: 'Bull FVG', fillOpacity: 0.2 }, { input: 'f' });
  const v = engine.validateSteps(def.steps);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const res = engine.computeIndicator(def, FVG_CANDLES);
  assert.equal(res.style, 'zone');
  assert.equal(res.meta.style, 'zone');
  assert.equal(res.nonPrice, false);
  const bulls = res.zones.filter((z) => z.kind === 'fvg' && z.direction === 'bullish');
  assert.equal(bulls.length, 1);
  assert.equal(bulls[0].topPrice, 12);
  assert.equal(bulls[0].bottomPrice, 10);
  assert.equal(bulls[0].mitigatedAtBar, 4);
});

test('Indicator Builder: role rules reject wrong references', () => {
  // Zone output needs a zone step.
  const badOut = pipeline([{ id: 'i', type: 'INPUT', params: { source: 'close' } }], { style: 'zone' }, { input: 'i' });
  let v = engine.validateSteps(badOut.steps);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((m) => /zone-producing step/.test(m)), v.errors.join(' | '));

  // Structure block fed by a zone step.
  const badStruct = pipeline([
    { id: 'f', type: 'SMC_FVG', params: {} },
    { id: 'b', type: 'SMC_BOS', params: {}, inputs: { structure: 'f' } },
  ], { style: 'oscillator' });
  v = engine.validateSteps(badStruct.steps);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((m) => /Swing Structure step/.test(m)), v.errors.join(' | '));

  // Zone block fed by a structure step.
  const badZone = pipeline([
    { id: 's', type: 'SMC_SWING', params: {} },
    { id: 'z', type: 'SMC_ZONE_ENTER', params: {}, inputs: { zone: 's' } },
  ], { style: 'oscillator' });
  v = engine.validateSteps(badZone.steps);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((m) => /zone-producing step/.test(m)), v.errors.join(' | '));

  // Numeric block cannot consume a zone producer.
  const badNumeric = pipeline([
    { id: 'f', type: 'SMC_FVG', params: {} },
    { id: 'e', type: 'EMA', params: { period: 10 }, inputs: { input: 'f' } },
  ]);
  v = engine.validateSteps(badNumeric.steps);
  assert.equal(v.ok, false);
});

test('Indicator Builder: zone-aware blocks compute boolean series from producer state', () => {
  const enter = pipeline([
    { id: 'f', type: 'SMC_FVG', params: { minGap: 0, fillPct: 100 } },
    { id: 'e', type: 'SMC_ZONE_ENTER', params: { direction: 'bullish' }, inputs: { zone: 'f' } },
  ], { style: 'oscillator' });
  assert.equal(engine.validateSteps(enter.steps).ok, true);
  const r1 = engine.computeIndicator(enter, FVG_CANDLES);
  assert.equal(r1.isBoolean, true);
  assert.equal(r1.nonPrice, true);
  assert.deepEqual(r1.values, [null, null, 1, 0, 1, 1]); // IND-02 warmup null; IND-21 enter on creation bar

  const mit = pipeline([
    { id: 'f', type: 'SMC_FVG', params: { minGap: 0, fillPct: 100 } },
    { id: 'm', type: 'SMC_ZONE_MITIGATED', params: { direction: 'bullish' }, inputs: { zone: 'f' } },
  ], { style: 'oscillator' });
  const r2 = engine.computeIndicator(mit, FVG_CANDLES);
  assert.deepEqual(r2.values, [null, null, 0, 0, 0, 1]);

  const count = pipeline([
    { id: 'f', type: 'SMC_FVG', params: { minGap: 0, fillPct: 100 } },
    { id: 'c', type: 'SMC_ZONE_COUNT', params: { direction: 'bullish', condition: '>=', count: 1 }, inputs: { zone: 'f' } },
  ], { style: 'oscillator' });
  const r3 = engine.computeIndicator(count, FVG_CANDLES);
  assert.deepEqual(r3.values, [null, null, 1, 1, 1, 0]);
});

test('Indicator Builder: structure blocks (BOS, CHoCH, bias, sweep, premium/discount)', () => {
  const def = pipeline([
    { id: 's', type: 'SMC_SWING', params: { strength: 2 } },
    { id: 'bos', type: 'SMC_BOS', params: { event: 'bos', direction: 'bullish' }, inputs: { structure: 's' } },
    { id: 'cho', type: 'SMC_BOS', params: { event: 'choch', direction: 'bearish' }, inputs: { structure: 's' } },
    { id: 'bias', type: 'SMC_BIAS', params: { bias: 'bearish' }, inputs: { structure: 's' } },
    { id: 'sw', type: 'SMC_SWEEP', params: { direction: 'both' }, inputs: { structure: 's' } },
    { id: 'pd', type: 'SMC_PREMIUM_DISCOUNT', params: { zone: 'premium', equilibriumBand: 5 }, inputs: { structure: 's' } },
  ], { style: 'oscillator' });
  assert.equal(engine.validateSteps(def.steps).ok, true);
  const out = (id) => {
    const d2 = { ...def, steps: [...def.steps.slice(0, -1), { id: 'out', type: 'OUTPUT', params: { style: 'oscillator', label: id, color: '#fff' }, inputs: { input: id } }] };
    return engine.computeIndicator(d2, SWING_CANDLES).values;
  };
  const bos = out('bos');
  assert.equal(bos[7], 0, 'first break from neutral is CHoCH, not BOS (IND-19)');
  const cho = out('cho');
  assert.equal(cho[9], 1);
  assert.equal(cho[8], 0);
  const bias = out('bias');
  assert.equal(bias[8], 0);
  assert.equal(bias[9], 1);
  assert.equal(bias[10], 1);
  const pd = out('pd');
  assert.equal(pd[7], 1);
  assert.equal(pd[9], 0);
  // The structure step itself outputs the bias line: +1 bullish, -1 bearish, 0 neutral.
  const biasLine = pipeline([{ id: 's', type: 'SMC_SWING', params: { strength: 2 } }], { style: 'oscillator' }, { input: 's' });
  const bl = engine.computeIndicator(biasLine, SWING_CANDLES);
  assert.equal(bl.values[6], 0);
  assert.equal(bl.values[7], 1);
  assert.equal(bl.values[9], -1);
  assert.equal(bl.nonPrice, true);
});

test('Indicator Builder: cached compute matches direct compute for SMC', () => {
  const def = pipeline([{ id: 'f', type: 'SMC_FVG', params: { minGap: 0, fillPct: 50 } }], { style: 'zone' }, { input: 'f' });
  const a = engine.computeIndicatorCached(def, FVG_CANDLES);
  const b = engine.computeIndicatorCached(def, FVG_CANDLES);
  assert.equal(b.cached, true);
  assert.deepEqual(a.zones, b.zones);
});

test('Indicator Builder: Pine export is an honest notice for SMC pipelines, normal otherwise', () => {
  const smcDef = pipeline([{ id: 'f', type: 'SMC_FVG', params: {} }], { style: 'zone' }, { input: 'f' });
  const code = engine.generatePine(smcDef);
  assert.match(code, /Smart Money Concepts/);
  assert.match(code, /not available/);
  const normal = pipeline([
    { id: 'i', type: 'INPUT', params: { source: 'close' } },
    { id: 'e', type: 'EMA', params: { period: 10 }, inputs: { input: 'i' } },
  ]);
  const pine = engine.generatePine(normal);
  assert.match(pine, /indicator\("SMC Test"/);
  assert.doesNotMatch(pine, /not available/);
});

// ── Strategy Builder blocks ─────────────────────────────────────────────

function evalBlockAt(candles, type, params = {}) {
  return evaluateBlock({ type, params }, { candles5m: candles, _logMsgs: [] });
}

test('Strategy blocks: FVG price / mitigated / count', () => {
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 4), 'SMC_FVG_PRICE', { direction: 'bullish', minGap: 0, fillPct: 100 }), false);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 5), 'SMC_FVG_PRICE', { direction: 'bullish', minGap: 0, fillPct: 100 }), true);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 5), 'SMC_FVG_PRICE', { direction: 'bearish', minGap: 0, fillPct: 100 }), false);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 5), 'SMC_FVG_MITIGATED', { direction: 'bullish', minGap: 0, fillPct: 100 }), false);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 6), 'SMC_FVG_MITIGATED', { direction: 'bullish', minGap: 0, fillPct: 100 }), true);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 3), 'SMC_FVG_COUNT', { direction: 'bullish', condition: '>=', count: 1, minGap: 0, fillPct: 100 }), true);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 2), 'SMC_FVG_COUNT', { direction: 'bullish', condition: '>=', count: 1, minGap: 0, fillPct: 100 }), false);
  assert.equal(evalBlockAt(FVG_CANDLES.slice(0, 6), 'SMC_FVG_COUNT', { direction: 'bullish', condition: '>=', count: 1, minGap: 0, fillPct: 100 }), false);
});

test('Strategy blocks: Order Block price / confirmed / mitigated (no look-ahead)', () => {
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 22), 'SMC_OB_CONFIRMED', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 }), false);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 23), 'SMC_OB_CONFIRMED', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 }), true);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 23), 'SMC_OB_CONFIRMED', { direction: 'bearish', impulseMult: 1.5, confirmBars: 2 }), false);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 24), 'SMC_PRICE_IN_OB', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 }), false);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 25), 'SMC_PRICE_IN_OB', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 }), true);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 25), 'SMC_OB_MITIGATED', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'wick' }), true);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 25), 'SMC_OB_MITIGATED', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'close' }), false);
  assert.equal(evalBlockAt(OB_CANDLES.slice(0, 27), 'SMC_OB_MITIGATED', { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'close' }), true);
});

test('Strategy blocks: BOS, CHoCH, bias, sweep, premium/discount', () => {
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 7), 'SMC_BOS', { direction: 'bullish', strength: 2 }), false);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 8), 'SMC_CHOCH', { direction: 'bullish', strength: 2 }), true);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 8), 'SMC_BOS', { direction: 'bearish', strength: 2 }), false);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 9), 'SMC_CHOCH', { direction: 'bearish', strength: 2 }), false);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 10), 'SMC_CHOCH', { direction: 'bearish', strength: 2 }), true);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 8), 'SMC_STRUCTURE_BIAS', { bias: 'bullish', strength: 2 }), true);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 8), 'SMC_STRUCTURE_BIAS', { bias: 'bearish', strength: 2 }), false);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 10), 'SMC_STRUCTURE_BIAS', { bias: 'bearish', strength: 2 }), true);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 8), 'SMC_PREMIUM_DISCOUNT', { zone: 'premium', strength: 2, equilibriumBand: 5 }), true);
  assert.equal(evalBlockAt(SWING_CANDLES.slice(0, 10), 'SMC_PREMIUM_DISCOUNT', { zone: 'discount', strength: 2, equilibriumBand: 5 }), true);

  const sweepRows = [...SWING_ROWS.slice(0, 7), [10.7, 11.5, 10.1, 10.9]];
  const sweepCandles = makeCandles(sweepRows);
  assert.equal(evalBlockAt(sweepCandles.slice(0, 7), 'SMC_LIQUIDITY_SWEEP', { direction: 'bullish', strength: 2 }), false);
  assert.equal(evalBlockAt(sweepCandles, 'SMC_LIQUIDITY_SWEEP', { direction: 'bullish', strength: 2 }), true);
  assert.equal(evalBlockAt(sweepCandles, 'SMC_LIQUIDITY_SWEEP', { direction: 'bearish', strength: 2 }), false);
});

test('Strategy blocks: condition chains & missing candles never throw or pass silently', () => {
  const { evaluateConditionBlocks } = strategyBot.__test;
  const ind = { candles5m: OB_CANDLES.slice(0, 25), _logMsgs: [] };
  const ok = evaluateConditionBlocks([
    { type: 'SMC_OB_MITIGATED', params: { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'wick' } },
    { type: 'SMC_PRICE_IN_OB', params: { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 }, operator: 'AND' },
  ], ind);
  assert.equal(ok, true);
  const empty = { candles5m: [], _logMsgs: [] };
  assert.equal(evaluateBlock({ type: 'SMC_BOS', params: { direction: 'bullish' } }, empty), false);
  assert.equal(evaluateBlock({ type: 'SMC_FVG_PRICE', params: {} }, { _logMsgs: [] }), false);
});

test('Strategy blocks: unknown SMC type fails closed', () => {
  assert.equal(evaluateBlock({ type: 'SMC_NOT_A_BLOCK', params: {} }, { candles5m: SWING_CANDLES, _logMsgs: [] }), false);
});

test.after(() => smc.clearSmcCache());
