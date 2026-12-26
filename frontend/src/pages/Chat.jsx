import { useCallback, useEffect, useRef, useState } from 'react';
import { api, API_BASE } from '../api/client';
import { useConfirm } from '../components/ConfirmDialog';
import TradeShareCard from '../components/trading/TradeShareCard';
import './Chat.css';

const FALLBACK_REACTIONS = [
  { key: 'like', emoji: '👍', label: 'Like' },
  { key: 'fire', emoji: '🔥', label: 'Fire' },
  { key: 'heart', emoji: '❤️', label: 'Love' },
  { key: 'laugh', emoji: '😂', label: 'Haha' },
  { key: 'wow', emoji: '😮', label: 'Wow' },
  { key: 'target', emoji: '🎯', label: 'Bullseye' },
  { key: 'rocket', emoji: '🚀', label: 'Rocket' },
  { key: 'clap', emoji: '👏', label: 'Clap' },
];
const PNL_PERIODS = [['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'All time']];
const MAX_ATTACH = 4;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const CHANNEL_EMOJI = {
  announcements: '📣', 'whats-new': '🎉', introductions: '👋', general: '💬',
  feedback: '💬', 'feature-requests': '💡',
};
const AVATAR_COLORS = ['#b2184d', '#0f766e', '#7c3aed', '#b45309', '#1d4ed8', '#be123c', '#0e7490', '#c2410c', '#15803d', '#9333ea'];
function avatarColor(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

const initials = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
};
const dayKey = (d) => { const dt = new Date(d); return `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`; };
function dayLabel(iso) {
  const d = new Date(iso); const now = new Date();
  const today = dayKey(now);
  const y = new Date(now.getTime() - 24 * 3600 * 1000);
  if (dayKey(d) === today) return 'Today';
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
const fmtDateTime = (iso) => { try { return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
function relTime(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? '' : 's'} ago`;
  const mo = Math.round(day / 30);
  if (mo < 12) return `${mo} month${mo === 1 ? '' : 's'} ago`;
  const yr = Math.round(mo / 12);
  return `${yr} year${yr === 1 ? '' : 's'} ago`;
}
const fmtNum = (n) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00');
const fmtSigned = (n) => { if (!Number.isFinite(Number(n))) return '—'; const v = Number(n); return `${v > 0 ? '+' : ''}${fmtNum(v)}`; };

function linkify(text) {
  const src = String(text || '');
  const re = /(https?:\/\/[^\s<>"']+)/gi;
  const out = []; let last = 0; let m; let k = 0;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    let url = m[0]; let trail = '';
    const tm = url.match(/[),.;!?]+$/); if (tm) { trail = tm[0]; url = url.slice(0, -trail.length); }
    out.push(<a key={`l${k++}`} href={url} target="_blank" rel="noopener noreferrer">{url}</a>);
    if (trail) out.push(trail);
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

// ---- Image preparation: shrink big screenshots in the browser before upload ----
function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
}
function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image could not be opened.'));
    img.src = src;
  });
}
async function prepareImage(file) {
  if (!IMAGE_TYPES.includes(String(file.type || '').toLowerCase())) {
    throw new Error('Only PNG, JPG, WebP or GIF images can be attached.');
  }
  if (file.size > 25 * 1024 * 1024) throw new Error('Image is too large (max 25 MB).');
  const raw = await readFileAsDataURL(file);
  if (file.type === 'image/gif') {
    if (file.size > 3 * 1024 * 1024) throw new Error('GIFs need to be under 3 MB.');
    return { dataUrl: raw, width: null, height: null, name: file.name || 'image.gif' };
  }
  const img = await loadImageEl(raw);
  const sw = img.naturalWidth || img.width || 1;
  const sh = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, 1600 / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  let out = canvas.toDataURL('image/webp', 0.86);
  if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', 0.86);
  if (out.length > 4 * 1024 * 1024) throw new Error('Image is still too large after compression — try a smaller screenshot.');
  return { dataUrl: out, width: w, height: h, name: (file.name || 'image').replace(/\.[^.]+$/, '') + (out.startsWith('data:image/webp') ? '.webp' : '.jpg') };
}

function PnlCard({ pnl }) {
  const up = Number(pnl.netPnl) >= 0;
  return (
    <div className={`cht-pnl ${up ? 'up' : 'down'}`}>
      <div className="cht-pnl-head">
        <span><i className="fa-solid fa-chart-line" aria-hidden="true" /> Journal P&amp;L · {pnl.label}</span>
        <b>{up ? '+' : ''}{fmtNum(pnl.netPnl)} <small>{pnl.unit || 'USDT'}</small></b>
      </div>
      <div className="cht-pnl-grid">
        <div><small>Closed trades</small><b>{pnl.closed}</b></div>
        <div><small>Win rate</small><b>{pnl.winRate == null ? '—' : `${pnl.winRate}%`}</b></div>
        <div><small>Wins / Losses</small><b><span className="up">{pnl.wins}W</span> · <span className="down">{pnl.losses}L</span></b></div>
        <div><small>Best / Worst</small><b>{fmtSigned(pnl.bestTrade)} / {fmtSigned(pnl.worstTrade)}</b></div>
      </div>
    </div>
  );
}

function MessageRow({ m, reactions, reactFor, setReactFor, onToggleReaction, onDelete, delBusy, onOpenThread, onImageClick, inThread = false, hideReplyLink = false }) {
  const images = Array.isArray(m.images) ? m.images : [];
  const active = reactFor === m.id;
  return (
    <div className={`cht-msg${m.mine ? ' mine' : ''}${m.authorRole === 'admin' ? ' admin' : ''}${m.deletedAt ? ' is-deleted' : ''}${inThread ? ' in-thread' : ''}`} data-msg-id={m.id}>
      <span className={`cht-avatar${m.authorRole === 'admin' ? ' admin' : ''}`} aria-hidden="true" style={m.authorRole === 'admin' ? undefined : { background: avatarColor(m.authorName) }}>{initials(m.authorName)}</span>
      <div className="cht-msg-body">
        <div className="cht-msg-head">
          <strong className="cht-author">{m.authorName}</strong>
          {m.authorRole === 'admin' && <span className="cht-badge admin">Admin</span>}
          {m.mine && m.authorRole !== 'admin' && <span className="cht-badge you">You</span>}
          <time dateTime={m.createdAt} title={new Date(m.createdAt).toLocaleString()}>{inThread ? fmtDateTime(m.createdAt) : fmtTime(m.createdAt)}</time>
        </div>
        {m.deletedAt ? (
          <div className="cht-msg-deleted"><i className="fa-solid fa-ban" aria-hidden="true" /> This message was deleted</div>
        ) : (
          <>
            {m.kind === 'trade' && m.trade ? (
              <div className="cht-trade-wrap"><TradeShareCard trade={m.trade} /></div>
            ) : m.kind === 'pnl' && m.pnl ? (
              <PnlCard pnl={m.pnl} />
            ) : m.body ? (
              <div className="cht-msg-text">{linkify(m.body)}</div>
            ) : null}
            {images.length > 0 && (
              <div className={`cht-images n${Math.min(images.length, 4)}`}>
                {images.map((img, i) => (
                  <button key={img.id || i} type="button" className="cht-img-btn" onClick={() => onImageClick?.(img)} aria-label={`Open image ${img.name || ''}`.trim()}>
                    <img src={img.url} alt={img.name || 'Attached image'} loading="lazy" />
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {!m.deletedAt && (
          <div className="cht-msg-foot">
            <div className="cht-reactions">
              {(m.reactions || []).map((r) => {
                const def = reactions.find((x) => x.key === r.key);
                return (
                  <button key={r.key} type="button" className={`cht-react-pill${r.mine ? ' mine' : ''}`} onClick={() => onToggleReaction(m, r.key)} title={def?.label || r.key} aria-label={`${def?.label || r.key} reaction, ${r.count}`} aria-pressed={r.mine}>
                    <span className="cht-emoji" aria-hidden="true">{def?.emoji || '👍'}</span> <span>{r.count}</span>
                  </button>
                );
              })}
              <div className="cht-react-wrap">
                <button type="button" className={`cht-react-add${active ? ' open' : ''}`} onClick={() => setReactFor(active ? null : m.id)} aria-label="React to this message" title="React">
                  <i className="fa-regular fa-face-smile" aria-hidden="true" />
                </button>
                {active && (
                  <div className="cht-react-picker" role="menu" aria-label="Choose a reaction">
                    {reactions.map((r) => (
                      <button key={r.key} type="button" role="menuitem" title={r.label} aria-label={r.label} onClick={() => onToggleReaction(m, r.key)}>
                        <span className="cht-emoji" aria-hidden="true">{r.emoji}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        {!m.deletedAt && !m.parentId && !hideReplyLink && m.replyCount > 0 && (
          <button type="button" className="cht-replies" onClick={() => onOpenThread?.(m.id)}>
            <span className="cht-replies-ic" aria-hidden="true"><i className="fa-solid fa-comment-dots" /></span>
            <span className="cht-replies-link">{m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}</span>
            {m.lastReplyAt && <span className="cht-replies-meta">· Last reply {relTime(m.lastReplyAt)}</span>}
          </button>
        )}
      </div>
      {!m.deletedAt && (
        <div className="cht-msg-actions">
          {onOpenThread && !m.parentId && (
            <button type="button" className="cht-reply-btn" onClick={() => onOpenThread(m.id)} title="Reply in thread" aria-label={`Reply to ${m.authorName}`}>
              <i className="fa-solid fa-reply" aria-hidden="true" />
            </button>
          )}
          {m.canDelete && (
            <button type="button" className="cht-del-btn" onClick={() => onDelete(m)} disabled={delBusy === m.id} title="Delete message" aria-label="Delete message">
              <i className={`fa-regular ${delBusy === m.id ? 'fa-circle-notch fa-spin' : 'fa-trash-can'}`} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Composer({ placeholder, onSend, onError, sending, onOpenPnl, note = '', inputRef, autoFocus = false, compact = false }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState([]);
  const fileRef = useRef(null);
  const localRef = useRef(null);
  const tarea = inputRef || localRef;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const uploading = items.some((i) => i.uploading);
  const hasReady = items.some((i) => i.image && !i.uploading && !i.error);
  const hasFailed = items.some((i) => i.error);

  useEffect(() => { if (autoFocus) tarea.current?.focus(); }, [autoFocus, tarea]);
  useEffect(() => () => {
    itemsRef.current.forEach((it) => { if (it.preview?.startsWith('blob:')) URL.revokeObjectURL(it.preview); });
  }, []);

  function addFiles(fileList) {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    const room = MAX_ATTACH - itemsRef.current.length;
    if (room <= 0) { onError?.(`You can attach up to ${MAX_ATTACH} images per message.`); return; }
    const chosen = files.slice(0, room);
    if (files.length > room) onError?.(`Only ${MAX_ATTACH} images can be attached — extra files were skipped.`);
    for (const file of chosen) {
      const key = `u_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const preview = IMAGE_TYPES.includes(String(file.type || '').toLowerCase()) ? URL.createObjectURL(file) : '';
      setItems((prev) => [...prev, { key, name: file.name || 'image', preview, uploading: true, error: '' }]);
      (async () => {
        try {
          const prepared = await prepareImage(file);
          const res = await api.post('/api/chat/uploads', prepared);
          setItems((prev) => prev.map((it) => (it.key === key ? { ...it, uploading: false, image: res.image, preview: it.preview || res.image.url } : it)));
        } catch (err) {
          setItems((prev) => prev.map((it) => (it.key === key ? { ...it, uploading: false, error: err.message || 'Upload failed' } : it)));
          onError?.(err.message || 'Could not upload that image.');
        }
      })();
    }
  }
  function removeItem(key) {
    setItems((prev) => {
      const hit = prev.find((i) => i.key === key);
      if (hit?.preview?.startsWith('blob:')) URL.revokeObjectURL(hit.preview);
      return prev.filter((i) => i.key !== key);
    });
  }
  async function submit(e) {
    e?.preventDefault();
    if (sending) return;
    if (uploading) { onError?.('Wait for the image to finish uploading.'); return; }
    if (hasFailed) { onError?.('Remove the failed image before sending.'); return; }
    const body = text.trim();
    const images = items.filter((i) => i.image && !i.error).map((i) => i.image.id);
    if (!body && !images.length) { tarea.current?.focus(); return; }
    const ok = await onSend(body, images);
    if (ok) {
      setText('');
      setItems((prev) => {
        prev.forEach((it) => { if (it.preview?.startsWith('blob:')) URL.revokeObjectURL(it.preview); });
        return [];
      });
    }
  }

  return (
    <form className={`cht-composer${compact ? ' is-compact' : ''}`} onSubmit={submit}>
      {items.length > 0 && (
        <div className="cht-attach-strip" aria-label="Attached images">
          {items.map((it) => (
            <div key={it.key} className={`cht-attach${it.error ? ' has-error' : ''}`}>
              {it.preview ? <img src={it.preview} alt={it.name} /> : <span className="cht-attach-file"><i className="fa-regular fa-image" aria-hidden="true" /></span>}
              {it.uploading && <span className="cht-attach-spin"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /></span>}
              {it.error && <span className="cht-attach-err" title={it.error}><i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /></span>}
              <button type="button" className="cht-attach-remove" onClick={() => removeItem(it.key)} aria-label={`Remove ${it.name}`}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="cht-composer-box">
        <input ref={fileRef} className="cht-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} aria-label="Attach images" tabIndex={-1} />
        <button type="button" className="cht-attach-btn" onClick={() => fileRef.current?.click()} title="Attach images" aria-label="Attach images">
          <i className="fa-solid fa-paperclip" aria-hidden="true" />
        </button>
        <textarea
          ref={tarea}
          className="cht-input"
          rows={1}
          value={text}
          maxLength={2000}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); submit(); } }}
        />
        {onOpenPnl && (
          <button type="button" className="cht-compose-tool" onClick={onOpenPnl} title="Share your P&L" aria-label="Share your P&L">
            <i className="fa-solid fa-chart-line" aria-hidden="true" />
          </button>
        )}
        <button type="submit" className="cht-send" disabled={sending || uploading || hasFailed || (!text.trim() && !hasReady)} aria-label="Send message" title="Send">
          <i className={`fa-solid ${sending ? 'fa-circle-notch fa-spin' : 'fa-paper-plane'}`} aria-hidden="true" />
        </button>
      </div>
      {note && <div className="cht-compose-note"><i className="fa-solid fa-lock" aria-hidden="true" /> {note}</div>}
    </form>
  );
}

export default function Chat() {
  const { confirm } = useConfirm();
  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState('');
  const [active, setActive] = useState({ type: 'channel', id: 'general' });
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [search, setSearch] = useState('');
  const [searchApplied, setSearchApplied] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [reactFor, setReactFor] = useState(null);
  const [delBusy, setDelBusy] = useState('');
  const [sideOpen, setSideOpen] = useState(false);
  const [socketOn, setSocketOn] = useState(false);
  const [pnlOpen, setPnlOpen] = useState(false);
  const [pnlPeriod, setPnlPeriod] = useState('30d');
  const [pnlPreview, setPnlPreview] = useState(null);
  const [pnlLoading, setPnlLoading] = useState(false);
  const [pnlSending, setPnlSending] = useState(false);
  const [pnlError, setPnlError] = useState('');
  const [thread, setThread] = useState(null); // { rootId, root, replies, loading, error }
  const [threadSending, setThreadSending] = useState(false);
  const [lightbox, setLightbox] = useState(null);

  const activeRef = useRef(active);
  const appliedSearchRef = useRef('');
  const reqSeq = useRef(0);
  const refreshTimer = useRef(null);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const taRef = useRef(null);
  const threadRef = useRef(null);
  threadRef.current = thread;
  const threadReq = useRef(0);
  const threadScrollRef = useRef(null);
  const threadStickRef = useRef(true);

  const activeKey = active.type === 'channel' ? `c:${active.id}` : active.type === 'support' ? 'support' : `t:${active.userId}`;
  const isAdmin = meta?.me?.role === 'admin';
  const reactions = meta?.reactions || FALLBACK_REACTIONS;

  const loadMeta = useCallback(async () => {
    try {
      const d = await api.get(`/api/chat/channels?_=${Date.now()}`);
      setMeta(d);
      setMetaError('');
    } catch (e) {
      setMetaError(e.message || 'Could not load chat channels.');
    }
  }, []);

  function pageUrl(view, extra = {}) {
    const params = new URLSearchParams();
    if (view.type === 'channel') params.set('channel', view.id);
    else if (view.type === 'support') params.set('channel', 'support');
    else { params.set('channel', 'support'); params.set('userId', view.userId); }
    if (extra.before) params.set('before', extra.before);
    if (extra.q) params.set('q', extra.q);
    params.set('limit', '50');
    return `/api/chat/messages?${params.toString()}`;
  }

  const fetchMessagesFor = useCallback(async (view, opts = {}) => {
    const seq = ++reqSeq.current;
    if (opts.loading) { setLoadingMsgs(true); setMessages([]); setHasMore(false); }
    try {
      const d = await api.get(pageUrl(view, { q: appliedSearchRef.current }));
      if (seq !== reqSeq.current) return;
      setMessages(Array.isArray(d.messages) ? d.messages : []);
      setHasMore(!!d.hasMore);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      if (!opts.silent) setError(e.message || 'Could not load messages.');
    } finally {
      if (seq === reqSeq.current) setLoadingMsgs(false);
    }
  }, []);

  const fetchThread = useCallback(async (rootId) => {
    if (!rootId) return;
    const seq = ++threadReq.current;
    try {
      const d = await api.get(`/api/chat/messages/${rootId}/thread`);
      if (seq !== threadReq.current) return;
      setThread((t) => (t && t.rootId === rootId ? { ...t, root: d.root, replies: Array.isArray(d.replies) ? d.replies : [], loading: false, error: '' } : t));
    } catch (e) {
      if (seq !== threadReq.current) return;
      setThread((t) => (t && t.rootId === rootId ? { ...t, loading: false, error: e.message || 'Could not load this thread.' } : t));
    }
  }, []);

  const refreshActiveSilently = useCallback(async () => {
    const view = activeRef.current;
    await fetchMessagesFor(view, { silent: true });
    const t = threadRef.current;
    if (t?.rootId) fetchThread(t.rootId);
    loadMeta();
  }, [fetchMessagesFor, fetchThread, loadMeta]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => { refreshActiveSilently(); }, 260);
  }, [refreshActiveSilently]);

  // Initial load
  useEffect(() => { loadMeta(); }, [loadMeta]);

  // Load messages whenever the active conversation or applied search changes.
  useEffect(() => {
    stickRef.current = true;
    setReactFor(null);
    setThread(null);
    threadReq.current += 1;
    (async () => {
      await fetchMessagesFor(activeRef.current, { loading: true });
      loadMeta();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, searchApplied]);

  // Debounced search
  useEffect(() => {
    const next = search.trim();
    const t = setTimeout(() => {
      if (next === appliedSearchRef.current) return;
      appliedSearchRef.current = next;
      setSearchApplied(next);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  // Keep pinned to the newest message when already at the bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Keep the thread pinned to its newest reply while open
  useEffect(() => {
    const el = threadScrollRef.current;
    if (el && thread && threadStickRef.current) el.scrollTop = el.scrollHeight;
  }, [thread?.rootId, thread?.replies?.length, thread?.loading]);

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightbox) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setLightbox(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  // Realtime via socket.io with polling as a fallback
  useEffect(() => {
    let cancelled = false; let sock = null; let scriptPromise = null;
    (async () => {
      try {
        if (typeof window.io !== 'function') {
          if (!scriptPromise) {
            scriptPromise = new Promise((resolve, reject) => {
              const s = document.createElement('script');
              s.src = `${API_BASE || ''}/socket.io/socket.io.js`;
              s.async = true;
              s.onload = () => (typeof window.io === 'function' ? resolve() : reject(new Error('socket client unavailable')));
              s.onerror = () => reject(new Error('socket client failed to load'));
              document.head.appendChild(s);
            });
          }
          await scriptPromise;
        }
        if (cancelled || typeof window.io !== 'function') return;
        sock = window.io(API_BASE || undefined, { withCredentials: true });
        sock.on('connect', () => { if (!cancelled) setSocketOn(true); });
        sock.on('disconnect', () => { if (!cancelled) setSocketOn(false); });
        sock.on('connect_error', () => { if (!cancelled) setSocketOn(false); });
        const onEvent = () => scheduleRefresh();
        sock.on('chat:message', onEvent);
        sock.on('chat:message_deleted', onEvent);
        sock.on('chat:reaction', onEvent);
      } catch (_) {
        if (!cancelled) setSocketOn(false);
      }
    })();
    return () => {
      cancelled = true;
      try { sock?.disconnect(); } catch (_) { /* ignore */ }
    };
  }, [scheduleRefresh]);

  // Polling fallback when realtime is not connected (also catches anything missed)
  useEffect(() => {
    if (socketOn) return undefined;
    const id = setInterval(() => { if (!document.hidden) refreshActiveSilently(); }, 4500);
    return () => clearInterval(id);
  }, [socketOn, refreshActiveSilently]);

  // Refresh on tab focus
  useEffect(() => {
    const onFocus = () => { if (!document.hidden) refreshActiveSilently(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [refreshActiveSilently]);

  // Close reaction picker on outside click
  useEffect(() => {
    if (!reactFor) return undefined;
    const onDown = (e) => {
      if (e.target.closest && e.target.closest('.cht-react-wrap')) return;
      setReactFor(null);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [reactFor]);

  function closeThread() {
    threadReq.current += 1;
    setThread(null);
  }

  function openThread(rootId) {
    if (!rootId) return;
    const rootFromList = messages.find((m) => m.id === rootId) || null;
    if (threadRef.current?.rootId === rootId && !threadRef.current.error) return;
    threadStickRef.current = true;
    setReactFor(null);
    setThread({ rootId, root: rootFromList, replies: [], loading: true, error: '' });
    fetchThread(rootId);
  }

  function selectActive(next) {
    if (next.type === 'channel' && next.id === activeRef.current.id && activeRef.current.type === 'channel') { setSideOpen(false); return; }
    if (next.type === 'support' && activeRef.current.type === 'support') { setSideOpen(false); return; }
    if (next.type === 'thread' && activeRef.current.type === 'thread' && next.userId === activeRef.current.userId) { setSideOpen(false); return; }
    setActive(next);
    activeRef.current = next;
    setSearch('');
    appliedSearchRef.current = '';
    setSearchApplied('');
    setError('');
    setPnlOpen(false);
    setSideOpen(false);
    closeThread();
  }

  function upsertMessage(msg) {
    if (!msg || !msg.id) return;
    setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev.map((m) => (m.id === msg.id ? msg : m)) : [...prev, msg]));
  }

  async function sendMessage(body, imageIds = []) {
    if (sending) return false;
    setSending(true); setError('');
    try {
      const view = activeRef.current;
      const payload = { channel: view.type === 'channel' ? view.id : 'support', body };
      if (view.type === 'thread') payload.userId = view.userId;
      if (imageIds.length) payload.imageIds = imageIds;
      const res = await api.post('/api/chat/messages', payload);
      stickRef.current = true;
      upsertMessage(res.message);
      loadMeta();
      return true;
    } catch (err) {
      setError(err.message || 'Could not send your message.');
      return false;
    } finally {
      setSending(false);
    }
  }

  async function sendReply(body, imageIds = []) {
    const rootId = threadRef.current?.rootId;
    if (threadSending || !rootId) return false;
    setThreadSending(true); setError('');
    try {
      const payload = { parentId: rootId, body };
      if (imageIds.length) payload.imageIds = imageIds;
      const res = await api.post('/api/chat/messages', payload);
      const msg = res.message;
      threadStickRef.current = true;
      const cur = threadRef.current;
      if (cur && cur.rootId === rootId) {
        const already = cur.replies.some((r) => r.id === msg.id);
        const replies = already ? cur.replies.map((r) => (r.id === msg.id ? msg : r)) : [...cur.replies, msg];
        const count = replies.filter((r) => !r.deletedAt).length;
        setThread((t) => (t && t.rootId === rootId ? {
          ...t, replies,
          root: t.root ? { ...t.root, replyCount: count, lastReplyAt: msg.createdAt } : t.root,
        } : t));
        setMessages((prev) => prev.map((m) => (m.id === rootId ? { ...m, replyCount: count, lastReplyAt: msg.createdAt } : m)));
      }
      refreshActiveSilently();
      return true;
    } catch (err) {
      setError(err.message || 'Could not send your reply.');
      return false;
    } finally {
      setThreadSending(false);
    }
  }

  async function loadOlder() {
    if (loadingOlder || !messages.length) return;
    setLoadingOlder(true);
    const view = activeRef.current;
    const el = scrollRef.current;
    const prevHeight = el ? el.scrollHeight : 0;
    try {
      const d = await api.get(pageUrl(view, { before: messages[0].createdAt, q: appliedSearchRef.current }));
      if (activeRef.current !== view) return;
      const older = Array.isArray(d.messages) ? d.messages : [];
      setMessages((prev) => [...older.filter((o) => !prev.some((p) => p.id === o.id)), ...prev]);
      setHasMore(!!d.hasMore);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - prevHeight + el.scrollTop; });
    } catch (err) {
      setError(err.message || 'Could not load older messages.');
    } finally {
      setLoadingOlder(false);
    }
  }

  async function toggleReaction(msg, key) {
    setError('');
    setReactFor(null);
    try {
      const res = await api.post(`/api/chat/messages/${msg.id}/reactions`, { key });
      const updated = res.message;
      if (updated.parentId) {
        setThread((t) => (t && t.rootId === updated.parentId ? { ...t, replies: t.replies.map((r) => (r.id === updated.id ? updated : r)) } : t));
      } else {
        upsertMessage(updated);
        setThread((t) => (t && t.rootId === updated.id ? { ...t, root: updated } : t));
      }
    } catch (err) {
      setError(err.message || 'Could not update the reaction.');
    }
  }

  async function askDelete(msg) {
    const isReply = !!msg.parentId;
    const ok = await confirm({
      title: isReply ? 'Delete this reply?' : 'Delete this message?',
      message: isReply
        ? 'It will be replaced with a “Message deleted” note inside this thread.'
        : 'It will be replaced with a “Message deleted” note for everyone in this conversation.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    setDelBusy(msg.id);
    setError('');
    try {
      const res = await api.del(`/api/chat/messages/${msg.id}`);
      const gone = res.message;
      if (isReply) {
        setThread((t) => (t && t.rootId === msg.parentId ? { ...t, replies: t.replies.map((r) => (r.id === gone.id ? gone : r)) } : t));
        if (!msg.deletedAt) {
          setMessages((prev) => prev.map((m) => (m.id === msg.parentId ? { ...m, replyCount: Math.max(0, (m.replyCount || 1) - 1) } : m)));
          setThread((t) => (t && t.rootId === msg.parentId && t.root ? { ...t, root: { ...t.root, replyCount: Math.max(0, (t.root.replyCount || 1) - 1) } } : t));
        }
        fetchThread(msg.parentId);
      } else {
        upsertMessage(gone);
        setThread((t) => (t && t.rootId === gone.id ? { ...t, root: gone } : t));
      }
      loadMeta();
    } catch (err) {
      setError(err.message || 'Could not delete the message.');
    } finally {
      setDelBusy('');
    }
  }

  // ---- Share P&L modal ----
  async function openPnl() {
    setPnlOpen(true); setPnlError(''); setPnlPreview(null);
    setPnlLoading(true);
    try {
      const d = await api.get(`/api/chat/pnl?period=${encodeURIComponent(pnlPeriod)}`);
      setPnlPreview(d.pnl);
    } catch (e) {
      setPnlError(e.message || 'Could not load your journal P&L.');
    } finally {
      setPnlLoading(false);
    }
  }
  async function changePnlPeriod(k) {
    setPnlPeriod(k); setPnlError(''); setPnlLoading(true);
    try {
      const d = await api.get(`/api/chat/pnl?period=${encodeURIComponent(k)}`);
      setPnlPreview(d.pnl);
    } catch (e) {
      setPnlError(e.message || 'Could not load your journal P&L.');
    } finally {
      setPnlLoading(false);
    }
  }
  async function sharePnl() {
    if (pnlSending || !pnlPreview?.closed) return;
    setPnlSending(true); setPnlError('');
    try {
      const view = activeRef.current;
      const payload = { channel: view.type === 'channel' ? view.id : 'support', kind: 'pnl', period: pnlPeriod };
      if (view.type === 'thread') payload.userId = view.userId;
      const res = await api.post('/api/chat/messages', payload);
      stickRef.current = true;
      upsertMessage(res.message);
      setPnlOpen(false);
      loadMeta();
    } catch (e) {
      setPnlError(e.message || 'Could not share your P&L.');
    } finally {
      setPnlSending(false);
    }
  }

  // ---- Derived view info ----
  const channelInfo = active.type === 'channel' ? (meta?.channels || []).find((c) => c.id === active.id) || null : null;
  const threadInfo = active.type === 'thread' ? (meta?.threads || []).find((t) => t.userId === active.userId) || null : null;
  const viewTitle = active.type === 'channel'
    ? (channelInfo?.name || 'Channel')
    : active.type === 'support'
      ? 'Private Support'
      : (threadInfo?.name ? `Support · ${threadInfo.name}` : 'Support');
  const viewDesc = active.type === 'channel'
    ? (channelInfo?.desc || '')
    : active.type === 'support'
      ? (meta?.support?.desc || 'Private chat with the Scanr team — only you and admins can see it.')
      : 'Private support conversation. Only this user and admins can see it.';
  const readOnly = active.type === 'channel' && !!channelInfo?.readOnly;
  const readOnlyNote = active.type === 'channel' ? (channelInfo?.readOnlyNote || 'Only admins can post in this channel.') : '';
  const placeholder = active.type === 'channel'
    ? `Message #${CHANNEL_EMOJI[active.id] || '💬'} ${viewTitle}`
    : active.type === 'support' ? 'Message private support' : `Reply to ${threadInfo?.name || 'this user'}`;
  const composeNote = active.type === 'support'
    ? 'Only you and the Scanr team can see this chat.'
    : active.type === 'thread'
      ? `Replying privately to ${threadInfo?.name || 'this user'}.`
      : '';

  const rowProps = {
    reactions, reactFor, setReactFor, onToggleReaction: toggleReaction, onDelete: askDelete, delBusy,
    onOpenThread: openThread, onImageClick: (img) => setLightbox(img),
  };

  // Day-grouped timeline
  const rendered = [];
  let lastDay = '';
  for (const m of messages) {
    const dk = dayKey(m.createdAt);
    if (dk !== lastDay) {
      lastDay = dk;
      rendered.push(<div className="cht-day" key={`d-${dk}`}><span>{dayLabel(m.createdAt)}</span></div>);
    }
    rendered.push(<MessageRow key={m.id} m={m} {...rowProps} />);
  }

  const channels = meta?.channels || [];
  const groups = meta?.groups || ['Welcome', 'Community'];
  const threads = meta?.threads || [];
  const me = meta?.me || { name: 'You', role: 'user' };

  return (
    <div className="cht-page" data-socket={socketOn ? 'on' : 'off'}>
      <div className="cht-shell">
        <aside className={`cht-side${sideOpen ? ' open' : ''}`} aria-label="Chat channels">
          <div className="cht-side-head">
            <div className="cht-side-title">
              <span className="cht-side-logo"><i className="fa-solid fa-comments" aria-hidden="true" /></span>
              <div><strong>Community</strong><small>{isAdmin ? 'Admin view' : 'Chat with traders'}</small></div>
            </div>
            <button type="button" className="cht-side-close" onClick={() => setSideOpen(false)} aria-label="Close channels"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
          </div>
          <nav className="cht-side-scroll">
            {!meta && !metaError && <div className="cht-side-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading channels…</div>}
            {metaError && !meta && (
              <div className="cht-side-state err">
                <span>{metaError}</span>
                <button type="button" className="cht-btn sm" onClick={loadMeta}>Retry</button>
              </div>
            )}
            {meta && groups.map((group) => (
              <div className="cht-group" key={group}>
                <span className="cht-group-label">{group}</span>
                {channels.filter((c) => c.group === group).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    className={`cht-chan${active.type === 'channel' && active.id === ch.id ? ' active' : ''}`}
                    onClick={() => selectActive({ type: 'channel', id: ch.id })}
                    data-channel={ch.id}
                  >
                    <span className="cht-hash" aria-hidden="true">#</span>
                    <span className="cht-chan-emoji" aria-hidden="true">{CHANNEL_EMOJI[ch.id] || '💬'}</span>
                    <span className="cht-chan-name">{ch.name}</span>
                    {ch.unread > 0 && <span className="cht-unread" aria-label={`${ch.unread} unread`}>{ch.unread > 99 ? '99+' : ch.unread}</span>}
                  </button>
                ))}
              </div>
            ))}
            {meta && (
              <div className="cht-group">
                <span className="cht-group-label">Support</span>
                {isAdmin ? (
                  threads.length === 0 ? (
                    <div className="cht-side-empty">No support messages yet.</div>
                  ) : threads.map((t) => (
                    <button
                      key={t.userId}
                      type="button"
                      className={`cht-thread${active.type === 'thread' && active.userId === t.userId ? ' active' : ''}`}
                      onClick={() => selectActive({ type: 'thread', userId: t.userId })}
                      title={`${t.name} · ${t.preview}`}
                    >
                      <span className="cht-thread-avatar" aria-hidden="true">{initials(t.name)}</span>
                      <span className="cht-thread-main">
                        <strong>{t.name}</strong>
                        <small>{t.lastFromAdmin ? 'You: ' : ''}{t.preview || 'No messages'}</small>
                      </span>
                      {t.unread > 0 && <span className="cht-unread" aria-label={`${t.unread} unread`}>{t.unread > 99 ? '99+' : t.unread}</span>}
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    className={`cht-chan cht-support${active.type === 'support' ? ' active' : ''}`}
                    onClick={() => selectActive({ type: 'support' })}
                  >
                    <i className="fa-solid fa-lock cht-chan-icon" aria-hidden="true" />
                    <span className="cht-chan-name">Private Support</span>
                    {(meta.support?.unread || 0) > 0 && <span className="cht-unread" aria-label={`${meta.support.unread} unread`}>{meta.support.unread > 99 ? '99+' : meta.support.unread}</span>}
                  </button>
                )}
              </div>
            )}
          </nav>
          <div className="cht-side-foot">
            <span className={`cht-me-avatar${isAdmin ? ' admin' : ''}`} aria-hidden="true">{initials(me.name)}</span>
            <div className="cht-me-info">
              <strong>{me.name || 'You'}</strong>
              <small><i className="cht-online-dot" aria-hidden="true" /> {isAdmin ? 'Admin' : 'Member'}</small>
            </div>
          </div>
        </aside>

        {sideOpen && <div className="cht-side-bg" onClick={() => setSideOpen(false)} aria-hidden="true" />}

        <section className="cht-main" aria-label={`${viewTitle} chat`}>
          <div className="cht-chat-col">
            <header className="cht-head">
              <button type="button" className="cht-side-toggle" onClick={() => setSideOpen(true)} aria-label="Open channels"><i className="fa-solid fa-bars" aria-hidden="true" /></button>
              <div className="cht-head-title">
                <div className="cht-head-name">
                  {active.type === 'channel' ? (
                    <>
                      <span className="cht-hash big" aria-hidden="true">#</span>
                      <span className="cht-head-emoji" aria-hidden="true">{CHANNEL_EMOJI[active.id] || '💬'}</span>
                    </>
                  ) : <i className={`fa-solid ${active.type === 'support' ? 'fa-lock' : 'fa-headset'} cht-head-icon`} aria-hidden="true" />}
                  <strong>{viewTitle}</strong>
                  <small className="cht-head-desc" title={viewDesc}>{viewDesc}</small>
                </div>
              </div>
              <div className="cht-head-tools">
                <div className="cht-search">
                  <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search"
                    aria-label="Search messages in this conversation"
                    maxLength={80}
                  />
                  {search && <button type="button" onClick={() => setSearch('')} aria-label="Clear search"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>}
                </div>
              </div>
            </header>

            {error && (
              <div className="cht-error" role="alert">
                <i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> <span>{error}</span>
                <button type="button" onClick={() => setError('')} aria-label="Dismiss error"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </div>
            )}

            <div className="cht-scroll" ref={scrollRef} onScroll={(e) => { const el = e.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90; }} aria-live="polite">
              {loadingMsgs ? (
                <div className="cht-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading messages…</div>
              ) : messages.length === 0 ? (
                <div className="cht-empty">
                  <span className="cht-empty-icon"><i className={`fa-solid ${active.type === 'support' || active.type === 'thread' ? 'fa-lock' : 'fa-hashtag'}`} aria-hidden="true" /></span>
                  <strong>{searchApplied ? `No messages match “${searchApplied}”` : 'No messages yet'}</strong>
                  <span>
                    {searchApplied ? 'Try a different search.' : active.type === 'support'
                      ? 'Send the Scanr team a message below. Only you and the admins can see this conversation.'
                      : active.type === 'thread'
                        ? 'This user has not written to support yet.'
                        : readOnly ? readOnlyNote : 'Be the first to say something.'}
                  </span>
                </div>
              ) : (
                <>
                  {hasMore && (
                    <button type="button" className="cht-older" onClick={loadOlder} disabled={loadingOlder}>
                      {loadingOlder ? <><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading…</> : 'Load older messages'}
                    </button>
                  )}
                  {searchApplied && <div className="cht-search-note"><i className="fa-solid fa-magnifying-glass" aria-hidden="true" /> Showing messages matching “{searchApplied}”</div>}
                  {rendered}
                </>
              )}
            </div>

            {readOnly ? (
              <div className="cht-readonly">
                <i className="fa-solid fa-lock" aria-hidden="true" /> <span>{readOnlyNote}</span>
              </div>
            ) : (
              <Composer
                key={activeKey}
                placeholder={placeholder}
                onSend={sendMessage}
                onError={setError}
                sending={sending}
                onOpenPnl={openPnl}
                note={composeNote}
                inputRef={taRef}
              />
            )}
          </div>

          {thread && (
            <aside className="cht-tpanel" aria-label="Thread">
              <header className="cht-tpanel-head">
                <div><strong>Thread</strong><span>{active.type === 'channel' ? `# ${channelInfo?.name || viewTitle}` : 'Private support'}</span></div>
                <button type="button" className="cht-tpanel-close" onClick={closeThread} aria-label="Close thread" title="Close thread"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </header>
              <div className="cht-tpanel-scroll" ref={threadScrollRef}>
                {thread.error && !thread.root ? (
                  <div className="cht-tpanel-state err">
                    <i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> <span>{thread.error}</span>
                    <button type="button" className="cht-btn sm" onClick={() => { const id = thread.rootId; setThread((t) => (t ? { ...t, loading: true, error: '' } : t)); fetchThread(id); }}>Try again</button>
                  </div>
                ) : !thread.root ? (
                  <div className="cht-tpanel-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Loading thread…</div>
                ) : (
                  <>
                    <MessageRow m={thread.root} {...rowProps} inThread hideReplyLink />
                    <div className="cht-tpanel-sep"><span>{thread.replies.filter((r) => !r.deletedAt).length} {thread.replies.filter((r) => !r.deletedAt).length === 1 ? 'reply' : 'replies'}</span></div>
                    {thread.replies.length === 0 ? (
                      <div className="cht-tpanel-empty"><i className="fa-regular fa-comment-dots" aria-hidden="true" /><strong>No replies yet</strong><span>Be the first to reply in this thread.</span></div>
                    ) : thread.replies.map((r) => <MessageRow key={r.id} m={r} {...rowProps} inThread />)}
                    {thread.error && <div className="cht-tpanel-inline-err" role="alert">{thread.error}</div>}
                  </>
                )}
              </div>
              {thread.root && !thread.root.deletedAt && (
                <Composer
                  key={`thread-${thread.rootId}`}
                  compact
                  placeholder="Reply in thread"
                  onSend={sendReply}
                  onError={setError}
                  sending={threadSending}
                />
              )}
            </aside>
          )}
        </section>
      </div>

      {pnlOpen && (
        <div className="cht-modal-bg" onClick={(e) => { if (e.target === e.currentTarget) setPnlOpen(false); }}>
          <div className="cht-modal" role="dialog" aria-modal="true" aria-label="Share your P&L">
            <div className="cht-modal-head">
              <h3><i className="fa-solid fa-chart-line" aria-hidden="true" /> Share your P&amp;L</h3>
              <button type="button" className="cht-icon-btn" onClick={() => setPnlOpen(false)} aria-label="Close"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
            </div>
            <p className="cht-modal-sub">Posts a P&amp;L card built from the closed trades in your Journal. No trade details or notes are shared.</p>
            <div className="cht-periods" role="group" aria-label="Period">
              {PNL_PERIODS.map(([k, l]) => (
                <button key={k} type="button" className={`cht-period${pnlPeriod === k ? ' active' : ''}`} onClick={() => changePnlPeriod(k)}>{l}</button>
              ))}
            </div>
            {pnlLoading ? (
              <div className="cht-modal-state"><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Reading your journal…</div>
            ) : pnlError ? (
              <div className="cht-modal-err" role="alert">{pnlError}</div>
            ) : pnlPreview ? (
              pnlPreview.closed ? <PnlCard pnl={pnlPreview} /> : <div className="cht-modal-state">No closed journal trades in this period yet.</div>
            ) : null}
            <div className="cht-modal-actions">
              <button type="button" className="cht-btn ghost" onClick={() => setPnlOpen(false)}>Cancel</button>
              <button type="button" className="cht-btn primary" onClick={sharePnl} disabled={!pnlPreview?.closed || pnlLoading || pnlSending}>
                {pnlSending ? <><i className="fa-solid fa-circle-notch fa-spin" aria-hidden="true" /> Sharing…</> : 'Share to chat'}
              </button>
            </div>
          </div>
        </div>
      )}

      {lightbox && (
        <div className="cht-lightbox" role="dialog" aria-modal="true" aria-label="Image preview" onClick={() => setLightbox(null)}>
          <img src={lightbox.url} alt={lightbox.name || 'Attached image'} onClick={(e) => e.stopPropagation()} />
          <a className="cht-lightbox-open" href={lightbox.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
            <i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" /> Open original
          </a>
          <button type="button" className="cht-lightbox-close" onClick={() => setLightbox(null)} aria-label="Close image preview"><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
        </div>
      )}
    </div>
  );
}
