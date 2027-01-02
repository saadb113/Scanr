import {
  EVENT_META, ENTRY_TYPE_LABEL, displaySymbol, estimateLiquidation, fmtDate, fmtMoney, fmtNum, fmtPct, fmtPx, fmtQty,
  fmtSigned, statusOf, stopDistancePct, summarizeValue, toneClass,
} from './smartOrderUi';

function Badge({ children, tone = 'neutral', icon }) {
  return <span className={`so-badge tone-${tone}`}>{icon && <i className={`fa-solid ${icon}`} aria-hidden="true" />}{children}</span>;
}

function Kpi({ label, value, tone, hint }) {
  return (
    <div className="so-kpi">
      <small>{label}</small>
      <b className={tone || ''}>{value}</b>
      {hint && <em>{hint}</em>}
    </div>
  );
}

function eventTone(ev) {
  return (EVENT_META[ev.type] || {}).tone || 'neutral';
}
function eventIcon(ev) {
  return (EVENT_META[ev.type] || {}).icon || 'fa-circle-dot';
}

function EventDetails({ ev }) {
  if (!ev) return null;
  const chips = [];
  if (ev.price != null && Number(ev.price) > 0) chips.push({ label: 'Price', value: fmtPx(ev.price) });
  if (ev.marketPrice != null && Number(ev.marketPrice) > 0) chips.push({ label: 'Market', value: fmtPx(ev.marketPrice) });
  if (ev.stop != null && Number(ev.stop) > 0) chips.push({ label: 'Stop', value: fmtPx(ev.stop) });
  if (ev.qty != null) chips.push({ label: 'Qty', value: fmtQty(ev.qty) });
  if (ev.fee != null && Number(ev.fee) !== 0) chips.push({ label: 'Fee', value: fmtMoney(ev.fee, 4) });
  if (ev.pnl != null) chips.push({ label: 'Net P&L', value: fmtSigned(ev.pnl), tone: toneClass(ev.pnl) });
  if (ev.oldValue != null && (typeof ev.oldValue !== 'object') && ev.type !== 'edited') chips.push({ label: 'Old', value: summarizeValue(ev.oldValue) });
  if (ev.newValue != null && (typeof ev.newValue !== 'object') && ev.type !== 'edited') chips.push({ label: 'New', value: summarizeValue(ev.newValue) });
  if (ev.elapsedSeconds != null) chips.push({ label: 'Elapsed', value: `${fmtNum(ev.elapsedSeconds, 2)}s` });

  const changes = ev.type === 'edited' && ev.changes && typeof ev.changes === 'object' ? Object.entries(ev.changes) : [];
  const hasData = chips.length > 0 || changes.length > 0 || ev.reason || ev.venueResponse || (Array.isArray(ev.problems) && ev.problems.length);
  if (!hasData) return null;

  return (
    <div className="so-ev-details">
      {ev.reason && ev.type === 'edited' && <div className="so-ev-reason"><span>Reason</span><b>{ev.reason}</b></div>}
      {changes.length > 0 && (
        <div className="so-ev-changes">
          {changes.map(([key, change]) => (
            <div className="so-ev-change" key={key}>
              <span className="so-ev-change-key">{key}</span>
              <span className="old">{summarizeValue(change?.old)}</span>
              <i className="fa-solid fa-arrow-right" aria-hidden="true" />
              <span className="new">{summarizeValue(change?.new)}</span>
            </div>
          ))}
        </div>
      )}
      {chips.length > 0 && (
        <div className="so-ev-chips">
          {chips.map((c, i) => (
            <span key={i} className={c.tone || ''}><small>{c.label}</small><b>{c.value}</b></span>
          ))}
        </div>
      )}
      {Array.isArray(ev.problems) && ev.problems.length > 0 && (
        <ul className="so-ev-problems">{ev.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
      )}
      {ev.venueResponse && <div className="so-ev-venue"><span>Venue response</span><code>{summarizeValue(ev.venueResponse)}</code></div>}
    </div>
  );
}

function ProtectionBlock({ order }) {
  const sl = order.stopLoss || {};
  const entry = Number(order.avgEntryPrice) || Number(order.entry?.price) || 0;
  const slPrice = Number(sl.price) || 0;
  const dist = stopDistancePct(order);
  const rejected = order.protectionStatus === 'rejected';
  const pending = order.protectionStatus === 'pending' || order.protectionStatus === 'none';
  const active = order.protectionStatus === 'active' && sl.enabled && sl.active !== false && !sl.triggered;
  const terminal = ['closed', 'cancelled', 'expired', 'failed'].includes(order.status);
  const slState = sl.triggered ? 'Triggered' : rejected ? 'REJECTED' : terminal ? 'Finished - no working orders' : pending ? 'Pending venue acceptance' : active ? (sl.stopLimitActive ? 'Stop-limit working' : 'Active') : sl.enabled ? 'Not active' : 'Off (acknowledged)';
  const slTone = sl.triggered || rejected ? 'danger' : active ? 'ok' : pending ? 'warn' : 'neutral';
  const dir = order.side === 'long' ? 1 : -1;
  const distHint = entry > 0 && slPrice > 0 ? `${dist != null ? `${fmtPct(dist, 2)} from avg entry` : ''}${dir === 1 ? (slPrice < entry ? ' - below' : ' - ABOVE entry') : (slPrice > entry ? ' - above' : ' - BELOW entry')}` : '';
  const confirmation = sl.confirmation || {};

  const tps = Array.isArray(order.takeProfits) ? order.takeProfits : [];
  const ttp = order.trailingTakeProfit || {};
  const ttpTarget = ttp.enabled ? (Number(order.filledQty) || 0) * (Number(ttp.pct) || 0) / 100 : 0;

  return (
    <section className="so-detail-section">
      <div className="so-detail-section-head">
        <h3><i className="fa-solid fa-shield-halved" aria-hidden="true" /> Protection and exits</h3>
        <Badge tone={slTone}>{slState}</Badge>
      </div>

      {rejected && (
        <div className="so-alert danger">
          <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
          <div>
            <b>The venue rejected protection. This position is UNPROTECTED.</b>
            <p>{order.protectionError || order.failureReason || 'Venue rejected the stop loss.'}</p>
            <small>Edit the stop or targets to valid tick / size values, then press Resume. The order stays paused until then and no take-profit executes while protection is rejected.</small>
          </div>
        </div>
      )}
      {order.status === 'paused' && !rejected && (
        <div className="so-alert warn">
          <i className="fa-solid fa-pause" aria-hidden="true" />
          <div>
            <b>Automation is paused.</b>
            <p>Fixed stop loss and take-profit orders stay active. Trailing, break-even and trailing take-profit updates are frozen until you resume.</p>
          </div>
        </div>
      )}
      {order.automationCancelled && (
        <div className="so-alert neutral">
          <i className="fa-solid fa-robot" aria-hidden="true" />
          <div>
            <b>Automation cancelled - fixed protection only.</b>
            <p>Existing fixed stop loss and take-profit orders remain active. Break-even, trailing stop and trailing take-profit were disabled.</p>
          </div>
        </div>
      )}

      <div className="so-sl-card">
        <div className="so-sl-main">
          <div className="so-sl-icon"><i className="fa-solid fa-shield-halved" aria-hidden="true" /></div>
          <div>
            <small>Stop loss</small>
            <strong>{sl.enabled && sl.price != null ? fmtPx(sl.price) : 'No stop loss'}</strong>
            <span>
              {sl.enabled && sl.price != null
                ? `Initial ${fmtPx(sl.initialPrice)}${distHint ? ` - ${distHint}` : ''}`
                : order.unprotectedAcknowledged ? 'Explicitly acknowledged unprotected position' : 'No stop configured'}
            </span>
          </div>
        </div>
        <div className="so-sl-flags">
          {sl.enabled && confirmation.mode === 'time' && <Badge tone="info" icon="fa-stopwatch">{confirmation.seconds}s confirmation{confirmation.cooldownSeconds > 0 ? ` - ${confirmation.cooldownSeconds}s cooldown` : ''}</Badge>}
          {sl.enabled && confirmation.mode === 'candle' && <Badge tone="info" icon="fa-chart-column">{confirmation.timeframe} candle-close confirmation{confirmation.cooldownSeconds > 0 ? ` - ${confirmation.cooldownSeconds}s cooldown` : ''}</Badge>}
          {sl.enabled && sl.limitPrice > 0 && <Badge tone="warn" icon="fa-layer-group">Stop-limit {fmtPx(sl.limitPrice)}</Badge>}
          {sl.breachStartedAt && !sl.triggered && <Badge tone="warn" icon="fa-stopwatch">Watching breach since {fmtDate(sl.breachStartedAt)}</Badge>}
          {order.breakEven?.enabled && <Badge tone={order.breakEven.active ? 'ok' : 'neutral'} icon="fa-lock">{order.breakEven.active ? `Break-even active${order.breakEven.activatedAt ? ` - ${fmtDate(order.breakEven.activatedAt)}` : ''}` : `Break-even armed after ${order.breakEven.triggerType === 'tp' ? `TP ${Number(order.breakEven.tpIndex) + 1}` : `${order.breakEven.profitPct}% profit`}`}</Badge>}
          {order.trailingStop?.enabled && <Badge tone={order.trailingStop.active ? 'ok' : 'neutral'} icon="fa-arrow-trend-up">{order.trailingStop.active ? `Trailing stop active - extreme ${fmtPx(order.trailingStop.extremePrice)}` : `Trailing stop armed (${order.trailingStop.activationType === 'immediate' ? 'immediate' : order.trailingStop.activationType === 'price' ? `at ${fmtPx(order.trailingStop.activationPrice)}` : `at ${order.trailingStop.activationProfitPct}% profit`})`}</Badge>}
        </div>
      </div>

      {tps.length > 0 && (
        <div className="so-tp-list">
          {tps.map((tp, i) => {
            const allocated = tp.qty != null ? Number(tp.qty) : (Number(order.filledQty) || 0) * (Number(tp.pct) || 0) / 100;
            const filled = Number(tp.filledQty) || 0;
            const pctFilled = allocated > 0 ? Math.min(100, (filled / allocated) * 100) : (tp.status === 'filled' ? 100 : 0);
            const tone = tp.status === 'filled' ? 'ok' : tp.status === 'partial' ? 'profit' : tp.status === 'cancelled' ? 'muted' : 'neutral';
            const reward = entry > 0 && allocated > 0 ? (Number(tp.price) - entry) * allocated * dir : null;
            return (
              <div className={`so-tp-item ${tp.status}`} key={tp.id || i}>
                <div className="so-tp-item-top">
                  <span className="so-tp-item-idx">TP {i + 1}</span>
                  <b>{fmtPx(tp.price)}</b>
                  <span>{tp.pct != null ? `${fmtNum(tp.pct, 2)}%` : `qty ${fmtQty(tp.qty)}`}</span>
                  <Badge tone={tone}>{String(tp.status || 'pending').replace(/^./, (c) => c.toUpperCase())}</Badge>
                </div>
                <div className="so-tp-progress"><span style={{ width: `${pctFilled}%` }} /></div>
                <div className="so-tp-item-bottom">
                  <span>Filled {fmtQty(filled)} / {fmtQty(allocated)}</span>
                  {reward != null && <span className={toneClass(reward)}>Reward at target {fmtSigned(reward)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {ttp.enabled && (
        <div className="so-ttp-card">
          <div className="so-ttp-head">
            <span><i className="fa-solid fa-wave-square" aria-hidden="true" /> Trailing take profit - {fmtPct(ttp.pct, 2)} of filled position</span>
            <Badge tone={ttp.triggered ? 'ok' : ttp.activated ? 'ok' : 'neutral'}>
              {ttp.triggered ? 'Triggered' : ttp.activated ? 'Active - trailing' : 'Waiting for activation'}
            </Badge>
          </div>
          <div className="so-ttp-grid">
            <div><small>Activation</small><b>{Number(ttp.activationPrice) > 0 ? fmtPx(ttp.activationPrice) : `${fmtPct(ttp.activationProfitPct, 2)} profit`}</b></div>
            <div><small>Trail from high-water</small><b>{fmtPct(ttp.trailPct, 2)}</b></div>
            <div><small>High-water mark</small><b>{ttp.extremePrice != null ? fmtPx(ttp.extremePrice) : '-'}</b></div>
            <div><small>Trigger price now</small><b>{ttp.extremePrice != null ? fmtPx(dir === 1 ? ttp.extremePrice * (1 - ttp.trailPct / 100) : ttp.extremePrice * (1 + ttp.trailPct / 100)) : '-'}</b></div>
            <div><small>Filled / target</small><b>{fmtQty(ttp.filledQty || 0)} / {fmtQty(ttpTarget)}</b></div>
          </div>
        </div>
      )}
    </section>
  );
}

export default function OrderDetail({
  order, busy, notice, onDismissNotice, onClose, onPause, onResume, onCancel, onCloseAtMarket, onEdit, onActivate, onDelete, onReconcile,
}) {
  if (!order) return null;
  const meta = statusOf(order);
  const terminal = ['closed', 'cancelled', 'expired', 'failed'].includes(order.status);
  const remaining = Number(order.remainingQty) || 0;
  const filled = Number(order.filledQty) || 0;
  const planned = Number(order.plannedQty) || 0;
  const avgEntry = Number(order.avgEntryPrice) || 0;
  const refEntry = avgEntry || Number(order.entry?.price) || 0;
  const hasPosition = remaining > 1e-9;
  const canEdit = !terminal && order.status !== 'validating' && order.status !== 'closing';
  const liq = estimateLiquidation(order);
  const entryLevels = Array.isArray(order.entry?.levels) ? order.entry.levels : [];
  const fills = Array.isArray(order.fills) ? order.fills : [];
  const events = Array.isArray(order.events) ? [...order.events].reverse() : [];
  const filledPct = planned > 0 ? Math.min(100, (filled / planned) * 100) : 0;
  const remainingPct = planned > 0 ? Math.min(100, (remaining / planned) * 100) : 0;
  const unprotected = order.protectionStatus === 'active' && order.unprotectedAcknowledged && !order.stopLoss?.enabled && hasPosition;

  return (
    <div className="so-drawer-root" role="dialog" aria-modal="true" aria-label="Smart Order details">
      <button type="button" className="so-modal-backdrop" aria-label="Close details" onClick={onClose} />
      <aside className="so-drawer">
        <header className="so-drawer-head">
          <div className="so-drawer-title">
            <span className={`so-side-badge ${order.side === 'short' ? 'short' : 'long'}`}><i className={`fa-solid ${order.side === 'short' ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up'}`} aria-hidden="true" /></span>
            <div>
              <span className="so-eyebrow">{order.assetClass === 'forex' ? 'FOREX' : 'CRYPTO'} - {String(order.market || '').toUpperCase()} - SCANR DEMO</span>
              <h2>{displaySymbol(order.symbol)} <span className={`so-dir ${order.side === 'short' ? 'short' : 'long'}`}>{order.side === 'short' ? 'SHORT' : 'LONG'}</span></h2>
              <p>{order.name || `${ENTRY_TYPE_LABEL[order.entry?.type] || 'Smart'} entry plan`}</p>
            </div>
          </div>
          <div className="so-drawer-head-right">
            <Badge tone={meta.tone} icon={meta.icon}>{meta.label}</Badge>
            <button type="button" className="so-icon-btn" onClick={onClose} aria-label="Close details"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
          </div>
        </header>

        <div className="so-drawer-scroll">
          {notice && (
            <div className={`so-notice ${notice.type || 'info'}`} role="status">
              <i className={`fa-solid ${notice.type === 'error' ? 'fa-circle-exclamation' : notice.type === 'info' ? 'fa-circle-info' : 'fa-circle-check'}`} aria-hidden="true" />
              <span>{notice.text}</span>
              {onDismissNotice && <button type="button" onClick={onDismissNotice} aria-label="Dismiss"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>}
            </div>
          )}
          {unprotected && (
            <div className="so-alert warn">
              <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
              <div><b>Position is unprotected by choice.</b><p>You acknowledged that no stop loss is attached. Only take-profit targets and any trailing exit remain.</p></div>
            </div>
          )}
          {order.closeReason && (
            <div className={`so-alert ${order.closeReason === 'sl' || order.closeReason === 'failed' ? 'danger' : order.closeReason === 'tp' ? 'ok' : 'neutral'}`}>
              <i className="fa-solid fa-flag-checkered" aria-hidden="true" />
              <div>
                <b>Closure: {String(order.closeReason).replace(/_/g, ' ')}{order.closeDetail ? ` - ${String(order.closeDetail).replace(/_/g, ' ')}` : ''}</b>
                {order.failureReason && <p>{order.failureReason}</p>}
                <small>Closed {fmtDate(order.closedAt)} - realized {fmtSigned(order.realizedPnl)} after {fmtMoney(order.fees, 4)} fees.</small>
              </div>
            </div>
          )}

          <div className="so-next-action">
            <span><i className="fa-solid fa-satellite-dish" aria-hidden="true" /> Next expected action</span>
            <p>{order.nextAction || 'Waiting for the engine.'}</p>
          </div>

          <div className="so-kpi-grid">
            <Kpi label="Last price" value={fmtPx(order.lastPrice)} hint={order.updatedAt ? `Updated ${fmtDate(order.updatedAt)}` : ''} />
            <Kpi label="Average entry" value={avgEntry > 0 ? fmtPx(avgEntry) : (order.entry?.price ? fmtPx(order.entry.price) : '-')} hint={filled > 0 ? `From ${fmtQty(filled)} filled` : `${ENTRY_TYPE_LABEL[order.entry?.type] || 'Entry'} reference`} />
            <Kpi label="Position size" value={fmtQty(remaining)} hint={`of ${fmtQty(planned)} planned - ${fmtPct(remainingPct, 1)} still open`} />
            <Kpi label="Filled / remaining" value={`${fmtQty(filled)} / ${fmtQty(remaining)}`} hint={`${fmtPct(filledPct, 1)} of plan filled`} />
            <Kpi label="Unrealized P&L" value={fmtSigned(order.unrealizedPnl)} tone={toneClass(order.unrealizedPnl)} hint="Mark-to-market, before exit fees" />
            <Kpi label="Realized P&L" value={fmtSigned(order.realizedPnl)} tone={toneClass(order.realizedPnl)} hint={`After ${fmtMoney(order.fees, 4)} total fees`} />
            <Kpi label="Exposure / margin" value={fmtMoney(order.marginUsed)} hint={`${order.leverage || 1}x leverage - ${order.market}`} />
            <Kpi label="Stop distance" value={stopDistancePct(order) != null ? fmtPct(stopDistancePct(order), 2) : '-'} hint={order.stopLoss?.price ? `Stop at ${fmtPx(order.stopLoss.price)}` : 'No stop loss'} />
            <Kpi label="Estimated liquidation" value={liq != null ? fmtPx(liq) : 'N/A'} hint={liq != null ? 'Estimated from avg entry and leverage' : 'Spot / unleveraged'} />
            <Kpi label="Exit average" value={Number(order.exitAvgPrice) > 0 ? fmtPx(order.exitAvgPrice) : '-'} hint={`${fmtQty(order.closedQty || 0)} closed via exits`} />
          </div>

          <div className="so-fill-bars">
            <div>
              <span><small>Entry progress</small><b>{fmtQty(filled)} / {fmtQty(planned)}</b></span>
              <div className="so-fill-bar"><i style={{ width: `${filledPct}%` }} /></div>
            </div>
            <div>
              <span><small>Open position</small><b>{fmtQty(remaining)}</b></span>
              <div className="so-fill-bar is-profit"><i style={{ width: `${remainingPct}%` }} /></div>
            </div>
          </div>

          <ProtectionBlock order={order} />

          <section className="so-detail-section">
            <div className="so-detail-section-head">
              <h3><i className="fa-solid fa-list-check" aria-hidden="true" /> Entry orders</h3>
              <Badge tone="neutral">{ENTRY_TYPE_LABEL[order.entry?.type] || order.entry?.type} - {order.entry?.timeInForce || 'GTC'}</Badge>
            </div>
            <div className="so-level-table">
              <div className="so-level-head"><span>Level</span><span>Price</span><span>Allocation</span><span>Qty</span><span>Filled</span><span>Status</span></div>
              {entryLevels.map((lv, i) => (
                <div className="so-level-row" key={lv.id || i}>
                  <span>#{i + 1}</span>
                  <b>{lv.price != null && Number(lv.price) > 0 ? fmtPx(lv.price) : 'Market'}</b>
                  <span>{lv.pct != null ? fmtPct(lv.pct, 2) : '-'}</span>
                  <span>{fmtQty(lv.qty)}</span>
                  <span>{fmtQty(lv.filledQty || 0)}{Number(lv.avgFillPrice) > 0 ? ` @ ${fmtPx(lv.avgFillPrice)}` : ''}</span>
                  <Badge tone={lv.status === 'filled' ? 'ok' : lv.status === 'pending' ? 'neutral' : 'muted'}>{String(lv.status || 'pending').replace(/^./, (c) => c.toUpperCase())}</Badge>
                </div>
              ))}
            </div>
            {order.expiration?.enabled && (
              <div className="so-exp-line">
                <i className="fa-solid fa-hourglass-half" aria-hidden="true" />
                {order.expiration.type === 'time'
                  ? <>Expiry: <b>{fmtDate(order.expiration.expiresAt)}</b>{order.expiration.triggered ? ' (triggered)' : ''}</>
                  : <>Expiry when price is <b>{order.expiration.priceCondition?.op === 'below' ? 'at or below' : 'at or above'} {fmtPx(order.expiration.priceCondition?.price)}</b>{order.expiration.triggered ? ' (triggered)' : ''}</>}
                {' '}- {order.expiration.exitPosition ? 'also closes open position at expiry' : 'cancels unfilled entries only; open position keeps protection'}
              </div>
            )}
            {order.entry?.postOnly && <div className="so-exp-line"><i className="fa-solid fa-lock" aria-hidden="true" /> Post-only limit - the venue will reject it if it would cross the market.</div>}
          </section>

          {fills.length > 0 && (
            <section className="so-detail-section">
              <div className="so-detail-section-head">
                <h3><i className="fa-solid fa-receipt" aria-hidden="true" /> Fills ({fills.length})</h3>
                <Badge tone="neutral">Fees {fmtMoney(order.fees, 4)}</Badge>
              </div>
              <div className="so-fills-table">
                <div className="so-fills-head"><span>Time</span><span>Kind</span><span>Price</span><span>Qty</span><span>Fee</span><span>Gross P&L</span></div>
                {fills.map((f, i) => (
                  <div className="so-fills-row" key={f.id || i}>
                    <span>{fmtDate(f.at)}</span>
                    <Badge tone={f.kind === 'entry' ? 'info' : f.grossPnl > 0 ? 'ok' : f.grossPnl < 0 ? 'danger' : 'neutral'}>{String(f.kind || '').replace(/_/g, ' ')}</Badge>
                    <b>{fmtPx(f.price)}</b>
                    <span>{fmtQty(f.qty)}</span>
                    <span>{fmtMoney(f.fee, 4)}</span>
                    <span className={toneClass(f.grossPnl)}>{f.grossPnl != null ? fmtSigned(f.grossPnl) : '-'}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="so-detail-section">
            <div className="so-detail-section-head">
              <h3><i className="fa-solid fa-timeline" aria-hidden="true" /> Audit timeline</h3>
              <Badge tone="neutral">{events.length} events</Badge>
            </div>
            <div className="so-timeline">
              {events.map((ev, idx) => {
                const tone = eventTone(ev);
                return (
                  <article className={`so-timeline-item tone-${tone}`} key={ev.id || idx}>
                    <span className="so-timeline-dot"><i className={`fa-solid ${eventIcon(ev)}`} aria-hidden="true" /></span>
                    <div className="so-timeline-card">
                      <div className="so-timeline-top">
                        <span className="so-timeline-type">{String(ev.type || 'event').replace(/_/g, ' ')}</span>
                        <time dateTime={ev.at}>{fmtDate(ev.at)}</time>
                      </div>
                      <p>{ev.message}</p>
                      <EventDetails ev={ev} />
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        </div>

        <footer className="so-drawer-foot">
          {order.status === 'draft' && (
            <button type="button" className="so-btn primary" onClick={onActivate} disabled={busy}><i className="fa-solid fa-play" aria-hidden="true" /> Activate plan</button>
          )}
          {canEdit && order.status !== 'draft' && (
            <button type="button" className="so-btn ghost" onClick={onEdit} disabled={busy}><i className="fa-solid fa-pen" aria-hidden="true" /> Edit</button>
          )}
          {order.status === 'draft' && (
            <button type="button" className="so-btn ghost" onClick={onEdit} disabled={busy}><i className="fa-solid fa-pen" aria-hidden="true" /> Edit draft</button>
          )}
          {!terminal && order.status !== 'draft' && order.status !== 'validating' && order.status !== 'paused' && (
            <button type="button" className="so-btn ghost" onClick={onPause} disabled={busy}><i className="fa-solid fa-pause" aria-hidden="true" /> Pause</button>
          )}
          {order.status === 'paused' && (
            <button type="button" className="so-btn primary" onClick={onResume} disabled={busy}><i className="fa-solid fa-play" aria-hidden="true" /> Resume</button>
          )}
          {!terminal && order.status !== 'draft' && order.status !== 'validating' && (
            <button type="button" className="so-btn warn" onClick={onReconcile} disabled={busy} title="Compare the remaining quantity with the venue position"><i className="fa-solid fa-scale-balanced" aria-hidden="true" /> Sync</button>
          )}
          {!terminal && order.status !== 'draft' && order.status !== 'validating' && (
            <button type="button" className="so-btn danger-outline" onClick={onCancel} disabled={busy}><i className="fa-solid fa-ban" aria-hidden="true" /> Cancel</button>
          )}
          {hasPosition && !terminal && (
            <button type="button" className="so-btn danger" onClick={onCloseAtMarket} disabled={busy}><i className="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" /> Close at market</button>
          )}
          {(order.status === 'draft' || terminal) && (
            <button type="button" className="so-btn danger-outline" onClick={onDelete} disabled={busy}><i className="fa-solid fa-trash-can" aria-hidden="true" /> Delete</button>
          )}
        </footer>
      </aside>
    </div>
  );
}
