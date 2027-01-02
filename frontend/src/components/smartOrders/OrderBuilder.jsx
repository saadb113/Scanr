import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  CANDLE_TFS, CRYPTO_SYMBOLS, FOREX_SYMBOLS, ENTRY_TYPE_LABEL,
  buildPlanPayload, capOf, defaultForm, editPayloadFromForm, fmtMoney, fmtNum, fmtPct, fmtPx, fmtQty,
  fmtSigned, newActionKey, num, orderToForm,
} from './smartOrderUi';

const QUICK_EXPIRY = [30, 120, 240, 1440];

function Section({ icon, title, sub, children, locked }) {
  return (
    <section className={`so-form-section${locked ? ' is-locked' : ''}`}>
      <div className="so-form-section-head">
        <span className="so-form-section-icon"><i className={`fa-solid ${icon}`} aria-hidden="true" /></span>
        <div>
          <h3>{title}</h3>
          {sub && <p>{sub}</p>}
        </div>
      </div>
      <div className="so-form-section-body">{children}</div>
    </section>
  );
}

function Field({ label, hint, children, wide }) {
  return (
    <label className={`so-field${wide ? ' is-wide' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function Segmented({ value, onChange, options, disabled }) {
  return (
    <div className={`so-seg${disabled ? ' is-disabled' : ''}`} role="group">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={value === opt.value ? 'active' : ''}
          onClick={() => !disabled && onChange(opt.value)}
          disabled={disabled || opt.disabled}
          title={opt.title || ''}
        >
          {opt.icon && <i className={`fa-solid ${opt.icon}`} aria-hidden="true" />}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function Switch({ checked, onChange, label, hint, disabled }) {
  return (
    <label className={`so-switch-row${disabled ? ' is-disabled' : ''}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className={`so-switch${checked ? ' on' : ''}`}
        onClick={() => !disabled && onChange(!checked)}
        disabled={disabled}
      >
        <span />
      </button>
      <span className="so-switch-copy">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

function Metric({ label, value, tone, hint }) {
  return (
    <div className="so-pv-metric">
      <small>{label}</small>
      <b className={tone || ''}>{value}</b>
      {hint && <em>{hint}</em>}
    </div>
  );
}

export default function OrderBuilder({ mode = 'create', initialOrder = null, defaultAssetClass = 'crypto', onClose, onSaved }) {
  const editing = mode === 'edit' && !!initialOrder;
  const hasPosition = editing && ((Number(initialOrder?.filledQty) || 0) > 1e-9 || (Number(initialOrder?.remainingQty) || 0) > 1e-9);
  const [form, setForm] = useState(() => (editing ? orderToForm(initialOrder) : defaultForm(defaultAssetClass)));
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [submitErrors, setSubmitErrors] = useState([]);
  const previewSeq = useRef(0);
  const createKeyRef = useRef(newActionKey('create'));

  const patch = (p) => setForm((prev) => ({ ...prev, ...p }));
  const patchEntry = (p) => setForm((prev) => ({ ...prev, entry: { ...prev.entry, ...p } }));
  const patchLevel = (idx, p) => setForm((prev) => ({
    ...prev,
    entry: { ...prev.entry, levels: prev.entry.levels.map((lv, i) => (i === idx ? { ...lv, ...p } : lv)) },
  }));
  const patchTp = (idx, p) => setForm((prev) => ({
    ...prev,
    takeProfits: prev.takeProfits.map((tp, i) => (i === idx ? { ...tp, ...p } : tp)),
  }));

  const fx = form.assetClass === 'forex';
  const cap = capOf(preview, form.assetClass, form.market);
  const symbols = fx ? FOREX_SYMBOLS : CRYPTO_SYMBOLS;

  const switchAssetClass = (next) => {
    setForm((prev) => {
      const base = defaultForm(next);
      return {
        ...prev,
        assetClass: next,
        market: next === 'forex' ? 'forex' : 'futures',
        symbol: next === 'forex' ? 'EUR_USD' : 'BTCUSDT',
        leverage: next === 'forex' ? '10' : '5',
        quantity: next === 'forex' ? '1000' : '0.01',
        side: next === 'forex' ? prev.side : 'long',
        entry: { ...prev.entry, type: prev.entry.type, price: '', postOnly: next === 'forex' ? false : prev.entry.postOnly, timeInForce: 'GTC', levels: prev.entry.levels.map((lv) => ({ ...lv, price: '' })) },
        stopLossPrice: '',
        stopLimitEnabled: false,
        stopLimitPrice: '',
        takeProfits: prev.takeProfits.map((tp) => ({ ...tp, price: '' })),
        tsActivationPrice: '',
        ttpActivationPrice: '',
        expPrice: '',
        beEnabled: next === 'forex' ? false : prev.beEnabled,
        tsEnabled: next === 'forex' ? false : prev.tsEnabled,
        ttpEnabled: next === 'forex' ? false : prev.ttpEnabled,
        unprotectedAck: false,
        expEnabled: prev.expEnabled,
        expType: base.expType,
      };
    });
  };

  const setMarket = (nextMarket) => {
    setForm((prev) => ({
      ...prev,
      market: nextMarket,
      side: nextMarket === 'spot' ? 'long' : prev.side,
      leverage: nextMarket === 'spot' ? '1' : prev.leverage,
      entry: { ...prev.entry, postOnly: nextMarket === 'spot' ? prev.entry.postOnly : prev.entry.postOnly },
    }));
  };

  const payload = useMemo(() => buildPlanPayload(form), [form]);

  useEffect(() => {
    const seq = ++previewSeq.current;
    const controller = new AbortController();
    setPreviewLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/api/smart-orders/preview', payload, { signal: controller.signal });
        if (seq === previewSeq.current) setPreview(res);
      } catch (e) {
        if (e.code !== 'ABORTED' && seq === previewSeq.current) {
          setPreview({
            ok: false, errors: [e.message || 'Preview failed.'], warnings: [], preview: null,
            capabilities: capOf(null, form.assetClass, form.market), constraints: null, mark: null,
          });
        }
      } finally {
        if (seq === previewSeq.current) setPreviewLoading(false);
      }
    }, 420);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [payload, form.assetClass, form.market]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !submitting) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  const previewData = preview?.preview || null;
  const errors = [...new Set([...(preview?.errors || []), ...submitErrors])];
  const warnings = preview?.warnings || [];
  const canSubmitPlan = !!preview?.ok && !previewLoading;
  const tpInputSum = form.takeProfits.reduce((sum, tp) => sum + (Number(tp.value) || 0), 0);
  const tpQtyMode = form.tpMode === 'qty';
  const ttpAlloc = !tpQtyMode && form.ttpEnabled ? (Number(form.ttpPct) || 0) : 0;
  const plannedForChip = Number(previewData?.plannedQty) || 0;
  const allocationOk = tpQtyMode
    ? (plannedForChip <= 0 || tpInputSum <= plannedForChip + 1e-9)
    : (tpInputSum + ttpAlloc <= 100.0001);
  const allocationLabel = tpQtyMode
    ? `Allocated qty ${fmtQty(tpInputSum)}${plannedForChip > 0 ? ` / ${fmtQty(plannedForChip)}` : ''}`
    : `Allocated ${fmtNum(tpInputSum + ttpAlloc, 2)}%`;
  const tpAllocSum = tpQtyMode ? 0 : tpInputSum;
  const ladderSum = form.entry.levels.reduce((sum, lv) => sum + (Number(lv.pct) || 0), 0);

  const submit = async (draft = false) => {
    setError('');
    setSubmitErrors([]);
    if (editing && !reason.trim()) {
      setError('Add a short reason for this edit so the audit timeline explains the change.');
      return;
    }
    if (editing && !draft && !canSubmitPlan) {
      setError('Fix the validation errors before saving.');
      return;
    }
    setSubmitting(true);
    try {
      let saved;
      if (editing) {
        const body = { ...editPayloadFromForm(form, hasPosition), reason: reason.trim() };
        const res = await api.patch(`/api/smart-orders/${initialOrder.id}`, body, {
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': newActionKey('edit') },
        });
        saved = res.order;
      } else if (draft) {
        const key = createKeyRef.current;
        const res = await api.post('/api/smart-orders', { ...payload, draft: true, clientOrderId: key }, {
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        });
        saved = res.order;
      } else {
        const key = createKeyRef.current;
        const res = await api.post('/api/smart-orders', { ...payload, clientOrderId: key }, {
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        });
        saved = res.order;
      }
      onSaved?.(saved, editing ? 'edit' : draft ? 'draft' : 'create');
    } catch (e) {
      setError(e.message || 'Could not save the Smart Order.');
      setSubmitErrors(e.data?.errors || []);
    } finally {
      setSubmitting(false);
    }
  };

  const addLadderLevel = () => {
    setForm((prev) => {
      if (prev.entry.levels.length >= 20) return prev;
      const levels = [...prev.entry.levels, { price: '', pct: '' }];
      return { ...prev, entry: { ...prev.entry, levels } };
    });
  };
  const removeLadderLevel = (idx) => setForm((prev) => {
    if (prev.entry.levels.length <= 2) return prev;
    return { ...prev, entry: { ...prev.entry, levels: prev.entry.levels.filter((_, i) => i !== idx) } };
  });
  const addTp = () => setForm((prev) => (prev.takeProfits.length >= 10 ? prev : { ...prev, takeProfits: [...prev.takeProfits, { price: '', value: '' }] }));
  const removeTp = (idx) => setForm((prev) => ({ ...prev, takeProfits: prev.takeProfits.filter((_, i) => i !== idx) }));

  return (
    <div className="so-modal-root" role="dialog" aria-modal="true" aria-label={editing ? 'Edit Smart Order' : 'New Smart Order'}>
      <button type="button" className="so-modal-backdrop" aria-label="Close" onClick={() => !submitting && onClose?.()} />
      <div className="so-builder">
        <header className="so-builder-head">
          <div>
            <span className="so-eyebrow">{editing ? 'EDIT SMART ORDER' : 'NEW SMART ORDER'}</span>
            <h2>{editing ? `Edit ${initialOrder?.symbol ? initialOrder.symbol.replace('_', '/') : 'Smart Order'}` : 'Build one complete trade plan'}</h2>
            <p>Scanr Demo paper trading. Every critical action is logged, audited and idempotent.</p>
          </div>
          <button type="button" className="so-icon-btn" onClick={onClose} disabled={submitting} aria-label="Close builder">
            <i className="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        </header>

        <div className="so-builder-body">
          <div className="so-builder-form">
            {editing && hasPosition && (
              <div className="so-lock-card">
                <span className="so-lock-icon"><i className="fa-solid fa-lock" aria-hidden="true" /></span>
                <div>
                  <b>Position is already open - entry, size and expiry are locked.</b>
                  <p>
                    {initialOrder.side === 'short' ? 'Short' : 'Long'} {form.symbol.replace('_', '/')} - filled {fmtQty(initialOrder.filledQty)}
                    {' '}of {fmtQty(initialOrder.plannedQty)} - average entry {fmtPx(initialOrder.avgEntryPrice)}.
                    You can edit stop loss, take profits, break-even, trailing exits and notes. Every change requires a reason and is written to the audit timeline.
                  </p>
                </div>
              </div>
            )}

            {!hasPosition && (
              <Section icon="fa-globe" title="Market and direction" sub="Choose the venue market, instrument and side. Unsupported options are clearly disabled.">
                <div className="so-grid-2">
                  <Field label="Asset class">
                    <Segmented
                      value={form.assetClass}
                      onChange={switchAssetClass}
                      options={[
                        { value: 'crypto', label: 'Crypto', icon: 'fa-bitcoin' },
                        { value: 'forex', label: 'Forex', icon: 'fa-money-bill-transfer' },
                      ]}
                    />
                  </Field>
                  {!fx ? (
                    <Field label="Crypto market">
                      <Segmented
                        value={form.market}
                        onChange={setMarket}
                        options={[
                          { value: 'futures', label: 'Futures', icon: 'fa-chart-line' },
                          { value: 'spot', label: 'Spot', icon: 'fa-coins' },
                        ]}
                      />
                    </Field>
                  ) : (
                    <Field label="Forex venue" hint="Forex Smart Orders use the forex market on Scanr Demo.">
                      <input value="Forex (USD account)" readOnly />
                    </Field>
                  )}
                  <Field label="Symbol" hint={fx ? 'Pairs look like EUR_USD or XAU_USD.' : 'Binance-style perpetual/spot symbol, e.g. BTCUSDT.'}>
                    <input
                      list="so-symbol-list"
                      value={form.symbol}
                      onChange={(e) => patch({ symbol: fx ? e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') : e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                      placeholder={fx ? 'EUR_USD' : 'BTCUSDT'}
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <datalist id="so-symbol-list">
                      {symbols.map((s) => <option key={s} value={s} />)}
                    </datalist>
                  </Field>
                  <Field label="Direction" hint={!cap.short ? 'Spot is long-only. Switch to Futures for short selling.' : 'Long profits when price rises; short profits when price falls.'}>
                    <Segmented
                      value={form.side}
                      onChange={(v) => patch({ side: v })}
                      options={[
                        { value: 'long', label: 'Long', icon: 'fa-arrow-trend-up' },
                        { value: 'short', label: 'Short', icon: 'fa-arrow-trend-down', disabled: !cap.short, title: !cap.short ? 'Shorting is not supported on crypto spot' : '' },
                      ]}
                    />
                  </Field>
                  <Field label="Leverage" hint={cap.leverage ? `Up to ${cap.maxLeverage}x on this market. 1x means no leverage.` : 'Leverage is not available on spot. The plan uses 1x.'}>
                    <div className="so-input-suffix">
                      <input
                        type="number"
                        min="1"
                        max={cap.maxLeverage || 1}
                        step="1"
                        value={cap.leverage ? form.leverage : '1'}
                        onChange={(e) => patch({ leverage: e.target.value })}
                        disabled={!cap.leverage}
                      />
                      <span>x</span>
                    </div>
                  </Field>
                  <Field label="Plan name" hint="Optional label shown on the dashboard, journal and notifications.">
                    <input value={form.name} onChange={(e) => patch({ name: e.target.value.slice(0, 80) })} placeholder="e.g. BTC pullback with 2 targets" maxLength={80} />
                  </Field>
                </div>
              </Section>
            )}

            {!hasPosition && (
              <Section icon="fa-bullseye" title="Entry plan" sub="Market fills immediately at the next tick. Limit and ladder entries wait for your prices.">
                <div className="so-grid-2">
                  <Field label="Entry type">
                    <Segmented
                      value={form.entry.type}
                      onChange={(v) => patchEntry({ type: v })}
                      options={[
                        { value: 'market', label: 'Market', icon: 'fa-bolt' },
                        { value: 'limit', label: 'Limit', icon: 'fa-crosshairs' },
                        { value: 'ladder', label: 'Ladder', icon: 'fa-stairs' },
                      ]}
                    />
                  </Field>
                  <Field label="Time in force" hint="DAY expires unfilled entries at the end of the UTC day. IOC/FOK are evaluated on the first tick.">
                    <select value={form.entry.timeInForce} onChange={(e) => patchEntry({ timeInForce: e.target.value })}>
                      {(cap.timeInForce || ['GTC']).map((tif) => <option key={tif} value={tif}>{tif}</option>)}
                    </select>
                  </Field>
                </div>

                {form.entry.type === 'limit' && (
                  <div className="so-grid-2">
                    <Field label={fx ? 'Limit price' : 'Limit price (quote currency)'} hint={preview?.mark ? `Live mark: ${fmtPx(preview.mark)}` : 'Waiting for live price...'}>
                      <input type="number" inputMode="decimal" step="any" min="0" value={form.entry.price} onChange={(e) => patchEntry({ price: e.target.value })} placeholder="0.00" />
                    </Field>
                    <div className="so-toggle-stack">
                      <Switch
                        checked={form.entry.postOnly}
                        onChange={(v) => patchEntry({ postOnly: v })}
                        disabled={!cap.postOnly || form.entry.type !== 'limit'}
                        label="Post-only"
                        hint={cap.postOnly ? 'Only rest in the book; rejected at planning if it would cross the market.' : 'Not supported on the forex demo venue. Disabled.'}
                      />
                      <Switch
                        checked={false}
                        onChange={() => {}}
                        disabled={!cap.hiddenOrders}
                        label="Hidden order"
                        hint={cap.hiddenOrders ? 'Hide the order from the public book.' : 'Hidden orders are not supported on Scanr Demo. Disabled.'}
                      />
                    </div>
                  </div>
                )}

                {form.entry.type === 'ladder' && (
                  <div className="so-ladder-editor">
                    <div className="so-editor-head">
                      <span>Ladder levels</span>
                      <span className={`so-sum-chip${Math.abs(ladderSum - 100) < 0.01 ? ' is-ok' : ' is-bad'}`}>Total {fmtPct(ladderSum, 2)}</span>
                    </div>
                    <div className="so-ladder-rows">
                      {form.entry.levels.map((lv, idx) => (
                        <div className="so-ladder-row" key={idx}>
                          <span className="so-row-index">{idx + 1}</span>
                          <input type="number" step="any" min="0" placeholder="Price" value={lv.price} onChange={(e) => patchLevel(idx, { price: e.target.value })} aria-label={`Level ${idx + 1} price`} />
                          <div className="so-input-suffix">
                            <input type="number" step="any" min="0" placeholder="Percent" value={lv.pct} onChange={(e) => patchLevel(idx, { pct: e.target.value })} aria-label={`Level ${idx + 1} percent`} />
                            <span>%</span>
                          </div>
                          <button type="button" className="so-mini-icon danger" onClick={() => removeLadderLevel(idx)} disabled={form.entry.levels.length <= 2} aria-label={`Remove level ${idx + 1}`}>
                            <i className="fa-solid fa-trash-can" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button type="button" className="so-text-btn" onClick={addLadderLevel} disabled={form.entry.levels.length >= 20}>
                      <i className="fa-solid fa-plus" aria-hidden="true" /> Add ladder level
                    </button>
                    <p className="so-inline-hint">Percentages must add up to 100%. A ladder is one position built from several entry fills, not a repeating bot.</p>
                  </div>
                )}

                {form.entry.type === 'market' && (
                  <div className="so-inline-note">
                    <i className="fa-solid fa-circle-info" aria-hidden="true" />
                    Market entry fills at the live mark on the next engine tick{preview?.mark ? ` (currently ${fmtPx(preview.mark)})` : ''}. Protection is validated on the actual filled quantity right after the fill.
                  </div>
                )}
              </Section>
            )}

            {!hasPosition && (
              <Section icon="fa-calculator" title="Position size and risk" sub="Size by quantity or let Scanr calculate it from the distance to your stop loss.">
                <div className="so-grid-2">
                  <Field label="Sizing method">
                    <Segmented
                      value={form.sizeMode}
                      onChange={(v) => patch({ sizeMode: v })}
                      options={[
                        { value: 'qty', label: 'Quantity', icon: 'fa-hashtag' },
                        { value: 'risk', label: 'Risk %', icon: 'fa-shield-halved' },
                      ]}
                    />
                  </Field>
                  {form.sizeMode === 'qty' ? (
                    <Field label={`Quantity (${fx ? 'units' : 'contracts / coins'})`} hint="Rounded down to the venue quantity step.">
                      <input type="number" step="any" min="0" value={form.quantity} onChange={(e) => patch({ quantity: e.target.value })} placeholder="0.00" />
                    </Field>
                  ) : (
                    <>
                      <Field label="Risk per trade" hint="Percentage of the available paper balance lost if the stop hits.">
                        <div className="so-input-suffix">
                          <input type="number" step="any" min="0" max="100" value={form.riskPct} onChange={(e) => patch({ riskPct: e.target.value, riskAmount: '' })} placeholder="1" />
                          <span>%</span>
                        </div>
                      </Field>
                      <Field label="Or fixed risk amount" hint="Leave blank to use the percentage above. Filling this overrides the %.">
                        <div className="so-input-prefix">
                          <span>$</span>
                          <input type="number" step="any" min="0" value={form.riskAmount} onChange={(e) => patch({ riskAmount: e.target.value })} placeholder="Optional" />
                        </div>
                      </Field>
                    </>
                  )}
                </div>
                {preview?.availableBalance != null && (
                  <div className="so-balance-line">
                    <span><i className="fa-solid fa-wallet" aria-hidden="true" /> Available paper balance</span>
                    <b>{fmtMoney(preview.availableBalance)}</b>
                    {preview.reservedMargin > 0 && <small>of {fmtMoney(preview.accountBalance)} - {fmtMoney(preview.reservedMargin)} reserved by active Smart Orders</small>}
                  </div>
                )}
              </Section>
            )}

            <Section icon="fa-shield-halved" title="Stop loss and confirmation" sub="Protection is server-monitored in paper mode. A stop is never shown active before the venue accepts it.">
              <div className="so-grid-2">
                <div>
                  <Switch
                    checked={form.stopLossEnabled}
                    onChange={(v) => patch({ stopLossEnabled: v, unprotectedAck: v ? false : form.unprotectedAck })}
                    label="Protect this position with a stop loss"
                    hint="Required for risk-based sizing, break-even and trailing automation."
                  />
                  {!form.stopLossEnabled && (
                    <label className="so-ack">
                      <input type="checkbox" checked={form.unprotectedAck} onChange={(e) => patch({ unprotectedAck: e.target.checked })} />
                      <span>I understand this position will be opened <b>without a stop loss</b> and I accept the risk.</span>
                    </label>
                  )}
                </div>
                {form.stopLossEnabled && (
                  <Field label={form.side === 'long' ? 'Stop price (below entry)' : 'Stop price (above entry)'} hint={preview?.mark ? `Live mark: ${fmtPx(preview.mark)}` : 'Prices must be on the venue tick size.'}>
                    <input type="number" step="any" min="0" value={form.stopLossPrice} onChange={(e) => patch({ stopLossPrice: e.target.value })} placeholder="0.00" />
                  </Field>
                )}
              </div>

              {form.stopLossEnabled && (
                <>
                  <div className="so-grid-2">
                    <div className="so-toggle-stack">
                      <Switch
                        checked={form.stopLimitEnabled}
                        onChange={(v) => patch({ stopLimitEnabled: v })}
                        disabled={!cap.stopLimit}
                        label="Stop-limit exit (optional)"
                        hint={cap.stopLimit ? 'Once triggered, a limit order is placed at your limit price instead of closing at market.' : 'Stop-limit is not supported on the forex demo venue. Disabled.'}
                      />
                    </div>
                    {form.stopLimitEnabled && cap.stopLimit && (
                      <Field label="Stop-limit price" hint="For a long exit this is usually at or below the stop price.">
                        <input type="number" step="any" min="0" value={form.stopLimitPrice} onChange={(e) => patch({ stopLimitPrice: e.target.value })} placeholder="0.00" />
                      </Field>
                    )}
                  </div>
                  <div className="so-grid-2">
                    <Field label="Confirmation required" hint="Without confirmation the stop triggers as soon as price trades through it.">
                      <select value={form.confirmMode} onChange={(e) => patch({ confirmMode: e.target.value })}>
                        <option value="none">Immediate trigger</option>
                        <option value="time">Time confirmation</option>
                        <option value="candle">Candle-close confirmation</option>
                      </select>
                    </Field>
                    {form.confirmMode === 'time' && (
                      <Field label="Hold beyond stop for" hint="A wick shorter than this does not trigger; the timeline logs confirmation not met.">
                        <div className="so-input-suffix">
                          <input type="number" min="1" step="1" value={form.confirmSeconds} onChange={(e) => patch({ confirmSeconds: e.target.value })} />
                          <span>seconds</span>
                        </div>
                      </Field>
                    )}
                    {form.confirmMode === 'candle' && (
                      <Field label="Candle timeframe" hint="The stop fires only after a candle closes beyond the stop price.">
                        <select value={form.confirmTimeframe} onChange={(e) => patch({ confirmTimeframe: e.target.value })}>
                          {CANDLE_TFS.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
                        </select>
                      </Field>
                    )}
                    {form.confirmMode !== 'none' && (
                      <Field label="Cooldown after a failed confirmation" hint="Seconds to wait before watching a new breach. 0 means watch immediately.">
                        <div className="so-input-suffix">
                          <input type="number" min="0" step="1" value={form.confirmCooldown} onChange={(e) => patch({ confirmCooldown: e.target.value })} />
                          <span>sec</span>
                        </div>
                      </Field>
                    )}
                  </div>
                </>
              )}
            </Section>

            <Section icon="fa-layer-group" title="Take-profit targets" sub="Allocate any mix of percentages or explicit quantities. Up to 10 targets. The unallocated remainder stays open for trailing or manual exit.">
              <div className="so-editor-head">
                <Segmented
                  value={form.tpMode}
                  onChange={(v) => patch({ tpMode: v, takeProfits: form.takeProfits.map((tp) => ({ ...tp, value: '' })) })}
                  options={[
                    { value: 'pct', label: 'Percent of filled position', icon: 'fa-percent' },
                    { value: 'qty', label: 'Explicit quantity', icon: 'fa-hashtag' },
                  ]}
                />
                <span className={`so-sum-chip${allocationOk ? ' is-ok' : ' is-bad'}`}>
                  {allocationLabel}
                </span>
              </div>
              <div className="so-tp-rows">
                {form.takeProfits.map((tp, idx) => (
                  <div className="so-tp-row" key={idx}>
                    <span className="so-tp-index">TP {idx + 1}</span>
                    <input type="number" step="any" min="0" placeholder="Target price" value={tp.price} onChange={(e) => patchTp(idx, { price: e.target.value })} aria-label={`Take profit ${idx + 1} price`} />
                    <div className="so-input-suffix">
                      <input type="number" step="any" min="0" placeholder={form.tpMode === 'pct' ? 'Percent' : 'Quantity'} value={tp.value} onChange={(e) => patchTp(idx, { value: e.target.value })} aria-label={`Take profit ${idx + 1} allocation`} />
                      <span>{form.tpMode === 'pct' ? '%' : fx ? 'units' : 'qty'}</span>
                    </div>
                    <button type="button" className="so-mini-icon danger" onClick={() => removeTp(idx)} aria-label={`Remove take profit ${idx + 1}`}>
                      <i className="fa-solid fa-trash-can" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <button type="button" className="so-text-btn" onClick={addTp} disabled={form.takeProfits.length >= 10}>
                <i className="fa-solid fa-plus" aria-hidden="true" /> Add take-profit target
              </button>
              {form.tpMode === 'pct' && tpAllocSum + ttpAlloc < 99.99 && (
                <div className="so-inline-note is-warn">
                  <i className="fa-solid fa-circle-info" aria-hidden="true" />
                  {fmtNum(100 - tpAllocSum - ttpAlloc, 2)}% of the filled position has no take-profit allocation and stays open for trailing or manual exit.
                </div>
              )}
            </Section>

            <Section icon="fa-arrow-trend-up" title="Break-even, trailing exits and expiry" sub="All automation is optional. Fixed stop loss and take profits remain primary protection.">
              <div className="so-advanced-card">
                <Switch
                  checked={form.beEnabled}
                  onChange={(v) => patch({ beEnabled: v })}
                  label="Move stop to break-even"
                  hint="Only ever moves the stop favorably. If price is already back at entry when triggered, the move is blocked and logged."
                />
                {form.beEnabled && (
                  <div className="so-grid-3">
                    <Field label="Trigger">
                      <select value={form.beTrigger} onChange={(e) => patch({ beTrigger: e.target.value })}>
                        <option value="tp">After a take-profit fills</option>
                        <option value="profitPct">At a profit %</option>
                      </select>
                    </Field>
                    {form.beTrigger === 'tp' ? (
                      <Field label="After which TP" hint="Targets are ordered nearest first.">
                        <select value={form.beTpIndex} onChange={(e) => patch({ beTpIndex: Number(e.target.value) })}>
                          {form.takeProfits.map((_, i) => <option key={i} value={i}>TP {i + 1}</option>)}
                        </select>
                      </Field>
                    ) : (
                      <Field label="Profit trigger">
                        <div className="so-input-suffix">
                          <input type="number" step="any" min="0" value={form.beProfitPct} onChange={(e) => patch({ beProfitPct: e.target.value })} />
                          <span>%</span>
                        </div>
                      </Field>
                    )}
                    <Field label="Offset above / below entry" hint="0% moves the stop exactly to average entry.">
                      <div className="so-input-suffix">
                        <input type="number" step="any" min="0" value={form.beOffsetPct} onChange={(e) => patch({ beOffsetPct: e.target.value })} />
                        <span>%</span>
                      </div>
                    </Field>
                  </div>
                )}
              </div>

              <div className="so-advanced-card">
                <Switch
                  checked={form.tsEnabled}
                  onChange={(v) => patch({ tsEnabled: v })}
                  label="Trailing stop"
                  hint="Server-monitored trailing stop. It only moves in the favorable direction and never loosens."
                />
                {form.tsEnabled && (
                  <>
                    <div className="so-grid-3">
                      <Field label="Trail distance">
                        <div className="so-inline-controls">
                          <select value={form.tsDistanceType} onChange={(e) => patch({ tsDistanceType: e.target.value })}>
                            <option value="percent">Percent</option>
                            <option value="price">Price</option>
                          </select>
                          {form.tsDistanceType === 'percent' ? (
                            <div className="so-input-suffix"><input type="number" step="any" min="0" max="99" value={form.tsDistancePct} onChange={(e) => patch({ tsDistancePct: e.target.value })} /><span>%</span></div>
                          ) : (
                            <input type="number" step="any" min="0" value={form.tsDistance} onChange={(e) => patch({ tsDistance: e.target.value })} placeholder="Price distance" />
                          )}
                        </div>
                      </Field>
                      <Field label="Activation">
                        <select value={form.tsActivationType} onChange={(e) => patch({ tsActivationType: e.target.value })}>
                          <option value="immediate">Immediate (once in profit-side distance)</option>
                          <option value="price">At a price</option>
                          <option value="profitPct">At a profit %</option>
                        </select>
                      </Field>
                      {form.tsActivationType === 'price' && (
                        <Field label="Activation price">
                          <input type="number" step="any" min="0" value={form.tsActivationPrice} onChange={(e) => patch({ tsActivationPrice: e.target.value })} placeholder="0.00" />
                        </Field>
                      )}
                      {form.tsActivationType === 'profitPct' && (
                        <Field label="Activation profit">
                          <div className="so-input-suffix"><input type="number" step="any" min="0" value={form.tsActivationProfitPct} onChange={(e) => patch({ tsActivationProfitPct: e.target.value })} /><span>%</span></div>
                        </Field>
                      )}
                    </div>
                    <div className="so-grid-2">
                      <Field label="Minimum move step % (optional)" hint="Skip small stop updates until the stop improves by at least this percent.">
                        <div className="so-input-suffix"><input type="number" step="any" min="0" value={form.tsStepPct} onChange={(e) => patch({ tsStepPct: e.target.value })} /><span>%</span></div>
                      </Field>
                      <Field label="Minimum move step price (optional)" hint="Overrides the percent step when greater than 0.">
                        <input type="number" step="any" min="0" value={form.tsStepPrice} onChange={(e) => patch({ tsStepPrice: e.target.value })} placeholder="0.00" />
                      </Field>
                    </div>
                  </>
                )}
              </div>

              <div className="so-advanced-card">
                <Switch
                  checked={form.ttpEnabled}
                  onChange={(v) => patch({ ttpEnabled: v })}
                  label="Trailing take profit"
                  hint="After activation, sell a chosen share of the position when price retraces a set percentage from the high-water mark."
                />
                {form.ttpEnabled && (
                  <div className="so-grid-3">
                    <Field label="Portion of filled position">
                      <div className="so-input-suffix"><input type="number" step="any" min="0" max="100" value={form.ttpPct} onChange={(e) => patch({ ttpPct: e.target.value })} /><span>%</span></div>
                    </Field>
                    <Field label="Activate at">
                      <div className="so-inline-controls">
                        <select value={form.ttpActivationMode} onChange={(e) => patch({ ttpActivationMode: e.target.value })}>
                          <option value="price">Price</option>
                          <option value="profitPct">Profit %</option>
                        </select>
                        {form.ttpActivationMode === 'price' ? (
                          <input type="number" step="any" min="0" value={form.ttpActivationPrice} onChange={(e) => patch({ ttpActivationPrice: e.target.value })} placeholder="Activation price" />
                        ) : (
                          <div className="so-input-suffix"><input type="number" step="any" min="0" value={form.ttpActivationProfitPct} onChange={(e) => patch({ ttpActivationProfitPct: e.target.value })} /><span>%</span></div>
                        )}
                      </div>
                    </Field>
                    <Field label="Trail distance from high-water mark">
                      <div className="so-input-suffix"><input type="number" step="any" min="0" max="99" value={form.ttpTrailPct} onChange={(e) => patch({ ttpTrailPct: e.target.value })} /><span>%</span></div>
                    </Field>
                  </div>
                )}
              </div>

              {!hasPosition && (
                <div className="so-advanced-card">
                  <Switch
                    checked={form.expEnabled}
                    onChange={(v) => patch({ expEnabled: v })}
                    label="Expire unfilled entry orders"
                    hint="Cancels unfilled entries after a time or when price reaches a condition. With exit on expiry enabled, any open position is also closed at market."
                  />
                  {form.expEnabled && (
                    <>
                      <div className="so-grid-3">
                        <Field label="Expiry condition">
                          <Segmented
                            value={form.expType}
                            onChange={(v) => patch({ expType: v })}
                            options={[{ value: 'time', label: 'Time' }, { value: 'price', label: 'Price' }]}
                          />
                        </Field>
                        {form.expType === 'time' ? (
                          <>
                            <Field label="Minutes after creation / activation" hint="Leave empty to use the exact date-time on the right.">
                              <div className="so-input-suffix">
                                <input type="number" min="1" step="1" value={form.expDurationMinutes} onChange={(e) => patch({ expDurationMinutes: e.target.value })} placeholder="120" />
                                <span>min</span>
                              </div>
                            </Field>
                            <Field label="Or exact date-time (your local time)" hint="Used only when minutes is empty.">
                              <input type="datetime-local" value={form.expExpiresAt} onChange={(e) => patch({ expExpiresAt: e.target.value })} />
                            </Field>
                          </>
                        ) : (
                          <>
                            <Field label="Price condition">
                              <select value={form.expPriceOp} onChange={(e) => patch({ expPriceOp: e.target.value })}>
                                <option value="above">Price rises to or above</option>
                                <option value="below">Price falls to or below</option>
                              </select>
                            </Field>
                            <Field label="Expiry price">
                              <input type="number" step="any" min="0" value={form.expPrice} onChange={(e) => patch({ expPrice: e.target.value })} placeholder="0.00" />
                            </Field>
                          </>
                        )}
                      </div>
                      {form.expType === 'time' && (
                        <div className="so-quick-chips">
                          {QUICK_EXPIRY.map((m) => (
                            <button type="button" key={m} className={String(form.expDurationMinutes) === String(m) ? 'active' : ''} onClick={() => patch({ expDurationMinutes: String(m), expExpiresAt: '' })}>
                              {m < 60 ? `${m}m` : m < 1440 ? `${m / 60}h` : `${m / 1440}d`}
                            </button>
                          ))}
                        </div>
                      )}
                      <Switch
                        checked={form.expExitPosition}
                        onChange={(v) => patch({ expExitPosition: v })}
                        label="Also close an open position at expiry"
                        hint="When off, expiry only cancels unfilled entries and leaves the open position and its protection running."
                      />
                    </>
                  )}
                </div>
              )}
            </Section>

            <Section icon="fa-note-sticky" title="Notes and tags" sub="Optional. Tags are copied to the journal entry when the trade closes.">
              <div className="so-grid-2">
                <Field label="Tags" hint="Comma separated, e.g. breakout, swing, btc." wide>
                  <input value={form.tags} onChange={(e) => patch({ tags: e.target.value })} placeholder="breakout, swing" />
                </Field>
                <Field label="Notes" wide>
                  <textarea rows={3} value={form.notes} onChange={(e) => patch({ notes: e.target.value.slice(0, 1000) })} placeholder="Why this plan? What invalidates it?" />
                </Field>
              </div>
              {editing && (
                <Field label="Reason for this edit (required)" hint="Recorded in the audit timeline together with old and new values." wide>
                  <input value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="e.g. Moved stop to 95 after TP1 filled" />
                </Field>
              )}
            </Section>
          </div>

          <aside className="so-builder-preview">
            <div className="so-preview-card">
              <div className="so-preview-head">
                <div>
                  <span className="so-eyebrow">LIVE PREVIEW</span>
                  <h3>{form.symbol ? form.symbol.replace('_', '/') : 'No symbol'} <span className={form.side === 'short' ? 'short' : 'long'}>{form.side === 'long' ? 'LONG' : 'SHORT'}</span></h3>
                </div>
                {previewLoading ? <span className="so-preview-spinner" aria-label="Updating preview"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /></span> : null}
              </div>
              <div className="so-cap-line">
                <span className="so-cap-pill"><i className="fa-solid fa-flask" aria-hidden="true" /> Scanr Demo - paper</span>
                <span className="so-cap-pill"><i className="fa-solid fa-server" aria-hidden="true" /> Server-monitored protection</span>
              </div>
              <p className="so-cap-note">{cap.note}</p>

              {errors.length > 0 && (
                <div className="so-preview-errors" role="alert">
                  <b><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> Fix before starting</b>
                  <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </div>
              )}
              {error && <div className="so-preview-error-banner" role="alert">{error}</div>}

              {previewData ? (
                <>
                  <div className="so-preview-metrics">
                    <Metric label="Live reference" value={fmtPx(previewData.referencePrice)} hint={previewData.entryType === 'market' ? 'Market entry uses live mark' : 'Planned entry reference'} />
                    <Metric label="Estimated avg entry" value={fmtPx(previewData.estimatedAvgEntry)} hint={ENTRY_TYPE_LABEL[previewData.entryType] || previewData.entryType} />
                    <Metric label="Position size" value={fmtQty(previewData.plannedQty)} hint={fx ? 'units' : 'contracts / coins'} />
                    <Metric label="Notional" value={fmtMoney(previewData.notional)} hint={`${previewData.leverage}x leverage`} />
                    <Metric label="Margin required" value={fmtMoney(previewData.marginRequired)} hint={`Available ${fmtMoney(preview?.availableBalance)}`} />
                    <Metric
                      label="Max risk at stop"
                      value={previewData.maxRiskAmount != null ? fmtMoney(previewData.maxRiskAmount) : '-'}
                      tone={previewData.maxRiskPct > 5 ? 'is-neg' : ''}
                      hint={previewData.maxRiskPct != null ? `${fmtPct(previewData.maxRiskPct, 2)} of available balance` : 'Add a stop loss'}
                    />
                    <Metric label="Estimated round-trip fees" value={fmtMoney(previewData.estimatedFees)} hint={`${fmtNum((previewData.feeRate || 0) * 100, 3)}% per side`} />
                    <Metric label="Blended R:R" value={previewData.blendedRR != null ? `1 : ${fmtNum(previewData.blendedRR, 2)}` : '-'} hint="Reward to stop risk" />
                    <Metric label="Est. liquidation" value={previewData.liquidationPrice != null ? fmtPx(previewData.liquidationPrice) : 'Not applicable'} hint={previewData.liquidationPrice != null ? 'Estimated from entry and leverage' : 'No leverage / spot'} />
                  </div>

                  {previewData.tpLines?.length > 0 && (
                    <div className="so-preview-tps">
                      <div className="so-preview-subhead"><span>Take-profit ladder</span><b>{fmtPct(100 - (previewData.remainingPct || 0), 2)} allocated</b></div>
                      {previewData.tpLines.map((tp) => (
                        <div className="so-preview-tp-row" key={tp.index}>
                          <span className="so-preview-tp-idx">TP{tp.index + 1}</span>
                          <b>{fmtPx(tp.price)}</b>
                          <span>{tp.pct != null ? fmtPct(tp.pct, 2) : `qty ${fmtQty(tp.qty)}`}</span>
                          <span>{fmtQty(tp.qty)}</span>
                          <span className={Number(tp.reward) >= 0 ? 'is-pos' : 'is-neg'}>{fmtSigned(tp.reward)}</span>
                          <em>{tp.rr != null ? `1:${fmtNum(tp.rr, 2)}` : '-'}</em>
                        </div>
                      ))}
                      {previewData.remainingPct > 0.01 && (
                        <div className="so-preview-unalloc">
                          <i className="fa-solid fa-circle-half-stroke" aria-hidden="true" /> {fmtPct(previewData.remainingPct, 2)} ({fmtQty(previewData.remainingQty)}) unallocated - stays open for trailing / manual exit
                        </div>
                      )}
                    </div>
                  )}

                  {previewData.breakEvenPrice != null && (
                    <div className="so-preview-be">
                      <i className="fa-solid fa-lock" aria-hidden="true" /> Break-even stop after trigger: <b>{fmtPx(previewData.breakEvenPrice)}</b>
                    </div>
                  )}

                  {warnings.length > 0 && (
                    <div className="so-preview-warnings">
                      <b><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> Warnings</b>
                      <ul>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                    </div>
                  )}

                  <div className="so-preview-constraints">
                    <i className="fa-solid fa-ruler-combined" aria-hidden="true" />
                    {preview?.constraints ? (
                      <span>
                        Venue rules: tick {preview.constraints.tickSize} - qty step {preview.constraints.qtyStep} - min qty {preview.constraints.minQty}
                        {preview.constraints.minNotional > 0 ? ` - min notional $${preview.constraints.minNotional}` : ''}
                      </span>
                    ) : <span>Venue rules unavailable.</span>}
                  </div>
                </>
              ) : (
                <div className="so-preview-empty">
                  <i className="fa-solid fa-chart-simple" aria-hidden="true" />
                  <p>{previewLoading ? 'Checking your plan against live prices and venue filters...' : 'Complete the plan to see average entry, risk, fees and R:R.'}</p>
                </div>
              )}

              <div className="so-preview-actions">
                {editing ? (
                  <button type="button" className="so-btn primary block" onClick={() => submit(false)} disabled={submitting || !canSubmitPlan}>
                    {submitting ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Saving...</> : <><i className="fa-solid fa-floppy-disk" aria-hidden="true" /> Save changes</>}
                  </button>
                ) : (
                  <>
                    <button type="button" className="so-btn primary block" onClick={() => submit(false)} disabled={submitting || !canSubmitPlan}>
                      {submitting ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Creating...</> : <><i className="fa-solid fa-bolt" aria-hidden="true" /> Create Smart Order</>}
                    </button>
                    <button type="button" className="so-btn ghost block" onClick={() => submit(true)} disabled={submitting}>
                      <i className="fa-regular fa-bookmark" aria-hidden="true" /> Save as draft
                    </button>
                  </>
                )}
                <button type="button" className="so-btn quiet block" onClick={onClose} disabled={submitting}>Cancel</button>
              </div>
              <p className="so-preview-foot">Paper mode only. No live exchange orders are routed. Creating an order is not financial advice.</p>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
