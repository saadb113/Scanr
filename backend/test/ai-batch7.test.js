'use strict';
// Batch 7 AI: AI-04/12/13/15/22/23.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const importFrontend = (rel) => import(pathToFileURL(path.join(root, rel)).href);

test('AI-04 stored key bound to saved origin (test/models/save)', () => {
  const { resolveProviderConfig, originOf } = require('../aiProviders');
  const doc = { baseUrl: 'https://api.openai.com/v1', apiKey: 'sealed-key', apiStyle: 'openai', model: 'gpt-4o-mini', userId: 'u1' };
  // different origin + blank key -> rejected, stored key never sent
  const evil = resolveProviderConfig(doc, { baseUrl: 'https://evil.example/v1' });
  assert.ok(evil.error && /origin/i.test(evil.error));
  assert.equal(evil.cfg, undefined);
  // same origin, path change only -> stored key reused
  const same = resolveProviderConfig(doc, { baseUrl: 'https://api.openai.com/v2' });
  assert.equal(same.cfg.apiKey, 'sealed-key');
  // different origin + explicit key -> explicit key used
  const explicit = resolveProviderConfig(doc, { baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'new-key' });
  assert.equal(explicit.cfg.apiKey, 'new-key');
  // masked placeholder is not an explicit key
  const masked = resolveProviderConfig(doc, { baseUrl: 'https://api.groq.com/openai/v1', apiKey: '••••••••1234' });
  assert.ok(masked.error);
  assert.equal(originOf('https://api.openai.com/v1'), 'https://api.openai.com');
  const server = read('backend/server.js');
  assert.match(server, /resolveProviderConfig\(doc, \{ baseUrl, model, apiStyle, apiKey \}\)/);
  assert.match(server, /resolveProviderConfig\(doc, \{ baseUrl, apiKey, apiStyle \}\)/);
  assert.match(server, /aiOriginOf\(payload\.baseUrl\) !== aiOriginOf\(doc\.baseUrl\)/, 'save origin-change guard');
  const modal = read('frontend/src/pages/settings/modals/AiProviderModal.jsx');
  assert.match(modal, /keyRequiredForNewOrigin/);
  assert.match(modal, /only ever sent to its configured origin/);
});

test('AI-12 copilot storage allowlists proposals; restore/build re-normalize', () => {
  const { cleanMessages, cleanProposal } = require('../copilot_routes')._internal;
  const crafted = {
    name: 'X', kind: 'strategy', pairs: ['BTCUSDT'], timeframe: '15m',
    canvas: { filters: [], ifBlocks: [], exitConditions: [] },
    evil: 'drop-me', __proto__: { polluted: true },
  };
  const cleaned = cleanProposal(crafted);
  assert.equal(cleaned.evil, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(cleanProposal({ name: 'X', kind: 'nope' }), null);
  assert.equal(cleanProposal({ kind: 'strategy' }), null, 'nameless proposal rejected');
  assert.equal(cleanProposal({ name: 'X', canvas: { blob: 'a'.repeat(300000) } }), null, 'oversized proposal rejected');
  const msgs = cleanMessages([{ role: 'assistant', text: 'hi', proposal: crafted, editTargetVersion: '2026-01-01', proposalCreatedAt: 123 }]);
  assert.equal(msgs[0].proposal.evil, undefined);
  assert.equal(msgs[0].editTargetVersion, '2026-01-01');
  const ai = read('frontend/src/pages/StrategyAI.jsx');
  assert.match(ai, /renormalizeRestored\(chat\.messages\)/);
  assert.match(ai, /re-normalize at build time/);
  // server save validation remains authority (STRAT-04/14)
  const routes = read('backend/strategy_routes.js');
  assert.match(routes, /blockRegistry\.validateBlocks\(blocks, \{ cls \}\)/);
  assert.match(routes, /blockRegistry\.validateBlocks\(update\.blocks/);
});

test('AI-13 per-type caps + truthful protection summary', async () => {
  const u = await importFrontend('frontend/src/utils/aiProposalRisk.js');
  assert.equal(u.capEntryParams({ sizeType: 'pct_capital', sizeValue: 10000000 }).params.sizeValue, 100);
  assert.ok(u.capEntryParams({ sizeType: 'pct_capital', sizeValue: 10000000 }).warnings.length);
  assert.equal(u.capEntryParams({ sizeType: 'risk_pct', sizeValue: 10000 }).params.sizeValue, 10);
  assert.equal(u.capEntryParams({ sizeType: 'fixed_usdt', sizeValue: 10000000 }).params.sizeValue, 1000000);
  assert.equal(u.capEntryParams({ sizeType: 'pct_capital', sizeValue: 2, leverage: 500 }).params.leverage, 125);
  assert.equal(u.entryProtectionLabel({ stopMode: 'pnl', slPnl: 0, tpPnl: 100 }), 'No stop loss · $100 target');
  assert.equal(u.entryProtectionLabel({ stopMode: 'pnl', slPnl: 50, tpPnl: 0 }), '$50 stop · No target');
  assert.equal(u.entrySizeLabel({ sizeType: 'risk_pct', sizeValue: 1 }), '1% of equity risked');
  const ai = read('frontend/src/pages/StrategyAI.jsx');
  assert.ok(!ai.includes("|| 'Stop loss on every entry'"), 'summary never claims a stop that does not exist');
  assert.match(ai, /capEntryParams\(block\.params\)/);
  // server mirror caps
  const registry = require('../utils/blockRegistry');
  const blocks = (params) => ({
    filters: [], exitConditions: [],
    ifBlocks: [{ type: 'if', timeframe: '15m', conditions: [{ type: 'RSI', params: { period: 14, operator: 'below', value: 30 } }],
      actions: [{ type: 'ENTER_POSITION', params }], children: [] }],
  });
  const base = { direction: 'long', leverage: 1, stopMode: 'pnl', slPnl: 50, tpPnl: 100 };
  assert.ok(registry.validateBlocks(blocks({ ...base, sizeType: 'fixed_usdt', sizeValue: 2000000 }), { cls: 'crypto' }).errors
    .some((e) => /fixed margin cap/.test(e.message)));
  assert.ok(registry.validateBlocks(blocks({ ...base, sizeType: 'pct_capital', sizeValue: 2, leverage: 500 }), { cls: 'crypto' }).errors
    .some((e) => /leverage cannot exceed 125/.test(e.message)));
});

test('AI-15 stale proposal conflict + active-bot confirmation', () => {
  const ai = read('frontend/src/pages/StrategyAI.jsx');
  assert.match(ai, /editTargetVersion: target\?\.item\?\.updatedAt/);
  assert.match(ai, /changedSinceDraft/);
  assert.match(ai, /Overwrite a running bot\?/);
  assert.match(ai, /Build an old proposal\?/);
  assert.match(ai, /build\(message\.id, message\.proposal, message\.editTargetId, message\.editTargetVersion, message\.proposalCreatedAt\)/);
});

test('AI-22 AI levels validated: inverted/negative/object rejected, RR recomputed', async () => {
  const u = await importFrontend('frontend/src/utils/aiTradeLevels.js');
  const good = u.validateAiLevels({ direction: 'long', entry: 100, sl: 95, tp: 115, rr: '1:99', confidence: 'banana', reasoning: { x: 1 } });
  assert.equal(good.ok, true);
  assert.equal(good.value.direction, 'LONG');
  assert.equal(good.value.rr, '1:3.00', 'RR recomputed, model arithmetic ignored');
  assert.equal(good.value.confidence, 'LOW');
  assert.equal(good.value.reasoning, '', 'object reasoning cannot crash render');
  assert.equal(u.validateAiLevels({ direction: 'LONG', entry: 100, sl: 105, tp: 115 }).ok, false, 'inverted SL');
  assert.equal(u.validateAiLevels({ direction: 'SHORT', entry: 100, sl: 95, tp: 90 }).ok, false, 'inverted short');
  assert.equal(u.validateAiLevels({ direction: 'LONG', entry: -1, sl: 95, tp: 115 }).ok, false);
  assert.equal(u.validateAiLevels({ direction: 'LONG', entry: { v: 100 }, sl: 95, tp: 115 }).ok, false);
  assert.equal(u.validateAiLevels({ direction: 'sideways', entry: 100, sl: 95, tp: 115 }).ok, false);
  assert.equal(u.validateAiLevels(null).ok, false);
  const neutral = u.validateAiLevels({ direction: 'NEUTRAL', entry: 'x' });
  assert.equal(neutral.ok, true);
  assert.equal(neutral.value.entry, null);
  const warned = u.validateAiLevels({ direction: 'LONG', entry: 100, sl: 95, tp: 115 }, { currentPrice: 94 });
  assert.ok(warned.value.warnings.some((w) => /stop-loss is at\/above/.test(w)));
});

test('AI-23 result bound to symbol/timeframe/time; sequence guard; prefill handoff', async () => {
  const u = await importFrontend('frontend/src/utils/aiTradeLevels.js');
  const now = Date.now();
  const result = { context: { symbol: 'BTCUSDT', timeframe: '15', at: now } };
  assert.equal(u.aiResultAppliesTo(result, { symbol: 'BTCUSDT', timeframe: '15', now }), true);
  assert.equal(u.aiResultAppliesTo(result, { symbol: 'ETHUSDT', timeframe: '15', now }), false);
  assert.equal(u.aiResultAppliesTo(result, { symbol: 'BTCUSDT', timeframe: '60', now }), false);
  assert.equal(u.aiResultAppliesTo(result, { symbol: 'BTCUSDT', timeframe: '15', now: now + 16 * 60000 }), false, 'stale after 15m');
  assert.equal(u.aiResultAppliesTo({}, { symbol: 'BTCUSDT', timeframe: '15', now }), false);
  const hook = read('frontend/src/hooks/useAiAnalysis.js');
  assert.match(hook, /runSeqRef/);
  assert.match(hook, /validateAiLevels\(parsed/);
  assert.match(hook, /context: \{ symbol, timeframe: tf, at: Date\.now\(\), price \}/);
  const terminal = read('frontend/src/pages/Terminal.jsx');
  assert.match(terminal, /aiResultAppliesTo\(ai\.result, \{ symbol, timeframe: aiTf \}\)/);
  assert.match(terminal, /useEffect\(\(\) => \{ ai\.clear\(\); \}, \[symbol, aiTf\]\)/);
  const detail = read('frontend/src/pages/CoinDetail.jsx');
  assert.match(detail, /bybit_prefill/);
  assert.match(detail, /Open Terminal with these levels/);
});

test('AI-12/15 residuals: unknown/array params rejected; versioned PUT guard', () => {
  const registry = require('../utils/blockRegistry');
  const blocks = (params) => ({
    filters: [], exitConditions: [],
    ifBlocks: [{ type: 'if', timeframe: '15m', conditions: [{ type: 'RSI', params: { period: 14, operator: 'below', value: 30, evil: 1 } }],
      actions: [{ type: 'ENTER_POSITION', params }], children: [] }],
  });
  const base = { direction: 'long', sizeType: 'pct_capital', sizeValue: 2, leverage: 1, stopMode: 'pnl', slPnl: 50, tpPnl: 100 };
  assert.ok(registry.validateBlocks(blocks(base), { cls: 'crypto' }).errors.some((e) => /not a recognised parameter/.test(e.message)));
  assert.ok(registry.validateBlocks(blocks({ ...base, sizeValue: [2] }), { cls: 'crypto' }).errors.some((e) => /must be a number/.test(e.message)));
  const routes = read('backend/strategy_routes.js');
  assert.match(routes, /expectedConfigVersion/);
  assert.match(routes, /VERSION_CONFLICT/);
  assert.match(routes, /ACTIVE_BOT/);
  const ai = read('frontend/src/pages/StrategyAI.jsx');
  assert.match(ai, /expectedConfigVersion: Number\(target\.configVersion\)/);
});
