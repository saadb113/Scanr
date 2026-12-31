'use strict';
// Family E chart indicators (Altrady SMC/structure approximations):
// hand-known swing/FVG/OB/BOS/sweep/ORB values, registry shape, and
// NaN-freedom on flat / forex-scale / random data. Candle time is unix
// seconds (hourly unless a test sets explicit day timestamps).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
let IND;
test.before(async () => {
  const mod = await import(pathToFileURL(
    path.join(root, 'frontend/src/components/chart/indicatorsSmc.js'),
  ).href);
  IND = mod.INDICATORS_SMC;
});

const BASE = Date.UTC(2024, 0, 2) / 1000; // a Tuesday
const candle = (i, open, high, low, close, volume = 1000) => ({
  time: BASE + i * 3600, open, high, low, close, volume,
});
const at = (time, open, high, low, close, volume = 1000) => ({
  time, open, high, low, close, volume,
});
// [open, high, low, close] rows -> hourly candles
const rows = (list, volume = 1000) => list.map(
  ([o, h, l, c], i) => candle(i, o, h, l, c, volume),
);
const flat = (n = 300, price = 100, volume = 1000) => Array.from(
  { length: n }, (_, i) => candle(i, price, price, price, price, volume),
);
const line = (n, fn, volume = 1000) => Array.from({ length: n }, (_, i) => {
  const p = fn(i);
  return candle(i, p, p, p, p, volume);
});
const walk = (n = 400, start = 100, scale = 1, volume = 1000) => {
  let seed = 123456789;
  const rnd = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 0x100000000; };
  const out = [];
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    // Trending walk with small wicks: gentle walks never satisfy the
    // backend OB impulse (>= 1.5 ATR in 2 bars), so registry validity
    // needs bars that actually displace.
    const close = Math.max(scale * 0.01, open + (rnd() - 0.42) * 2.5 * scale);
    out.push(candle(i, open, Math.max(open, close) + rnd() * 0.5 * scale,
      Math.min(open, close) - rnd() * 0.5 * scale, close, volume === 0 ? 0 : volume * (0.5 + rnd())));
    price = close;
  }
  return out;
};

function run(id, candles, overrides = {}) {
  const def = IND[id];
  assert.ok(def, `missing indicator ${id}`);
  const inputs = {};
  for (const input of def.inputs) inputs[input.key] = input.def;
  return def.compute(candles, { ...inputs, ...overrides });
}
const series = (id, candles, overrides, key) => {
  const out = run(id, candles, overrides);
  const s = key ? out.series.find((x) => x.key === key) : out.series[0];
  assert.ok(s, `${id} missing series ${key}`);
  return s;
};
const approx = (actual, expected, tol = 1e-9, label = '') => {
  assert.ok(actual != null && Number.isFinite(actual), `${label} not finite: ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol, `${label} actual=${actual} expected=${expected}`);
};

const EXPECTED_IDS = [
  'autoFib', 'autoFibChannel', 'autoSpeedFan', 'autoGann', 'autoSRZones',
  'autoTrendlines', 'displacement', 'equilibrium', 'imbalances',
  'judasSwing', 'keyLevels', 'liquidity', 'marketStructure', 'orderBlocks',
  'powerOfThree', 'smartMoney', 'supplyDemand', 'trendlineLiquidity',
  'vwSR', 'divergenceInd', 'effortVsResult', 'rangeChop', 'rsiStochObOs',
  'previousCandleOutliers', 'orb',
];
const PANE_IDS = ['displacement', 'powerOfThree', 'divergenceInd',
  'effortVsResult', 'rangeChop', 'rsiStochObOs'];

test('registry shape: ids, categories, approximation wording, guides/range', () => {
  assert.deepEqual(Object.keys(IND).sort(), [...EXPECTED_IDS].sort());
  const candles = walk(400);
  for (const [id, def] of Object.entries(IND)) {
    assert.ok(def.label && def.short && def.description, id);
    assert.ok(['Price Action', 'Support & Resistance', 'Pattern Recognition']
      .includes(def.category), `${id} category ${def.category}`);
    assert.ok(def.description.startsWith('Scanr approximation of Altrady '),
      `${id} description: ${def.description}`);
    assert.equal(def.pane, PANE_IDS.includes(id), `${id} pane`);
    assert.ok(Array.isArray(def.inputs) && def.inputs.length >= 1, id);
    const out = run(id, candles);
    assert.ok(Array.isArray(out.series) && out.series.length >= 1, id);
    assert.ok(Array.isArray(out.guides)
      && out.guides.every((g) => Number.isFinite(g)), `${id} guides`);
    assert.ok(out.range === null
      || (Number.isFinite(out.range.minValue)
        && Number.isFinite(out.range.maxValue)
        && out.range.minValue < out.range.maxValue), `${id} range`);
    assert.ok(out.series.some((s) => s.data.some((v) => v != null)),
      `${id} never valid on 400 bars`);
    for (const s of out.series) {
      assert.equal(s.data.length, candles.length, `${id}/${s.key} alignment`);
      assert.ok(['line', 'hist'].includes(s.kind), `${id}/${s.key} kind`);
      if (s.colors) assert.equal(s.colors.length, candles.length, `${id}/${s.key} colors`);
    }
  }
});

// Swing low 100 at bar 2, swing high 200 at bar 6 (strength 2: the high
// confirms at bar 8, the low at bar 4).
const swingCandles = () => rows([
  [115, 120, 110, 115], [110, 115, 105, 110], [105, 112, 100, 105],
  [120, 130, 115, 125], [140, 150, 130, 145], [170, 180, 160, 175],
  [190, 200, 185, 195], [180, 190, 170, 175], [175, 185, 165, 170],
  [170, 180, 160, 165],
]);

test('autoFib: levels from known swing 100 -> 200, null until both pivots confirm', () => {
  const candles = swingCandles();
  const out = run('autoFib', candles, { strength: 2 });
  const byKey = Object.fromEntries(out.series.map((s) => [s.key, s.data]));
  assert.equal(byKey.fib500[7], null); // high pivot not yet confirmed
  approx(byKey.fib000[8], 200, 1e-12, 'fib 0');
  approx(byKey.fib236[8], 176.4, 1e-9, 'fib .236');
  approx(byKey.fib382[8], 161.8, 1e-9, 'fib .382');
  approx(byKey.fib500[8], 150, 1e-12, 'fib .5');
  approx(byKey.fib618[8], 138.2, 1e-9, 'fib .618');
  approx(byKey.fib786[8], 121.4, 1e-9, 'fib .786');
  approx(byKey.fib1000[8], 100, 1e-12, 'fib 1');
});

test('equilibrium: premium/discount lines of the 100..200 swing range', () => {
  const candles = swingCandles();
  const get = (key) => series('equilibrium', candles, { strength: 2 }, key).data;
  assert.equal(get('equilibrium')[7], null);
  approx(get('rangeTop')[8], 200, 1e-12, 'top');
  approx(get('premium75')[8], 175, 1e-12, '75%');
  approx(get('equilibrium')[8], 150, 1e-12, 'mid');
  approx(get('discount25')[8], 125, 1e-12, '25%');
  approx(get('rangeBottom')[8], 100, 1e-12, 'bottom');
});

test('autoSpeedFan / autoGann: exact rays from the 100@2 -> 200@6 leg', () => {
  const candles = swingCandles();
  // Fan rays through (6, 166.67/150/133.33) from (2, 100): at bar 8 they
  // are 200 / 175 / 150.
  approx(series('autoSpeedFan', candles, { strength: 2 }, 'fan0').data[8], 200, 1e-9, 'fan 1/3');
  approx(series('autoSpeedFan', candles, { strength: 2 }, 'fan1').data[8], 175, 1e-9, 'fan 1/2');
  approx(series('autoSpeedFan', candles, { strength: 2 }, 'fan2').data[8], 150, 1e-9, 'fan 2/3');
  assert.equal(series('autoSpeedFan', candles, { strength: 2 }, 'fan1').data[7], null);
  // Gann 1x1 slope = 100/4 = 25/bar from (2, 100).
  approx(series('autoGann', candles, { strength: 2 }, 'gann0').data[8], 137.5, 1e-9, 'gann 1x4');
  approx(series('autoGann', candles, { strength: 2 }, 'gann1').data[8], 175, 1e-9, 'gann 1x2');
  approx(series('autoGann', candles, { strength: 2 }, 'gann2').data[8], 250, 1e-9, 'gann 1x1');
  approx(series('autoGann', candles, { strength: 2 }, 'gann3').data[8], 400, 1e-9, 'gann 2x1');
  approx(series('autoGann', candles, { strength: 2 }, 'gann4').data[8], 700, 1e-9, 'gann 4x1');
});

// Pivot lows 90@2 and 100@8; pivot highs 130@5 and 150@12.
const trendCandles = () => rows([
  [105, 110, 100, 105], [100, 105, 95, 100], [95, 100, 90, 95],
  [105, 110, 100, 105], [115, 120, 110, 115], [125, 130, 120, 125],
  [120, 125, 115, 120], [110, 120, 105, 110], [105, 115, 100, 105],
  [115, 120, 110, 115], [125, 130, 120, 125], [135, 140, 130, 135],
  [145, 150, 140, 145], [140, 145, 135, 140], [135, 140, 130, 135],
]);

test('autoTrendlines: support through lows 90@2/100@8 extrapolated', () => {
  const candles = trendCandles();
  const support = series('autoTrendlines', candles, { strength: 2 }, 'support').data;
  assert.equal(support[9], null); // second low confirms at bar 10
  approx(support[10], 90 + (10 / 6) * 8, 1e-9, 'support@10');
  approx(support[12], 90 + (10 / 6) * 10, 1e-9, 'support@12');
});

test('autoFibChannel: parallel offsets of the swing range from the low trendline', () => {
  const candles = trendCandles();
  // At bar 14 the 150 high is confirmed; range = 150-100 = 50, base
  // trendline (lows 90@2, 100@8) is 110 at bar 14.
  const get = (key) => series('autoFibChannel', candles, { strength: 2 }, key).data;
  approx(get('channel000')[14], 110, 1e-9, 'channel 0');
  approx(get('channel500')[14], 135, 1e-9, 'channel .5');
  approx(get('channel1000')[14], 160, 1e-9, 'channel 1');
});

test('autoSRZones: repeated 110 highs / 90 lows cluster into zones', () => {
  const candles = rows([
    [98, 100, 95, 98], [102, 105, 98, 102], [106, 110, 102, 106],
    [102, 105, 98, 102], [97, 100, 92, 97], [93, 95, 90, 93],
    [97, 100, 92, 97], [102, 105, 98, 102], [106, 110, 102, 106],
    [102, 105, 98, 102], [97, 100, 92, 97], [93, 95, 90, 93],
    [97, 100, 92, 97], [102, 105, 98, 102],
  ]);
  const opts = { strength: 2, atrPeriod: 2, toleranceAtr: 0.1 };
  approx(series('autoSRZones', candles, opts, 'resistanceMid').data[13], 110, 1e-12, 'res mid');
  approx(series('autoSRZones', candles, opts, 'supportMid').data[13], 90, 1e-12, 'sup mid');
  const resTop = series('autoSRZones', candles, opts, 'resistanceTop').data[13];
  const resBottom = series('autoSRZones', candles, opts, 'resistanceBottom').data[13];
  assert.ok(resTop > 110 && resBottom < 110, `resistance zone ${resBottom}..${resTop}`);
});

test('imbalances: bullish FVG [100,110], partial fill survives, full fill mitigates', () => {
  const candles = rows([
    [95, 100, 90, 95], [105, 115, 100, 112], [112, 120, 110, 118],
    [118, 122, 105, 120], [120, 121, 99, 110], [110, 115, 104, 112],
  ]);
  const opts = { atrPeriod: 2 };
  approx(series('imbalances', candles, opts, 'bullTop').data[2], 110, 1e-12, 'fvg top');
  approx(series('imbalances', candles, opts, 'bullBottom').data[2], 100, 1e-12, 'fvg bottom');
  approx(series('imbalances', candles, opts, 'createdBull').data[2], 105, 1e-12, 'created marker');
  approx(series('imbalances', candles, opts, 'bullTop').data[3], 110, 1e-12, 'partial fill keeps zone');
  assert.equal(series('imbalances', candles, opts, 'mitigated').data[3], null);
  approx(series('imbalances', candles, opts, 'mitigated').data[4], 110, 1e-12, 'mitigated marker');
  assert.equal(series('imbalances', candles, opts, 'bullTop').data[5], null);
  // Min-gap filter: gap 10 < 1.0 * ATR(15) rejects the zone.
  assert.equal(series('imbalances', candles, { atrPeriod: 2, minGap: 1 }, 'bullTop').data[2], null);
});

test('imbalances: bearish FVG [90,100]', () => {
  const candles = rows([
    [105, 110, 100, 105], [95, 100, 85, 88], [88, 90, 80, 82],
  ]);
  const opts = { atrPeriod: 2 };
  approx(series('imbalances', candles, opts, 'bearTop').data[2], 100, 1e-12, 'bear top');
  approx(series('imbalances', candles, opts, 'bearBottom').data[2], 90, 1e-12, 'bear bottom');
  approx(series('imbalances', candles, opts, 'createdBear').data[2], 95, 1e-12, 'created marker');
});

// Bearish candidate at bar 2 (90..102), impulse confirms at bar 4.
const obCandles = () => rows([
  [100, 105, 95, 100], [100, 105, 95, 100], [100, 102, 90, 92],
  [95, 108, 94, 105], [108, 118, 106, 115], [110, 112, 101, 108],
  [108, 110, 104, 106],
]);

test('orderBlocks: bullish OB [90,102] confirmed bar 4, wick mitigation bar 5', () => {
  const candles = obCandles();
  const opts = { atrPeriod: 2 };
  assert.equal(series('orderBlocks', candles, opts, 'bullTop').data[3], null);
  approx(series('orderBlocks', candles, opts, 'bullTop').data[4], 102, 1e-12, 'ob top');
  approx(series('orderBlocks', candles, opts, 'bullBottom').data[4], 90, 1e-12, 'ob bottom');
  approx(series('orderBlocks', candles, opts, 'confirmedBull').data[4], 96, 1e-12, 'confirmed marker');
  approx(series('orderBlocks', candles, opts, 'mitigated').data[5], 108, 1e-12, 'wick mitigation');
  assert.equal(series('orderBlocks', candles, opts, 'bullTop').data[6], null);
  // Close-through mitigation: the wick touch at bar 5 does not mitigate.
  const closeMode = { atrPeriod: 2, mitigation: 'close' };
  approx(series('orderBlocks', candles, closeMode, 'bullTop').data[6], 102, 1e-12, 'close mode survives');
});

test('marketStructure: CHoCH from neutral, then BOS with the bias', () => {
  const candles = rows([
    [95, 100, 90, 95], [100, 105, 95, 100], [105, 110, 100, 105],
    [100, 105, 95, 100], [98, 102, 92, 98], [105, 115, 100, 112],
    [115, 120, 110, 115], [120, 125, 115, 120], [125, 130, 120, 125],
    [120, 125, 115, 120], [118, 122, 112, 118], [125, 135, 120, 132],
  ]);
  const opts = { strength: 2 };
  approx(series('marketStructure', candles, opts, 'swingHigh').data[4], 110, 1e-12, 'swing high');
  approx(series('marketStructure', candles, opts, 'choch').data[5], 112, 1e-12, 'choch marker');
  assert.equal(series('marketStructure', candles, opts, 'bos').data[5], null);
  approx(series('marketStructure', candles, opts, 'swingHigh').data[10], 130, 1e-12, 'swing high 2');
  approx(series('marketStructure', candles, opts, 'bos').data[11], 132, 1e-12, 'bos marker');
  assert.equal(series('marketStructure', candles, opts, 'choch').data[11], null);
  // Consumed once: staying above the swing does not re-fire.
  const extended = [...candles, candle(12, 132, 138, 128, 136)];
  assert.equal(series('marketStructure', extended, opts, 'bos').data[12], null);
});

test('liquidity: equal lows at 90, sweep marker, level taken', () => {
  const candles = rows([
    [105, 110, 100, 105], [100, 105, 95, 100], [95, 100, 90, 95],
    [100, 105, 95, 100], [105, 110, 100, 105], [110, 115, 105, 110],
    [105, 110, 100, 105], [100, 105, 95, 100], [95, 100, 90, 95],
    [100, 105, 95, 100], [105, 110, 100, 105], [100, 105, 85, 95],
    [100, 105, 95, 100],
  ]);
  const opts = { strength: 2 };
  assert.equal(series('liquidity', candles, opts, 'equalLows').data[9], null);
  approx(series('liquidity', candles, opts, 'equalLows').data[10], 90, 1e-12, 'equal lows');
  approx(series('liquidity', candles, opts, 'sweepBull').data[11], 85, 1e-12, 'sweep marker');
  approx(series('liquidity', candles, opts, 'equalLows').data[11], 90, 1e-12, 'level on sweep bar');
  assert.equal(series('liquidity', candles, opts, 'equalLows').data[12], null);
});

test('trendlineLiquidity: wick below support trendline, close back above', () => {
  const candles = [...trendCandles().slice(0, 11),
    candle(11, 110, 115, 102, 110)];
  // Support at bar 11 is 90 + (10/6)*9 = 105; low 102 sweeps it.
  approx(series('trendlineLiquidity', candles, { strength: 2 }, 'support').data[11], 105, 1e-9, 'support@11');
  approx(series('trendlineLiquidity', candles, { strength: 2 }, 'sweepBull').data[11], 102, 1e-12, 'sweep marker');
});

test('displacement: body/ATR values and guides', () => {
  const candles = rows([
    [100, 105, 95, 100], [100, 105, 95, 100], [100, 105, 95, 105],
    [105, 125, 105, 125],
  ]);
  const out = run('displacement', candles, { atrPeriod: 2 });
  assert.deepEqual(out.guides, [-1, 0, 1]);
  approx(out.series[0].data[2], 0.5, 1e-12, 'body 5 / ATR 10');
  approx(out.series[0].data[3], 20 / 15, 1e-12, 'body 20 / ATR 15');
  assert.equal(out.series[0].colors[3], '#089981');
  assert.equal(out.series[0].data[1], null); // ATR warmup
});

test('keyLevels: previous day and previous week (Monday) levels', () => {
  const jan1 = Date.UTC(2024, 0, 1) / 1000; // Monday
  const candles = [
    at(jan1, 100, 110, 90, 105),
    at(jan1 + 12 * 3600, 105, 115, 95, 110),
    at(jan1 + 86400, 110, 120, 100, 115), // Jan 2
    at(jan1 + 7 * 86400, 115, 125, 105, 120), // Jan 8, next Monday
  ];
  const get = (key) => series('keyLevels', candles, {}, key).data;
  assert.equal(get('prevDayHigh')[0], null);
  approx(get('prevDayHigh')[2], 115, 1e-12, 'prev day high');
  approx(get('prevDayLow')[2], 90, 1e-12, 'prev day low');
  approx(get('prevDayOpen')[2], 100, 1e-12, 'prev day open');
  assert.equal(get('prevWeekHigh')[2], null); // still first week
  approx(get('prevDayHigh')[3], 120, 1e-12, 'prev day high Jan8');
  approx(get('prevWeekHigh')[3], 120, 1e-12, 'prev week high');
  approx(get('prevWeekLow')[3], 90, 1e-12, 'prev week low');
  approx(get('prevWeekOpen')[3], 100, 1e-12, 'prev week open');
});

const orbCandles = () => rows([
  [100, 110, 90, 100], [100, 115, 95, 105], [105, 112, 100, 108],
  [108, 114, 100, 110], [110, 120, 105, 118], [118, 119, 80, 85],
]);
// Same shape but the 7th bar is the next UTC day.
const orbNextDay = () => {
  const candles = orbCandles();
  candles.push(at(BASE + 86400, 90, 95, 85, 90));
  return candles;
};

test('orb: first-3-bars range 90..115, breakout markers, next-day reset', () => {
  const candles = orbNextDay();
  const get = (key) => series('orb', candles, { rangeBars: 3 }, key).data;
  approx(get('rangeTop')[2], 115, 1e-12, 'or top');
  approx(get('rangeBottom')[2], 90, 1e-12, 'or bottom');
  approx(get('rangeMid')[2], 102.5, 1e-12, 'or mid');
  assert.equal(get('breakBull')[3], null);
  approx(get('breakBull')[4], 118, 1e-12, 'bull break');
  approx(get('breakBear')[5], 85, 1e-12, 'bear break');
  approx(get('rangeTop')[6], 95, 1e-12, 'next day running top');
  approx(get('rangeBottom')[6], 85, 1e-12, 'next day running bottom');
  assert.equal(get('breakBull')[6], null);
});

test('judasSwing: false breaks of the session range, once per side', () => {
  const candles = rows([
    [100, 110, 90, 100], [100, 115, 95, 105], [105, 112, 100, 108],
    [110, 120, 105, 110], // wick above 115, close back inside
    [105, 112, 80, 95], // wick below 90, close back inside
    [100, 125, 98, 110], // second false break up: no marker
  ]);
  const get = (key) => series('judasSwing', candles, { rangeBars: 3 }, key).data;
  approx(get('rangeTop')[3], 115, 1e-12, 'range top');
  approx(get('judasBear')[3], 120, 1e-12, 'bear judas');
  approx(get('judasBull')[4], 80, 1e-12, 'bull judas');
  assert.equal(get('judasBear')[5], null);
});

test('powerOfThree: accumulation -> manipulation -> distribution', () => {
  const candles = rows([
    [100, 110, 90, 100], [100, 115, 95, 105], [105, 112, 100, 108],
    [100, 105, 80, 95], // false break down: bullish manipulation
    [95, 112, 94, 110], // close above range mid 102.5: distribution
    [110, 118, 108, 116],
  ]);
  const phase = series('powerOfThree', candles, { rangeBars: 3 }, 'phase').data;
  assert.deepEqual(phase, [0, 0, 0, 1, 2, 2]);
  // Genuine breakout goes straight to distribution.
  const breakout = [...orbCandles().slice(0, 4), candle(4, 110, 120, 105, 118)];
  assert.equal(series('powerOfThree', breakout, { rangeBars: 3 }, 'phase').data[4], 2);
});

test('smartMoney: combines OB, FVG and structure markers', () => {
  const ob = run('smartMoney', obCandles(), { atrPeriod: 2 });
  approx(ob.series.find((s) => s.key === 'obTop').data[4], 102, 1e-12, 'sm ob top');
  approx(ob.series.find((s) => s.key === 'obMid').data[4], 96, 1e-12, 'sm ob mid');
  const fvgCandles = rows([
    [95, 100, 90, 95], [105, 115, 100, 112], [112, 120, 110, 118],
  ]);
  const fvg = run('smartMoney', fvgCandles, { atrPeriod: 2 });
  approx(fvg.series.find((s) => s.key === 'fvgTop').data[2], 110, 1e-12, 'sm fvg top');
  approx(fvg.series.find((s) => s.key === 'fvgBottom').data[2], 100, 1e-12, 'sm fvg bottom');
});

test('supplyDemand: compressed base broken by displacement, close-through invalidation', () => {
  const candles = [
    ...flat(20, 100).map((c) => ({ ...c, high: 105, low: 95 })),
    candle(20, 100, 102, 98, 100), candle(21, 100, 102, 98, 100),
    candle(22, 100, 102, 98, 100), candle(23, 100, 121, 99, 120),
    candle(24, 110, 112, 96, 97), candle(25, 97, 100, 94, 98),
  ];
  const get = (key) => series('supplyDemand', candles, {}, key).data;
  approx(get('demandTop')[23], 102, 1e-12, 'demand top');
  approx(get('demandBottom')[23], 98, 1e-12, 'demand bottom');
  approx(get('createdBull')[23], 120, 1e-12, 'created marker');
  assert.equal(get('demandTop')[25], null); // closed below 98 at bar 24
});

test('vwSR: POC sits in the heavy-volume bucket', () => {
  const candles = [
    ...Array.from({ length: 9 }, (_, i) => candle(i, 100, 101, 99, 100, 10)),
    candle(9, 110, 111, 109, 110, 10000),
  ];
  const opts = { length: 10, rows: 10 };
  approx(series('vwSR', candles, opts, 'poc').data[9], 110.4, 1e-9, 'poc');
  approx(series('vwSR', candles, opts, 'vah').data[9], 111, 1e-9, 'vah');
  approx(series('vwSR', candles, opts, 'val').data[9], 109.8, 1e-9, 'val');
  assert.equal(series('vwSR', candles, opts, 'poc').data[8], null);
});

test('effortVsResult: exact effort/result/ratio on a 2-bar window', () => {
  const candles = [
    candle(0, 100, 105, 95, 100, 100),
    candle(1, 100, 110, 90, 105, 400),
  ];
  const out = run('effortVsResult', candles, { length: 2 });
  const byKey = Object.fromEntries(out.series.map((s) => [s.key, s.data]));
  approx(byKey.effort[1], 400 / 250, 1e-12, 'effort');
  approx(byKey.result[1], 20 / 15, 1e-12, 'result');
  approx(byKey.ratio[1], (20 / 15) / (400 / 250), 1e-12, 'ratio');
});

test('rangeChop: trending = 0, flat/alternating = 100 with ranging marker', () => {
  const trend = series('rangeChop', line(50, (i) => 100 + i), {}, 'chop').data;
  approx(trend[14], 0, 1e-12, 'chop trend');
  const flatOut = run('rangeChop', flat(50));
  approx(flatOut.series[0].data[14], 100, 1e-12, 'chop flat');
  approx(flatOut.series[1].data[14], 95, 1e-12, 'ranging marker');
  const alternating = line(50, (i) => (i % 2 === 0 ? 100 : 110));
  approx(series('rangeChop', alternating, {}, 'chop').data[14], 100, 1e-12, 'chop alternating');
});

test('rsiStochObOs: combined overbought on a rise, oversold on a fall', () => {
  const up = Array.from({ length: 60 }, (_, i) => candle(i, 100 + i, 100 + i, 90 + i, 100 + i));
  const upState = series('rsiStochObOs', up, {}, 'state').data;
  approx(upState[59], 100, 1e-12, 'overbought state');
  const down = Array.from({ length: 60 }, (_, i) => candle(i, 200 - i, 210 - i, 200 - i, 200 - i));
  const downState = series('rsiStochObOs', down, {}, 'state').data;
  approx(downState[59], 0, 1e-12, 'oversold state');
  assert.ok(series('rsiStochObOs', flat(60), {}, 'state').data.every((v) => v === null));
});

test('previousCandleOutliers: range outlier markers and threshold bands', () => {
  const candles = [
    ...Array.from({ length: 20 }, (_, i) => candle(i, 100, 105, 95, 100)),
    candle(20, 100, 130, 100, 125),
    candle(21, 125, 125, 95, 100),
  ];
  const get = (key) => series('previousCandleOutliers', candles, {}, key).data;
  approx(get('upperBand')[20], 125, 1e-12, 'upper band'); // 100 + 2.5*10
  approx(get('bullOutlier')[20], 130, 1e-12, 'bull outlier');
  approx(get('bearOutlier')[21], 95, 1e-12, 'bear outlier');
  assert.equal(get('bullOutlier')[19], null); // prior average not ready
});

test('divergenceInd: bearish RSI divergence marker, values only 10/90/null', () => {
  const closes = [100];
  for (let i = 0; i < 15; i += 1) closes.push(closes[closes.length - 1] + 2);
  for (let i = 0; i < 10; i += 1) closes.push(closes[closes.length - 1] - 2);
  for (let i = 0; i < 30; i += 1) {
    closes.push(closes[closes.length - 1] + 3);
    closes.push(closes[closes.length - 1] - 2);
  }
  for (let i = 0; i < 10; i += 1) closes.push(closes[closes.length - 1] - 2);
  const candles = closes.map((c, i) => candle(i, c, c + 0.5, c - 0.5, c));
  const bear = series('divergenceInd', candles, {}, 'bearDivergence').data;
  const bull = series('divergenceInd', candles, {}, 'bullDivergence').data;
  for (const v of bear) assert.ok(v === null || v === 90, `bear marker ${v}`);
  for (const v of bull) assert.ok(v === null || v === 10, `bull marker ${v}`);
  assert.ok(bear.includes(90), 'expected a bearish divergence marker');
});

test('mirror: FVG / OB / structure match backend/utils/smc.js on trending data', () => {
  const smc = require('../utils/smc.js');
  const candles = walk(400);
  const markerBars = (data) => data.flatMap((v, i) => (v == null ? [] : [i]));
  const flagBars = (flags) => flags.flatMap((v, i) => (v ? [i] : []));
  // Latest active zone top reconstructed from backend zones (drawn from
  // creation through mitigation, expiry exclusive) vs the chart lines.
  const expectedTop = (zones, direction) => candles.map((_, i) => {
    let best = null;
    for (const z of zones) {
      if (z.direction !== direction || z.createdBar > i) continue;
      if (z.mitigatedAtBar != null && i > z.mitigatedAtBar) continue;
      if (z.expiredAtBar != null && i >= z.expiredAtBar) continue;
      if (!best || z.createdBar >= best.createdBar) best = z;
    }
    return best ? best.topPrice : null;
  });

  const fvg = smc.detectFVG(candles, {});
  assert.ok(fvg.zones.length > 0, 'backend FVG zones on trending walk');
  assert.deepEqual(markerBars(series('imbalances', candles, {}, 'createdBull').data),
    flagBars(fvg.series.createdBull));
  assert.deepEqual(markerBars(series('imbalances', candles, {}, 'createdBear').data),
    flagBars(fvg.series.createdBear));
  assert.deepEqual(markerBars(series('imbalances', candles, {}, 'mitigated').data),
    flagBars(fvg.series.mitigatedBull.map((v, i) => v || fvg.series.mitigatedBear[i])));
  assert.deepEqual(series('imbalances', candles, {}, 'bullTop').data,
    expectedTop(fvg.zones, 'bullish'));
  assert.deepEqual(series('imbalances', candles, {}, 'bearTop').data,
    expectedTop(fvg.zones, 'bearish'));

  const ob = smc.detectOrderBlocks(candles, {});
  assert.ok(ob.zones.length > 0, 'backend OB zones on trending walk');
  assert.deepEqual(markerBars(series('orderBlocks', candles, {}, 'confirmedBull').data),
    flagBars(ob.series.confirmedBull));
  assert.deepEqual(markerBars(series('orderBlocks', candles, {}, 'confirmedBear').data),
    flagBars(ob.series.confirmedBear));
  assert.deepEqual(markerBars(series('orderBlocks', candles, {}, 'mitigated').data),
    flagBars(ob.series.mitigatedBull.map((v, i) => v || ob.series.mitigatedBear[i])));
  assert.deepEqual(series('orderBlocks', candles, {}, 'bullTop').data,
    expectedTop(ob.zones, 'bullish'));
  assert.deepEqual(series('orderBlocks', candles, {}, 'bearTop').data,
    expectedTop(ob.zones, 'bearish'));

  const st = smc.detectSwingStructure(candles, {});
  assert.deepEqual(series('marketStructure', candles, {}, 'swingHigh').data, st.series.lastHigh);
  assert.deepEqual(series('marketStructure', candles, {}, 'swingLow').data, st.series.lastLow);
  const bos = series('marketStructure', candles, {}, 'bos');
  const choch = series('marketStructure', candles, {}, 'choch');
  const colored = (s, color) => s.data.flatMap((v, i) => (v != null && s.colors[i] === color ? [i] : []));
  assert.deepEqual(colored(bos, '#089981'), flagBars(st.series.bosBull));
  assert.deepEqual(colored(bos, '#F23645'), flagBars(st.series.bosBear));
  assert.deepEqual(colored(choch, '#089981'), flagBars(st.series.chochBull));
  assert.deepEqual(colored(choch, '#F23645'), flagBars(st.series.chochBear));
});

test('NaN-free: flat, forex-scale zero-volume, random, tiny and empty', () => {
  const datasets = {
    flat: flat(300),
    forex: walk(300, 1.085, 0.0004, 0),
    random: walk(400),
    tiny: walk(5),
    empty: [],
  };
  for (const [name, candles] of Object.entries(datasets)) {
    for (const id of EXPECTED_IDS) {
      const out = run(id, candles);
      for (const s of out.series) {
        assert.equal(s.data.length, candles.length, `${name}/${id}/${s.key} alignment`);
        for (const v of s.data) {
          assert.ok(v === null || Number.isFinite(v), `${name}/${id}/${s.key} value ${v}`);
        }
        if (s.colors) assert.equal(s.colors.length, candles.length, `${name}/${id} colors`);
      }
    }
  }
});
