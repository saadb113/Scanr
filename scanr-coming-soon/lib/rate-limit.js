'use strict';

const { getSql } = require('./db');

async function takeRateLimit(rateKey, limit, windowSeconds) {
  const sql = getSql();
  const expiresAt = new Date(Date.now() + windowSeconds * 1000).toISOString();

  const rows = await sql`
    insert into request_limits (rate_key, hits, expires_at)
    values (${rateKey}, 1, ${expiresAt}::timestamptz)
    on conflict (rate_key) do update set
      hits = case when request_limits.expires_at < now() then 1 else request_limits.hits + 1 end,
      expires_at = case when request_limits.expires_at < now() then excluded.expires_at else request_limits.expires_at end
    returning hits
  `;

  return Number(rows[0]?.hits || 0) <= limit;
}

module.exports = { takeRateLimit };
