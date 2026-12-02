'use strict';

const MAX_BODY = 8192;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(body));
}

function methodNotAllowed(res, allow) {
  res.setHeader('allow', allow);
  return json(res, 405, { error: 'Method not allowed.' });
}

function bodyObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value) ? value : {};
}

async function readJson(req) {
  // Vercel may parse JSON bodies before the function runs.
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return bodyObject(JSON.parse(req.body.toString('utf8')));
    if (typeof req.body === 'string') return req.body.trim() ? bodyObject(JSON.parse(req.body)) : {};
    if (typeof req.body === 'object') return bodyObject(req.body);
  }

  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request is too large.');
    chunks.push(chunk);
  }

  if (!size) return {};
  return bodyObject(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const first = String(raw || '').split(',')[0].trim();
  return first || String(req.headers['x-real-ip'] || '') || req.socket?.remoteAddress || '';
}

module.exports = { MAX_BODY, json, methodNotAllowed, readJson, getClientIp };
