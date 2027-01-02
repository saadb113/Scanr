import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, API_BASE } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import useFocusTrap from '../utils/useFocusTrap';
import { REASON_LABEL, renderChartSnapshotPng, venueLabel } from '../utils/journalChart';
import {
  computeJournalAnalytics, filterTradesByRange, fmtDuration, holdMs,
} from '../utils/journalAnalytics';
import {
  OverviewTab, ReportsTab, StrategiesTab,
} from '../components/journal/JournalInsights';
import './Journal.css';

const EMOTIONS = ['', 'calm', 'confident', 'fomo', 'fear', 'revenge', 'bored', 'greedy'];
const SOURCE_LABEL = { manual: 'Manual', terminal: 'Auto · terminal', bot: 'Auto · bot' };
SOURCE_LABEL.smart_order = 'Auto - Smart Order';
const JOURNAL_PAGE_SIZE = 12;
const SHOT_LABEL = { entry: 'Entry chart', exit: 'Exit chart', manual: 'Screenshot' };
const JOURNAL_TABS = [
  { id: 'overview', label: 'Overview', icon: 'fa-gauge-high' },
  { id: 'positions', label: 'Positions', icon: 'fa-list-ul' },
  { id: 'reports', label: 'Reports', icon: 'fa-chart-pie' },
  { id: 'strategies', label: 'Strategies', icon: 'fa-chess-knight' },
];

// Screenshots live on the backend (/uploads/journal/…). When the frontend is
// served from its own origin (VITE_API_URL), point the <img> at that origin.
function shotUrl(url) {
  const value = String(url || '');
  if (!value || /^https?:\/\//i.test(value)) return value;
  return `${API_BASE}${value}`;
}

function fmtSigned(value) {
  const n = Number(value) || 0;
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPriceCell(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  if (n >= 1) return n.toFixed(4);
  return Number(n.toPrecision(4)).toString();
}

function fmtDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

function riskAmount(trade) {
  const e = Number(trade?.entryPrice) || 0;
  const sl = Number(trade?.stopLoss) || 0;
  const q = Number(trade?.quantity) || 0;
  if (!(e > 0 && sl > 0 && q > 0)) return '—';
  const risk = Math.abs(e - sl) * q;
  return `$${risk.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function plannedRR(trade) {
  const e = Number(trade?.entryPrice) || 0;
  const sl = Number(trade?.stopLoss) || 0;
  const tp = Number(trade?.takeProfit) || 0;
  if (!(e > 0 && sl > 0 && tp > 0)) return '—';
  if ((trade.side === 'LONG' && (sl >= e || tp <= e)) || (trade.side === 'SHORT' && (sl <= e || tp >= e))) return '—';
  const risk = Math.abs(e - sl);
  return risk > 0 ? `1 : ${(Math.abs(tp - e) / risk).toFixed(2)}` : '—';
}

function toLocalInput(value) {
  if (!value) return '';
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Reads an image file as a data URL. The backend accepts PNG/JPG/WebP up to
// 3 MB, so larger pictures (and formats like GIF/BMP the browser can decode)
// are redrawn as a JPEG that fits instead of being rejected or dropped.
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image. Use a PNG or JPG screenshot.'));
    img.src = src;
  });
}

async function prepareScreenshot(file) {
  if (!file) return '';
  if (!/^image\//.test(file.type || '')) throw new Error('Pick an image file.');
  const raw = await readFileAsDataUrl(file);
  const supported = /^data:image\/(png|jpe?g|webp);base64,/i.test(raw);
  if (supported && file.size <= 2 * 1024 * 1024) return raw;

  const img = await loadImageElement(raw);
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  if (!width || !height) throw new Error('Could not read that image.');
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let out = canvas.toDataURL('image/jpeg', 0.86);
  if (out.length > 3.6 * 1024 * 1024) out = canvas.toDataURL('image/jpeg', 0.72);
  if (out.length > 3.6 * 1024 * 1024) throw new Error('Image is too large. Crop it or take a smaller screenshot.');
  return out;
}

function emptyForm(isForex = false) {
  return {
    symbol: isForex ? 'EUR_USD' : 'BTCUSDT',
    side: 'LONG',
    market: isForex ? 'forex' : 'futures',
    orderType: '',
    status: 'open',
    entryPrice: '',
    exitPrice: '',
    quantity: '',
    leverage: '1',
    stopLoss: '',
    takeProfit: '',
    openedAt: toLocalInput(new Date()),
    closedAt: '',
    pnl: '',
    fees: '',
    setup: '',
    emotion: '',
    rating: '0',
    tags: '',
    mistakes: '',
    notes: '',
  };
}

function entryToForm(trade) {
  return {
    symbol: trade.symbol || '',
    side: trade.side || 'LONG',
    market: trade.market || 'futures',
    orderType: trade.orderType || '',
    status: trade.status || 'open',
    entryPrice: trade.entryPrice ? String(trade.entryPrice) : '',
    exitPrice: trade.exitPrice ? String(trade.exitPrice) : '',
    quantity: trade.quantity ? String(trade.quantity) : '',
    leverage: String(trade.leverage || 1),
    stopLoss: trade.stopLoss ? String(trade.stopLoss) : '',
    takeProfit: trade.takeProfit ? String(trade.takeProfit) : '',
    openedAt: toLocalInput(trade.openedAt || new Date()),
    closedAt: trade.closedAt ? toLocalInput(trade.closedAt) : '',
    pnl: trade.pnl ? String(trade.pnl) : '',
    fees: trade.fees ? String(trade.fees) : '',
    setup: trade.setup || '',
    emotion: trade.emotion || '',
    rating: String(trade.rating || 0),
    tags: (trade.tags || []).join(', '),
    mistakes: trade.mistakes || '',
    notes: trade.notes || '',
  };
}

function JournalContent() {
  const { activeMode, setActiveMode } = useAuth();
  const { confirm } = useConfirm();
  const isForex = activeMode === 'forex';
  const [trades, setTrades] = useState([]);
  const [allTrades, setAllTrades] = useState([]);
  const [analyticsTruncated, setAnalyticsTruncated] = useState(false);
  const [otherModeInfo, setOtherModeInfo] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const [activeTab, setActiveTab] = useState(() => {
    if (initialParams.get('q') || initialParams.get('view')) return 'positions';
    try {
      const saved = localStorage.getItem('scanr.journal.tab');
      if (JOURNAL_TABS.some((t) => t.id === saved)) return saved;
    } catch { /* ignore */ }
    return 'overview';
  });
  const [range, setRange] = useState('all');
  useEffect(() => {
    try { localStorage.setItem('scanr.journal.tab', activeTab); } catch { /* ignore */ }
  }, [activeTab]);
  const [q, setQ] = useState(() => initialParams.get('q') || '');
  // The list request follows the debounced query; the input itself stays instant.
  const [debouncedQ, setDebouncedQ] = useState(() => initialParams.get('q') || '');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [fromDate, setFromDate] = useState(() => initialParams.get('from') || '');
  const [toDate, setToDate] = useState(() => initialParams.get('to') || '');
  const [dateBasis, setDateBasis] = useState(() => (initialParams.get('basis') === 'closed' ? 'closed' : 'opened'));
  const [viewMode, setViewMode] = useState(() => (initialParams.get('view') === 'table' ? 'table' : 'cards'));
  // Filter options start collapsed behind the Filters toggle everywhere.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selected, setSelected] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(() => emptyForm(activeMode === 'forex'));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [shot, setShot] = useState(null);
  const [toast, setToast] = useState('');
  const fileRef = useRef(null);
  const toastTimer = useRef(null);
  const detailModalRef = useRef(null);
  const formModalRef = useRef(null);
  const backfilledRef = useRef(new Set());
  const backfillTriesRef = useRef(new Map());
  const backfillingRef = useRef(false);

  const showToast = useCallback((message) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Perf: light polls refresh the visible page + stats only; the full
  // analytics paging (up to 5,000 entries) runs on mount/filter change and
  // every 5th poll (60s) instead of every 12s.
  const load = useCallback(async ({ fullAnalytics = true } = {}) => {
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (sourceFilter !== 'all') params.set('source', sourceFilter);
      if (debouncedQ.trim()) params.set('q', debouncedQ.trim());
      if (fromDate) params.set('from', new Date(fromDate).toISOString());
      if (toDate) params.set('to', new Date(toDate).toISOString());
      if (dateBasis === 'closed') params.set('basis', 'closed');
      params.set('assetClass', isForex ? 'forex' : 'crypto');
      params.set('limit', '500');
      const allParams = new URLSearchParams({ assetClass: isForex ? 'forex' : 'crypto', limit: '500' });
      const [data, full] = await Promise.all([
        api.get(`/api/journal${params.toString() ? `?${params}` : ''}`),
        api.get(`/api/journal?${allParams}`).catch(() => null),
      ]);
      const list = data.trades || [];
      // Analytics must not silently stop at the 500-entry page: page through
      // the full journal (bounded) and flag it if even that is not everything.
      let fullList = full?.trades || list;
      const totalAll = full?.total ?? fullList.length;
      if (fullAnalytics && fullList.length < Math.min(totalAll, 5000)) {
        // Page offsets are known up front: fetch them in parallel (same
        // data, same order) instead of sequentially.
        const offsets = [];
        for (let offset = fullList.length; offset < Math.min(totalAll, 5000); offset += 500) offsets.push(offset);
        const pages = await Promise.all(offsets.map((offset) => {
          const pageParams = new URLSearchParams({ assetClass: isForex ? 'forex' : 'crypto', limit: '500', offset: String(offset) });
          return api.get(`/api/journal?${pageParams}`).catch(() => null);
        }));
        for (const page of pages) {
          if (!page?.trades?.length) break;
          fullList = [...fullList, ...page.trades];
        }
      }
      setTrades(list);
      if (fullAnalytics) {
        setAnalyticsTruncated(totalAll > fullList.length);
        setAllTrades(fullList);
      }
      setStats(data.stats || null);
      // If the active market mode has no entries, check the other mode so we
      // can tell the user where their saved trades are instead of an empty page.
      if (!fullList.length) {
        const otherMode = isForex ? 'crypto' : 'forex';
        api.get(`/api/journal?assetClass=${otherMode}&limit=1`)
          .then((other) => {
            const count = other?.stats?.total ?? (other?.trades?.length || 0);
            setOtherModeInfo(count > 0 ? { mode: otherMode, count } : null);
          })
          .catch(() => setOtherModeInfo(null));
      } else {
        setOtherModeInfo(null);
      }
      // Drop ticks for entries that are no longer in the list (filtered out,
      // deleted, or closed) so a bulk delete can never hit something unseen.
      const visible = new Set(list.map((t) => t._id));
      setSelectedIds((prev) => {
        const next = new Set([...prev].filter((id) => visible.has(id)));
        return next.size === prev.size ? prev : next;
      });
      // Keep the open detail view in step with the list (closing prices, exit
      // screenshot, P&L) when a trade closes while the modal is open.
      setSelected((prev) => (prev ? (list.find((t) => t._id === prev._id) || prev) : prev));
      setError('');
    } catch (e) {
      setError(e.message || 'Could not load your journal.');
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, statusFilter, sourceFilter, fromDate, toDate, dateBasis, isForex]);

  useEffect(() => { load(); }, [load]);

  const scopedTrades = useMemo(() => filterTradesByRange(allTrades, range), [allTrades, range]);
  const analytics = useMemo(() => computeJournalAnalytics(scopedTrades), [scopedTrades]);
  const totalEntries = useMemo(() => allTrades.filter((t) => t.status !== 'cancelled').length, [allTrades]);

  function viewPositionsTab() {
    setActiveTab('positions');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function viewByQuery(term) {
    setQ(term);
    setDebouncedQ(term);
    setStatusFilter('all');
    setSourceFilter('all');
    setFromDate('');
    setToDate('');
    setDateBasis('opened');
    setPage(1);
    setActiveTab('positions');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function viewStrategy(name) { viewByQuery(name && name !== 'Unlabelled' ? name : ''); }
  function viewSymbol(sym) { viewByQuery(sym || ''); }

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(q), 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  // While either dialog is open: Escape closes it (the form is not dismissed
  // mid-save) and Tab / Shift+Tab stay inside it; focus returns to the opener.
  useFocusTrap(detailModalRef, Boolean(selected) && !formOpen);
  useFocusTrap(formModalRef, formOpen);
  useEffect(() => {
    if (!selected && !formOpen) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A confirm dialog sitting on top of the detail view handles Escape in
      // its own document listener (and calls preventDefault). React removes the
      // confirm card during that same keydown, so checking the DOM is too late —
      // one keypress used to close both dialogs.
      if (formOpen) { if (!saving) setFormOpen(false); }
      else if (selected) setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, formOpen, saving]);

  // Live: the backend closes auto-journaled trades as the exchange reports
  // them; poll so the page shows the update without a manual refresh.
  useEffect(() => {
    let polls = 0;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      polls += 1;
      load({ fullAnalytics: polls % 5 === 0 });
    }, 12000);
    return () => window.clearInterval(id);
  }, [load]);

  const refreshTrade = useCallback((updated) => {
    if (!updated?._id) return;
    setTrades((prev) => prev.map((t) => (t._id === updated._id ? { ...updated } : t)));
    setAllTrades((prev) => prev.map((t) => (t._id === updated._id ? { ...updated } : t)));
    setSelected((prev) => (prev && prev._id === updated._id ? { ...updated } : prev));
  }, []);

  // Auto-journaled trades always get their chart pictures. If the entry
  // capture failed, or the trade closed while no terminal was open (SL/TP), the
  // backend has the candles around that moment; draw them into a PNG and attach
  // it as the entry / exit screenshot — a few per pass.
  useEffect(() => {
    if (loading || !trades.length || backfillingRef.current) return;
    const pending = [];
    for (const t of trades) {
      if (!['terminal', 'bot', 'smart_order'].includes(t.source)) continue;
      if (t.status === 'pending') continue; // limit order has not filled yet
      const kinds = new Set((t.screenshots || []).map((s) => s.kind));
      if (!kinds.has('entry')) pending.push({ trade: t, kind: 'entry' });
      if ((t.status === 'closed' || t.status === 'cancelled') && !kinds.has('exit')) pending.push({ trade: t, kind: 'exit' });
    }
    const work = pending
      .filter(({ trade, kind }) => {
        const key = `${trade._id}:${kind}`;
        return !backfilledRef.current.has(key) && (backfillTriesRef.current.get(key) || 0) < 4;
      })
      .slice(0, 4);
    if (!work.length) return;
    backfillingRef.current = true;
    (async () => {
      for (const { trade, kind } of work) {
        const key = `${trade._id}:${kind}`;
        backfilledRef.current.add(key);
        try {
          const chartRes = await api.post(`/api/journal/${trade._id}/chart`, { kind });
          if (chartRes?.ok && chartRes.chart?.candles?.length) {
            const png = renderChartSnapshotPng(chartRes.chart);
            if (png) {
              const up = await api.post(`/api/journal/${trade._id}/screenshot`, {
                kind,
                screenshotDataUrl: png,
                caption: kind === 'exit' ? 'Chart at close' : 'Chart at entry',
              });
              if (up?.ok && up.trade) refreshTrade(up.trade);
              if (up?.ok) continue;
            }
          }
          // No candles yet → try again on a later refresh (a few times).
          // A chart the user removed on purpose stays removed.
          if (/removed/i.test(String(chartRes?.error || ''))) continue;
          backfilledRef.current.delete(key);
          backfillTriesRef.current.set(key, (backfillTriesRef.current.get(key) || 0) + 1);
        } catch {
          backfilledRef.current.delete(key); // retry on a later refresh
          backfillTriesRef.current.set(key, (backfillTriesRef.current.get(key) || 0) + 1);
        }
      }
    })().finally(() => { backfillingRef.current = false; });
  }, [trades, loading, refreshTrade]);

  function openNew() {
    setEditing(null);
    setForm(emptyForm(isForex));
    setShot(null);
    setFormError('');
    setFormOpen(true);
  }

  function openEdit(trade) {
    setEditing(trade);
    setForm(entryToForm(trade));
    setShot(null);
    setFormError('');
    setSelected(null);
    setFormOpen(true);
  }

  function setField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function calculatePnl() {
    const entry = Number(form.entryPrice) || 0;
    const exit = Number(form.exitPrice) || 0;
    const qty = Number(form.quantity) || 0;
    if (!entry || !exit || !qty) {
      setFormError('Fill entry, exit and quantity first.');
      return;
    }
    const direction = form.side === 'SHORT' ? -1 : 1;
    const fees = Math.abs(Number(form.fees) || 0);
    // Stored P&L is net of fees (same as auto-journaled trades).
    const pnl = (exit - entry) * qty * direction - fees;
    setField('pnl', pnl.toFixed(2));
    setFormError('');
  }

  async function readScreenshot(file) {
    if (!file) { setShot(null); return; }
    try {
      setFormError('');
      setShot(await prepareScreenshot(file));
    } catch (e) {
      setShot(null);
      setFormError(e.message || 'Could not read that image file.');
    }
  }

  async function save() {
    setFormError('');
    if (!/^[A-Za-z0-9_]{2,24}$/.test(form.symbol.trim())) {
      setFormError(isForex ? 'Symbol must look like EUR_USD.' : 'Symbol must look like BTCUSDT.');
      return;
    }
    if (!(Number(form.entryPrice) > 0)) {
      setFormError('Entry price is required.');
      return;
    }
    setSaving(true);
    try {
      const body = {
        ...form,
        assetClass: isForex ? 'forex' : 'crypto',
        symbol: form.symbol.trim().toUpperCase(),
        entryPrice: Number(form.entryPrice) || 0,
        exitPrice: Number(form.exitPrice) || 0,
        quantity: Number(form.quantity) || 0,
        leverage: Number(form.leverage) || 1,
        stopLoss: Number(form.stopLoss) || 0,
        takeProfit: Number(form.takeProfit) || 0,
        pnl: Number(form.pnl) || 0,
        fees: Number(form.fees) || 0,
        rating: Number(form.rating) || 0,
        openedAt: form.openedAt ? new Date(form.openedAt).toISOString() : new Date().toISOString(),
        closedAt: form.closedAt ? new Date(form.closedAt).toISOString() : null,
        tags: form.tags,
      };
      if (shot) body.screenshotDataUrl = shot;
      const result = editing
        ? await api.put(`/api/journal/${editing._id}`, body)
        : await api.post('/api/journal', body);
      if (!result?.ok) throw new Error(result?.error || 'Could not save this entry.');
      setFormOpen(false);
      setShot(null);
      showToast(editing ? 'Entry updated' : 'Trade journaled');
      await load();
    } catch (e) {
      setFormError(e.message || 'Could not save this entry.');
    } finally {
      setSaving(false);
    }
  }

  async function remove(trade) {
    const ok = await confirm({
      title: `Delete this ${trade.symbol} entry?`,
      message: 'Its notes and screenshots are removed too. This cannot be undone.',
      confirmLabel: 'Delete entry',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const result = await api.del(`/api/journal/${trade._id}`);
      if (!result?.ok) throw new Error(result?.error || 'Could not delete.');
      setSelected(null);
      setSelectedIds((prev) => {
        if (!prev.has(trade._id)) return prev;
        const next = new Set(prev);
        next.delete(trade._id);
        return next;
      });
      showToast('Entry deleted');
      await load();
    } catch (e) {
      showToast(e.message || 'Could not delete.');
    }
  }

  // ── Multi-select + bulk delete ──────────────────────────────────────────
  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function exitSelectMode() {
    setSelectMode(false);
    setSelectedIds(new Set());
  }

  const visibleIds = useMemo(() => trades.map((t) => t._id), [trades]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  function toggleSelectAll() {
    setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleIds));
  }

  // Quick date ranges for the filter bar (local time, minutes precision).
  function applyPreset(preset) {
    if (preset === 'all') { setFromDate(''); setToDate(''); return; }
    const now = new Date();
    const start = new Date(now);
    const end = new Date(now);
    if (preset === 'today') {
      start.setHours(0, 0, 0, 0);
    } else {
      start.setDate(start.getDate() - (preset === '7d' ? 6 : 29));
      start.setHours(0, 0, 0, 0);
    }
    end.setHours(23, 59, 0, 0);
    setFromDate(toLocalInput(start));
    setToDate(toLocalInput(end));
  }

  async function removeSelected() {
    const ids = [...selectedIds];
    if (!ids.length || bulkDeleting) return;
    const count = ids.length;
    const ok = await confirm({
      title: `Delete ${count} selected journal ${count === 1 ? 'entry' : 'entries'}?`,
      message: 'Their notes and screenshots are removed too. This cannot be undone.',
      confirmLabel: count === 1 ? 'Delete entry' : `Delete ${count} entries`,
      tone: 'danger',
    });
    if (!ok) return;
    setBulkDeleting(true);
    try {
      const result = await api.post('/api/journal/bulk-delete', { ids });
      if (!result?.ok) throw new Error(result?.error || 'Could not delete.');
      exitSelectMode();
      setSelected(null);
      showToast(`Deleted ${result.deleted} ${result.deleted === 1 ? 'entry' : 'entries'}`);
      await load();
    } catch (e) {
      showToast(e.message || 'Could not delete.');
    } finally {
      setBulkDeleting(false);
    }
  }

  async function addScreenshot(trade, file) {
    if (!file) return;
    try {
      const screenshotDataUrl = await prepareScreenshot(file);
      const result = await api.put(`/api/journal/${trade._id}`, { screenshotDataUrl });
      if (!result?.ok) throw new Error(result?.error || 'Upload failed.');
      setSelected(result.trade);
      showToast('Screenshot added');
      await load();
    } catch (e) {
      showToast(e.message || 'Upload failed.');
    }
  }

  async function removeScreenshot(trade, shotId) {
    try {
      const result = await api.del(`/api/journal/${trade._id}/screenshot/${shotId}`);
      if (result?.ok) { setSelected(result.trade); await load(); }
    } catch (e) {
      showToast(e.message || 'Could not remove the screenshot.');
    }
  }

  const rows = useMemo(() => trades, [trades]);
  const activeFilterCount = (debouncedQ.trim() ? 1 : 0)
    + (statusFilter !== 'all' ? 1 : 0)
    + (sourceFilter !== 'all' ? 1 : 0)
    + (fromDate || toDate || dateBasis === 'closed' ? 1 : 0);
  const pageCount = Math.max(1, Math.ceil(rows.length / JOURNAL_PAGE_SIZE));
  const pageSafe = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => rows.slice((pageSafe - 1) * JOURNAL_PAGE_SIZE, pageSafe * JOURNAL_PAGE_SIZE),
    [rows, pageSafe],
  );

  useEffect(() => { setPage(1); }, [q, statusFilter, sourceFilter, fromDate, toDate]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);

  return (
    <div className="journal-page">
      {toast && <div className="j-toast">{toast}</div>}

      <header className="j-head">
        <div>
          <span className="j-eyebrow"><i className="fa-solid fa-book-open" /> Trade journal</span>
          <h1>Trade <em>journal</em></h1>
          <p>Every trade, the screenshot, the reason and what you'd do differently. Terminal orders and strategy-bot trades are journaled automatically.</p>
        </div>
        <button type="button" className="j-btn primary j-new-btn" onClick={openNew}>
          <i className="fa-solid fa-plus" /> New entry
        </button>
      </header>

      {otherModeInfo?.count > 0 && (
        <div className="jv-mode-note" role="status">
          <span>
            <i className="fa-solid fa-circle-info" aria-hidden="true" />
            You are viewing <b>{isForex ? 'Forex' : 'Crypto'}</b> trades. Your journal has <b>{otherModeInfo.count}</b> saved {otherModeInfo.mode === 'forex' ? 'Forex' : 'Crypto'} trade{otherModeInfo.count === 1 ? '' : 's'}.
          </span>
          <button type="button" className="j-btn primary j-btn-sm" onClick={() => setActiveMode(otherModeInfo.mode)}>
            Switch to {otherModeInfo.mode === 'forex' ? 'Forex' : 'Crypto'}
          </button>
        </div>
      )}

      <nav className="jv-tabs" role="tablist" aria-label="Journal sections">
        {JOURNAL_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`jv-tab${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            <i className={`fa-solid ${tab.icon}`} aria-hidden="true" /> {tab.label}
            {tab.id === 'positions' && totalEntries > 0 && <span className="jv-tab-count">{totalEntries}</span>}
            {tab.id === 'strategies' && analytics.bySetup.length > 0 && <span className="jv-tab-count">{analytics.bySetup.length}</span>}
          </button>
        ))}
      </nav>

      {activeTab === 'overview' && (
        <OverviewTab
          analytics={analytics}
          range={range}
          onRangeChange={setRange}
          onOpenTrade={setSelected}
          onViewPositions={viewPositionsTab}
          onNewEntry={openNew}
        />
      )}
      {activeTab === 'reports' && (
        <ReportsTab analytics={analytics} range={range} onRangeChange={setRange} onViewSymbol={viewSymbol} />
      )}
      {activeTab === 'strategies' && (
        <StrategiesTab analytics={analytics} range={range} onRangeChange={setRange} onViewStrategy={viewStrategy} />
      )}

      {activeTab === 'positions' && (
      <>
      {(stats || loading) && (
        <section className="j-stats" aria-label="Journal summary" aria-busy={!stats}>
          {/* The strip renders before the first response too (same cards, "—"
              values) so the filters and list below never jump up and down when
              the stats arrive — that shift used to be the page's whole CLS. */}
          <div className="j-stat">
            <span><i className="fa-solid fa-layer-group" /> Trades</span>
            <strong>{stats ? stats.total : '—'}</strong>
            <small>{stats ? `${stats.open} open` : '—'}</small>
          </div>
          <div className="j-stat">
            <span><i className="fa-solid fa-bullseye" /> Win rate</span>
            <strong>{stats ? (stats.winRate == null ? '—' : `${stats.winRate}%`) : '—'}</strong>
            <small>{stats ? `${stats.wins}W / ${stats.losses}L` : '—'}</small>
          </div>
          <div className="j-stat">
            <span><i className="fa-solid fa-chart-line" /> Net P&amp;L</span>
            <strong className={stats ? (stats.netPnl > 0 ? 'pos' : stats.netPnl < 0 ? 'neg' : '') : ''}>{stats ? fmtSigned(stats.netPnl) : '—'}</strong>
            <small>{stats ? `${stats.closed} closed` : '—'}</small>
          </div>
          <div className="j-stat">
            <span><i className="fa-solid fa-scale-balanced" /> Avg R</span>
            <strong>{stats ? (stats.avgR == null ? '—' : stats.avgR) : '—'}</strong>
            <small>{stats ? `profit factor ${stats.profitFactorInfinite ? '∞' : (stats.profitFactor ?? '—')}` : '—'}</small>
          </div>
          <div className="j-stat">
            <span><i className="fa-solid fa-trophy" /> Best / worst</span>
            <strong>{stats ? (stats.bestTrade == null ? '—' : fmtSigned(stats.bestTrade)) : '—'}</strong>
            <small>{stats ? (stats.worstTrade == null ? '—' : `worst ${fmtSigned(stats.worstTrade)}`) : '—'}</small>
          </div>
        </section>
      )}

      {analyticsTruncated && (
        <p className="j-truncated-note" role="note">Analytics cover your most recent {allTrades.length} entries; older entries are not included.</p>
      )}
      <div className="j-filters">
        <button
          type="button"
          className={`j-filters-toggle${filtersOpen ? ' open' : ''}`}
          aria-expanded={filtersOpen}
          aria-controls="journalFilterOptions"
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <i className="fa-solid fa-sliders" aria-hidden="true" />
          <span>Filters</span>
          {activeFilterCount > 0 && <span className="j-filter-badge">{activeFilterCount}</span>}
          {!filtersOpen && (
            <span className="j-count j-filters-count">{rows.length} {rows.length === 1 ? 'entry' : 'entries'}</span>
          )}
          <i className={`fa-solid fa-chevron-${filtersOpen ? 'up' : 'down'} j-filters-chev`} aria-hidden="true" />
        </button>
        {filtersOpen && (
        <div className="j-filter-options" id="journalFilterOptions">
        <div className="j-toolbar">
          <div className="j-search">
            <i className="fa-solid fa-magnifying-glass" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search symbol, setup, notes, tag…"
              aria-label="Search journal"
            />
          </div>
          <div className="j-selectwrap">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status">
              <option value="all">All trades</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </div>
          <div className="j-selectwrap">
            <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="Source">
              <option value="all">Any source</option>
              <option value="smart_order">Auto - Smart Order</option>
              <option value="manual">Manual</option>
              <option value="terminal">Auto · terminal</option>
              <option value="bot">Auto · bot</option>
            </select>
          </div>
          <div className="j-viewtoggle" role="group" aria-label="Journal view">
            <button
              type="button"
              className={viewMode === 'cards' ? 'active' : ''}
              onClick={() => setViewMode('cards')}
              aria-label="Card view"
              title="Card view"
              aria-pressed={viewMode === 'cards'}
            >
              <i className="fa-solid fa-table-cells-large" />
            </button>
            <button
              type="button"
              className={viewMode === 'table' ? 'active' : ''}
              onClick={() => setViewMode('table')}
              aria-label="Compact table view"
              title="Compact table view"
              aria-pressed={viewMode === 'table'}
            >
              <i className="fa-solid fa-table-list" />
            </button>
          </div>
          <button
            type="button"
            className={`j-btn j-select-toggle${selectMode ? ' active' : ''}`}
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
            disabled={!rows.length && !selectMode}
          >
            <i className={`fa-solid ${selectMode ? 'fa-check' : 'fa-list-check'}`} /> {selectMode ? 'Done' : 'Select'}
          </button>
        </div>

        <div className="j-daterow">
          <span className="j-datelabel"><i className="fa-regular fa-calendar" /> <button type="button" className="j-basis-btn" onClick={() => setDateBasis((b) => (b === 'opened' ? 'closed' : 'opened'))} title="Switch date filter between opened and closed time">{dateBasis === 'closed' ? 'Closed' : 'Opened'}</button></span>
          <label className="j-date">
            <span>From</span>
            <input
              type="datetime-local"
              value={fromDate}
              max={toDate || undefined}
              onChange={(e) => setFromDate(e.target.value)}
              aria-label="Opened from date and time"
            />
          </label>
          <label className="j-date">
            <span>to</span>
            <input
              type="datetime-local"
              value={toDate}
              min={fromDate || undefined}
              onChange={(e) => setToDate(e.target.value)}
              aria-label="Opened to date and time"
            />
          </label>
          {(fromDate || toDate || dateBasis === 'closed') && (
            <button type="button" className="j-btn j-btn-sm" onClick={() => { setFromDate(''); setToDate(''); setDateBasis('opened'); }}>
              <i className="fa-solid fa-xmark" /> Clear
            </button>
          )}
          <div className="j-presets" role="group" aria-label="Quick date ranges">
            <button type="button" className="j-chip" onClick={() => applyPreset('today')}>Today</button>
            <button type="button" className="j-chip" onClick={() => applyPreset('7d')}>7D</button>
            <button type="button" className="j-chip" onClick={() => applyPreset('30d')}>30D</button>
            <button type="button" className="j-chip" onClick={() => applyPreset('all')}>All time</button>
          </div>
          <span className="j-count">{rows.length} {rows.length === 1 ? 'entry' : 'entries'}</span>
        </div>
        </div>
        )}
      </div>

      {selectMode && (
        <div className="j-bulkbar" role="toolbar" aria-label="Selection actions">
          <span className="j-bulk-count"><b>{selectedIds.size}</b> selected</span>
          <button type="button" className="j-btn j-btn-sm" onClick={toggleSelectAll} disabled={!rows.length || bulkDeleting}>
            {allVisibleSelected ? 'Deselect all' : `Select all (${rows.length})`}
          </button>
          <button type="button" className="j-btn j-btn-sm danger" onClick={removeSelected} disabled={!selectedIds.size || bulkDeleting}>
            <i className="fa-solid fa-trash-can" /> {bulkDeleting ? 'Deleting…' : `Delete selected${selectedIds.size ? ` (${selectedIds.size})` : ''}`}
          </button>
        </div>
      )}

      {error && rows.length > 0 && <div className="j-error">{error}</div>}

      {loading ? (
        <div className="j-empty">Loading journal…</div>
      ) : error && rows.length === 0 ? (
        <div className="j-empty j-error-state" role="alert">
          <i className="fa-solid fa-triangle-exclamation" />
          <strong>Couldn’t load your journal</strong>
          <span>{error} Your entries are still saved — this is only a loading problem.</span>
          <button type="button" className="j-btn" onClick={() => { setLoading(true); load(); }}>
            <i className="fa-solid fa-rotate-right" /> Try again
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="j-empty">
          <i className="fa-solid fa-book-open" />
          <strong>No entries yet</strong>
          <span>Add your first trade, or place one in the terminal — it lands here by itself with a chart screenshot.</span>
          <button type="button" className="j-btn primary" onClick={openNew}>Journal a trade</button>
        </div>
      ) : viewMode === 'table' ? (
        <div className="j-table-wrap">
          <table className="j-table">
            <thead>
              <tr>
                {selectMode && <th className="j-th-check" aria-label="Select" />}
                <th>Symbol</th>
                <th>Side</th>
                <th>Source</th>
                <th>Status</th>
                <th className="j-th-num">Entry</th>
                <th className="j-th-num">Exit</th>
                <th className="j-th-num">P&amp;L</th>
                <th className="j-th-num">R</th>
                <th>Opened / closed</th>
                <th>Setup / tags</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((trade) => {
                const win = Number(trade.pnl) > 0;
                const checked = selectedIds.has(trade._id);
                const reason = trade.status === 'closed' ? REASON_LABEL[trade.closeReason] : '';
                const statusLabel = trade.status === 'closed'
                  ? `Closed${reason ? ` · ${reason}` : ''}`
                  : trade.status === 'pending' ? 'Limit · waiting' : trade.status === 'cancelled' ? 'Canceled' : 'Open';
                const statusTone = trade.status === 'closed' ? (Number(trade.pnl) >= 0 ? 'pos' : 'neg') : trade.status === 'open' ? 'open' : 'muted';
                return (
                  <tr
                    key={trade._id}
                    className={`${win ? 'win' : trade.status === 'closed' ? 'loss' : ''}${selectMode && checked ? ' selected' : ''}`}
                    onClick={() => (selectMode ? toggleSelect(trade._id) : setSelected(trade))}
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selectMode) toggleSelect(trade._id); else setSelected(trade); } }}
                  >
                    {selectMode && (
                      <td className="j-td-check" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={checked} onChange={() => toggleSelect(trade._id)} aria-label={`Select ${trade.symbol} entry`} />
                      </td>
                    )}
                    <td data-label="Symbol">
                      <strong>{trade.symbol}</strong>
                      {trade.leverage > 1 && <span className="j-lev">{trade.leverage}x</span>}
                    </td>
                    <td data-label="Side"><span className={`j-side ${trade.side === 'SHORT' ? 'short' : 'long'}`}>{trade.side}</span></td>
                    <td data-label="Source"><span className={`j-src ${trade.source}`}>{SOURCE_LABEL[trade.source] || trade.source}</span></td>
                    <td data-label="Status"><span className={`j-tstatus ${statusTone}`}>{statusLabel}</span></td>
                    <td data-label="Entry" className="j-td-num">{fmtPriceCell(trade.entryPrice)}</td>
                    <td data-label="Exit" className="j-td-num">{fmtPriceCell(trade.exitPrice)}</td>
                    <td data-label="P&L" className={`j-td-num j-td-pnl ${win ? 'pos' : Number(trade.pnl) < 0 ? 'neg' : ''}`}>
                      {trade.status === 'closed' ? fmtSigned(trade.pnl) : trade.status === 'pending' ? 'Waiting' : trade.status === 'cancelled' ? '—' : 'Running'}
                    </td>
                    <td data-label="R" className="j-td-num">{trade.rMultiple != null ? `${trade.rMultiple > 0 ? '+' : ''}${trade.rMultiple}R` : '—'}</td>
                    <td data-label="Time" className="j-td-time">
                      {fmtDate(trade.status === 'closed' ? trade.closedAt : trade.openedAt)}
                      {trade.status === 'closed' && <span className="j-td-sub">{fmtDuration(holdMs(trade))} held</span>}
                    </td>
                    <td data-label="Setup / tags">
                      <div className="j-td-tags">
                        {trade.setup && <span className="j-setup">{trade.setup}</span>}
                        {(trade.tags || []).slice(0, 2).map((tag) => <span key={tag} className="j-tag">{tag}</span>)}
                        {!trade.setup && !(trade.tags || []).length && <span className="j-td-muted">—</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <section className="j-list">
          {pageRows.map((trade) => {
            const win = Number(trade.pnl) > 0;
            const shots = trade.screenshots || [];
            const thumb = (shots.find((s) => s.kind === 'entry') || shots[0])?.url;
            const reason = trade.status === 'closed' ? REASON_LABEL[trade.closeReason] : '';
            const checked = selectedIds.has(trade._id);
            return (
              <article
                key={trade._id}
                role={selectMode ? undefined : 'button'}
                tabIndex={selectMode ? undefined : 0}
                aria-label={selectMode ? undefined : `${trade.symbol} ${trade.side} journal entry — open details`}
                className={`j-card${win ? ' win' : trade.status === 'closed' ? ' loss' : ''}${selectMode ? ' selecting' : ''}${selectMode && checked ? ' selected' : ''}`}
                onClick={() => (selectMode ? toggleSelect(trade._id) : setSelected(trade))}
                onKeyDown={selectMode ? undefined : (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(trade); } }}
              >
                {selectMode && (
                  <span className="j-card-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(trade._id)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Select ${trade.symbol} entry`}
                    />
                  </span>
                )}
                <div className="j-card-shot">
                  {thumb ? <img src={shotUrl(thumb)} alt={`${trade.symbol} chart`} loading="lazy" /> : <span><i className="fa-regular fa-image" /></span>}
                </div>
                <div className="j-card-body">
                  <div className="j-card-top">
                    <strong>{trade.symbol}</strong>
                    <span className={`j-side ${trade.side === 'SHORT' ? 'short' : 'long'}`}>{trade.side}</span>
                    {trade.leverage > 1 && <span className="j-lev">{trade.leverage}×</span>}
                    <span className={`j-src ${trade.source}`}>{SOURCE_LABEL[trade.source] || trade.source}</span>
                    {trade.status === 'open' && <span className="j-open">Open</span>}
                    {trade.status === 'pending' && <span className="j-pending">Limit · waiting</span>}
                    {trade.status === 'closed' && reason && <span className={`j-reason ${trade.closeReason}`}>{reason}</span>}
                    {trade.status === 'closed' && !reason && <span className="j-reason">Closed</span>}
                    {trade.status === 'cancelled' && <span className="j-reason canceled">Canceled</span>}
                  </div>
                  <div className="j-card-line">
                    <span>{trade.status === 'pending' ? 'Limit' : 'Entry'} <b>{trade.entryPrice || '—'}</b></span>
                    {trade.status === 'closed' && <span>Exit <b>{trade.exitPrice || '—'}</b></span>}
                    <span>{fmtDate(trade.status === 'closed' ? trade.closedAt : trade.openedAt)}</span>
                    {trade.status === 'closed' && <span>Held <b>{fmtDuration(holdMs(trade))}</b></span>}
                  </div>
                  <div className="j-card-foot">
                    <span className="j-pnl">{trade.status === 'closed' ? fmtSigned(trade.pnl) : trade.status === 'cancelled' ? 'Canceled' : trade.status === 'pending' ? 'Waiting for fill' : 'Running'}</span>
                    {trade.status === 'closed' && trade.screenshots?.some((s) => s.kind === 'exit') && (
                      <span className="j-exit-shot"><i className="fa-solid fa-camera" /> exit chart</span>
                    )}
                    {trade.rMultiple != null && <span className="j-r">{trade.rMultiple > 0 ? '+' : ''}{trade.rMultiple}R</span>}
                    {trade.setup && <span className="j-setup">{trade.setup}</span>}
                    {(trade.tags || []).slice(0, 2).map((tag) => <span key={tag} className="j-tag">{tag}</span>)}
                    {trade.rating > 0 && <span className="j-stars">{'★'.repeat(trade.rating)}</span>}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {!loading && rows.length > JOURNAL_PAGE_SIZE && (
        <nav className="j-pagination" aria-label="Journal pagination">
          <span className="j-page-info">
            Showing <b>{(pageSafe - 1) * JOURNAL_PAGE_SIZE + 1}–{Math.min(pageSafe * JOURNAL_PAGE_SIZE, rows.length)}</b> of <b>{rows.length}</b> entries
          </span>
          <div className="j-page-btns">
            <button type="button" className="j-btn j-btn-sm" disabled={pageSafe <= 1} onClick={() => setPage(Math.max(1, pageSafe - 1))}>
              <i className="fa-solid fa-chevron-left" /> Prev
            </button>
            {Array.from({ length: pageCount }, (_, i) => i + 1).filter((n) => n === 1 || n === pageCount || Math.abs(n - pageSafe) <= 1).map((n, idx, arr) => (
              <span key={n} className="j-page-num-wrap">
                {idx > 0 && arr[idx - 1] !== n - 1 && <span className="j-page-gap">…</span>}
                <button
                  type="button"
                  className={`j-page-num${n === pageSafe ? ' active' : ''}`}
                  onClick={() => setPage(n)}
                  aria-label={`Page ${n}`}
                  aria-current={n === pageSafe ? 'page' : undefined}
                >{n}</button>
              </span>
            ))}
            <button type="button" className="j-btn j-btn-sm" disabled={pageSafe >= pageCount} onClick={() => setPage(Math.min(pageCount, pageSafe + 1))}>
              Next <i className="fa-solid fa-chevron-right" />
            </button>
          </div>
        </nav>
      )}
      </>
      )}

      {selected && (
        <div className="j-modal-bg" role="dialog" aria-modal="true" aria-labelledby="jDetailTitle" onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
          <div className="j-modal j-detail" ref={detailModalRef}>
            <div className="j-modal-head">
              <div>
                <span className="j-eyebrow">{SOURCE_LABEL[selected.source] || selected.source}</span>
                <h2 id="jDetailTitle">{selected.symbol} · {selected.side}{selected.leverage > 1 ? ` · ${selected.leverage}×` : ''}</h2>
              </div>
              <button type="button" className="j-close" onClick={() => setSelected(null)} aria-label="Close" autoFocus><i className="fa-solid fa-xmark" /></button>
            </div>
            <div className="j-detail-grid">
              <div><span>Status</span><b>{selected.status === 'closed' ? (REASON_LABEL[selected.closeReason] ? `Closed · ${REASON_LABEL[selected.closeReason]}` : 'Closed') : selected.status === 'cancelled' ? 'Canceled' : selected.status === 'pending' ? 'Waiting for fill · limit order' : 'Open'}</b></div>
              <div><span>Entry</span><b>{selected.entryPrice || '—'}</b></div>
              <div><span>Exit</span><b>{selected.exitPrice || '—'}</b></div>
              <div><span>Qty</span><b>{selected.quantity || '—'}</b></div>
              <div><span>SL / TP</span><b>{selected.stopLoss || '—'} / {selected.takeProfit || '—'}</b></div>
              <div><span>P&amp;L (net)</span><b className={Number(selected.pnl) > 0 ? 'pos' : Number(selected.pnl) < 0 ? 'neg' : ''}>{selected.status === 'closed' ? fmtSigned(selected.pnl) : 'Running'}</b></div>
              <div><span>R</span><b>{selected.rMultiple == null ? '—' : `${selected.rMultiple}R`}</b></div>
              <div><span>Duration</span><b>{fmtDuration(holdMs(selected))}</b></div>
              <div><span>Risk (SL)</span><b>{riskAmount(selected)}</b></div>
              <div><span>Planned R:R</span><b>{plannedRR(selected)}</b></div>
              <div><span>Opened</span><b>{fmtDate(selected.openedAt)}</b></div>
              <div><span>Closed</span><b>{fmtDate(selected.closedAt)}</b></div>
              <div><span>Fees</span><b>${(Number(selected.fees) || 0).toFixed(2)}</b></div>
              {selected.smartOrderDetail && <div><span>Smart Order closure</span><b>{selected.smartOrderDetail}</b></div>}
              <div><span>{selected.exchange ? 'Venue' : 'Setup'}</span><b>{selected.exchange ? `${venueLabel(selected.exchange, selected.venue)}${selected.timeframe ? ` · ${selected.timeframe}` : ''}` : (selected.setup || '—')}</b></div>
              <div><span>{selected.exchange ? 'Setup' : 'Emotion'}</span><b>{selected.exchange ? (selected.setup || '—') : (selected.emotion || '—')}</b></div>
              {selected.exchange ? (
                <div><span>Emotion / grade</span><b>{selected.emotion || '—'}{selected.rating ? ` · ${'★'.repeat(selected.rating)}` : ''}</b></div>
              ) : (
                <div><span>Grade</span><b>{selected.rating ? '★'.repeat(selected.rating) : '—'}</b></div>
              )}
            </div>

            {(selected.tags || []).length > 0 && (
              <div className="j-tagrow">{(selected.tags || []).map((tag) => <span key={tag} className="j-tag">{tag}</span>)}</div>
            )}

            {selected.notes && <div className="j-note"><span>Notes</span><p>{selected.notes}</p></div>}
            {selected.mistakes && <div className="j-note"><span>Mistakes</span><p>{selected.mistakes}</p></div>}

            <div className="j-shots">
              <div className="j-shots-head">
                <span>Screenshots</span>
                <label className="j-btn">
                  <i className="fa-solid fa-camera" /> Add
                  <input type="file" accept="image/*" hidden onChange={(e) => { addScreenshot(selected, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              </div>
              {(selected.screenshots || []).length === 0 ? (
                <p className="j-muted">No screenshots on this entry.</p>
              ) : (
                <div className="j-shot-grid">
                  {(selected.screenshots || []).map((s) => (
                    <figure key={s.id}>
                      <a href={shotUrl(s.url)} target="_blank" rel="noreferrer"><img src={shotUrl(s.url)} alt={s.caption || 'Trade screenshot'} /></a>
                      <figcaption>
                        <span>
                          <b className={`j-shot-kind ${s.kind}`}>{SHOT_LABEL[s.kind] || 'Screenshot'}</b>
                          {s.caption && s.caption !== SHOT_LABEL[s.kind] ? ` · ${s.caption}` : ''} · {fmtDate(s.takenAt)}
                        </span>
                        <button type="button" onClick={() => removeScreenshot(selected, s.id)} aria-label="Remove screenshot"><i className="fa-solid fa-trash-can" /></button>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </div>

            <div className="j-modal-foot">
              <button type="button" className="j-btn danger" onClick={() => remove(selected)}><i className="fa-solid fa-trash-can" /> Delete</button>
              <div>
                <button type="button" className="j-btn" onClick={() => setSelected(null)}>Close</button>
                <button type="button" className="j-btn primary" onClick={() => openEdit(selected)}><i className="fa-solid fa-pen" /> Edit</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="j-modal-bg" role="dialog" aria-modal="true" aria-labelledby="jFormTitle" onClick={(e) => { if (e.target === e.currentTarget && !saving) setFormOpen(false); }}>
          <div className="j-modal" ref={formModalRef}>
            <div className="j-modal-head">
              <div>
                <span className="j-eyebrow">{editing ? 'Edit entry' : 'New entry'}</span>
                <h2 id="jFormTitle">{editing ? `${editing.symbol} · ${editing.side}` : 'Journal a trade'}</h2>
              </div>
              <button type="button" className="j-close" onClick={() => setFormOpen(false)} aria-label="Close" disabled={saving}><i className="fa-solid fa-xmark" /></button>
            </div>

            <div className="j-form">
              <label>Symbol
                <input autoFocus value={form.symbol} onChange={(e) => setField('symbol', e.target.value.toUpperCase())} placeholder={isForex ? 'EUR_USD' : 'BTCUSDT'} />
              </label>
              <label>Side
                <select value={form.side} onChange={(e) => setField('side', e.target.value)}>
                  <option value="LONG">Long</option>
                  <option value="SHORT">Short</option>
                </select>
              </label>
              <label>Market
                <select value={form.market} onChange={(e) => setField('market', e.target.value)}>
                  <option value="futures">Futures</option>
                  <option value="spot">Spot</option>
                  {isForex && <option value="forex">Forex</option>}
                </select>
              </label>
              <label>Status
                <select value={form.status} onChange={(e) => setField('status', e.target.value)}>
                  {form.status === 'pending' && <option value="pending">Waiting for fill (limit)</option>}
                  {form.status === 'cancelled' && <option value="cancelled">Canceled</option>}
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                </select>
              </label>

              <label>Entry price
                <input type="number" step="any" value={form.entryPrice} onChange={(e) => setField('entryPrice', e.target.value)} />
              </label>
              <label>Exit price
                <input type="number" step="any" value={form.exitPrice} onChange={(e) => setField('exitPrice', e.target.value)} />
              </label>
              <label>Quantity
                <input type="number" step="any" value={form.quantity} onChange={(e) => setField('quantity', e.target.value)} />
              </label>
              <label>Leverage
                <input type="number" min="1" max="125" step="1" value={form.leverage} onChange={(e) => setField('leverage', e.target.value)} />
              </label>

              <label>Stop loss
                <input type="number" step="any" value={form.stopLoss} onChange={(e) => setField('stopLoss', e.target.value)} />
              </label>
              <label>Take profit
                <input type="number" step="any" value={form.takeProfit} onChange={(e) => setField('takeProfit', e.target.value)} />
              </label>
              <label className="j-wide">Opened
                <input type="datetime-local" value={form.openedAt} onChange={(e) => setField('openedAt', e.target.value)} />
              </label>
              <label className="j-wide">Closed
                <input type="datetime-local" value={form.closedAt} onChange={(e) => setField('closedAt', e.target.value)} />
              </label>

              <label className="j-wide">Net P&amp;L ({isForex ? 'account ccy' : 'USDT'})
                <div className="j-inline">
                  <input type="number" step="any" value={form.pnl} onChange={(e) => setField('pnl', e.target.value)} />
                  <button type="button" className="j-btn" onClick={calculatePnl}>Calculate</button>
                </div>
              </label>
              <label>Fees ({isForex ? 'account ccy' : 'USDT'})
                <input type="number" step="any" value={form.fees} onChange={(e) => setField('fees', e.target.value)} />
              </label>

              <label className="j-wide">Setup / strategy
                <input value={form.setup} onChange={(e) => setField('setup', e.target.value)} placeholder="e.g. RSI reversal, breakout" />
              </label>
              <label>Emotion
                <select value={form.emotion} onChange={(e) => setField('emotion', e.target.value)}>
                  {EMOTIONS.map((e) => <option key={e || 'none'} value={e}>{e || '—'}</option>)}
                </select>
              </label>
              <label>Execution grade
                <select value={form.rating} onChange={(e) => setField('rating', e.target.value)}>
                  {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n ? '★'.repeat(n) : '—'}</option>)}
                </select>
              </label>
              <label className="j-wide">Tags (comma separated)
                <input value={form.tags} onChange={(e) => setField('tags', e.target.value)} placeholder="breakout, news, plan-followed" />
              </label>

              <label className="j-wide">What went well / notes
                <textarea rows={3} value={form.notes} onChange={(e) => setField('notes', e.target.value)} />
              </label>
              <label className="j-wide">Mistakes
                <textarea rows={2} value={form.mistakes} onChange={(e) => setField('mistakes', e.target.value)} />
              </label>

              <div className="j-wide j-shotpick">
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => readScreenshot(e.target.files?.[0])} />
                <button type="button" className="j-btn" onClick={() => fileRef.current?.click()}>
                  <i className="fa-solid fa-camera" /> {shot ? 'Change screenshot' : 'Add screenshot'}
                </button>
                {shot && (
                  <div className="j-shotpreview">
                    <img src={shot} alt="New entry screenshot" />
                    <button type="button" onClick={() => setShot(null)}>Remove</button>
                  </div>
                )}
              </div>

              {formError && <div className="j-error j-wide">{formError}</div>}
            </div>

            <div className="j-modal-foot">
              <button type="button" className="j-btn" onClick={() => setFormOpen(false)} disabled={saving}>Cancel</button>
              <button type="button" className="j-btn primary" onClick={save} disabled={saving}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add to journal'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Journal() {
  return <JournalContent />;
}
