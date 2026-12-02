'use strict';

const { json, methodNotAllowed, readJson, getClientIp } = require('../../lib/http');
const { takeRateLimit } = require('../../lib/rate-limit');
const { passwordMatches, sessionCookie } = require('../../lib/auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return methodNotAllowed(res, 'POST');

  if (!process.env.ADMIN_PASSWORD) {
    return json(res, 503, { error: 'Admin access is not configured. Set ADMIN_PASSWORD in the service environment.' });
  }

  try {
    const allowed = await takeRateLimit(`admin:${getClientIp(req)}`, 8, 10 * 60);
    if (!allowed) {
      return json(res, 429, { error: 'Too many sign-in attempts. Wait a few minutes and try again.' });
    }
  } catch (error) {
    console.error('[admin/login] rate limit', error);
    return json(res, 500, { error: 'Could not verify sign-in right now. Please try again shortly.' });
  }

  let body;
  try {
    body = await readJson(req);
  } catch {
    return json(res, 400, { error: 'Enter the admin password.' });
  }

  if (!passwordMatches(body.password)) {
    return json(res, 401, { error: 'That password did not match.' });
  }

  res.setHeader('set-cookie', sessionCookie(req));
  return json(res, 200, { ok: true });
};
