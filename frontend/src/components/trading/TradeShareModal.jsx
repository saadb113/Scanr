import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import TradeShareCard from './TradeShareCard';
import { renderTradeShareBlob, shareFileName, tradeCaption, socialTarget } from '../../utils/tradeShare';
export { socialTarget };

// Platforms offered in "Share on social media". X / Facebook / LinkedIn /
// WhatsApp / Telegram / Reddit open a composer pointing at the public share
// card (/s/:id) so the platform unfurls the 1200x900 image + caption.
// Instagram has no web share intent, so it downloads the PNG, copies the
// caption and opens Instagram.
const SOCIALS = [
  { key: 'x', label: 'X', icon: 'fa-brands fa-x-twitter' },
  { key: 'facebook', label: 'Facebook', icon: 'fa-brands fa-facebook-f' },
  { key: 'instagram', label: 'Instagram', icon: 'fa-brands fa-instagram' },
  { key: 'linkedin', label: 'LinkedIn', icon: 'fa-brands fa-linkedin-in' },
  { key: 'whatsapp', label: 'WhatsApp', icon: 'fa-brands fa-whatsapp' },
  { key: 'telegram', label: 'Telegram', icon: 'fa-brands fa-telegram' },
  { key: 'reddit', label: 'Reddit', icon: 'fa-brands fa-reddit-alien' },
];
const LINK_PREVIEW_SOCIALS = new Set(['facebook', 'linkedin', 'reddit']);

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

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    try {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('Could not read the share image.'));
      r.readAsDataURL(blob);
    } catch (e) { reject(e); }
  });
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
}


/** Share one trade's P&L: preview card, post to community chat, download for socials. */
export default function TradeShareModal({ trade, onClose, onToast }) {
  const [channels, setChannels] = useState([]);
  const [channel, setChannel] = useState('general');
  const [posting, setPosting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [socialBusy, setSocialBusy] = useState(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState(null); // { kind: 'ok' | 'err', text }
  const closeRef = useRef(null);
  const linkRef = useRef(null);
  const linkPromiseRef = useRef(null);
  const [consented, setConsented] = useState(false);
  const [shareLink, setShareLink] = useState(null);
  const tradeKey = trade ? `${trade.id || trade.symbol || ''}|${trade.entryPrice || ''}|${trade.pnl || ''}|${trade.closedAt || trade.openedAt || ''}` : '';
  const tradeKeyRef = useRef(tradeKey);
  // Reset cached link when the trade changes while mounted [CHART-26].
  useEffect(() => {
    if (tradeKeyRef.current !== tradeKey) {
      tradeKeyRef.current = tradeKey;
      linkRef.current = null;
      linkPromiseRef.current = null;
      setShareLink(null);
      setConsented(false);
    }
  }, [tradeKey]);
  const caption = useMemo(() => tradeCaption(trade), [trade]);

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

  // Public share card (/s/:id) used by the social buttons; created once per modal.
  const ensureShareLink = useCallback(async () => {
    if (linkRef.current) return linkRef.current;
    if (!linkPromiseRef.current) {
      linkPromiseRef.current = (async () => {
        const blob = await renderTradeShareBlob(trade);
        const image = await blobToDataUrl(blob);
        const res = await api.post('/api/share/trade', { trade, caption, image });
        const origin = window.location.origin;
        linkRef.current = { id: res.id, path: res.path, url: `${origin}${res.path}`, imageUrl: `${origin}${res.imagePath}` };
        setShareLink(linkRef.current);
        return linkRef.current;
      })().catch((e) => {
        linkPromiseRef.current = null;
        throw e;
      });
    }
    return linkPromiseRef.current;
  }, [trade, caption]);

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
      triggerDownload(blob, shareFileName(trade));
      const text = 'Share image downloaded — post it to X, Instagram, Facebook, LinkedIn, WhatsApp or Telegram.';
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

  async function shareOn(key) {
    if (socialBusy) return;
    // Explicit consent before any public link is created [CHART-21].
    if (key !== 'instagram' && !linkRef.current && !consented) {
      setMsg({ kind: 'err', text: 'Tick the public-link notice below first — sharing creates a public link anyone can view.' });
      return;
    }
    const plat = SOCIALS.find((s) => s.key === key);
    if (!plat) return;
    setSocialBusy(key); setMsg(null);
    // Opened synchronously inside the click so the browser does not treat the
    // post-await navigation as a pop-up.
    let popup = null;
    try { popup = window.open('about:blank', '_blank'); } catch { popup = null; }
    const go = (target) => {
      if (popup) {
        try { popup.opener = null; } catch { /* ignore */ }
        try { popup.location.replace(target); return true; } catch { /* ignore */ }
      }
      return !!window.open(target, '_blank', 'noopener,noreferrer');
    };
    try {
      if (key === 'instagram') {
        const blob = await renderTradeShareBlob(trade);
        triggerDownload(blob, shareFileName(trade));
        const copiedOk = await copyText(caption);
        const opened = go('https://www.instagram.com/');
        setMsg({
          kind: 'ok',
          text: copiedOk
            ? 'Image downloaded and caption copied — attach and paste them in your Instagram post.'
            : 'Image downloaded — copy the caption and attach the image in your Instagram post.',
        });
        if (!opened) setMsg({ kind: 'ok', text: 'Image downloaded and caption copied — open Instagram and attach them.' });
        onToast?.('Ready for Instagram — image downloaded');
        return;
      }

      let link = null;
      try { link = await ensureShareLink(); } catch { link = null; }
      const target = socialTarget(key, caption, link?.url || '');
      if (!target) { try { popup?.close(); } catch { /* ignore */ } }
      const opened = target ? go(target) : false;

      if ((LINK_PREVIEW_SOCIALS.has(key) || key === 'telegram') && !link) {
        try { popup?.close(); } catch { /* no orphan blank tab [CHART-21] */ }
        // No public link available: still hand the user the image + caption.
        try {
          const blob = await renderTradeShareBlob(trade);
          triggerDownload(blob, shareFileName(trade));
        } catch { /* ignore */ }
        await copyText(caption);
        setMsg({ kind: 'ok', text: `${plat.label} couldn't load a link preview — caption copied and image downloaded. Attach them in your post.` });
        return;
      }
      if (!opened) {
        setMsg({ kind: 'err', text: 'Your browser blocked the pop-up. Allow pop-ups for Scanr and try again.' });
        return;
      }
      setMsg({
        kind: 'ok',
        text: link
          ? `Opening ${plat.label} — your P&L card image and caption will preview in the post.`
          : `Opening ${plat.label} with your caption.`,
      });
    } catch (e) {
      try { popup?.close(); } catch { /* ignore */ }
      setMsg({ kind: 'err', text: e?.message || `Could not share to ${plat.label}.` });
    } finally {
      setSocialBusy(null);
    }
  }

  async function revokeLink() {
    if (!shareLink?.id) return;
    try {
      await api.del(`/api/share/trade/${encodeURIComponent(shareLink.id)}`);
      linkRef.current = null; linkPromiseRef.current = null; setShareLink(null); setConsented(false);
      setMsg({ kind: 'ok', text: 'Public share link revoked — it no longer opens.' });
    } catch (e) { setMsg({ kind: 'err', text: e.message || 'Could not revoke the link.' }); }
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
              </div>
              <div className="tsm-social-grid" role="group" aria-label="Post on social media">
                {SOCIALS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    className={`tsm-social-btn ${s.key}`}
                    data-social={s.key}
                    onClick={() => shareOn(s.key)}
                    disabled={!!socialBusy}
                    aria-label={`Share on ${s.label}`}
                  >
                    <i className={socialBusy === s.key ? 'fa-solid fa-circle-notch fa-spin' : s.icon} aria-hidden="true" />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
              <textarea className="tsm-caption" readOnly value={caption} onFocus={(e) => e.target.select()} aria-label="Social media caption" />
              <label className="tsm-note" style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input type="checkbox" checked={consented} onChange={(e) => setConsented(e.target.checked)} />
                <span>Create a <strong>public link</strong> for this card: anyone with the link can view it without signing in. You can revoke it below at any time. Instagram only downloads the image (no link).</span>
              </label>
              {shareLink && (
                <p className="tsm-note">
                  Public link: <a href={shareLink.url} target="_blank" rel="noreferrer">{shareLink.url}</a>{' '}
                  <button type="button" className="tsm-btn" onClick={revokeLink}>Revoke link</button>
                </p>
              )}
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
