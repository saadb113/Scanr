'use strict';

const { json, methodNotAllowed } = require('../lib/http');

module.exports = (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.end();
    return;
  }
  return json(res, 200, { ok: true, name: 'scanrhq' });
};
