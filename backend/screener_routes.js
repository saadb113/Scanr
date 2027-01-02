'use strict';

// Screener API — shared cached market data + indicators for Scanner > Screener.
// Auth-protected (mounted after requireActiveAuth in server.js).

const express = require('express');
const zlib = require('zlib');
const { getMarketPayload, getMetricsPayload } = require('./utils/screenerService');

const router = express.Router();

function sendJson(req, res, payload) {
  const body = JSON.stringify(payload);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept-Encoding');
  const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  if (acceptsGzip && body.length > 1024) {
    zlib.gzip(body, (err, buf) => {
      if (err) { res.end(body); return; }
      res.setHeader('Content-Encoding', 'gzip');
      res.end(buf);
    });
    return;
  }
  res.end(body);
}

function statusForError(err) {
  const msg = String(err?.message || '');
  return /Unsupported exchange|Unsupported quote/.test(msg) ? 400 : 502;
}

router.get('/market', async (req, res) => {
  try {
    const payload = await getMarketPayload(req.query || {});
    sendJson(req, res, payload);
  } catch (e) {
    res.status(statusForError(e)).json({ ok: false, error: e?.message || 'Screener market data is unavailable right now.' });
  }
});

router.get('/metrics', (req, res) => {
  try {
    const payload = getMetricsPayload(req.query || {}, req.query?.tf, req.query?.tfs);
    sendJson(req, res, payload);
  } catch (e) {
    res.status(statusForError(e)).json({ ok: false, error: e?.message || 'Screener indicators are unavailable right now.' });
  }
});

module.exports = router;
