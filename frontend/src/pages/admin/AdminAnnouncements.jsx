import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useConfirm } from '../../components/ConfirmDialog';

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function AdminAnnouncements() {
  const { confirm } = useConfirm();
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [sending, setSending] = useState(false);
  const [formMsg, setFormMsg] = useState(null);
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [deleting, setDeleting] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const d = await api.get('/api/admin/notifications/announcements');
      setList(Array.isArray(d?.announcements) ? d.announcements : []);
    } catch (e) {
      setLoadError(e.message || 'Could not load announcements.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function send(e) {
    if (e) e.preventDefault();
    if (sending) return;
    setFormMsg(null);
    const t = title.trim();
    const b = message.trim();
    if (t.length < 3) { setFormMsg({ ok: false, text: 'Title must be at least 3 characters.' }); return; }
    if (!b) { setFormMsg({ ok: false, text: 'Message is required.' }); return; }
    const l = link.trim();
    if (l && !l.startsWith('/')) { setFormMsg({ ok: false, text: 'Link must be an internal path starting with / (for example /pricing).' }); return; }
    setSending(true);
    try {
      let d;
      try {
        d = await api.post('/api/admin/notifications/announcements', { title: t, body: b, link: l });
      } catch (err) {
        // SYS-15: first attempt returns the recipient count without sending — ask explicitly.
        if (err?.data?.needsConfirmation) {
          const count = Number(err.data.recipients) || 0;
          const go = await confirm({ title: 'Send this announcement?', message: `It will be sent to ${count} user${count === 1 ? '' : 's'} and appear in every recipient's notification inbox.`, confirmLabel: 'Send announcement' });
          if (!go) { setFormMsg({ ok: false, text: 'Announcement not sent.' }); return; }
          d = await api.post('/api/admin/notifications/announcements', { title: t, body: b, link: l, confirm: true });
        } else throw err;
      }
      setFormMsg({ ok: true, text: `Announcement sent to ${d?.recipients ?? 0} user${d?.recipients === 1 ? '' : 's'}${d?.recipients === 0 ? ' (no eligible recipients — everyone may have announcements turned off or be suspended).' : '.'}` });
      setTitle('');
      setMessage('');
      setLink('');
      await load();
    } catch (err) {
      setFormMsg({ ok: false, text: err.message || 'Could not send the announcement.' });
    } finally {
      setSending(false);
    }
  }

  async function remove(item) {
    if (deleting) return;
    const ok = await confirm({ title: 'Delete this announcement?', message: `"${item.title}" will be removed from every user's notification inbox.`, confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    setDeleting(item._id);
    try {
      await api.del(`/api/admin/notifications/announcements/${item._id}`);
      setList((prev) => prev.filter((a) => a._id !== item._id));
      setFormMsg({ ok: true, text: 'Announcement deleted from all inboxes.' });
    } catch (err) {
      setFormMsg({ ok: false, text: err.message || 'Could not delete the announcement.' });
    } finally {
      setDeleting('');
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 15, fontWeight: 700, margin: '0 0 20px' }}>Announcements</h1>

      <form className="adm-card" style={{ maxWidth: 640, marginBottom: 22 }} onSubmit={send}>
        <h2 className="adm-card-title">Send an announcement</h2>
        <div className="adm-form-field">
          <label htmlFor="adm-ann-title">Title</label>
          <input
            id="adm-ann-title"
            type="text"
            maxLength={120}
            placeholder="e.g. New Smart Money blocks are live"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={sending}
          />
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>{title.length}/120</div>
        </div>
        <div className="adm-form-field">
          <label htmlFor="adm-ann-body">Message</label>
          <textarea
            id="adm-ann-body"
            rows={5}
            maxLength={1000}
            placeholder="Write the announcement users will see in their notification inbox…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={sending}
            style={{ maxWidth: 560, minHeight: 120, resize: 'vertical' }}
          />
          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>{message.length}/1000</div>
        </div>
        <div className="adm-form-field">
          <label htmlFor="adm-ann-link">Optional link (internal path)</label>
          <input
            id="adm-ann-link"
            type="text"
            maxLength={300}
            placeholder="/pricing, /strategies, /dashboard …"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            disabled={sending}
          />
        </div>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14, lineHeight: 1.6 }}>
          Delivered to the in-app notification inbox (bell icon) of every active user who has <b>Announcements</b> enabled in their notification preferences.
        </div>
        <button className="adm-save-btn" type="submit" disabled={sending} style={{ opacity: sending ? 0.6 : 1 }}>
          {sending ? 'Sending…' : 'Send announcement'}
        </button>
        {formMsg && (
          <div className={`adm-form-msg ${formMsg.ok ? 'ok' : 'err'}`} role="status" aria-live="polite">{formMsg.text}</div>
        )}
      </form>

      <div className="adm-card">
        <h2 className="adm-card-title">Sent announcements</h2>
        {loading ? (
          <div style={{ padding: 18, fontSize: 12, color: 'var(--muted)' }}>Loading announcements…</div>
        ) : loadError ? (
          <div style={{ padding: 18, fontSize: 12, color: 'var(--danger)' }}>
            {loadError}{' '}
            <button type="button" className="adm-save-btn" style={{ marginLeft: 8, padding: '4px 10px' }} onClick={load}>Retry</button>
          </div>
        ) : (
          <div className="adm-tbl-wrap" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Message</th>
                  <th scope="col">Link</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Recipients</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Read</th>
                  <th scope="col">Sent</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.length === 0 ? (
                  <tr className="adm-empty-row"><td colSpan={7}>No announcements sent yet.</td></tr>
                ) : list.map((item) => (
                  <tr key={item._id}>
                    <td style={{ fontWeight: 650 }}>{item.title}</td>
                    <td style={{ maxWidth: 320, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{item.body}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{item.link || '—'}</td>
                    <td style={{ textAlign: 'right' }}>{item.recipients}</td>
                    <td style={{ textAlign: 'right' }}>{item.read}</td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>{fmtDate(item.createdAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="adm-act-btn delete"
                        onClick={() => remove(item)}
                        disabled={deleting === item._id}
                        aria-label={`Delete announcement ${item.title}`}
                      >
                        {deleting === item._id ? 'Deleting…' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
