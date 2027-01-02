'use strict';

// Smart Orders - deterministic acceptance tests for the pure engine.
// Run: node --test backend/test/smart-order-engine.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../smartOrderEngine');

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const ctx = (extra = {}) => ({ mark: 105, balance: 10000, feeRate: 0, now: T0, constraints: {}, ...extra });
const base = (extra = {}) => ({
  assetClass: 'crypto', market: 'futures', symbol: 'BTCUSDT', side: 'long', leverage: 1,
  venue: 'demo', name: 'Acceptance plan',
  entry: { type: 'limit', price: 100 },
  size: { mode: 'qty', quantity: 1 },
  stopLoss: { enabled: true, price: 95 },
  takeProfits: [{ price: 110, pct: 50 }, { price: 120, pct: 50 }],
  ...extra,
});
const adv = (order, price, ms = 1000, extra = {}) => engine.advanceOrder(order, { price, now: T0 + ms, feeRate: 0, ...extra });
const types = (order) => order.events.map((e) => e.type);
const lastEvent = (order, type) => [...order.events].reverse().find((e) => e.type === type);

test('1. limit 100 / SL 95 / TP 110 50% / TP 120 50% with break-even after TP1', () => {
  const order = engine.buildOrder(base({ breakEven: { enabled: true, triggerType: 'tp', tpIndex: 0, offsetPct: 0 } }), ctx(), T0);
  assert.equal(order.entry.levels[0].qty, 1, 'limit entry level carries the planned quantity');
  assert.equal(order.status, 'pending_entry');

  adv(order, 101, 1000);
  assert.equal(order.filledQty, 0, 'a long limit at 100 does not fill at 101');
  assert.equal(order.status, 'pending_entry');

  adv(order, 100, 60000);
  assert.equal(order.status, 'open');
  assert.equal(order.filledQty, 1);
  assert.equal(order.avgEntryPrice, 100);
  assert.equal(order.protectionStatus, 'active');
  assert.equal(order.stopLoss.active, true);

  adv(order, 110, 120000);
  assert.equal(order.takeProfits[0].status, 'filled');
  assert.equal(order.takeProfits[0].filledQty, 0.5);
  assert.equal(order.takeProfits[1].status, 'pending');
  assert.equal(order.remainingQty, 0.5);
  assert.equal(order.breakEven.active, true, 'break-even activates after TP1 fills');
  assert.equal(order.stopLoss.price, 100, 'stop moves favorably to the entry price');
  assert.equal(order.status, 'partially_taken_profit');
  const be = lastEvent(order, 'break_even_activated');
  assert.ok(be, 'break-even activation is logged');
  assert.equal(be.oldValue, 95);
  assert.equal(be.newValue, 100);

  adv(order, 105, 180000);
  assert.equal(order.remainingQty, 0.5, 'break-even stop at 100 is not hit at 105');
  assert.equal(order.status, 'partially_taken_profit');

  adv(order, 120, 240000);
  assert.equal(order.status, 'closed');
  assert.equal(order.closeReason, 'tp');
  assert.equal(order.takeProfits[1].status, 'filled');
  assert.equal(order.remainingQty, 0);
  assert.equal(order.realizedPnl, 15);
  assert.equal(order.exitAvgPrice, 115);
  assert.deepEqual(types(order).filter((t) => t === 'tp_filled').length, 2);
  assert.ok(lastEvent(order, 'order_closed'));
  assert.ok(order.events.every((e) => e.at && e.type && e.message), 'every event has type, time and message');
});

test('2. ladder 40% @100 / 30% @98 / 30% @96: average entry and protection follow actual fills, remainder expires', () => {
  const expiresAt = new Date(T0 + 2 * 60 * 60 * 1000).toISOString();
  const order = engine.buildOrder(base({
    entry: { type: 'ladder', levels: [{ price: 100, pct: 40 }, { price: 98, pct: 30 }, { price: 96, pct: 30 }] },
    size: { mode: 'qty', quantity: 100 },
    stopLoss: { enabled: true, price: 90 },
    takeProfits: [{ price: 110, pct: 50 }, { price: 125, pct: 50 }],
    expiration: { enabled: true, type: 'time', expiresAt, exitPosition: false },
  }), ctx({ mark: 102 }), T0);
  assert.deepEqual(order.entry.levels.map((l) => l.qty), [40, 30, 30]);

  adv(order, 99, 60000);
  assert.equal(order.filledQty, 40, 'only the 100 level fills at 99');
  assert.equal(order.remainingQty, 40);
  assert.equal(order.avgEntryPrice, 100);
  assert.equal(order.status, 'partially_filled_entry');
  assert.equal(order.protectionStatus, 'active');
  assert.equal(order.stopLoss.price, 90, 'initial protection is sized for the actual filled quantity');

  adv(order, 98, 120000);
  assert.equal(order.filledQty, 70, '100 + 98 filled, 96 still waiting');
  assert.ok(Math.abs(order.avgEntryPrice - 99.14285714285714) < 1e-7, 'average entry comes from fills, not the full ladder');
  assert.equal(order.remainingQty, 70);
  assert.equal(order.entry.levels[2].status, 'pending');
  assert.equal(order.status, 'partially_filled_entry');

  // At 98 the TP 110/125 are not reached; protection now covers 70, not 100.
  assert.equal(order.stopLoss.price, 90);
  assert.equal(order.takeProfits.reduce((s, t) => s + (t.filledQty || 0), 0), 0);

  // Advance to the 2h expiry. Price dips to 96 in the same tick, but expiry
  // cancels unfilled entries before any new fill is considered.
  adv(order, 96, 2 * 60 * 60 * 1000 + 60000);
  assert.equal(order.entry.levels[2].status, 'cancelled');
  assert.equal(order.filledQty, 70, 'the unfilled 30% never fills after expiry');
  assert.equal(order.remainingQty, 70);
  assert.equal(order.status, 'open', 'an open position keeps its protection');
  assert.equal(order.closeReason, '');
  assert.equal(order.stopLoss.active, true);
  assert.ok(lastEvent(order, 'entries_cancelled'));
  assert.ok(lastEvent(order, 'expiration_triggered'));
});

test('3. trailing take profit activates at 110, trails 2%, sells after 115 -> 112.70', () => {
  const order = engine.buildOrder(base({
    entry: { type: 'market' }, size: { mode: 'qty', quantity: 1 },
    stopLoss: { enabled: true, price: 95 }, takeProfits: [],
    trailingTakeProfit: { enabled: true, pct: 100, activationPrice: 110, trailPct: 2 },
  }), ctx({ mark: 100 }), T0);
  adv(order, 100, 1000);
  assert.equal(order.status, 'open');

  adv(order, 110, 2000);
  assert.equal(order.trailingTakeProfit.activated, true);
  assert.equal(order.trailingTakeProfit.extremePrice, 110);
  assert.equal(order.remainingQty, 1, 'activation does not sell');
  assert.equal(order.status, 'trailing_active');
  assert.ok(lastEvent(order, 'trailing_tp_activated'));

  adv(order, 115, 3000);
  assert.equal(order.trailingTakeProfit.extremePrice, 115);
  assert.equal(order.remainingQty, 1, '115 raises the high-water mark but is not a 2% retracement');
  assert.equal(order.status, 'trailing_active');

  adv(order, 112.7, 4000);
  assert.equal(order.status, 'closed');
  assert.equal(order.closeReason, 'tp');
  assert.equal(order.closeDetail, 'trailing_take_profit');
  assert.equal(order.remainingQty, 0);
  assert.equal(order.exitAvgPrice, 112.7);
  assert.ok(Math.abs(order.realizedPnl - 12.7) < 1e-9);
  const trig = lastEvent(order, 'trailing_tp_triggered');
  assert.ok(trig);
  assert.equal(trig.price, 112.7);
  assert.equal(trig.extreme, 115);
  assert.ok(Math.abs(trig.triggerPrice - 112.7) < 1e-9);
});

test('4. SL 95 with 60s confirmation: a 20s wick to 94.90 recovers and does not trigger', () => {
  const order = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95, confirmation: { mode: 'time', seconds: 60 } },
    takeProfits: [{ price: 110, pct: 100 }],
  }), ctx({ mark: 100 }), T0);
  adv(order, 100, 1000);
  assert.equal(order.status, 'open');
  assert.equal(order.stopLoss.confirmation.seconds, 60);

  adv(order, 94.9, 10000);
  assert.equal(order.stopLoss.breachStartedAt, new Date(T0 + 10000).toISOString());
  assert.equal(order.remainingQty, 1, 'not triggered on the first breach tick');
  assert.ok(lastEvent(order, 'stop_confirmation_started'));

  adv(order, 94.9, 30000); // 20 seconds beyond the stop
  assert.equal(order.remainingQty, 1, '20s is short of the 60s confirmation');
  assert.equal(order.stopLoss.triggered, false);

  adv(order, 95.2, 30001); // recovers
  assert.equal(order.remainingQty, 1);
  assert.equal(order.status, 'open');
  assert.equal(order.stopLoss.triggered, false);
  assert.equal(order.stopLoss.breachStartedAt, null);
  const notMet = lastEvent(order, 'sl_confirmation_not_met');
  assert.ok(notMet, 'recovery logs confirmation not met');
  assert.match(notMet.message, /not triggered/i);
  assert.equal(notMet.elapsedSeconds, 20);

  // A full 60s hold beyond the stop does trigger.
  adv(order, 94.8, 50000);
  adv(order, 94.8, 111000);
  assert.equal(order.stopLoss.triggered, true);
  assert.equal(order.status, 'closed');
  assert.equal(order.closeReason, 'sl');
  assert.equal(order.closeDetail, 'stop_loss_confirmed');
  assert.ok(lastEvent(order, 'stop_confirmed'));
});

test('5. unfilled limit expires after 2h: entry cancelled, order expired, no orphans', () => {
  const order = engine.buildOrder(base({
    entry: { type: 'limit', price: 100 }, takeProfits: [{ price: 110, pct: 100 }],
    expiration: { enabled: true, type: 'time', durationMinutes: 120 },
  }), ctx({ mark: 105 }), T0);
  assert.equal(order.expiration.expiresAt, new Date(T0 + 120 * 60000).toISOString());

  adv(order, 101, 119 * 60000);
  assert.equal(order.status, 'pending_entry');
  assert.equal(order.filledQty, 0);

  adv(order, 99, 121 * 60000 - 1000);
  assert.equal(order.status, 'expired');
  assert.equal(order.closeReason, 'expired');
  assert.equal(order.closeDetail, 'entry_not_filled');
  assert.equal(order.filledQty, 0);
  assert.equal(order.remainingQty, 0);
  assert.equal(order.entry.levels[0].status, 'cancelled');
  assert.ok(order.takeProfits.every((tp) => tp.status === 'cancelled'), 'dependent TPs are not left pending');
  assert.equal(order.protectionStatus, 'closed');
  assert.equal(order.stopLoss.active, false);
  assert.ok(lastEvent(order, 'entries_cancelled'));
  assert.ok(lastEvent(order, 'tps_cancelled'));
  assert.ok(lastEvent(order, 'order_expired'));
  // Terminal order ignores later ticks.
  const evCount = order.events.length;
  adv(order, 90, 122 * 60000);
  assert.equal(order.events.length, evCount);
  assert.equal(order.status, 'expired');
});

test('6. external manual close: venue position 0 cancels TP/SL and closes as closed manually', () => {
  const order = engine.buildOrder(base({ entry: { type: 'market' }, size: { mode: 'qty', quantity: 2 } }), ctx({ mark: 100 }), T0);
  adv(order, 100, 1000);
  assert.equal(order.status, 'open');
  assert.equal(order.remainingQty, 2);

  const res = engine.reconcilePosition(order, 0, T0 + 5000);
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(order.status, 'closed');
  assert.equal(order.closeReason, 'manual');
  assert.equal(order.closeDetail, 'detected_external_close');
  assert.equal(order.remainingQty, 0);
  assert.equal(order.stopLoss.active, false, 'stop loss is no longer working');
  assert.ok(order.takeProfits.every((tp) => tp.status === 'cancelled'), 'pending TPs are cancelled');
  assert.ok(lastEvent(order, 'reconciliation_mismatch'));
  assert.ok(lastEvent(order, 'manual_close_detected'));
  assert.ok(lastEvent(order, 'tps_cancelled'));
  assert.match(engine.nextAction(order), /Closed - closed manually/i);
});

test('7. venue rejects stop due tick size: order paused, explicitly unprotected with exact reason; edit + resume fixes it', () => {
  const rejectedCtx = ctx({ mark: 100, constraints: { tickSize: 0.01, qtyStep: 0.001, minQty: 0.001 } });
  // Tick-misaligned protection is now a plan-time error (never fills first).
  const misaligned = engine.planOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 94.999 },
  }), rejectedCtx);
  assert.equal(misaligned.ok, false);
  assert.ok(misaligned.errors.some((e) => /not aligned/.test(e)));
  // Simulate a genuine venue-side rejection after fill (constraints changed).
  const order = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95 },
  }), rejectedCtx, T0);
  order.stopLoss.price = 94.999;

  adv(order, 100, 1000); // entry fills; venue checks protection in the same step
  assert.equal(order.filledQty, 1);
  assert.equal(order.status, 'paused', 'venue rejection pauses instead of pretending to be protected');
  assert.equal(order.protectionStatus, 'rejected');
  assert.equal(order.stopLoss.active, false);
  assert.match(order.protectionError, /Venue rejected stop loss at 94\.999/);
  assert.match(order.protectionError, /tick size 0\.01/);
  assert.equal(order.failureReason, order.protectionError);
  assert.ok(lastEvent(order, 'protection_rejected'));
  assert.equal(types(order).includes('protection_placed'), false);
  assert.match(engine.nextAction(order), /UNPROTECTED/);

  // While rejected and paused, take-profit levels must not execute either.
  adv(order, 120, 2000);
  assert.equal(order.remainingQty, 1);
  assert.equal(order.realizedPnl, 0);
  assert.equal(order.status, 'paused');

  // Cancelling automation while protection is rejected is refused - there is
  // no real fixed protection to keep.
  const badCancel = engine.cancelOrder(order, { action: 'cancel_automation' }, { mark: 120, now: T0 + 3000 });
  assert.equal(badCancel.ok, false);

  // Fix the tick and resume: protection is re-submitted and accepted.
  const edit = engine.editOrder(order, { stopLoss: { enabled: true, price: 95 }, reason: 'Align stop to 0.01 tick' }, ctx({ mark: 101, now: T0 + 4000, constraints: { tickSize: 0.01 } }));
  assert.equal(edit.ok, true, edit.errors && edit.errors.join('; '));
  assert.equal(order.protectionStatus, 'pending');
  assert.equal(order.stopLoss.active, false, 'edited stop is not shown active before venue acceptance');
  const edited = lastEvent(order, 'edited');
  assert.ok(edited);
  assert.equal(edited.reason, 'Align stop to 0.01 tick');
  assert.equal(edited.changes.stopLoss.old.price, 94.999);
  assert.equal(edited.changes.stopLoss.new.price, 95);

  const resumed = engine.resumeOrder(order, T0 + 5000);
  assert.equal(resumed.ok, true);
  assert.equal(order.status, 'open');
  adv(order, 101, 6000);
  assert.equal(order.protectionStatus, 'active');
  assert.equal(order.stopLoss.active, true);
  assert.equal(order.status, 'open');
  assert.ok(lastEvent(order, 'protection_placed'));
});

test('validation: TP allocation, side safety, risk sizing and preview metrics', () => {
  const over = engine.planOrder(base({ takeProfits: [{ price: 110, pct: 70 }, { price: 120, pct: 40 }] }), ctx());
  assert.equal(over.ok, false);
  assert.ok(over.errors.some((e) => /cannot exceed 100%/.test(e)));

  const wrongTp = engine.planOrder(base({ takeProfits: [{ price: 99, pct: 100 }] }), ctx({ mark: 100 }));
  assert.equal(wrongTp.ok, false);
  assert.ok(wrongTp.errors.some((e) => /above the entry price for a long/.test(e)));

  const wrongSl = engine.planOrder(base({ stopLoss: { enabled: true, price: 101 } }), ctx({ mark: 100 }));
  assert.equal(wrongSl.ok, false);
  assert.ok(wrongSl.errors.some((e) => /Long stop loss must be below the entry price/.test(e)));

  const shortSpot = engine.planOrder(base({ market: 'spot', side: 'short' }), ctx());
  assert.equal(shortSpot.ok, false);
  assert.ok(shortSpot.errors.some((e) => /Short selling is not supported for crypto spot/.test(e)));

  const duplicateTp = engine.planOrder(base({ takeProfits: [{ price: 110, pct: 50 }, { price: 110, pct: 50 }] }), ctx());
  assert.equal(duplicateTp.ok, false);
  assert.ok(duplicateTp.errors.some((e) => /same price/.test(e)));

  const noStop = engine.planOrder(base({ stopLoss: { enabled: false } }), ctx());
  assert.equal(noStop.ok, false);
  assert.ok(noStop.errors.some((e) => /acknowledge/.test(e)));
  const ackNoStop = engine.planOrder(base({ stopLoss: { enabled: false }, unprotectedAcknowledged: true }), ctx());
  assert.equal(ackNoStop.ok, true);
  assert.equal(ackNoStop.order.stopLoss.enabled, false);

  const risk = engine.previewOrder(base({
    entry: { type: 'market' }, size: { mode: 'risk', riskPct: 1 },
    takeProfits: [{ price: 110, pct: 60 }, { price: 120, pct: 30 }],
  }), ctx({ mark: 100, feeRate: 0.001 }));
  assert.equal(risk.ok, true, risk.errors.join('; '));
  assert.equal(risk.preview.plannedQty, 19.23076923, '$100 risk / ($5 stop distance + fees) = 19.23 units');
  assert.equal(risk.preview.maxRiskAmount, 100);
  assert.equal(risk.preview.maxRiskPct, 1);
  assert.equal(risk.preview.notional, 1923.08);
  assert.equal(risk.preview.remainingPct, 10, '10% unallocated remainder is shown');
  assert.ok(risk.preview.estimatedFees > 0);
  assert.equal(risk.preview.tpLines.length, 2);
  assert.equal(risk.preview.directionalRR, undefined);
  assert.ok(risk.preview.blendedRR > 0);
  assert.equal(risk.warnings.some((w) => /10% of the filled position has no take-profit/.test(w)), true);

  const unallocated = engine.previewOrder(base({ takeProfits: [{ price: 110, pct: 30 }] }), ctx());
  assert.equal(unallocated.preview.remainingPct, 70);

  // Explicit-quantity take profits are converted to percentages for the
  // allocation warning, so a half-sized quantity target reports a 50% remainder.
  const qtyTp = engine.previewOrder(base({
    entry: { type: 'market' }, size: { mode: 'qty', quantity: 2 },
    takeProfits: [{ price: 110, qty: 1 }],
  }), ctx({ mark: 100 }));
  assert.equal(qtyTp.ok, true, qtyTp.errors.join('; '));
  assert.equal(qtyTp.preview.tpLines[0].qty, 1);
  assert.equal(qtyTp.preview.remainingPct, 50);
  assert.equal(qtyTp.warnings.some((w) => /50% of the filled position has no take-profit/.test(w)), true);
});

test('forex capabilities and post-only gating', () => {
  const fx = { ...base(), assetClass: 'forex', market: 'forex', symbol: 'EUR_USD', side: 'short', leverage: 20, entry: { type: 'limit', price: 1.1, postOnly: true }, stopLoss: { enabled: true, price: 1.12 }, takeProfits: [{ price: 1.05, pct: 100 }] };
  const res = engine.previewOrder(fx, ctx({ mark: 1.105, balance: 10000 }));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /Post-only is not supported on the forex demo venue/.test(e)));
  assert.equal(res.capabilities.postOnly, false);

  const okFx = engine.previewOrder({ ...fx, entry: { type: 'limit', price: 1.1 } }, ctx({ mark: 1.105, balance: 10000 }));
  assert.equal(okFx.ok, true, okFx.errors.join('; '));
  assert.equal(okFx.preview.liquidationPrice > 1.1, true);
  assert.equal(okFx.preview.leverage, 20);
  assert.equal(okFx.capabilities.stopLimit, false);

  const fxStopLimit = engine.planOrder({ ...fx, entry: { type: 'limit', price: 1.1 }, stopLoss: { enabled: true, price: 1.12, limitPrice: 1.13 } }, ctx({ mark: 1.105 }));
  assert.equal(fxStopLimit.ok, false);
  assert.ok(fxStopLimit.errors.some((e) => /Stop-limit orders are not supported/.test(e)));

  const live = engine.planOrder({ ...fx, entry: { type: 'limit', price: 1.1 }, venue: 'live' }, ctx({ mark: 1.105 }));
  assert.equal(live.ok, false);
  assert.ok(live.errors.some((e) => /Scanr Demo \(paper\) accounts only/.test(e)));
});

test('trailing stop and break-even only move favorably, and short trailing uses the right side', () => {
  // Long: trailing stop activates at 105, trails $2, moves 103 -> 108 (never back).
  const order = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95 }, takeProfits: [],
    trailingStop: { enabled: true, distanceType: 'price', distance: 2, activationType: 'price', activationPrice: 105 },
  }), ctx({ mark: 100 }), T0);
  adv(order, 100, 1000);
  adv(order, 105, 2000);
  assert.equal(order.trailingStop.active, true);
  assert.equal(order.stopLoss.price, 103);
  assert.equal(order.status, 'trailing_active');
  adv(order, 110, 3000);
  assert.equal(order.stopLoss.price, 108);
  adv(order, 107, 4000);
  assert.equal(order.stopLoss.price, 108, 'falling price never loosens the stop');
  assert.equal(order.status, 'closed', 'price 107 is beyond trailing stop 108');
  assert.equal(order.closeReason, 'sl');

  // Short: entry 100, trailing distance 2 -> stop starts at 102 and moves to 98.
  const short = engine.buildOrder(base({
    side: 'short', entry: { type: 'market' }, stopLoss: { enabled: true, price: 105 }, takeProfits: [],
    trailingStop: { enabled: true, distanceType: 'price', distance: 2, activationType: 'immediate' },
  }), ctx({ mark: 100 }), T0);
  adv(short, 100, 1000);
  assert.equal(short.trailingStop.active, true);
  assert.equal(short.stopLoss.price, 102, 'short trailing stop sits above the low');
  adv(short, 95, 2000);
  assert.equal(short.stopLoss.price, 97, 'short stop moves down as price falls');
  adv(short, 98, 3000);
  assert.equal(short.status, 'closed');
  assert.equal(short.closeReason, 'sl');
});

test('pause freezes automation but fixed stop/targets remain; cancel with an open position requires a choice', () => {
  const order = engine.buildOrder(base({
    entry: { type: 'market' }, takeProfits: [{ price: 110, pct: 50 }],
    breakEven: { enabled: true, triggerType: 'profitPct', profitPct: 5, offsetPct: 0 },
    trailingTakeProfit: { enabled: true, pct: 50, activationPrice: 108, trailPct: 2 },
  }), ctx({ mark: 100, feeRate: 0.001 }), T0);
  adv(order, 100, 1000);
  order._feeRate = 0.001;
  engine.pauseOrder(order, T0 + 2000);
  assert.equal(order.status, 'paused');
  // Price moves beyond break-even trigger and trailing TP activation, but both are frozen.
  adv(order, 108, 3000);
  assert.equal(order.breakEven.active, false);
  assert.equal(order.trailingTakeProfit.activated, false);
  assert.equal(order.orderStatus, undefined);
  // Fixed TP still works even while paused.
  adv(order, 110, 4000);
  assert.equal(order.takeProfits[0].status, 'filled');
  assert.equal(order.remainingQty, 0.5);
  assert.equal(order.status, 'paused');

  // Resume continues automation and may now activate break-even + trailing TP.
  engine.resumeOrder(order, T0 + 5000);
  adv(order, 110, 6000);
  assert.equal(order.status, 'trailing_active');
  assert.equal(order.breakEven.active, true);
  assert.equal(order.stopLoss.price, 100);

  // Cancel with no action is refused.
  const refused = engine.cancelOrder(order, {}, { mark: 110, now: T0 + 7000 });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /A position is open/);
  // keep = no change.
  const keep = engine.cancelOrder(order, { action: 'keep' }, { mark: 110, now: T0 + 7000 });
  assert.equal(keep.ok, true);
  assert.equal(order.status, 'trailing_active');
  // cancel_automation keeps fixed protection.
  const auto = engine.cancelOrder(order, { action: 'cancel_automation' }, { mark: 110, now: T0 + 8000 });
  assert.equal(auto.ok, true);
  assert.equal(order.automationCancelled, true);
  assert.equal(order.trailingTakeProfit.enabled, false);
  assert.equal(order.stopLoss.active, true);
  assert.equal(order.takeProfits[0].status, 'filled');
  // Manual close closes what's left and cancels every pending order.
  const manual = engine.closePositionManually(order, { mark: 109, now: T0 + 9000 });
  assert.equal(manual.ok, true);
  assert.equal(order.status, 'closed');
  assert.equal(order.closeReason, 'manual');
  assert.equal(order.entry.levels.every((lv) => lv.status !== 'pending'), true);
  assert.equal(order.takeProfits.every((tp) => tp.status !== 'pending' && tp.status !== 'partial'), true);
});

test('SL confirmation supports candle close and a cooldown before watching a new breach', () => {
  // Time confirmation + 60s cooldown after a failed confirmation.
  const timeOrder = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95, confirmation: { mode: 'time', seconds: 10, cooldownSeconds: 60 } },
    takeProfits: [{ price: 110, pct: 100 }],
  }), ctx({ mark: 100 }), T0);
  adv(timeOrder, 100, 1000);
  adv(timeOrder, 94.9, 5000); // breach starts at 5s
  adv(timeOrder, 95.05, 9000); // recovers after 4s -> not met, cooldown until 69s
  assert.equal(timeOrder.stopLoss.breachStartedAt, null);
  assert.equal(timeOrder.stopLoss.cooldownUntil, new Date(T0 + 69000).toISOString());
  adv(timeOrder, 94.9, 30000); // still in cooldown -> no new breach timer, no trigger
  assert.equal(timeOrder.stopLoss.breachStartedAt, null);
  assert.equal(timeOrder.remainingQty, 1);
  adv(timeOrder, 94.9, 70000); // cooldown over -> new breach starts
  assert.equal(timeOrder.stopLoss.breachStartedAt, new Date(T0 + 70000).toISOString());
  assert.equal(timeOrder.remainingQty, 1);
  adv(timeOrder, 94.9, 81000); // 11s beyond stop -> confirmed
  assert.equal(timeOrder.status, 'closed');
  assert.equal(timeOrder.closeReason, 'sl');

  // Candle-close confirmation: a close back above the stop does not trigger;
  // a later candle closing beyond it does.
  const candleOrder = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95, confirmation: { mode: 'candle', timeframe: '5m' } },
    takeProfits: [{ price: 110, pct: 100 }],
  }), ctx({ mark: 100 }), T0);
  adv(candleOrder, 100, 1000);
  adv(candleOrder, 94.8, 2000); // breach begins
  adv(candleOrder, 96, 3000, { candleClosed: true, candleClose: 96 });
  assert.equal(candleOrder.status, 'open');
  assert.equal(candleOrder.stopLoss.breachStartedAt, null);
  assert.ok(lastEvent(candleOrder, 'sl_confirmation_not_met'));
  adv(candleOrder, 94.9, 4000); // new breach
  adv(candleOrder, 94.7, 5000, { candleClosed: true, candleClose: 94.7 });
  assert.equal(candleOrder.status, 'closed');
  assert.equal(candleOrder.closeReason, 'sl');
  assert.equal(candleOrder.closeDetail, 'stop_loss_confirmed');
});

test('Altrady-style options: OCO bracket enforcement, delayed start and stop-loss timeout', () => {
  // OCO off requires removing take-profit targets and trailing take-profit.
  const ocoConflict = engine.planOrder(base({ oco: false }), ctx());
  assert.equal(ocoConflict.ok, false);
  assert.ok(ocoConflict.errors.some((e) => /OCO is off/.test(e)));
  const slOnly = engine.planOrder(base({ oco: false, takeProfits: [] }), ctx());
  assert.equal(slOnly.ok, true, slOnly.errors.join('; '));
  assert.equal(slOnly.order.oco, false);

  // Start at delays entry until the configured time.
  const startAt = new Date(T0 + 60000).toISOString();
  const delayed = engine.buildOrder(base({ entry: { type: 'market' }, startAt }), ctx({ mark: 100 }), T0);
  adv(delayed, 100, 1000);
  assert.equal(delayed.filledQty, 0, 'nothing fills before Start at');
  assert.equal(delayed.startedAt, null);
  assert.match(engine.nextAction(delayed), /Scheduled - starts at/);
  adv(delayed, 100, 61000);
  assert.equal(delayed.filledQty, 1, 'market entry fills after Start at');
  assert.equal(delayed.startedAt, new Date(T0 + 61000).toISOString());
  assert.ok(lastEvent(delayed, 'order_started'));

  // Stop-loss timeout closes the position at market after the configured time.
  const timed = engine.buildOrder(base({
    entry: { type: 'market' }, stopLoss: { enabled: true, price: 95, timeoutMinutes: 5 },
    takeProfits: [{ price: 110, pct: 100 }],
  }), ctx({ mark: 100 }), T0);
  adv(timed, 100, 1000);
  assert.equal(timed.stopLoss.timeoutAt, new Date(T0 + 1000 + 5 * 60000).toISOString());
  assert.match(engine.nextAction(timed), /stop-loss timeout at/);
  adv(timed, 101, 301000); // exactly at timeout -> closes at market 101
  assert.equal(timed.status, 'closed');
  assert.equal(timed.closeReason, 'timeout');
  assert.equal(timed.closeDetail, 'stop_loss_timeout');
  assert.equal(timed.exitAvgPrice, 101);
  assert.equal(timed.remainingQty, 0);
  assert.ok(timed.takeProfits.every((tp) => tp.status === 'cancelled'));
  assert.ok(lastEvent(timed, 'timeout_exit'));
  assert.match(lastEvent(timed, 'order_closed').message, /stop-loss timeout reached/);
});

test('draft orders do not tick until activated; cancel before entry cancels dependent orders', () => {
  const draft = engine.buildOrder(base(), ctx(), T0);
  draft.status = 'draft';
  const before = JSON.stringify(draft);
  adv(draft, 99, 1000);
  assert.equal(JSON.stringify(draft), before, 'draft is not processed by the engine');

  // A pending limit order before entry can be cancelled without leaving TPs pending.
  const cancelled = engine.buildOrder(base(), ctx(), T0);
  const res = engine.cancelOrder(cancelled, {}, { mark: 105, now: T0 + 1000 });
  assert.equal(res.ok, true);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.entry.levels[0].status, 'cancelled');
  assert.equal(cancelled.takeProfits.every((tp) => tp.status === 'cancelled'), true);
  assert.equal(cancelled.stopLoss.active, false);
});
