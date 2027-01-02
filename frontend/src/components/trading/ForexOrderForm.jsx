import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { getOrCreateIntentKey, clearIntentKey, intentFingerprint, isUnknownOutcome, UNKNOWN_OUTCOME_MESSAGE } from '../../utils/orderIntent';
import './ForexTerminal.css';
import AltradyOrderTicket from './AltradyOrderTicket';
import { forexPreview, quoteToAccountRate, pipProtectionPrice } from '../../utils/forexPreview';

const fmtMoney = (v, cur = 'USD') => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: /^[A-Z]{3}$/.test(cur) ? cur : 'USD', maximumFractionDigits: 2 }).format(n); } catch { return `${n.toFixed(2)} ${cur}`; }
};
const fmtPrice = (v, inst) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = Number.isFinite(Number(inst?.displayPrecision)) ? Number(inst.displayPrecision) : (n >= 1000 ? 2 : n >= 10 ? 3 : 5);
  return n.toFixed(d);
};
const fmtNum = (v, dec = 2) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: dec }) : '—');
const isBuy = (side) => /buy|long/i.test(String(side || ''));

// Forex order ticket used inside the shared Terminal page (same sidebar slot
// and Trade / AI Analysis tabs as the Binance ticket). Executes on OANDA.
export default function ForexOrderForm({
  symbol,
  instruments = [],
  ticker = null,
  store = null,
  demo = false,
  account = null,
  applySignal = null,
  onPlaceOrder,
  onToast,
  accountId = '',
  switching = false,
  onSmartOrderCreated = null,
}) {
  const inst = useMemo(() => instruments.find((i) => i.symbol === symbol) || null, [instruments, symbol]);
  const cur = account?.currency || store?.currency || 'USD';
  const quote = inst?.quote || symbol.split('_')[1] || '';
  const base = inst?.base || symbol.split('_')[0] || '';
  // TERM-32: never invent pip size (XAU pip is 0.1, not 0.0001) or margin
  // rate. Until the instrument loads, pip mode and margin preview are off.
  const pipSize = Number(inst?.pipSize) > 0 ? Number(inst.pipSize) : null;
  const marginRate = Number(inst?.marginRate) > 0 ? Number(inst.marginRate)
    : (Number(inst?.maxLeverage) > 0 ? 1 / Number(inst.maxLeverage) : null);
  // TERM-19: never invent a contract size (XAU=100, not 100000). Until the
  // instrument loads, lots mode is disabled.
  const lotUnits = Number(inst?.contractSize) > 0 ? Number(inst.contractSize) : null;
  const displayPair = inst?.displaySymbol || symbol.replace('_', '/');

  const [side, setSide] = useState('Buy');
  const [orderType, setOrderType] = useState('Market');
  const [sizeMode, setSizeMode] = useState('lots');
  const [sizeValue, setSizeValue] = useState('0.01');
  const [limitPrice, setLimitPrice] = useState('');
  const [slMode, setSlMode] = useState('price');
  const [tpMode, setTpMode] = useState('price');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  // TERM-32: pip-mode stops freeze at the anchor price when entered; ticker
  // ticks must not drift the absolute stop while reviewing. Explicit
  // refresh re-anchors.
  const [slAnchor, setSlAnchor] = useState(0);
  const [tpAnchor, setTpAnchor] = useState(0);
  const [crossPrices, setCrossPrices] = useState({});

  useEffect(() => {
    setLimitPrice('');
    setSlInput('');
    setTpInput('');
    setSlAnchor(0);
    setTpAnchor(0);
    setShowAdvanced(false);
  }, [symbol]);

  // TERM-32: cross pairs (EUR_GBP on USD) need a quote->account rate.
  useEffect(() => {
    if (!quote || !cur || quote === cur || base === cur) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const syms = [`${quote}_${cur}`, `${cur}_${quote}`].join(',');
        const res = await api.get(`/api/market/tickers?symbols=${encodeURIComponent(syms)}`);
        if (cancelled) return;
        const next = {};
        for (const t of res?.tickers || []) {
          if (t?.symbol && Number(t.price) > 0) next[t.symbol] = Number(t.price);
        }
        if (Object.keys(next).length) setCrossPrices(next);
      } catch { /* preview stays — until rate loads */ }
    };
    load();
    const id = setInterval(load, 15000);
    return () => { cancelled = true; clearInterval(id); };
  }, [quote, base, cur]);

  useEffect(() => {
    if (!applySignal) return;
    if (applySignal.dir === 'LONG') setSide('Buy');
    else if (applySignal.dir === 'SHORT') setSide('Sell');
    if (Number(applySignal.entry) > 0) { setOrderType('Limit'); setLimitPrice(String(applySignal.entry)); }
    if (Number(applySignal.sl) > 0) { setSlMode('price'); setSlInput(String(applySignal.sl)); }
    if (Number(applySignal.tp) > 0) { setTpMode('price'); setTpInput(String(applySignal.tp)); }
    if (Number(applySignal.sl) > 0 || Number(applySignal.tp) > 0) setShowAdvanced(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applySignal?.nonce]);

  const units = useMemo(() => {
    const raw = Number(sizeValue);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    if (sizeMode === 'lots') return lotUnits ? Math.floor(raw * lotUnits) : 0;
    return Math.floor(raw);
  }, [sizeValue, sizeMode, lotUnits]);

  const refPrice = orderType === 'Limit' ? Number(limitPrice) || 0 : Number(ticker?.price) || 0;
  const computedSl = useMemo(() => {
    if (slInput === '' || slInput === null) return 0;
    if (slMode === 'price') return Number(slInput) || 0;
    if (!pipSize) return 0;
    return pipProtectionPrice({ anchor: slAnchor || refPrice, pips: slInput, pipSize, side, leg: 'sl' });
  }, [slInput, slMode, refPrice, side, pipSize, slAnchor]);
  const computedTp = useMemo(() => {
    if (tpInput === '' || tpInput === null) return 0;
    if (tpMode === 'price') return Number(tpInput) || 0;
    if (!pipSize) return 0;
    return pipProtectionPrice({ anchor: tpAnchor || refPrice, pips: tpInput, pipSize, side, leg: 'tp' });
  }, [tpInput, tpMode, refPrice, side, pipSize, tpAnchor]);

  const preview = useMemo(() => {
    if (!(units > 0) || !(refPrice > 0)) return null;
    const prices = { ...crossPrices, [`${base}_${quote}`]: refPrice };
    const rate = quoteToAccountRate(quote, cur, prices);
    return forexPreview({
      units, price: refPrice, pipSize: pipSize || 0,
      marginRate: marginRate || 0, quoteToAccount: rate, slPrice: computedSl,
    });
  }, [units, refPrice, quote, base, cur, marginRate, pipSize, computedSl, crossPrices]);

  const toast = (text, ok = true) => onToast?.(text, ok);

  async function placeOrder() {
    if (busy) return;
    if (switching) { toast('Account switch in progress — wait for it to confirm before placing an order.', false); return; }
    if (!accountId) { toast('No active trading account selected. Choose an account first.', false); return; }
    if (sizeMode === 'lots' && !lotUnits) { toast('Instrument contract size is still loading. Wait a moment or enter size in units.', false); return; }
    // TERM-17: market orders need a fresh ticket price.
    if (orderType === 'Market' && ticker?.fetchedAt && Date.now() - ticker.fetchedAt > 5000) {
      toast('Price is stale — wait for the next price update before placing a market order.', false);
      return;
    }
    if (!store?.connected && !demo) { toast('Connect OANDA Live in Settings to place trades, or use the Scanr demo account.', false); return; }
    if (!(units > 0)) { toast('Enter a valid trade size.', false); return; }
    const minUnits = Number(inst?.minSize) > 0 ? Number(inst.minSize) : 1;
    if (units < minUnits) { toast(`Minimum trade size is ${minUnits} units.`, false); return; }
    if ((slMode === 'pips' && slInput !== '' || tpMode === 'pips' && tpInput !== '') && !pipSize) {
      toast('Instrument pip size is still loading — pip-mode SL/TP is unavailable. Wait or use price mode.', false); return;
    }
    const availMargin = Number(account?.marginAvailable ?? account?.availableMargin);
    if (preview?.margin != null && Number.isFinite(availMargin) && availMargin > 0 && preview.margin > availMargin) {
      toast(`Margin required (${fmtMoney(preview.margin, cur)}) exceeds available margin (${fmtMoney(availMargin, cur)}).`, false); return;
    }
    if (orderType === 'Limit' && !(Number(limitPrice) > 0)) { toast('Enter a limit price.', false); return; }
    if (slInput !== '' && !(computedSl > 0)) { toast('Enter a valid stop loss.', false); return; }
    if (tpInput !== '' && !(computedTp > 0)) { toast('Enter a valid take profit.', false); return; }
    if (computedSl > 0 && refPrice > 0) {
      if (side === 'Buy' ? computedSl >= refPrice : computedSl <= refPrice) { toast('Stop loss is on the wrong side of entry.', false); return; }
    }
    if (computedTp > 0 && refPrice > 0) {
      if (side === 'Buy' ? computedTp <= refPrice : computedTp >= refPrice) { toast('Take profit is on the wrong side of entry.', false); return; }
    }
    setBusy(true);
    try {
      const fingerprint = intentFingerprint({ accountId, symbol, side, orderType, units, price: orderType === 'Limit' ? Number(limitPrice) : '', sl: computedSl, tp: computedTp });
      const payload = { symbol, side, orderType, units, accountId, assetClass: 'forex', idempotencyKey: getOrCreateIntentKey('forex', fingerprint) };
      if (orderType === 'Limit') payload.price = Number(limitPrice);
      if (computedSl > 0) payload.sl = computedSl;
      if (computedTp > 0) payload.tp = computedTp;
      const res = await api.post(demo ? '/api/demo/terminal/order' : '/api/oanda/terminal/order', payload);
      // TERM-49: filled but protection rejected is a partial failure — the
      // fill is real (journal it) and the user must act on the warning.
      const protectionFailed = Boolean(res?.order?.protectionFailed);
      if (!res?.ok && !protectionFailed) throw new Error(res?.error || 'Order failed.');
      clearIntentKey('forex', fingerprint);
      if (res.duplicate) {
        toast('This order was already placed (duplicate submission ignored).');
        return;
      }
      const o = res.order || {};
      const filled = o.status === 'FILLED';
      const price = Number(o.price) || Number(limitPrice) || Number(ticker?.price) || 0;
      // Auto-journal this order (pending limit orders resolve later in journal_sync).
      api.post('/api/journal/auto', {
        symbol, side: isBuy(side) ? 'LONG' : 'SHORT', market: 'forex', assetClass: 'forex', accountCurrency: cur,
        orderType, status: filled ? 'open' : 'pending', entryPrice: price,
        quantity: units, leverage: 1, stopLoss: computedSl || 0, takeProfit: computedTp || 0,
        exchange: 'oanda', venue: demo ? 'demo' : 'live', orderId: o.orderId || '', tradeId: o.tradeId || '',
        openedAt: o.time || new Date().toISOString(), pnl: 0, fees: 0, setup: demo ? 'Demo terminal order' : 'Terminal order',
      }).catch(() => {});
      if (protectionFailed) {
        toast(res.error || 'Order filled but SL/TP was rejected — the position is UNPROTECTED. Set SL/TP now.', false);
      } else {
        toast(`${demo ? 'Demo: ' : ''}${side} ${fmtNum(units, 0)} ${symbol} ${filled ? `filled at ${fmtPrice(price, inst)}` : `limit order placed at ${fmtPrice(o.price || limitPrice, inst)}`}${o.tradeId ? ` · trade ${o.tradeId}` : ''}`);
      }
      setSlInput(''); setTpInput('');
      onPlaceOrder?.({
        ok: true,
        symbol, side, orderType,
        price,
        qty: units,
        units,
        leverage: 1,
        sl: computedSl || 0,
        tp: computedTp || 0,
        orderId: o.orderId || '',
        tradeId: o.tradeId || '',
        status: o.status || (filled ? 'FILLED' : 'PENDING'),
        market: 'forex',
        exchange: demo ? 'demo' : 'oanda',
        venue: demo ? 'demo' : 'live',
      });
    } catch (e) {
      if (isUnknownOutcome(e)) toast(UNKNOWN_OUTCOME_MESSAGE, false);
      else toast(e.message || 'Order failed.', false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fx-ticket fx-ticket-embedded">
      {store && !store.connected && !demo && (
        <div className="fx-connect-note">
          Prices and charts are live. <a href="/settings">Connect OANDA Live in Settings</a> to place trades.
        </div>
      )}
      <div className="fx-side-row">
        <button type="button" className={`fx-side buy${side === 'Buy' ? ' active' : ''}`} onClick={() => setSide('Buy')}>BUY / LONG</button>
        <button type="button" className={`fx-side sell${side === 'Sell' ? ' active' : ''}`} onClick={() => setSide('Sell')}>SELL / SHORT</button>
      </div>
      {demo && onSmartOrderCreated ? (
        <AltradyOrderTicket
          key={`${symbol}-${side}`}
          assetClass="forex"
          market="forex"
          symbol={symbol}
          side={isBuy(side) ? 'long' : 'short'}
          leverage={10}
          livePrice={Number(ticker?.price) || 0}
          onCreated={(order, kind) => onSmartOrderCreated?.(order, kind)}
        />
      ) : (
        <>
      <div className="fx-type-row">
        <button type="button" className={orderType === 'Market' ? 'active' : ''} onClick={() => setOrderType('Market')}>Market</button>
        <button type="button" className={orderType === 'Limit' ? 'active' : ''} onClick={() => setOrderType('Limit')}>Limit</button>
      </div>
      {orderType === 'Limit' && (
        <label className="fx-field"><span>Limit price ({quote})</span><input className="fx-input" type="number" step="any" min="0" placeholder={fmtPrice(ticker?.price, inst)} value={limitPrice} onChange={(e) => setLimitPrice(e.target.value)} /></label>
      )}
      <div className="fx-field">
        <span>Trade size</span>
        <div className="fx-size-row">
          <div className="fx-size-toggle">
            <button
              type="button"
              className={sizeMode === 'lots' ? 'active' : ''}
              onClick={() => {
                if (sizeMode === 'lots') return;
                const lots = lotUnits ? (Number(sizeValue) || 0) / lotUnits : 0;
                setSizeMode('lots');
                setSizeValue(lots > 0 ? String(Math.round(lots * 1e6) / 1e6) : '');
              }}
            >Lots</button>
            <button
              type="button"
              className={sizeMode === 'units' ? 'active' : ''}
              onClick={() => {
                if (sizeMode === 'units') return;
                const u = lotUnits ? Math.floor((Number(sizeValue) || 0) * lotUnits) : 0;
                setSizeMode('units');
                setSizeValue(u > 0 ? String(u) : '');
              }}
            >Units</button>
          </div>
          <input className="fx-input" type="number" step="any" min="0" value={sizeValue} onChange={(e) => setSizeValue(e.target.value)} aria-label={sizeMode === 'lots' ? 'Lots' : 'Units'} />
        </div>
        <div className="fx-lot-chips">
          {(sizeMode === 'lots' ? [0.01, 0.1, 0.5, 1] : [1000, 10000, 50000, 100000]).map((v) => (
            <button key={v} type="button" onClick={() => setSizeValue(String(v))}>{sizeMode === 'lots' ? `${v} lot${v === 1 ? '' : 's'}` : `${fmtNum(v, 0)}`}</button>
          ))}
        </div>
        <small className="fx-hint">{lotUnits ? <>≈ {fmtNum(units, 0)} units{sizeMode === 'lots' ? ` (1 lot = ${fmtNum(lotUnits, 0)})` : ''}</> : 'Loading instrument contract size…'}</small>
      </div>

      <button type="button" className="fx-adv-toggle" onClick={() => setShowAdvanced((v) => !v)}>
        <span><i className="fa-solid fa-sliders" /> Stop loss / take profit</span><i className={`fa-solid fa-chevron-${showAdvanced ? 'up' : 'down'}`} />
      </button>
      {showAdvanced && (
        <div className="fx-adv-body">
          <label className="fx-field"><span>Stop loss {slMode === 'price' ? `(${quote} price)` : '(pips)'}</span>
            <div className="fx-size-row">
              <div className="fx-size-toggle"><button type="button" className={slMode === 'price' ? 'active' : ''} onClick={() => setSlMode('price')}>Price</button><button type="button" className={slMode === 'pips' ? 'active' : ''} onClick={() => setSlMode('pips')}>Pips</button></div>
              <input className="fx-input" type="number" step="any" min="0" placeholder={slMode === 'pips' ? 'e.g. 20' : 'Optional'} value={slInput} onChange={(e) => { setSlInput(e.target.value); if (slMode === 'pips') setSlAnchor(refPrice); }} />
            </div>
            {computedSl > 0 && <small className="fx-hint">Price: {fmtPrice(computedSl, inst)}{slMode === 'pips' ? ' (frozen — re-enter pips to re-anchor)' : ''}</small>}
          </label>
          <label className="fx-field"><span>Take profit {tpMode === 'price' ? `(${quote} price)` : '(pips)'}</span>
            <div className="fx-size-row">
              <div className="fx-size-toggle"><button type="button" className={tpMode === 'price' ? 'active' : ''} onClick={() => setTpMode('price')}>Price</button><button type="button" className={tpMode === 'pips' ? 'active' : ''} onClick={() => setTpMode('pips')}>Pips</button></div>
              <input className="fx-input" type="number" step="any" min="0" placeholder={tpMode === 'pips' ? 'e.g. 40' : 'Optional'} value={tpInput} onChange={(e) => { setTpInput(e.target.value); if (tpMode === 'pips') setTpAnchor(refPrice); }} />
            </div>
            {computedTp > 0 && <small className="fx-hint">Price: {fmtPrice(computedTp, inst)}{tpMode === 'pips' ? ' (frozen — re-enter pips to re-anchor)' : ''}</small>}
          </label>
        </div>
      )}

      <div className="fx-summary">
        <div><span>Units</span><b>{fmtNum(units, 0)}</b></div>
        <div><span>Pip value (est.)</span><b>{preview?.pipVal != null ? `${preview.pipVal.toFixed(2)} ${cur}` : '—'}</b></div>
        <div><span>Margin required (est.)</span><b>{preview?.margin != null ? fmtMoney(preview.margin, cur) : '—'}</b></div>
        <div><span>Risk to SL (est.)</span><b className="down">{preview?.risk != null && preview.risk > 0 ? fmtMoney(preview.risk, cur) : '—'}</b></div>
      </div>
      <button type="button" className={`fx-place ${side === 'Sell' ? 'sell' : 'buy'}`} disabled={busy || switching || (sizeMode === 'lots' && !lotUnits) || (!store?.connected && !demo)} title={(store?.connected || demo) ? undefined : 'Connect OANDA Live in Settings to place trades'} onClick={placeOrder}>
        {busy ? <><i className="fa-solid fa-spinner fa-spin" /> Placing…</> : switching ? 'Switching account…' : `${side === 'Buy' ? 'Buy / Long' : 'Sell / Short'} ${displayPair}${demo ? ' · Demo' : ''}`}
      </button>
      <p className="fx-disclaimer">
        {demo
          ? 'Scanr Demo simulates OANDA-style forex orders in USD with live market prices. No real money is used.'
          : 'OANDA executes in units. Attached SL/TP are sent with the order; spread and financing may apply.'}
      </p>
        </>
      )}
    </div>
  );
}
