'use strict';

const { json, methodNotAllowed } = require('../../lib/http');
const { getSql } = require('../../lib/db');
const { isAuthenticated } = require('../../lib/auth');

function countryLabel(code, displayNames, cache) {
  if (!code || code === 'Unknown' || code === 'Development') return code || 'Unknown';
  if (!cache.has(code)) {
    try {
      cache.set(code, displayNames.of(code) || code);
    } catch {
      cache.set(code, code);
    }
  }
  return cache.get(code);
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
  if (!isAuthenticated(req)) {
    return json(res, 401, { error: 'Sign in to view the admin dashboard.' });
  }

  try {
    const sql = getSql();
    const [subscriberRows, totalRows, pageRows, countryRows, dailyRows] = await Promise.all([
      sql`select email, subscribed_at from subscribers order by subscribed_at desc`,
      sql`select count(*)::int as total from page_views`,
      sql`select page, count(*)::int as count from page_views group by page order by count desc`,
      sql`select country, count(*)::int as count from page_views group by country order by count desc`,
      sql`
        select to_char(viewed_at at time zone 'UTC', 'YYYY-MM-DD') as date, count(*)::int as count
        from page_views
        where viewed_at >= now() - interval '30 days'
        group by 1
      `,
    ]);

    const byDay = new Map(dailyRows.map((row) => [row.date, Number(row.count)]));
    const now = new Date();
    const daily = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29 + index));
      const key = date.toISOString().slice(0, 10);
      return { date: key, views: byDay.get(key) || 0 };
    });

    const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
    const countryCache = new Map();
    const countries = countryRows.map((row) => ({
      country: countryLabel(row.country, displayNames, countryCache),
      count: Number(row.count),
    }));

    return json(res, 200, {
      subscribers: subscriberRows.map((row) => ({
        email: row.email,
        subscribedAt: row.subscribed_at,
      })),
      views: {
        total: Number(totalRows[0]?.total || 0),
        last30Days: daily.reduce((sum, day) => sum + day.views, 0),
        last7Days: daily.slice(-7).reduce((sum, day) => sum + day.views, 0),
        pages: pageRows.map((row) => ({ page: row.page, count: Number(row.count) })),
        countries,
        daily,
      },
    });
  } catch (error) {
    console.error('[admin/data]', error);
    return json(res, 500, { error: 'Could not load the dashboard data.' });
  }
};
