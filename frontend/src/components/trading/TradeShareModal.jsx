import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import TradeShareCard from './TradeShareCard';
import { renderTradeShareBlob, shareFileName, tradeCaption } from '../../utils/tradeShare';

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through to legacy copy */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

/** Share one trade's P&L: preview card, post to community chat, download for socials. */
export default function TradeShareModal({ trade, onClose, onToast }) {
  const [channels, setChannels] = useState([]);
  const [channel, setChannel] = useState('general');
  const [posting, setPosting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState(null); // { kind: 'ok' | 'err', text }
  const closeRef = useRef(null);
  const caption = useMemo(() => tradeCaption(trade), [trade]);
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    let alive = true;
    api.get(`/api/chat/channels?_=${Date.now()}`).then((d) => {
      if (!alive) return;
      const list = (d?.channels || []).filter((c) => !c.readOnly);
      setChannels(list);
      if (list.length && !list.some((c) => c.id === 'general')) setChannel(list[0].id);
    }).catch(() => { if (alive) setChannels([]); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    try { closeRef.current?.focus(); } catch { /* ignore */ }
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!trade) return null;
  const up = Number(trade.pnl) >= 0;
  const sym = trade.displaySymbol || trade.symbol;
  const channelName = channels.find((c) => c.id === channel)?.name || 'General';

  async function postToChat() {
    if (posting) return;
    setPosting(true); setMsg(null);
    try {
      await api.post('/api/chat/messages', { channel, kind: 'trade', trade });
      const text = `Shared to #${channelName}. Open Community chat to see your card.`;
      setMsg({ kind: 'ok', text });
      onToast?.(`P&L card shared to #${channelName}`);
    } catch (e) {
      const text = e.message || 'Could not share to chat.';
      setMsg({ kind: 'err', text });
      onToast?.(text, true);
    } finally { setPosting(false); }
  }

  async function downloadImage() {
    if (downloading) return;
    setDownloading(true); setMsg(null);
    try {
      const blob = await renderTradeShareBlob(trade);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = shareFileName(trade);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
      const text = 'Share image downloaded — post it to X, Instagram, WhatsApp or Telegram.';
      setMsg({ kind: 'ok', text });
      onToast?.('Share image downloaded');
    } catch (e) {
      const text = e.message || 'Could not create the share image.';
      setMsg({ kind: 'err', text });
    } finally { setDownloading(false); }
  }

  async function copyCaption() {
    const ok = await copyText(caption);
    setCopied(ok);
    setMsg(ok
      ? { kind: 'ok', text: 'Caption copied — paste it with the downloaded image on social media.' }
      : { kind: 'err', text: 'Could not copy automatically — select the caption text and copy it.' });
    if (ok) setTimeout(() => setCopied(false), 2200);
  }

  async function nativeShare() {
    if (sharing) return;
    setSharing(true); setMsg(null);
    try {
      const blob = await renderTradeShareBlob(trade);
      const file = new File([blob], shareFileName(trade), { type: 'image/png' });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        await copyText(caption);
        setMsg({ kind: 'ok', text: 'This browser cannot share files — caption copied, use Download image instead.' });
        return;
      }
      await navigator.share({ files: [file], title: `Scanr · ${sym} ${up ? 'profit' : 'loss'}`, text: caption });
    } catch (e) {
      if (e?.name !== 'AbortError') setMsg({ kind: 'err', text: e.message || 'Could not open the share sheet.' });
    } finally { setSharing(false); }
  }

  return (
    <div className="tsm-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="tsm-modal" role="dialog" aria-modal="true" aria-labelledby="tsm-title">
        <div className="tsm-head">
          <div>
            <h3 id="tsm-title"><i className="fa-solid fa-share-nodes" aria-hidden="true" /> Share your P&amp;L</h3>
            <p>{sym} · {trade.status === 'open' ? 'Open position' : 'Closed trade'} · {up ? 'Profit' : 'Loss'} card</p>
          </div>
          <button ref={closeRef} type="button" className="tsm-close" onClick={onClose} aria-label="Close share dialog"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
        </div>

        <div className="tsm-body">
          <div className="tsm-preview">
            <TradeShareCard trade={trade} />
          </div>

          <div className="tsm-side">
            <div className="tsm-block">
              <span className="tsm-block-title">Share in Scanr chat</span>
              <div className="tsm-chat-row">
                <select className="tsm-select" value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Channel to share in">
                  {(channels.length ? channels : [{ id: 'general', name: 'General' }]).map((c) => (
                    <option key={c.id} value={c.id}># {c.name}</option>
                  ))}
                </select>
                <button type="button" className="tsm-btn primary" onClick={postToChat} disabled={posting}>
                  <i className={`fa-solid ${posting ? 'fa-circle-notch fa-spin' : 'fa-paper-plane'}`} aria-hidden="true" /> {posting ? 'Sharing…' : 'Share to chat'}
                </button>
              </div>
            </div>

            <div className="tsm-block">
              <span className="tsm-block-title">Share on social media</span>
              <div className="tsm-actions">
                <button type="button" className="tsm-btn" onClick={downloadImage} disabled={downloading}>
                  <i className={`fa-solid ${downloading ? 'fa-circle-notch fa-spin' : 'fa-download'}`} aria-hidden="true" /> {downloading ? 'Creating…' : 'Download image'}
                </button>
                <button type="button" className="tsm-btn" onClick={copyCaption}>
                  <i className={`fa-solid ${copied ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" /> {copied ? 'Copied' : 'Copy caption'}
                </button>
                {canNativeShare && (
                  <button type="button" className="tsm-btn ghost" onClick={nativeShare} disabled={sharing} style={{ flexBasis: '100%' }}>
                    <i className={`fa-solid ${sharing ? 'fa-circle-notch fa-spin' : 'fa-share-nodes'}`} aria-hidden="true" /> {sharing ? 'Opening…' : 'Share via apps…'}
                  </button>
                )}
              </div>
              <textarea className="tsm-caption" readOnly value={caption} onFocus={(e) => e.target.select()} aria-label="Social media caption" />
              <p className="tsm-note" style={{ marginTop: 8 }}>The downloaded PNG is 1200×900 — ready for X, Instagram, WhatsApp or Telegram. Caption includes the trade stats and hashtags.</p>
            </div>

            {msg && (
              <div className={`tsm-msg ${msg.kind}`} role="status">
                <i className={`fa-solid ${msg.kind === 'ok' ? 'fa-circle-check' : 'fa-circle-exclamation'}`} aria-hidden="true" />
                <span>{msg.text}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
