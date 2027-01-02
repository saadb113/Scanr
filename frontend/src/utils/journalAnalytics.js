// Trade-journal analytics (pure, unit-tested from backend).
// Everything here is derived from the real journal entries — no invented data.

export const JOURNAL_RANGES = [
  { id: '7d', label: '7D', days: 7 },
  { id: '30d', label: '30D', days: 30 },
  { id: '90d', label: '90D', days: 90 },
  { id: 'all', label: 'All time', days: null },
];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function tradeDate(trade) {
  const raw = trade?.status === 'closed' ? (trade.closedAt || trade.openedAt) : (trade.openedAt || trade.closedAt);
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function filterTradesByRange(trades, rangeId) {
  const range = JOURNAL_RANGES.find((r) => r.id === rangeId);
  if (!range || !range.days) return trades || [];
  const cutoff = Date.now() - range.days * DAY;
  return (trades || []).filter((t) => {
    const d = tradeDate(t);
    return d ? d.getTime() >= cutoff : false;
  });
}

export function holdMs(trade) {
  if (!trade?.openedAt || !trade?.closedAt) return null;
  const a = new Date(trade.openedAt).getTime();
  const b = new Date(trade.closedAt).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return b - a;
}

export function fmtDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hours < 24) return remM ? `${hours}h ${remM}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

function baseStats(closed) {
  const pnls = closed.map((t) => num(t.pnl));
  const wins = pnls.filter((v) => v > 0);
  const losses = pnls.filter((v) => v < 0);
  const grossProfit = wins.reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b, 0));
  const netPnl = pnls.reduce((a, b) => a + b, 0);
  const rValues = closed.map((t) => t.rMultiple).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: pnls.length - wins.length - losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    netPnl,
    grossProfit,
    grossLoss,
    avgPnl: closed.length ? netPnl / closed.length : null,
    avgWin: wins.length ? grossProfit / wins.length : null,
    avgLoss: losses.length ? grossLoss / losses.length : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : null),
    avgR: rValues.length ? rValues.reduce((a, b) => a + b, 0) / rValues.length : null,
    bestTrade: pnls.length ? Math.max(...pnls) : null,
    worstTrade: pnls.length ? Math.min(...pnls) : null,
  };
}

function groupBy(closed, keyFn) {
  const map = new Map();
  for (const t of closed) {
    const rawKey = keyFn(t);
    const keys = Array.isArray(rawKey) ? rawKey : [rawKey];
    for (const k of keys) {
      const key = String(k || '').trim() || 'Unlabelled';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(t);
    }
  }
  const out = [];
  for (const [key, list] of map.entries()) {
    const s = baseStats(list);
    out.push({ key, ...s });
  }
  return out;
}

export function computeJournalAnalytics(trades = []) {
  const active = trades.filter((t) => t.status !== 'cancelled');
  const closed = active
    .filter((t) => t.status === 'closed')
    .slice()
    .sort((a, b) => {
      const ta = tradeDate(a)?.getTime() || 0;
      const tb = tradeDate(b)?.getTime() || 0;
      return ta - tb;
    });
  const openTrades = active.filter((t) => t.status === 'open' || t.status === 'pending');
  const base = baseStats(closed);
  const pnls = closed.map((t) => num(t.pnl));
  const netPnl = base.netPnl;

  // Equity curve + drawdown
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let maxDrawdownPct = null;
  const equityCurve = [{ i: 0, equity: 0, t: closed[0] ? tradeDate(closed[0])?.getTime() || null : null }];
  closed.forEach((t, idx) => {
    const pnl = num(t.pnl);
    equity += pnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (peak > 0 && dd > 0) maxDrawdownPct = Math.max(maxDrawdownPct ?? 0, Math.min(100, (dd / peak) * 100));
    equityCurve.push({
      i: idx + 1,
      id: t._id || null,
      equity: round2(equity),
      pnl: round2(pnl),
      t: tradeDate(t)?.getTime() || null,
      symbol: t.symbol,
      side: t.side,
      setup: t.setup || 'Unlabelled',
      reason: t.closeReason || '',
    });
  });

  // Win / loss streaks
  let curSign = 0;
  let curLen = 0;
  let bestWin = 0;
  let bestLoss = 0;
  for (const p of pnls) {
    const sign = p > 0 ? 1 : p < 0 ? -1 : 0;
    if (!sign) { curSign = 0; curLen = 0; continue; }
    if (sign === curSign) curLen += 1;
    else { curSign = sign; curLen = 1; }
    if (sign === 1) bestWin = Math.max(bestWin, curLen);
    else bestLoss = Math.max(bestLoss, curLen);
  }

  // Holding time
  const holds = closed.map(holdMs).filter((v) => v != null && v >= 0);
  const avgHoldMs = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : null;
  const durationBucketsDef = [
    { key: '< 1h', max: 60 * 60 * 1000 },
    { key: '1–4h', max: 4 * 60 * 60 * 1000 },
    { key: '4–24h', max: 24 * 60 * 60 * 1000 },
    { key: '1–3d', max: 3 * 24 * 60 * 60 * 1000 },
    { key: '> 3d', max: Infinity },
  ];
  const durationBuckets = durationBucketsDef.map((b, idx) => {
    const min = idx === 0 ? 0 : durationBucketsDef[idx - 1].max;
    const list = closed.filter((t) => {
      const h = holdMs(t);
      return h != null && h >= min && h < b.max;
    });
    return { key: b.key, ...baseStats(list) };
  });

  // Daily / monthly P&L
  const dayMap = new Map();
  const monthMap = new Map();
  const dow = Array.from({ length: 7 }, (_, i) => ({ key: WEEKDAYS[i], list: [] }));
  const hour = Array.from({ length: 24 }, (_, i) => ({ key: String(i).padStart(2, '0'), list: [] }));
  for (const t of closed) {
    const d = tradeDate(t);
    if (!d) continue;
    const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!dayMap.has(dayKey)) dayMap.set(dayKey, []);
    dayMap.get(dayKey).push(t);
    if (!monthMap.has(monthKey)) monthMap.set(monthKey, []);
    monthMap.get(monthKey).push(t);
    dow[(d.getDay() + 6) % 7].list.push(t);
    hour[d.getHours()].list.push(t);
  }
  const dailyPnl = [...dayMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, list]) => {
    const s = baseStats(list);
    return { date, trades: s.trades, wins: s.wins, pnl: s.netPnl };
  });
  const monthlyPnl = [...monthMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, list]) => {
    const s = baseStats(list);
    return { month, trades: s.trades, wins: s.wins, pnl: s.netPnl };
  });
  const byWeekday = dow.map(({ key, list }) => {
    const s = baseStats(list);
    return { key, trades: s.trades, wins: s.wins, winRate: s.winRate, pnl: s.netPnl };
  });
  const byHour = hour.map(({ key, list }) => {
    const s = baseStats(list);
    return { key, trades: s.trades, wins: s.wins, winRate: s.winRate, pnl: s.netPnl };
  });

  // Side / source / setup / symbol / tags / emotion / grade
  const sideStats = {};
  for (const side of ['LONG', 'SHORT']) {
    sideStats[side] = baseStats(closed.filter((t) => t.side === side));
  }
  const bySource = ['manual', 'terminal', 'bot', 'smart_order'].map((source) => ({
    key: source,
    ...baseStats(closed.filter((t) => t.source === source)),
    openCount: openTrades.filter((t) => t.source === source).length,
  }));
  const bySetup = groupBy(closed, (t) => t.setup || 'Unlabelled')
    .map((row) => ({
      ...row,
      openCount: openTrades.filter((t) => (t.setup || 'Unlabelled') === row.key).length,
      lastTradeAt: Math.max(0, ...closed.filter((t) => (t.setup || 'Unlabelled') === row.key).map((t) => tradeDate(t)?.getTime() || 0)),
    }))
    .sort((a, b) => b.netPnl - a.netPnl || b.trades - a.trades);
  const bySymbol = groupBy(closed, (t) => t.symbol).sort((a, b) => b.trades - a.trades || b.netPnl - a.netPnl);
  const byTag = groupBy(closed, (t) => (Array.isArray(t.tags) && t.tags.length ? t.tags : ['Untagged']))
    .sort((a, b) => b.trades - a.trades);
  const byEmotion = groupBy(closed, (t) => (t.emotion ? String(t.emotion) : 'Not logged'))
    .sort((a, b) => b.trades - a.trades);
  const byGrade = groupBy(closed, (t) => (Number(t.rating) > 0 ? `${Number(t.rating)}★` : 'Unrated'))
    .sort((a, b) => (parseInt(b.key, 10) || 0) - (parseInt(a.key, 10) || 0));

  const withShots = active.filter((t) => (t.screenshots || []).length > 0).length;
  const coverage = {
    total: active.length,
    withNotes: active.filter((t) => String(t.notes || '').trim()).length,
    withMistakes: active.filter((t) => String(t.mistakes || '').trim()).length,
    withScreenshots: withShots,
    withSetup: active.filter((t) => String(t.setup || '').trim()).length,
    withEmotion: active.filter((t) => String(t.emotion || '').trim()).length,
    withStop: active.filter((t) => num(t.stopLoss) > 0).length,
    withTags: active.filter((t) => Array.isArray(t.tags) && t.tags.length > 0).length,
  };

  const fees = closed.reduce((a, t) => a + num(t.fees), 0);
  return {
    total: active.length,
    open: openTrades.length,
    pending: active.filter((t) => t.status === 'pending').length,
    closed: closed.length,
    wins: base.wins,
    losses: base.losses,
    breakeven: base.breakeven,
    winRate: round2(base.winRate),
    netPnl: round2(netPnl),
    grossProfit: round2(base.grossProfit),
    grossLoss: round2(base.grossLoss),
    profitFactor: base.profitFactor == null ? null : (Number.isFinite(base.profitFactor) ? round2(base.profitFactor) : Infinity),
    avgWin: round2(base.avgWin),
    avgLoss: round2(base.avgLoss),
    payoff: base.avgWin != null && base.avgLoss ? round2(base.avgWin / base.avgLoss) : null,
    expectancy: round2(base.avgPnl),
    avgR: round2(base.avgR),
    totalR: (() => { const rs = closed.map((t) => t.rMultiple).filter((v) => v != null && Number.isFinite(Number(v))); return rs.length ? round2(rs.reduce((a, b) => a + Number(b), 0)) : null; })(),
    rCount: closed.filter((t) => t.rMultiple != null && Number.isFinite(Number(t.rMultiple))).length,
    bestTrade: base.bestTrade == null ? null : round2(base.bestTrade),
    worstTrade: base.worstTrade == null ? null : round2(base.worstTrade),
    maxDrawdown: round2(maxDrawdown),
    maxDrawdownPct: maxDrawdown > 0 ? round2(maxDrawdownPct) : 0,
    bestWinStreak: bestWin,
    bestLossStreak: bestLoss,
    avgHoldMs,
    totalFees: round2(fees),
    avgLeverage: closed.length ? round2(closed.reduce((a, t) => a + (num(t.leverage) || 1), 0) / closed.length) : null,
    equityCurve,
    dailyPnl,
    monthlyPnl,
    byWeekday,
    byHour,
    sideStats,
    bySource,
    bySetup,
    bySymbol,
    byTag,
    byEmotion,
    byGrade,
    durationBuckets,
    coverage,
    closedTrades: closed,
    openTrades,
  };
}
