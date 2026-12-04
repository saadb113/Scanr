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
    const [
      subscriberRows,
      totalsRows,
      pageRows,
      countryRows,
      dailyRows,
      hourlyRows,
      referrerRows,
      recentRows,
    ] = await Promise.all([
      sql`select email, subscribed_at from subscribers order by subscribed_at desc`,
      sql`
        select
          count(*)::int as total,
          count(*) filter (where is_bot)::int as bots,
          count(*) filter (where not is_bot)::int as human,
          count(distinct visitor_id) filter (where not is_bot and visitor_id is not null)::int as unique_visitors,
          count(distinct visitor_id) filter (
            where not is_bot and visitor_id is not null and viewed_at >= now() - interval '30 days'
          )::int as unique_visitors_30d,
          count(distinct session_id) filter (where not is_bot and session_id is not null)::int as sessions,
          min(viewed_at) as first_view,
          max(viewed_at) as last_view
        from page_views
      `,
      sql`
        select
          page,
          count(*)::int as views,
          count(*) filter (where not is_bot)::int as human,
          count(distinct visitor_id) filter (where not is_bot and visitor_id is not null)::int as unique_visitors
        from page_views
        group by page
        order by views desc
      `,
      sql`
        select
          country,
          count(*)::int as views,
          count(*) filter (where not is_bot)::int as human,
          count(distinct visitor_id) filter (where not is_bot and visitor_id is not null)::int as unique_visitors
        from page_views
        group by country
        order by views desc
      `,
      sql`
        select
          to_char(coalesce(local_date, (viewed_at at time zone 'UTC')::date), 'YYYY-MM-DD') as date,
          count(*) filter (where not is_bot)::int as views,
          count(*) filter (where is_bot)::int as bots,
          count(distinct visitor_id) filter (where not is_bot and visitor_id is not null)::int as unique_visitors
        from page_views
        where viewed_at >= now() - interval '31 days'
        group by 1
        order by 1
      `,
      sql`
        select
          coalesce(local_hour, extract(hour from (viewed_at at time zone 'UTC'))::int) as hour,
          count(*) filter (where not is_bot)::int as views,
          count(distinct visitor_id) filter (where not is_bot and visitor_id is not null)::int as unique_visitors
        from page_views
        where viewed_at >= now() - interval '30 days'
        group by 1
        order by 1
      `,
      sql`
        select coalesce(nullif(referrer, ''), 'Direct') as referrer, count(*)::int as views
        from page_views
        where not is_bot
        group by 1
        order by views desc
        limit 6
      `,
      sql`
        select id, page, country, viewed_at, local_hour, timezone_name, device, browser, is_bot, referrer
        from page_views
        order by viewed_at desc
        limit 60
      `,
    ]);

    const byDay = new Map(dailyRows.map((row) => [row.date, row]));
    const now = new Date();
    const daily = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29 + index));
      const key = date.toISOString().slice(0, 10);
      const row = byDay.get(key);
      return {
        date: key,
        views: Number(row?.views || 0),
        unique: Number(row?.unique_visitors || 0),
        bots: Number(row?.bots || 0),
      };
    });

    const byHour = new Map(hourlyRows.map((row) => [Number(row.hour), row]));
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      views: Number(byHour.get(hour)?.views || 0),
      unique: Number(byHour.get(hour)?.unique_visitors || 0),
    }));

    const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
    const countryCache = new Map();
    const countries = countryRows.map((row) => ({
      country: countryLabel(row.country, displayNames, countryCache),
      count: Number(row.views),
      views: Number(row.views),
      unique: Number(row.unique_visitors),
    }));

    const totals = totalsRows[0] || {};

    return json(res, 200, {
      subscribers: subscriberRows.map((row) => ({
        email: row.email,
        subscribedAt: row.subscribed_at,
      })),
      views: {
        total: Number(totals.total || 0),
        human: Number(totals.human || 0),
        bots: Number(totals.bots || 0),
        uniqueVisitors: Number(totals.unique_visitors || 0),
        uniqueVisitors30Days: Number(totals.unique_visitors_30d || 0),
        sessions: Number(totals.sessions || 0),
        firstView: totals.first_view || null,
        lastView: totals.last_view || null,
        last30Days: daily.reduce((sum, day) => sum + day.views, 0),
        last7Days: daily.slice(-7).reduce((sum, day) => sum + day.views, 0),
        today: daily.at(-1)?.views || 0,
        pages: pageRows.map((row) => ({
          page: row.page,
          count: Number(row.human),
          views: Number(row.human),
          allViews: Number(row.views),
          unique: Number(row.unique_visitors),
        })),
        countries,
        daily,
        hourly,
        referrers: referrerRows.map((row) => ({
          referrer: row.referrer,
          count: Number(row.views),
        })),
        recent: recentRows.map((row) => ({
          id: Number(row.id),
          page: row.page,
          country: countryLabel(row.country, displayNames, countryCache),
          viewedAt: row.viewed_at,
          localHour: row.local_hour === null ? null : Number(row.local_hour),
          timezone: row.timezone_name || '',
          device: row.device || '',
          browser: row.browser || '',
          isBot: Boolean(row.is_bot),
          referrer: row.referrer || 'Direct',
        })),
      },
    });
  } catch (error) {
    console.error('[admin/data]', error);
    return json(res, 500, { error: 'Could not load the dashboard data.' });
  }
};
