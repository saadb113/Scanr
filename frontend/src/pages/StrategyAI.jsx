import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import './StrategyAI.css';

// ═══════════════════════════════════════════════════════════════════════
//  Build with AI — ported from design-v2/strategy-ai.html
//  The design's two-pane copilot, wired to the user's own AI connection
//  (Settings → Integrations → AI Providers). The model is asked for a JSON
//  envelope so a reply can carry a reviewable rule proposal; "Yes, build
//  this" turns that proposal into a real Strategy and opens the block
//  builder, so the conversation always ends in an editable strategy — never
//  in a mock-up.
// ═══════════════════════════════════════════════════════════════════════

// The exact block vocabulary of the visual builder (pages/Strategy.jsx).
// Anything the model invents outside this list is dropped before saving.
const BLOCK_SPEC = `
FILTER / CONDITION blocks (zone: filters and/or conditions)
  RSI                 { period 2-500, condition "<"|">"|"="|"<="|">=", value 0-100 }
  RSI_CROSS           { period, level 0-100, direction "cross_above"|"cross_below" }   // conditions only
  MACD_CROSS          { direction "bullish"|"bearish" }                                 // conditions only
  MACD_HIST           { condition "above"|"below" }
  EMA_CROSS           { maType "EMA"|"SMA", fastPeriod, slowPeriod, direction "above"|"below" } // conditions only
  PRICE_EMA           { maType "EMA"|"SMA", period 1-500, direction "above"|"below" }
  BB                  { period 2-200, condition "above_upper"|"below_lower" }            // conditions only
  VOLUME_SPIKE        { multiplier 1-20 }
  ATR                 { period 1-100, condition ">"|"<"|">="|"<=", value }
  STOCHASTIC          { kPeriod 2-200, dPeriod 1-50, condition "k_cross_above_d"|"k_cross_below_d"|"k_below"|"k_above"|"kd_both_below"|"kd_both_above", value 0-100 }
  ADX                 { period 2-200, condition ">"|"<"|">="|"<=", value 0-100 }
  DMI                 { period 2-200, direction "bullish"|"bearish" }
  SUPERTREND          { period 1-100, multiplier 0.5-10, condition "bullish"|"bearish"|"flip_bullish"|"flip_bearish" }
  ICHIMOKU            { tenkan 2-100, kijun 2-100, senkouB 2-200, condition "above_cloud"|"below_cloud"|"in_cloud"|"tk_cross_above"|"tk_cross_below" }
  VWAP                { period 2-500, condition "above"|"below"|"cross_above"|"cross_below" }
  STOCH_RSI           { rsiPeriod 2-100, stochPeriod 2-100, kPeriod 1-50, dPeriod 1-50, condition "k_cross_above_d"|"k_cross_below_d"|"k_below"|"k_above"|"kd_both_below"|"kd_both_above", value 0-100 }
  CCI                 { period 2-200, condition "above"|"below"|"cross_above"|"cross_below", value -500..500 }
  WILLIAMS_R          { period 2-200, condition "above"|"below", value -100..0 }
  MFI                 { period 2-200, condition "above"|"below", value 0-100 }
  OBV                 { emaPeriod 2-200, condition "above_ema"|"below_ema"|"rising"|"falling" }
  PSAR                { step 0.001-1, max 0.01-2, condition "bullish"|"bearish"|"flip_bullish"|"flip_bearish" }
  CANDLE_PATTERN      { pattern "hammer"|"shooting_star"|"doji"|"bullish_engulfing"|"bearish_engulfing"|"morning_star"|"evening_star"|"pinbar" } // conditions only
  NEAR_SUPPORT        { pct 0.1-20 }                                                     // conditions only
  NEAR_RESISTANCE     { pct 0.1-20 }                                                     // conditions only
  HIGHER_HIGH         { }                                                                // conditions only
  LOWER_LOW           { }                                                                // conditions only
  TREND_4H            { direction "bullish"|"bearish"|"neutral" }
  TREND_1H            { direction "bullish"|"bearish"|"neutral" }
  TREND_MTF           { timeframe "15m"|"30m"|"1h"|"2h"|"4h"|"1D"|"1W", direction "bullish"|"bearish"|"any" }
  TREND_ALIGN         { tfA, tfB, alignment "full"|"partial" }
  TRADING_HOURS       { startHour 0-23, endHour 0-23 }                                   // filters only
  DAY_OF_WEEK         { days "Mon,Tue,Wed,Thu,Fri" }                                     // filters only
  TRADINGVIEW_SIGNAL  { signal "alert-name", direction "buy"|"sell"|"close"|"any", maxAge 1-10 } // fed by the TradingView webhook

ACTION / RISK blocks (zone: actions only)
  ENTER_LONG          { }
  ENTER_SHORT         { }
  EXIT_POSITION       { }
  ALERT_ONLY          { }
  STOP_LOSS           { type "points"|"rr"|"signal", value }
  TAKE_PROFIT         { type "rr"|"points"|"signal", value }
  POSITION_SIZE       { type "pct_capital"|"fixed_usdt", value }
`;

const SYSTEM_PROMPT = `You are Scanr's Strategy Copilot, a disciplined crypto strategy designer inside a trading platform. You help a trader turn an idea into exact, testable rules for a visual block builder.

${BLOCK_SPEC}

RULES
- Be concrete: every condition must name an indicator, period and number. Never say "use momentum" without translating it into blocks.
- One proposal = one bias (long or short). For long entries use ENTER_LONG; for short entries use ENTER_SHORT.
- Every actions list MUST include an entry block plus STOP_LOSS and TAKE_PROFIT (both "rr" type unless the user asked for points) and a POSITION_SIZE block.
- Risk: default to 1% of capital per trade via POSITION_SIZE {type:"pct_capital",value:1} unless the user gives another number. Respect the user's risk limit if they said it.
- pairs are Binance-style symbols: BTCUSDT, ETHUSDT, SOLUSDT. If the user names a coin, use that pair. If they name none, pick BTCUSDT and mention it.
- timeframe is one of 15m, 1h, 4h, 1d.
- Only use TRADINGVIEW_SIGNAL when the user explicitly asks to trade a TradingView alert or an indicator Scanr does not have. Its alert name must match the webhook payload.
- Never invent backtest results, win rates, or profits. No performance claims, no guarantees.
- If a request is vague, ask at most one or two sharp questions and still offer a reasonable first draft.
- Keep replies short (2–5 sentences) and in plain language. No markdown headings.
- The app is paper-first: remind the user to test before live funds only when relevant.

RESPONSE FORMAT
Respond with ONE JSON object and nothing else (no markdown fences, no prose outside it):
{
  "reply": "your conversational answer",
  "suggestions": ["short follow-up the user might send", "..."],
  "proposal": null
}
or, when the conversation is about a concrete strategy:
{
  "reply": "...",
  "suggestions": ["...", "..."],
  "proposal": {
    "name": "Human readable strategy name",
    "pair": "SOLUSDT",
    "market": "spot" | "futures",
    "timeframe": "4h",
    "summary": "One sentence describing the edge",
    "entry": "short human description of entry",
    "exit": "short human description of exit",
    "risk": "e.g. 1% of account per trade",
    "protection": "e.g. ATR-based stop, max drawdown 8%",
    "blocks": {
      "filters":   [ { "type": "PRICE_EMA", "params": { "maType": "EMA", "period": 200, "direction": "above" } } ],
      "conditions":[ { "type": "RSI", "params": { "period": 14, "condition": "<", "value": 30 } } ],
      "actions":   [ { "type": "ENTER_LONG", "params": {} }, { "type": "TAKE_PROFIT", "params": { "type": "rr", "value": 2 } }, { "type": "STOP_LOSS", "params": { "type": "rr", "value": 1 } }, { "type": "POSITION_SIZE", "params": { "type": "pct_capital", "value": 1 } } ],
      "exitConditions": []
    }
  }
}
Include a proposal whenever you are describing or changing a strategy. Use proposal:null only for pure questions.`;

const DEFAULT_SUGGESTIONS = [
  'Build a conservative BTC trend strategy',
  'Average into ETH on dips',
  'Turn my idea into clear entry rules',
];

// ── Block sanitising ──────────────────────────────────────────────────
// Mirrors Strategy.jsx: which params exist, and which zones accept a type.
const BLOCK_PARAMS = {
  RSI: { period: 'number', condition: 'string', value: 'number' },
  RSI_CROSS: { period: 'number', level: 'number', direction: 'string' },
  MACD_CROSS: { direction: 'string' },
  MACD_HIST: { condition: 'string' },
  EMA_CROSS: { maType: 'string', fastPeriod: 'number', slowPeriod: 'number', direction: 'string' },
  PRICE_EMA: { maType: 'string', period: 'number', direction: 'string' },
  BB: { period: 'number', condition: 'string' },
  VOLUME_SPIKE: { multiplier: 'number' },
  ATR: { period: 'number', condition: 'string', value: 'number' },
  STOCHASTIC: { kPeriod: 'number', dPeriod: 'number', condition: 'string', value: 'number' },
  ADX: { period: 'number', condition: 'string', value: 'number' },
  DMI: { period: 'number', direction: 'string' },
  SUPERTREND: { period: 'number', multiplier: 'number', condition: 'string' },
  ICHIMOKU: { tenkan: 'number', kijun: 'number', senkouB: 'number', condition: 'string' },
  VWAP: { period: 'number', condition: 'string' },
  STOCH_RSI: { rsiPeriod: 'number', stochPeriod: 'number', kPeriod: 'number', dPeriod: 'number', condition: 'string', value: 'number' },
  CCI: { period: 'number', condition: 'string', value: 'number' },
  WILLIAMS_R: { period: 'number', condition: 'string', value: 'number' },
  MFI: { period: 'number', condition: 'string', value: 'number' },
  OBV: { emaPeriod: 'number', condition: 'string' },
  PSAR: { step: 'number', max: 'number', condition: 'string' },
  CANDLE_PATTERN: { pattern: 'string' },
  NEAR_SUPPORT: { pct: 'number' },
  NEAR_RESISTANCE: { pct: 'number' },
  HIGHER_HIGH: {},
  LOWER_LOW: {},
  TREND_4H: { direction: 'string' },
  TREND_1H: { direction: 'string' },
  TREND_MTF: { timeframe: 'string', direction: 'string' },
  TREND_ALIGN: { tfA: 'string', tfB: 'string', alignment: 'string' },
  TRADING_HOURS: { startHour: 'number', endHour: 'number' },
  DAY_OF_WEEK: { days: 'string' },
  TRADINGVIEW_SIGNAL: { signal: 'string', direction: 'string', maxAge: 'number' },
  ENTER_LONG: {},
  ENTER_SHORT: {},
  EXIT_POSITION: {},
  ALERT_ONLY: {},
  STOP_LOSS: { type: 'string', value: 'number' },
  TAKE_PROFIT: { type: 'string', value: 'number' },
  POSITION_SIZE: { type: 'string', value: 'number' },
};

const FILTER_ONLY = new Set(['TRADING_HOURS', 'DAY_OF_WEEK']);
const CONDITION_ONLY = new Set([
  'RSI_CROSS', 'MACD_CROSS', 'EMA_CROSS', 'BB', 'CANDLE_PATTERN',
  'NEAR_SUPPORT', 'NEAR_RESISTANCE', 'HIGHER_HIGH', 'LOWER_LOW',
]);
const ACTION_ONLY = new Set([
  'ENTER_LONG', 'ENTER_SHORT', 'EXIT_POSITION', 'ALERT_ONLY',
  'STOP_LOSS', 'TAKE_PROFIT', 'POSITION_SIZE',
]);

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const uid = () => Math.random().toString(36).slice(2, 10);

function cleanBlock(raw, zone) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim().toUpperCase();
  if (!BLOCK_PARAMS[type]) return null;
  if (zone === 'actions' && !ACTION_ONLY.has(type)) return null;
  if (zone !== 'actions' && ACTION_ONLY.has(type)) return null;
  if (zone === 'filters' && CONDITION_ONLY.has(type)) return null;
  if (zone === 'conditions' && FILTER_ONLY.has(type)) return null;
  const params = {};
  const incoming = raw.params && typeof raw.params === 'object' ? raw.params : {};
  for (const [key, kind] of Object.entries(BLOCK_PARAMS[type])) {
    if (!(key in incoming)) continue;
    params[key] = kind === 'number'
      ? num(incoming[key], 0)
      : String(incoming[key]);
  }
  return { id: `${type.toLowerCase()}_${uid()}`, type, params, operator: 'AND' };
}

function cleanList(raw, zone) {
  return (Array.isArray(raw) ? raw : [])
    .map((item) => cleanBlock(item, zone))
    .filter(Boolean);
}

function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!name) return null;
  const pair = String(raw.pair || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'BTCUSDT';
  const blocks = raw.blocks && typeof raw.blocks === 'object' ? raw.blocks : {};
  const filters = cleanList(blocks.filters, 'filters');
  const conditions = cleanList(blocks.conditions, 'conditions');
  const exitConditions = cleanList(blocks.exitConditions ?? blocks.exit, 'conditions');
  let actions = cleanList(blocks.actions, 'actions');

  if (!actions.some((b) => b.type === 'ENTER_LONG' || b.type === 'ENTER_SHORT' || b.type === 'ALERT_ONLY')) {
    actions = [{ id: `enter_long_${uid()}`, type: 'ENTER_LONG', params: {}, operator: 'AND' }, ...actions];
  }
  if (!conditions.length && !filters.length) return null;

  const timeframeRaw = String(raw.timeframe || '4h').toLowerCase();
  const timeframe = ['15m', '1h', '4h', '1d'].includes(timeframeRaw) ? timeframeRaw : '4h';

  return {
    name,
    pair,
    market: raw.market === 'futures' ? 'futures' : 'spot',
    timeframe,
    summary: String(raw.summary || '').slice(0, 240),
    entry: String(raw.entry || '').slice(0, 240),
    exit: String(raw.exit || '').slice(0, 240),
    risk: String(raw.risk || '1% of account per trade').slice(0, 120),
    protection: String(raw.protection || '').slice(0, 160),
    canvas: {
      filters,
      ifBlocks: [{ id: `if_${uid()}`, type: 'if', conditions, actions }],
      exitConditions,
    },
  };
}

// Cheap, tolerant JSON extraction — providers sometimes wrap the object in
// prose or fences even when told not to.
function parseAssistantJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* fall through to prose */ }
  }
  return null;
}

// ── Tiny markdown renderer (paragraphs, bullets, **bold**, `code`) ────
function renderInline(text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    return <span key={i}>{part}</span>;
  });
}

function MessageText({ text }) {
  const lines = String(text || '').split('\n');
  const nodes = [];
  let bullets = [];
  const flush = () => {
    if (!bullets.length) return;
    nodes.push(<ul key={`ul-${nodes.length}`}>{bullets.map((b, i) => <li key={i}>{renderInline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^[-*•]\s+/.test(trimmed)) {
      bullets.push(trimmed.replace(/^[-*•]\s+/, ''));
      continue;
    }
    flush();
    if (!trimmed) continue;
    nodes.push(<p key={`p-${nodes.length}`}>{renderInline(trimmed.replace(/^#+\s*/, ''))}</p>);
  }
  flush();
  return nodes.length ? nodes : <p />;
}

function greeting() {
  return {
    id: `m_${uid()}`,
    role: 'assistant',
    text: "Hi! Tell me what you want your strategy to do. You can describe the market, indicators, entry and exit rules, or how much risk you're comfortable with.",
    suggestions: DEFAULT_SUGGESTIONS,
    proposal: null,
  };
}

// ── Proposal card (design anatomy) ───────────────────────────────────
function ProposalCard({ proposal, busy, onBuild, onAdjust }) {
  return (
    <>
      <div className="proposal-card">
        <div className="proposal-head">
          <div>
            <span className="proposal-label">PROPOSED STRATEGY · REVIEW REQUIRED</span>
            <h3>{proposal.name}</h3>
          </div>
          <span className="proposal-tag"><i className="fa-solid fa-flask" /> Paper first</span>
        </div>
        <div className="proposal-grid">
          <div><small>Market</small><strong>{proposal.pair.replace('USDT', ' / USDT')} · {proposal.market === 'futures' ? 'Futures' : 'Spot'}</strong></div>
          <div><small>Timeframe</small><strong>{proposal.timeframe} candles</strong></div>
          <div><small>Entry</small><strong>{proposal.entry || 'See builder rules'}</strong></div>
          <div><small>Exit</small><strong>{proposal.exit || 'Take profit / protective stop'}</strong></div>
          <div><small>Position size</small><strong>{proposal.risk}</strong></div>
          <div><small>Protection</small><strong>{proposal.protection || 'Stop loss on every entry'}</strong></div>
        </div>
        <div className="proposal-foot">
          <i className="fa-solid fa-circle-info" />
          This is a rule proposal, not a return forecast. Confirm the logic and test it before using real funds.
        </div>
      </div>
      <div className="proposal-actions">
        <button className="btn btn-primary btn-sm" onClick={onBuild} disabled={busy} type="button">
          <i className="fa-solid fa-check" /> {busy ? 'Creating…' : 'Yes, build this'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={onAdjust} disabled={busy} type="button">
          <i className="fa-solid fa-pen" /> No, let me adjust it
        </button>
      </div>
    </>
  );
}

export default function StrategyAI() {
  const navigate = useNavigate();

  const [messages, setMessages] = useState([greeting()]);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [buildingId, setBuildingId] = useState(null);
  const [providers, setProviders] = useState([]);
  const [providerId, setProviderId] = useState('');
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [strategies, setStrategies] = useState([]);
  const [editing, setEditing] = useState(null);

  const messagesRef = useRef(null);
  const promptRef = useRef(null);
  const newChatRef = useRef(null);

  const activeProvider = useMemo(
    () => providers.find((p) => p._id === providerId) || providers.find((p) => p.isDefault) || providers[0] || null,
    [providers, providerId],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const j = await api.get('/api/ai/providers');
        if (cancelled || !j?.ok) return;
        setProviders(j.providers || []);
        const def = (j.providers || []).find((p) => p.isDefault) || (j.providers || [])[0];
        if (def) setProviderId(def._id);
      } catch { /* banner explains the missing connection */ }
      if (!cancelled) setProvidersLoaded(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const loadStrategies = useCallback(async () => {
    try {
      const j = await api.get('/api/strategy');
      if (j?.ok) setStrategies(j.strategies || []);
    } catch { /* the copilot still works without the library */ }
  }, []);

  useEffect(() => { loadStrategies(); }, [loadStrategies]);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  function goConnect() {
    try { sessionStorage.setItem('settings_tab', 'ai-provider'); } catch { /* ignore */ }
    navigate('/settings');
  }

  function newConversation() {
    setMessages([greeting()]);
    setEditing(null);
    setPrompt('');
    promptRef.current?.focus();
  }

  function startEditing(strategy) {
    setEditing(strategy);
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: `Editing **${strategy.name}**. Tell me what you want to change — an entry condition, timeframe, position size, or protection rule. I'll describe the proposed changes for your review.`,
      suggestions: ['Lower risk to 0.5% per trade', 'Use a 1H timeframe', 'Make the stop tighter'],
      proposal: null,
    }]);
    promptRef.current?.focus();
  }

  function clearEditing() {
    setEditing(null);
  }

  function requestEditPick() {
    if (!strategies.length) {
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: 'You have no saved strategies yet. Describe a new idea below and I will draft the first one.',
        suggestions: DEFAULT_SUGGESTIONS,
        proposal: null,
      }]);
      return;
    }
    newChatRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: 'Pick a strategy from **Your strategies** on the left to edit it, or describe a brand-new idea below.',
      suggestions: [],
      proposal: null,
    }]);
  }

  async function send(textOverride) {
    const text = (textOverride ?? prompt).trim();
    if (!text || sending) return;
    if (!activeProvider) { goConnect(); return; }

    const userMessage = { id: `m_${uid()}`, role: 'user', text, suggestions: [], proposal: null };
    const history = [...messages, userMessage];
    setMessages(history);
    setPrompt('');
    setSending(true);

    const transcript = history
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.error))
      .map((m) => ({ role: m.role, content: m.text || '' }))
      .filter((m) => m.content.trim());

    let system = SYSTEM_PROMPT;
    if (editing) {
      system += `\n\nCURRENT STRATEGY BEING EDITED\n${JSON.stringify({
        name: editing.name,
        coins: editing.coins || [],
        timeframe: editing.timeframe,
        blocks: editing.blocks,
      })}\nReturn a complete replacement proposal that keeps everything the user did not ask to change.`;
    }

    try {
      const j = await api.post('/api/ai/chat', {
        messages: transcript,
        providerId: activeProvider._id,
        system,
        temperature: 0.4,
      });
      const parsed = parseAssistantJson(j.reply);
      const proposal = normalizeProposal(parsed?.proposal);
      const replyText = parsed
        ? (String(parsed.reply || '').trim() || 'Here is the draft. Review the rules before saving it.')
        : (String(j.reply || '').trim() || 'I could not phrase that. Ask me again another way.');
      const suggestions = Array.isArray(parsed?.suggestions)
        ? parsed.suggestions.filter((s) => typeof s === 'string' && s.trim()).slice(0, 3)
        : [];
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: replyText,
        suggestions,
        proposal,
      }]);
    } catch (e) {
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: 'The request did not go through.',
        suggestions: [],
        proposal: null,
        error: e.message || 'Unknown error',
      }]);
    } finally {
      setSending(false);
    }
  }

  async function build(messageId, proposal) {
    setBuildingId(messageId);
    try {
      const payload = {
        name: proposal.name,
        blocks: proposal.canvas,
        coins: [proposal.pair],
        timeframe: proposal.timeframe,
        scanInterval: editing?.scanInterval || 30,
        maxTradesPerDay: editing?.maxTradesPerDay || 3,
        dailyDrawdownLimit: editing?.dailyDrawdownLimit || 50,
        exchange: editing?.exchange || 'bybit',
      };
      let strategyId = editing?._id;
      if (strategyId) {
        const j = await api.put(`/api/strategy/${strategyId}`, payload);
        if (!j?.ok) throw new Error(j?.error || 'Could not update the strategy');
      } else {
        const j = await api.post('/api/strategy', payload);
        if (!j?.ok || !j.strategy?._id) throw new Error(j?.error || 'Could not create the strategy');
        strategyId = j.strategy._id;
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, built: { strategyId, name: proposal.name } } : m)));
      setEditing(null);
      loadStrategies();
    } catch (e) {
      setMessages((prev) => [...prev, {
        id: `m_${uid()}`,
        role: 'assistant',
        text: 'I could not save that strategy.',
        suggestions: [],
        proposal: null,
        error: e.message || 'Unknown error',
      }]);
    } finally {
      setBuildingId(null);
    }
  }

  function adjust() {
    setMessages((prev) => [...prev, {
      id: `m_${uid()}`,
      role: 'assistant',
      text: 'Absolutely. What should I change? You can specify the coin, timeframe, entry indicator, profit target, stop loss, or risk per trade.',
      suggestions: ['Lower risk to 0.5% per trade', 'Use a 1H timeframe', 'Change the entry to a MACD cross'],
      proposal: null,
    }]);
    promptRef.current?.focus();
  }

  function onComposerKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }

  const providerLabel = activeProvider ? `${activeProvider.label} · ${activeProvider.model}` : '';

  return (
    <div className="page-shell page-shell-wide ai-page">
      <div className="ai-page-heading">
        <div>
          <span className="eyebrow"><i className="fa-solid fa-wand-magic-sparkles" /> STRATEGY STUDIO</span>
          <h1>Build with AI</h1>
          <p>Describe what you want to trade. Shape the rules together, then review before creating a draft.</p>
        </div>
        <button className="btn btn-secondary btn-sm" type="button" onClick={requestEditPick}>
          <i className="fa-solid fa-pen-to-square" /> Edit a strategy
        </button>
      </div>

      <div className="ai-workspace">
        {/* ── Left: saved strategies ── */}
        <aside className="ai-history">
          <button className="ai-new-chat" type="button" onClick={newConversation} ref={newChatRef}>
            <i className="fa-solid fa-plus" /> New conversation
          </button>
          <div className="ai-history-label">YOUR STRATEGIES</div>
          <div className="ai-history-list">
            {strategies.length === 0 ? (
              <p className="ai-history-empty">No saved strategies yet. Your first AI draft will show up here.</p>
            ) : strategies.slice(0, 12).map((s) => (
              <button
                key={s._id}
                type="button"
                className={`ai-history-item${editing?._id === s._id ? ' selected' : ''}`}
                onClick={() => startEditing(s)}
              >
                <i className={`fa-solid ${s.isActive ? 'fa-chart-line' : 'fa-wave-square'}`} />
                <span>
                  <strong>{s.name || 'Untitled strategy'}</strong>
                  <small>{s.isActive ? 'Running' : 'Draft'} · {(s.coins && s.coins[0]) || 'No pair'}</small>
                </span>
                <i className="fa-solid fa-chevron-right" />
              </button>
            ))}
          </div>
          <div className="ai-safety-note">
            <i className="fa-solid fa-shield-halved" />
            <span>
              <strong>You stay in control</strong>
              <small>AI suggestions are drafts. Review every rule and test in paper mode before live use.</small>
            </span>
          </div>
        </aside>

        {/* ── Right: the conversation ── */}
        <section className="ai-chat-panel" aria-label="Strategy AI conversation">
          <div className="ai-chat-top">
            <div className="ai-agent-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
            <div>
              <strong>Scanr Strategy Copilot</strong>
              <small>
                {activeProvider
                  ? <><i /> Connected to {activeProvider.label}</>
                  : <><i /> No AI provider connected</>}
              </small>
            </div>
            <div className="ai-chat-top-actions">
              {providers.length > 1 ? (
                <select
                  className="ai-provider-select"
                  value={activeProvider?._id || ''}
                  onChange={(e) => setProviderId(e.target.value)}
                  title="AI provider used for this conversation"
                >
                  {providers.map((p) => <option key={p._id} value={p._id}>{p.label}</option>)}
                </select>
              ) : activeProvider ? (
                <span className="ai-provider-pill" title={`${activeProvider.label} · ${activeProvider.baseUrl}`}>
                  <i className="fa-solid fa-bolt" /> {activeProvider.model}
                </span>
              ) : null}
              <button className="icon-btn" type="button" aria-label="Start a new conversation" onClick={newConversation}>
                <i className="fa-solid fa-ellipsis" />
              </button>
            </div>
          </div>

          {providersLoaded && !activeProvider && (
            <div className="ai-banner">
              <i className="fa-solid fa-plug-circle-exclamation" />
              <span>
                <strong>No AI model connected.</strong> Add any provider's API key, base URL and model in
                Settings → Integrations, then come back to start chatting.
              </span>
              <button type="button" onClick={goConnect}>Connect</button>
            </div>
          )}

          <div className="ai-messages" id="aiMessages" aria-live="polite" ref={messagesRef}>
            <div className="chat-day-label">{editing ? `EDITING · ${editing.name.toUpperCase()}` : 'TODAY · NEW STRATEGY'}</div>

            {messages.map((message) => (
              message.role === 'user' ? (
                <article className="chat-message user-message" key={message.id}>
                  <div className="message-content">
                    <div className="message-author">You</div>
                    <MessageText text={message.text} />
                  </div>
                  <div className="message-avatar user-avatar"><i className="fa-solid fa-user" /></div>
                </article>
              ) : (
                <article className="chat-message assistant-message" key={message.id}>
                  <div className="message-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
                  <div className="message-content">
                    <div className="message-author">
                      Scanr Copilot {message.proposal && <span>Proposal · review required</span>}
                    </div>
                    <MessageText text={message.text} />
                    {message.error && <p className="ai-error-text">{message.error}</p>}

                    {message.proposal && !message.built && (
                      <ProposalCard
                        proposal={message.proposal}
                        busy={buildingId === message.id}
                        onBuild={() => build(message.id, message.proposal)}
                        onAdjust={adjust}
                      />
                    )}

                    {message.built && (
                      <div className="ai-build-ok">
                        <i className="fa-solid fa-circle-check" /> Saved <strong>{message.built.name}</strong> as a draft.
                        Review the entry, exits and sizing in the builder before running it.
                        <div className="chat-confirmation">
                          <Link className="btn btn-primary btn-sm" to={`/strategy?load=${message.built.strategyId}`}>
                            <i className="fa-solid fa-diagram-project" /> Open in Strategy Builder
                          </Link>
                          <Link className="btn btn-secondary btn-sm" to="/strategies">
                            Back to strategies
                          </Link>
                        </div>
                      </div>
                    )}

                    {!message.built && message.suggestions?.length > 0 && (
                      <div className="prompt-suggestions">
                        {message.suggestions.map((s) => (
                          <button key={s} type="button" onClick={() => send(s)} disabled={sending}>{s}</button>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              )
            ))}

            {sending && (
              <article className="chat-message assistant-message">
                <div className="message-avatar"><i className="fa-solid fa-wand-magic-sparkles" /></div>
                <div className="message-content">
                  <div className="message-author">Scanr Copilot <span>Thinking</span></div>
                  <div className="ai-typing"><span /><span /><span /></div>
                </div>
              </article>
            )}
          </div>

          <form
            className="ai-composer"
            id="aiComposer"
            onSubmit={(e) => { e.preventDefault(); send(); }}
          >
            {editing && (
              <div className="composer-context" id="composerContext">
                <i className="fa-solid fa-pen-to-square" />
                <span>Editing: <strong id="editingStrategyName">{editing.name}</strong></span>
                <button type="button" id="clearEdit" aria-label="Clear strategy context" onClick={clearEditing}>×</button>
              </div>
            )}
            <textarea
              id="aiPrompt"
              ref={promptRef}
              rows={2}
              placeholder={
                activeProvider
                  ? 'Describe your strategy idea or what you want to change…'
                  : 'Connect an AI provider to start…'
              }
              aria-label="Describe a strategy"
              value={prompt}
              disabled={!activeProvider}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={onComposerKeyDown}
            />
            <div className="composer-bottom">
              <span>
                <i className="fa-solid fa-shield-halved" /> AI suggestions are drafts · paper test before live trading
              </span>
              <button className="btn btn-primary btn-sm" type="submit" disabled={sending || !prompt.trim() || !activeProvider}>
                Send <i className="fa-solid fa-arrow-up" />
              </button>
            </div>
          </form>
          <div className="ai-usage-note">
            The copilot can make mistakes. Verify all conditions, order sizing, and risk settings.
            {' '}
            {providerLabel && <span title={providerLabel}>· {providerLabel}</span>}
          </div>
        </section>
      </div>
    </div>
  );
}
