'use strict';

const express = require('express');
const router = express.Router();
const { CustomIndicator } = require('./models');
const engine = require('./utils/customIndicators');

function cleanSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, 120).map((step) => ({
    id: String(step?.id || ''),
    type: String(step?.type || ''),
    params: step?.params && typeof step.params === 'object' ? step.params : {},
    inputs: step?.inputs && typeof step.inputs === 'object' ? step.inputs : {},
  }));
}

function outputSummary(steps) {
  const out = [...(steps || [])].reverse().find((s) => s.type === 'OUTPUT');
  const p = engine.activeParams(out || { type: 'OUTPUT' });
  return {
    style: p.style || 'line',
    color: p.color || '#8b7cff',
    label: p.label || '',
    thickness: p.thickness || 2,
    lineStyle: p.lineStyle || 'solid',
    min: p.min ?? 0,
    max: p.max ?? 100,
    fillOpacity: p.fillOpacity ?? 0.15,
  };
}

function publicIndicator(doc) {
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const validation = engine.validateSteps(obj.steps || []);
  return {
    ...obj,
    output: outputSummary(obj.steps || []),
    validation,
    pineScript: validation.ok ? engine.generatePine(obj) : '',
    pineOutputVar: validation.ok ? engine.pineOutputVariable(obj) : null,
  };
}

// GET /api/indicators/meta — block palette metadata + limits
router.get('/meta', (req, res) => {
  res.json({
    ok: true,
    blocks: engine.BLOCK_DEFS,
    categories: engine.BLOCK_CATEGORIES,
    limits: engine.LIMITS,
    builtins: engine.BUILTIN_INDICATORS,
  });
});

// GET /api/indicators — all custom indicators for the signed-in user
router.get('/', async (req, res) => {
  try {
    const list = await CustomIndicator.find({ userId: req.session.userId }).sort({ updatedAt: -1 }).lean();
    res.json({ ok: true, indicators: list.map(publicIndicator) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/indicators/validate — live validation for the builder
router.post('/validate', (req, res) => {
  const steps = cleanSteps(req.body?.steps);
  res.json({ ok: true, validation: engine.validateSteps(steps) });
});

// A "line"/"band" output is only a price-chart overlay when its values live on
// the candle price scale (SMA, EMA, bands, VWAP…). Oscillator-like values (RSI
// 0–100, ATR, OBV, 0/1 logic signals) fall outside it: keep them in their own
// pane, both in the preview and in the exported Pine Script (overlay=false).
function overlapsCandleRange(values, candles) {
    let pMin = Infinity;
    let pMax = -Infinity;
    for (const c of candles || []) {
        if (Number.isFinite(c?.low)) pMin = Math.min(pMin, c.low);
        if (Number.isFinite(c?.high)) pMax = Math.max(pMax, c.high);
    }
    if (!Number.isFinite(pMin) || !Number.isFinite(pMax)) return true;
    const pad = Math.max(1e-9, (pMax - pMin) * 0.02);
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const v of values || []) {
        if (v != null && Number.isFinite(v)) { vMin = Math.min(vMin, v); vMax = Math.max(vMax, v); }
    }
    if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) return true;
    return vMax >= pMin - pad && vMin <= pMax + pad;
}

function isNonPriceSeries(computed, candles) {
    const style = computed?.style;
    if (style !== 'line' && style !== 'band') return false;
    // Semantic check first: oscillators / momentum / normalized series (RSI 0–100,
    // ATR, OBV…) always get their own pane. The numeric overlap test below would
    // misclassify them when the instrument itself trades inside their value range
    // (for example an RSI hovering at 45–65 on an asset priced near 50).
    if (computed.nonPrice) return true;
    if (computed.isBoolean) return true;
    const values = style === 'band'
        ? [...(computed.band?.upper?.values || []), ...(computed.band?.lower?.values || [])]
        : computed.values;
    return !overlapsCandleRange(values, candles);
}

// Every :id route must reject malformed ids before Mongoose tries to cast them —
// otherwise it throws a CastError and leaks a 500 for what is simply "not found".
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
function hasValidId(req, res) {
    if (OBJECT_ID_RE.test(String(req.params.id || ''))) return true;
    res.status(404).json({ ok: false, error: 'Indicator not found.' });
    return false;
}

// POST /api/indicators/preview - compute against supplied candles
// Body: { steps, candles: [{time,open,high,low,close,volume}], allowLookAhead? }
router.post('/preview', (req, res) => {
  try {
    const steps = cleanSteps(req.body?.steps);
    const validation = engine.validateSteps(steps);
    if (!validation.ok) {
      return res.json({ ok: true, validation, result: null, pineScript: '', error: validation.errors[0] });
    }
    const candles = Array.isArray(req.body?.candles) ? req.body.candles.slice(-1000) : [];
    if (candles.length < 2) {
      return res.json({ ok: true, validation, result: null, pineScript: engine.generatePine({ steps }), error: 'No candle data to preview.' });
    }
    const def = { name: req.body?.name || 'Custom Indicator', steps };
    try {
      const computed = engine.computeIndicator(def, candles, {
        allowLookAhead: Boolean(req.body?.allowLookAhead),
        timeoutMs: engine.LIMITS.COMPUTE_TIMEOUT_MS,
      });
      // Pane routing shared by the builder preview, the Terminal chart and Pine export.
      const autoPane = isNonPriceSeries(computed, candles);
      res.json({
        ok: true,
        validation,
        result: {
          style: computed.style,
          meta: computed.meta,
          values: computed.values,
          series: computed.series,
          band: computed.band,
          zones: computed.zones || null,
          isBoolean: computed.isBoolean,
          autoPane,
        },
        pineScript: engine.generatePine(def, { overlay: autoPane ? false : undefined }),
        elapsedMs: computed.elapsedMs,
      });
    } catch (err) {
      res.json({
        ok: true,
        validation,
        result: null,
        pineScript: engine.generatePine(def),
        error: err.message,
      });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function uniqueName(userId, base, excludeId = null) {
  let name = base;
  for (let i = 0; i < 30; i += 1) {
    const query = { userId, name };
    if (excludeId) query._id = { $ne: excludeId };
    const exists = await CustomIndicator.exists(query);
    if (!exists) return name;
    name = `${base} (${i + 2})`;
  }
  return `${base} ${Date.now()}`;
}

// POST /api/indicators — create
router.post('/', async (req, res) => {
  try {
    const userId = req.session.userId;
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Indicator name is required.' });
    if (name.length > 80) return res.status(400).json({ ok: false, error: 'Indicator name is too long (80 characters max).' });
    const steps = cleanSteps(req.body?.steps);
    const validation = engine.validateSteps(steps);
    if (!validation.ok) return res.status(400).json({ ok: false, error: validation.errors[0], validation });

    const existing = await CustomIndicator.findOne({ userId, name }).select('_id').lean();
    if (existing) return res.status(409).json({ ok: false, error: `You already have an indicator named "${name}". Rename it or update the existing one.` });

    const doc = await CustomIndicator.create({
      userId,
      name,
      description: String(req.body?.description || '').trim().slice(0, 400),
      icon: String(req.body?.icon || '').trim().slice(0, 8),
      steps,
    });
    res.json({ ok: true, indicator: publicIndicator(doc) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PUT /api/indicators/:id
router.put('/:id', async (req, res) => {
  if (!hasValidId(req, res)) return undefined;
  try {
    const userId = req.session.userId;
    const doc = await CustomIndicator.findOne({ _id: req.params.id, userId });
    if (!doc) return res.status(404).json({ ok: false, error: 'Indicator not found.' });
    const name = String(req.body?.name ?? doc.name).trim();
    if (!name) return res.status(400).json({ ok: false, error: 'Indicator name is required.' });
    if (name.length > 80) return res.status(400).json({ ok: false, error: 'Indicator name is too long (80 characters max).' });
    const steps = req.body?.steps !== undefined ? cleanSteps(req.body.steps) : doc.steps;
    const validation = engine.validateSteps(steps);
    if (!validation.ok) return res.status(400).json({ ok: false, error: validation.errors[0], validation });

    const dup = await CustomIndicator.findOne({ userId, name, _id: { $ne: doc._id } }).select('_id').lean();
    if (dup) return res.status(409).json({ ok: false, error: `You already have an indicator named "${name}".` });

    doc.name = name;
    if (req.body?.description !== undefined) doc.description = String(req.body.description || '').trim().slice(0, 400);
    if (req.body?.icon !== undefined) doc.icon = String(req.body.icon || '').trim().slice(0, 8);
    if (req.body?.isActive !== undefined) doc.isActive = Boolean(req.body.isActive);
    doc.steps = steps;
    await doc.save();
    res.json({ ok: true, indicator: publicIndicator(doc) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/indicators/:id/duplicate — clone as a starting point
router.post('/:id/duplicate', async (req, res) => {
  if (!hasValidId(req, res)) return undefined;
  try {
    const userId = req.session.userId;
    const src = await CustomIndicator.findOne({ _id: req.params.id, userId }).lean();
    if (!src) return res.status(404).json({ ok: false, error: 'Indicator not found.' });
    const requested = String(req.body?.name || '').trim();
    const name = await uniqueName(userId, requested || `${src.name} (Copy)`);
    const doc = await CustomIndicator.create({
      userId,
      name,
      description: src.description || '',
      icon: src.icon || '',
      steps: cleanSteps(src.steps),
      isActive: true,
    });
    res.json({ ok: true, indicator: publicIndicator(doc) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/indicators/:id/export — portable JSON definition
router.get('/:id/export', async (req, res) => {
  if (!hasValidId(req, res)) return undefined;
  try {
    const doc = await CustomIndicator.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
    if (!doc) return res.status(404).json({ ok: false, error: 'Indicator not found.' });
    res.json({
      format: 'scanr-indicator-v1',
      name: doc.name,
      description: doc.description || '',
      icon: doc.icon || '',
      steps: cleanSteps(doc.steps),
      pineScript: engine.generatePine(doc),
      exportedAt: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/indicators/:id/pine
router.get('/:id/pine', async (req, res) => {
  if (!hasValidId(req, res)) return undefined;
  try {
    const doc = await CustomIndicator.findOne({ _id: req.params.id, userId: req.session.userId }).lean();
    if (!doc) return res.status(404).json({ ok: false, error: 'Indicator not found.' });
    res.json({ ok: true, pineScript: engine.generatePine(doc), validation: engine.validateSteps(doc.steps) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// DELETE /api/indicators/:id
router.delete('/:id', async (req, res) => {
  if (!hasValidId(req, res)) return undefined;
  try {
    const removed = await CustomIndicator.findOneAndDelete({ _id: req.params.id, userId: req.session.userId });
    if (!removed) return res.status(404).json({ ok: false, error: 'Indicator not found.' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
