import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { validateDcaConfig } from '../../utils/wizardValidation';
import { currencyForVenue, deployOutcomeMessage, priceIsStale, symbolValidForVenue } from '../../utils/dcaDeploy';
import { getOrCreateIntentKey, clearIntentKey, intentFingerprint, isUnknownOutcome } from '../../utils/orderIntent';
import './DcaGridBots.css';

// ── formatting + pure preview math (mirrors backend/dcaBot.js & gridBot.js) ──
const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const fmtNum = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fmtPx = (v) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return '—';
    return x.toLocaleString('en-US', { maximumFractionDigits: x >= 100 ? 2 : x >= 1 ? 4 : 6 });
};
const fmtUsd = (v) => `${n(v) >= 0 ? '' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtSignedUsd = (v) => `${n(v) >= 0 ? '+' : '-'}$${Math.abs(n(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pctSign = (v, d = 2) => `${n(v) >= 0 ? '+' : ''}${n(v).toFixed(d)}%`;
const fmtTime = (v) => {
    if (!v) return '—';
    try { return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; }
};
const BINANCE_FAPI = 'https://fapi.binance.com';
async function fetchTickerPrice(symbol) {
    try {
        const r = await fetch(`${BINANCE_FAPI}/fapi/v1/ticker/price?symbol=${encodeURIComponent(symbol)}`);
        if (!r.ok) return 0;
        const j = await r.json();
        return n(j.price);
    } catch { return 0; }
}
async function fetchRecentKlines(symbol) {
    try {
        const r = await fetch(`${BINANCE_FAPI}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&limit=120`);
        if (!r.ok) return [];
        const rows = await r.json();
        return Array.isArray(rows) ? rows.map((x) => ({ t: Number(x[0]), o: n(x[1]), h: n(x[2]), l: n(x[3]), c: n(x[4]) })) : [];
    } catch { return []; }
}

function dcaSafetyPlan(cfg, basePrice) {
    const short = cfg.direction === 'short'; const sign = short ? 1 : -1;
    const max = Math.max(0, Math.min(20, Math.round(n(cfg.maxSafetyOrders))));
    const dev = Math.max(0, n(cfg.priceDeviationPct)); const devScale = Math.max(0.1, n(cfg.priceDeviationScale) || 1);
    const size0 = Math.max(0, n(cfg.safetyOrderSize)); const sizeScale = Math.max(0.1, n(cfg.safetyOrderSizeScale) || 1);
    const out = []; let prev = n(basePrice);
    for (let i = 1; i <= max; i += 1) {
        const stepPct = dev * (devScale ** (i - 1));
        const triggerPrice = prev * (1 + (sign * stepPct) / 100);
        const size = size0 * (sizeScale ** (i - 1));
        out.push({ level: i, deviationPct: stepPct, triggerPrice, size, qty: triggerPrice > 0 ? size / triggerPrice : 0 });
        prev = triggerPrice;
    }
    return out;
}
function dcaPreview(cfg, price) {
    const p = n(price); const dir = cfg.direction === 'short' ? 'short' : 'long';
    const baseSize = Math.max(0, n(cfg.baseOrderSize));
    const baseQty = p > 0 ? baseSize / p : 0;
    const plan = dcaSafetyPlan(cfg, p);
    let cost = p * baseQty; let qty = baseQty;
    for (const s of plan) { cost += s.triggerPrice * s.qty; qty += s.qty; }
    const avgAll = qty > 0 ? cost / qty : 0;
    const feeRate = cfg.venue === 'oanda' ? 0.00005 : 0.0005;
    const netTp = cfg.netTakeProfit !== false;
    const tp = (a, feesPerQty = 0) => {
        if (!netTp) return dir === 'short' ? a * (1 - n(cfg.takeProfitPct) / 100) : a * (1 + n(cfg.takeProfitPct) / 100);
        return dir === 'short'
            ? (a * (1 - n(cfg.takeProfitPct) / 100) - feesPerQty) / (1 + feeRate)
            : (a * (1 + n(cfg.takeProfitPct) / 100) + feesPerQty) / (1 - feeRate);
    };
    const sl = (a) => (n(cfg.stopLossPct) > 0 ? (dir === 'short' ? a * (1 + n(cfg.stopLossPct) / 100) : a * (1 - n(cfg.stopLossPct) / 100)) : 0);
    const totalCapital = baseSize + plan.reduce((s, x) => s + x.size, 0);
    const lev = cfg.venue === 'oanda' ? 1 : Math.max(1, n(cfg.leverage) || 1);
    const estimatedFees = totalCapital * feeRate * 2;
    return {
        dir, price: p, baseQty, plan, totalCapital, totalQty: qty, avgAll,
        tpAll: tp(avgAll, qty > 0 ? (totalCapital * feeRate) / qty : 0), slAll: sl(avgAll),
        tpBase: tp(p, baseQty > 0 ? (baseSize * feeRate) / baseQty : 0), slBase: sl(p),
        marginRequired: totalCapital / lev + estimatedFees, estimatedFees, netTp,
        liquidationEstimate: lev > 1 && avgAll > 0 ? (dir === 'long' ? avgAll * (1 - 0.9 / lev) : avgAll * (1 + 0.9 / lev)) : 0, // SYS-34: demo stop-out at 90% of margin
        maxLoss: n(cfg.stopLossPct) > 0 && qty > 0 ? (dir === 'long' ? (sl(avgAll) - avgAll) : (avgAll - sl(avgAll))) * qty - estimatedFees : null,
        unboundedLoss: !(n(cfg.stopLossPct) > 0),
        estimatedFundingPerDay: totalCapital * 0.0003, estimatedSpreadSlippage: totalCapital * 0.0002,
        priceBasis: cfg.venue === 'oanda' ? 'executable bid/ask (preview estimate)' : 'last price (preview estimate; accounting uses actual fills)',
        leverageX: baseSize > 0 ? totalCapital / baseSize : 1,
    };
}
function gridLevelsCalc(cfg) {
    const lower = n(cfg.lowerPrice); const upper = n(cfg.upperPrice); const count = Math.max(2, Math.min(200, Math.round(n(cfg.gridCount))));
    if (!(lower > 0) || !(upper > lower)) return [];
    const out = [];
    if (cfg.gridMode === 'geometric') {
        const ratio = (upper / lower) ** (1 / (count - 1));
        for (let i = 0; i < count; i += 1) out.push(lower * (ratio ** i));
        out[count - 1] = upper;
    } else {
        const step = (upper - lower) / (count - 1);
        for (let i = 0; i < count; i += 1) out.push(lower + i * step);
        out[count - 1] = upper;
    }
    return out;
}
function gridPreviewCalc(cfg, price) {
    const levels = gridLevelsCalc(cfg); const count = levels.length; const px = n(price) || (n(cfg.lowerPrice) + n(cfg.upperPrice)) / 2;
    const perLevelQuote = count ? n(cfg.investmentAmount) / count : 0; const short = cfg.direction === 'short';
    const rows = levels.map((p, i) => ({ i, price: p, qty: p > 0 ? perLevelQuote / p : 0, side: (short ? p > px : p < px) ? (short ? 'sell' : 'buy') : '' }));
    let profit = 0; let cycles = 0;
    const feeRate = cfg.venue === 'oanda' ? 0.00005 : 0.0005;
    for (let i = 0; i < count - 1; i += 1) { const gross = (levels[i + 1] - levels[i]) * (perLevelQuote / levels[i]); profit += gross - perLevelQuote * feeRate * 2; cycles += 1; }
    const lev = Math.max(1, n(cfg.leverage) || 1);
    return {
        levels: rows, count, spacing: count > 1 ? (levels[count - 1] - levels[0]) / (count - 1) : 0,
        ratioPct: count > 1 ? (((levels[count - 1] / levels[0]) ** (1 / (count - 1))) - 1) * 100 : 0,
        stepPct: count > 1 && levels[0] > 0 ? ((levels[count - 1] - levels[0]) / levels[0] / (count - 1)) * 100 : 0,
        perLevelQuote, profitPerCycle: cycles ? profit / cycles : 0,
        profitPct: cycles && perLevelQuote > 0 ? ((profit / cycles) / perLevelQuote) * 100 : 0,
        initialOrders: rows.filter((r) => r.side).length, totalCapital: n(cfg.investmentAmount), margin: n(cfg.investmentAmount) / lev,
        inRange: px > levels[0] && px < levels[count - 1], price: px, avgQty: count ? perLevelQuote / ((levels[0] + levels[count - 1]) / 2) : 0,
        qtyMin: rows.length ? Math.min(...rows.map((r) => r.qty)) : 0, qtyMax: rows.length ? Math.max(...rows.map((r) => r.qty)) : 0,
    };
}

// ── tiny SVG chart: recent closes + grid levels ──────────────────────────────
function GridSpark({ candles, levels, price, mode }) {
    if (!candles || candles.length < 2) return <div className="dg-chart-empty"><i className="fa-solid fa-chart-line" /> Fetch a live-priced symbol to draw the price overlay.</div>;
    const W = 600; const H = 190; const padX = 8; const padY = 12;
    const vals = candles.map((c) => c.c); const all = [...vals, ...levels.map((l) => l.price), price].filter((v) => v > 0);
    const lo = Math.min(...all); const hi = Math.max(...all); const span = hi - lo || 1;
    const y = (v) => padY + ((hi - v) / span) * (H - padY * 2);
    const x = (i) => padX + (i / (candles.length - 1)) * (W - padX * 2);
    const d = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(c.c).toFixed(1)}`).join(' ');
    return (
        <svg className="dg-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Recent price with grid levels overlaid">
            {levels.map((l) => (
                <line key={l.i} x1={padX} x2={W - padX} y1={y(l.price)} y2={y(l.price)} stroke={l.side === 'buy' ? 'rgba(55,203,149,.72)' : l.side === 'sell' ? 'rgba(241,89,89,.72)' : 'rgba(122,122,133,.45)'} strokeWidth={l.side ? 1.1 : 0.8} strokeDasharray={l.side ? '' : '3 4'} />
            ))}
            {price > 0 && <line x1={padX} x2={W - padX} y1={y(price)} y2={y(price)} stroke="#faaf31" strokeWidth="1.2" strokeDasharray="4 3" />}
            <path d={d} fill="none" stroke="#3ea6ff" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
            <text x={W - padX - 2} y={13} textAnchor="end" fontSize="10" fill="#faaf31">price {fmtPx(price)}</text>
            <text x={padX + 2} y={H - 4} fontSize="9.5" fill="#a2a2aa">{mode === 'geometric' ? 'equal % grid' : 'equal $ grid'} · green = buy, red = sell</text>
        </svg>
    );
}

// ── DCA deploy modal ─────────────────────────────────────────────────────────
function DcaDeployModal({ onClose, onDeployed, connections }) {
    const [f, setF] = useState({ name: '', symbol: 'BTCUSDT', venue: 'binance', direction: 'long', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5, maxSafetyOrders: 5, priceDeviationPct: 1.5, priceDeviationScale: 1.2, takeProfitPct: 1.5, stopLossPct: 0, cooldownAfterCloseMinutes: 15, leverage: 1, netTakeProfit: true, allowUnderfunded: false });
    const [price, setPrice] = useState(0); const [priceLoading, setPriceLoading] = useState(false);
    const [priceAt, setPriceAt] = useState(0); const [priceManual, setPriceManual] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [busy, setBusy] = useState(false); const [error, setError] = useState('');
    const priceTouchedRef = useRef(false); const lastSymRef = useRef('');
    const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
    // DCA-25: venue-correct live preview price (OANDA via market tickers),
    // refreshed every 10s; manual edits are marked and stop auto-refresh.
    useEffect(() => {
        let alive = true;
        const sym = String(f.symbol || '').trim().toUpperCase();
        if (lastSymRef.current !== `${f.venue}:${sym}`) { lastSymRef.current = `${f.venue}:${sym}`; priceTouchedRef.current = false; setPriceManual(false); setPrice(0); setPriceAt(0); }
        if (!sym || !symbolValidForVenue(sym, f.venue)) { setPrice(0); return undefined; }
        const load = async () => {
            setPriceLoading(true);
            try {
                let p = 0;
                if (f.venue === 'oanda') {
                    const tk = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(sym)}`);
                    p = n(tk?.tickers?.[0]?.price);
                } else {
                    p = await fetchTickerPrice(sym);
                }
                if (alive && p > 0 && !priceTouchedRef.current) { setPrice(p); setPriceAt(Date.now()); }
            } catch { /* keep last price; staleness guard handles it */ }
            if (alive) setPriceLoading(false);
        };
        load();
        const id = setInterval(load, 10000);
        const tickId = setInterval(() => setNowMs(Date.now()), 5000);
        return () => { alive = false; clearInterval(id); clearInterval(tickId); };
    }, [f.symbol, f.venue]);
    const prev = useMemo(() => dcaPreview(f, price), [f, price]);
    const capitalMultiple = f.baseOrderSize > 0 ? prev.totalCapital / n(f.baseOrderSize) : 0;
    // Both markets use Scanr Demo when the venue's live account is not connected.
    const liveConnected = f.venue === 'oanda' ? !!connections?.oanda : !!connections?.binance;
    const useDemo = !liveConnected && !!connections?.demo;
    const venueConnected = liveConnected || !!connections?.demo;
    const currency = currencyForVenue(f.venue);
    const stale = priceIsStale(priceAt, nowMs, priceManual);
    const validationErrors = validateDcaConfig(f);
    const symbolOk = symbolValidForVenue(f.symbol, f.venue);
    const deployBlocked = busy || !venueConnected || !symbolOk || Object.keys(validationErrors).length > 0 || !(price > 0) || stale;
    async function deploy() {
        if (busy) return;
        if (!symbolOk) { setError(f.venue === 'oanda' ? 'OANDA symbols look like EUR_USD (USD-quoted).' : 'Choose a valid Binance symbol like BTCUSDT.'); return; }
        const errs = validateDcaConfig(f);
        if (Object.keys(errs).length) { setError(Object.values(errs)[0]); return; }
        if (!(price > 0) || stale) { setError('Preview price is stale or unavailable — wait for a live price before deploying.'); return; }
        setBusy(true); setError('');
        try {
            const payload = {
                ...f, symbol: String(f.symbol || '').trim().toUpperCase(), venue: f.venue,
                baseOrderSize: n(f.baseOrderSize), safetyOrderSize: n(f.safetyOrderSize), safetyOrderSizeScale: n(f.safetyOrderSizeScale),
                maxSafetyOrders: Math.round(n(f.maxSafetyOrders)), priceDeviationPct: n(f.priceDeviationPct), priceDeviationScale: n(f.priceDeviationScale),
                takeProfitPct: n(f.takeProfitPct), stopLossPct: n(f.stopLossPct), cooldownAfterCloseMinutes: Math.round(n(f.cooldownAfterCloseMinutes)),
                leverage: f.venue === 'oanda' ? 1 : Math.round(n(f.leverage) || 1), maxActiveDeals: 1,
                netTakeProfit: f.netTakeProfit !== false, allowUnderfunded: f.allowUnderfunded === true,
                exchangeAccount: useDemo ? 'demo:paper' : (f.venue === 'oanda' ? 'oanda:live' : 'binance:mainnet'),
            };
            const res = await api.post('/api/dca', payload);
            // DCA-25/30: message from the actual response outcome/account.
            onDeployed(deployOutcomeMessage(res, payload.exchangeAccount));
        } catch (e) {
            const savedBot = e?.data?.bot;
            setError(savedBot
                ? `${e.message || 'Could not deploy the DCA bot.'} The bot was saved in error state — close this dialog to inspect or retry it.`
                : (e.message || 'Could not deploy the DCA bot.'));
            if (savedBot) onDeployed('', { keepOpen: true });
        } finally { setBusy(false); }
    }
    return (
        <div className="bots-modal-bg dg-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
            <div className="bots-modal dg-modal" role="dialog" aria-modal="true" aria-label="Deploy DCA Bot">
                <div className="bots-modal-head">
                    <div className="bots-modal-icon"><i className="fa-solid fa-arrow-trend-down" /></div>
                    <div><span className="bots-modal-eyebrow">Dedicated engine · Pro</span><h3>Deploy DCA Bot</h3></div>
                    <button type="button" className="bots-modal-close" aria-label="Close" onClick={onClose} disabled={busy}><i className="fa-solid fa-xmark" /></button>
                </div>
                <div className="bots-modal-body dg-modal-body">
                    <div className="dg-form-grid">
                        <label className="dg-field"><span>Bot name</span><input value={f.name} onChange={set('name')} placeholder={`${String(f.symbol || '').toUpperCase()} DCA`} /></label>
                        <label className="dg-field"><span>Symbol</span><input value={f.symbol} onChange={(e) => setF((p) => ({ ...p, symbol: String(e.target.value || '').toUpperCase() }))} placeholder="BTCUSDT" list="dg-symbols" /></label>
                        <label className="dg-field"><span>Venue</span><select value={f.venue} onChange={(e) => { const venue = e.target.value; setF((p) => ({ ...p, venue, symbol: symbolValidForVenue(p.symbol, venue) ? p.symbol : (venue === 'oanda' ? 'EUR_USD' : 'BTCUSDT') })); }}><option value="binance">Binance Futures</option><option value="oanda">OANDA (forex)</option></select></label>
                        <label className="dg-field"><span>Direction</span>
                            <div className="dg-toggle-row">
                                <button type="button" className={`dg-toggle${f.direction === 'long' ? ' on long' : ''}`} onClick={() => setF((p) => ({ ...p, direction: 'long' }))}>Long</button>
                                <button type="button" className={`dg-toggle${f.direction === 'short' ? ' on short' : ''}`} onClick={() => setF((p) => ({ ...p, direction: 'short' }))}>Short</button>
                            </div>
                        </label>
                    </div>
                    {useDemo && (
                        <div className="dg-demo-account"><i className="fa-solid fa-flask" /><span>No live {f.venue === 'oanda' ? 'OANDA' : 'Binance'} account is connected — this DCA bot will paper trade on your <strong>Scanr Demo</strong> account at live {f.venue === 'oanda' ? 'forex' : 'market'} prices. No real funds are used.</span></div>
                    )}
                    {!venueConnected && (
                        <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No {f.venue === 'oanda' ? 'OANDA' : 'Binance'} account or Scanr Demo account is connected. Connect one in Settings → Integrations before deploying; the preview below still works.</span></div>
                    )}
                    <div className="dg-subhead"><span>Base order</span></div>
                    <div className="dg-form-grid dg-grid-3">
                        <label className="dg-field"><span>Base order size ({currency})</span><input type="number" min="1" step="any" value={f.baseOrderSize} onChange={set('baseOrderSize')} /></label>
                        {f.venue === 'oanda'
                            ? <div className="dg-field dg-static"><span>Leverage</span><strong>OANDA account leverage <small>(set at broker)</small></strong></div>
                            : <label className="dg-field"><span>Leverage</span><input type="number" min="1" max="125" step="1" value={f.leverage} onChange={set('leverage')} /></label>}
                        <label className="dg-field"><span>Preview price {priceLoading ? '…' : priceManual ? '(manual)' : stale && price > 0 ? '(stale)' : '(live)'}</span><input type="number" min="0" step="any" value={price || ''} placeholder="live price" onChange={(e) => { priceTouchedRef.current = true; setPriceManual(true); setPrice(n(e.target.value)); }} /></label>
                    </div>
                    <div className="dg-subhead"><span>Safety orders</span><em>each fills at a wider gap and a larger size</em></div>
                    <div className="dg-form-grid dg-grid-3">
                        <label className="dg-field"><span>Max safety orders</span><input type="number" min="0" max="20" step="1" value={f.maxSafetyOrders} onChange={set('maxSafetyOrders')} /></label>
                        <label className="dg-field"><span>First safety size ({currency})</span><input type="number" min="0" step="any" value={f.safetyOrderSize} onChange={set('safetyOrderSize')} /></label>
                        <label className="dg-field"><span>Size scale (× per level)</span><input type="number" min="1" max="20" step="0.1" value={f.safetyOrderSizeScale} onChange={set('safetyOrderSizeScale')} /></label>
                        <label className="dg-field"><span>Price deviation (%)</span><input type="number" min="0" max="90" step="0.1" value={f.priceDeviationPct} onChange={set('priceDeviationPct')} /></label>
                        <label className="dg-field"><span>Deviation scale (× per level)</span><input type="number" min="1" max="20" step="0.05" value={f.priceDeviationScale} onChange={set('priceDeviationScale')} /></label>
                        <label className="dg-field"><span>Cooldown after close (min)</span><input type="number" min="0" max="10080" step="1" value={f.cooldownAfterCloseMinutes} onChange={set('cooldownAfterCloseMinutes')} /></label>
                    </div>
                    <div className="dg-subhead"><span>Take profit &amp; risk</span></div>
                    <div className="dg-form-grid dg-grid-3">
                        <label className="dg-field"><span>Take profit (% from blended avg)</span><input type="number" min="0.1" step="0.1" value={f.takeProfitPct} onChange={set('takeProfitPct')} /></label>
                        <label className="dg-field"><span>Stop loss (% from blended avg, 0 = off)</span><input type="number" min="0" max="90" step="0.1" value={f.stopLossPct} onChange={set('stopLossPct')} /></label>
                        <div className="dg-field dg-static"><span>Max concurrent deals</span><strong>1 <small>(single-pair bot)</small></strong></div>
                        <label className="dg-field"><span>Net take-profit (after fees)</span><input type="checkbox" checked={f.netTakeProfit !== false} onChange={set('netTakeProfit')} /></label>
                        <label className="dg-field"><span>Allow underfunded ladder (override)</span><input type="checkbox" checked={f.allowUnderfunded === true} onChange={set('allowUnderfunded')} /></label>
                    </div>
                    {f.allowUnderfunded && <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>Override on: the bot may start even if your balance cannot fund the full ladder. Later safety orders can fail on margin.</span></div>}
                    {(priceManual || stale) && price > 0 && <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>{priceManual ? 'Preview price was edited manually — the bot still trades at live market price.' : 'Preview price is stale — deploy is disabled until a fresh live price arrives.'}</span></div>}
                    {/* live preview */}
                    <div className="dg-preview">
                        <div className="dg-preview-head">
                            <strong><i className="fa-solid fa-calculator" /> If every order fills</strong>
                            <span className="dg-chip warn">Capital needed {fmtUsd(prev.totalCapital)} ({capitalMultiple.toFixed(2)}× base)</span>
                        </div>
                        <div className="dg-preview-stats">
                            <div><span>Blended average entry</span><strong>{fmtPx(prev.avgAll)}</strong></div>
                            <div><span>Take profit target</span><strong className="up">{fmtPx(prev.tpAll)} ({pctSign(f.dir === 'short' ? -n(f.takeProfitPct) : n(f.takeProfitPct))})</strong></div>
                            <div><span>Stop loss {n(f.stopLossPct) > 0 ? `(−${fmtNum(f.stopLossPct, 1)}%)` : ''}</span><strong className={n(f.stopLossPct) > 0 ? 'down' : ''}>{n(f.stopLossPct) > 0 ? fmtPx(prev.slAll) : 'Off'}</strong></div>
                            <div><span>Max loss at stop (all fills, incl. est. fees)</span><strong className="down">{n(f.stopLossPct) > 0 ? fmtSignedUsd(prev.maxLoss) : 'UNBOUNDED'}</strong></div>
                            <div><span>Total quantity if all fill</span><strong>{fmtNum(prev.totalQty, 6)}</strong></div>
                            <div><span>TP at base price only ({prev.netTp ? 'net' : 'gross'})</span><strong>{fmtPx(prev.tpBase)}</strong></div>
                            <div><span>Margin required (incl. est. fees)</span><strong>{fmtUsd(prev.marginRequired)}</strong></div>
                            <div><span>Estimated round-trip fees</span><strong>{fmtUsd(prev.estimatedFees)}</strong></div>
                            <div><span>Liquidation estimate (all fills)</span><strong>{prev.liquidationEstimate > 0 ? fmtPx(prev.liquidationEstimate) : '—'}</strong></div>
                            <div><span>Est. funding / day · spread+slippage</span><strong>{fmtUsd(prev.estimatedFundingPerDay)} · {fmtUsd(prev.estimatedSpreadSlippage)}</strong></div>
                        </div>
                        <div className="dg-plan-wrap">
                            <table className="dg-plan-table">
                                <thead><tr><th>Order</th><th>Trigger price</th><th>Gap from previous</th><th>Size ({currency})</th><th>Est. qty</th><th>Cumulative capital</th></tr></thead>
                                <tbody>
                                    <tr><td>Base (market)</td><td>{fmtPx(prev.price)}</td><td>—</td><td>{fmtUsd(f.baseOrderSize)}</td><td>{fmtNum(prev.baseQty, 6)}</td><td>{fmtUsd(f.baseOrderSize)}</td></tr>
                                    {prev.plan.map((s, idx) => {
                                        const prevPrice = idx === 0 ? prev.price : prev.plan[idx - 1].triggerPrice;
                                        const cum = n(f.baseOrderSize) + prev.plan.slice(0, idx + 1).reduce((a, x) => a + x.size, 0);
                                        return (
                                            <tr key={s.level}>
                                                <td>Safety {s.level}</td><td>{fmtPx(s.triggerPrice)}</td>
                                                <td className={f.direction === 'short' ? 'down' : 'up'}>{f.direction === 'short' ? '+' : '−'}{fmtNum(Math.abs((s.triggerPrice / prevPrice - 1) * 100), 2)}%</td>
                                                <td>{fmtUsd(s.size)}</td><td>{fmtNum(s.qty, 6)}</td><td>{fmtUsd(cum)}</td>
                                            </tr>
                                        );
                                    })}
                                    {!prev.plan.length && <tr><td colSpan={6} className="dg-empty-row">No safety orders — the bot will only open the base order and wait for take-profit / stop-loss.</td></tr>}
                                </tbody>
                            </table>
                        </div>
                        {prev.unboundedLoss && <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No stop loss: worst-case loss is <strong>UNBOUNDED</strong> (liquidation only). The full ladder margin can be lost.</span></div>}
                        <p className="dg-preview-note"><i className="fa-solid fa-circle-info" /> Price basis: {prev.priceBasis}. One safety order rests at a time; if price gaps through several levels, the engine catches up the crossed levels in order at market on the next poll, so the average moves as previewed (fill prices may differ). Take-profit is {prev.netTp ? 'net of known entry fees plus estimated exit fee' : 'gross (before fees)'}. Margin/fees/liquidation are estimates.</p>
                    </div>
                    {error && <div className="bots-modal-error dg-error">{error}</div>}
                </div>
                <div className="bots-modal-foot">
                    <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
                    <button type="button" className="bots-btn primary dg-deploy-btn" onClick={deploy} disabled={deployBlocked}>
                        <i className={`fa-solid ${busy ? 'fa-circle-notch fa-spin' : 'fa-bolt'}`} /> {busy ? 'Deploying…' : 'Deploy DCA Bot'}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Grid deploy modal ────────────────────────────────────────────────────────
// Used for OANDA forex grids (forexMode) and for legacy Binance Futures grids.
function GridDeployModal({ onClose, onDeployed, connections, forexMode = false }) {
    const [f, setF] = useState(() => (forexMode
        ? { name: '', symbol: 'EUR_USD', venue: 'oanda', direction: 'long', lowerPrice: '', upperPrice: '', gridCount: 20, investmentAmount: 500, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, takeProfitPrice: '', stopLossEnabled: false, stopLossPrice: '', autoCloseEnabled: false, autoCloseHours: 24 }
        : { name: '', symbol: 'BTCUSDT', venue: 'binance', direction: 'long', lowerPrice: '', upperPrice: '', gridCount: 20, investmentAmount: 500, gridMode: 'arithmetic', leverage: 1, trailingUp: false, trailingDown: false, takeProfitEnabled: false, takeProfitPrice: '', stopLossEnabled: false, stopLossPrice: '', autoCloseEnabled: false, autoCloseHours: 24 }));
    const [price, setPrice] = useState(0); const [candles, setCandles] = useState([]); const [suggestBusy, setSuggestBusy] = useState(false); const [suggestNote, setSuggestNote] = useState('');
    const [busy, setBusy] = useState(false); const [error, setError] = useState('');
    const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
    const isForexVenue = f.venue === 'oanda';
    function changeVenue(venue) {
        setPrice(0); setCandles([]); setSuggestNote(''); setError('');
        setF((p) => ({ ...p, venue, symbol: venue === 'oanda' ? 'EUR_USD' : 'BTCUSDT', lowerPrice: '', upperPrice: '' }));
    }
    function changeSymbol(value) {
        const sym = String(value || '').toUpperCase();
        setSuggestNote(''); setPrice(0); setCandles([]);
        setF((p) => ({ ...p, symbol: sym, lowerPrice: '', upperPrice: '' }));
    }
    useEffect(() => {
        let alive = true;
        const sym = String(f.symbol || '').trim().toUpperCase();
        if (!sym) { setPrice(0); setCandles([]); return undefined; }
        if (f.venue === 'oanda') {
            if (!symbolValidForVenue(sym, 'oanda')) { setPrice(0); setCandles([]); return undefined; }
            (async () => {
                try {
                    const [tk, cd] = await Promise.all([
                        api.get(`/api/market/tickers?symbols=${encodeURIComponent(sym)}`),
                        api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(sym)}&timeframe=1h&limit=120`),
                    ]);
                    if (!alive) return;
                    setPrice(n(tk?.tickers?.[0]?.price));
                    setCandles((cd?.candles || []).map((c) => { const tt = Number(c.time); return { t: tt > 1e11 ? tt : tt * 1000, o: Number(c.open), h: Number(c.high), l: Number(c.low), c: Number(c.close) }; }).filter((c) => c.c > 0));
                } catch (_) { if (alive) { setPrice(0); setCandles([]); } }
            })();
            return () => { alive = false; };
        }
        if (f.venue !== 'binance' || !symbolValidForVenue(sym, 'binance')) { setPrice(0); setCandles([]); return undefined; }
        (async () => {
            const [p, k] = await Promise.all([fetchTickerPrice(sym), fetchRecentKlines(sym)]);
            if (!alive) return;
            setPrice(p > 0 ? p : 0);
            setCandles(k || []);
        })();
        return () => { alive = false; };
    }, [f.symbol, f.venue]);
    // sensible default range around the live price the first time a price arrives
    useEffect(() => {
        if (!(price > 0) || n(f.lowerPrice) > 0 || n(f.upperPrice) > 0) return;
        const step = isForexVenue ? 6 : 8;
        setF((p) => ({ ...p, lowerPrice: Number((price * (1 - (isForexVenue ? 0.05 : 0.07))).toPrecision(step)), upperPrice: Number((price * (1 + (isForexVenue ? 0.05 : 0.07))).toPrecision(step)) }));
    }, [price]); // eslint-disable-line react-hooks/exhaustive-deps
    const prev = useMemo(() => gridPreviewCalc(f, price), [f, price]);
    const liveConnected = isForexVenue ? !!connections?.oanda : !!connections?.binance;
    const useDemo = !liveConnected && !!connections?.demo;
    const venueConnected = liveConnected || useDemo;
    const symbolOk = symbolValidForVenue(f.symbol, f.venue);
    const venueLabel = useDemo ? 'Scanr Demo (paper)' : isForexVenue ? 'OANDA Live' : 'Binance Futures';
    async function suggestRange() {
        if (suggestBusy) return;
        setSuggestBusy(true); setSuggestNote(''); setError('');
        try {
            const sym = String(f.symbol || '').trim().toUpperCase();
            if (isForexVenue) {
                if (!symbolValidForVenue(sym, 'oanda')) throw new Error('Enter a supported USD-quoted forex pair like EUR_USD, GBP_USD or XAU_USD.');
                const cd = await api.get(`/api/market/candles?assetClass=forex&symbol=${encodeURIComponent(sym)}&timeframe=1d&limit=35`);
                const rows = cd?.candles || [];
                if (!rows.length) throw new Error(`No candles returned for ${sym}.`);
                let low = Infinity; let high = -Infinity;
                for (const r of rows) { low = Math.min(low, Number(r.low)); high = Math.max(high, Number(r.high)); }
                if (!(low > 0) || !(high > low)) throw new Error(`No usable candles returned for ${sym}.`);
                const pad = (high - low) * 0.04;
                setF((p) => ({ ...p, lowerPrice: Number(Math.max(1e-9, low - pad).toPrecision(8)), upperPrice: Number((high + pad).toPrecision(8)) }));
                setSuggestNote(`30-day low ${fmtPx(low)} · high ${fmtPx(high)} — padded range applied.`);
            } else {
                const res = await api.post('/api/grid/suggest-range', { symbol: sym, days: 30 });
                setF((p) => ({ ...p, lowerPrice: res.lowerPrice, upperPrice: res.upperPrice }));
                setSuggestNote(`30-day low ${fmtPx(res.low)} · high ${fmtPx(res.high)} — padded range applied.`);
            }
        } catch (e) { setError(e.message || 'Could not fetch the 30-day range.'); } finally { setSuggestBusy(false); }
    }
    async function deploy() {
        if (busy) return;
        if (!venueConnected) { setError(`Connect ${isForexVenue ? 'OANDA' : 'Binance'} or create a Scanr Demo account before deploying.`); return; }
        if (!symbolOk) { setError(isForexVenue ? 'Choose a supported USD-quoted OANDA pair like EUR_USD, GBP_USD or XAU_USD.' : 'Choose a Binance USDT/USDC symbol like BTCUSDT.'); return; }
        setBusy(true); setError('');
        let intentFp = '';
        try {
            const payload = {
                ...f, symbol: String(f.symbol || '').trim().toUpperCase(), venue: f.venue,
                direction: f.direction === 'short' ? 'short' : 'long',
                lowerPrice: n(f.lowerPrice), upperPrice: n(f.upperPrice), gridCount: Math.round(n(f.gridCount)),
                investmentAmount: n(f.investmentAmount), leverage: Math.round(n(f.leverage) || 1),
                trailingUp: !!f.trailingUp, trailingDown: !!f.trailingDown,
                takeProfitEnabled: !!f.takeProfitEnabled, takeProfitPrice: f.takeProfitEnabled ? n(f.takeProfitPrice) : 0,
                stopLossEnabled: !!f.stopLossEnabled, stopLossPrice: f.stopLossEnabled ? n(f.stopLossPrice) : 0,
                autoCloseEnabled: !!f.autoCloseEnabled, autoCloseHours: n(f.autoCloseHours) || 24,
                exchangeAccount: useDemo ? 'demo:paper' : (isForexVenue ? 'oanda:live' : 'binance:mainnet'),
            };
            intentFp = intentFingerprint(payload);
            payload.idempotencyKey = getOrCreateIntentKey('grid-create', intentFp);
            const res = await api.post('/api/grid', payload);
            clearIntentKey('grid-create', intentFp);
            onDeployed(useDemo ? 'Grid bot deployed on Scanr Demo (paper) — ladder orders placed.' : (isForexVenue ? 'OANDA grid bot deployed — ladder orders placed.' : 'Grid bot deployed — ladder orders placed.'), res?.bot?._id ? String(res.bot._id) : '');
        } catch (e) { if (intentFp && !isUnknownOutcome(e)) clearIntentKey('grid-create', intentFp); setError(e.message || 'Could not deploy the grid bot.'); } finally { setBusy(false); }
    }
    const rangeInvalid = !(n(f.lowerPrice) > 0) || !(n(f.upperPrice) > n(f.lowerPrice));
    const outOfRange = !rangeInvalid && price > 0 && !prev.inRange;
    return (
        <div className="bots-modal-bg dg-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
            <div className="bots-modal dg-modal dg-modal-wide" role="dialog" aria-modal="true" aria-label="Deploy Grid Bot" data-venue={f.venue}>
                <div className="bots-modal-head">
                    <div className="bots-modal-icon"><i className="fa-solid fa-border-all" /></div>
                    <div><span className="bots-modal-eyebrow">Dedicated engine · Pro · {venueLabel}</span><h3>{isForexVenue ? 'Deploy Forex Grid Bot' : 'Deploy Grid Bot'}</h3></div>
                    <button type="button" className="bots-modal-close" aria-label="Close" onClick={onClose} disabled={busy}><i className="fa-solid fa-xmark" /></button>
                </div>
                <div className="bots-modal-body dg-modal-body">
                    <div className="dg-form-grid">
                        <label className="dg-field"><span>Bot name</span><input value={f.name} onChange={set('name')} placeholder={`${String(f.symbol || '').toUpperCase()} Grid`} /></label>
                        <label className="dg-field"><span>Symbol</span><input value={f.symbol} onChange={(e) => changeSymbol(e.target.value)} placeholder={isForexVenue ? 'EUR_USD' : 'BTCUSDT'} list="dg-symbols" /></label>
                        <label className="dg-field"><span>Venue</span><select value={f.venue} onChange={(e) => changeVenue(e.target.value)}><option value="binance">Binance Futures</option><option value="oanda">OANDA (forex)</option></select></label>
                        <label className="dg-field"><span>Grid direction</span>
                            <select value={f.direction} onChange={set('direction')}>
                                <option value="long">Long — buy the dips, sell the bounce (formerly Neutral)</option>
                                <option value="short">Short — sell the rallies, buy back lower</option>
                            </select>
                        </label>
                    </div>
                    {!venueConnected && (
                        <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>No {isForexVenue ? 'OANDA' : 'Binance'} account or Scanr Demo account is connected. Connect one in Settings → Integrations before deploying; the preview below still works.</span></div>
                    )}
                    {useDemo && (
                        <div className="dg-demo-account"><i className="fa-solid fa-flask" /><span>No live {isForexVenue ? 'OANDA' : 'Binance'} account is connected — this grid will paper trade on your <strong>Scanr Demo</strong> account. No real funds are used.{isForexVenue ? ' Demo forex marks are Yahoo-derived, not OANDA pricing.' : ''}</span></div>
                    )}
                    {!symbolOk && (
                        <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>{isForexVenue ? 'Choose a supported USD-quoted OANDA pair like EUR_USD, GBP_USD or XAU_USD.' : 'Choose a Binance USDT/USDC symbol like BTCUSDT.'}</span></div>
                    )}
                    {isForexVenue && liveConnected && (
                        <div className="dg-demo-account"><i className="fa-solid fa-circle-info" /><span>Runs on your <strong>OANDA Live</strong> account in USD. Orders are placed in base-currency units (for example EUR for EUR_USD, ounces for XAU_USD). USD-quoted pairs only.</span></div>
                    )}
                    <div className="dg-subhead"><span>Price range</span><em>current price must sit inside the range</em></div>
                    <div className="dg-form-grid dg-grid-3">
                        <label className="dg-field"><span>Lower price</span><input type="number" min="0" step="any" value={f.lowerPrice} onChange={set('lowerPrice')} /></label>
                        <label className="dg-field"><span>Upper price</span><input type="number" min="0" step="any" value={f.upperPrice} onChange={set('upperPrice')} /></label>
                        <div className="dg-field dg-static">
                            <span>30-day range suggestion</span>
                            <button type="button" className="bots-btn dg-suggest-btn" onClick={suggestRange} disabled={suggestBusy || !symbolOk}>
                                <i className={`fa-solid ${suggestBusy ? 'fa-circle-notch fa-spin' : 'fa-wand-magic-sparkles'}`} /> {suggestBusy ? 'Fetching…' : 'Fetch 30-day range'}
                            </button>
                        </div>
                    </div>
                    {suggestNote && <div className="dg-inline-note"><i className="fa-solid fa-check" /> {suggestNote}</div>}
                    <div className="dg-subhead"><span>Grid &amp; capital</span></div>
                    <div className="dg-form-grid dg-grid-3">
                        <label className="dg-field"><span>Grid levels (2–200)</span><input type="number" min="2" max="200" step="1" value={f.gridCount} onChange={set('gridCount')} /></label>
                        <label className="dg-field"><span>Investment amount ({isForexVenue ? 'USD' : 'USDT'})</span><input type="number" min="1" step="any" value={f.investmentAmount} onChange={set('investmentAmount')} /></label>
                        {isForexVenue ? (
                            <div className="dg-field dg-static"><span>Leverage</span><strong>OANDA account leverage <small>(set at broker)</small></strong></div>
                        ) : (
                            <label className="dg-field"><span>Leverage (futures)</span><input type="number" min="1" max="125" step="1" value={f.leverage} onChange={set('leverage')} /></label>
                        )}
                        <label className="dg-field"><span>Grid mode</span>
                            <div className="dg-toggle-row">
                                <button type="button" className={`dg-toggle${f.gridMode === 'arithmetic' ? ' on' : ''}`} onClick={() => setF((p) => ({ ...p, gridMode: 'arithmetic' }))}>Arithmetic ($)</button>
                                <button type="button" className={`dg-toggle${f.gridMode === 'geometric' ? ' on' : ''}`} onClick={() => setF((p) => ({ ...p, gridMode: 'geometric' }))}>Geometric (%)</button>
                            </div>
                        </label>
                        <label className="dg-field dg-check"><input type="checkbox" checked={f.trailingUp} onChange={set('trailingUp')} /><span>Trail up when price breaks above the upper bound</span></label>
                        <label className="dg-field dg-check"><input type="checkbox" checked={f.trailingDown} onChange={set('trailingDown')} /><span>Trail down when price breaks below the lower bound</span></label>
                        <label className="dg-field dg-check"><input type="checkbox" checked={f.takeProfitEnabled} onChange={set('takeProfitEnabled')} /><span>Take profit</span></label>
                        <label className="dg-field"><span>Take-profit price</span><input type="number" min="0" step="any" value={f.takeProfitPrice} onChange={set('takeProfitPrice')} disabled={!f.takeProfitEnabled} /></label>
                        <label className="dg-field dg-check"><input type="checkbox" checked={f.stopLossEnabled} onChange={set('stopLossEnabled')} /><span>Stop loss</span></label>
                        <label className="dg-field"><span>Stop-loss price</span><input type="number" min="0" step="any" value={f.stopLossPrice} onChange={set('stopLossPrice')} disabled={!f.stopLossEnabled} /></label>
                        <label className="dg-field dg-check"><input type="checkbox" checked={f.autoCloseEnabled} onChange={set('autoCloseEnabled')} /><span>Auto-close</span></label>
                        <label className="dg-field"><span>Auto-close after (hours)</span><input type="number" min="1" step="1" value={f.autoCloseHours} onChange={set('autoCloseHours')} disabled={!f.autoCloseEnabled} /></label>
                    </div>
                    {outOfRange && <div className="bots-modal-warn"><i className="fa-solid fa-triangle-exclamation" /><span>Current price {fmtPx(price)} is outside {fmtPx(f.lowerPrice)}–{fmtPx(f.upperPrice)}. Widen the range (or use the 30-day suggestion) before deploying.</span></div>}
                    <div className="dg-preview dg-preview-grid">
                        <div className="dg-preview-head">
                            <strong><i className="fa-solid fa-chart-line" /> Grid preview {price > 0 ? <small>· live {fmtPx(price)}</small> : <small>· waiting for live price…</small>}</strong>
                            <span className={`dg-chip${outOfRange ? ' warn' : ''}`}>{rangeInvalid ? 'Range needed' : `${prev.count} levels · ${prev.initialOrders} initial ${f.direction === 'short' ? 'sell' : 'buy'} orders`}</span>
                        </div>
                        <div className="dg-grid-layout">
                            <div className="dg-grid-visual">
                                <GridSpark candles={candles} levels={prev.levels} price={price} mode={f.gridMode} />
                                <div className="dg-preview-stats dg-grid-stats">
                                    <div><span>{f.gridMode === 'geometric' ? 'Step (% per level)' : isForexVenue ? 'Spacing (price per level)' : 'Spacing ($ per level)'}</span><strong>{f.gridMode === 'geometric' ? `${fmtNum(prev.ratioPct, 3)}%` : fmtPx(prev.spacing)}</strong></div>
                                    <div><span>Net profit / completed cycle (avg, after est. fees)</span><strong className="up">{fmtUsd(prev.profitPerCycle)} ({fmtNum(prev.profitPct, 2)}% of level)</strong></div>
                                    <div><span>Capital allocated</span><strong>{fmtUsd(prev.totalCapital)}</strong></div>
                                    {isForexVenue ? (
                                        <div><span>Order units per level</span><strong>{fmtNum(prev.qtyMin, 0)}–{fmtNum(prev.qtyMax, 0)} <small>base units</small></strong></div>
                                    ) : (
                                        <div><span>Margin needed at {Math.max(1, n(f.leverage) || 1)}×</span><strong>{fmtUsd(prev.margin)}</strong></div>
                                    )}
                                    <div><span>Per-level order value</span><strong>{fmtUsd(prev.perLevelQuote)}</strong></div>
                                    <div><span>Qty per level (range)</span><strong>{fmtNum(prev.qtyMin, 6)}–{fmtNum(prev.qtyMax, 6)}</strong></div>
                                </div>
                            </div>
                            <div className="dg-plan-wrap dg-levels-wrap">
                                <table className="dg-plan-table dg-levels-table">
                                    <thead><tr><th>#</th><th>Price</th><th>Side</th><th>Approx. qty</th></tr></thead>
                                    <tbody>
                                        {[...prev.levels].reverse().map((l) => (
                                            <tr key={l.i}><td>{l.i + 1}</td><td>{fmtPx(l.price)}</td><td className={l.side === 'buy' ? 'up' : l.side === 'sell' ? 'down' : 'muted'}>{l.side ? l.side.toUpperCase() : '—'}</td><td>{fmtNum(l.qty, isForexVenue ? 0 : 6)}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <p className="dg-preview-note"><i className="fa-solid fa-circle-info" /> Fresh grids place {f.direction === 'short' ? 'sell' : 'buy'} orders {f.direction === 'short' ? 'above' : 'below'} the market; every fill immediately places its paired {f.direction === 'short' ? 'buy' : 'sell'} one level {f.direction === 'short' ? 'below' : 'above'} at the next grid line. Visible capital is locked across the full ladder.</p>
                    </div>
                    {error && <div className="bots-modal-error dg-error">{error}</div>}
                </div>
                <div className="bots-modal-foot">
                    <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
                    <button type="button" className="bots-btn primary dg-deploy-btn" onClick={deploy} disabled={busy || !venueConnected || !symbolOk || rangeInvalid || !(n(f.investmentAmount) > 0) || outOfRange || !(price > 0)}>
                        <i className={`fa-solid ${busy ? 'fa-circle-notch fa-spin' : 'fa-bolt'}`} /> {busy ? 'Deploying…' : (isForexVenue ? 'Deploy Forex Grid Bot' : 'Deploy Grid Bot')}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Main section on the Bots page ────────────────────────────────────────────
export default function DcaGridBots({ openRequest, onConsumed, focusBot = null }) {
    const [dcaBots, setDcaBots] = useState([]);
    const [gridBots, setGridBots] = useState([]);
    const [gridLevels, setGridLevels] = useState({});
    const [gridFills, setGridFills] = useState({});
    const [dcaLogs, setDcaLogs] = useState([]);
    const [gridLogs, setGridLogs] = useState([]);
    const [prices, setPrices] = useState({});
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [connections, setConnections] = useState({ binance: false, oanda: false });
    const [modal, setModal] = useState(null); // 'dca' | 'grid'
    const [confirm, setConfirm] = useState(null);
    const [actionBusy, setActionBusy] = useState('');
    const [toast, setToast] = useState('');
    const aliveRef = useRef(true);
    const toastTimer = useRef(null);

    const showToast = useCallback((msg) => {
        setToast(msg); if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(''), 4200);
    }, []);

    const load = useCallback(async () => {
        try {
            const [dRes, gRes, dLogRes, gLogRes] = await Promise.allSettled([
                api.get('/api/dca'), api.get('/api/grid'), api.get('/api/dca/logs?limit=80'), api.get('/api/grid/logs?limit=80'),
            ]);
            if (!aliveRef.current) return;
            if (dRes.status === 'rejected' && gRes.status === 'rejected') throw new Error(dRes.reason?.message || 'Could not load DCA / Grid bots.');
            const dcaList = dRes.status === 'fulfilled' ? (dRes.value?.bots || []) : [];
            const gridList = gRes.status === 'fulfilled' ? (gRes.value?.bots || []) : [];
            setDcaBots(dcaList); setGridBots(gridList);
            setDcaLogs(dLogRes.status === 'fulfilled' ? (dLogRes.value?.logs || []) : []);
            setGridLogs(gLogRes.status === 'fulfilled' ? (gLogRes.value?.logs || []) : []);
            setLoadError('');
            // levels + fills for every grid bot
            const lv = {}; const fl = {};
            await Promise.all(gridList.map(async (b) => {
                const id = String(b._id);
                const [l, fz] = await Promise.allSettled([api.get(`/api/grid/${id}/levels`), api.get(`/api/grid/${id}/fills?limit=30`)]);
                if (l.status === 'fulfilled') lv[id] = l.value?.levels || [];
                if (fz.status === 'fulfilled') fl[id] = fz.value?.fills || [];
            }));
            if (!aliveRef.current) return;
            setGridLevels(lv); setGridFills(fl);
            // live mark prices for active symbols (public Binance ticker)
            const symbols = new Set();
            for (const b of dcaList) if (b.status !== 'stopped' || b.activeDeal) symbols.add(b.symbol);
            for (const b of gridList) if (b.status === 'running') symbols.add(b.symbol);
            const entries = await Promise.all([...symbols].map(async (s) => [s, await fetchTickerPrice(s)]));
            if (!aliveRef.current) return;
            setPrices((prev) => { const next = { ...prev }; for (const [s, p] of entries) if (p > 0) next[s] = p; return next; });
        } catch (e) {
            if (aliveRef.current) setLoadError(e.message || 'Could not load DCA / Grid bots.');
        } finally { if (aliveRef.current) setLoading(false); }
    }, []);

    useEffect(() => {
        aliveRef.current = true;
        load();
        api.get('/api/binance-store').then((d) => { if (aliveRef.current) setConnections((c) => ({ ...c, binance: !!d?.connected })); }).catch(() => {});
        api.get('/api/oanda-store').then((d) => { if (aliveRef.current) setConnections((c) => ({ ...c, oanda: !!d?.connected })); }).catch(() => {});
        api.get('/api/demo-store').then((d) => { if (aliveRef.current) setConnections((c) => ({ ...c, demo: !!d?.connected })); }).catch(() => {});
        const id = setInterval(load, 4500);
        return () => { aliveRef.current = false; clearInterval(id); if (toastTimer.current) clearTimeout(toastTimer.current); };
    }, [load]);

    useEffect(() => {
        if (!openRequest?.type) return;
        if (openRequest.type === 'dca' || openRequest.type === 'grid') setModal(openRequest.type);
        onConsumed?.();
    }, [openRequest, onConsumed]);

    // Opened from the Bots hub (/bots/dca/:id or /bots/grid/:id): bring that
    // bot's card into view once the list has loaded and highlight it.
    const focusDoneRef = useRef('');
    const focusTimerRef = useRef(null);
    const focusType = focusBot?.type || '';
    const focusId = focusBot?.id ? String(focusBot.id) : '';
    useEffect(() => {
        if (loading || !focusId || !focusType) return;
        const key = `${focusType}:${focusId}`;
        if (focusDoneRef.current === key) return;
        const attr = focusType === 'dca' ? 'data-dca-bot' : 'data-grid-bot';
        const safeId = focusId.replace(/["\\]/g, '');
        const el = document.querySelector(`[${attr}="${safeId}"]`);
        if (!el) return;
        focusDoneRef.current = key;
        // Not cleared on re-render: the page ticks every second while the
        // smooth scroll is still pending, and the timer must survive that.
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = setTimeout(() => {
            const node = document.querySelector(`[${attr}="${safeId}"]`) || el;
            try { node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch { node.scrollIntoView(); }
        }, 220);
    }, [focusType, focusId, loading, dcaBots, gridBots]);
    useEffect(() => () => clearTimeout(focusTimerRef.current), []);
    const isFocused = (type, id) => Boolean(focusType === type && focusId && focusId === String(id));

    function askConfirm(cfg) { setConfirm(cfg); }
    async function runConfirmed(override = null) {
        const c = override || confirm;
        if (!c || actionBusy) return;
        setActionBusy(c.kind);
        try {
            if (c.kind === 'dca-close') await api.post(`/api/dca/${c.bot._id}/close-deal`, {});
            else if (c.kind === 'dca-stop') await api.post(`/api/dca/${c.bot._id}/stop`, {});
            else if (c.kind === 'dca-delete') await api.del(`/api/dca/${c.bot._id}`);
            else if (c.kind === 'grid-stop') await api.post(`/api/grid/${c.bot._id}/stop`, { closePosition: c.closePosition === true });
            else if (c.kind === 'grid-close-all') await api.post(`/api/grid/${c.bot._id}/close-all`, {});
            else if (c.kind === 'grid-delete') await api.del(`/api/grid/${c.bot._id}`);
            setConfirm(null); await load(); showToast(c.done || 'Done');
        } catch (e) { showToast(e.message || 'Action failed'); setConfirm(null); } finally { setActionBusy(''); }
    }
    async function simpleAction(label, fn, doneMsg) {
        if (actionBusy) return;
        setActionBusy(label);
        try { await fn(); await load(); showToast(doneMsg); } catch (e) { showToast(e.message || 'Action failed'); await load(); } finally { setActionBusy(''); }
    }

    // ── live metrics helpers ──
    const dcaMetrics = (b) => {
        const price = prices[b.symbol] || 0; const d = b.activeDeal;
        if (!d || !(price > 0)) return { price };
        const long = d.direction !== 'short';
        const move = long ? (price - d.averageEntryPrice) : (d.averageEntryPrice - price);
        const pnl = move * d.totalQty;
        const nextTrig = d.pendingSafety?.price || 0;
        const distNext = nextTrig > 0 ? ((long ? price - nextTrig : nextTrig - price) / price) * 100 : null;
        const distTp = d.takeProfitPrice > 0 ? ((long ? d.takeProfitPrice - price : price - d.takeProfitPrice) / price) * 100 : null;
        return { price, pnl, nextTrig, distNext, distTp };
    };

    return (
        <section className="dg-section" aria-label="DCA and Grid bots">
            <datalist id="dg-symbols"><option value="BTCUSDT" /><option value="ETHUSDT" /><option value="SOLUSDT" /><option value="BNBUSDT" /><option value="XRPUSDT" /><option value="DOGEUSDT" /><option value="EUR_USD" /><option value="GBP_USD" /><option value="XAU_USD" /></datalist>
            <div className="dg-section-head">
                <div>
                    <div className="eyebrow"><i className="fa-solid fa-layer-group" />Fill-driven engines</div>
                    <h2 className="dg-title">DCA &amp; Grid <em>bots.</em></h2>
                    <p className="dg-sub">Dedicated engines — a DCA ladder that averages in and takes profit from the blended entry, and a self-replenishing grid that earns on every completed cycle. Both place resting orders on the exchange, react to fills, and auto-journal closures.</p>
                </div>
                <div className="dg-launch">
                    <button type="button" className="dg-launch-btn dca" onClick={() => setModal('dca')}><i className="fa-solid fa-arrow-trend-down" /><span><strong>Deploy DCA Bot</strong><small>Base order + scaled safety ladder</small></span><em>PRO</em></button>
                    <button type="button" className="dg-launch-btn grid" onClick={() => setModal('grid')}><i className="fa-solid fa-border-all" /><span><strong>Deploy Grid Bot</strong><small>Range ladder · auto cycle profits</small></span><em>PRO</em></button>
                </div>
            </div>

            {loadError && <div className="bots-banner"><i className="fa-solid fa-triangle-exclamation" /><span>{loadError}</span><button type="button" onClick={load}>Retry</button></div>}

            {loading ? (
                <div className="dg-loading"><i className="fa-solid fa-circle-notch fa-spin" /> Loading DCA &amp; Grid bots…</div>
            ) : (
                <div className="dg-columns">
                    {/* ── DCA column ── */}
                    <div className="dg-col">
                        <div className="dg-col-head"><h3><i className="fa-solid fa-arrow-trend-down" /> DCA bots <span>{dcaBots.length}</span></h3><button type="button" className="bots-btn deploy" onClick={() => setModal('dca')}><i className="fa-solid fa-plus" /> New DCA bot</button></div>
                        {!dcaBots.length ? (
                            <div className="dg-empty"><i className="fa-solid fa-layer-group" /><strong>No DCA bots yet</strong><p>Deploy one to open a base order and rest scaled safety orders at wider gaps. The worst-case capital preview shows exactly how much the full ladder needs before you commit.</p><button type="button" className="bots-btn primary" onClick={() => setModal('dca')}><i className="fa-solid fa-bolt" /> Deploy DCA Bot</button></div>
                        ) : dcaBots.map((b) => {
                            const m = dcaMetrics(b); const d = b.activeDeal; const logs = dcaLogs.filter((l) => String(l.botId) === String(b._id)).slice(-3);
                            const statusCls = b.status === 'running' ? 'running' : b.status === 'paused' ? 'paused' : 'stopped';
                            return (
                                <article key={b._id} className={`dg-card dg-dca status-${statusCls}${isFocused('dca', b._id) ? ' is-focused' : ''}`} data-dca-bot={b._id}>
                                    <div className="dg-card-head">
                                        <div><strong className="dg-card-title">{b.name}</strong><span className="dg-card-sym">{b.symbol} · {b.venue === 'oanda' ? 'OANDA' : 'Binance'} · {b.direction.toUpperCase()} · {b.leverage || 1}×</span></div>
                                        <span className={`dg-status ${statusCls}`}><i />{b.status}</span>
                                    </div>
                                    <div className="dg-cfg-chips">
                                        <span>Base <b>{fmtUsd(b.baseOrderSize)}</b></span>
                                        <span>Safety 1 <b>{fmtUsd(b.safetyOrderSize)}</b> ×{fmtNum(b.safetyOrderSizeScale, 2)}</span>
                                        <span>Max SO <b>{b.maxSafetyOrders}</b></span>
                                        <span>Gap <b>{fmtNum(b.priceDeviationPct, 2)}%</b> ×{fmtNum(b.priceDeviationScale, 2)}</span>
                                        <span>TP <b>{fmtNum(b.takeProfitPct, 2)}%</b></span>
                                        <span>SL <b>{n(b.stopLossPct) > 0 ? `${fmtNum(b.stopLossPct, 2)}%` : 'Off'}</b></span>
                                    </div>
                                    {d ? (
                                        <div className="dg-live">
                                            <div className="dg-live-head"><span className="dg-live-kicker"><i className="fa-solid fa-circle" /> Active deal · {d.direction.toUpperCase()}</span><span className="dg-live-meta">opened {fmtTime(d.openedAt)}</span></div>
                                            <div className="dg-stats">
                                                <div><span>Average entry</span><strong>{fmtPx(d.averageEntryPrice)}</strong></div>
                                                <div><span>Total qty</span><strong>{fmtNum(d.totalQty, 6)}</strong></div>
                                                <div><span>Safety orders filled</span><strong>{d.safetyOrdersFilled} <small>/ {b.maxSafetyOrders}</small></strong></div>
                                                <div><span>Take profit</span><strong className="up">{fmtPx(d.takeProfitPrice)}</strong><small>{m.distTp != null ? `${pctSign(m.distTp)} away` : ''}</small></div>
                                                <div><span>Next safety trigger</span><strong>{d.pendingSafety ? fmtPx(d.pendingSafety.price) : (d.safetyOrdersFilled >= b.maxSafetyOrders ? 'Ladder complete' : '—')}</strong><small>{m.distNext != null ? `${fmtNum(m.distNext, 2)}% ${m.distNext >= 0 ? 'above trigger' : 'past trigger'}` : ''}</small></div>
                                                <div><span>Unrealized P&amp;L (gross) {m.price > 0 ? `@ ${fmtPx(m.price)}` : ''}</span><strong className={m.pnl >= 0 ? 'up' : 'down'}>{m.pnl != null ? fmtSignedUsd(m.pnl) : '—'}</strong></div>
                                            </div>
                                            {d.safetyOrders?.length > 0 && (
                                                <div className="dg-fill-row">{d.safetyOrders.map((s) => <span key={`${s.level}-${s.orderId}`} className="dg-fill-chip">SO{s.level} @ {fmtPx(s.price)} · {fmtNum(s.qty, 5)}</span>)}</div>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="dg-idle-note"><i className={`fa-solid ${b.status === 'running' ? 'fa-hourglass-half' : 'fa-pause'}`} /> {b.status === 'running' ? `Waiting for the next deal${b.nextDealAt ? ` · cooldown until ${fmtTime(b.nextDealAt)}` : ''}` : b.status === 'paused' ? 'Paused — resume to continue the ladder' : 'Stopped — deploy again to start a new deal'}</div>
                                    )}
                                    <div className="dg-card-foot">
                                        <div className="dg-realized"><span>Realized P&amp;L</span><strong className={n(b.realizedPnl) >= 0 ? 'up' : 'down'}>{fmtSignedUsd(b.realizedPnl)}</strong><small>{b.closedDeals || 0} closed deal{b.closedDeals === 1 ? '' : 's'}</small></div>
                                        <div className="dg-actions">
                                            {b.status === 'running' && <button type="button" className="bots-btn" disabled={!!actionBusy} onClick={() => simpleAction('dca-pause', () => api.post(`/api/dca/${b._id}/pause`, {}), 'DCA bot paused — pending safety order cancelled.')}><i className="fa-solid fa-pause" /> Pause</button>}
                                            {b.status === 'paused' && <button type="button" className="bots-btn primary" disabled={!!actionBusy} onClick={() => simpleAction('dca-resume', () => api.post(`/api/dca/${b._id}/resume`, {}), 'DCA bot resumed — safety order re-armed.')}><i className="fa-solid fa-play" /> Resume</button>}
                                            {d && <button type="button" className="bots-btn danger" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'dca-close', bot: b, title: 'Close the deal now?', text: `This cancels the resting take-profit / safety orders and sends a market ${d.direction === 'short' ? 'buy' : 'sell'} to close ${fmtNum(d.totalQty, 6)} ${b.symbol} at the live price.`, confirmLabel: 'Close at market', done: 'Deal closed at market.' })}><i className="fa-solid fa-xmark" /> Close deal now</button>}
                                            {b.status !== 'stopped' && <button type="button" className="bots-btn stop" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'dca-stop', bot: b, title: 'Stop this DCA bot?', text: d ? 'The pending safety order is cancelled. The open deal keeps its take-profit / stop-loss resting on the exchange; use Close deal now to flatten it.' : 'The bot stops and will not open new deals.', confirmLabel: 'Stop bot', done: 'DCA bot stopped.' })}><i className="fa-solid fa-stop" /> Stop</button>}
                                            {b.status === 'stopped' && !d && <button type="button" className="bots-btn danger" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'dca-delete', bot: b, title: 'Delete this DCA bot?', text: 'Its configuration is removed. Closed deal history stays in the journal.', confirmLabel: 'Delete bot', done: 'DCA bot deleted.' })}><i className="fa-solid fa-trash" /> Delete</button>}
                                        </div>
                                    </div>
                                    {b.health && b.health.state && b.health.state !== 'ok' && <div className="dg-error-line"><i className="fa-solid fa-heart-pulse" /> Health: {b.health.state}{b.health.reason ? ` — ${b.health.reason}` : ''}</div>}
                                    {b.lastError && <div className="dg-error-line"><i className="fa-solid fa-triangle-exclamation" /> {b.lastError}</div>}
                                    {logs.length > 0 && <div className="dg-logs">{logs.map((l) => <div key={l._id} className={`dg-logline ${l.level}`}><time>{fmtTime(l.timestamp)}</time><span>{l.message}</span></div>)}</div>}
                                </article>
                            );
                        })}
                    </div>

                    {/* ── Grid column ── */}
                    <div className="dg-col">
                        <div className="dg-col-head"><h3><i className="fa-solid fa-border-all" /> Grid bots <span>{gridBots.length}</span></h3><button type="button" className="bots-btn deploy" onClick={() => setModal('grid')}><i className="fa-solid fa-plus" /> New Grid bot</button></div>
                        {!gridBots.length ? (
                            <div className="dg-empty"><i className="fa-solid fa-border-all" /><strong>No Grid bots yet</strong><p>Pick a range, choose the number of levels, and preview the ladder over recent price action before deploying. Every completed buy→sell cycle is logged to your journal.</p><button type="button" className="bots-btn primary" onClick={() => setModal('grid')}><i className="fa-solid fa-bolt" /> Deploy Grid Bot</button></div>
                        ) : gridBots.map((b) => {
                            const id = String(b._id); const levels = gridLevels[id] || []; const fills = gridFills[id] || [];
                            const price = prices[b.symbol] || 0; const statusCls = b.status === 'running' ? 'running' : b.status === 'paused' ? 'paused' : 'stopped';
                            const inv = n(b.inventoryQty); const avg = n(b.avgInventoryCost);
                            const unreal = inv !== 0 && price > 0 && avg > 0 ? (inv > 0 ? (price - avg) : (avg - price)) * Math.abs(inv) : 0;
                            const pendingN = levels.filter((l) => l.status === 'pending').length; const lotsN = levels.filter((l) => l.lotQty > 0).length;
                            const logs = gridLogs.filter((l) => String(l.botId) === id).slice(-3);
                            return (
                                <article key={id} className={`dg-card dg-grid status-${statusCls}${isFocused('grid', id) ? ' is-focused' : ''}`} data-grid-bot={id}>
                                    <div className="dg-card-head">
                                        <div><strong className="dg-card-title">{b.name}</strong><span className="dg-card-sym">{b.symbol} · {b.venue === 'oanda' ? 'OANDA' : 'Binance'} · {b.direction} grid · {b.gridMode} · {b.leverage || 1}×</span></div>
                                        <span className={`dg-status ${statusCls}`}><i />{b.status}</span>
                                    </div>
                                    <div className="dg-cfg-chips">
                                        <span>Range <b>{fmtPx(b.lowerPrice)} – {fmtPx(b.upperPrice)}</b></span>
                                        <span>Levels <b>{b.gridCount}</b></span>
                                        <span>Capital <b>{fmtUsd(b.investmentAmount)}</b></span>
                                        <span>Margin <b>{fmtUsd(n(b.investmentAmount) / Math.max(1, n(b.leverage) || 1))}</b></span>
                                        {b.trailingUp && <span className="trail">Trail ↑</span>}{b.trailingDown && <span className="trail">Trail ↓</span>}
                                    </div>
                                    {levels.length > 0 && (
                                        <div className="dg-ladder" aria-label="Grid levels">
                                            <div className="dg-ladder-head"><span>Grid state</span><small>{pendingN} resting · {lotsN} holding inventory</small></div>
                                            <div className="dg-levels">
                                                {[...levels].reverse().map((l) => {
                                                    const cls = l.lotQty > 0 ? 'lot' : l.status === 'pending' ? (l.side === 'buy' ? 'buy' : 'sell') : 'empty';
                                                    return <span key={l.levelIndex} className={`dg-lv ${cls}`} title={`Level ${l.levelIndex + 1} · ${fmtPx(l.price)} · ${l.lotQty > 0 ? `holding ${fmtNum(l.lotQty, 5)} @ ${fmtPx(l.lotPrice)}` : l.status === 'pending' ? `resting ${l.side.toUpperCase()} ${fmtNum(l.qty, 5)}` : 'empty'}`}>{fmtPx(l.price)}</span>;
                                                })}
                                            </div>
                                        </div>
                                    )}
                                    <div className="dg-stats">
                                        <div><span>Realized grid profit</span><strong className={n(b.realizedProfit) >= 0 ? 'up' : 'down'}>{fmtSignedUsd(b.realizedProfit)}</strong><small>{b.completedCycles || 0} cycle{b.completedCycles === 1 ? '' : 's'} · fees {fmtUsd(b.totalFees)}</small></div>
                                        <div><span>Inventory {price > 0 ? `@ ${fmtPx(price)}` : ''}</span><strong>{inv === 0 ? 'Flat' : `${fmtNum(Math.abs(inv), 6)} ${inv > 0 ? 'long' : 'short'}`}</strong><small>{inv !== 0 ? `avg cost ${fmtPx(avg)}` : 'no open inventory'}</small></div>
                                        <div><span>Unrealized P&amp;L on inventory</span><strong className={unreal >= 0 ? 'up' : 'down'}>{inv !== 0 && price > 0 ? fmtSignedUsd(unreal) : '—'}</strong></div>
                                        <div><span>Range / shifts</span><strong>{fmtPx(b.lowerPrice)} – {fmtPx(b.upperPrice)}</strong><small>{b.gridShiftCount || 0} trailing shift{b.gridShiftCount === 1 ? '' : 's'}</small></div>
                                    </div>
                                    {fills.length > 0 && (
                                        <div className="dg-fill-row">{fills.slice(0, 4).map((f) => <span key={f._id} className="dg-fill-chip">{(f.side === 'short' ? 'S→B' : 'B→S')} {fmtPx(f.buyPrice)}→{fmtPx(f.sellPrice)} · <b className={n(f.profit) >= 0 ? 'up' : 'down'}>{fmtSignedUsd(f.profit)}</b></span>)}</div>
                                    )}
                                    <div className="dg-card-foot">
                                        <div className="dg-realized"><span>Started</span><strong className="dg-small-strong">{fmtTime(b.lastStartedAt || b.startedAt || b.createdAt)}</strong></div>
                                        <div className="dg-actions">
                                            {b.status === 'running' && <button type="button" className="bots-btn" disabled={!!actionBusy} onClick={() => simpleAction('grid-pause', () => api.post(`/api/grid/${b._id}/pause`, {}), 'Grid paused — resting orders cancelled.')}><i className="fa-solid fa-pause" /> Pause</button>}
                                            {b.status === 'paused' && <button type="button" className="bots-btn primary" disabled={!!actionBusy} onClick={() => simpleAction('grid-resume', () => api.post(`/api/grid/${b._id}/resume`, {}), 'Grid resumed — ladder re-placed.')}><i className="fa-solid fa-play" /> Resume</button>}
                                            {(b.status === 'running' || inv !== 0) && <button type="button" className="bots-btn danger" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'grid-close-all', bot: b, title: 'Close all inventory at market?', text: inv !== 0 ? `Closes ${fmtNum(Math.abs(inv), 6)} ${b.symbol} at market, cancels resting orders${b.status === 'running' ? ' and re-arms the ladder around the live price.' : '.'}` : 'No inventory is open — this only cancels the resting orders and re-places the ladder.', confirmLabel: 'Close all', done: 'Grid inventory closed.' })}><i className="fa-solid fa-xmark" /> Close all</button>}
                                            {b.status !== 'stopped' && <button type="button" className="bots-btn stop" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'grid-stop-choice', bot: b, title: 'Stop this Grid bot?', text: inv !== 0 ? `Orders are cancelled. Do you also want to close the open ${fmtNum(Math.abs(inv), 6)} ${b.symbol} inventory at market?` : 'All resting orders are cancelled and the bot stops.', confirmLabel: 'Cancel orders only', confirmLabel2: 'Cancel & close position', done: 'Grid bot stopped.', inv })}><i className="fa-solid fa-stop" /> Stop</button>}
                                            {b.status === 'stopped' && <button type="button" className="bots-btn danger" disabled={!!actionBusy} onClick={() => askConfirm({ kind: 'grid-delete', bot: b, title: 'Delete this Grid bot?', text: 'Its configuration and level records are removed. Completed grid cycles stay in the journal.', confirmLabel: 'Delete bot', done: 'Grid bot deleted.' })}><i className="fa-solid fa-trash" /> Delete</button>}
                                        </div>
                                    </div>
                                    {b.lastError && <div className="dg-error-line"><i className="fa-solid fa-triangle-exclamation" /> {b.lastError}</div>}
                                    {logs.length > 0 && <div className="dg-logs">{logs.map((l) => <div key={l._id} className={`dg-logline ${l.level}`}><time>{fmtTime(l.timestamp)}</time><span>{l.message}</span></div>)}</div>}
                                </article>
                            );
                        })}
                    </div>
                </div>
            )}

            {modal === 'dca' && <DcaDeployModal connections={connections} onClose={() => setModal(null)} onDeployed={(msg, opts) => { if (!opts?.keepOpen) setModal(null); load(); if (msg) showToast(msg); }} />}
            {modal === 'grid' && <GridDeployModal connections={connections} onClose={() => setModal(null)} onDeployed={(msg) => { setModal(null); load(); showToast(msg); }} />}

            {confirm && (
                <div className="bots-modal-bg dg-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget && !actionBusy) setConfirm(null); }}>
                    <div className="bots-modal small" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
                        <div className="bots-modal-head">
                            <div className={`bots-modal-icon ${confirm.kind.includes('delete') ? 'danger' : confirm.kind.includes('close') || confirm.kind === 'grid-stop-choice' ? 'warn' : ''}`}><i className="fa-solid fa-triangle-exclamation" /></div>
                            <div><span className="bots-modal-eyebrow">{confirm.bot?.symbol}</span><h3>{confirm.title}</h3></div>
                            <button type="button" className="bots-modal-close" aria-label="Close" disabled={!!actionBusy} onClick={() => setConfirm(null)}><i className="fa-solid fa-xmark" /></button>
                        </div>
                        <div className="bots-modal-body"><p className="bots-confirm-copy">{confirm.text}</p></div>
                        <div className="bots-modal-foot">
                            <button type="button" className="btn" disabled={!!actionBusy} onClick={() => setConfirm(null)}>Cancel</button>
                            {confirm.kind === 'grid-stop-choice' ? (
                                <>
                                    {confirm.inv !== 0 && <button type="button" className="bots-btn danger" disabled={!!actionBusy} onClick={() => runConfirmed({ ...confirm, kind: 'grid-stop', closePosition: true })}><i className="fa-solid fa-xmark" /> {confirm.confirmLabel2}</button>}
                                    <button type="button" className="bots-btn stop" disabled={!!actionBusy} onClick={() => runConfirmed({ ...confirm, kind: 'grid-stop', closePosition: false })}><i className="fa-solid fa-stop" /> {confirm.confirmLabel}</button>
                                </>
                            ) : (
                                <button type="button" className={`bots-btn ${/delete|close/.test(confirm.kind) ? 'danger' : 'stop'}`} disabled={!!actionBusy} onClick={() => runConfirmed()}>{actionBusy ? 'Working…' : (confirm.confirmLabel || 'Confirm')}</button>
                            )}
                        </div>
                    </div>
                </div>
            )}
            {toast && <div className="dg-toast" role="status">{toast}</div>}
        </section>
    );
}

// Reused by the dedicated DCA / Grid bot detail page (/bots/dca/:id, /bots/grid/:id
// and the /bots/new/dca | /bots/new/grid deploy routes).
export { DcaDeployModal, GridDeployModal, dcaPreview, gridPreviewCalc, fetchTickerPrice, fetchRecentKlines, GridSpark };
