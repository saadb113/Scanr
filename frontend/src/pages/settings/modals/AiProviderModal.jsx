import { useEffect, useState } from 'react';
import { api } from '../../../api/client';
import PasswordField from '../PasswordField';

// ─────────────────────────────────────────────────────────────────────
//  AI provider connection — works with ANY OpenAI-compatible endpoint
//  (OpenAI, OpenRouter, Groq, DeepSeek, Moonshot, GLM, Mistral, Together,
//  Ollama, LM Studio, …) plus Anthropic's Messages API.
// ─────────────────────────────────────────────────────────────────────

const PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiStyle: 'openai' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', apiStyle: 'openai' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', apiStyle: 'openai' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiStyle: 'openai' },
  { id: 'moonshot', label: 'Moonshot · Kimi', baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k2-0905-preview', apiStyle: 'openai' },
  { id: 'zhipu', label: 'GLM · Zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', apiStyle: 'openai' },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', apiStyle: 'openai' },
  { id: 'together', label: 'Together', baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', apiStyle: 'openai' },
  { id: 'anthropic', label: 'Anthropic · Claude', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514', apiStyle: 'anthropic' },
  { id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1', apiStyle: 'openai' },
];

function blankForm() {
  return {
    label: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    apiStyle: 'openai',
    temperature: '0.4',
    maxTokens: '1024',
    isDefault: false,
  };
}

export default function AiProviderModal({ open, onClose, onSaved, provider }) {
  const [form, setForm] = useState(blankForm);
  const [models, setModels] = useState([]);
  const [modalNote, setModalNote] = useState(null); // { ok, text }
  const [busy, setBusy] = useState(null); // 'save' | 'test' | 'models'
  const editing = Boolean(provider?._id);
  // AI-04: stored key is bound to its saved origin; warn before test/save
  // when the origin changed and no explicit key was entered.
  const originOf = (u) => { try { return new URL(String(u || '').trim()).origin; } catch { return ''; } };
  const originChanged = editing && form.baseUrl.trim() && originOf(form.baseUrl) !== originOf(provider?.baseUrl);
  const keyRequiredForNewOrigin = originChanged && !form.apiKey.trim();

  useEffect(() => {
    if (!open) return;
    setModels([]);
    setModalNote(null);
    setBusy(null);
    if (provider) {
      setForm({
        label: provider.label || '',
        baseUrl: provider.baseUrl || '',
        apiKey: '',
        model: provider.model || '',
        apiStyle: provider.apiStyle || 'openai',
        temperature: String(provider.temperature ?? 0.4),
        maxTokens: String(provider.maxTokens ?? 1024),
        isDefault: !!provider.isDefault,
      });
    } else {
      setForm(blankForm());
    }
  }, [open, provider]);

  function set(patch) { setForm((f) => ({ ...f, ...patch })); setModalNote(null); }

  function applyPreset(preset) {
    set({
      label: form.label || preset.label,
      baseUrl: preset.baseUrl,
      model: preset.model,
      apiStyle: preset.apiStyle,
    });
  }

  async function loadModels() {
    setBusy('models');
    setModalNote(null);
    try {
      const j = await api.post('/api/ai/providers/models', {
        providerId: editing ? provider._id : undefined,
        baseUrl: form.baseUrl.trim() || undefined,
        apiKey: form.apiKey.trim() || undefined,
        apiStyle: form.apiStyle,
      });
      if (!j.ok) throw new Error(j.error || 'Could not list models');
      setModels(j.models || []);
      if (!j.models?.length) setModalNote({ ok: false, text: 'This provider returned no models — type the model name manually.' });
      else setModalNote({ ok: true, text: `${j.models.length} models available.` });
    } catch (e) {
      setModalNote({ ok: false, text: `${e.message}. Type the model name manually.` });
    } finally { setBusy(null); }
  }

  async function testConnection() {
    setBusy('test');
    setModalNote({ ok: null, text: 'Testing…' });
    try {
      const j = await api.post('/api/ai/providers/test', {
        _id: editing ? provider._id : undefined,
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || undefined,
        model: form.model.trim(),
        apiStyle: form.apiStyle,
      });
      setModalNote(j.ok
        ? { ok: true, text: `✓ ${j.message}${j.latencyMs ? ` · ${j.latencyMs}ms` : ''}` }
        : { ok: false, text: `✗ ${j.error || 'Connection failed'}` });
    } catch (e) {
      setModalNote({ ok: false, text: `✗ ${e.message}` });
    } finally { setBusy(null); }
  }

  async function save() {
    setBusy('save');
    setModalNote(null);
    try {
      const j = await api.post('/api/ai/providers', {
        _id: editing ? provider._id : undefined,
        label: form.label.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim(),
        model: form.model.trim(),
        apiStyle: form.apiStyle,
        temperature: parseFloat(form.temperature),
        maxTokens: parseInt(form.maxTokens, 10),
        isDefault: form.isDefault,
      });
      if (!j.ok) throw new Error(j.error || 'Save failed');
      onSaved?.();
      onClose();
    } catch (e) {
      setModalNote({ ok: false, text: e.message });
    } finally { setBusy(null); }
  }

  if (!open) return null;

  return (
    <div className="int-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="int-modal" role="dialog" aria-modal="true" aria-label={editing ? 'Edit AI provider' : 'Connect AI provider'} style={{ maxWidth: 620 }}>
        <div className="int-modal-hdr">
          <div className="int-modal-title">{editing ? '✏️ Edit AI provider' : '🤖 Connect AI provider'}</div>
          <button type="button" className="int-modal-close" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="int-modal-body">
          <div style={{ fontSize: 12, color: '#94a0b4', marginBottom: '0.9rem', lineHeight: 1.6 }}>
            Add any provider that speaks the OpenAI chat-completions API (or Anthropic's Messages API).
            The default connection powers <strong style={{ color: '#9aa3b5' }}>Build with AI</strong> and the
            scanner's AI scoring.
          </div>

          <div className="disc-section">Quick start</div>
          <div className="aip-presets">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`aip-preset${form.baseUrl === p.baseUrl ? ' active' : ''}`}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="disc-section" style={{ marginTop: '1rem' }}>Connection</div>

          <div className="s-row">
            <label htmlFor="aip-label">Display name</label>
            <input
              id="aip-label"
              type="text" className="s-input-full" placeholder="e.g. My GPT-4o mini"
              value={form.label} onChange={(e) => set({ label: e.target.value })}
            />
          </div>

          <div className="s-row">
            <label htmlFor="aip-style">API style</label>
            <select id="aip-style" className="s-input-full" value={form.apiStyle} onChange={(e) => set({ apiStyle: e.target.value })}>
              <option value="openai">OpenAI-compatible (/chat/completions)</option>
              <option value="anthropic">Anthropic (/messages)</option>
            </select>
          </div>

          <div className="s-row">
            <label htmlFor="aip-base-url">Base URL</label>
            <input
              id="aip-base-url"
              type="text" className="s-input-full" placeholder="https://api.openai.com/v1"
              value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })}
              spellCheck={false} autoComplete="off"
            />
            <div className="aip-hint">Use the API root — <code>/v1</code> is added automatically when missing.</div>
            {keyRequiredForNewOrigin && (
              <div className="aip-hint" style={{ color: 'var(--warn-500, #f59e0b)' }}>
                Origin changed — enter the API key for the new provider. Your stored key is only ever sent to its configured origin and will not be reused here.
              </div>
            )}
          </div>

          <div className="s-row">
            <label htmlFor="aip-key">API key</label>
            <PasswordField
              id="aip-key"
              ariaLabel="API key"
              value={form.apiKey}
              onChange={(v) => set({ apiKey: v })}
              placeholder={editing && provider?.hasKey ? `${provider.apiKeyMasked} — leave blank to keep` : 'sk-…'}
            />
            {editing && provider?.hasKey && (
              <div className="aip-hint">A key is already saved. Leave this blank to keep it.</div>
            )}
          </div>

          <div className="s-row">
            <label htmlFor="aip-model">Model</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id="aip-model"
                type="text" className="s-input-full" placeholder="gpt-4o-mini"
                list="ai-model-options"
                value={form.model} onChange={(e) => set({ model: e.target.value })}
                spellCheck={false} autoComplete="off"
              />
              <datalist id="ai-model-options">
                {models.map((m) => <option key={m} value={m} />)}
              </datalist>
              <button
                type="button" className="aip-btn" disabled={busy === 'models' || !form.baseUrl.trim()}
                onClick={loadModels}
                title="Ask the provider which models it offers"
              >
                {busy === 'models' ? '…' : 'Load'}
              </button>
            </div>
            {models.length > 0 && (
              <select
                className="s-input-full" style={{ marginTop: 6 }} value={form.model}
                onChange={(e) => set({ model: e.target.value })}
              >
                <option value="">— pick from {models.length} models —</option>
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
            <div className="s-row">
              <label htmlFor="aip-temperature">Temperature</label>
              <input
                id="aip-temperature"
                type="number" className="s-input-full" min="0" max="2" step="0.1"
                value={form.temperature} onChange={(e) => set({ temperature: e.target.value })}
              />
            </div>
            <div className="s-row">
              <label htmlFor="aip-max-tokens">Max tokens</label>
              <input
                id="aip-max-tokens"
                type="number" className="s-input-full" min="16" max="32000" step="16"
                value={form.maxTokens} onChange={(e) => set({ maxTokens: e.target.value })}
              />
            </div>
          </div>

          <label className="aip-default-row">
            <input type="checkbox" checked={form.isDefault} onChange={(e) => set({ isDefault: e.target.checked })} />
            <span>
              <strong>Use as default</strong>
              <small>Build with AI and scanner AI analysis use this connection.</small>
            </span>
          </label>

          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1.1rem' }}>
            <button
              onClick={save} disabled={busy === 'save'}
              style={{ flex: 1, background: '#2b7fff', color: '#ffffff', border: 'none', borderRadius: 8, padding: '0.55rem', fontWeight: 700, fontSize: 14, cursor: busy === 'save' ? 'wait' : 'pointer', fontFamily: 'inherit' }}
            >
              {busy === 'save' ? 'Saving…' : '💾 Save provider'}
            </button>
            <button
              onClick={testConnection} disabled={busy === 'test' || !form.baseUrl.trim() || !form.model.trim()}
              style={{ background: '#0e1016', color: '#9aa3b5', border: '1px solid #14171f', borderRadius: 8, padding: '0.5rem 0.9rem', fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}
            >
              {busy === 'test' ? 'Testing…' : '🔌 Test'}
            </button>
          </div>

          {modalNote && (
            <div style={{ textAlign: 'center', fontSize: 12, marginTop: '0.5rem', fontWeight: 600, padding: '0.4rem', borderRadius: 6, color: modalNote.ok === false ? '#f87171' : modalNote.ok === true ? '#4ade80' : '#9aa3b5' }}>
              {modalNote.text}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
