'use strict';

// Smart Orders — pure state machine + validation + preview engine.
// One Smart Order = one trade plan for one position (entry -> protection ->
// exit). No DB / network here; backend/smartOrders.js persists and ticks it
// against live prices, tests drive it with deterministic price ticks.
//
// Paper/demo venue only: fills are simulated at live market prices with a
// configurable taker fee. All protection is server-monitored (emulated).

let seq = 0;
function uid(prefix) {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
const EPS = 1e-9;
const R2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const R8 = (v) => Math.round((Number(v) || 0) * 1e8) / 1e8;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const nowMsOf = (now) => {
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'string') { const t = Date.parse(now); if (Number.isFinite(t)) return t; }
  return Date.now();
};
const iso = (now) => new Date(nowMsOf(now)).toISOString();

const STATES = [
  'draft', 'validating', 'pending_entry', 'partially_filled_entry', 'open',
  'partially_taken_profit', 'trailing_active', 'paused', 'closing', 'closed',
  'cancelled', 'expired', 'failed',
];
const TERMINAL = new Set(['closed', 'cancelled', 'expired', 'failed']);
const ACTIVE = new Set(['pending_entry', 'partially_filled_entry', 'open', 'partially_taken_profit', 'trailing_active', 'paused', 'closing']);
const DEFAULT_FEE_RATE = 0.001; // 0.10% taker per side
const DEFAULT_BALANCE = 10000;

const CAPABILITIES = {
  demo: {
    crypto: {
      futures: {
        venue: 'Scanr Demo', available: true, long: true, short: true, leverage: true, maxLeverage: 50,
        marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: true,
        timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
        stopLoss: 'emulated', stopLimit: true, takeProfit: true, breakEven: 'emulated',
        trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
        expiration: true, nativeProtection: false,
        note: 'Paper trading with live prices. Protection is monitored by Scanr on the server while it is running.',
      },
      spot: {
        venue: 'Scanr Demo', available: true, long: true, short: false, leverage: false, maxLeverage: 1,
        marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: true,
        timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
        stopLoss: 'emulated', stopLimit: true, takeProfit: true, breakEven: 'emulated',
        trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
        expiration: true, nativeProtection: false,
        note: 'Spot paper trading is long-only. Shorting and leverage need the Futures market.',
      },
    },
    forex: {
      forex: {
        venue: 'Scanr Demo', available: true, long: true, short: true, leverage: true, maxLeverage: 30,
        marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: false,
        timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
        stopLoss: 'emulated', stopLimit: false, takeProfit: true, breakEven: 'emulated',
        trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
        expiration: true, nativeProtection: false,
        note: 'Forex paper trading at live Yahoo Finance prices. Protection is monitored by Scanr on the server.',
      },
    },
  },
  live: {
    note: 'Live exchange routing for Smart Orders is not enabled yet. Use a Scanr Demo account; live venue orders are never simulated silently.',
    unavailable: [
      { id: 'binance', label: 'Binance live', reason: 'Live Smart Order routing is not enabled yet.' },
      { id: 'oanda', label: 'OANDA live', reason: 'Live Smart Order routing is not enabled yet.' },
    ],
  },
};

function capabilitiesFor(assetClass, market) {
  const ac = assetClass === 'forex' ? 'forex' : 'crypto';
  const mkt = ac === 'forex' ? 'forex' : (market === 'spot' ? 'spot' : 'futures');
  return CAPABILITIES.demo[ac][mkt];
}

function logEvent(order, type, message, data = {}, now) {
  const at = iso(now);
  const ev = { id: uid('ev'), at, type, message, ...data };
  if (!Array.isArray(order.events)) order.events = [];
  order.events.push(ev);
  if (order.events.length > 400) order.events = order.events.slice(-400);
  return ev;
}

function cfgDefaults(ctx = {}) {
  const feeRate = ctx.feeRate != null && Number.isFinite(Number(ctx.feeRate)) ? Number(ctx.feeRate) : DEFAULT_FEE_RATE;
  const balance = ctx.balance != null && Number.isFinite(Number(ctx.balance)) ? Number(ctx.balance) : DEFAULT_BALANCE;
  const mark = Number(ctx.mark) > 0 ? Number(ctx.mark) : null;
  const quoteToAccountRate = Number(ctx.quoteToAccountRate) > 0 ? Number(ctx.quoteToAccountRate) : 1;
  return { feeRate, balance, mark, constraints: ctx.constraints || {}, now: nowMsOf(ctx.now), quoteToAccountRate };
}

function roundToStep(value, step) {
  if (!(step > 0)) return value;
  return Math.floor((value + EPS) / step) * step;
}
function roundPriceToTick(value, tick) {
  if (!(tick > 0)) return value;
  return Math.round(value / tick) * tick;
}
function isTickAligned(price, tick) {
  if (!(tick > 0) || !(price > 0)) return true;
  const steps = price / tick;
  return Math.abs(steps - Math.round(steps)) <= Math.max(1e-6, tick * 1e-6);
}

function entryReferencePrice(entry, mark) {
  if (!entry) return null;
  if (entry.type === 'market') return mark;
  if (entry.type === 'limit') return num(entry.price);
  if (entry.type === 'ladder') {
    const levels = Array.isArray(entry.levels) ? entry.levels : [];
    let qty = 0; let notional = 0;
    for (const lv of levels) {
      const p = num(lv.price); const q = num(lv.qty) != null && num(lv.qty) > 0 ? num(lv.qty) : null;
      if (!(p > 0)) continue;
      if (q != null) { qty += q; notional += p * q; }
      else if (num(lv.pct) > 0) { qty += num(lv.pct); notional += p * num(lv.pct); }
    }
    return qty > 0 ? notional / qty : null;
  }
  return null;
}

// ── Plan validation + normalisation ─────────────────────────────────────
function planOrder(input = {}, ctx = {}) {
  const cfg = cfgDefaults(ctx);
  const errors = [];
  const warnings = [];
  const assetClass = input.assetClass === 'forex' ? 'forex' : 'crypto';
  if (input.assetClass != null && !['crypto', 'forex'].includes(input.assetClass)) errors.push(`Unknown asset class "${input.assetClass}".`);
  const market = assetClass === 'forex' ? 'forex' : (input.market === 'spot' ? 'spot' : 'futures');
  if (assetClass === 'crypto' && input.market != null && !['futures', 'spot'].includes(input.market)) errors.push(`Unknown market "${input.market}".`);
  const cap = capabilitiesFor(assetClass, market);
  const constraints = {
    qtyStep: num(cfg.constraints.qtyStep) || 0,
    minQty: num(cfg.constraints.minQty) || 0,
    maxQty: num(cfg.constraints.maxQty) || 0,
    tickSize: num(cfg.constraints.tickSize) || 0,
    minNotional: num(cfg.constraints.minNotional) || 0,
  };
  const symbol = assetClass === 'forex'
    ? String(input.symbol || '').trim().toUpperCase()
    : String(input.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!symbol) errors.push('Symbol is required.');
  if (assetClass === 'forex' && !/^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(symbol)) {
    errors.push('Forex symbol must look like EUR_USD.');
  }
  if (assetClass === 'crypto' && !/^[A-Z0-9]{4,20}$/.test(symbol)) {
    errors.push('Crypto symbol must look like BTCUSDT.');
  }
  const venue = input.venue || 'demo';
  if (venue !== 'demo' && venue !== 'paper') {
    errors.push('Smart Orders currently run on Scanr Demo (paper) accounts only. Live routing is not enabled yet.');
  }
  // Altrady-style ticket options: OCO bracket, optional delayed start and
  // optional stop-loss timeout (time-based exit after the position opens).
  const oco = input.oco !== false;
  let startAt = null;
  if (input.startAt) {
    const t = Date.parse(input.startAt);
    if (!Number.isFinite(t)) errors.push('Start time is not a valid date/time.');
    else startAt = new Date(t).toISOString();
  }
  let side = String(input.side || '').toLowerCase();
  if (!input.side) errors.push('Side is required (long or short).');
  if (side !== 'long' && side !== 'short') errors.push('Side must be long or short.');
  if (side === 'short' && !cap.short) errors.push('Short selling is not supported for crypto spot. Use Futures or choose Long.');
  if (assetClass === 'forex' && input.market && input.market !== 'forex') {
    errors.push('Forex Smart Orders use the forex market.');
  }
  let leverage = num(input.leverage);
  if (input.leverage != null && !(leverage > 0)) errors.push('Leverage must be greater than 0.');
  if (!(leverage > 0)) leverage = 1;
  if (cfg.constraints.maxLeverage > 0 && leverage > cfg.constraints.maxLeverage) errors.push(`Leverage cannot exceed ${cfg.constraints.maxLeverage}x for this instrument.`);
  if (!cap.leverage) leverage = 1;
  else if (leverage > cap.maxLeverage) {
    errors.push(`Leverage cannot exceed ${cap.maxLeverage}x on this market.`);
  } else if (leverage < 1) errors.push('Leverage must be at least 1x.');
  if (leverage > 20) warnings.push(`${leverage}x leverage is high risk - a small move can liquidate the position.`);

  // ── Entry ──
  const rawEntry = input.entry || {};
  const entryType = ['market', 'limit', 'ladder'].includes(rawEntry.type) ? rawEntry.type : 'market';
  if (rawEntry.type != null && !['market', 'limit', 'ladder'].includes(rawEntry.type)) errors.push(`Unknown entry type "${rawEntry.type}".`);
  if (rawEntry.timeInForce != null && !['GTC', 'DAY', 'IOC', 'FOK'].includes(rawEntry.timeInForce)) errors.push(`Unknown time in force "${rawEntry.timeInForce}".`);
  const entry = {
    type: entryType,
    price: null,
    levels: [],
    postOnly: !!rawEntry.postOnly,
    timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'].includes(rawEntry.timeInForce) ? rawEntry.timeInForce : 'GTC',
    hidden: !!rawEntry.hidden,
  };
  if (entry.hidden) errors.push('Hidden orders are not supported by Scanr Demo. Turn Hidden off.');
  if (entry.postOnly && entryType !== 'limit') errors.push('Post-only can only be used with a single limit entry.');
  if (assetClass === 'forex' && entry.postOnly) errors.push('Post-only is not supported on the forex demo venue.');
  if (entryType === 'limit') {
    entry.price = num(rawEntry.price);
    if (!(entry.price > 0)) errors.push('Limit entry price must be greater than 0.');
    if (entry.postOnly && cfg.mark && entry.price > 0) {
      const crosses = side === 'long' ? entry.price >= cfg.mark : entry.price <= cfg.mark;
      if (crosses) errors.push('Post-only limit would take liquidity at the current market price. Move it to the resting side or turn Post-only off.');
    }
    const tif = entry.timeInForce;
    if (assetClass === 'forex' && tif !== 'GTC' && tif !== 'DAY') warnings.push('IOC/FOK are simulated on the forex demo venue.');
    entry.levels = [{ id: uid('lv'), index: 0, price: entry.price, pct: 100, qty: null, filledQty: 0, status: 'pending' }];
  } else if (entryType === 'ladder') {
    const rawLevels = Array.isArray(rawEntry.levels) ? rawEntry.levels : [];
    if (rawLevels.length < 2) errors.push('A ladder entry needs at least 2 price levels.');
    if (rawLevels.length > 20) errors.push('A ladder entry can have at most 20 levels.');
    const levels = rawLevels.map((lv, i) => ({
      id: uid('lv'), index: i, price: num(lv.price),
      pct: lv.pct != null && lv.pct !== '' ? num(lv.pct) : null,
      qty: lv.qty != null && lv.qty !== '' ? num(lv.qty) : null,
      filledQty: 0, status: 'pending',
    }));
    let pctSum = 0; let qtySum = 0; let pctMode = 0; let qtyMode = 0;
    levels.forEach((lv, i) => {
      if (!(lv.price > 0)) errors.push(`Ladder level ${i + 1}: price must be greater than 0.`);
      if (lv.qty != null) {
        qtyMode += 1;
        if (!(lv.qty > 0)) errors.push(`Ladder level ${i + 1}: quantity must be greater than 0.`);
        else qtySum += lv.qty;
      } else if (lv.pct != null) {
        pctMode += 1;
        if (!(lv.pct > 0)) errors.push(`Ladder level ${i + 1}: percentage must be greater than 0.`);
        else pctSum += lv.pct;
      } else {
        errors.push(`Ladder level ${i + 1}: set a percentage or quantity.`);
      }
    });
    if (pctMode && qtyMode) errors.push('Use either percentages or quantities for all ladder levels, not both.');
    if (pctMode && levels.length >= 2 && Math.abs(pctSum - 100) > 0.01) errors.push(`Ladder percentages must add up to 100% (currently ${R2(pctSum)}%).`);
    if (qtyMode) levels.forEach((lv) => { lv.qty = lv.qty; });
    entry.levels = levels;
  } else {
    // market
    entry.levels = [{ id: uid('lv'), index: 0, price: null, pct: 100, qty: null, filledQty: 0, status: 'pending' }];
  }
  const refEntry = entryReferencePrice(entry, cfg.mark) || null;
  if (!(refEntry > 0)) errors.push(entryType === 'market' ? 'Current market price is unavailable - cannot plan a market entry right now.' : 'Enter a valid entry price.');
  if (constraints.tickSize > 0) {
    for (const lv of entry.levels) {
      if (lv.price > 0 && !isTickAligned(lv.price, constraints.tickSize)) errors.push(`Entry price ${lv.price} is not aligned with the venue tick size ${constraints.tickSize}.`);
    }
  }
  if (cfg.mark && (entryType === 'limit' || entryType === 'ladder')) {
    // Warn when a limit (non post-only) looks immediately marketable.
    if (entryType === 'limit' && entry.price > 0 && !entry.postOnly) {
      const marketable = side === 'long' ? entry.price >= cfg.mark : entry.price <= cfg.mark;
      if (marketable) warnings.push('Limit entry is at or through the current price and may fill immediately.');
    }
  }

  // ── Stop loss ──
  const rawSl = input.stopLoss || {};
  const slWanted = rawSl.enabled !== false;
  const slEnabled = slWanted && rawSl.price != null && rawSl.price !== '';
  const slPrice = num(rawSl.price);
  const slLimit = rawSl.limitPrice != null && rawSl.limitPrice !== '' ? num(rawSl.limitPrice) : null;
  const confirmMode = ['none', 'time', 'candle'].includes(rawSl.confirmation?.mode) ? rawSl.confirmation.mode : 'none';
  if (rawSl.confirmation?.mode != null && !['none', 'time', 'candle'].includes(rawSl.confirmation.mode)) errors.push(`Unknown stop-loss confirmation mode "${rawSl.confirmation.mode}".`);
  const confirmSeconds = num(rawSl.confirmation?.seconds) || 0;
  const confirmCooldown = Math.max(0, num(rawSl.confirmation?.cooldownSeconds) || 0);
  const confirmTf = rawSl.confirmation?.timeframe || '5m';
  const stopLoss = {
    enabled: slEnabled,
    initialPrice: slEnabled ? slPrice : null,
    price: slEnabled ? slPrice : null,
    limitPrice: slLimit != null && slLimit > 0 ? slLimit : null,
    confirmation: { mode: confirmMode, seconds: confirmMode === 'time' ? Math.max(0, confirmSeconds) : 0, cooldownSeconds: confirmMode === 'none' ? 0 : confirmCooldown, timeframe: confirmTf },
    timeoutMinutes: Math.max(0, num(rawSl.timeoutMinutes) || 0),
    timeoutAt: null,
    cooldownUntil: null,
    breachStartedAt: null,
    triggered: false,
    stopLimitActive: false,
    active: slEnabled,
  };
  if (slWanted && !(slPrice > 0)) errors.push('Stop loss price is required when the stop loss is enabled.');
  if (slEnabled) {
    if (slLimit != null) {
      if (assetClass === 'forex' || !cap.stopLimit) { errors.push('Stop-limit orders are not supported on this venue.'); stopLoss.limitPrice = null; }
      else if (side === 'long' && slLimit > (refEntry || cfg.mark || slPrice)) errors.push('Stop-limit sell price cannot be above the entry price.');
      else if (side === 'short' && slLimit < (refEntry || cfg.mark || slPrice)) errors.push('Stop-limit buy price cannot be below the entry price.');
      else if (!(slLimit > 0)) errors.push('Stop-limit price must be greater than 0.');
    }
    if (refEntry > 0) {
      if (side === 'long' && !(slPrice < refEntry)) errors.push('Long stop loss must be below the entry price.');
      if (side === 'short' && !(slPrice > refEntry)) errors.push('Short stop loss must be above the entry price.');
    }
    if (confirmMode === 'time' && !(confirmSeconds > 0)) errors.push('Stop-loss confirmation time must be greater than 0 seconds.');
    if (confirmMode !== 'none') warnings.push('Stop-loss confirmation is emulated by Scanr on the server; the stop only fires after the condition is met.');
    if (constraints.tickSize > 0 && slPrice > 0 && !isTickAligned(slPrice, constraints.tickSize)) {
      errors.push(`Stop loss ${slPrice} is not aligned with the venue tick size ${constraints.tickSize} - the venue may reject it.`);
    }
    if (slLimit > 0 && constraints.tickSize > 0 && !isTickAligned(slLimit, constraints.tickSize)) {
      errors.push(`Stop-limit ${slLimit} is not aligned with the venue tick size ${constraints.tickSize} - the venue may reject it.`);
    }
  }
  const unprotectedAcknowledged = !!input.unprotectedAcknowledged;
  if (!slWanted && !unprotectedAcknowledged) errors.push('Add a stop loss, or acknowledge that the position will be unprotected.');

  // ── Position size / risk ──
  const rawSize = input.size || {};
  const sizeMode = rawSize.mode === 'risk' ? 'risk' : 'qty';
  if (rawSize.mode != null && !['qty', 'risk'].includes(rawSize.mode)) errors.push(`Unknown size mode "${rawSize.mode}".`);
  let plannedQty = 0;
  let riskAmount = null;
  let riskPct = null;
  let requestedQty = num(rawSize.quantity);
  if (sizeMode === 'risk') {
    riskPct = num(rawSize.riskPct);
    riskAmount = num(rawSize.riskAmount);
    if (!(riskPct > 0) && !(riskAmount > 0)) errors.push('Enter a risk percentage or risk amount.');
    if (riskPct != null && riskPct > 100) errors.push('Risk % cannot be more than 100% of the paper balance.');
    const riskDollar = riskAmount > 0 ? riskAmount : (cfg.balance * (riskPct || 0)) / 100;
    if (riskDollar > cfg.balance + EPS) errors.push(`Risk amount ($${R2(riskDollar)}) exceeds available paper balance ($${R2(cfg.balance)}).`);
    if (!slEnabled || !(slPrice > 0)) errors.push('Risk-based sizing needs a stop loss to calculate position size.');
    else if (refEntry > 0) {
      const dist = Math.abs(refEntry - slPrice);
      if (!(dist > 0)) errors.push('Stop loss must be different from the entry price.');
      else plannedQty = riskDollar / ((dist + refEntry * cfg.feeRate * 2) * cfg.quoteToAccountRate);
    }
    if (riskAmount == null && riskPct > 0) riskAmount = riskDollar;
  } else {
    if (!(requestedQty > 0)) errors.push('Position quantity must be greater than 0.');
    plannedQty = requestedQty || 0;
  }
  if (plannedQty > 0) {
    if (constraints.qtyStep > 0) plannedQty = roundToStep(plannedQty, constraints.qtyStep);
    plannedQty = Math.floor((plannedQty + EPS) * 1e8) / 1e8;
    if (constraints.minQty > 0 && plannedQty + EPS < constraints.minQty) errors.push(`Quantity is below the venue minimum of ${constraints.minQty}.`);
    if (constraints.maxQty > 0 && plannedQty > constraints.maxQty + EPS) errors.push(`Quantity exceeds the venue maximum of ${constraints.maxQty}.`);
    if (!(plannedQty > 0)) errors.push('Position size rounds to zero at the venue quantity step.');
    if (refEntry > 0 && constraints.minNotional > 0) {
      const notional = plannedQty * refEntry * cfg.quoteToAccountRate;
      if (notional + EPS < constraints.minNotional) errors.push(`Order notional ($${R2(notional)}) is below the venue minimum of $${constraints.minNotional}.`);
    }
  }
  if (entryType === 'ladder') {
    const qtyLevels = entry.levels.filter((lv) => lv.qty != null);
    if (qtyLevels.length === entry.levels.length && plannedQty > 0) {
      const sum = qtyLevels.reduce((a, lv) => a + lv.qty, 0);
      if (Math.abs(sum - plannedQty) > Math.max(1e-8, plannedQty * 1e-6)) {
        errors.push(`Ladder level quantities add up to ${R8(sum)} but the planned position size is ${R8(plannedQty)} - they must match.`);
      }
      for (const lv of qtyLevels) {
        if (constraints.minQty > 0 && lv.qty + EPS < constraints.minQty) errors.push(`Ladder level quantity ${lv.qty} is below the venue minimum of ${constraints.minQty}.`);
        if (constraints.minNotional > 0 && lv.qty * lv.price * cfg.quoteToAccountRate + EPS < constraints.minNotional) errors.push('A ladder level is below the venue minimum notional.');
      }
    }
  }
  // Ladder quantities from planned qty
  if (entryType === 'ladder' && plannedQty > 0) {
    entry.levels.forEach((lv) => {
      if (lv.qty == null) lv.qty = Math.floor(((plannedQty * (lv.pct || 0)) / 100 + EPS) * 1e8) / 1e8;
    });
    if (constraints.qtyStep > 0) {
      let allocated = 0;
      entry.levels.forEach((lv, i) => {
        let q = roundToStep(Number(lv.qty) || 0, constraints.qtyStep);
        if (i === entry.levels.length - 1) q = Math.max(0, plannedQty - allocated);
        q = Math.floor((q + EPS) * 1e8) / 1e8;
        lv.qty = q;
        if (q > 0) allocated += q;
      });
    }
  }
  if (entryType === 'ladder' && plannedQty > 0 && entry.levels.some((lv) => !(lv.qty > 0))) {
    errors.push('Position size is too small to split across all ladder levels at the venue quantity step - reduce the number of levels or increase size.');
  }
  // Single-level entries use the whole planned size. Previously limit/market
  // levels left qty=null and the fill engine treated them as zero.
  if (entryType !== 'ladder' && entry.levels.length && plannedQty > 0) {
    entry.levels[0].qty = plannedQty;
  }
  // Margin / buying power check
  const marginUsed = plannedQty > 0 && refEntry > 0
    ? (market === 'spot' ? plannedQty * refEntry * cfg.quoteToAccountRate : (plannedQty * refEntry * cfg.quoteToAccountRate) / (leverage || 1))
    : 0;
  if (marginUsed > cfg.balance + 0.01) errors.push(`Required ${market === 'spot' ? 'cost' : 'margin'} ($${R2(marginUsed)}) exceeds available paper balance ($${R2(cfg.balance)}).`);

  // ── Take profits ──
  const rawTps = Array.isArray(input.takeProfits) ? input.takeProfits : [];
  if (rawTps.length > 10) errors.push('At most 10 take-profit targets are allowed.');
  let tpPctSum = 0; let tpQtySum = 0;
  const takeProfits = rawTps.map((tp, i) => {
    const price = num(tp.price);
    const pct = tp.pct != null && tp.pct !== '' ? num(tp.pct) : null;
    const qty = tp.qty != null && tp.qty !== '' ? num(tp.qty) : null;
    if (!(price > 0)) errors.push(`Take profit ${i + 1}: price must be greater than 0.`);
    if (!(pct > 0) && !(qty > 0)) errors.push(`Take profit ${i + 1}: set a percentage or quantity.`);
    if (pct != null && pct > 0) tpPctSum += pct;
    if (qty != null && qty > 0) tpQtySum += qty;
    if (price > 0 && refEntry > 0) {
      if (side === 'long' && !(price > refEntry)) errors.push(`Take profit ${i + 1} must be above the entry price for a long.`);
      if (side === 'short' && !(price < refEntry)) errors.push(`Take profit ${i + 1} must be below the entry price for a short.`);
    }
    return { id: uid('tp'), index: i, price, pct: pct != null ? pct : null, qty: qty != null ? qty : null, filledQty: 0, status: 'pending' };
  });
  const tpPriceKeys = takeProfits.filter((t) => t.price > 0).map((t) => `${t.price}`).filter((v, i, a) => a.indexOf(v) !== i);
  if (tpPriceKeys.length) errors.push('Two take-profit targets use the same price - combine them into one.');
  if (!oco && takeProfits.length) errors.push('OCO is off: remove take-profit targets or turn OCO bracket protection on.');
  if (constraints.tickSize > 0) {
    takeProfits.forEach((tp) => {
      if (tp.price > 0 && !isTickAligned(tp.price, constraints.tickSize)) {
        errors.push(`Take profit ${tp.index + 1} at ${tp.price} is not aligned with the venue tick size ${constraints.tickSize} - the venue may reject it.`);
      }
    });
  }
  if (tpPctSum > 100.0001) errors.push(`Take-profit percentages add up to ${R2(tpPctSum)}% - they cannot exceed 100%.`);
  if (tpQtySum > 0 && plannedQty > 0 && tpQtySum > plannedQty + 1e-8) errors.push('Take-profit quantities exceed the planned position size.');
  // sort nearest first (long ascending, short descending)
  takeProfits.sort((a, b) => (side === 'long' ? a.price - b.price : b.price - a.price));
  takeProfits.forEach((tp, i) => { tp.index = i; });
  // Fixed take-profits can be percentages or explicit quantities. Convert the
  // quantity-based part into a percentage of planned size so allocation checks
  // and the unallocated-remainder warning are accurate for both modes.
  const tpQtyAsPct = plannedQty > 0 ? (tpQtySum / plannedQty) * 100 : 0;
  const tpAllocatedPct = tpPctSum + tpQtyAsPct;

  // ── Trailing take profit ──
  const rawTtp = input.trailingTakeProfit || {};
  const ttpEnabled = !!rawTtp.enabled;
  const trailingTakeProfit = {
    enabled: ttpEnabled,
    pct: num(rawTtp.pct) || 0,
    activationPrice: num(rawTtp.activationPrice),
    activationProfitPct: num(rawTtp.activationProfitPct),
    trailPct: num(rawTtp.trailPct) || 0,
    activated: false, extremePrice: null, triggered: false, filledQty: 0, status: 'pending',
  };
  if (ttpEnabled) {
    if (!(trailingTakeProfit.pct > 0) || trailingTakeProfit.pct > 100) errors.push('Trailing take-profit percentage must be between 0 and 100.');
    if (!(trailingTakeProfit.trailPct > 0) || trailingTakeProfit.trailPct >= 100) errors.push('Trailing take-profit trail distance must be between 0 and 100%.');
    const hasActPrice = trailingTakeProfit.activationPrice > 0;
    const hasActPct = trailingTakeProfit.activationProfitPct > 0;
    if (!hasActPrice && !hasActPct) errors.push('Trailing take profit needs an activation price or activation profit %.');
    if (hasActPrice && refEntry > 0) {
      if (side === 'long' && !(trailingTakeProfit.activationPrice > refEntry)) errors.push('Trailing take-profit activation price must be above the entry price for a long.');
      if (side === 'short' && !(trailingTakeProfit.activationPrice < refEntry)) errors.push('Trailing take-profit activation price must be below the entry price for a short.');
    }
    if (tpAllocatedPct + trailingTakeProfit.pct > 100.0001) {
      errors.push(`Fixed take-profits (${R2(tpAllocatedPct)}%) plus trailing take-profit (${R2(trailingTakeProfit.pct)}%) cannot exceed 100%. Reduce one of them.`);
    }
    if (!oco) errors.push('OCO is off: turn off trailing take profit or turn OCO bracket protection on.');
    warnings.push('Trailing take profit is emulated by Scanr on the server.');
  }

  // ── Break even ──
  const rawBe = input.breakEven || {};
  const beEnabled = !!rawBe.enabled;
  const beTriggerType = rawBe.triggerType === 'profitPct' ? 'profitPct' : 'tp';
  if (rawBe.triggerType != null && !['tp', 'profitPct'].includes(rawBe.triggerType)) errors.push(`Unknown break-even trigger "${rawBe.triggerType}".`);
  if (num(rawBe.offsetPct) > 100) errors.push('Break-even offset % cannot exceed 100%.');
  const breakEven = {
    enabled: beEnabled,
    triggerType: beTriggerType,
    tpIndex: Number.isInteger(Number(rawBe.tpIndex)) ? Number(rawBe.tpIndex) : 0,
    profitPct: num(rawBe.profitPct) || 0,
    offsetPct: Math.max(0, num(rawBe.offsetPct) || 0),
    active: false, activatedAt: null, blockedNotified: false, skippedLogged: false,
  };
  if (beEnabled) {
    if (beTriggerType === 'tp' && !takeProfits.length) errors.push('Break-even after TP needs at least one take-profit target.');
    if (beTriggerType === 'tp' && (breakEven.tpIndex < 0 || breakEven.tpIndex >= takeProfits.length)) errors.push('Break-even TP trigger is out of range.');
    if (beTriggerType === 'profitPct' && !(breakEven.profitPct > 0)) errors.push('Break-even profit % trigger must be greater than 0.');
    if (!slWanted && !unprotectedAcknowledged) errors.push('Break-even needs a stop loss or an explicit unprotected acknowledgement.');
  }

  // ── Trailing stop ──
  const rawTs = input.trailingStop || {};
  const tsEnabled = !!rawTs.enabled;
  const tsDistanceType = rawTs.distanceType === 'price' ? 'price' : 'percent';
  if (rawTs.distanceType != null && !['percent', 'price'].includes(rawTs.distanceType)) errors.push(`Unknown trailing distance type "${rawTs.distanceType}".`);
  if (rawTs.activationType != null && !['immediate', 'price', 'profitPct'].includes(rawTs.activationType)) errors.push(`Unknown trailing activation type "${rawTs.activationType}".`);
  if (num(rawTs.stepPct) > 100) errors.push('Trailing step % cannot exceed 100%.');
  const tsActivationType = ['immediate', 'price', 'profitPct'].includes(rawTs.activationType) ? rawTs.activationType : 'immediate';
  const trailingStop = {
    enabled: tsEnabled,
    distanceType: tsDistanceType,
    distancePct: num(rawTs.distancePct) || 0,
    distance: num(rawTs.distance) || 0,
    activationType: tsActivationType,
    activationPrice: num(rawTs.activationPrice),
    activationProfitPct: num(rawTs.activationProfitPct) || 0,
    stepPct: num(rawTs.stepPct) || 0,
    stepPrice: num(rawTs.stepPrice) || 0,
    active: false, extremePrice: null, currentStop: null, activatedAt: null,
  };
  if (tsEnabled) {
    if (tsDistanceType === 'percent' && !(trailingStop.distancePct > 0)) errors.push('Trailing stop distance % must be greater than 0.');
    if (tsDistanceType === 'price' && !(trailingStop.distance > 0)) errors.push('Trailing stop distance must be greater than 0.');
    if (tsDistanceType === 'percent' && trailingStop.distancePct >= 100) errors.push('Trailing stop distance % must be below 100%.');
    if (tsActivationType === 'price') {
      if (!(trailingStop.activationPrice > 0)) errors.push('Trailing stop activation price must be greater than 0.');
      else if (refEntry > 0) {
        if (side === 'long' && !(trailingStop.activationPrice > refEntry)) errors.push('Trailing stop activation price must be above the entry price for a long.');
        if (side === 'short' && !(trailingStop.activationPrice < refEntry)) errors.push('Trailing stop activation price must be below the entry price for a short.');
      }
    }
    if (tsActivationType === 'profitPct' && !(trailingStop.activationProfitPct > 0)) errors.push('Trailing stop activation profit % must be greater than 0.');
    if (!slWanted && tsActivationType !== 'immediate' && !unprotectedAcknowledged) errors.push('Trailing stop needs a stop loss or an explicit unprotected acknowledgement.');
    warnings.push('Trailing stop is emulated by Scanr on the server (keep the backend running to stay protected).');
  }

  // ── Expiration ──
  const rawExp = input.expiration || {};
  const expEnabled = !!rawExp.enabled;
  const expType = rawExp.type === 'price' ? 'price' : 'time';
  if (rawExp.type != null && !['time', 'price'].includes(rawExp.type)) errors.push(`Unknown expiration type "${rawExp.type}".`);
  if (rawExp.priceCondition?.op != null && !['above', 'below'].includes(rawExp.priceCondition.op)) errors.push(`Unknown expiration price condition "${rawExp.priceCondition.op}".`);
  const expiration = {
    enabled: expEnabled, type: expType,
    durationMinutes: num(rawExp.durationMinutes) || 0,
    expiresAt: rawExp.expiresAt ? iso(rawExp.expiresAt) : null,
    priceCondition: { op: rawExp.priceCondition?.op === 'below' ? 'below' : 'above', price: num(rawExp.priceCondition?.price) || 0 },
    exitPosition: !!rawExp.exitPosition,
    triggered: false, at: null, ignoredOpenLogged: false,
  };
  if (expEnabled) {
    if (expType === 'time') {
      if (!expiration.expiresAt && !(expiration.durationMinutes > 0)) errors.push('Expiration needs a duration in minutes or an expiry time.');
      if (expiration.expiresAt && !Number.isFinite(Date.parse(expiration.expiresAt))) errors.push('Expiration time is not a valid date/time.');
      if (expiration.expiresAt && Date.parse(expiration.expiresAt) <= cfg.now) errors.push('Expiration time must be in the future.');
      if (!expiration.expiresAt && expiration.durationMinutes > 0) expiration.expiresAt = new Date(cfg.now + expiration.durationMinutes * 60000).toISOString();
    } else {
      if (!(expiration.priceCondition.price > 0)) errors.push('Price expiration needs a price greater than 0.');
    }
    if (expiration.exitPosition) warnings.push('Open position will be closed at market if the expiry time is reached.');
  }

  // ── Liquidation estimate (futures/forex with leverage) ──
  let liquidationPrice = null;
  if (cfg.mark && refEntry > 0 && cap.leverage && leverage > 1) {
    const mmr = assetClass === 'forex' ? 0.033 : 0.005;
    liquidationPrice = side === 'long'
      ? refEntry * (1 - (1 / leverage) + mmr)
      : refEntry * (1 + (1 / leverage) - mmr);
    if (liquidationPrice > 0 && slEnabled && slPrice > 0) {
      if (side === 'long' && slPrice < liquidationPrice) warnings.push('Stop loss is beyond the estimated liquidation price - the position could be liquidated before the stop triggers.');
      if (side === 'short' && slPrice > liquidationPrice) warnings.push('Stop loss is beyond the estimated liquidation price - the position could be liquidated before the stop triggers.');
    }
  }

  const coveredFixedAndTrailing = tpAllocatedPct + (ttpEnabled ? trailingTakeProfit.pct : 0);
  if (takeProfits.length && coveredFixedAndTrailing < 99.99) {
    warnings.push(`${R2(100 - coveredFixedAndTrailing)}% of the filled position has no take-profit target; it stays open for manual or trailing exit.`);
  }
  if (expEnabled && !expiration.exitPosition) warnings.push('Expiry only cancels unfilled entry orders. An open position keeps its protection.');
  warnings.push(`Scanr Demo paper mode: simulated fills at live prices, ${R2(cfg.feeRate * 100)}% fee per side.`);

  const order = {
    clientOrderId: String(input.clientOrderId || input.idempotencyKey || '').slice(0, 64) || uid('so'),
    name: String(input.name || '').trim().slice(0, 80),
    notes: String(input.notes || '').trim().slice(0, 1000),
    tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 12) : [],
    mode: 'paper', venue: 'demo', assetClass, market, symbol, side, leverage,
    status: 'pending_entry',
    pausedFromStatus: null,
    automationCancelled: false,
    oco,
    startAt,
    startedAt: null,
    protectionStatus: 'none',
    protectionError: '',
    constraints,
    entry, entryType,
    plannedQty: R8(plannedQty),
    sizeMode,
    riskPct: riskPct ?? null,
    riskAmount: riskAmount != null ? R2(riskAmount) : null,
    filledQty: 0,
    remainingQty: 0,
    avgEntryPrice: 0,
    exitAvgPrice: 0,
    stopLoss, takeProfits, trailingTakeProfit, breakEven, trailingStop, expiration,
    unprotectedAcknowledged: unprotectedAcknowledged && !slEnabled,
    marginUsed: R2(marginUsed),
    quoteToAccountRate: cfg.quoteToAccountRate,
    grossPnl: 0,
    fees: 0,
    realizedPnl: 0,
    unrealizedPnl: 0,
    exitFees: 0,
    closeReason: '',
    closeDetail: '',
    failureReason: '',
    lastPrice: cfg.mark || null,
    openedAt: null,
    closedAt: null,
    createdAt: iso(cfg.now),
    updatedAt: iso(cfg.now),
    events: [],
    fills: [],
    journalTradeId: null,
    walletSettled: false,
  };
  return { ok: errors.length === 0, errors, warnings, order, constraints, refEntry, liquidationPrice, feeRate: cfg.feeRate, balance: cfg.balance };
}

function previewOrder(input, ctx = {}) {
  const res = planOrder(input, ctx);
  const { order, refEntry } = res;
  const feeRate = res.feeRate;
  const plannedQty = order.plannedQty;
  const entryType = order.entry.type;
  const avgEntry = refEntry || 0;
  const dir = order.side === 'long' ? 1 : -1;
  const rate = Number(order.quoteToAccountRate) > 0 ? Number(order.quoteToAccountRate) : 1;
  const notional = avgEntry * plannedQty * rate;
  const entryFee = notional * feeRate;
  const slPrice = order.stopLoss.enabled ? order.stopLoss.price : null;
  const maxRiskAmount = slPrice && avgEntry > 0 ? (Math.abs(avgEntry - slPrice) + avgEntry * feeRate * 2) * plannedQty * rate : null;
  const maxRiskPct = maxRiskAmount != null && res.balance > 0 ? (maxRiskAmount / res.balance) * 100 : null;
  const tpLines = order.takeProfits.map((tp) => {
    const qty = tp.qty != null ? tp.qty : (plannedQty * (tp.pct || 0)) / 100;
    const reward = avgEntry > 0 ? (tp.price - avgEntry) * qty * dir * rate : 0;
    const rr = slPrice && avgEntry > 0 && Math.abs(avgEntry - slPrice) > 0 ? Math.abs(tp.price - avgEntry) / Math.abs(avgEntry - slPrice) : null;
    return { index: tp.index, price: tp.price, pct: tp.pct, qty: R8(qty), reward: R2(reward), rr: rr == null ? null : R2(rr) };
  });
  let exitFeeEstimate = 0;
  for (const tp of order.takeProfits) {
    const qty = tp.qty != null ? tp.qty : (plannedQty * (tp.pct || 0)) / 100;
    exitFeeEstimate += tp.price * qty * feeRate * rate;
  }
  const trailingQty = order.trailingTakeProfit.enabled ? plannedQty * order.trailingTakeProfit.pct / 100 : 0;
  const totalTpQty = order.takeProfits.reduce((s, tp) => s + (tp.qty != null ? tp.qty : plannedQty * (tp.pct || 0) / 100), 0) + trailingQty;
  const remainingQty = Math.max(0, plannedQty - totalTpQty);
  if (remainingQty > 0) exitFeeEstimate += avgEntry * remainingQty * feeRate * rate;
  let blendedRR = null;
  if (maxRiskAmount > 0 && order.takeProfits.length) {
    const reward = tpLines.reduce((s, t) => s + (Number(t.reward) || 0), 0);
    blendedRR = R2(reward / maxRiskAmount);
  }
  return {
    ok: res.ok,
    errors: res.errors,
    warnings: res.warnings,
    capabilities: capabilitiesFor(order.assetClass, order.market),
    preview: {
      referencePrice: avgEntry || null,
      entryType,
      estimatedAvgEntry: refEntry || null,
      plannedQty: R8(plannedQty),
      notional: R2(notional),
      marginRequired: order.marginUsed,
      leverage: order.leverage,
      liquidationPrice: res.liquidationPrice == null ? null : R8(res.liquidationPrice),
      maxRiskAmount: maxRiskAmount == null ? null : R2(maxRiskAmount),
      maxRiskPct: maxRiskPct == null ? null : R2(maxRiskPct),
      feeRate,
      estimatedFees: R2(entryFee + exitFeeEstimate),
      entryFeeEstimate: R2(entryFee),
      exitFeeEstimate: R2(exitFeeEstimate),
      tpLines,
      blendedRR,
      totalTpQty: R8(totalTpQty),
      remainingQty: R8(remainingQty),
      remainingPct: plannedQty > 0 ? R2((remainingQty / plannedQty) * 100) : 0,
      breakEvenPrice: order.breakEven.enabled ? (avgEntry > 0 ? R8(dir === 1 ? avgEntry * (1 + order.breakEven.offsetPct / 100) : avgEntry * (1 - order.breakEven.offsetPct / 100)) : null) : null,
      balance: R2(res.balance),
    },
  };
}

// ── Engine helpers ──────────────────────────────────────────────────────
function hasPendingEntryLevels(order) {
  return order.entry.levels.some((lv) => lv.status === 'pending');
}
function entryFilled(order) {
  return order.filledQty > EPS;
}
function pendingEntryQty(order) {
  return order.entry.levels.filter((lv) => lv.status === 'pending').reduce((s, lv) => s + (lv.qty || 0), 0);
}
function avgFillUpdate(order, qty, price) {
  const totalQty = order.filledQty + qty;
  order.avgEntryPrice = totalQty > EPS ? ((order.avgEntryPrice * order.filledQty) + price * qty) / totalQty : price;
  order.filledQty = totalQty;
  order.remainingQty += qty;
}
function recordFill(order, fill) {
  if (!Array.isArray(order.fills)) order.fills = [];
  order.fills.push({ id: uid('fl'), ...fill });
  if (order.fills.length > 500) order.fills = order.fills.slice(-500);
}
function cancelPendingEntries(order, now, reason) {
  const pending = order.entry.levels.filter((lv) => lv.status === 'pending');
  if (!pending.length) return 0;
  pending.forEach((lv) => { lv.status = 'cancelled'; });
  logEvent(order, 'entries_cancelled', `${pending.length} unfilled entry order${pending.length === 1 ? '' : 's'} cancelled (${reason}).`, { reason, count: pending.length, qty: R8(pending.reduce((s, lv) => s + (lv.qty || 0), 0)) }, now);
  return pending.length;
}
function cancelPendingTps(order, now, reason) {
  let n = 0;
  for (const tp of order.takeProfits) {
    if (tp.status === 'pending' || tp.status === 'partial') { tp.status = 'cancelled'; n += 1; }
  }
  if (order.trailingTakeProfit.enabled && !order.trailingTakeProfit.triggered && order.trailingTakeProfit.status !== 'filled') {
    order.trailingTakeProfit.status = 'cancelled';
  }
  if (n) logEvent(order, 'tps_cancelled', `${n} pending take-profit order${n === 1 ? '' : 's'} cancelled (${reason}).`, { reason }, now);
  return n;
}
function setStatus(order, next, now, reason = '') {
  if (order.status === next) return;
  const from = order.status;
  order.status = next;
  logEvent(order, 'state_changed', `Status changed: ${from} -> ${next}${reason ? ` (${reason})` : ''}`, { from, to: next, reason }, now);
}
function deriveOpenStatus(order) {
  if (hasPendingEntryLevels(order) && order.filledQty > EPS) return 'partially_filled_entry';
  if (order.stopLoss.stopLimitActive) return 'closing';
  if (order.trailingStop.enabled && order.trailingStop.active) return 'trailing_active';
  if (order.trailingTakeProfit.enabled && order.trailingTakeProfit.activated && !order.trailingTakeProfit.triggered) return 'trailing_active';
  if (order.takeProfits.some((tp) => (tp.filledQty || 0) > EPS) || (order.trailingTakeProfit.filledQty || 0) > EPS) return 'partially_taken_profit';
  if (order.filledQty > EPS) return hasPendingEntryLevels(order) ? 'partially_filled_entry' : 'open';
  return order.status;
}
function refreshRealized(order) {
  order.grossPnl = R8(order.grossPnl || 0);
  order.fees = R8(order.fees || 0);
  order.realizedPnl = R2((order.grossPnl || 0) - (order.fees || 0));
}
function updateExitAvg(order, qty, price) {
  const closedQty = order.closedQty || 0;
  const total = closedQty + qty;
  order.exitAvgPrice = total > EPS ? ((order.exitAvgPrice || 0) * closedQty + price * qty) / total : price;
  order.closedQty = total;
}

function finalizeStatus(order, status, reason, detail, now) {
  order.closeReason = reason;
  order.closeDetail = detail || '';
  order.pausedFromStatus = null;
  order.closedAt = iso(now);
  order.updatedAt = iso(now);
  order.unrealizedPnl = 0;
  // Terminal orders have no working protection. Clearing these flags is what
  // proves on the dashboard that no stop or trailing order was left orphaned.
  order.stopLoss.breachStartedAt = null;
  order.stopLoss.stopLimitActive = false;
  order.stopLoss.active = false;
  if (order.protectionStatus !== 'rejected') order.protectionStatus = 'closed';
  const prev = order.status;
  order.status = status;
  const type = status === 'cancelled' ? 'order_cancelled' : status === 'expired' ? 'order_expired' : status === 'failed' ? 'order_failed' : 'order_closed';
  const label = status === 'cancelled' ? 'Smart Order cancelled' : status === 'expired' ? 'Smart Order expired' : status === 'failed' ? 'Smart Order failed' : 'Smart Order closed';
  logEvent(order, type, `${label} - ${reasonLabel(reason)}${detail ? ` (${detail.replace(/_/g, ' ')})` : ''}.`, {
    from: prev, to: status, reason, detail: detail || '', realizedPnl: order.realizedPnl, fees: order.fees,
  }, now);
}

function reasonLabel(reason) {
  switch (reason) {
    case 'tp': return 'take profit hit';
    case 'sl': return 'stop loss hit';
    case 'timeout': return 'stop-loss timeout reached';
    case 'manual': return 'closed manually';
    case 'cancelled': return 'cancelled by user';
    case 'expired': return 'expired';
    case 'venue_rejected': return 'venue rejected';
    case 'liquidation': return 'liquidated';
    case 'failed': return 'failed';
    default: return reason || 'closed';
  }
}

const acctRate = (order) => (Number(order.quoteToAccountRate) > 0 ? Number(order.quoteToAccountRate) : 1);
function closeRemainingAtMarket(order, price, reason, detail, now, feeRate) {
  const qty = order.remainingQty;
  if (!(qty > EPS)) {
    finalizeStatus(order, reason === 'cancelled' ? 'cancelled' : reason === 'expired' ? 'expired' : reason === 'failed' ? 'failed' : 'closed', reason, detail, now);
    return;
  }
  // A closing position must never leave working entry or take-profit orders behind.
  cancelPendingEntries(order, now, reason);
  cancelPendingTps(order, now, reason);
  const dir = order.side === 'long' ? 1 : -1;
  const gross = (price - order.avgEntryPrice) * qty * dir * acctRate(order);
  const fee = price * qty * (feeRate || 0) * acctRate(order);
  order.grossPnl = (order.grossPnl || 0) + gross;
  order.fees = (order.fees || 0) + fee;
  order.exitFees = (order.exitFees || 0) + fee;
  order.remainingQty = 0;
  updateExitAvg(order, qty, price);
  recordFill(order, { at: iso(now), kind: 'exit', reason, price, qty, grossPnl: R2(gross), fee: R8(fee), note: detail || '' });
  refreshRealized(order);
  const status = reason === 'cancelled' ? 'cancelled' : reason === 'expired' ? 'expired' : reason === 'failed' ? 'failed' : 'closed';
  const evType = reason === 'sl' ? 'sl_filled' : reason === 'manual' ? 'manual_close' : reason === 'expired' ? 'expiry_exit' : reason === 'cancelled' ? 'cancel_close' : 'exit_filled';
  logEvent(order, evType, `${reasonLabel(reason)} at ${price} for ${R8(qty)} (${detail || reason}).`, {
    price, qty: R8(qty), grossPnl: R2(gross), fee: R8(fee), pnl: R2(gross - fee), reason, detail: detail || '',
  }, now);
  finalizeStatus(order, status, reason, detail, now);
}

function applyStopLimitTrigger(order, price, now, detail) {
  if (order.stopLoss.limitPrice > 0) {
    order.stopLoss.triggered = true;
    order.stopLoss.stopLimitActive = true;
    order.stopLoss.breachStartedAt = null;
    cancelPendingTps(order, now, 'stop_limit_placed');
    setStatus(order, 'closing', now, 'stop_limit_placed');
    logEvent(order, 'stop_limit_placed', `Stop triggered at ${order.stopLoss.price}; stop-limit ${order.stopLoss.limitPrice > 0 ? order.stopLoss.limitPrice : ''} placed for ${R8(order.remainingQty)}.`, {
      price: order.stopLoss.price, limitPrice: order.stopLoss.limitPrice, qty: R8(order.remainingQty), mode: order.stopLoss.confirmation.mode,
    }, now);
    return false;
  }
  order.stopLoss.triggered = true;
  order.stopLoss.breachStartedAt = null;
  logEvent(order, 'sl_triggered', `Stop loss triggered at ${order.stopLoss.price} (market ${price}).`, {
    price: order.stopLoss.price, marketPrice: price, qty: R8(order.remainingQty), mode: order.stopLoss.confirmation.mode,
  }, now);
  closeRemainingAtMarket(order, price, 'sl', detail || 'stop_loss', now, order._feeRate || 0);
  return true;
}

function candidateTrailingStop(ts, extreme, dir = 1) {
  if (ts.distanceType === 'price') return dir === 1 ? extreme - ts.distance : extreme + ts.distance;
  return dir === 1 ? extreme * (1 - ts.distancePct / 100) : extreme * (1 + ts.distancePct / 100);
}

function tickTrailingStop(order, price, now, feeRate) {
  const ts = order.trailingStop;
  if (!ts.enabled) return false;
  const dir = order.side === 'long' ? 1 : -1;
  const entry = order.avgEntryPrice;
  if (!ts.active) {
    let activate = false;
    if (ts.activationType === 'immediate') activate = true;
    else if (ts.activationType === 'price') activate = ts.activationPrice > 0 && (dir === 1 ? price >= ts.activationPrice : price <= ts.activationPrice);
    else if (ts.activationType === 'profitPct') {
      if (ts.activationProfitPct > 0 && entry > 0) {
        const target = dir === 1 ? entry * (1 + ts.activationProfitPct / 100) : entry * (1 - ts.activationProfitPct / 100);
        activate = dir === 1 ? price >= target : price <= target;
      }
    }
    if (!activate) return false;
    ts.active = true;
    ts.activatedAt = iso(now);
    ts.extremePrice = price;
    const cand = candidateTrailingStop(ts, price, dir);
    const old = order.stopLoss.enabled ? order.stopLoss.price : null;
    // Never loosen an existing stop, and never set a non-positive stop.
    const favourable = cand > 0 && (old == null || (dir === 1 ? cand > old : cand < old));
    if (!favourable) {
      ts.currentStop = old;
      logEvent(order, 'trailing_stop_activated', `Trailing stop activated; existing stop ${old} is already tighter than the trailing candidate ${R8(cand)}, so it was kept.`, { price, oldValue: old, newValue: old, extreme: price }, now);
      return true;
    }
    order.stopLoss.enabled = true;
    order.stopLoss.active = true;
    order.stopLoss.price = R8(cand);
    order.stopLoss.breachStartedAt = null;
    ts.currentStop = order.stopLoss.price;
    logEvent(order, 'trailing_stop_activated', `Trailing stop activated at ${order.stopLoss.price} (${ts.distanceType === 'price' ? ts.distance : `${ts.distancePct}%`} behind ${price}).`, {
      price, oldValue: old, newValue: order.stopLoss.price, extreme: price,
    }, now);
    return true;
  }
  const prevExtreme = ts.extremePrice != null ? ts.extremePrice : price;
  const newExtreme = dir === 1 ? Math.max(prevExtreme, price) : Math.min(prevExtreme, price);
  ts.extremePrice = newExtreme;
  const cand = candidateTrailingStop(ts, newExtreme, dir);
  if (!(cand > 0)) return false;
  const cur = order.stopLoss.enabled ? order.stopLoss.price : null;
  const better = cur == null || (dir === 1 ? cand > cur + EPS : cand < cur - EPS);
  if (!better) return false;
  const step = ts.stepPrice > 0 ? ts.stepPrice : (ts.stepPct > 0 ? Math.abs(newExtreme) * ts.stepPct / 100 : 0);
  if (cur != null && step > 0 && Math.abs(cand - cur) + EPS < step) return false;
  order.stopLoss.enabled = true;
  order.stopLoss.active = true;
  order.stopLoss.price = R8(cand);
  order.stopLoss.breachStartedAt = null;
  ts.currentStop = order.stopLoss.price;
  logEvent(order, 'trailing_stop_updated', `Trailing stop moved ${cur == null ? 'to' : 'from'} ${cur == null ? '' : cur} ${cur == null ? '' : 'to '}${order.stopLoss.price} (extreme ${newExtreme}).`, {
    price, oldValue: cur, newValue: order.stopLoss.price, extreme: newExtreme,
  }, now);
  return true;
}

function attemptBreakEven(order, price, now) {
  const be = order.breakEven;
  if (!be.enabled || be.active) return false;
  if (!(order.remainingQty > EPS)) return false;
  const dir = order.side === 'long' ? 1 : -1;
  const entry = order.avgEntryPrice;
  if (!(entry > 0)) return false;
  let triggered = false;
  if (be.triggerType === 'tp') {
    const tp = order.takeProfits[be.tpIndex];
    triggered = !!tp && (tp.filledQty || 0) > EPS;
  } else {
    const target = dir === 1 ? entry * (1 + be.profitPct / 100) : entry * (1 - be.profitPct / 100);
    triggered = dir === 1 ? price >= target : price <= target;
  }
  if (!triggered) return false;
  const newStop = dir === 1 ? entry * (1 + be.offsetPct / 100) : entry * (1 - be.offsetPct / 100);
  const old = order.stopLoss.enabled ? order.stopLoss.price : null;
  const favorable = old == null || (dir === 1 ? newStop > old + EPS : newStop < old - EPS);
  if (!favorable) {
    if (!be.skippedLogged) {
      be.skippedLogged = true;
      logEvent(order, 'break_even_skipped', `Break-even not needed: current stop ${old} is already better than entry ${R8(newStop)}.`, {
        oldValue: old, newValue: R8(newStop), price,
      }, now);
    }
    return false;
  }
  const wrongSide = dir === 1 ? newStop >= price - EPS : newStop <= price + EPS;
  if (wrongSide) {
    if (!be.blockedNotified) {
      be.blockedNotified = true;
      logEvent(order, 'break_even_blocked', `Break-even stop not moved: price ${price} has already reached the entry level. It will move once price is back in profit.`, {
        oldValue: old, newValue: R8(newStop), price,
      }, now);
    }
    return false;
  }
  order.stopLoss.enabled = true;
  order.stopLoss.active = true;
  order.stopLoss.price = R8(newStop);
  order.stopLoss.breachStartedAt = null;
  be.active = true;
  be.activatedAt = iso(now);
  be.blockedNotified = false;
  logEvent(order, 'break_even_activated', `Break-even activated: stop moved ${old == null ? 'to' : 'from ' + old + ' to '}${order.stopLoss.price}.`, {
    price, oldValue: old, newValue: order.stopLoss.price, offsetPct: be.offsetPct,
  }, now);
  return true;
}

function fillEntryLevel(order, level, price, now, feeRate) {
  const qty = Number(level.qty) || 0;
  if (!(qty > 0)) { level.status = 'cancelled'; return; }
  const fillPrice = price;
  const fee = fillPrice * qty * (feeRate || 0) * acctRate(order);
  const prevFilled = order.filledQty;
  avgFillUpdate(order, qty, fillPrice);
  order.fees = (order.fees || 0) + fee;
  if (!order.openedAt) order.openedAt = iso(now);
  if (order.stopLoss && order.stopLoss.enabled && Number(order.stopLoss.timeoutMinutes) > 0 && !order.stopLoss.timeoutAt) {
    order.stopLoss.timeoutAt = iso(nowMsOf(now) + Number(order.stopLoss.timeoutMinutes) * 60000);
  }
  level.filledQty = qty;
  level.avgFillPrice = fillPrice;
  level.status = 'filled';
  recordFill(order, { at: iso(now), kind: 'entry', levelId: level.id, price: fillPrice, qty, fee: R8(fee) });
  const partial = hasPendingEntryLevels(order);
  logEvent(order, 'entry_filled', `${partial ? 'Partially filled' : 'Entry filled'}: ${R8(qty)} at ${fillPrice}${partial ? ` - waiting for remaining ${R8(pendingEntryQty(order))}` : ''}.`, {
    price: fillPrice, qty: R8(qty), levelId: level.id, fee: R8(fee), filledQty: R8(order.filledQty), averageEntry: R8(order.avgEntryPrice), partial,
  }, now);
  if (prevFilled <= EPS) {
    logEvent(order, 'position_opened', `Position opened: ${order.side} ${R8(order.filledQty)} ${order.symbol} at average ${R8(order.avgEntryPrice)}.`, {
      price: order.avgEntryPrice, qty: R8(order.filledQty),
    }, now);
  } else {
    logEvent(order, 'entry_average_updated', `Average entry updated to ${R8(order.avgEntryPrice)} on ${R8(order.filledQty)} filled.`, {
      price: order.avgEntryPrice, qty: R8(order.filledQty),
    }, now);
  }
  // Re-open previously filled TPs if a later ladder fill raises their target
  for (const tp of order.takeProfits) {
    if (tp.status === 'filled') {
      const target = tp.qty != null ? tp.qty : order.filledQty * (tp.pct || 0) / 100;
      if (target - (tp.filledQty || 0) > EPS) tp.status = 'pending';
    }
  }
  if (order.trailingTakeProfit.enabled && order.trailingTakeProfit.status === 'filled') {
    const target = order.filledQty * (order.trailingTakeProfit.pct || 0) / 100;
    if (target - (order.trailingTakeProfit.filledQty || 0) > EPS) {
      order.trailingTakeProfit.triggered = false;
      order.trailingTakeProfit.status = 'pending';
    }
  }
  // A brand-new fill has not been accepted by the venue yet. Protection is
  // validated/placed on the next engine step before any stop or target runs.
  if (order.protectionStatus === 'none' || !order.protectionStatus) order.protectionStatus = 'pending';
  refreshRealized(order);
}

function ensureProtection(order, now, price) {
  if (order.remainingQty <= EPS) return true;
  if (order.protectionStatus === 'active') return true;
  const c = order.constraints || {};
  const sl = order.stopLoss || {};
  const problems = [];
  if (sl.enabled && sl.price > 0 && c.tickSize > 0 && !isTickAligned(sl.price, c.tickSize)) {
    problems.push(`Venue rejected stop loss at ${sl.price}: price is not aligned to tick size ${c.tickSize}.`);
  }
  if (sl.enabled && sl.limitPrice > 0 && c.tickSize > 0 && !isTickAligned(sl.limitPrice, c.tickSize)) {
    problems.push(`Venue rejected stop-limit at ${sl.limitPrice}: price is not aligned to tick size ${c.tickSize}.`);
  }
  for (const tp of order.takeProfits || []) {
    if ((tp.status === 'pending' || tp.status === 'partial') && c.tickSize > 0 && !isTickAligned(tp.price, c.tickSize)) {
      problems.push(`Venue rejected take profit ${tp.index + 1} at ${tp.price}: price is not aligned to tick size ${c.tickSize}.`);
    }
  }
  if (problems.length) {
    const reason = problems.join(' ');
    order.protectionStatus = 'rejected';
    order.protectionError = reason;
    order.failureReason = reason;
    order.stopLoss.active = false;
    // Stop adding exposure once protection could not be placed.
    cancelPendingEntries(order, now, 'protection_rejected');
    logEvent(order, 'protection_rejected', `${reason} The position is UNPROTECTED and the Smart Order was paused.`, {
      price, stop: sl.price || null, qty: R8(order.remainingQty), reason, problems,
    }, now);
    if (order.status !== 'paused') {
      order.pausedFromStatus = deriveOpenStatus(order);
      setStatus(order, 'paused', now, 'protection_rejected');
    }
    order.updatedAt = iso(now);
    return false;
  }
  order.protectionStatus = 'active';
  order.protectionError = '';
  order.failureReason = '';
  order.stopLoss.active = !!order.stopLoss.enabled;
  const pendingTps = (order.takeProfits || []).filter((tp) => tp.status === 'pending' || tp.status === 'partial').length;
  logEvent(order, 'protection_placed', order.stopLoss.enabled
    ? `Protection accepted: stop loss at ${order.stopLoss.price} protecting ${R8(order.remainingQty)}; ${pendingTps} take-profit target${pendingTps === 1 ? '' : 's'} active.`
    : `No stop loss (explicitly unprotected); ${pendingTps} take-profit target${pendingTps === 1 ? '' : 's'} active for ${R8(order.remainingQty)}.`, {
    price, stop: order.stopLoss.price || null, qty: R8(order.remainingQty), takeProfits: pendingTps, unprotected: !order.stopLoss.enabled,
  }, now);
  return true;
}

function fillTakeProfit(order, tp, price, now, feeRate) {
  const targetQty = tp.qty != null ? tp.qty : order.filledQty * (tp.pct || 0) / 100;
  const remainingTarget = targetQty - (tp.filledQty || 0);
  if (!(remainingTarget > EPS)) return 0;
  const qty = Math.min(remainingTarget, order.remainingQty);
  if (!(qty > EPS)) return 0;
  const fillPrice = tp.price;
  const dir = order.side === 'long' ? 1 : -1;
  const gross = (fillPrice - order.avgEntryPrice) * qty * dir * acctRate(order);
  const fee = fillPrice * qty * (feeRate || 0) * acctRate(order);
  order.grossPnl = (order.grossPnl || 0) + gross;
  order.fees = (order.fees || 0) + fee;
  order.exitFees = (order.exitFees || 0) + fee;
  order.remainingQty -= qty;
  tp.filledQty = (tp.filledQty || 0) + qty;
  updateExitAvg(order, qty, fillPrice);
  recordFill(order, { at: iso(now), kind: 'tp', tpId: tp.id, tpIndex: tp.index, price: fillPrice, qty, grossPnl: R2(gross), fee: R8(fee) });
  refreshRealized(order);
  const full = tp.filledQty >= targetQty - EPS;
  tp.status = full ? 'filled' : 'partial';
  logEvent(order, full ? 'tp_filled' : 'tp_partially_filled', `Take profit ${tp.index + 1} ${full ? 'filled' : 'partially filled'}: ${R8(qty)} at ${fillPrice} (${R2(gross - fee)} net).`, {
    price: fillPrice, qty: R8(qty), tpId: tp.id, tpIndex: tp.index, pnl: R2(gross - fee), grossPnl: R2(gross), fee: R8(fee),
    remainingQty: R8(order.remainingQty), targetQty: R8(targetQty),
  }, now);
  if (order.remainingQty <= EPS) {
    order.remainingQty = 0;
    cancelPendingEntries(order, now, 'position_closed');
    cancelPendingTps(order, now, 'position_closed');
    finalizeStatus(order, 'closed', 'tp', 'take_profit', now);
  }
  return qty;
}

function fillTrailingTakeProfit(order, price, now, feeRate) {
  const ttp = order.trailingTakeProfit;
  if (!ttp.enabled || ttp.triggered || order.remainingQty <= EPS) return false;
  const dir = order.side === 'long' ? 1 : -1;
  const entry = order.avgEntryPrice;
  if (!ttp.activated) {
    let act = false;
    if (ttp.activationPrice > 0) act = dir === 1 ? price >= ttp.activationPrice : price <= ttp.activationPrice;
    else if (ttp.activationProfitPct > 0 && entry > 0) {
      const target = dir === 1 ? entry * (1 + ttp.activationProfitPct / 100) : entry * (1 - ttp.activationProfitPct / 100);
      act = dir === 1 ? price >= target : price <= target;
    }
    if (!act) return false;
    ttp.activated = true;
    ttp.extremePrice = price;
    logEvent(order, 'trailing_tp_activated', `Trailing take profit activated at ${price} (trail ${ttp.trailPct}% from the high).`, {
      price, extreme: price, trailPct: ttp.trailPct, activationPrice: ttp.activationPrice || null,
    }, now);
    return false;
  }
  const prev = ttp.extremePrice != null ? ttp.extremePrice : price;
  const nextExtreme = dir === 1 ? Math.max(prev, price) : Math.min(prev, price);
  ttp.extremePrice = nextExtreme;
  const triggerPrice = dir === 1 ? nextExtreme * (1 - ttp.trailPct / 100) : nextExtreme * (1 + ttp.trailPct / 100);
  const hit = dir === 1 ? price <= triggerPrice + EPS : price >= triggerPrice - EPS;
  if (!hit) return false;
  const targetQty = order.filledQty * (ttp.pct || 0) / 100;
  const qty = Math.min(Math.max(0, targetQty - (ttp.filledQty || 0)), order.remainingQty);
  if (!(qty > EPS)) { ttp.triggered = true; ttp.status = 'filled'; return false; }
  const gross = (price - entry) * qty * dir * acctRate(order);
  const fee = price * qty * (feeRate || 0) * acctRate(order);
  order.grossPnl = (order.grossPnl || 0) + gross;
  order.fees = (order.fees || 0) + fee;
  order.exitFees = (order.exitFees || 0) + fee;
  order.remainingQty -= qty;
  ttp.filledQty = (ttp.filledQty || 0) + qty;
  ttp.triggered = true;
  ttp.status = 'filled';
  updateExitAvg(order, qty, price);
  recordFill(order, { at: iso(now), kind: 'trailing_tp', price, qty, grossPnl: R2(gross), fee: R8(fee), note: `extreme ${nextExtreme}` });
  refreshRealized(order);
  logEvent(order, 'trailing_tp_triggered', `Trailing take profit triggered: sold ${R8(qty)} at ${price} after retracing ${ttp.trailPct}% from ${nextExtreme}.`, {
    price, qty: R8(qty), extreme: nextExtreme, triggerPrice: R8(triggerPrice), pnl: R2(gross - fee), fee: R8(fee), remainingQty: R8(order.remainingQty),
  }, now);
  if (order.remainingQty <= EPS) {
    order.remainingQty = 0;
    cancelPendingEntries(order, now, 'position_closed');
    cancelPendingTps(order, now, 'position_closed');
    finalizeStatus(order, 'closed', 'tp', 'trailing_take_profit', now);
  }
  return true;
}

// ── Main tick ───────────────────────────────────────────────────────────
function advanceOrder(order, market = {}) {
  if (!order || TERMINAL.has(order.status)) return order;
  // A saved draft is not live until it is explicitly activated.
  if (order.status === 'draft' || order.status === 'validating') return order;
  const price = Number(market.price);
  if (!(price > 0)) return order;
  const now = nowMsOf(market.now != null ? market.now : Date.now());
  const feeRate = Number(order._feeRate) >= 0 ? Number(order._feeRate) : DEFAULT_FEE_RATE;
  order._feeRate = feeRate;
  order.lastPrice = price;
  order.updatedAt = iso(now);
  const dir = order.side === 'long' ? 1 : -1;
  const isPaused = order.status === 'paused';
  const candleClosed = !!market.candleClosed;
  const candleClose = Number(market.candleClose) > 0 ? Number(market.candleClose) : price;

  // Altrady-style delayed start: nothing (including expiry or entry fills) is
  // evaluated until the configured start time arrives.
  if (order.startAt) {
    const startMs = Date.parse(order.startAt);
    if (Number.isFinite(startMs) && now < startMs) {
      order.unrealizedPnl = order.remainingQty > EPS ? R2((price - order.avgEntryPrice) * order.remainingQty * dir * acctRate(order)) : 0;
      return order;
    }
    if (!order.startedAt) {
      order.startedAt = iso(now);
      logEvent(order, 'order_started', `Smart Order started at ${iso(now)} (scheduled for ${order.startAt}).`, { price, startAt: order.startAt }, now);
    }
  }

  // Pending stop-limit exit: only waiting for its limit price to trade.
  if (order.stopLoss.stopLimitActive && order.remainingQty > EPS) {
    const lpx = order.stopLoss.limitPrice || 0;
    const crossed = dir === 1 ? price >= lpx : price <= lpx;
    if (crossed) {
      logEvent(order, 'sl_filled', `Stop-limit exit filled at ${lpx}.`, { price: lpx, marketPrice: price, qty: R8(order.remainingQty), mode: 'stop_limit' }, now);
      order.stopLoss.triggered = true;
      closeRemainingAtMarket(order, lpx, 'sl', 'stop_limit', now, feeRate);
    } else {
      order.unrealizedPnl = R2((price - order.avgEntryPrice) * order.remainingQty * dir * acctRate(order));
    }
    return order;
  }

  // Protection was rejected by the venue: nothing may pretend to be protected
  // until the user edits the plan and explicitly resumes the Smart Order.
  if (order.status === 'paused' && order.protectionStatus === 'rejected') {
    order.unrealizedPnl = R2((price - order.avgEntryPrice) * order.remainingQty * dir * acctRate(order));
    order.updatedAt = iso(now);
    return order;
  }

  // Liquidation enforcement (leveraged paper): checked before SL/TP so a
  // gap through the stop cannot lose more than the margin.
  if (order.remainingQty > EPS && order.avgEntryPrice > 0 && Number(order.leverage) > 1 && order.market !== 'spot') {
    const mmr = order.assetClass === 'forex' ? 0.033 : 0.005;
    const liq = dir === 1
      ? order.avgEntryPrice * (1 - (1 / order.leverage) + mmr)
      : order.avgEntryPrice * (1 + (1 / order.leverage) - mmr);
    if (liq > 0 && (dir === 1 ? price <= liq : price >= liq)) {
      logEvent(order, 'liquidated', `Position liquidated at ${R8(liq)} (${order.leverage}x, market ${price}).`, { price: R8(liq), marketPrice: price, qty: R8(order.remainingQty) }, now);
      closeRemainingAtMarket(order, liq, 'liquidation', 'liquidation', now, feeRate);
      return order;
    }
  }
  if (isPaused) {
    // Paused: no new entry fills, no expiry exit, no automation. Fixed SL/TP
    // below still protect an open position.
    if (order.filledQty <= EPS) { order.unrealizedPnl = 0; return order; }
  }
  // 1) Expiration / time-in-force ─────────────────────────────────────────
  let expTriggered = false;
  const exp = order.expiration;
  if (exp.enabled && !exp.triggered) {
    let cond = false;
    if (exp.type === 'time') {
      const t = exp.expiresAt ? Date.parse(exp.expiresAt) : NaN;
      cond = Number.isFinite(t) && now >= t;
    } else if (exp.type === 'price') {
      const pc = exp.priceCondition;
      if (pc && pc.price > 0) cond = pc.op === 'below' ? price <= pc.price : price >= pc.price;
    }
    if (cond) {
      exp.triggered = true;
      exp.at = iso(now);
      expTriggered = true;
      logEvent(order, 'expiration_triggered', exp.type === 'time' ? `Expiration time reached (${exp.expiresAt}).` : `Price expiration condition met (${exp.priceCondition.op} ${exp.priceCondition.price}; market ${price}).`, {
        price, expiresAt: exp.expiresAt || null, condition: exp.type === 'price' ? exp.priceCondition : null,
      }, now);
    }
  }
  if (!expTriggered && order.entry.timeInForce === 'DAY' && hasPendingEntryLevels(order)) {
    const created = Date.parse(order.createdAt);
    if (Number.isFinite(created)) {
      const d = new Date(created);
      const endOfDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
      if (now >= endOfDay) {
        expTriggered = true;
        logEvent(order, 'expiration_triggered', 'Day order expired at the end of the UTC trading day.', { price, expiresAt: new Date(endOfDay).toISOString() }, now);
      }
    }
  }
  if (expTriggered) {
    if (order.filledQty <= EPS) {
      cancelPendingEntries(order, now, 'expired');
      cancelPendingTps(order, now, 'expired');
      order.protectionStatus = 'cancelled';
      order.stopLoss.active = false;
      order.pausedFromStatus = null;
      finalizeStatus(order, 'expired', 'expired', 'entry_not_filled', now);
      return order;
    }
    if (hasPendingEntryLevels(order)) {
      cancelPendingEntries(order, now, 'expired');
      logEvent(order, 'expiration_partial_entry', 'Expiry cancelled the remaining unfilled entry orders; the filled position stays protected.', { filledQty: R8(order.filledQty), remainingQty: R8(order.remainingQty) }, now);
    }
    if (!isPaused && order.remainingQty > EPS && order.expiration.exitPosition) {
      logEvent(order, 'expiry_exit', 'Exit-on-expiration selected - closing the open position at market.', { price, qty: R8(order.remainingQty) }, now);
      cancelPendingEntries(order, now, 'expired_exit');
      closeRemainingAtMarket(order, price, 'expired', 'exit_on_expiration', now, feeRate);
      return order;
    }
    if (order.remainingQty > EPS && !exp.ignoredOpenLogged) {
      exp.ignoredOpenLogged = true;
      logEvent(order, 'expiration_ignored', 'Expiration passed with an open position - stop loss and take profits were left active.', { price, remainingQty: R8(order.remainingQty) }, now);
    }
  }

  // 2) Entry fills ────────────────────────────────────────────────────────
  if (!isPaused && hasPendingEntryLevels(order)) {
    if (order.entry.timeInForce === 'FOK' && order.entry.type !== 'market' && order.filledQty <= EPS) {
      const allFillable = order.entry.levels.filter((lv) => lv.status === 'pending')
        .every((lv) => lv.price > 0 && (dir === 1 ? price <= lv.price + EPS : price >= lv.price - EPS));
      if (!allFillable) {
        cancelPendingEntries(order, now, 'fok');
        cancelPendingTps(order, now, 'expired');
        order.protectionStatus = 'cancelled';
        order.stopLoss.active = false;
        logEvent(order, 'tif_warning', 'Fill-or-kill could not fill in full at current price; nothing was filled.', { price }, now);
        finalizeStatus(order, 'expired', 'expired', 'fok_unfilled', now);
        return order;
      }
    }
    for (const lv of order.entry.levels) {
      if (lv.status !== 'pending') continue;
      if (order.entry.type === 'market') {
        fillEntryLevel(order, lv, price, now, feeRate);
      } else {
        const lpx = Number(lv.price);
        if (!(lpx > 0)) continue;
        const crossed = dir === 1 ? price <= lpx + EPS : price >= lpx - EPS;
        if (crossed) fillEntryLevel(order, lv, lpx, now, feeRate);
      }
    }
    // IOC / FOK leftovers never rest after the first evaluation.
    if (order.entry.type !== 'market' && (order.entry.timeInForce === 'IOC' || order.entry.timeInForce === 'FOK') && hasPendingEntryLevels(order)) {
      if (order.entry.timeInForce === 'FOK' && order.filledQty > EPS && pendingEntryQty(order) > EPS) {
        // FOK should never partially fill; mark as failed-safe by cancelling the rest.
        logEvent(order, 'tif_warning', 'Fill-or-kill could not fill in full; the filled part is kept open and the remainder cancelled.', { filledQty: R8(order.filledQty) }, now);
      }
      cancelPendingEntries(order, now, order.entry.timeInForce === 'IOC' ? 'ioc' : 'fok');
      if (order.filledQty <= EPS) {
        cancelPendingTps(order, now, 'expired');
        order.protectionStatus = 'cancelled';
        order.stopLoss.active = false;
        finalizeStatus(order, 'expired', 'expired', order.entry.timeInForce === 'IOC' ? 'ioc_unfilled' : 'fok_unfilled', now);
        return order;
      }
    }
    if (!hasPendingEntryLevels(order) && order.filledQty <= EPS) {
      // Nothing filled and nothing left pending.
      cancelPendingTps(order, now, 'expired');
      order.protectionStatus = 'cancelled';
      order.stopLoss.active = false;
      finalizeStatus(order, 'expired', 'expired', 'entry_not_filled', now);
      return order;
    }
  }

  if (order.filledQty <= EPS) {
    if (!isPaused && order.status !== 'pending_entry') setStatus(order, 'pending_entry', now, 'waiting_for_entry');
    order.unrealizedPnl = 0;
    return order;
  }

  // 2b) Venue acceptance of protection for the actual filled quantity.
  if (!ensureProtection(order, now, price)) return order;

  // 3) Protection + exits on the filled quantity ──────────────────────────
  if (order.remainingQty > EPS) {
    // Altrady-style stop-loss timeout: a time-based exit that closes the open
    // position at market if it is still running when the timeout is reached.
    const timeoutMs = order.stopLoss.timeoutAt ? Date.parse(order.stopLoss.timeoutAt) : NaN;
    if (!isPaused && Number.isFinite(timeoutMs) && now >= timeoutMs) {
      logEvent(order, 'timeout_exit', `Stop-loss timeout reached (${order.stopLoss.timeoutAt}) - closing remaining ${R8(order.remainingQty)} at market ${price}.`, {
        price, qty: R8(order.remainingQty), timeoutAt: order.stopLoss.timeoutAt, timeoutMinutes: order.stopLoss.timeoutMinutes,
      }, now);
      closeRemainingAtMarket(order, price, 'timeout', 'stop_loss_timeout', now, feeRate);
      return order;
    }
    if (!isPaused) tickTrailingStop(order, price, now, feeRate);
    if (!isPaused) attemptBreakEven(order, price, now);

    // Stop loss / confirmation ──
    const sl = order.stopLoss;
    if (sl.enabled && sl.active !== false && sl.price > 0 && !sl.triggered) {
      const beyond = dir === 1 ? price <= sl.price + EPS : price >= sl.price - EPS;
      const cmode = sl.confirmation.mode;
      if (beyond) {
        if (cmode === 'none') {
          if (applyStopLimitTrigger(order, price, now, 'stop_loss')) return order;
          return order;
        }
        if (cmode === 'time') {
          // A failed confirmation can impose a cooldown before a new breach is watched.
          const inCooldown = sl.cooldownUntil && now < Date.parse(sl.cooldownUntil);
          if (inCooldown) {
            // Wait silently; no breach timer starts and the stop cannot trigger.
          } else if (!sl.breachStartedAt) {
            sl.breachStartedAt = iso(now);
            logEvent(order, 'stop_confirmation_started', `Price ${price} moved beyond stop ${sl.price} - waiting ${sl.confirmation.seconds}s for confirmation.`, { price, stop: sl.price, seconds: sl.confirmation.seconds, cooldownSeconds: sl.confirmation.cooldownSeconds || 0 }, now);
          } else {
            const elapsed = (now - Date.parse(sl.breachStartedAt)) / 1000;
            if (elapsed + 1e-6 >= sl.confirmation.seconds) {
              sl.cooldownUntil = null;
              logEvent(order, 'stop_confirmed', `Stop remained beyond ${sl.price} for ${sl.confirmation.seconds}s - confirmed.`, { price, stop: sl.price, elapsedSeconds: R2(elapsed) }, now);
              if (applyStopLimitTrigger(order, price, now, 'stop_loss_confirmed')) return order;
              return order;
            }
          }
        } else if (cmode === 'candle') {
          const inCooldown = sl.cooldownUntil && now < Date.parse(sl.cooldownUntil);
          if (!inCooldown) {
            if (!sl.breachStartedAt) {
              sl.breachStartedAt = iso(now);
              logEvent(order, 'stop_confirmation_started', `Price ${price} moved beyond stop ${sl.price} - waiting for a ${sl.confirmation.timeframe} candle close beyond it.`, { price, stop: sl.price, timeframe: sl.confirmation.timeframe, cooldownSeconds: sl.confirmation.cooldownSeconds || 0 }, now);
            }
            if (candleClosed) {
              const closeBeyond = dir === 1 ? candleClose <= sl.price + EPS : candleClose >= sl.price - EPS;
              if (closeBeyond) {
                sl.cooldownUntil = null;
                logEvent(order, 'stop_confirmed', `Candle closed at ${candleClose} beyond stop ${sl.price} - confirmed.`, { price: candleClose, stop: sl.price, timeframe: sl.confirmation.timeframe }, now);
                if (applyStopLimitTrigger(order, candleClose, now, 'stop_loss_confirmed')) return order;
                return order;
              }
              logEvent(order, 'sl_confirmation_not_met', `Candle close ${candleClose} did not hold beyond stop ${sl.price} - stop not triggered.`, { price: candleClose, stop: sl.price, timeframe: sl.confirmation.timeframe }, now);
              sl.breachStartedAt = null;
              if (sl.confirmation.cooldownSeconds > 0) sl.cooldownUntil = iso(now + sl.confirmation.cooldownSeconds * 1000);
            }
          }
        }
      } else if (sl.breachStartedAt) {
        const elapsed = (now - Date.parse(sl.breachStartedAt)) / 1000;
        if (cmode === 'time') {
          logEvent(order, 'sl_confirmation_not_met', `Price recovered to ${price} after ${R2(elapsed)}s beyond stop ${sl.price} (needed ${sl.confirmation.seconds}s) - stop not triggered.`, { price, stop: sl.price, elapsedSeconds: R2(elapsed), requiredSeconds: sl.confirmation.seconds }, now);
        } else if (cmode === 'candle') {
          logEvent(order, 'sl_confirmation_not_met', `Price recovered to ${price} before a candle closed beyond stop ${sl.price} - stop not triggered.`, { price, stop: sl.price, timeframe: sl.confirmation.timeframe }, now);
        }
        sl.breachStartedAt = null;
        if (sl.confirmation.cooldownSeconds > 0) sl.cooldownUntil = iso(now + sl.confirmation.cooldownSeconds * 1000);
      }
      if (sl.triggered || order.status === 'closing') return order;
    }

    // Fixed take profits ──
    for (const tp of order.takeProfits) {
      if (tp.status === 'cancelled' || tp.status === 'filled') continue;
      const crossed = dir === 1 ? price >= tp.price - EPS : price <= tp.price + EPS;
      if (!crossed) continue;
      const filled = fillTakeProfit(order, tp, price, now, feeRate);
      if (filled && TERMINAL.has(order.status)) return order;
    }

    // Break-even may trigger on a TP filled above, or on a profit threshold.
    if (!isPaused) attemptBreakEven(order, price, now);

    // Trailing take profit ──
    if (!isPaused && order.remainingQty > EPS) {
      const did = fillTrailingTakeProfit(order, price, now, feeRate);
      if (did && TERMINAL.has(order.status)) return order;
    }
    if (order.remainingQty > EPS) {
      order.unrealizedPnl = R2((price - order.avgEntryPrice) * order.remainingQty * dir * acctRate(order));
    }
  } else if (order.remainingQty <= EPS && order.filledQty > EPS && !TERMINAL.has(order.status)) {
    finalizeStatus(order, 'closed', 'tp', 'position_closed', now);
    return order;
  }

  // 4) Status reconciliation ──────────────────────────────────────────────
  if (!isPaused && order.status !== 'closing') {
    const next = deriveOpenStatus(order);
    if (next !== order.status) setStatus(order, next, now, next === 'open' ? 'entry_complete' : next);
  }
  return order;
}

// Build a fresh Smart Order document from a validated plan.
function buildOrder(input, ctx = {}, now = Date.now()) {
  const res = planOrder(input, ctx);
  if (!res.ok) {
    const err = new Error(res.errors.join(' '));
    err.code = 'VALIDATION';
    err.errors = res.errors;
    err.warnings = res.warnings;
    throw err;
  }
  const order = res.order;
  order._feeRate = res.feeRate;
  order.createdAt = iso(now);
  order.updatedAt = iso(now);
  logEvent(order, 'created', `Smart Order created: ${order.side.toUpperCase()} ${order.symbol} (${order.entry.type} entry), qty ${R8(order.plannedQty)}, SL ${order.stopLoss.enabled ? order.stopLoss.price : 'none'}, ${order.takeProfits.length} TP${order.takeProfits.length === 1 ? '' : 's'}.`, {
    price: res.refEntry, qty: R8(order.plannedQty), venue: 'Scanr Demo', leverage: order.leverage,
    unprotected: !order.stopLoss.enabled,
  }, now);
  return order;
}

// ── Edits ───────────────────────────────────────────────────────────────
function sectionDiff(oldObj, newObj, keys) {
  const changed = {};
  for (const k of keys) {
    if (JSON.stringify(oldObj?.[k] ?? null) !== JSON.stringify(newObj?.[k] ?? null)) {
      changed[k] = { old: oldObj?.[k] ?? null, new: newObj?.[k] ?? null };
    }
  }
  return changed;
}

function entryForDiff(entry) {
  if (!entry) return null;
  return {
    type: entry.type || '',
    price: entry.price ?? null,
    postOnly: !!entry.postOnly,
    timeInForce: entry.timeInForce || 'GTC',
    hidden: !!entry.hidden,
    levels: (Array.isArray(entry.levels) ? entry.levels : []).map((lv) => ({ price: lv.price ?? null, pct: lv.pct ?? null, qty: lv.qty ?? null })),
  };
}

function editOrder(order, patch = {}, ctx = {}) {
  if (!order || TERMINAL.has(order.status)) {
    return { ok: false, errors: ['This Smart Order is finished and cannot be edited.'], warnings: [], order };
  }
  const cfg = cfgDefaults(ctx);
  const errors = [];
  const warnings = [];
  const reason = String(patch.reason || '').trim().slice(0, 300);
  const hasPosition = (order.filledQty || 0) > EPS || (order.remainingQty || 0) > EPS;
  const preEntry = !hasPosition;
  // Reconstruct a plan from the existing order + patch.
  const currentPlan = orderToPlan(order);
  for (const k of ['assetClass', 'market', 'symbol', 'side', 'leverage', 'venue']) {
    if (patch[k] !== undefined && String(patch[k]) !== String(order[k])) {
      errors.push(`"${k}" cannot be changed by editing (currently ${order[k]}). Cancel this Smart Order and create a new one instead.`);
    }
  }
  if (!preEntry) {
    const forbidden = ['entry', 'size', 'assetClass', 'market', 'symbol', 'side', 'leverage', 'expiration', 'plannedQty', 'quantity', 'riskPct', 'riskAmount', 'startAt', 'oco'];
    const bad = forbidden.filter((k) => patch[k] !== undefined);
    if (bad.length) errors.push(`After a position is open you can only edit protection (SL, TPs, trailing, break-even). Not editable: ${bad.join(', ')}.`);
  }
  // Merge editable sections.
  const merged = { ...currentPlan };
  for (const k of ['name', 'notes', 'tags']) if (patch[k] !== undefined) merged[k] = patch[k];
  if (preEntry) {
    if (patch.entry !== undefined) merged.entry = patch.entry;
    if (patch.size !== undefined) merged.size = patch.size;
    if (patch.expiration !== undefined) merged.expiration = patch.expiration;
    if (patch.quantity !== undefined) merged.size = { ...(merged.size || {}), mode: 'qty', quantity: patch.quantity };
    if (patch.riskPct !== undefined || patch.riskAmount !== undefined) merged.size = { ...(merged.size || {}), mode: 'risk', ...(patch.riskPct !== undefined ? { riskPct: patch.riskPct } : {}), ...(patch.riskAmount !== undefined ? { riskAmount: patch.riskAmount } : {}) };
    for (const k of ['stopLoss', 'takeProfits', 'trailingTakeProfit', 'breakEven', 'trailingStop', 'unprotectedAcknowledged', 'startAt', 'oco']) {
      if (patch[k] !== undefined) merged[k] = patch[k];
    }
  } else {
    if (patch.entry !== undefined || patch.size !== undefined) errors.push('Entry and size cannot be changed once a position is open.');
    if (patch.stopLoss !== undefined) {
      merged.stopLoss = {
        ...(merged.stopLoss || {}), ...patch.stopLoss,
        confirmation: { ...((merged.stopLoss || {}).confirmation || {}), ...((patch.stopLoss || {}).confirmation || {}) },
      };
    }
    if (patch.takeProfits !== undefined) merged.takeProfits = patch.takeProfits;
    if (patch.trailingTakeProfit !== undefined) merged.trailingTakeProfit = { ...(merged.trailingTakeProfit || {}), ...patch.trailingTakeProfit };
    if (patch.breakEven !== undefined) merged.breakEven = { ...(merged.breakEven || {}), ...patch.breakEven };
    if (patch.trailingStop !== undefined) merged.trailingStop = { ...(merged.trailingStop || {}), ...patch.trailingStop };
    if (patch.unprotectedAcknowledged !== undefined) merged.unprotectedAcknowledged = patch.unprotectedAcknowledged;
    // Keep entry/size from existing order (planOrder recomputes qty from them).
  }
  const ctxForPlan = { ...ctx, mark: preEntry ? ctx.mark : (ctx.mark || order.lastPrice) };
  const plan = planOrder(merged, ctxForPlan);
  const planErrors = preEntry ? plan.errors : plan.errors.filter((e) =>
    !/stop loss must be (below|above) the entry price/.test(e)
    && !/must be (above|below) the entry price for a (long|short)/.test(e)
    && !/activation price must be/.test(e)
    && !/exceeds available paper balance/.test(e));
  errors.push(...planErrors);
  warnings.push(...plan.warnings);
  if (!preEntry) {
    // Extra safety against current market for post-open protection edits.
    const mark = Number(ctxForPlan.mark) || 0;
    const side = order.side;
    const newSl = plan.order.stopLoss;
    if (newSl.enabled && mark > 0) {
      if (side === 'long' && !(newSl.price < mark)) errors.push('New stop loss must be below the current market price for a long position.');
      if (side === 'short' && !(newSl.price > mark)) errors.push('New stop loss must be above the current market price for a short position.');
    }
    for (const tp of plan.order.takeProfits) {
      if (!(tp.price > 0) || mark <= 0) continue;
      if (side === 'long' && !(tp.price > mark)) errors.push(`Take profit at ${tp.price} must be above the current market price (${mark}) for a long.`);
      if (side === 'short' && !(tp.price < mark)) errors.push(`Take profit at ${tp.price} must be below the current market price (${mark}) for a short.`);
    }
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)], warnings, order };

  const before = JSON.parse(JSON.stringify({
    entry: entryForDiff(order.entry), plannedQty: order.plannedQty, sizeMode: order.sizeMode, riskPct: order.riskPct, riskAmount: order.riskAmount,
    stopLoss: { enabled: order.stopLoss.enabled, price: order.stopLoss.price, limitPrice: order.stopLoss.limitPrice, confirmation: order.stopLoss.confirmation, timeoutMinutes: order.stopLoss.timeoutMinutes || 0 },
    oco: order.oco !== false, startAt: order.startAt || null,
    takeProfits: order.takeProfits.map((t) => ({ price: t.price, pct: t.pct, qty: t.qty })),
    trailingTakeProfit: { enabled: order.trailingTakeProfit.enabled, pct: order.trailingTakeProfit.pct, activationPrice: order.trailingTakeProfit.activationPrice, activationProfitPct: order.trailingTakeProfit.activationProfitPct, trailPct: order.trailingTakeProfit.trailPct },
    breakEven: { enabled: order.breakEven.enabled, triggerType: order.breakEven.triggerType, tpIndex: order.breakEven.tpIndex, profitPct: order.breakEven.profitPct, offsetPct: order.breakEven.offsetPct },
    trailingStop: { enabled: order.trailingStop.enabled, distanceType: order.trailingStop.distanceType, distancePct: order.trailingStop.distancePct, distance: order.trailingStop.distance, activationType: order.trailingStop.activationType, activationPrice: order.trailingStop.activationPrice, activationProfitPct: order.trailingStop.activationProfitPct, stepPct: order.trailingStop.stepPct, stepPrice: order.trailingStop.stepPrice },
    expiration: order.expiration, unprotectedAcknowledged: order.unprotectedAcknowledged,
    name: order.name, notes: order.notes, tags: order.tags,
  }));
  const built = plan.order;
  const now = cfg.now;
  if (preEntry) {
    order.name = built.name; order.notes = built.notes; order.tags = built.tags;
    order.entry = built.entry; order.entryType = built.entryType;
    order.plannedQty = built.plannedQty; order.sizeMode = built.sizeMode; order.riskPct = built.riskPct; order.riskAmount = built.riskAmount;
    order.marginUsed = built.marginUsed;
    order.oco = built.oco;
    if ((order.startAt || null) !== (built.startAt || null)) order.startedAt = null;
    order.startAt = built.startAt;
  }
  const existingTimeoutAt = order.stopLoss.timeoutAt || null;
  const existingTimeoutMinutes = Number(order.stopLoss.timeoutMinutes) || 0;
  order.stopLoss = { ...built.stopLoss, initialPrice: order.stopLoss.initialPrice ?? built.stopLoss.initialPrice, breachStartedAt: null, active: preEntry ? built.stopLoss.active : false, timeoutAt: null };
  if (!preEntry && order.stopLoss.enabled && order.stopLoss.timeoutMinutes > 0) {
    // Keep the original timeout deadline when the duration was not changed;
    // otherwise restart it from the edit time.
    order.stopLoss.timeoutAt = (existingTimeoutMinutes === order.stopLoss.timeoutMinutes && existingTimeoutAt)
      ? existingTimeoutAt : iso(now + order.stopLoss.timeoutMinutes * 60000);
  }
  if (preEntry) {
    order.protectionStatus = 'none';
    order.protectionError = '';
    order.failureReason = '';
  } else {
    // Any protection edit must be re-accepted by the venue on the next tick.
    order.protectionStatus = 'pending';
    order.protectionError = '';
  }
  // Preserve existing TP fill progress by matching price when possible.
  order.takeProfits = built.takeProfits.map((tp) => {
    const prev = order.takeProfits.find((p) => Math.abs((p.price || 0) - tp.price) < 1e-9 && !p.cancelledOnEdit);
    if (prev && (prev.filledQty || 0) > 0) {
      const targetQty = tp.qty != null ? tp.qty : order.filledQty * (tp.pct || 0) / 100;
      return { ...tp, id: prev.id, filledQty: prev.filledQty, status: targetQty <= prev.filledQty + EPS ? 'filled' : 'partial' };
    }
    return tp;
  });
  const ttpChanged = patch.trailingTakeProfit !== undefined
    && JSON.stringify({ e: before.trailingTakeProfit }) !== JSON.stringify({ e: { enabled: built.trailingTakeProfit.enabled, pct: built.trailingTakeProfit.pct, activationPrice: built.trailingTakeProfit.activationPrice, activationProfitPct: built.trailingTakeProfit.activationProfitPct, trailPct: built.trailingTakeProfit.trailPct } });
  order.trailingTakeProfit = ttpChanged || preEntry
    ? { ...built.trailingTakeProfit, activated: false, extremePrice: null, triggered: false, filledQty: order.trailingTakeProfit.filledQty || 0, status: 'pending' }
    : { ...order.trailingTakeProfit, ...built.trailingTakeProfit, activated: order.trailingTakeProfit.activated, extremePrice: order.trailingTakeProfit.extremePrice, triggered: order.trailingTakeProfit.triggered, filledQty: order.trailingTakeProfit.filledQty, status: order.trailingTakeProfit.status };
  const beChanged = patch.breakEven !== undefined
    && JSON.stringify(before.breakEven) !== JSON.stringify({ enabled: built.breakEven.enabled, triggerType: built.breakEven.triggerType, tpIndex: built.breakEven.tpIndex, profitPct: built.breakEven.profitPct, offsetPct: built.breakEven.offsetPct });
  order.breakEven = beChanged || preEntry
    ? { ...built.breakEven, active: false, activatedAt: null, blockedNotified: false, skippedLogged: false }
    : { ...order.breakEven, ...built.breakEven, active: order.breakEven.active, activatedAt: order.breakEven.activatedAt };
  const tsChanged = patch.trailingStop !== undefined
    && JSON.stringify(before.trailingStop) !== JSON.stringify({ enabled: built.trailingStop.enabled, distanceType: built.trailingStop.distanceType, distancePct: built.trailingStop.distancePct, distance: built.trailingStop.distance, activationType: built.trailingStop.activationType, activationPrice: built.trailingStop.activationPrice, activationProfitPct: built.trailingStop.activationProfitPct, stepPct: built.trailingStop.stepPct, stepPrice: built.trailingStop.stepPrice });
  order.trailingStop = tsChanged || preEntry
    ? { ...built.trailingStop, active: false, extremePrice: null, currentStop: null, activatedAt: null }
    : { ...order.trailingStop, ...built.trailingStop, active: order.trailingStop.active, extremePrice: order.trailingStop.extremePrice, currentStop: order.trailingStop.currentStop, activatedAt: order.trailingStop.activatedAt };
  if (preEntry) order.expiration = built.expiration;
  order.unprotectedAcknowledged = built.unprotectedAcknowledged;
  order.updatedAt = iso(now);
  const after = JSON.parse(JSON.stringify({
    entry: entryForDiff(order.entry), plannedQty: order.plannedQty, sizeMode: order.sizeMode, riskPct: order.riskPct, riskAmount: order.riskAmount,
    stopLoss: { enabled: order.stopLoss.enabled, price: order.stopLoss.price, limitPrice: order.stopLoss.limitPrice, confirmation: order.stopLoss.confirmation, timeoutMinutes: order.stopLoss.timeoutMinutes || 0 },
    oco: order.oco !== false, startAt: order.startAt || null,
    takeProfits: order.takeProfits.map((t) => ({ price: t.price, pct: t.pct, qty: t.qty })),
    trailingTakeProfit: { enabled: order.trailingTakeProfit.enabled, pct: order.trailingTakeProfit.pct, activationPrice: order.trailingTakeProfit.activationPrice, activationProfitPct: order.trailingTakeProfit.activationProfitPct, trailPct: order.trailingTakeProfit.trailPct },
    breakEven: { enabled: order.breakEven.enabled, triggerType: order.breakEven.triggerType, tpIndex: order.breakEven.tpIndex, profitPct: order.breakEven.profitPct, offsetPct: order.breakEven.offsetPct },
    trailingStop: { enabled: order.trailingStop.enabled, distanceType: order.trailingStop.distanceType, distancePct: order.trailingStop.distancePct, distance: order.trailingStop.distance, activationType: order.trailingStop.activationType, activationPrice: order.trailingStop.activationPrice, activationProfitPct: order.trailingStop.activationProfitPct, stepPct: order.trailingStop.stepPct, stepPrice: order.trailingStop.stepPrice },
    expiration: order.expiration, unprotectedAcknowledged: order.unprotectedAcknowledged,
    name: order.name, notes: order.notes, tags: order.tags,
  }));
  const changed = sectionDiff(before, after, Object.keys(before));
  logEvent(order, 'edited', `Smart Order edited${reason ? `: ${reason}` : ''} (${Object.keys(changed).join(', ') || 'no effective change'}).`, {
    oldValue: before, newValue: after, changes: changed, reason,
  }, now);
  return { ok: true, errors: [], warnings, order, changed };
}

function orderToPlan(order) {
  const entry = order.entry.type === 'ladder'
    ? { type: 'ladder', levels: order.entry.levels.map((lv) => ({ price: lv.price, pct: lv.pct, qty: lv.qty })), postOnly: order.entry.postOnly, timeInForce: order.entry.timeInForce, hidden: order.entry.hidden }
    : { type: order.entry.type, price: order.entry.price, postOnly: order.entry.postOnly, timeInForce: order.entry.timeInForce, hidden: order.entry.hidden };
  return {
    clientOrderId: order.clientOrderId, name: order.name, notes: order.notes, tags: order.tags,
    assetClass: order.assetClass, market: order.market, symbol: order.symbol, side: order.side, leverage: order.leverage,
    venue: 'demo',
    entry,
    size: order.sizeMode === 'risk' ? { mode: 'risk', riskPct: order.riskPct, riskAmount: order.riskAmount } : { mode: 'qty', quantity: order.plannedQty },
    stopLoss: { enabled: order.stopLoss.enabled, price: order.stopLoss.price, limitPrice: order.stopLoss.limitPrice, confirmation: order.stopLoss.confirmation, timeoutMinutes: order.stopLoss.timeoutMinutes || 0 },
    oco: order.oco !== false,
    startAt: order.startAt || undefined,
    takeProfits: order.takeProfits.map((tp) => ({ price: tp.price, pct: tp.pct, qty: tp.qty })),
    trailingTakeProfit: order.trailingTakeProfit,
    breakEven: order.breakEven,
    trailingStop: order.trailingStop,
    expiration: order.expiration,
    unprotectedAcknowledged: order.unprotectedAcknowledged || !order.stopLoss.enabled,
  };
}

// ── Control actions ─────────────────────────────────────────────────────
function pauseOrder(order, now = Date.now()) {
  if (!order || TERMINAL.has(order.status)) return { ok: false, error: 'This Smart Order is finished.' };
  if (order.status === 'paused') return { ok: true, order };
  const prev = order.status;
  order.pausedFromStatus = prev;
  order.status = 'paused';
  const nowIso = iso(now);
  order.updatedAt = nowIso;
  logEvent(order, 'paused', 'Smart Order paused - trailing, break-even and trailing take-profit updates are frozen. Fixed stop loss and take profits stay active.', { from: prev, to: 'paused' }, now);
  return { ok: true, order };
}
function resumeOrder(order, now = Date.now()) {
  if (!order) return { ok: false, error: 'Smart Order not found.' };
  if (order.status !== 'paused') return { ok: false, error: 'Smart Order is not paused.' };
  const next = order.pausedFromStatus || (order.filledQty > EPS ? deriveOpenStatus(order) : 'pending_entry');
  order.status = next;
  order.pausedFromStatus = null;
  if (order.filledQty > EPS) {
    // Re-submit protection to the venue. If it is still invalid it will be
    // rejected again explicitly instead of pretending to be protected.
    order.protectionStatus = 'pending';
    order.protectionError = '';
    order.failureReason = '';
    order.stopLoss.active = false;
  }
  order.updatedAt = iso(now);
  logEvent(order, 'resumed', `Smart Order resumed (${next}).`, { from: 'paused', to: next }, now);
  return { ok: true, order };
}
function cancelOrder(order, body = {}, ctx = {}) {
  if (!order || TERMINAL.has(order.status)) return { ok: false, error: 'This Smart Order is already finished.' };
  const now = nowMsOf(ctx.now);
  const feeRate = Number(order._feeRate) >= 0 ? Number(order._feeRate) : DEFAULT_FEE_RATE;
  const price = Number(ctx.mark) || Number(order.lastPrice) || 0;
  const action = body.action || '';
  const hasPosition = order.filledQty > EPS && order.remainingQty > EPS;
  if (!hasPosition) {
    cancelPendingEntries(order, now, 'cancelled');
    cancelPendingTps(order, now, 'cancelled');
    order.protectionStatus = 'cancelled';
    order.stopLoss.active = false;
    finalizeStatus(order, 'cancelled', 'cancelled', 'before_entry', now);
    return { ok: true, order };
  }
  if (!['cancel_automation', 'close_market', 'keep'].includes(action)) {
    return { ok: false, error: 'A position is open. Choose: cancel_automation (keep protective orders), close_market (close the position at market), or keep (leave the Smart Order active).' };
  }
  if (action === 'keep') return { ok: true, order, unchanged: true };
  if (action === 'close_market') {
    if (!(price > 0)) return { ok: false, error: 'Current market price is unavailable - cannot close at market.' };
    cancelPendingEntries(order, now, 'cancel_close_market');
    cancelPendingTps(order, now, 'cancel_close_market');
    logEvent(order, 'cancel_requested', 'Cancel with market close chosen - closing the open position at market.', { price, qty: R8(order.remainingQty), action }, now);
    closeRemainingAtMarket(order, price, 'cancelled', 'cancel_close_market', now, feeRate);
    return { ok: true, order };
  }
  // cancel_automation: keep fixed protective orders.
  const hasFixedProtection = order.protectionStatus === 'active' && (
    (order.stopLoss.enabled && order.stopLoss.active !== false && order.stopLoss.price > 0 && !order.stopLoss.triggered)
    || order.takeProfits.some((tp) => tp.status === 'pending' || tp.status === 'partial')
  );
  if (!hasFixedProtection) {
    return { ok: false, error: 'No fixed stop loss or take-profit orders remain to keep. Close the position at market or keep the Smart Order active.' };
  }
  cancelPendingEntries(order, now, 'automation_cancelled');
  order.automationCancelled = true;
  order.trailingStop.enabled = false;
  order.trailingStop.active = false;
  order.takeProfits.forEach((tp) => { if (tp.status === 'pending' || tp.status === 'partial') tp.status = 'pending'; });
  order.trailingTakeProfit.enabled = false;
  order.trailingTakeProfit.activated = false;
  order.breakEven.enabled = false;
  if (order.status !== 'paused') setStatus(order, order.remainingQty > EPS ? 'open' : 'closed', now, 'automation_cancelled');
  order.updatedAt = iso(now);
  logEvent(order, 'automation_cancelled', 'Automation cancelled - existing fixed stop loss and take-profit orders remain active.', { action }, now);
  return { ok: true, order };
}
function closePositionManually(order, ctx = {}) {
  if (!order || TERMINAL.has(order.status)) return { ok: false, error: 'This Smart Order is already finished.' };
  if (order.remainingQty <= EPS) return { ok: false, error: 'There is no open position to close.' };
  const price = Number(ctx.mark) || Number(order.lastPrice) || 0;
  if (!(price > 0)) return { ok: false, error: 'Current market price is unavailable - cannot close at market.' };
  const now = nowMsOf(ctx.now);
  const feeRate = Number(order._feeRate) >= 0 ? Number(order._feeRate) : DEFAULT_FEE_RATE;
  cancelPendingEntries(order, now, 'manual_close');
  logEvent(order, 'manual_close_requested', `Manual close at market ${price}.`, { price, qty: R8(order.remainingQty) }, now);
  closeRemainingAtMarket(order, price, 'manual', 'manual_close', now, feeRate);
  return { ok: true, order };
}

function reconcilePosition(order, actualPositionQty, now = Date.now()) {
  if (!order || TERMINAL.has(order.status)) return { ok: true, order, changed: false };
  const actual = Number(actualPositionQty);
  if (!Number.isFinite(actual)) return { ok: true, order, changed: false };
  if (order.filledQty <= EPS) return { ok: true, order, changed: false };
  if (actual <= EPS && order.remainingQty > EPS) {
    const prevRemaining = order.remainingQty;
    order.remainingQty = 0;
    if (!(order.exitAvgPrice > 0)) order.exitAvgPrice = Number(order.lastPrice) || 0;
    order.stopLoss.active = false;
    order.stopLoss.stopLimitActive = false;
    order.protectionStatus = 'cancelled';
    cancelPendingEntries(order, now, 'manual_close_detected');
    cancelPendingTps(order, now, 'manual_close_detected');
    logEvent(order, 'reconciliation_mismatch', 'Position size is 0 at the venue - the position was closed outside this Smart Order.', {
      expectedQty: R8(prevRemaining), actualQty: 0, action: 'closed_order',
    }, now);
    logEvent(order, 'manual_close_detected', 'Smart Order detected a manual/external close and cancelled its remaining protective orders.', {
      qty: R8(prevRemaining), price: order.lastPrice,
    }, now);
    finalizeStatus(order, 'closed', 'manual', 'detected_external_close', now);
    return { ok: true, order, changed: true };
  }
  if (Math.abs(actual - order.remainingQty) > Math.max(1e-8, order.remainingQty * 1e-6)) {
    const prev = order.status;
    if (order.status !== 'paused') {
      order.pausedFromStatus = prev;
      order.status = 'paused';
      logEvent(order, 'reconciliation_mismatch', `Venue position size (${R8(actual)}) differs from the Smart Order remaining quantity (${R8(order.remainingQty)}) - paused for review. Protection stays in place.`, {
        expectedQty: R8(order.remainingQty), actualQty: R8(actual), action: 'paused_order', from: prev, to: 'paused',
      }, now);
      order.updatedAt = iso(now);
      return { ok: true, order, changed: true };
    }
  }
  return { ok: true, order, changed: false };
}

function nextAction(order) {
  if (!order) return '';
  const st = order.status;
  if (st === 'closed') return `Closed - ${reasonLabel(order.closeReason)}${order.closeDetail ? ` (${order.closeDetail.replace(/_/g, ' ')})` : ''}.`;
  if (st === 'cancelled') return 'Cancelled - no working orders remain.';
  if (st === 'expired') return 'Expired - unfilled entry orders were cancelled.';
  if (st === 'draft') return 'Draft - activate it to validate and start working the plan.';
  if (st === 'validating') return 'Validating against the venue...';
  if (order.startAt && !order.startedAt && Date.parse(order.startAt) > Date.parse(order.updatedAt || order.createdAt || 0)) {
    return `Scheduled - starts at ${order.startAt}. Entry and protection are not active until then.`;
  }
  if (st === 'failed') return `Failed - ${order.failureReason || order.closeReason || 'venue rejected'}.`;
  if (st === 'paused') {
    if (order.protectionStatus === 'rejected') {
      return `UNPROTECTED - ${order.protectionError || 'venue rejected protection'}. Edit the stop/targets and resume.`;
    }
    return 'Paused - fixed stop loss and take-profit orders remain active; resume to continue automation.';
  }
  if (st === 'closing') return order.stopLoss.limitPrice ? `Stop triggered - waiting for stop-limit exit at ${order.stopLoss.limitPrice}.` : 'Closing position...';
  const dir = order.side === 'long' ? 1 : -1;
  if (order.filledQty <= EPS && hasPendingEntryLevels(order)) {
    const pending = order.entry.levels.filter((lv) => lv.status === 'pending');
    const parts = pending.map((lv) => `${lv.price > 0 ? lv.price : 'market'} (${R8(lv.qty)})`).join(', ');
    return `Waiting for ${order.entry.type === 'ladder' ? 'ladder' : order.entry.type} entry fill at ${parts}.`;
  }
  if (order.remainingQty <= EPS) return 'No open quantity.';
  if (order.protectionStatus === 'pending') return `Submitting protection for ${R8(order.remainingQty)} to the venue...`;
  const parts = [];
  if (order.automationCancelled) parts.push('Automation cancelled - fixed protection only');
  if (order.stopLoss.enabled && order.stopLoss.price > 0) {
    let s = `Stop loss at ${order.stopLoss.price}`;
    if (order.stopLoss.confirmation.mode === 'time') s += ` (${order.stopLoss.confirmation.seconds}s confirmation)`;
    if (order.stopLoss.confirmation.mode === 'candle') s += ` (${order.stopLoss.confirmation.timeframe} candle close confirmation)`;
    if (order.trailingStop.active) s = `Trailing stop at ${order.stopLoss.price}`;
    else if (order.breakEven.active) s = `Break-even stop at ${order.stopLoss.price}`;
    parts.push(s);
  } else {
    parts.push('Position is UNPROTECTED (acknowledged) - no active stop loss');
  }
  const pendingTps = order.takeProfits.filter((tp) => tp.status === 'pending' || tp.status === 'partial');
  if (pendingTps.length) parts.push(`${pendingTps.length} take-profit target${pendingTps.length === 1 ? '' : 's'} pending`);
  if (order.trailingTakeProfit.enabled && !order.trailingTakeProfit.triggered) {
    parts.push(order.trailingTakeProfit.activated
      ? `trailing take-profit active (trail ${order.trailingTakeProfit.trailPct}% from extreme ${order.trailingTakeProfit.extremePrice})`
      : `trailing take-profit waiting for activation at ${order.trailingTakeProfit.activationPrice || `${order.trailingTakeProfit.activationProfitPct}% profit`}`);
  }
  if (order.trailingStop.enabled && !order.trailingStop.active) {
    parts.push(`trailing stop waiting for activation (${order.trailingStop.activationType === 'immediate' ? 'immediate' : order.trailingStop.activationType === 'price' ? order.trailingStop.activationPrice : `${order.trailingStop.activationProfitPct}% profit`})`);
  }
  if (order.breakEven.enabled && !order.breakEven.active) parts.push(`break-even after ${order.breakEven.triggerType === 'tp' ? `TP ${order.breakEven.tpIndex + 1}` : `${order.breakEven.profitPct}% profit`}`);
  if (order.stopLoss.enabled && Number(order.stopLoss.timeoutMinutes) > 0 && order.stopLoss.timeoutAt) parts.push(`stop-loss timeout at ${order.stopLoss.timeoutAt}`);
  if (hasPendingEntryLevels(order)) parts.push(`remaining entry ${R8(pendingEntryQty(order))} still working`);
  if (order.expiration.enabled && !order.expiration.triggered) parts.push(`expires ${order.expiration.type === 'time' ? order.expiration.expiresAt : `${order.expiration.priceCondition.op} ${order.expiration.priceCondition.price}`}`);
  return `${parts.join('; ')}.`;
}

module.exports = {
  STATES, ACTIVE, TERMINAL, CAPABILITIES, DEFAULT_FEE_RATE, DEFAULT_BALANCE,
  capabilitiesFor, planOrder, previewOrder, buildOrder, advanceOrder,
  editOrder, pauseOrder, resumeOrder, cancelOrder, closePositionManually,
  reconcilePosition, nextAction, orderToPlan, logEvent,
  reasonLabel, ensureProtection,
  _internal: { uid, roundToStep, entryReferencePrice, R2, R8, EPS },
};
