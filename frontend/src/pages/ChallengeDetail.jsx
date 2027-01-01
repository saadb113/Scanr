import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import PnlChart from '../components/challenge/PnlChart';
import Pagination from '../components/Pagination';
import { useConfirm } from '../components/ConfirmDialog';
import ScanrChart from '../components/chart/ScanrChart';
import { createLiveFeed } from '../components/chart/liveChartFeed';
import CoinIcon from '../components/CoinIcon';
import { FUTURES_UNIVERSE } from '../utils/futuresUniverse';
import {
  challengeStatus,
  fmtMoney,
  fmtPrice,
  fmtSignedMoney,
  isChallengeExpired,
} from '../utils/challenge';
import './ChallengeDetail.css';

const PER_PAGE = 10;
const SYMBOL_RE = /^[A-Z0-9]{4,20}$/;

const STATUS_META = {
  'on-track': { label: 'On Track', icon: 'fa-circle-check' },
  'at-risk': { label: 'At Risk', icon: 'fa-triangle-exclamation' },
  passed: { label: 'Passed', icon: 'fa-trophy' },
  failed: { label: 'Failed', icon: 'fa-circle-xmark' },
};

async function fetchQuote(symbol) {
  const d = await api.get(`/api/challenge/price?symbol=${encodeURIComponent(symbol)}`);
  const price = Number(d?.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('No market price available.');
  return price;
}

// Terminal-style coin picker (search + list) so the challenge chart and the
// order form always trade the same pair.
function PairPicker({ symbol, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const pickerRef = useRef(null);

  const matches = useMemo(() => {
    const q = query.toUpperCase().replace('USDT', '').trim();
    return FUTURES_UNIVERSE.filter((item) => !q || item.includes(q)).slice(0, 40);
  }, [query]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const base = String(symbol || '').replace(/USDT$/i, '') || 'BTC';

  return (
    <div className="cd-pair" ref={pickerRef}>
      <button
        type="button"
        className="cd-pair-btn"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); setQuery(''); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch chart and trading coin"
        title="Switch chart and trading coin"
      >
        <CoinIcon symbol={symbol} size={24} />
        <span className="cd-pair-text">
          <span className="cd-pair-sym">{base}/USDT</span>
          <span className="cd-pair-sub">Binance · Perp</span>
        </span>
        <i className="fa-solid fa-chevron-down" aria-hidden="true" />
      </button>
      {open && (
        <div className="cd-pair-menu" onClick={(e) => e.stopPropagation()}>
          <input
            className="cd-pair-search"
            placeholder="Search coin…"
            aria-label="Search coin"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="cd-pair-list" role="listbox" aria-label="Coins">
            {matches.map((item) => (
              <button
                type="button"
                key={item}
                role="option"
                aria-selected={item === symbol}
                className={item === symbol ? 'active' : ''}
                onClick={() => { onChange(item); setOpen(false); setQuery(''); }}
              >
                <CoinIcon symbol={item} size={18} />
                <span>{item.replace('USDT', '')}<small>/USDT</small></span>
              </button>
            ))}
            {!matches.length && <div className="cd-pair-empty">No match</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// Same exact Terminal chart (ScanrChart): all indicators, drawings and
// options, live Binance candle feed, position Entry/TP/SL pills with drag.
const CHALLENGE_CHART_FEED = createLiveFeed({ exchange: 'binance', category: 'linear', testnet: false });
function ChallengeChart({ symbol, onSymbolChange, position, onUpdateProtection, onClosePosition, onProtectionNotice }) {
  return (
    <div className="cd-chart-wrap">
      <div className="cd-chart-bar">
        <PairPicker symbol={symbol} onChange={onSymbolChange} />
      </div>
      <div className="cd-scanr-chart sc-host">
        <ScanrChart
          symbol={symbol}
          feed={CHALLENGE_CHART_FEED}
          position={position}
          onUpdateProtection={onUpdateProtection}
          onClosePosition={onClosePosition}
          onProtectionNotice={onProtectionNotice}
        />
      </div>
    </div>
  );
}

function SideBadge({ side }) {
  return <span className={`cd-side-pill ${side}`}>{side === 'long' ? 'LONG' : 'SHORT'}</span>;
}

function OpenPositionsTab({ trades, pending, priceMap, onClose, onCancel, busyId }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(trades.length / PER_PAGE));
  const safePage = Math.min(page, pages);
  const slice = trades.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE);

  if (!trades.length && !pending.length) {
    return <div className="cd-tbl-empty"><i className="fa-regular fa-folder-open" /> No open positions or pending orders</div>;
  }

  return (
    <div className="cd-positions">
      {trades.length > 0 && (
        <div className="cd-table-wrap">
          <table className="cd-tbl">
            <thead>
              <tr>
                <th scope="col">Symbol</th><th scope="col">Side</th><th scope="col">Margin</th><th scope="col">Lev</th><th scope="col">Entry</th><th scope="col">Mark</th><th scope="col">Unr. PnL</th><th scope="col">SL / TP</th><th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {slice.map((t) => {
                const cur = Number(priceMap[t.symbol]) || Number(t.entryPrice) || 0;
                const dir = t.side === 'long' ? 1 : -1;
                const entry = Number(t.entryPrice) || 0;
                const upnl = entry > 0 ? ((cur - entry) / entry) * (Number(t.quantity) || 0) * (Number(t.leverage) || 1) * dir : 0;
                return (
                  <tr key={t._id}>
                    <td className="mono strong">{t.symbol}</td>
                    <td><SideBadge side={t.side} /></td>
                    <td className="mono">{fmtMoney(t.quantity, 0)}</td>
                    <td className="mono">{t.leverage || 1}x</td>
                    <td className="mono">${fmtPrice(t.entryPrice)}</td>
                    <td className="mono">${fmtPrice(cur)}</td>
                    <td className={`mono ${upnl >= 0 ? 'green' : 'red'}`}>{fmtSignedMoney(upnl)}</td>
                    <td className="mono cd-sl-tp">{t.sl ? `$${fmtPrice(t.sl)}` : '—'} <span>/</span> {t.tp ? `$${fmtPrice(t.tp)}` : '—'}</td>
                    <td>
                      <button type="button" className="cd-close-btn" disabled={busyId === t._id} onClick={() => onClose(t._id)}>
                        {busyId === t._id ? <i className="fa-solid fa-spinner fa-spin" /> : 'Close'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {trades.length > 0 && <Pagination page={safePage} perPage={PER_PAGE} total={trades.length} onChange={setPage} />}

      {pending.length > 0 && (
        <div className="cd-pending-block">
          <div className="cd-pending-title"><i className="fa-regular fa-clock" /> Pending Limit Orders</div>
          <div className="cd-table-wrap">
            <table className="cd-tbl">
              <thead>
                <tr>
                  <th scope="col">Symbol</th><th scope="col">Side</th><th scope="col">Limit Price</th><th scope="col">Margin</th><th scope="col">Lev</th><th scope="col">SL / TP</th><th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {pending.map((t) => (
                  <tr key={t._id}>
                    <td className="mono strong">{t.symbol}</td>
                    <td><SideBadge side={t.side} /></td>
                    <td className="mono">${fmtPrice(t.limitPrice ?? t.entryPrice)}</td>
                    <td className="mono">{fmtMoney(t.quantity, 0)}</td>
                    <td className="mono">{t.leverage || 1}x</td>
                    <td className="mono cd-sl-tp">{t.sl ? `$${fmtPrice(t.sl)}` : '—'} <span>/</span> {t.tp ? `$${fmtPrice(t.tp)}` : '—'}</td>
                    <td>
                      <button type="button" className="cd-cancel-btn" disabled={busyId === t._id} onClick={() => onCancel(t._id)}>
                        {busyId === t._id ? <i className="fa-solid fa-spinner fa-spin" /> : 'Cancel'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="cd-pending-hint">Limit orders fill automatically when the market reaches the limit price.</div>
        </div>
      )}
    </div>
  );
}

function HistoryTab({ trades }) {
  const [page, setPage] = useState(1);
  if (!trades.length) return <div className="cd-tbl-empty"><i className="fa-regular fa-clock" /> No closed trades yet</div>;
  const pages = Math.max(1, Math.ceil(trades.length / PER_PAGE));
  const safePage = Math.min(page, pages);
  const slice = trades.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE);

  return (
    <>
      <div className="cd-table-wrap">
        <table className="cd-tbl">
          <thead>
            <tr><th scope="col">Closed</th><th scope="col">Symbol</th><th scope="col">Side</th><th scope="col">Margin</th><th scope="col">Entry</th><th scope="col">Exit</th><th scope="col">PnL</th><th scope="col">R</th><th scope="col">Result</th></tr>
          </thead>
          <tbody>
            {slice.map((t) => {
              const pnl = Number(t.pnl) || 0;
              const rr = t.rrAchieved == null ? null : Number(t.rrAchieved);
              const dt = t.closedAt
                ? new Date(t.closedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : '—';
              return (
                <tr key={t._id}>
                  <td className="mono cd-date-cell">{dt}</td>
                  <td className="mono strong">{t.symbol}</td>
                  <td><SideBadge side={t.side} /></td>
                  <td className="mono">{fmtMoney(t.quantity, 0)} <span className="cd-muted">· {t.leverage || 1}x</span></td>
                  <td className="mono">${fmtPrice(t.entryPrice)}</td>
                  <td className="mono">{t.exitPrice ? `$${fmtPrice(t.exitPrice)}` : '—'}</td>
                  <td className={`mono ${pnl >= 0 ? 'green' : 'red'}`}>{fmtSignedMoney(pnl)}</td>
                  <td className={`mono ${rr == null ? '' : rr >= 0 ? 'green' : 'red'}`}>
                    {rr != null && Number.isFinite(rr) ? `${rr >= 0 ? '+' : ''}${rr.toFixed(2)}R` : '—'}
                  </td>
                  <td>
                    {pnl > 0 && <span className="cd-win-badge">WIN</span>}
                    {pnl < 0 && <span className="cd-loss-badge">LOSS</span>}
                    {pnl === 0 && <span className="cd-be-badge">BE</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pagination page={safePage} perPage={PER_PAGE} total={trades.length} onChange={setPage} />
    </>
  );
}

function OrderForm({ challengeId, canTrade, symbol, onPlaced, onSymbolChange, onMobileBack }) {
  const [side, setSide] = useState('long');
  const [orderType, setOrderType] = useState('market');
  const [limitPrice, setLimitPrice] = useState('');
  const [qty, setQty] = useState('');
  const [leverage, setLeverage] = useState(1);
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [previewPrice, setPreviewPrice] = useState(null);
  const [priceLoading, setPriceLoading] = useState(false);
  const [priceError, setPriceError] = useState('');
  const [placing, setPlacing] = useState(false);
  const [msg, setMsg] = useState(null);
  const priceSeqRef = useRef(0);

  useEffect(() => {
    const sym = symbol.trim().toUpperCase();
    if (!SYMBOL_RE.test(sym)) {
      setPreviewPrice(null);
      setPriceError(symbol.trim() ? 'Enter a valid symbol (e.g. BTCUSDT).' : '');
      setPriceLoading(false);
      return undefined;
    }
    const seq = ++priceSeqRef.current;
    setPriceLoading(true);
    setPriceError('');
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const price = await fetchQuote(sym);
        if (cancelled || seq !== priceSeqRef.current) return;
        setPreviewPrice(price);
        setPriceError('');
      } catch (e) {
        if (cancelled || seq !== priceSeqRef.current) return;
        setPreviewPrice(null);
        setPriceError(e.message || 'Could not fetch market price.');
      } finally {
        if (!cancelled && seq === priceSeqRef.current) setPriceLoading(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [symbol]);

  useEffect(() => {
    if (msg === null) return undefined;
    const id = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(id);
  }, [msg]);

  const qtyNum = Number(qty);
  const slNum = Number(sl);
  const tpNum = Number(tp);
  const limitNum = Number(limitPrice);
  const entry = orderType === 'limit' ? limitNum : previewPrice;

  const validation = useMemo(() => {
    if (!canTrade) return 'This challenge is no longer active.';
    if (!SYMBOL_RE.test(symbol.trim().toUpperCase())) return 'Enter a valid futures symbol.';
    if (priceLoading) return 'Fetching market price…';
    if (priceError) return priceError;
    if (orderType === 'limit') {
      if (!Number.isFinite(limitNum) || limitNum <= 0) return 'Enter a valid limit price.';
      if (previewPrice && side === 'long' && limitNum > previewPrice) return `Long limit must be at or below market ($${fmtPrice(previewPrice)}).`;
      if (previewPrice && side === 'short' && limitNum < previewPrice) return `Short limit must be at or above market ($${fmtPrice(previewPrice)}).`;
    } else if (!Number.isFinite(previewPrice) || previewPrice <= 0) {
      return 'Waiting for market price.';
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) return 'Enter a quantity greater than 0.';
    if (!Number.isFinite(slNum) || slNum <= 0) return 'Enter a stop loss.';
    if (!Number.isFinite(tpNum) || tpNum <= 0) return 'Enter a take profit.';
    if (entry && Number.isFinite(entry)) {
      if (side === 'long' && !(slNum < entry)) return 'Stop loss must be below entry for a long.';
      if (side === 'short' && !(slNum > entry)) return 'Stop loss must be above entry for a short.';
      if (side === 'long' && !(tpNum > entry)) return 'Take profit must be above entry for a long.';
      if (side === 'short' && !(tpNum < entry)) return 'Take profit must be below entry for a short.';
    }
    return '';
  }, [canTrade, symbol, priceLoading, priceError, orderType, limitNum, previewPrice, side, qtyNum, slNum, tpNum, entry]);

  let riskReward = null;
  let riskUsd = null;
  let rewardUsd = null;
  if (entry && Number.isFinite(entry) && Number.isFinite(slNum) && Number.isFinite(tpNum) && Number.isFinite(qtyNum)) {
    const riskDist = Math.abs(entry - slNum);
    const rewardDist = Math.abs(tpNum - entry);
    if (riskDist > 0 && rewardDist > 0) {
      riskReward = rewardDist / riskDist;
      if (Number.isFinite(qtyNum) && qtyNum > 0) {
        riskUsd = (riskDist / entry) * qtyNum * leverage;
        rewardUsd = (rewardDist / entry) * qtyNum * leverage;
      }
    }
  }

  function switchOrderType(next) {
    setOrderType(next);
    setMsg(null);
    if (next === 'limit' && !limitPrice && previewPrice) setLimitPrice(String(previewPrice));
  }

  function applyPriceToLimit() {
    if (previewPrice) setLimitPrice(String(previewPrice));
  }

  async function handlePlace() {
    if (validation) {
      setMsg({ ok: false, text: validation });
      return;
    }
    setPlacing(true);
    setMsg(null);
    try {
      const d = await api.post(`/api/challenge/${challengeId}/trade/place`, {
        symbol: symbol.trim().toUpperCase(),
        side,
        orderType,
        limitPrice: orderType === 'limit' ? limitNum : undefined,
        quantity: qtyNum,
        leverage,
        sl: slNum,
        tp: tpNum,
      });
      const isPending = d.trade?.status === 'pending';
      setMsg({
        ok: true,
        text: isPending
          ? `Limit order placed at $${fmtPrice(d.trade.limitPrice)}`
          : `Trade placed at $${fmtPrice(d.trade.entryPrice)}`,
      });
      setQty('');
      setSl('');
      setTp('');
      if (orderType === 'limit') setLimitPrice('');
      await onPlaced?.();
    } catch (e) {
      setMsg({ ok: false, text: e.message || 'Could not place trade.' });
    } finally {
      setPlacing(false);
    }
  }

  if (!canTrade) {
    return (
      <aside className="cd-sidebar cd-sidebar-ended">
        <div className="cd-mobile-trade-head">
          <button type="button" className="cd-mobile-back" onClick={onMobileBack}>
            <i className="fa-solid fa-chevron-left" aria-hidden="true" /> Chart
          </button>
          <strong>Place Trade</strong>
          <span className="cd-mobile-trade-pair">{String(symbol || '').replace('USDT', '')}/USDT</span>
        </div>
        <div className="cd-sidebar-title">Place Trade</div>
        <div className="cd-ended-box">
          <i className="fa-solid fa-lock" />
          <strong>Challenge trading locked</strong>
          <span>This challenge has ended. You can still review positions and history, and close any open positions.</span>
        </div>
      </aside>
    );
  }

  return (
    <aside className="cd-sidebar">
      <div className="cd-mobile-trade-head">
        <button type="button" className="cd-mobile-back" onClick={onMobileBack}>
          <i className="fa-solid fa-chevron-left" aria-hidden="true" /> Chart
        </button>
        <strong>Place Trade</strong>
        <span className="cd-mobile-trade-pair">{String(symbol || '').replace('USDT', '')}/USDT</span>
      </div>
      <div className="cd-sidebar-title"><i className="fa-solid fa-bolt" /> Place Trade</div>

      <div className="cd-field">
        <label htmlFor="cd-symbol">Symbol</label>
        <div className="cd-symbol-row">
          <input
            id="cd-symbol"
            type="text"
            value={symbol}
            spellCheck="false"
            autoComplete="off"
            placeholder="BTCUSDT"
            onChange={(e) => onSymbolChange?.(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
          />
          <div className="cd-price-chip">
            {priceLoading ? <i className="fa-solid fa-spinner fa-spin" /> : previewPrice ? `$${fmtPrice(previewPrice)}` : '—'}
          </div>
        </div>
        {priceError && <div className="cd-field-err">{priceError}</div>}
      </div>

      <div className="cd-side-btns">
        <button type="button" aria-pressed={side === 'long'} className={`cd-long-btn${side === 'long' ? ' active' : ''}`} onClick={() => { setSide('long'); setMsg(null); }}>
          <i className="fa-solid fa-arrow-trend-up" /> LONG
        </button>
        <button type="button" aria-pressed={side === 'short'} className={`cd-short-btn${side === 'short' ? ' active' : ''}`} onClick={() => { setSide('short'); setMsg(null); }}>
          <i className="fa-solid fa-arrow-trend-down" /> SHORT
        </button>
      </div>

      <div className="cd-type-row">
        <button type="button" aria-pressed={orderType === 'market'} className={`cd-type-btn${orderType === 'market' ? ' active' : ''}`} onClick={() => switchOrderType('market')}>Market</button>
        <button type="button" aria-pressed={orderType === 'limit'} className={`cd-type-btn${orderType === 'limit' ? ' active' : ''}`} onClick={() => switchOrderType('limit')}>Limit</button>
      </div>

      {orderType === 'limit' && (
        <div className="cd-field">
          <label htmlFor="cd-limit">Limit Price</label>
          <div className="cd-symbol-row">
            <input id="cd-limit" type="number" min="0" step="any" placeholder="0.00" value={limitPrice} onChange={(e) => setLimitPrice(e.target.value)} />
            <button type="button" className="cd-use-market" onClick={applyPriceToLimit}>Market</button>
          </div>
        </div>
      )}

      <div className="cd-field">
        <label htmlFor="cd-qty">Quantity (USDT margin)</label>
        <input id="cd-qty" type="number" placeholder="100" min="1" step="any" value={qty} onChange={(e) => setQty(e.target.value)} />
      </div>

      <div className="cd-field">
        <label htmlFor="cd-lev">Leverage — <span className="cd-lev-val">{leverage}x</span></label>
        <div className="cd-lev-row">
          <input id="cd-lev" type="range" min="1" max="125" step="1" aria-label={`Leverage ${leverage}x`} value={leverage} onChange={(e) => setLeverage(Number(e.target.value))} />
          <span className="cd-lev-badge">{leverage}x</span>
        </div>
      </div>

      <div className="cd-two-fields">
        <div className="cd-field">
          <label htmlFor="cd-sl">Stop Loss</label>
          <input id="cd-sl" type="number" placeholder="0.00" step="any" value={sl} onChange={(e) => setSl(e.target.value)} />
        </div>
        <div className="cd-field">
          <label htmlFor="cd-tp">Take Profit</label>
          <input id="cd-tp" type="number" placeholder="0.00" step="any" value={tp} onChange={(e) => setTp(e.target.value)} />
        </div>
      </div>

      <div className="cd-rr-box">
        <div className="cd-rr-row">
          <span>Risk : Reward</span>
          <strong className={riskReward == null ? '' : riskReward >= 1 ? 'good' : 'warn'}>
            {riskReward == null ? '—' : `${riskReward.toFixed(2)} : 1`}
          </strong>
        </div>
        {riskReward != null && riskUsd != null && rewardUsd != null && (
          <div className="cd-rr-sub">
            <span>Risk {fmtMoney(riskUsd, 2)}</span>
            <span>Reward {fmtMoney(rewardUsd, 2)}</span>
          </div>
        )}
      </div>

      {validation && (qty || sl || tp || orderType === 'limit') && !msg?.ok && (
        <div className="cd-validation-hint"><i className="fa-solid fa-circle-info" /> {validation}</div>
      )}

      <button type="button" className={`cd-place-btn ${side}`} disabled={placing || Boolean(validation)} onClick={handlePlace}>
        {placing
          ? <><i className="fa-solid fa-spinner fa-spin" /> Placing…</>
          : <>{side === 'long' ? <i className="fa-solid fa-arrow-trend-up" /> : <i className="fa-solid fa-arrow-trend-down" />} Place {orderType === 'limit' ? 'Limit' : ''} {side === 'long' ? 'Long' : 'Short'}</>}
      </button>
      {msg && (
        <div className={`cd-place-msg ${msg.ok ? 'ok' : 'err'}`} role="status">
          <i className={`fa-solid ${msg.ok ? 'fa-circle-check' : 'fa-circle-exclamation'}`} /> {msg.text}
        </div>
      )}
    </aside>
  );
}

export default function ChallengeDetail() {
  const { id } = useParams();
  const { confirm, alert: notify } = useConfirm();
  const [challenge, setChallenge] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('open');
  const [openTrades, setOpenTrades] = useState([]);
  const [pendingTrades, setPendingTrades] = useState([]);
  const [priceMap, setPriceMap] = useState({});
  const [historyTrades, setHistoryTrades] = useState([]);
  const [dailyPnl, setDailyPnl] = useState(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyError, setDailyError] = useState('');
  // One pair drives both the chart and the order ticket. The chart only
  // follows a complete valid symbol (not every keystroke in the ticket input).
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [chartSymbol, setChartSymbol] = useState('BTCUSDT');
  const handleSymbolChange = useCallback((next) => {
    const clean = String(next || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    setSymbol(clean);
    if (SYMBOL_RE.test(clean)) setChartSymbol(clean);
  }, []);
  const [busyTradeId, setBusyTradeId] = useState('');
  // Phones: chart page and order ticket page are separate (like the Terminal).
  const [mobileTradeOpen, setMobileTradeOpen] = useState(false);

  // Go to chart opens at the top of the workspace, whichever page we came from.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const loadChallenge = useCallback(async () => {
    const d = await api.get(`/api/challenge/${id}`);
    if (!d.ok) throw new Error(d.error || 'Failed to load challenge');
    setChallenge(d.challenge);
    return d.challenge;
  }, [id]);

  const loadTrades = useCallback(async () => {
    const d = await api.get(`/api/challenge/${id}/trades`);
    if (!d.ok) return;
    setHistoryTrades((d.trades || []).filter((t) => t.status === 'closed'));
  }, [id]);

  const refreshOpenPositions = useCallback(async ({ silent = false } = {}) => {
    try {
      const d = await api.get(`/api/challenge/${id}/trades/open`);
      if (!d.ok) return;
      setOpenTrades(d.trades || []);
      setPendingTrades(d.pending || []);
      setPriceMap(d.prices || {});
    } catch (e) {
      if (!silent) throw e;
    }
  }, [id]);

  const loadDailyPnl = useCallback(async () => {
    setDailyLoading(true);
    setDailyError('');
    try {
      const d = await api.get(`/api/challenge/${id}/daily-pnl`);
      if (!d.ok) throw new Error(d.error || 'Failed to load daily P&L');
      setDailyPnl(d.data || []);
    } catch (e) {
      setDailyError(e.message || 'Failed to load daily P&L.');
    } finally {
      setDailyLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    let openTimer;
    let challengeTimer;
    setChallenge(null);
    setError('');
    setLoading(true);
    setTab('open');
    setMobileTradeOpen(false);
    setOpenTrades([]);
    setPendingTrades([]);
    setHistoryTrades([]);
    setPriceMap({});
    setDailyPnl(null);
    setDailyError('');

    (async () => {
      try {
        await loadChallenge();
      } catch (e) {
        if (!cancelled) {
          setError(e.message || 'Failed to load challenge.');
          setLoading(false);
        }
        return;
      }
      if (cancelled) return;
      await Promise.all([
        loadTrades().catch(() => {}),
        refreshOpenPositions({ silent: true }).catch(() => {}),
      ]);
      if (!cancelled) setLoading(false);
    })();

    openTimer = setInterval(() => {
      if (!cancelled) refreshOpenPositions({ silent: true }).catch(() => {});
    }, 10000);
    challengeTimer = setInterval(() => {
      if (!cancelled) loadChallenge().catch(() => {});
    }, 60000);

    return () => {
      cancelled = true;
      clearInterval(openTimer);
      clearInterval(challengeTimer);
    };
  }, [id, loadChallenge, loadTrades, refreshOpenPositions]);

  function openMobileTrade() {
    setMobileTradeOpen(true);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function closeMobileTrade() {
    setMobileTradeOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function switchTab(next) {
    setTab(next);
    if (next === 'pnl') loadDailyPnl();
    if (next === 'open') refreshOpenPositions({ silent: true }).catch(() => {});
    if (next === 'history') loadTrades().catch(() => {});
  }

  async function handleClose(tradeId) {
    const ok = await confirm({
      title: 'Close this position?',
      message: 'The position will be closed at the current market price and moved to trade history.',
      confirmLabel: 'Close position',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyTradeId(tradeId);
    try {
      const d = await api.post(`/api/challenge/${id}/trade/close`, { tradeId });
      if (!d.ok) throw new Error(d.error || 'Close failed');
      if (d.challenge) setChallenge(d.challenge);
      else if (d.metrics) setChallenge((c) => (c ? { ...c, ...d.metrics } : c));
      await Promise.all([
        loadTrades().catch(() => {}),
        refreshOpenPositions({ silent: true }).catch(() => {}),
        loadDailyPnl().catch(() => {}),
      ]);
    } catch (e) {
      notify({ title: 'Could not close the position', message: e.message || 'Close failed' });
    } finally {
      setBusyTradeId('');
    }
  }

  async function handleCancel(tradeId) {
    const ok = await confirm({
      title: 'Cancel this limit order?',
      message: 'The pending order will be removed and will not be filled.',
      confirmLabel: 'Cancel order',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyTradeId(tradeId);
    try {
      const d = await api.post(`/api/challenge/${id}/trade/cancel`, { tradeId });
      if (!d.ok) throw new Error(d.error || 'Cancel failed');
      await refreshOpenPositions({ silent: true });
    } catch (e) {
      notify({ title: 'Could not cancel the order', message: e.message || 'Cancel failed' });
    } finally {
      setBusyTradeId('');
    }
  }

  async function handlePlaced() {
    await Promise.all([
      refreshOpenPositions({ silent: true }).catch(() => {}),
      loadTrades().catch(() => {}),
    ]);
    setTab('open');
  }

  // Single open position on the chart symbol drives the Entry/TP/SL pills
  // (null with multiple legs — edit those in the positions tab).
  const chartTrades = openTrades.filter((t) => String(t.symbol).toUpperCase() === chartSymbol);
  const chartTrade = chartTrades.length === 1 ? chartTrades[0] : null;
  const chartMark = chartTrade ? (Number(priceMap[chartTrade.symbol]) || Number(chartTrade.entryPrice) || 0) : 0;
  const chartPosition = chartTrade ? {
    symbol: chartTrade.symbol,
    side: chartTrade.side,
    entryPrice: Number(chartTrade.entryPrice) || 0,
    sl: Number(chartTrade.sl) || 0,
    tp: Number(chartTrade.tp) || 0,
    size: (Number(chartTrade.quantity) || 0) * (Number(chartTrade.leverage) || 1) / (Number(chartTrade.entryPrice) || 1),
    leverage: Number(chartTrade.leverage) || 1,
    positionIM: Number(chartTrade.quantity) || 0,
    markPrice: chartMark,
    unrealisedPnl: chartTrade.entryPrice > 0
      ? ((chartMark - chartTrade.entryPrice) / chartTrade.entryPrice)
        * (Number(chartTrade.quantity) || 0) * (Number(chartTrade.leverage) || 1)
        * (chartTrade.side === 'long' ? 1 : -1)
      : 0,
  } : null;

  async function updateChartProtection({ sl, tp }) {
    if (!chartTrade) throw new Error('No single open position on this symbol — edit SL/TP in the positions tab.');
    const body = { tradeId: chartTrade._id };
    if (sl !== undefined) body.sl = sl;
    if (tp !== undefined) body.tp = tp;
    const d = await api.post(`/api/challenge/${id}/trade/protection`, body);
    if (!d.ok) throw new Error(d.error || 'Could not update SL/TP');
    await refreshOpenPositions({ silent: true }).catch(() => {});
  }

  async function closeChartPosition() {
    if (!chartTrade) throw new Error('No single open position on this symbol — close it in the positions tab.');
    // ScanrChart already confirmed; close directly without a second popup.
    const d = await api.post(`/api/challenge/${id}/trade/close`, { tradeId: chartTrade._id });
    if (!d.ok) throw new Error(d.error || 'Close failed');
    if (d.challenge) setChallenge(d.challenge);
    else if (d.metrics) setChallenge((c) => (c ? { ...c, ...d.metrics } : c));
    await Promise.all([
      loadTrades().catch(() => {}),
      refreshOpenPositions({ silent: true }).catch(() => {}),
      loadDailyPnl().catch(() => {}),
    ]);
  }

  if (loading) {
    return (
      <div className="cd-page">
        <div className="cd-loading"><i className="fa-solid fa-spinner fa-spin" /> Loading challenge…</div>
      </div>
    );
  }

  if (error || !challenge) {
    return (
      <div className="cd-page">
        <div className="cd-error-card">
          <i className="fa-solid fa-triangle-exclamation" />
          <strong>Could not load this challenge</strong>
          <span>{error || 'Challenge not found.'}</span>
          <div className="cd-error-actions">
            <Link className="cd-back" to="/challenge"><i className="fa-solid fa-arrow-left" /> Back to Challenges</Link>
            <button type="button" className="cd-retry-btn" onClick={() => { window.location.reload(); }}><i className="fa-solid fa-rotate" /> Retry</button>
          </div>
        </div>
      </div>
    );
  }

  const status = challengeStatus(challenge);
  const statusMeta = STATUS_META[status] || STATUS_META['on-track'];
  const canTrade = challenge.status === 'active' && !isChallengeExpired(challenge);

  return (
    <div className={`cd-page${mobileTradeOpen ? ' mobile-trade-open' : ''}`}>
      <div className="cd-topbar">
        <Link className="cd-back" to={`/challenge/${challenge._id}`}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> Summary</Link>
        <div className="cd-topbar-title">
          <strong>{challenge.title || 'Challenge'}</strong>
          <span>{fmtMoney(challenge.accountSize)} · {Number(challenge.profitTargetPct) || 0}% target</span>
        </div>
        <span className={`cd-badge ${status}`}>
          <i className={`fa-solid ${statusMeta.icon}`} aria-hidden="true" /> {statusMeta.label}
        </span>
      </div>

      <div className="cd-layout">
        <div className="cd-left">
          <ChallengeChart
            symbol={chartSymbol}
            onSymbolChange={handleSymbolChange}
            position={chartPosition}
            onUpdateProtection={updateChartProtection}
            onClosePosition={closeChartPosition}
            onProtectionNotice={(message, isError) => notify({ title: isError ? 'Chart position' : 'SL/TP updated', message })}
          />

          <div className="cd-tabs" role="tablist" aria-label="Challenge positions and history">
            <button type="button" role="tab" aria-selected={tab === 'open'} className={`cd-tab${tab === 'open' ? ' active' : ''}`} onClick={() => switchTab('open')}>
              Open Positions {openTrades.length + pendingTrades.length > 0 && <span className="cd-tab-count">{openTrades.length + pendingTrades.length}</span>}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'history'} className={`cd-tab${tab === 'history' ? ' active' : ''}`} onClick={() => switchTab('history')}>
              Trade History {historyTrades.length > 0 && <span className="cd-tab-count">{historyTrades.length}</span>}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'pnl'} className={`cd-tab${tab === 'pnl' ? ' active' : ''}`} onClick={() => switchTab('pnl')}>
              Daily PnL
            </button>
          </div>

          <div className="cd-tab-content">
            {tab === 'open' && (
              <OpenPositionsTab
                trades={openTrades}
                pending={pendingTrades}
                priceMap={priceMap}
                onClose={handleClose}
                onCancel={handleCancel}
                busyId={busyTradeId}
              />
            )}
            {tab === 'history' && <HistoryTab trades={historyTrades} />}
            {tab === 'pnl' && (
              dailyLoading && dailyPnl === null ? (
                <div className="cd-tbl-empty"><i className="fa-solid fa-spinner fa-spin" /> Loading daily P&L…</div>
              ) : dailyError ? (
                <div className="cd-tbl-empty cd-error-text">
                  <i className="fa-solid fa-triangle-exclamation" /> {dailyError}
                  <button type="button" className="cd-retry-btn" onClick={loadDailyPnl}>Retry</button>
                </div>
              ) : !dailyPnl || !dailyPnl.length ? (
                <div className="cd-tbl-empty"><i className="fa-regular fa-chart-bar" /> No daily P&L yet</div>
              ) : (
                <>
                  <div className="cd-pnl-summary">
                    <span>Total P&L <strong className={Number(challenge.totalPnl) >= 0 ? 'green' : 'red'}>{fmtSignedMoney(challenge.totalPnl)}</strong></span>
                    <span>Best day <strong className="green">{fmtSignedMoney(Math.max(0, ...dailyPnl.map((d) => d.pnl)))}</strong></span>
                    <span>Worst day <strong className="red">{fmtSignedMoney(Math.min(0, ...dailyPnl.map((d) => d.pnl)))}</strong></span>
                  </div>
                  <PnlChart data={dailyPnl} />
                </>
              )
            )}
          </div>
        </div>

        <OrderForm
          challengeId={id}
          canTrade={canTrade}
          symbol={symbol}
          onPlaced={handlePlaced}
          onSymbolChange={handleSymbolChange}
          onMobileBack={closeMobileTrade}
        />
      </div>

      {/* Phones only: opens the separate order ticket page. */}
      <div className="cd-mobile-tradebar">
        <button type="button" className="cd-mobile-tradebtn primary" onClick={openMobileTrade}>
          <i className="fa-solid fa-right-left" aria-hidden="true" /> Trade
        </button>
      </div>
    </div>
  );
}
