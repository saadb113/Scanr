'use strict';

const { json, methodNotAllowed, readJson, getClientIp } = require('../lib/http');
const { getSql } = require('../lib/db');
const { takeRateLimit } = require('../lib/rate-limit');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return methodNotAllowed(res, 'POST');

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return json(res, 400, {
      error: error.message === 'Request is too large.' ? error.message : 'Please submit a valid email address.',
    });
  }

  // Honeypot fields receive a generic success so bots do not learn the defense.
  if (typeof body.company === 'string' && body.company.trim()) {
    return json(res, 200, { ok: true });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  if (body.consent !== true) {
    return json(res, 400, { error: 'Please confirm you want to receive launch updates.' });
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return json(res, 400, { error: 'Enter a valid email address.' });
  }

  try {
    const allowed = await takeRateLimit(`subscribe:${getClientIp(req)}`, 8, 10 * 60);
    if (!allowed) {
      return json(res, 429, { error: 'Too many attempts. Please try again later.' });
    }

    const sql = getSql();
    const rows = await sql`
      insert into subscribers (email)
      values (${email})
      on conflict (email) do nothing
      returning email
    `;

    return json(res, 200, { ok: true, alreadySubscribed: rows.length === 0 });
  } catch (error) {
    console.error('[subscribe]', error);
    return json(res, 500, { error: 'We couldn’t save your email right now. Please try again shortly.' });
  }
};
