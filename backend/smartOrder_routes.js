'use strict';

// Smart Orders REST API. Mounted after requireActiveAuth in server.js:
//   app.use('/api/smart-orders', smartOrderRoutes);
//
// Endpoints:
//   GET    /api/smart-orders/capabilities
//   POST   /api/smart-orders/preview
//   GET    /api/smart-orders?view=all|active|drafts|history
//   POST   /api/smart-orders                  (create; draft:true saves a draft)
//   GET    /api/smart-orders/:id
//   PATCH  /api/smart-orders/:id              (edit plan/protection with reason)
//   POST   /api/smart-orders/:id/activate
//   POST   /api/smart-orders/:id/pause
//   POST   /api/smart-orders/:id/resume
//   POST   /api/smart-orders/:id/cancel       ({ action: cancel_automation|close_market|keep })
//   POST   /api/smart-orders/:id/close        (close remaining position at market)
//   POST   /api/smart-orders/:id/reconcile    (compare against venue position)
//   DELETE /api/smart-orders/:id              (draft or finished only)
//
// Critical create/action requests are idempotent through a clientOrderId or
// the Idempotency-Key header (also accepted from the body as idempotencyKey).

const express = require('express');
const router = express.Router();
const smartOrders = require('./smartOrders');

const actionKey = (req) => {
  const header = req.get('Idempotency-Key');
  const body = req.body && typeof req.body === 'object' ? (req.body.idempotencyKey || req.body.actionId) : '';
  return String(header || body || '').trim().slice(0, 128);
};

function sendError(res, e) {
  const status = Number(e && e.status) || (e && e.code === 'VALIDATION' ? 400 : 500);
  const payload = { ok: false, error: (e && e.message) || 'Smart Order request failed.' };
  if (e && Array.isArray(e.errors)) payload.errors = e.errors;
  if (e && Array.isArray(e.warnings)) payload.warnings = e.warnings;
  if (e && e.order) payload.order = e.order;
  if (status >= 500) console.error('[smart-orders] route error:', e && e.stack ? e.stack : e);
  res.status(status >= 400 && status < 600 ? status : 500).json(payload);
}

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { sendError(res, e); }
};

router.get('/capabilities', wrap(async (req, res) => {
  res.json({ ok: true, capabilities: smartOrders.capabilities(), states: require('./smartOrderEngine').STATES });
}));

router.post('/preview', wrap(async (req, res) => {
  const result = await smartOrders.previewOrder(req.session.userId, req.body || {});
  res.json(result);
}));

router.get('/', wrap(async (req, res) => {
  const result = await smartOrders.listOrders(req.session.userId, req.query || {});
  res.json(result);
}));

router.post('/', wrap(async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const key = actionKey(req) || body.clientOrderId || '';
  const result = await smartOrders.createOrder(req.session.userId, body, { idempotencyKey: key });
  res.status(result.duplicate ? 200 : 201).json(result);
}));

router.get('/:id', wrap(async (req, res) => {
  const result = await smartOrders.getOrder(req.session.userId, req.params.id);
  res.json(result);
}));

router.patch('/:id', wrap(async (req, res) => {
  const result = await smartOrders.editOrder(req.session.userId, req.params.id, req.body || {}, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/activate', wrap(async (req, res) => {
  const result = await smartOrders.activateOrder(req.session.userId, req.params.id, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/pause', wrap(async (req, res) => {
  const result = await smartOrders.pauseOrder(req.session.userId, req.params.id, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/resume', wrap(async (req, res) => {
  const result = await smartOrders.resumeOrder(req.session.userId, req.params.id, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/cancel', wrap(async (req, res) => {
  const result = await smartOrders.cancelOrder(req.session.userId, req.params.id, req.body || {}, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/close', wrap(async (req, res) => {
  const result = await smartOrders.closeOrder(req.session.userId, req.params.id, { actionKey: actionKey(req) });
  res.json(result);
}));

router.post('/:id/reconcile', wrap(async (req, res) => {
  const result = await smartOrders.reconcileOrder(req.session.userId, req.params.id, { actionKey: actionKey(req) });
  res.json(result);
}));

router.delete('/:id', wrap(async (req, res) => {
  const result = await smartOrders.deleteOrder(req.session.userId, req.params.id);
  res.json(result);
}));

module.exports = router;
