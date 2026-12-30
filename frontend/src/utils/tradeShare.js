// Shared helpers for trade P&L share cards: normalising terminal positions /
// history rows into one card payload, captions and the canvas PNG export.

export function sideKey(side) {
  return /short|sell/i.test(String(side || '')) ? 'SHORT' : 'LONG';
}
export function sideLabel(side) {
  return sideKey(side) === 'SHORT' ? 'Short' : 'Long';
}
export function displaySymbol(symbol) {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.includes('/')) return raw;
  if (raw.includes('_')) return raw.replace('_', '/');
  if (/USDT$/.test(raw) && raw.length > 4) return `${raw.slice(0, -4)}/USDT`;
  return raw;
}
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function priceDecimals(price) {
  const n = Math.abs(Number(price) || 0);
  if (!n) return 2;
  if (n >= 1000) return 2;
  if (n >= 100) return 3;
  if (n >= 1) return 4;
  if (n >= 0.01) return 5;
  return 7;
}
export function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(2, priceDecimals(n)), maximumFractionDigits: priceDecimals(n) });
}
export function fmtMoney(v, currency = 'USDT') {
  const n = Number(v) || 0;
  return `${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}
export function fmtSignedMoney(v, currency = 'USDT') {
  const n = Number(v) || 0;
  return `${n >= 0 ? '+' : '-'}${fmtMoney(n, currency)}`;
}
export function fmtPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.00%';
  // Cap absurd values so the huge number still fits the card.
  const capped = Math.max(-9999, Math.min(9999, n));
  return `${capped >= 0 ? '+' : '-'}${Math.abs(capped).toFixed(2)}%`;
}
export function heldSeconds(trade, now = Date.now()) {
  const start = trade?.openedAt ? new Date(trade.openedAt).getTime() : NaN;
  if (!Number.isFinite(start)) {
    const sec = Number(trade?.durationSec);
    return Number.isFinite(sec) && sec > 0 ? sec : 0;
  }
  const end = trade?.status === 'open' ? now : (trade?.closedAt ? new Date(trade.closedAt).getTime() : NaN);
  const sec = ((Number.isFinite(end) ? end : now) - start) / 1000;
  return sec > 0 ? sec : 0;
}
export function fmtDuration(seconds) {
  if (!(Number(seconds) > 0)) return '—';
  const s = Math.round(Number(seconds));
  if (s < 60) return '<1m';
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hours < 24) return remM ? `${hours}h ${remM}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH && days < 7 ? `${days}d ${remH}h` : `${days} day${days === 1 ? '' : 's'}`;
}

const safeIso = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };
export function buildTradeCard({ status, symbol, display, side, market, currency = 'USDT', leverage = 1, entryPrice = 0, exitPrice = 0, markPrice = 0, pnl = 0, pnlPct = 0, qty = 0, fees = 0, openedAt = null, closedAt = null, closeReason = '', durationSec = null, pnlIsGross = false } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9_/.-]/g, '');
  if (!sym) return null;
  const open = status === 'open';
  const d = display || displaySymbol(sym);
  const card = {
    status: open ? 'open' : 'closed',
    symbol: sym,
    displaySymbol: String(d || sym).toUpperCase(),
    side: sideKey(side),
    market: String(market || 'Binance Futures').slice(0, 40),
    currency: String(currency || 'USDT').toUpperCase().slice(0, 8),
    leverage: Math.max(1, Math.round(num(leverage, 1) || 1)),
    entryPrice: num(entryPrice),
    exitPrice: open ? 0 : num(exitPrice),
    markPrice: open ? num(markPrice) : 0,
    pnl: num(pnl),
    pnlPct: num(pnlPct),
    qty: num(qty),
    fees: Math.abs(num(fees)),
    openedAt: safeIso(openedAt),
    closedAt: open ? null : (safeIso(closedAt) || new Date().toISOString()),
    pnlIsGross: Boolean(pnlIsGross),
    closeReason: String(closeReason || '').slice(0, 20),
  };
  if (Number.isFinite(Number(durationSec)) && Number(durationSec) > 0) card.durationSec = Number(durationSec);
  return card;
}

/** Card payload from a live terminal position (Binance / demo / OANDA). */
export function buildPositionTrade(p, { market = 'Binance Futures', currency = 'USDT' } = {}) {
  if (!p) return null;
  const isLong = /buy|long/i.test(String(p.side || ''));
  const entry = num(p.avgPrice ?? p.entryPrice ?? p.price);
  const mark = num(p.markPrice ?? p.price ?? entry);
  const pnl = num(p.unrealisedPnl ?? p.unrealizedPnl ?? p.unrealizedPnl ?? 0);
  const qty = num(p.size ?? p.qty ?? p.units);
  const leverage = Math.max(1, num(p.leverage, 1) || 1);
  const margin = num(p.positionIM ?? p.marginUsed ?? p.margin, 0) || (entry > 0 && qty > 0 ? (entry * qty) / leverage : 0);
  const pnlPct = margin > 0 ? (pnl / margin) * 100 : 0;
  const opened = p.openedAt ? new Date(p.openedAt) : null;
  return buildTradeCard({
    status: 'open', symbol: p.symbol, display: displaySymbol(p.symbol), side: isLong ? 'LONG' : 'SHORT', market, currency, leverage,
    entryPrice: entry, markPrice: mark, pnl, pnlPct, qty, openedAt: opened && !Number.isNaN(opened.getTime()) ? opened : new Date(),
  });
}

/** Card payload from a closed-trade history row. */
export function buildHistoryTrade(t, { market = 'Binance Futures', currency = 'USDT', assetClass = 'crypto' } = {}) {
  if (!t) return null;
  // Explicit LONG/SHORT is the position side (journal rows) and must never be
  // inverted; BUY/SELL history rows carry the closing order side.
  const rawSide = String(t.side || '').toUpperCase();
  const positionSide = t.positionSide
    || (rawSide === 'LONG' || rawSide === 'SHORT' ? rawSide : rawSide === 'SELL' ? 'LONG' : 'SHORT');
  const entry = num(t.entryPrice);
  const exit = num(t.exitPrice ?? t.price);
  const qty = num(t.qty ?? t.size);
  const leverage = Math.max(1, num(t.leverage, 1) || 1);
  const pnl = num(t.pnl);
  const fees = num(t.fees ?? t.fee);
  let pnlPct = Number(t.pnlPct);
  if (!Number.isFinite(pnlPct) || (pnlPct === 0 && pnl !== 0)) {
    // Forex/inverse: margin in account currency needs quote conversion.
    let rate = num(t.quoteToAccountRate, 0);
    if (!(rate > 0) && assetClass === 'forex' && entry > 0) {
      const [base, quote] = String(t.symbol || '').toUpperCase().split('_');
      const acct = String(t.currency || 'USD').toUpperCase();
      rate = quote === acct ? 1 : base === acct ? 1 / entry : 0;
    }
    if (!(rate > 0)) rate = 1;
    const margin = num(t.margin, 0) || (entry > 0 && qty > 0 ? (entry * qty * rate) / leverage : 0);
    pnlPct = margin > 0 ? (pnl / margin) * 100 : 0;
  }
  const cur = t.currency || (assetClass === 'forex' ? 'USD' : currency);
  const opened = t.openedAt ? new Date(t.openedAt) : null;
  const closed = t.closedAt ? new Date(t.closedAt) : new Date(Number(t.time) || Date.now());
  return buildTradeCard({
    status: 'closed', symbol: t.symbol, display: displaySymbol(t.symbol), side: positionSide, market, currency: cur || 'USDT', leverage,
    entryPrice: entry, exitPrice: exit, pnl, pnlPct, qty, fees,
    openedAt: opened && !Number.isNaN(opened.getTime()) ? opened : null,
    closedAt: Number.isNaN(closed.getTime()) ? new Date() : closed,
    closeReason: t.closeReason || '', pnlIsGross: Boolean(t.pnlIsGross ?? t.grossPnl != null),
  });
}

export function tradeCaption(trade) {
  if (!trade) return '';
  const up = Number(trade.pnl) > 0;
  const flat = Number(trade.pnl) === 0;
  const sym = trade.displaySymbol || displaySymbol(trade.symbol);
  const pct = fmtPct(trade.pnlPct);
  const state = flat ? 'closed at breakeven' : trade.status === 'open' ? (up ? 'running in profit' : 'running in loss') : (up ? 'closed in profit' : 'closed in loss');
  const exitLabel = trade.status === 'open' ? 'Mark' : 'Exit';
  const lines = [
    `${up ? '✅' : '🔻'} ${trade.market} · ${sym} ${sideLabel(trade.side)} ${state} ${pct}`,
    `${trade.status === 'open' ? 'Unrealized' : trade.pnlIsGross ? 'Gross' : 'Net'} P&L: ${fmtSignedMoney(trade.pnl, trade.currency)} · Entry ${fmtPrice(trade.entryPrice)} · ${exitLabel} ${fmtPrice(trade.status === 'open' ? trade.markPrice : trade.exitPrice)}`,
    `Held ${fmtDuration(heldSeconds(trade))}${trade.leverage > 1 ? ` · ${trade.leverage}x` : ''} · Shared from Scanr`,
    '#trading #crypto #scanr',
  ];
  return lines.join('\n');
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < String(s).length; i++) { h ^= String(s).charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
/** Deterministic decorative trend line for the card (0..1, bottom-up). */
export function sparkSeries(trade, n = 30) {
  const up = Number(trade?.pnl) >= 0;
  const rnd = seeded(hashStr(`${trade?.symbol || ''}:${trade?.openedAt || ''}:${trade?.pnlPct || 0}:${up ? 1 : 0}`));
  const pts = [];
  let walk = 0;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const base = up ? 0.18 + 0.64 * t : 0.82 - 0.64 * t;
    walk = walk * 0.45 + (rnd() - 0.5) * 0.16;
    const envelope = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
    const v = Math.max(0.05, Math.min(0.95, base + (walk + (rnd() - 0.5) * 0.08) * envelope));
    pts.push(v);
  }
  if (pts.length) pts[0] = up ? 0.18 : 0.82;
  return pts;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Render the share card at 1200×900 as a PNG blob for download / system share. */
export function renderTradeShareBlob(trade) {
  return new Promise((resolve, reject) => {
    try {
      const W = 1200, H = 900;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      const up = Number(trade.pnl) >= 0;
      const accent = up ? '#3ddc97' : '#ff7a8a';
      const accentRgb = up ? '61,220,151' : '255,122,138';

      // Background: deep charcoal with a colored glow.
      ctx.fillStyle = up ? '#0b1414' : '#1a0e12';
      ctx.fillRect(0, 0, W, H);
      let g = ctx.createRadialGradient(920, 120, 40, 920, 120, 1050);
      g.addColorStop(0, `rgba(${accentRgb},0.28)`);
      g.addColorStop(0.42, `rgba(${accentRgb},0.08)`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);

      // Subtle grid.
      ctx.strokeStyle = 'rgba(255,255,255,0.04)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= W; x += 100) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y <= H; y += 100) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

      // Sparkline area + line.
      const series = sparkSeries(trade, 36);
      const px0 = 360, px1 = W - 56, py0 = 190, py1 = H - 130;
      const pts = series.map((v, i) => [px0 + ((px1 - px0) * i) / (series.length - 1), py1 - (py1 - py0) * v]);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.lineTo(px1, py1 + 10); ctx.lineTo(px0, py1 + 10); ctx.closePath();
      let area = ctx.createLinearGradient(0, py0, 0, py1);
      area.addColorStop(0, `rgba(${accentRgb},0.32)`);
      area.addColorStop(1, `rgba(${accentRgb},0.0)`);
      ctx.fillStyle = area;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 7;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = `rgba(${accentRgb},0.55)`;
      ctx.shadowBlur = 24;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Brand top left.
      const bg = ctx.createLinearGradient(64, 56, 112, 104);
      bg.addColorStop(0, '#5865f2'); bg.addColorStop(1, '#3b82f6');
      ctx.fillStyle = bg;
      roundRect(ctx, 64, 54, 50, 50, 14); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('S', 80, 81);
      ctx.font = '800 36px "Segoe UI", Arial, sans-serif';
      ctx.fillText('Scanr', 130, 81);

      // Venue + date top right.
      const dateMs = trade.status === 'open' ? Date.now() : new Date(trade.closedAt || Date.now()).getTime();
      const dateLabel = new Date(Number.isFinite(dateMs) ? dateMs : Date.now()).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255,255,255,0.42)';
      ctx.font = '600 22px "Segoe UI", Arial, sans-serif';
      ctx.fillText(`${String(trade.market || '').toUpperCase()}  ·  ${dateLabel}`, W - 64, 81);
      ctx.textAlign = 'left';

      // Symbol · side · held.
      const held = fmtDuration(heldSeconds(trade));
      const symLine = `${trade.displaySymbol || displaySymbol(trade.symbol)}  ·  ${sideLabel(trade.side)}  ·  ${trade.status === 'open' ? `Open ${held}` : held}`;
      ctx.fillStyle = '#d4d4d8';
      ctx.font = '600 42px "Segoe UI", Arial, sans-serif';
      ctx.fillText(symLine, 72, 282);

      if (trade.leverage > 1) {
        const levText = `${trade.leverage}x`;
        const lw = ctx.measureText(symLine).width;
        ctx.font = '700 24px "Segoe UI", Arial, sans-serif';
        const badgeW = ctx.measureText(levText).width + 28;
        const bx = 72 + lw + 22;
        ctx.fillStyle = `rgba(${accentRgb},0.16)`;
        roundRect(ctx, bx, 258, badgeW, 40, 10); ctx.fill();
        ctx.fillStyle = accent;
        ctx.fillText(levText, bx + 14, 281);
      }

      // Big percentage.
      ctx.fillStyle = accent;
      ctx.font = '800 164px "Segoe UI", Arial, sans-serif';
      const pctText = fmtPct(trade.pnlPct);
      let pctSize = 164;
      while (ctx.measureText(pctText).width > W - 144 && pctSize > 80) { pctSize -= 8; ctx.font = `800 ${pctSize}px "Segoe UI", Arial, sans-serif`; }
      ctx.shadowColor = `rgba(${accentRgb},0.35)`;
      ctx.shadowBlur = 40;
      ctx.fillText(pctText, 68, 462);
      ctx.shadowBlur = 0;

      // Net P&L line.
      ctx.fillStyle = '#f4f4f5';
      ctx.font = '600 36px "Segoe UI", Arial, sans-serif';
      ctx.fillText(`${trade.status === 'open' ? 'Unrealized' : 'Net'} P&L  ${fmtSignedMoney(trade.pnl, trade.currency)}`, 72, 574);

      // Bottom stats.
      const stats = [
        ['AVG. ENTRY', fmtPrice(trade.entryPrice)],
        [trade.status === 'open' ? 'MARK PRICE' : 'EXIT PRICE', fmtPrice(trade.status === 'open' ? trade.markPrice : trade.exitPrice)],
        [trade.status === 'open' ? 'OPEN FOR' : 'HELD', held],
      ];
      const colX = [72, 430, 790];
      for (let i = 0; i < stats.length; i++) {
        ctx.fillStyle = '#eab308';
        ctx.font = '700 20px "Segoe UI", Arial, sans-serif';
        ctx.fillText(stats[i][0], colX[i], 704);
        ctx.fillStyle = '#f4f4f5';
        ctx.font = '700 40px "Segoe UI", Arial, sans-serif';
        ctx.fillText(stats[i][1], colX[i], 754);
      }

      // Footer.
      ctx.fillStyle = 'rgba(255,255,255,0.34)';
      ctx.font = '500 20px "Segoe UI", Arial, sans-serif';
      ctx.fillText('Shared from Scanr', 72, H - 44);
      ctx.textAlign = 'right';
      ctx.fillText('scanr.me', W - 64, H - 44);

      c.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not create the share image.'));
      }, 'image/png');
    } catch (e) { reject(e); }
  });
}

export function shareFileName(trade) {
  const sym = String(trade?.displaySymbol || trade?.symbol || 'trade').replace(/[^A-Z0-9]+/gi, '-').replace(/^-|-$/g, '');
  const pct = Math.abs(Number(trade?.pnlPct) || 0).toFixed(0);
  return `scanr-${sym}-${Number(trade?.pnl) >= 0 ? 'profit' : 'loss'}-${pct}pct.png`;
}

/** Compose URL for each platform. `url` is the public /s/:id share link (may be ''). */
export function socialTarget(key, caption, url) {
  const enc = encodeURIComponent;
  const title = (String(caption || '').split('\n')[0] || 'My trade on Scanr').slice(0, 110);
  const textWithLink = url ? `${caption}\n${url}` : caption;
  switch (key) {
    case 'x': return `https://twitter.com/intent/tweet?text=${enc(caption)}${url ? `&url=${enc(url)}` : ''}`;
    case 'facebook': return url ? `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}` : 'https://www.facebook.com/';
    case 'linkedin': return url ? `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}` : 'https://www.linkedin.com/feed/';
    case 'whatsapp': return `https://wa.me/?text=${enc(textWithLink)}`;
    case 'telegram': return url ? `https://t.me/share/url?url=${enc(url)}&text=${enc(caption)}` : null;
    case 'reddit': return url ? `https://www.reddit.com/submit?url=${enc(url)}&title=${enc(title)}` : 'https://www.reddit.com/';
    default: return null;
  }
}
