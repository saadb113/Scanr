'use strict';

// ══════════════════════════════════════════════════════════════
//  Generic AI provider client
//  Works with any OpenAI-compatible chat API (OpenAI, OpenRouter,
//  Groq, DeepSeek, Moonshot, Zhipu/GLM, Mistral, Together, Ollama,
//  LM Studio, …) and with Anthropic's Messages API.
// ══════════════════════════════════════════════════════════════

const { validateOutboundUrl } = require('./utils/security');
const { safeFetch } = require('./utils/safeFetch');
const REQUEST_TIMEOUT_MS = 90000;
const VERSION_SEGMENT = /\/v\d+[a-z0-9]*$/i;

function allowLocalAiHosts() {
    return process.env.NODE_ENV !== 'production' || process.env.ALLOW_LOCAL_AI_URLS === 'true';
}
async function assertSafeProviderUrl(provider) {
    const check = await validateOutboundUrl(provider?.baseUrl, { allowLocalhost: allowLocalAiHosts() });
    if (!check.ok) throw new Error(check.error);
}

function trimBase(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

// Work out the concrete endpoint from a base URL the user typed. Accepts
// either a bare host, a `.../v1` root, or a full endpoint.
function chatEndpoint(provider) {
    const base = trimBase(provider.baseUrl);
    if (!base) throw new Error('This provider has no base URL.');
    if (provider.apiStyle === 'anthropic') {
        if (/\/messages$/i.test(base)) return base;
        if (VERSION_SEGMENT.test(base)) return `${base}/messages`;
        return `${base}/v1/messages`;
    }
    if (/\/chat\/completions$/i.test(base)) return base;
    if (VERSION_SEGMENT.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
}

function modelsEndpoint(provider) {
    const base = trimBase(provider.baseUrl);
    if (!base) throw new Error('This provider has no base URL.');
    if (/\/models$/i.test(base)) return base;
    if (VERSION_SEGMENT.test(base)) return `${base}/models`;
    return `${base}/v1/models`;
}

function authHeaders(provider) {
    // Provider API keys are encrypted at rest (SYS-01); open handles legacy plaintext too.
    const key = String(require('./utils/secretBox').open(provider.apiKey || '', require('./utils/credentials').aadFor(provider.userId, 'ai-provider', 'apiKey'))).trim();
    if (provider.apiStyle === 'anthropic') {
        return {
            'Content-Type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
        };
    }
    return {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
    };
}

async function requestJson(url, options) {
    let res;
    try {
        // SYS-10: redirect-safe, IP-pinned fetch with timeout/size caps. Every hop is re-validated.
        res = await safeFetch(url, options, { timeoutMs: REQUEST_TIMEOUT_MS, allowLocalhost: allowLocalAiHosts(), maxRedirects: 5, maxBytes: 2 * 1024 * 1024 });
    } catch (e) {
        if (e.name === 'AbortError') throw new Error('The AI provider took too long to respond. Try again.');
        if (e.code === 'SSRF_BLOCKED') throw new Error(`Blocked AI provider URL: ${e.message}`);
        throw new Error(`Could not reach the AI provider (${e.message}).`);
    }

    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }

    if (!res.ok) {
        const detail = data?.error?.message || data?.message || data?.error || text?.slice(0, 300) || `HTTP ${res.status}`;
        const code = String(data?.error?.code ?? data?.code ?? '');
        // Zhipu/GLM uses HTTP 429 for an exhausted balance (code 1113), which
        // looks identical to a rate limit. Quote something actionable instead.
        if (code === '1113' || /余额不足|insufficient\s+(balance|quota|credit)|no\s+available\s+resource/i.test(String(detail))) {
            throw new Error('This provider account has no balance or resource pack left. Top it up in the provider dashboard, or pick a free model.');
        }
        if (res.status === 401 || res.status === 403) {
            throw new Error(`The provider rejected the API key (${detail}).`);
        }
        if (res.status === 429) {
            throw new Error('The provider rate-limited this request. Wait a moment and try again.');
        }
        if (res.status === 404) {
            throw new Error(`The provider could not find that model or endpoint (${detail}).`);
        }
        throw new Error(`Provider error ${res.status}: ${detail}`);
    }
    return data;
}

function extractOpenAIText(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
    }
    return '';
}

function extractAnthropicText(data) {
    const blocks = data?.content;
    if (Array.isArray(blocks)) {
        return blocks.filter((b) => b?.type === 'text' || typeof b?.text === 'string').map((b) => b.text).join('\n');
    }
    return typeof data?.content === 'string' ? data.content : '';
}

// Send a chat-style conversation. `messages` is [{ role: 'user'|'assistant', content }].
async function chatCompletion(provider, messages, opts = {}) {
    if (!provider) throw new Error('No AI provider connected. Add one in Settings → Integrations.');
    if (!provider.model) throw new Error('This provider has no model selected.');
    // No key requirement: local servers (Ollama, LM Studio, llama.cpp) are
    // usually keyless. Remote providers that need one answer with their own
    // 401, which requestJson turns into a readable message.

    const safeMessages = (Array.isArray(messages) ? messages : [])
        .filter((m) => m && typeof m.content === 'string' && m.content.trim() && (m.role === 'user' || m.role === 'assistant'))
        .map((m) => ({ role: m.role, content: m.content }));
    if (!safeMessages.length) throw new Error('There is nothing to send.');

    await assertSafeProviderUrl(provider);
    const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : (provider.temperature ?? 0.4);
    const maxTokens = Number.isFinite(Number(opts.maxTokens)) ? Number(opts.maxTokens) : (provider.maxTokens || 1024);
    const url = chatEndpoint(provider);

    if (provider.apiStyle === 'anthropic') {
        // Anthropic takes the system prompt separately from the message list.
        const system = String(opts.system || '').trim();
        const data = await requestJson(url, {
            method: 'POST',
            headers: authHeaders(provider),
            body: JSON.stringify({
                model: provider.model,
                max_tokens: maxTokens,
                temperature,
                ...(system ? { system } : {}),
                messages: safeMessages,
            }),
        });
        return { text: extractAnthropicText(data), usage: data?.usage || null, model: data?.model || provider.model };
    }

    const payload = {
        model: provider.model,
        messages: [
            ...(opts.system ? [{ role: 'system', content: String(opts.system) }] : []),
            ...safeMessages,
        ],
        temperature,
        max_tokens: maxTokens,
    };
    const data = await requestJson(url, {
        method: 'POST',
        headers: authHeaders(provider),
        body: JSON.stringify(payload),
    });
    const text = extractOpenAIText(data);
    const reasoning = String(data?.choices?.[0]?.message?.reasoning_content || '');
    if (!text && !reasoning) throw new Error('The provider returned an empty response.');
    return { text, reasoning, usage: data?.usage || null, model: data?.model || provider.model };
}

// Ask the provider which models it exposes. Not every provider implements this,
// so callers must fall back to a free-text model field when it fails.
async function listModels(provider) {
    await assertSafeProviderUrl(provider);
    const data = await requestJson(modelsEndpoint(provider), {
        method: 'GET',
        headers: authHeaders(provider),
    });
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const ids = rows
        .map((m) => (typeof m === 'string' ? m : m?.id || m?.name))
        .filter(Boolean);
    return [...new Set(ids)].sort((a, b) => String(a).localeCompare(String(b)));
}

async function testProvider(provider) {
    const started = Date.now();
    const out = await chatCompletion(provider, [{ role: 'user', content: 'Reply with exactly: ok' }], {
        temperature: 0,
        maxTokens: 256,
    });
    return {
        ok: true,
        message: `Connected to ${provider.model}`,
        reply: String(out.text || out.reasoning || '').trim().slice(0, 120),
        latencyMs: Date.now() - started,
    };
}

// AI-04: a stored API key is bound to its saved origin. Test/models/save
// overrides that point at a different origin must carry an explicit key —
// blank means "use stored" ONLY for the configured origin, never a new host.
function originOf(url) {
    try { return new URL(String(url || '').trim()).origin; } catch { return ''; }
}

function resolveProviderConfig(doc, overrides = {}) {
    const explicitKey = typeof overrides.apiKey === 'string' && overrides.apiKey.trim()
        && !require('./utils/secretBox').isMaskedValue(overrides.apiKey)
        ? overrides.apiKey.trim() : null;
    const nextBaseUrl = overrides.baseUrl ? String(overrides.baseUrl).trim() : doc?.baseUrl;
    if (doc && nextBaseUrl && originOf(nextBaseUrl) !== originOf(doc.baseUrl) && !explicitKey) {
        return {
            error: 'Base URL origin changed — enter the API key for the new provider explicitly. '
                + 'The stored key is only ever sent to its configured origin.',
        };
    }
    const cfg = { ...(doc || {}) };
    if (overrides.baseUrl) cfg.baseUrl = overrides.baseUrl;
    if (overrides.model) cfg.model = overrides.model;
    if (overrides.apiStyle) cfg.apiStyle = overrides.apiStyle;
    if (explicitKey) cfg.apiKey = explicitKey;
    else if (!doc) cfg.apiKey = overrides.apiKey || '';
    return { cfg };
}

module.exports = { chatCompletion, listModels, testProvider, chatEndpoint, originOf, resolveProviderConfig };
