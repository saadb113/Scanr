'use strict';

const { json, methodNotAllowed } = require('../../lib/http');
const { clearCookie } = require('../../lib/auth');

module.exports = (req, res) => {
  if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
  res.setHeader('set-cookie', clearCookie(req));
  return json(res, 200, { ok: true });
};
