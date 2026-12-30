'use strict';
// Per-user chart preferences. Merge semantics + optimistic concurrency
// [CHART-19]: unknown stored fields preserved, null/wrong types rejected,
// stale baseVersion -> 409. Optional scope keeps chart instances independent
// [CHART-04] (fields under prefs.scopes[scope], merged over global on read).
const express = require('express');
const { ChartPrefs } = require('./models');
const { validatePrefsPatch } = require('./chart_validation');
const router = express.Router();
function scopeOf(req) {
  const s = req.query?.scope || req.body?.scope || req.body?.prefs?.scope;
  return typeof s === 'string' && /^[a-z0-9_-]{1,32}$/i.test(s) ? s : null;
}
function publicPrefs(stored, scope) {
  const base = stored && typeof stored === 'object' ? { ...stored } : {};
  const scopes = base.scopes && typeof base.scopes === 'object' ? base.scopes : {};
  delete base.scopes;
  const scoped = scope && scopes[scope] && typeof scopes[scope] === 'object' ? scopes[scope] : {};
  return { ...base, ...scoped, _version: Number(base._version) || 0 };
}
router.get('/prefs', async (req, res) => {
  try {
    const doc = await ChartPrefs.findOne({ userId: req.appUserId }).lean();
    res.json({ ok: true, prefs: publicPrefs(doc?.prefs, scopeOf(req)) });
  } catch { res.status(500).json({ error: 'Could not load chart preferences.' }); }
});
async function savePrefs(req, res) {
  try {
    const { prefs: patch, error } = validatePrefsPatch(req.body?.prefs);
    if (error) return res.status(400).json({ error });
    const scope = scopeOf(req);
    const baseVersion = req.body?.baseVersion;
    if (baseVersion != null && (!Number.isInteger(baseVersion) || baseVersion < 0)) {
      return res.status(400).json({ error: 'invalid baseVersion' });
    }
    const doc = await ChartPrefs.findOne({ userId: req.appUserId }).lean();
    const stored = doc?.prefs && typeof doc.prefs === 'object' ? doc.prefs : {};
    const version = Number(stored._version) || 0;
    if (baseVersion != null && baseVersion !== version) {
      return res.status(409).json({ error: 'Chart preferences changed elsewhere.', prefs: publicPrefs(stored, scope) });
    }
    const next = { ...stored, _version: version + 1 };
    if (scope) {
      const scopes = stored.scopes && typeof stored.scopes === 'object' ? { ...stored.scopes } : {};
      scopes[scope] = { ...(scopes[scope] || {}), ...patch };
      delete scopes[scope].scope;
      next.scopes = scopes;
    } else { Object.assign(next, patch); delete next.scope; }
    const filter = doc
      ? { userId: req.appUserId, 'prefs._version': stored._version ?? { $exists: false } }
      : { userId: req.appUserId };
    const updated = await ChartPrefs.findOneAndUpdate(filter, { $set: { prefs: next } }, { upsert: !doc, new: true })
      .lean().catch((e) => { if (e?.code === 11000) return null; throw e; });
    if (!updated) {
      const fresh = await ChartPrefs.findOne({ userId: req.appUserId }).lean();
      return res.status(409).json({ error: 'Chart preferences changed elsewhere.', prefs: publicPrefs(fresh?.prefs, scope) });
    }
    return res.json({ ok: true, prefs: publicPrefs(next, scope) });
  } catch { return res.status(500).json({ error: 'Could not save chart preferences.' }); }
}
router.put('/prefs', savePrefs);
router.patch('/prefs', savePrefs);
module.exports = router;
module.exports.publicPrefs = publicPrefs;
