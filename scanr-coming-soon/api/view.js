'use strict';

const { readJson, methodNotAllowed } = require('../lib/http');
const { getSql } = require('../lib/db');
const { countryFromRequest } = require('../lib/geo');
const { buildView } = require('../lib/analytics');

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

  const view = buildView(req, body, { country: countryFromRequest(req) });
  if (!view) {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const sql = getSql();
    await sql`
      insert into page_views (
        page, country, visitor_id, session_id, is_bot, user_agent,
        referrer, device, browser, timezone_name, local_hour, local_date, language
      )
      values (
        ${view.page}, ${view.country}, ${view.visitorId || null}, ${view.sessionId || null},
        ${view.isBot}, ${view.userAgent || null}, ${view.referrer || null}, ${view.device},
        ${view.browser}, ${view.timezone || null}, ${view.localHour}, ${view.localDate},
        ${view.language || null}
      )
    `;
  } catch (error) {
    // Analytics must never break the page for a visitor.
    console.error('[view]', error);
  }

  res.statusCode = 204;
  res.end();
};
