'use strict';

const { readJson, methodNotAllowed } = require('../lib/http');
const { getSql } = require('../lib/db');
const { countryFromRequest } = require('../lib/geo');

const PAGES = new Set(['/', '/features', '/about', '/privacy']);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return methodNotAllowed(res, 'POST');

  let body;
  try {
    body = await readJson(req);
  } catch {
    res.statusCode = 204;
    res.end();
    return;
  }

  const page = typeof body.page === 'string' ? body.page : '';
  if (!PAGES.has(page)) {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const sql = getSql();
    await sql`
      insert into page_views (page, country)
      values (${page}, ${countryFromRequest(req)})
    `;
  } catch (error) {
    // Analytics must never break the page for a visitor.
    console.error('[view]', error);
  }

  res.statusCode = 204;
  res.end();
};
