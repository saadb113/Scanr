import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import './altradyTicket.css';
import {
  ENTRY_TYPE_LABEL, buildPlanPayload, capOf, defaultForm, fmtMoney, fmtNum, fmtPct, fmtPx, fmtQty, fmtSigned,
  newActionKey,
} from '../smartOrders/smartOrderUi';

// Altrady-style order ticket embedded in the Terminal order form. There is no
// separate "Smart Order" tab: Limit / Market / Ladder are the order types, and
// every ticket carries take-profit ladder, trailing exits, stop loss, OCO
// protection, stop-loss timeout and start/expiry controls, exactly like the
// Altrady trade panel. Scanr Demo fills are executed by the Smart Order engine.

const BUILTIN_PRESETS = [
  { id: 'scalp', name: 'Scalp', desc: 'Tight stop, two quick targets', slPct: 0.5, tps: [{ offsetPct: 0.8, size: 50 }, { offsetPct: 1.5, size: 50 }], be: true, ts: null, ttp: null },
  { id: 'intraday', name: 'Intraday', desc: 'Balanced two-target plan + trailing stop', slPct: 1.2, tps: [{ offsetPct: 2, size: 50 }, { offsetPct: 3.5, size: 50 }], be: true, ts: { distancePct: 0.8, activationProfitPct: 1.5 }, ttp: null },
  { id: 'swing', name: 'Swing', desc: 'Wider stop, trailing runner', slPct: 3, tps: [{ offsetPct: 4, size: 50 }, { offsetPct: 8, size: 50 }], be: true, ts: { distancePct: 2, activationProfitPct: 4 }, ttp: { pct: 30, activationProfitPct: 5, trailPct: 1.5 } },
];
const STORAGE_KEY = 'scanr.terminal.altradyPresets.v1';
const PERCENT_CHIPS = [5, 10, 15, 25, 50, 100];
const TP_SIZE_CHIPS = [10, 25, 50, 100];
const SL_OFFSET_CHIPS = [1, 2, 3, 5, 10];

function initialForm({ assetClass, market, symbol, side, leverage }) {
  const base = defaultForm(assetClass);
  return {
    ...base,
    assetClass: assetClass === 'forex' ? 'forex' : 'crypto',
    market: assetClass === 'forex' ? 'forex' : (market === 'spot' ? 'spot' : 'futures'),
    symbol: String(symbol || '').toUpperCase(),
    side: side === 'short' ? 'short' : 'long',
    leverage: String(leverage || (assetClass === 'forex' ? 10 : 5)),
    name: '', notes: '', tags: '',
  };
}

function loadSavedPresets() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 8) : [];
  } catch (_) { return []; }
}

function readLocalDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Check({ checked, onChange, label, disabled, title, className = '' }) {
  return (
    <label className={`alt-check ${className}`} title={title || ''}>
      <input type="checkbox" checked={checked} onChange={(e) => !disabled && onChange(e.target.checked)} disabled={disabled} />
      <span>{label}</span>
    </label>
  );
}

function timeShort(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function Toggle({ checked, onChange, label, tone = 'tp', disabled }) {
  return (
    <label className={`alt-toggle-row tone-${tone}${disabled ? ' is-disabled' : ''}`}>
      <input
        type="checkbox"
        className="alt-toggle"
        checked={checked}
        disabled={disabled}
        onChange={(e) => { if (!disabled) onChange(e.target.checked); }}
      />
      <span className="alt-sec-icon"><i className={`fa-solid ${tone === 'tp' ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'}`} aria-hidden="true" /></span>
      <b>{label}</b>
    </label>
  );
}

function SideMetric({ label, value, tone, sub }) {
  return (
    <div className="alt-metric">
      <small>{label}</small>
      <b className={tone || ''}>{value}</b>
      {sub && <em>{sub}</em>}
    </div>
  );
}

export default function AltradyOrderTicket({
  assetClass = 'crypto', market = 'futures', symbol = '', side = 'long', leverage = 5, livePrice = 0,
  onCreated, onToast,
}) {
  const [form, setForm] = useState(() => initialForm({ assetClass, market, symbol, side, leverage }));
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submitErrors, setSubmitErrors] = useState([]);
  const [presetOpen, setPresetOpen] = useState(false);
  const [savedPresets, setSavedPresets] = useState(loadSavedPresets);
  const [timingOpen, setTimingOpen] = useState(null);
  const seqRef = useRef(0);
  const keyRef = useRef(newActionKey('order'));
  const presetRef = useRef(null);
  const tpValueRef = useRef(0);
  const autoPriceRef = useRef(false);

  const patch = (p) => setForm((prev) => ({ ...prev, ...p }));
  const patchEntry = (p) => setForm((prev) => ({ ...prev, entry: { ...prev.entry, ...p } }));
  const patchLevel = (idx, p) => setForm((prev) => ({ ...prev, entry: { ...prev.entry, levels: prev.entry.levels.map((lv, i) => (i === idx ? { ...lv, ...p } : lv)) } }));
  const patchTp = (idx, p) => setForm((prev) => ({ ...prev, takeProfits: prev.takeProfits.map((tp, i) => (i === idx ? { ...tp, ...p } : tp)) }));

  const payload = useMemo(() => buildPlanPayload(form), [form]);
  const fx = form.assetClass === 'forex';
  const cap = capOf(preview, form.assetClass, form.market);
  const previewData = preview?.preview || null;
  const ocoOn = form.oco !== false;
  const tpOn = ocoOn && form.tpEnabled !== false;
  const refPrice = form.entry.type === 'limit' ? (Number(form.entry.price) || Number(livePrice) || 0) : (Number(livePrice) || 0);
  const plannedQty = Number(previewData?.plannedQty) || 0;
  const totalValue = previewData ? Number(previewData.notional) || 0 : (refPrice > 0 ? refPrice * (Number(form.quantity) || 0) : 0);
  const tpSum = form.takeProfits.reduce((s, tp) => s + (Number(tp.value) || 0), 0);
  const ttpAlloc = tpOn && form.ttpEnabled && form.tpMode !== 'qty' ? (Number(form.ttpPct) || 0) : 0;
  const ladderSum = form.entry.levels.reduce((s, lv) => s + (Number(lv.pct) || 0), 0);
  const available = Number(preview?.availableBalance) || 0;

  // Like Altrady, start with the live price in the limit field; the user can
  // overwrite it once and it is not re-filled until the ticket remounts.
  useEffect(() => {
    if (autoPriceRef.current) return;
    if (form.entry.type === 'limit' && !form.entry.price && Number(livePrice) > 0) {
      autoPriceRef.current = true;
      setForm((prev) => ({ ...prev, entry: { ...prev.entry, price: String(livePrice) } }));
    }
  }, [livePrice, form.entry.type, form.entry.price]);

  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setPreviewLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/api/smart-orders/preview', payload, { signal: controller.signal });
        if (seq === seqRef.current) setPreview(res);
      } catch (e) {
        if (e.code !== 'ABORTED' && seq === seqRef.current) setPreview({ ok: false, errors: [e.message || 'Preview failed.'], warnings: [], preview: null, capabilities: capOf(null, assetClass, market), constraints: null, mark: null });
      } finally {
        if (seq === seqRef.current) setPreviewLoading(false);
      }
    }, 420);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [payload, assetClass, market]);

  useEffect(() => {
    if (!presetOpen) return undefined;
    const onDoc = (e) => { if (presetRef.current && !presetRef.current.contains(e.target)) setPresetOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setPresetOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [presetOpen]);

  const errors = [...new Set([...(preview?.errors || []), ...submitErrors])];
  const warnings = preview?.warnings || [];
  const canSubmit = !!preview?.ok && !previewLoading;

  const addLevel = () => setForm((prev) => (prev.entry.levels.length >= 20 ? prev : { ...prev, entry: { ...prev.entry, levels: [...prev.entry.levels, { price: '', pct: '' }] } }));
  const removeLevel = (idx) => setForm((prev) => (prev.entry.levels.length <= 2 ? prev : { ...prev, entry: { ...prev.entry, levels: prev.entry.levels.filter((_, i) => i !== idx) } }));
  const addTp = () => setForm((prev) => {
    if (prev.takeProfits.length >= 10) return prev;
    const next = [...prev.takeProfits, { price: '', value: '' }];
    tpValueRef.current = next.length - 1;
    return { ...prev, tpEnabled: true, oco: true, takeProfits: next };
  });
  const removeTp = (idx) => setForm((prev) => ({ ...prev, takeProfits: prev.takeProfits.filter((_, i) => i !== idx) }));

  const setEntryType = (type) => patchEntry({ type });

  const applyTotalPercent = (pct) => {
    if (!(refPrice > 0)) { setError('Enter a limit price or wait for the live price before using % sizing.'); return; }
    if (!(available > 0)) { setError('Available balance is not loaded yet.'); return; }
    const total = available * (pct / 100);
    const qty = Math.floor((total / refPrice) * 1e8) / 1e8;
    setError('');
    patch({ sizeMode: 'qty', quantity: String(qty) });
  };

  const onTotalChange = (value) => {
    if (!(refPrice > 0)) return;
    const total = Number(value) || 0;
    const qty = Math.floor((total / refPrice) * 1e8) / 1e8;
    patch({ sizeMode: 'qty', quantity: String(qty) });
  };

  const alignToTick = (value, dir) => {
    const tick = Number(preview?.constraints?.tickSize) || 0;
    if (!(tick > 0)) return Math.round(value * 1e8) / 1e8;
    const steps = dir === 'up' ? Math.ceil(value / tick - 1e-9) : Math.floor(value / tick + 1e-9);
    return Math.round(steps * tick * 1e10) / 1e10;
  };

  const refPriceFor = (f) => (f.entry.type === 'limit' ? (Number(f.entry.price) || Number(livePrice) || 0) : (Number(livePrice) || 0));

  const toggleTakeProfit = (on) => setForm((prev) => {
    const next = {
      ...prev,
      tpEnabled: on,
      ...(on ? { oco: true } : { ttpEnabled: false, tsEnabled: false, beEnabled: false }),
    };
    if (on) {
      const rp = refPriceFor(prev);
      const tps = prev.takeProfits.length ? [...prev.takeProfits] : [{ price: '', value: '100' }];
      if (rp > 0 && !(Number(tps[0].price) > 0)) {
        const price = alignToTick(side === 'long' ? rp * 1.001 : rp * 0.999, side === 'long' ? 'up' : 'down');
        tps[0] = { ...tps[0], price: String(price) };
      }
      if (!(Number(tps[0].value) > 0)) tps[0] = { ...tps[0], value: '100' };
      next.takeProfits = tps;
      next.tpMode = prev.tpMode || 'pct';
    }
    return next;
  });

  const toggleStopLoss = (on) => setForm((prev) => {
    const next = { ...prev, stopLossEnabled: on, unprotectedAck: on ? false : prev.unprotectedAck };
    if (on && !(Number(prev.stopLossPrice) > 0)) {
      const rp = refPriceFor(prev);
      if (rp > 0) next.stopLossPrice = String(alignToTick(side === 'long' ? rp * 0.999 : rp * 1.001, side === 'long' ? 'down' : 'up'));
    }
    return next;
  });

  const resetTicket = () => {
    const fresh = initialForm({ assetClass: form.assetClass, market: form.market, symbol: form.symbol, side: form.side, leverage: form.leverage });
    if (Number(livePrice) > 0) fresh.entry.price = String(livePrice);
    autoPriceRef.current = Number(livePrice) > 0;
    setForm(fresh);
    setError('');
    setSubmitErrors([]);
    setTimingOpen(null);
    setPreview(null);
  };

  const onStopOffset = (pct) => {
    if (!(refPrice > 0)) { setError('Enter a limit price or wait for the live price before using stop offsets.'); return; }
    const raw = side === 'long' ? refPrice * (1 - pct / 100) : refPrice * (1 + pct / 100);
    const price = alignToTick(raw, side === 'long' ? 'down' : 'up');
    setError('');
    patch({ stopLossEnabled: true, stopLossPrice: String(price) });
  };

  const onTpPricePct = (idx, pct) => {
    if (!(refPrice > 0)) { setError('Enter a limit price or wait for the live price before using target offsets.'); return; }
    const raw = side === 'long' ? refPrice * (1 + pct / 100) : refPrice * (1 - pct / 100);
    const price = alignToTick(raw, side === 'long' ? 'up' : 'down');
    setError('');
    patchTp(idx, { price: String(price) });
  };

  const applyPreset = (preset) => {
    if (!(refPrice > 0)) { setError('Enter a limit price or wait for the live price before applying a preset.'); setPresetOpen(false); return; }
    const slPrice = alignToTick(side === 'long' ? refPrice * (1 - preset.slPct / 100) : refPrice * (1 + preset.slPct / 100), side === 'long' ? 'down' : 'up');
    const tps = preset.tps.map((t) => ({
      price: String(alignToTick(side === 'long' ? refPrice * (1 + t.offsetPct / 100) : refPrice * (1 - t.offsetPct / 100), side === 'long' ? 'up' : 'down')),
      value: String(t.size),
    }));
    setForm((prev) => ({
      ...prev,
      oco: true,
      tpEnabled: true,
      tpMode: 'pct',
      takeProfits: tps,
      stopLossEnabled: true,
      stopLossPrice: String(slPrice),
      beEnabled: !!preset.be,
      beTrigger: 'tp',
      beTpIndex: 0,
      beOffsetPct: '0',
      tsEnabled: !!preset.ts,
      tsDistanceType: 'percent',
      tsDistancePct: preset.ts ? String(preset.ts.distancePct) : prev.tsDistancePct,
      tsActivationType: preset.ts ? 'profitPct' : prev.tsActivationType,
      tsActivationProfitPct: preset.ts ? String(preset.ts.activationProfitPct) : prev.tsActivationProfitPct,
      ttpEnabled: !!preset.ttp,
      ttpPct: preset.ttp ? String(preset.ttp.pct) : prev.ttpPct,
      ttpActivationMode: preset.ttp ? 'profitPct' : prev.ttpActivationMode,
      ttpActivationProfitPct: preset.ttp ? String(preset.ttp.activationProfitPct) : prev.ttpActivationProfitPct,
      ttpTrailPct: preset.ttp ? String(preset.ttp.trailPct) : prev.ttpTrailPct,
    }));
    setError('');
    setPresetOpen(false);
  };

  const saveCurrentPreset = () => {
    if (!(refPrice > 0)) { setError('Enter a limit price or wait for the live price before saving a preset.'); setPresetOpen(false); return; }
    const slPct = Number(form.stopLossPrice) > 0 ? Math.abs((refPrice - Number(form.stopLossPrice)) / refPrice) * 100 : 1;
    const tps = form.takeProfits.filter((tp) => Number(tp.price) > 0 && Number(tp.value) > 0).map((tp) => ({
      offsetPct: Math.abs((Number(tp.price) - refPrice) / refPrice) * 100,
      size: Number(tp.value) || 50,
    }));
    const preset = {
      id: `custom-${Date.now().toString(36)}`,
      name: `Custom ${savedPresets.length + 1}`,
      desc: 'Saved from this ticket',
      slPct: Math.round(slPct * 1000) / 1000,
      tps: tps.length ? tps : [{ offsetPct: 1, size: 100 }],
      be: !!form.beEnabled,
      ts: form.tsEnabled && form.tsDistanceType === 'percent' ? { distancePct: Number(form.tsDistancePct) || 1, activationProfitPct: Number(form.tsActivationProfitPct) || 2 } : null,
      ttp: form.ttpEnabled ? { pct: Number(form.ttpPct) || 30, activationProfitPct: Number(form.ttpActivationProfitPct) || 3, trailPct: Number(form.ttpTrailPct) || 1 } : null,
    };
    const next = [...savedPresets, preset].slice(-8);
    setSavedPresets(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch (_) { /* storage may be blocked */ }
    setPresetOpen(false);
  };

  const submit = async () => {
    setError('');
    setSubmitErrors([]);
    if (!canSubmit) {
      setError('Fix the highlighted validation errors before placing the order.');
      return;
    }
    setSubmitting(true);
    try {
      const key = keyRef.current;
      const res = await api.post('/api/smart-orders', { ...buildPlanPayload(form), clientOrderId: key }, {
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      });
      keyRef.current = newActionKey('order');
      onToast?.('Order placed with protection - tracking it in Open Orders.', true);
      onCreated?.(res.order, 'create');
      const fresh = initialForm({ assetClass: form.assetClass, market: form.market, symbol: form.symbol, side: form.side, leverage: form.leverage });
      if (Number(livePrice) > 0) fresh.entry.price = String(livePrice);
      autoPriceRef.current = Number(livePrice) > 0;
      setForm(fresh);
      setSubmitErrors([]);
    } catch (e) {
      setError(e.message || 'Could not place the order.');
      setSubmitErrors(e.data?.errors || []);
    } finally {
      setSubmitting(false);
    }
  };

  const baseLabel = fx ? String(symbol || '').split('_')[0] : String(symbol || '').replace(/USDT$|USDC$|BUSD$/, '');
  const submitLabel = `${side === 'long' ? 'Buy' : 'Sell'} ${baseLabel || (fx ? 'pair' : 'asset')}`;
  const tpExpected = (previewData?.tpLines || []).reduce((s, t) => s + (Number(t.reward) || 0), 0);
  const maxTpQty = Math.max(0, ...(previewData?.tpLines || []).map((t) => Number(t.qty) || 0));

  return (
    <div className="alt-ticket">
      <div className="alt-type-row">
        <div className="alt-type-tabs" role="tablist" aria-label="Order type">
          {['limit', 'market', 'ladder'].map((t) => (
            <button key={t} type="button" role="tab" aria-selected={form.entry.type === t} className={form.entry.type === t ? 'active' : ''} onClick={() => setEntryType(t)}>
              {ENTRY_TYPE_LABEL[t]}
            </button>
          ))}
        </div>
        <div className="alt-preset-wrap" ref={presetRef}>
          <button type="button" className={`alt-preset-btn${presetOpen ? ' open' : ''}`} onClick={() => setPresetOpen((v) => !v)} aria-expanded={presetOpen}>
            <i className="fa-solid fa-sliders" aria-hidden="true" /> Presets
          </button>
          {presetOpen && (
            <div className="alt-preset-menu" role="menu">
              <div className="alt-preset-menu-head">Smart order presets</div>
              {BUILTIN_PRESETS.map((p) => (
                <button key={p.id} type="button" role="menuitem" className="alt-preset-item" onClick={() => applyPreset(p)}>
                  <b>{p.name}</b><small>{p.desc}</small>
                </button>
              ))}
              {savedPresets.length > 0 && <div className="alt-preset-sep">Saved</div>}
              {savedPresets.map((p) => (
                <button key={p.id} type="button" role="menuitem" className="alt-preset-item" onClick={() => applyPreset(p)}>
                  <b>{p.name}</b><small>{p.desc}</small>
                </button>
              ))}
              <div className="alt-preset-sep" />
              <button type="button" role="menuitem" className="alt-preset-item save" onClick={saveCurrentPreset}>
                <b><i className="fa-regular fa-bookmark" aria-hidden="true" /> Save current as preset</b>
                <small>Stores SL, TP ladder, break-even and trailing settings</small>
              </button>
            </div>
          )}
        </div>
      </div>

      {form.entry.type === 'limit' && (
        <label className="alt-field alt-price-field">
          <span>Price <em>live {fmtPx(livePrice)}</em></span>
          <div className="alt-input-wrap">
            <input type="number" step="any" min="0" value={form.entry.price} onChange={(e) => patchEntry({ price: e.target.value })} placeholder={livePrice > 0 ? String(livePrice) : '0.00'} />
            <i className="fa-solid fa-pen" aria-hidden="true" />
          </div>
        </label>
      )}

      {form.entry.type === 'ladder' && (
        <div className="alt-subcard">
          <div className="alt-subhead">
            <span>Ladder entry levels</span>
            <span className={`alt-chip${Math.abs(ladderSum - 100) < 0.01 ? ' ok' : ' bad'}`}>Total {fmtPct(ladderSum, 2)}</span>
          </div>
          <div className="alt-ladder-row alt-ladder-head"><span>#</span><span>Price</span><span>Size</span><span /></div>
          {form.entry.levels.map((lv, idx) => (
            <div className="alt-ladder-row" key={idx}>
              <span className="alt-idx">{idx + 1}</span>
              <input type="number" step="any" min="0" placeholder="Price" value={lv.price} onChange={(e) => patchLevel(idx, { price: e.target.value })} aria-label={`Ladder level ${idx + 1} price`} />
              <div className="alt-suffix"><input type="number" step="any" min="0" placeholder="Percent" value={lv.pct} onChange={(e) => patchLevel(idx, { pct: e.target.value })} aria-label={`Ladder level ${idx + 1} percent`} /><span>%</span></div>
              <button type="button" className="alt-x" onClick={() => removeLevel(idx)} disabled={form.entry.levels.length <= 2} aria-label={`Remove level ${idx + 1}`}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
            </div>
          ))}
          <button type="button" className="alt-add" onClick={addLevel} disabled={form.entry.levels.length >= 20}><i className="fa-solid fa-plus" aria-hidden="true" /> Add ladder level</button>
          <small className="alt-hint">Ladder percentages must total 100%. Each level is one leg of the same position.</small>
        </div>
      )}

      <div className="alt-amount-block">
        <div className="alt-amount-head">
          <span>Amount</span>
          <div className="alt-size-mode">
            <button type="button" className={form.sizeMode === 'qty' ? 'active' : ''} onClick={() => patch({ sizeMode: 'qty' })}>Amount</button>
            <button type="button" className={form.sizeMode === 'risk' ? 'active' : ''} onClick={() => patch({ sizeMode: 'risk' })}>Risk %</button>
          </div>
        </div>
        {form.sizeMode === 'qty' ? (
          <>
            <div className="alt-input-wrap alt-amount-input">
              <input type="number" step="any" min="0" value={form.quantity} onChange={(e) => patch({ quantity: e.target.value })} placeholder={fx ? 'Units' : `Amount to ${side === 'long' ? 'buy' : 'sell'}`} />
              <span>{fx ? 'units' : baseLabel || 'qty'}</span>
            </div>
            <div className="alt-total-line">
              <span>Total</span>
              <div className="alt-input-wrap alt-total-input">
                <input type="number" step="any" min="0" value={totalValue > 0 ? String(Math.round(totalValue * 100) / 100) : ''} onChange={(e) => onTotalChange(e.target.value)} placeholder="Order total" aria-label="Order total" />
                <span>USD</span>
              </div>
              {previewData?.blendedRR != null && <span className="alt-rr" title="Reward to risk"><i className="fa-solid fa-scale-balanced" aria-hidden="true" /> R:R <b>1:{fmtNum(previewData.blendedRR, 2)}</b></span>}
            </div>
            <div className="alt-chips">
              {PERCENT_CHIPS.map((pct) => (
                <button type="button" key={pct} onClick={() => applyTotalPercent(pct)} title={`${pct}% of available balance`}>{pct}%</button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="alt-risk-row">
              <div className="alt-suffix alt-risk-input"><input type="number" step="any" min="0" max="100" value={form.riskPct} onChange={(e) => patch({ riskPct: e.target.value, riskAmount: '' })} placeholder="1" /><span>% of balance at risk</span></div>
              <div className="alt-suffix"><input type="number" step="any" min="0" value={form.riskAmount} onChange={(e) => patch({ riskAmount: e.target.value })} placeholder="or fixed $" /><span>USD</span></div>
            </div>
            <small className="alt-hint">Position size is calculated from the distance to your stop loss. {previewData ? `Plan: ${fmtQty(previewData.plannedQty)} ${fx ? 'units' : baseLabel}.` : ''}</small>
          </>
        )}
        {cap.leverage && (
          <div className="alt-lev-line">
            <span>Leverage <em>max {cap.maxLeverage}x</em></span>
            <div className="alt-lev-input"><input type="number" min="1" max={cap.maxLeverage || 1} step="1" value={form.leverage} onChange={(e) => patch({ leverage: e.target.value })} aria-label="Leverage" /><b>x</b></div>
          </div>
        )}
      </div>

      {!fx && form.entry.type === 'limit' && (
        <div className="alt-tif-inline">
          <Check checked={form.entry.postOnly} onChange={(v) => patchEntry({ postOnly: v })} disabled={!cap.postOnly} label={cap.postOnly ? 'Post-only' : 'Post-only unavailable'} />
        </div>
      )}

      {/* -------------------------------------------------- take profit */}
      <div className={`alt-section alt-tp-section${tpOn ? '' : ' is-off'}`}>
        <div className="alt-sec-head">
          <Toggle checked={tpOn} onChange={toggleTakeProfit} disabled={!ocoOn} label="Take profit" tone="tp" />
          {tpOn && <span className="alt-sec-meta">{form.takeProfits.length} target{form.takeProfits.length === 1 ? '' : 's'} - {form.tpMode === 'pct' ? `${fmtNum(tpSum + ttpAlloc, 2)}% allocated` : `qty ${fmtQty(tpSum)}`}</span>}
        </div>
        {!ocoOn && <div className="alt-off-note">OCO is off - stop loss only. Turn OCO bracket protection on to add take-profit targets.</div>}
        {tpOn && (
          <>
            <div className="alt-tp-mode">
              <button type="button" className={form.tpMode === 'pct' ? 'active' : ''} onClick={() => patch({ tpMode: 'pct' })}>% of filled</button>
              <button type="button" className={form.tpMode === 'qty' ? 'active' : ''} onClick={() => patch({ tpMode: 'qty' })}>Explicit qty</button>
            </div>
            <div className="alt-tp-row alt-tp-head"><span>#</span><span>Price</span><span>Size</span><span /></div>
            {form.takeProfits.map((tp, idx) => (
              <div className="alt-tp-row" key={idx} onFocus={() => { tpValueRef.current = idx; }}>
                <span className="alt-idx">{idx + 1}</span>
                <div className="alt-tp-price">
                  <input type="number" step="any" min="0" placeholder={refPrice > 0 ? String(alignToTick(side === 'long' ? refPrice * 1.001 : refPrice * 0.999, side === 'long' ? 'up' : 'down')) : 'Target price'} value={tp.price} onChange={(e) => patchTp(idx, { price: e.target.value })} aria-label={`Take profit ${idx + 1} price`} />
                  {refPrice > 0 && (
                    <div className="alt-mini-chips">
                      {[0.5, 1, 2, 3].map((p) => <button type="button" key={p} onClick={() => onTpPricePct(idx, p)} title={`${p}% from entry`}>{p}%</button>)}
                    </div>
                  )}
                </div>
                <div className="alt-suffix">
                  <input type="number" step="any" min="0" placeholder={form.tpMode === 'pct' ? 'Size' : 'Qty'} value={tp.value} onChange={(e) => patchTp(idx, { value: e.target.value })} aria-label={`Take profit ${idx + 1} allocation`} />
                  <span>{form.tpMode === 'pct' ? '%' : 'qty'}</span>
                </div>
                <button type="button" className="alt-x" onClick={() => removeTp(idx)} aria-label={`Remove take profit ${idx + 1}`}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </div>
            ))}
            <div className="alt-tp-actions">
              <button type="button" className="alt-add" onClick={addTp} disabled={form.takeProfits.length >= 10}><i className="fa-solid fa-plus" aria-hidden="true" /> Add target</button>
              <span className="alt-target-count">Targets {form.takeProfits.length}/10</span>
            </div>
            <div className="alt-inline-toggles">
              <Check checked={!!form.tsEnabled} onChange={(v) => patch({ tsEnabled: v })} label="Trailing stop" />
              <Check checked={!!form.ttpEnabled} onChange={(v) => patch({ ttpEnabled: v })} label="Trailing TP" />
              <Check checked={!!form.beEnabled} onChange={(v) => patch({ beEnabled: v })} label="Break-even" />
            </div>
            {form.tsEnabled && (
              <div className="alt-mini-grid">
                <label className="alt-field"><span>Trail distance</span>
                  <div className="alt-combo">
                    <select value={form.tsDistanceType} onChange={(e) => patch({ tsDistanceType: e.target.value })}><option value="percent">%</option><option value="price">Price</option></select>
                    {form.tsDistanceType === 'percent'
                      ? <div className="alt-suffix"><input type="number" step="any" min="0" max="99" value={form.tsDistancePct} onChange={(e) => patch({ tsDistancePct: e.target.value })} /><span>%</span></div>
                      : <input type="number" step="any" min="0" value={form.tsDistance} onChange={(e) => patch({ tsDistance: e.target.value })} placeholder="Price" />}
                  </div>
                </label>
                <label className="alt-field"><span>Activation</span><select value={form.tsActivationType} onChange={(e) => patch({ tsActivationType: e.target.value })}><option value="immediate">Immediate</option><option value="price">At price</option><option value="profitPct">At profit %</option></select></label>
                {form.tsActivationType === 'price' && <label className="alt-field"><span>Activation price</span><input type="number" step="any" min="0" value={form.tsActivationPrice} onChange={(e) => patch({ tsActivationPrice: e.target.value })} placeholder="0.00" /></label>}
                {form.tsActivationType === 'profitPct' && <label className="alt-field"><span>Activation profit</span><div className="alt-suffix"><input type="number" step="any" min="0" value={form.tsActivationProfitPct} onChange={(e) => patch({ tsActivationProfitPct: e.target.value })} /><span>%</span></div></label>}
              </div>
            )}
            {form.ttpEnabled && (
              <div className="alt-mini-grid">
                <label className="alt-field"><span>Trail portion</span><div className="alt-suffix"><input type="number" step="any" min="0" max="100" value={form.ttpPct} onChange={(e) => patch({ ttpPct: e.target.value })} /><span>%</span></div></label>
                <label className="alt-field"><span>Activate</span><select value={form.ttpActivationMode} onChange={(e) => patch({ ttpActivationMode: e.target.value })}><option value="price">Price</option><option value="profitPct">Profit %</option></select></label>
                <label className="alt-field"><span>{form.ttpActivationMode === 'price' ? 'Activation price' : 'Activation profit'}</span>
                  {form.ttpActivationMode === 'price'
                    ? <input type="number" step="any" min="0" value={form.ttpActivationPrice} onChange={(e) => patch({ ttpActivationPrice: e.target.value })} placeholder="0.00" />
                    : <div className="alt-suffix"><input type="number" step="any" min="0" value={form.ttpActivationProfitPct} onChange={(e) => patch({ ttpActivationProfitPct: e.target.value })} /><span>%</span></div>}
                </label>
                <label className="alt-field"><span>Trail from high</span><div className="alt-suffix"><input type="number" step="any" min="0" max="99" value={form.ttpTrailPct} onChange={(e) => patch({ ttpTrailPct: e.target.value })} /><span>%</span></div></label>
              </div>
            )}
            {form.beEnabled && (
              <div className="alt-mini-grid">
                <label className="alt-field"><span>Break-even trigger</span><select value={form.beTrigger} onChange={(e) => patch({ beTrigger: e.target.value })}><option value="tp">After a TP fills</option><option value="profitPct">Profit %</option></select></label>
                {form.beTrigger === 'tp'
                  ? <label className="alt-field"><span>After target</span><select value={form.beTpIndex} onChange={(e) => patch({ beTpIndex: Number(e.target.value) })}>{form.takeProfits.map((_, i) => <option key={i} value={i}>TP {i + 1}</option>)}</select></label>
                  : <label className="alt-field"><span>Profit trigger</span><div className="alt-suffix"><input type="number" step="any" min="0" value={form.beProfitPct} onChange={(e) => patch({ beProfitPct: e.target.value })} /><span>%</span></div></label>}
                <label className="alt-field"><span>Offset from entry</span><div className="alt-suffix"><input type="number" step="any" min="0" value={form.beOffsetPct} onChange={(e) => patch({ beOffsetPct: e.target.value })} /><span>%</span></div></label>
              </div>
            )}
            <div className="alt-pnl-line">
              <span>Expected PnL</span>
              <b className={tpExpected >= 0 ? 'pos' : 'neg'}>{fmtSigned(tpExpected)}</b>
            </div>
            {tpSum + ttpAlloc < 99.99 && form.tpMode === 'pct' && <div className="alt-off-note subtle">{fmtNum(100 - tpSum - ttpAlloc, 2)}% unallocated - stays open for trailing or manual exit.</div>}
          </>
        )}
      </div>

      {/* -------------------------------------------------- stop loss */}
      <div className={`alt-section alt-sl-section${form.stopLossEnabled ? '' : ' is-off'}`}>
        <div className="alt-sec-head">
          <Toggle checked={!!form.stopLossEnabled} onChange={toggleStopLoss} label="Stop loss" tone="sl" />
          {form.stopLossEnabled && <span className="alt-sec-meta">Protection: {ocoOn ? 'OCO' : 'SL only'}</span>}
        </div>
        {form.stopLossEnabled ? (
          <>
            <div className="alt-field-row">
              <label className="alt-field alt-grow"><span>Trigger price</span><input type="number" step="any" min="0" value={form.stopLossPrice} onChange={(e) => patch({ stopLossPrice: e.target.value })} placeholder={refPrice > 0 ? String(alignToTick(side === 'long' ? refPrice * 0.999 : refPrice * 1.001, side === 'long' ? 'down' : 'up')) : 'Stop price'} /></label>
              <label className="alt-field alt-protection"><span>Protection</span>
                <select value={ocoOn ? 'oco' : 'sl'} onChange={(e) => { const isOco = e.target.value === 'oco'; patch({ oco: isOco, ...(isOco ? {} : { tpEnabled: false, ttpEnabled: false }) }); }}>
                  <option value="oco">OCO</option>
                  <option value="sl">Stop loss only</option>
                </select>
              </label>
            </div>
            <div className="alt-offset-row">
              <span className="alt-offset-label">Offset</span>
              <div className="alt-chips">
                {SL_OFFSET_CHIPS.map((p) => <button type="button" key={p} onClick={() => onStopOffset(p)} title={`${p}% from entry`}>{side === 'long' ? '-' : '+'}{p}%</button>)}
              </div>
            </div>
            <div className="alt-sl-tail">
              <label className="alt-field alt-sl-timeout"><span>Stop loss timeout <em>min</em></span><div className="alt-suffix"><input type="number" min="0" step="1" value={form.stopTimeoutMinutes} onChange={(e) => patch({ stopTimeoutMinutes: e.target.value })} placeholder="0 = off" /><span>min</span></div></label>
              {previewData?.maxRiskAmount != null && (
                <div className="alt-pnl-line loss alt-sl-loss">
                  <span>Potential loss</span>
                  <b className="neg">-{fmtMoney(previewData.maxRiskAmount)} <em>({fmtPct(previewData.maxRiskPct || 0, 2)})</em></b>
                </div>
              )}
            </div>
            <details className="alt-more">
              <summary>Advanced protection - confirmation, cooldown &amp; stop-limit</summary>
              <div className="alt-more-body">
                <div className="alt-field-row">
                  <label className="alt-field alt-grow"><span>Confirmation</span>
                    <select value={form.confirmMode} onChange={(e) => patch({ confirmMode: e.target.value })}><option value="none">Immediate trigger</option><option value="time">Time held beyond stop</option><option value="candle">Candle close beyond stop</option></select>
                  </label>
                  {form.confirmMode === 'time' && <label className="alt-field alt-protection"><span>Hold for</span><div className="alt-suffix"><input type="number" min="1" value={form.confirmSeconds} onChange={(e) => patch({ confirmSeconds: e.target.value })} /><span>s</span></div></label>}
                  {form.confirmMode === 'candle' && <label className="alt-field alt-protection"><span>Timeframe</span><select value={form.confirmTimeframe} onChange={(e) => patch({ confirmTimeframe: e.target.value })}>{['1m', '5m', '15m', '1h', '4h', '1d'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}</select></label>}
                </div>
                {form.confirmMode !== 'none' && (
                  <div className="alt-field-row">
                    <label className="alt-field alt-grow"><span>Cooldown after failed confirmation</span><div className="alt-suffix"><input type="number" min="0" value={form.confirmCooldown} onChange={(e) => patch({ confirmCooldown: e.target.value })} /><span>sec</span></div></label>
                    <span className="alt-hint alt-grow">Prevents an immediate re-trigger after a wick recovers.</span>
                  </div>
                )}
                <div className="alt-field-row">
                  <Check checked={!!form.stopLimitEnabled} onChange={(v) => patch({ stopLimitEnabled: v })} disabled={!cap.stopLimit} label={cap.stopLimit ? 'Stop-limit exit' : 'Stop-limit not supported on forex demo'} />
                  {form.stopLimitEnabled && cap.stopLimit && <label className="alt-field alt-grow"><span>Stop-limit price</span><input type="number" step="any" min="0" value={form.stopLimitPrice} onChange={(e) => patch({ stopLimitPrice: e.target.value })} placeholder="Limit price" /></label>}
                </div>
              </div>
            </details>
          </>
        ) : (
          <label className="alt-ack-inline">
            <input type="checkbox" checked={!!form.unprotectedAck} onChange={(e) => patch({ unprotectedAck: e.target.checked })} />
            <span>Position will be unprotected - acknowledge risk</span>
          </label>
        )}
      </div>

      {/* -------------------------------------------------- timing */}
      <div className="alt-timing-compact">
        <button type="button" className={`alt-time-btn${form.startAt ? ' has' : ''}`} onClick={() => setTimingOpen(timingOpen === 'start' ? null : 'start')} title="Schedule when this order becomes active">
          <i className="fa-regular fa-calendar" aria-hidden="true" /> Start at{form.startAt ? ` - ${timeShort(form.startAt)}` : ''}
        </button>
        <button type="button" className={`alt-time-btn${form.expEnabled ? ' has' : ''}`} onClick={() => setTimingOpen(timingOpen === 'expire' ? null : 'expire')} title="Expire/cancel unfilled entry orders">
          <i className="fa-solid fa-hourglass-half" aria-hidden="true" /> Expire at{form.expEnabled && form.expExpiresAt ? ` - ${timeShort(form.expExpiresAt)}` : ''}
        </button>
        <button type="button" className={`alt-time-btn${form.expExitPosition ? ' active' : ''}`} disabled={!form.expEnabled} onClick={() => patch({ expExitPosition: !form.expExitPosition })} title="Close the open position at expiry">
          <i className="fa-regular fa-clock" aria-hidden="true" /> Auto close
        </button>
      </div>
      {timingOpen && (
        <div className="alt-timing-input-row">
          {timingOpen === 'start' ? (
            <label className="alt-field alt-grow"><span>Start at <em>order stays inactive until then</em></span><input type="datetime-local" value={form.startAt} onChange={(e) => patch({ startAt: e.target.value })} /></label>
          ) : (
            <label className="alt-field alt-grow"><span>Expire at <em>unfilled entry orders are cancelled</em></span><input type="datetime-local" value={form.expExpiresAt} onChange={(e) => { const v = e.target.value; patch({ expExpiresAt: v, expEnabled: !!v, expType: 'time', expDurationMinutes: '', expExitPosition: v ? form.expExitPosition : false }); }} /></label>
          )}
          <button type="button" className="alt-clear" onClick={() => { if (timingOpen === 'start') patch({ startAt: '' }); else patch({ expExpiresAt: '', expEnabled: false, expExitPosition: false }); setTimingOpen(null); }}>{timingOpen === 'start' ? (form.startAt ? 'Clear' : 'Close') : (form.expEnabled ? 'Clear' : 'Close')}</button>
        </div>
      )}

      {(errors.length > 0 || error) && (
        <div className="alt-messages">
          {errors.length === 1 && <div className="alt-error-line" role="alert"><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /><span>{errors[0]}</span></div>}
          {errors.length > 1 && <div className="alt-errors" role="alert"><b><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> Fix before placing</b><ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
          {error && <div className="alt-error-banner" role="alert">{error}</div>}
        </div>
      )}

      <div className="alt-submit-row">
        <button type="button" className="alt-reset-btn" onClick={resetTicket} title="Reset ticket" aria-label="Reset ticket"><i className="fa-solid fa-rotate-left" aria-hidden="true" /></button>
        <button type="button" className={`alt-submit ${side === 'short' ? 'sell' : 'buy'}`} onClick={submit} disabled={submitting || !canSubmit}>
          {submitting ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Placing...</> : <><i className={`fa-solid fa-arrow-${side === 'long' ? 'up' : 'down'}`} aria-hidden="true" /> {submitLabel}</>}
        </button>
      </div>
      <div className="alt-foot-line">
        <span><i className="fa-solid fa-flask" aria-hidden="true" /> Scanr Demo paper</span>
        <label className="alt-tif-mini">Time in force
          <select value={form.entry.timeInForce} onChange={(e) => patchEntry({ timeInForce: e.target.value })}>
            {(cap.timeInForce || ['GTC']).map((tif) => <option key={tif} value={tif}>{tif}</option>)}
          </select>
        </label>
      </div>

    </div>
  );
}
