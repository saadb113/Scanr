import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import './ForexTerminal.css';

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
}) {
  const inst = useMemo(() => instruments.find((i) => i.symbol === symbol) || null, [instruments, symbol]);
  const cur = account?.currency || store?.currency || 'USD';
  const quote = inst?.quote || symbol.split('_')[1] || '';
  const base = inst?.base || symbol.split('_')[0] || '';
  const pipSize = Number(inst?.pipSize) || (quote === 'JPY' ? 0.01 : 0.0001);
  const marginRate = Number(inst?.marginRate) || (Number(inst?.maxLeverage) > 0 ? 1 / Number(inst.maxLeverage) : 0.02);
  const lotUnits = Number(inst?.contractSize) > 0 ? Number(inst.contractSize) : 100000;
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

  useEffect(() => {
    setLimitPrice('');
    setSlInput('');
    setTpInput('');
    setShowAdvanced(false);
  }, [symbol]);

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
    return Math.floor(sizeMode === 'lots' ? raw * lotUnits : raw);
  }, [sizeValue, sizeMode, lotUnits]);

  const refPrice = orderType === 'Limit' ? Number(limitPrice) || 0 : Number(ticker?.price) || 0;
  const computedSl = useMemo(() => {
    if (slInput === '' || slInput === null) return 0;
    if (slMode === 'price') return Number(slInput) || 0;
    const pips = Number(slInput); if (!Number.isFinite(pips) || pips <= 0 || !(refPrice > 0)) return 0;
    return side === 'Buy' ? refPrice - pips * pipSize : refPrice + pips * pipSize;
  }, [slInput, slMode, refPrice, side, pipSize]);
  const computedTp = useMemo(() => {
    if (tpInput === '' || tpInput === null) return 0;
    if (tpMode === 'price') return Number(tpInput) || 0;
    const pips = Number(tpInput); if (!Number.isFinite(pips) || pips <= 0 || !(refPrice > 0)) return 0;
    return side === 'Buy' ? refPrice + pips * pipSize : refPrice - pips * pipSize;
  }, [tpInput, tpMode, refPrice, side, pipSize]);

  const preview = useMemo(() => {
    const price = refPrice;
    if (!(units > 0) || !(price > 0)) return null;
    let margin = null;
    if (quote === cur) margin = units * price * marginRate;
    else if (base === cur) margin = units * marginRate;
    let pipVal = null;
    if (quote === cur) pipVal = pipSize * units;
    else if (base === cur) pipVal = pipSize * units / price;
    const stopDist = computedSl > 0 ? Math.abs(price - computedSl) : 0;
    const risk = stopDist > 0 && quote === cur ? stopDist * units : (stopDist > 0 && base === cur ? stopDist * units / price : null);
    return { margin, pipVal, risk };
  }, [units, refPrice, quote, base, cur, marginRate, pipSize, computedSl]);

  const toast = (text, ok = true) => onToast?.(text, ok);

  async function placeOrder() {
    if (busy) return;
    if (!store?.connected && !demo) { toast('Connect OANDA Live in Settings to place trades, or use the Scanr demo account.', false); return; }
    if (!(units > 0)) { toast('Enter a valid trade size.', false); return; }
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
      const payload = { symbol, side, orderType, units };
      if (orderType === 'Limit') payload.price = Number(limitPrice);
      if (computedSl > 0) payload.sl = computedSl;
      if (computedTp > 0) payload.tp = computedTp;
      const res = await api.post(demo ? '/api/demo/terminal/order' : '/api/oanda/terminal/order', payload);
      if (!res?.ok) throw new Error(res?.error || 'Order failed.');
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
      toast(`${demo ? 'Demo: ' : ''}${side} ${fmtNum(units, 0)} ${symbol} ${filled ? `filled at ${fmtPrice(price, inst)}` : `limit order placed at ${fmtPrice(o.price || limitPrice, inst)}`}${o.tradeId ? ` · trade ${o.tradeId}` : ''}`);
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
      toast(e.message || 'Order failed.', false);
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
                const lots = (Number(sizeValue) || 0) / lotUnits;
                setSizeMode('lots');
                setSizeValue(lots > 0 ? String(Math.round(lots * 1e6) / 1e6) : '');
              }}
            >Lots</button>
            <button
              type="button"
              className={sizeMode === 'units' ? 'active' : ''}
              onClick={() => {
                if (sizeMode === 'units') return;
                const u = Math.floor((Number(sizeValue) || 0) * lotUnits);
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
        <small className="fx-hint">≈ {fmtNum(units, 0)} units{sizeMode === 'lots' ? ` (1 lot = ${fmtNum(lotUnits, 0)})` : ''}</small>
      </div>

      <button type="button" className="fx-adv-toggle" onClick={() => setShowAdvanced((v) => !v)}>
        <span><i className="fa-solid fa-sliders" /> Stop loss / take profit</span><i className={`fa-solid fa-chevron-${showAdvanced ? 'up' : 'down'}`} />
      </button>
      {showAdvanced && (
        <div className="fx-adv-body">
          <label className="fx-field"><span>Stop loss {slMode === 'price' ? `(${quote} price)` : '(pips)'}</span>
            <div className="fx-size-row">
              <div className="fx-size-toggle"><button type="button" className={slMode === 'price' ? 'active' : ''} onClick={() => setSlMode('price')}>Price</button><button type="button" className={slMode === 'pips' ? 'active' : ''} onClick={() => setSlMode('pips')}>Pips</button></div>
              <input className="fx-input" type="number" step="any" min="0" placeholder={slMode === 'pips' ? 'e.g. 20' : 'Optional'} value={slInput} onChange={(e) => setSlInput(e.target.value)} />
            </div>
            {computedSl > 0 && <small className="fx-hint">Price: {fmtPrice(computedSl, inst)}</small>}
          </label>
          <label className="fx-field"><span>Take profit {tpMode === 'price' ? `(${quote} price)` : '(pips)'}</span>
            <div className="fx-size-row">
              <div className="fx-size-toggle"><button type="button" className={tpMode === 'price' ? 'active' : ''} onClick={() => setTpMode('price')}>Price</button><button type="button" className={tpMode === 'pips' ? 'active' : ''} onClick={() => setTpMode('pips')}>Pips</button></div>
              <input className="fx-input" type="number" step="any" min="0" placeholder={tpMode === 'pips' ? 'e.g. 40' : 'Optional'} value={tpInput} onChange={(e) => setTpInput(e.target.value)} />
            </div>
            {computedTp > 0 && <small className="fx-hint">Price: {fmtPrice(computedTp, inst)}</small>}
          </label>
        </div>
      )}

      <div className="fx-summary">
        <div><span>Units</span><b>{fmtNum(units, 0)}</b></div>
        <div><span>Pip value (est.)</span><b>{preview?.pipVal != null ? `${preview.pipVal.toFixed(2)} ${cur}` : '—'}</b></div>
        <div><span>Margin required (est.)</span><b>{preview?.margin != null ? fmtMoney(preview.margin, cur) : '—'}</b></div>
        <div><span>Risk to SL (est.)</span><b className="down">{preview?.risk != null && preview.risk > 0 ? fmtMoney(preview.risk, cur) : '—'}</b></div>
      </div>
      <button type="button" className={`fx-place ${side === 'Sell' ? 'sell' : 'buy'}`} disabled={busy || (!store?.connected && !demo)} title={(store?.connected || demo) ? undefined : 'Connect OANDA Live in Settings to place trades'} onClick={placeOrder}>
        {busy ? <><i className="fa-solid fa-spinner fa-spin" /> Placing…</> : `${side === 'Buy' ? 'Buy / Long' : 'Sell / Short'} ${displayPair}${demo ? ' · Demo' : ''}`}
      </button>
      <p className="fx-disclaimer">
        {demo
          ? 'Scanr Demo simulates OANDA-style forex orders in USD with live market prices. No real money is used.'
          : 'OANDA executes in units. Attached SL/TP are sent with the order; spread and financing may apply.'}
      </p>
    </div>
  );
}
