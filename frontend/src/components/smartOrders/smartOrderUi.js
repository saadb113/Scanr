// Shared labels, formatting and form <-> API mapping for Smart Orders.

export const STATUS_META = {
  draft: { label: 'Draft', tone: 'draft', icon: 'fa-pen-ruler' },
  validating: { label: 'Validating', tone: 'pending', icon: 'fa-spinner' },
  pending_entry: { label: 'Pending entry', tone: 'pending', icon: 'fa-hourglass-half' },
  partially_filled_entry: { label: 'Partial entry', tone: 'partial', icon: 'fa-layer-group' },
  open: { label: 'Open', tone: 'open', icon: 'fa-shield-halved' },
  partially_taken_profit: { label: 'Partial TP taken', tone: 'profit', icon: 'fa-coins' },
  trailing_active: { label: 'Trailing active', tone: 'trailing', icon: 'fa-arrow-trend-up' },
  paused: { label: 'Paused', tone: 'paused', icon: 'fa-pause' },
  closing: { label: 'Closing', tone: 'closing', icon: 'fa-arrow-right-from-bracket' },
  closed: { label: 'Closed', tone: 'closed', icon: 'fa-circle-check' },
  cancelled: { label: 'Cancelled', tone: 'muted', icon: 'fa-ban' },
  expired: { label: 'Expired', tone: 'muted', icon: 'fa-clock' },
  failed: { label: 'Failed', tone: 'failed', icon: 'fa-triangle-exclamation' },
};

export const EVENT_META = {
  created: { icon: 'fa-plus', tone: 'info' },
  activated: { icon: 'fa-play', tone: 'info' },
  paused: { icon: 'fa-pause', tone: 'warn' },
  resumed: { icon: 'fa-play', tone: 'info' },
  edited: { icon: 'fa-pen', tone: 'info' },
  validation_failed: { icon: 'fa-triangle-exclamation', tone: 'danger' },
  state_changed: { icon: 'fa-arrow-right-arrow-left', tone: 'neutral' },
  entry_filled: { icon: 'fa-arrow-right-to-bracket', tone: 'info' },
  position_opened: { icon: 'fa-door-open', tone: 'info' },
  entry_average_updated: { icon: 'fa-calculator', tone: 'neutral' },
  protection_placed: { icon: 'fa-shield-halved', tone: 'ok' },
  protection_rejected: { icon: 'fa-shield-halved', tone: 'danger' },
  break_even_activated: { icon: 'fa-lock', tone: 'ok' },
  break_even_blocked: { icon: 'fa-lock', tone: 'warn' },
  break_even_skipped: { icon: 'fa-lock', tone: 'neutral' },
  trailing_stop_activated: { icon: 'fa-arrow-trend-up', tone: 'ok' },
  trailing_stop_updated: { icon: 'fa-arrow-up', tone: 'ok' },
  trailing_tp_activated: { icon: 'fa-wave-square', tone: 'ok' },
  trailing_tp_triggered: { icon: 'fa-flag-checkered', tone: 'ok' },
  tp_filled: { icon: 'fa-sack-dollar', tone: 'ok' },
  tp_partially_filled: { icon: 'fa-coins', tone: 'ok' },
  tps_cancelled: { icon: 'fa-xmark', tone: 'warn' },
  entries_cancelled: { icon: 'fa-xmark', tone: 'warn' },
  stop_confirmation_started: { icon: 'fa-stopwatch', tone: 'warn' },
  stop_confirmed: { icon: 'fa-stopwatch', tone: 'danger' },
  sl_confirmation_not_met: { icon: 'fa-rotate-left', tone: 'neutral' },
  sl_triggered: { icon: 'fa-shield-halved', tone: 'danger' },
  sl_filled: { icon: 'fa-shield-halved', tone: 'danger' },
  stop_limit_placed: { icon: 'fa-layer-group', tone: 'warn' },
  expiration_triggered: { icon: 'fa-hourglass-end', tone: 'warn' },
  expiration_partial_entry: { icon: 'fa-hourglass-half', tone: 'warn' },
  expiration_ignored: { icon: 'fa-hourglass-half', tone: 'neutral' },
  expiry_exit: { icon: 'fa-arrow-right-from-bracket', tone: 'warn' },
  order_closed: { icon: 'fa-circle-check', tone: 'ok' },
  order_cancelled: { icon: 'fa-ban', tone: 'muted' },
  order_expired: { icon: 'fa-clock', tone: 'muted' },
  order_failed: { icon: 'fa-triangle-exclamation', tone: 'danger' },
  manual_close: { icon: 'fa-hand', tone: 'warn' },
  manual_close_requested: { icon: 'fa-hand', tone: 'warn' },
  manual_close_detected: { icon: 'fa-hand', tone: 'danger' },
  reconciliation_mismatch: { icon: 'fa-scale-unbalanced', tone: 'danger' },
  cancel_requested: { icon: 'fa-ban', tone: 'warn' },
  cancel_close: { icon: 'fa-ban', tone: 'warn' },
  automation_cancelled: { icon: 'fa-robot', tone: 'warn' },
  exit_filled: { icon: 'fa-arrow-right-from-bracket', tone: 'neutral' },
  tif_warning: { icon: 'fa-triangle-exclamation', tone: 'warn' },
};

export const ENTRY_TYPE_LABEL = { market: 'Market', limit: 'Limit', ladder: 'Ladder' };

export const CRYPTO_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT', 'DOGEUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT'];
export const FOREX_SYMBOLS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_GBP', 'XAU_USD', 'GBP_JPY'];
export const CANDLE_TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];

export function capOf(preview, assetClass, market) {
  if (preview && preview.capabilities) return preview.capabilities;
  if (assetClass === 'forex') {
    return {
      venue: 'Scanr Demo', available: true, long: true, short: true, leverage: true, maxLeverage: 30,
      marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: false,
      timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
      stopLoss: 'emulated', stopLimit: false, takeProfit: true, breakEven: 'emulated',
      trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
      expiration: true, nativeProtection: false,
      note: 'Forex paper trading at live prices. Protection is monitored by Scanr on the server.',
    };
  }
  if (market === 'spot') {
    return {
      venue: 'Scanr Demo', available: true, long: true, short: false, leverage: false, maxLeverage: 1,
      marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: true,
      timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
      stopLoss: 'emulated', stopLimit: true, takeProfit: true, breakEven: 'emulated',
      trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
      expiration: true, nativeProtection: false,
      note: 'Spot paper trading is long-only. Shorting and leverage need the Futures market.',
    };
  }
  return {
    venue: 'Scanr Demo', available: true, long: true, short: true, leverage: true, maxLeverage: 50,
    marketEntry: true, limitEntry: true, ladderEntry: true, postOnly: true,
    timeInForce: ['GTC', 'DAY', 'IOC', 'FOK'], hiddenOrders: false,
    stopLoss: 'emulated', stopLimit: true, takeProfit: true, breakEven: 'emulated',
    trailingStop: 'emulated', trailingTakeProfit: 'emulated', stopConfirmation: true,
    expiration: true, nativeProtection: false,
    note: 'Paper trading with live prices. Protection is monitored by Scanr on the server.',
  };
}

export function num(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function fmtNum(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function fmtPx(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '-';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function fmtQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  if (n === 0) return '0';
  if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (Math.abs(n) >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 8 });
}

export function fmtMoney(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n < 0 ? '-' : ''}$${abs}`;
}

export function fmtSigned(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}$${abs}`;
}

export function fmtInputMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('en-US', { maximumFractionDigits: 8 });
}

export function fmtPct(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n.toFixed(digits).replace(/\.?0+$/, '')}%`;
}

export function fmtDate(value) {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtTime(value) {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function timeAgo(value) {
  if (!value) return '';
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function displaySymbol(symbol) {
  const s = String(symbol || '');
  if (!s) return 'No symbol';
  if (s.includes('_')) return s.replace('_', '/');
  if (s.endsWith('USDT') && s.length > 4) return `${s.slice(0, -4)}/USDT`;
  return s;
}

export function toneClass(value) {
  const n = Number(value) || 0;
  return n > 0 ? 'is-pos' : n < 0 ? 'is-neg' : '';
}

export function statusOf(order) {
  return STATUS_META[order?.status] || { label: String(order?.status || 'Unknown'), tone: 'muted', icon: 'fa-circle' };
}

export function stopDistancePct(order) {
  const entry = Number(order?.avgEntryPrice) || Number(order?.entry?.price) || 0;
  const sl = Number(order?.stopLoss?.price) || 0;
  if (!(entry > 0) || !(sl > 0)) return null;
  return (Math.abs(entry - sl) / entry) * 100;
}

export function estimateLiquidation(order) {
  const entry = Number(order?.avgEntryPrice) || Number(order?.entry?.price) || 0;
  const lev = Number(order?.leverage) || 1;
  if (!(entry > 0) || lev <= 1 || order?.market === 'spot') return null;
  const mmr = order.assetClass === 'forex' ? 0.033 : 0.005;
  const liq = order.side === 'long' ? entry * (1 - 1 / lev + mmr) : entry * (1 + 1 / lev - mmr);
  return liq > 0 ? liq : null;
}

export function defaultForm(assetClass = 'crypto') {
  const fx = assetClass === 'forex';
  return {
    name: '',
    assetClass: fx ? 'forex' : 'crypto',
    market: fx ? 'forex' : 'futures',
    symbol: fx ? 'EUR_USD' : 'BTCUSDT',
    side: 'long',
    leverage: fx ? 10 : 5,
    entry: {
      type: 'limit',
      price: '',
      postOnly: false,
      timeInForce: 'GTC',
      levels: [{ price: '', pct: '50' }, { price: '', pct: '50' }],
    },
    sizeMode: 'qty',
    quantity: fx ? '1000' : '0.01',
    riskPct: '1',
    riskAmount: '',
    stopLossEnabled: false,
    stopLossPrice: '',
    stopLimitEnabled: false,
    stopLimitPrice: '',
    confirmMode: 'none',
    confirmSeconds: '60',
    confirmCooldown: '0',
    confirmTimeframe: '5m',
    stopTimeoutMinutes: '0',
    oco: true,
    startAt: '',
    tpEnabled: false,
    tpMode: 'pct',
    takeProfits: [{ price: '', value: '100' }],
    beEnabled: false,
    beTrigger: 'tp',
    beTpIndex: 0,
    beProfitPct: '1',
    beOffsetPct: '0',
    tsEnabled: false,
    tsDistanceType: 'percent',
    tsDistancePct: '1',
    tsDistance: '',
    tsActivationType: 'immediate',
    tsActivationPrice: '',
    tsActivationProfitPct: '1',
    tsStepPct: '0',
    tsStepPrice: '0',
    ttpEnabled: false,
    ttpPct: '100',
    ttpActivationMode: 'price',
    ttpActivationPrice: '',
    ttpActivationProfitPct: '1',
    ttpTrailPct: '1',
    expEnabled: false,
    expType: 'time',
    expDurationMinutes: '120',
    expExpiresAt: '',
    expPriceOp: 'above',
    expPrice: '',
    expExitPosition: false,
    unprotectedAck: false,
    notes: '',
    tags: '',
  };
}

export function orderToForm(order) {
  const assetClass = order.assetClass === 'forex' ? 'forex' : 'crypto';
  const f = defaultForm(assetClass);
  f.name = order.name || '';
  f.notes = order.notes || '';
  f.tags = Array.isArray(order.tags) ? order.tags.join(', ') : '';
  f.market = order.market || (assetClass === 'forex' ? 'forex' : 'futures');
  f.symbol = order.symbol || f.symbol;
  f.side = order.side === 'short' ? 'short' : 'long';
  f.leverage = String(order.leverage || 1);
  const entry = order.entry || {};
  f.entry.type = ['market', 'limit', 'ladder'].includes(entry.type) ? entry.type : 'market';
  f.entry.price = entry.price != null ? String(entry.price) : '';
  f.entry.postOnly = !!entry.postOnly;
  f.entry.timeInForce = entry.timeInForce || 'GTC';
  if (Array.isArray(entry.levels) && entry.levels.length) {
    f.entry.levels = entry.levels.map((lv) => ({
      price: lv.price != null ? String(lv.price) : '',
      pct: lv.pct != null ? String(lv.pct) : (Number(order.plannedQty) > 0 && lv.qty != null ? String(Math.round((Number(lv.qty) / Number(order.plannedQty)) * 10000) / 100) : ''),
    }));
  }
  f.sizeMode = order.sizeMode === 'risk' ? 'risk' : 'qty';
  // input[type=number] rejects thousands separators, so keep this a plain decimal.
  f.quantity = order.plannedQty != null ? String(Number(order.plannedQty) || 0) : '';
  f.riskPct = order.riskPct != null ? String(order.riskPct) : '1';
  f.riskAmount = order.riskAmount != null ? String(order.riskAmount) : '';
  const sl = order.stopLoss || {};
  f.stopLossEnabled = sl.enabled !== false;
  f.stopLossPrice = sl.price != null ? String(sl.price) : (sl.initialPrice != null ? String(sl.initialPrice) : '');
  f.stopLimitEnabled = sl.limitPrice != null && Number(sl.limitPrice) > 0;
  f.stopLimitPrice = sl.limitPrice != null ? String(sl.limitPrice) : '';
  const conf = sl.confirmation || {};
  f.confirmMode = conf.mode || 'none';
  f.confirmSeconds = conf.seconds != null ? String(conf.seconds) : '60';
  f.confirmCooldown = conf.cooldownSeconds != null ? String(conf.cooldownSeconds) : '0';
  f.confirmTimeframe = conf.timeframe || '5m';
  f.stopTimeoutMinutes = Number(sl.timeoutMinutes) > 0 ? String(sl.timeoutMinutes) : '0';
  f.oco = order.oco !== false;
  if (order.startAt) {
    const sd = new Date(order.startAt);
    if (!Number.isNaN(sd.getTime())) {
      const pad = (n) => String(n).padStart(2, '0');
      f.startAt = `${sd.getFullYear()}-${pad(sd.getMonth() + 1)}-${pad(sd.getDate())}T${pad(sd.getHours())}:${pad(sd.getMinutes())}`;
    }
  }
  const tps = Array.isArray(order.takeProfits) ? order.takeProfits : [];
  f.tpEnabled = tps.length > 0 || !!order.trailingTakeProfit?.enabled;
  const useQty = tps.length > 0 && tps.every((tp) => tp.qty != null && tp.pct == null);
  f.tpMode = useQty ? 'qty' : 'pct';
  f.takeProfits = tps.length
    ? tps.map((tp) => ({ price: tp.price != null ? String(tp.price) : '', value: useQty ? String(tp.qty ?? '') : String(tp.pct ?? '') }))
    : [{ price: '', value: '' }];
  const be = order.breakEven || {};
  f.beEnabled = !!be.enabled;
  f.beTrigger = be.triggerType === 'profitPct' ? 'profitPct' : 'tp';
  f.beTpIndex = Number.isInteger(Number(be.tpIndex)) ? Number(be.tpIndex) : 0;
  f.beProfitPct = be.profitPct != null ? String(be.profitPct) : '1';
  f.beOffsetPct = be.offsetPct != null ? String(be.offsetPct) : '0';
  const ts = order.trailingStop || {};
  f.tsEnabled = !!ts.enabled;
  f.tsDistanceType = ts.distanceType === 'price' ? 'price' : 'percent';
  f.tsDistancePct = ts.distancePct != null ? String(ts.distancePct) : '1';
  f.tsDistance = ts.distance != null ? String(ts.distance) : '';
  f.tsActivationType = ts.activationType || 'immediate';
  f.tsActivationPrice = ts.activationPrice != null ? String(ts.activationPrice) : '';
  f.tsActivationProfitPct = ts.activationProfitPct != null ? String(ts.activationProfitPct) : '1';
  f.tsStepPct = ts.stepPct != null ? String(ts.stepPct) : '0';
  f.tsStepPrice = ts.stepPrice != null ? String(ts.stepPrice) : '0';
  const ttp = order.trailingTakeProfit || {};
  f.ttpEnabled = !!ttp.enabled;
  f.ttpPct = ttp.pct != null ? String(ttp.pct) : '100';
  f.ttpActivationMode = Number(ttp.activationProfitPct) > 0 && !(Number(ttp.activationPrice) > 0) ? 'profitPct' : 'price';
  f.ttpActivationPrice = ttp.activationPrice != null ? String(ttp.activationPrice) : '';
  f.ttpActivationProfitPct = ttp.activationProfitPct != null ? String(ttp.activationProfitPct) : '1';
  f.ttpTrailPct = ttp.trailPct != null ? String(ttp.trailPct) : '1';
  const exp = order.expiration || {};
  f.expEnabled = !!exp.enabled;
  f.expType = exp.type === 'price' ? 'price' : 'time';
  f.expDurationMinutes = Number(exp.durationMinutes) > 0 ? String(exp.durationMinutes) : '';
  if (exp.expiresAt) {
    const d = new Date(exp.expiresAt);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n) => String(n).padStart(2, '0');
      f.expExpiresAt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }
  f.expPriceOp = exp.priceCondition?.op === 'below' ? 'below' : 'above';
  f.expPrice = exp.priceCondition?.price != null ? String(exp.priceCondition.price) : '';
  f.expExitPosition = !!exp.exitPosition;
  f.unprotectedAck = !!order.unprotectedAcknowledged;
  return f;
}

export function buildPlanPayload(form) {
  const fx = form.assetClass === 'forex';
  const entryType = form.entry.type;
  const entry = {
    type: entryType,
    postOnly: entryType === 'limit' ? !!form.entry.postOnly : false,
    timeInForce: form.entry.timeInForce || 'GTC',
    hidden: false,
  };
  if (entryType === 'limit') entry.price = num(form.entry.price);
  if (entryType === 'ladder') {
    entry.levels = (form.entry.levels || []).map((lv) => ({ price: num(lv.price), pct: num(lv.pct) }));
  }
  const tpQtyMode = form.tpMode === 'qty';
  const takeProfits = form.tpEnabled === false ? [] : (form.takeProfits || [])
    .filter((tp) => String(tp.price).trim() !== '' || String(tp.value).trim() !== '')
    .map((tp) => {
      const row = { price: num(tp.price) };
      if (tpQtyMode) row.qty = num(tp.value); else row.pct = num(tp.value);
      return row;
    });
  const stopLoss = { enabled: !!form.stopLossEnabled };
  if (form.stopLossEnabled) {
    stopLoss.price = num(form.stopLossPrice);
    if (form.stopLimitEnabled) stopLoss.limitPrice = num(form.stopLimitPrice);
    stopLoss.confirmation = {
      mode: form.confirmMode || 'none',
      seconds: num(form.confirmSeconds) || 0,
      cooldownSeconds: num(form.confirmCooldown) || 0,
      timeframe: form.confirmTimeframe || '5m',
    };
    stopLoss.timeoutMinutes = num(form.stopTimeoutMinutes) || 0;
  }
  let startAt;
  if (form.startAt) {
    const d = new Date(form.startAt);
    if (!Number.isNaN(d.getTime())) startAt = d.toISOString();
  }
  let expiresAt;
  if (form.expEnabled && form.expType === 'time' && !(Number(form.expDurationMinutes) > 0) && form.expExpiresAt) {
    const d = new Date(form.expExpiresAt);
    if (!Number.isNaN(d.getTime())) expiresAt = d.toISOString();
  }
  return {
    name: String(form.name || '').trim(),
    notes: String(form.notes || '').trim(),
    tags: String(form.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
    assetClass: fx ? 'forex' : 'crypto',
    market: fx ? 'forex' : form.market,
    symbol: String(form.symbol || '').trim().toUpperCase(),
    side: form.side,
    leverage: num(form.leverage) || 1,
    venue: 'demo',
    oco: form.oco !== false,
    startAt,
    entry,
    size: form.sizeMode === 'risk'
      ? { mode: 'risk', riskPct: num(form.riskPct), riskAmount: num(form.riskAmount) }
      : { mode: 'qty', quantity: num(form.quantity) },
    stopLoss,
    takeProfits,
    trailingTakeProfit: {
      enabled: form.tpEnabled !== false && !!form.ttpEnabled,
      pct: num(form.ttpPct),
      activationPrice: form.ttpActivationMode === 'price' ? num(form.ttpActivationPrice) : undefined,
      activationProfitPct: form.ttpActivationMode === 'profitPct' ? num(form.ttpActivationProfitPct) : undefined,
      trailPct: num(form.ttpTrailPct),
    },
    breakEven: {
      enabled: !!form.beEnabled,
      triggerType: form.beTrigger === 'profitPct' ? 'profitPct' : 'tp',
      tpIndex: Number.isInteger(Number(form.beTpIndex)) ? Number(form.beTpIndex) : 0,
      profitPct: num(form.beProfitPct),
      offsetPct: num(form.beOffsetPct) || 0,
    },
    trailingStop: {
      enabled: !!form.tsEnabled,
      distanceType: form.tsDistanceType === 'price' ? 'price' : 'percent',
      distancePct: num(form.tsDistancePct),
      distance: num(form.tsDistance),
      activationType: form.tsActivationType,
      activationPrice: form.tsActivationType === 'price' ? num(form.tsActivationPrice) : undefined,
      activationProfitPct: form.tsActivationType === 'profitPct' ? num(form.tsActivationProfitPct) : undefined,
      stepPct: num(form.tsStepPct) || 0,
      stepPrice: num(form.tsStepPrice) || 0,
    },
    expiration: {
      enabled: !!form.expEnabled,
      type: form.expType === 'price' ? 'price' : 'time',
      durationMinutes: form.expEnabled && form.expType === 'time' ? num(form.expDurationMinutes) : null,
      expiresAt: form.expEnabled && form.expType === 'time' ? expiresAt : undefined,
      priceCondition: {
        op: form.expPriceOp === 'below' ? 'below' : 'above',
        price: num(form.expPrice) || 0,
      },
      exitPosition: !!form.expExitPosition,
    },
    unprotectedAcknowledged: !!form.unprotectedAck,
  };
}

export function editPayloadFromForm(form, hasPosition) {
  const full = buildPlanPayload(form);
  if (!hasPosition) return full;
  return {
    reason: '',
    name: full.name,
    notes: full.notes,
    tags: full.tags,
    stopLoss: full.stopLoss,
    takeProfits: full.takeProfits,
    trailingTakeProfit: full.trailingTakeProfit,
    breakEven: full.breakEven,
    trailingStop: full.trailingStop,
    unprotectedAcknowledged: full.unprotectedAcknowledged,
  };
}

export function newActionKey(prefix = 'so') {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
  } catch (_) { /* fallback below */ }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function summarizeValue(value) {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return fmtInputMoney(value) || String(value);
  if (typeof value === 'string') return value.length > 60 ? `${value.slice(0, 57)}...` : value;
  if (Array.isArray(value)) return value.map((v) => summarizeValue(v)).join(', ');
  if (typeof value === 'object') {
    const parts = [];
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      if (typeof v === 'object') parts.push(`${k}: ${summarizeValue(v)}`);
      else parts.push(`${k}: ${summarizeValue(v)}`);
    }
    return parts.join('; ') || 'none';
  }
  return String(value);
}
