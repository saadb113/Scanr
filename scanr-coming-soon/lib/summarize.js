'use strict';

function isBot(event) {
  return event.isBot === true;
}

function eventDate(event) {
  const date = new Date(event.viewedAt);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function dayKey(event, date) {
  if (typeof event.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.localDate)) return event.localDate;
  return date.toISOString().slice(0, 10);
}

function countryName(code, displayNames) {
  if (!code || code === 'Unknown' || code === 'Development') return code || 'Unknown';
  try {
    return displayNames.of(code) || code;
  } catch {
    return code;
  }
}

function summarizeViews(events, now = new Date()) {
  const list = (Array.isArray(events) ? events : [])
    .map((event) => ({ event, date: eventDate(event) }))
    .filter((item) => item.date);

  const human = list.filter(({ event }) => !isBot(event));
  const uniqueVisitors = new Set(human.map(({ event }) => event.visitorId).filter(Boolean));
  const uniqueVisitors30Days = new Set(
    human
      .filter(({ date }) => now.valueOf() - date.valueOf() <= 30 * 24 * 60 * 60 * 1000)
      .map(({ event }) => event.visitorId)
      .filter(Boolean),
  );
  const sessions = new Set(human.map(({ event }) => event.sessionId).filter(Boolean));

  const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });

  const pages = new Map();
  const countries = new Map();
  const days = new Map();
  const hours = new Map();
  const referrers = new Map();

  for (const { event, date } of list) {
    const bot = isBot(event);
    const page = event.page || '/';
    const pageEntry = pages.get(page) || { views: 0, human: 0, unique: new Set() };
    pageEntry.views += 1;
    if (!bot) {
      pageEntry.human += 1;
      if (event.visitorId) pageEntry.unique.add(event.visitorId);
    }
    pages.set(page, pageEntry);

    const code = event.country || 'Unknown';
    const label = countryName(code, displayNames);
    const countryEntry = countries.get(label) || { views: 0, human: 0, unique: new Set() };
    countryEntry.views += 1;
    if (!bot) {
      countryEntry.human += 1;
      if (event.visitorId) countryEntry.unique.add(event.visitorId);
    }
    countries.set(label, countryEntry);

    const key = dayKey(event, date);
    const dayEntry = days.get(key) || { views: 0, bots: 0, unique: new Set() };
    if (bot) dayEntry.bots += 1;
    else {
      dayEntry.views += 1;
      if (event.visitorId) dayEntry.unique.add(event.visitorId);
    }
    days.set(key, dayEntry);

    if (!bot) {
      const hour = Number.isInteger(event.localHour)
        ? event.localHour
        : date.getUTCHours();
      hours.set(hour, (hours.get(hour) || 0) + 1);

      const referrer = event.referrer || 'Direct';
      referrers.set(referrer, (referrers.get(referrer) || 0) + 1);
    }
  }

  const daily = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29 + index));
    const key = date.toISOString().slice(0, 10);
    const entry = days.get(key);
    return {
      date: key,
      views: entry?.views || 0,
      unique: entry?.unique.size || 0,
      bots: entry?.bots || 0,
    };
  });

  const recent = list
    .slice()
    .sort((a, b) => b.date - a.date)
    .slice(0, 60)
    .map(({ event, date }) => ({
      id: event.id || date.toISOString(),
      page: event.page || '/',
      country: countryName(event.country || 'Unknown', displayNames),
      viewedAt: date.toISOString(),
      localHour: Number.isInteger(event.localHour) ? event.localHour : null,
      timezone: event.timezone || '',
      device: event.device || '',
      browser: event.browser || '',
      isBot: isBot(event),
      referrer: event.referrer || 'Direct',
    }));

  const firstView = list.length ? list.reduce((min, item) => (item.date < min ? item.date : min), list[0].date) : null;
  const lastView = list.length ? list.reduce((max, item) => (item.date > max ? item.date : max), list[0].date) : null;

  return {
    total: list.length,
    human: human.length,
    bots: list.length - human.length,
    uniqueVisitors: uniqueVisitors.size,
    uniqueVisitors30Days: uniqueVisitors30Days.size,
    sessions: sessions.size,
    firstView: firstView ? firstView.toISOString() : null,
    lastView: lastView ? lastView.toISOString() : null,
    last30Days: daily.reduce((sum, day) => sum + day.views, 0),
    last7Days: daily.slice(-7).reduce((sum, day) => sum + day.views, 0),
    today: daily.at(-1)?.views || 0,
    pages: [...pages].map(([page, entry]) => ({
      page,
      count: entry.human,
      views: entry.human,
      allViews: entry.views,
      unique: entry.unique.size,
    })).sort((a, b) => b.views - a.views),
    countries: [...countries].map(([country, entry]) => ({
      country,
      count: entry.views,
      views: entry.views,
      unique: entry.unique.size,
    })).sort((a, b) => b.views - a.views),
    daily,
    hourly: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      views: hours.get(hour) || 0,
      unique: 0,
    })),
    referrers: [...referrers].map(([referrer, count]) => ({ referrer, count })).sort((a, b) => b.count - a.count).slice(0, 6),
    recent,
  };
}

module.exports = { summarizeViews };
