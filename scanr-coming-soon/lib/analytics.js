'use strict';

const crypto = require('node:crypto');
const { getClientIp } = require('./http');

const PAGES = new Set(['/', '/features', '/about', '/privacy']);
const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|pingdom|uptime|monitor|statuscake|site24x7|newrelic|datadog|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|undici|facebookexternalhit|meta-externalagent|slackbot|discordbot|telegrambot|whatsapp|skypeuripreview|vercelbot|googlebot|bingbot|yandex|baidu|duckduckbot|applebot|semrush|ahrefs|mj12|dotbot|petalbot|gptbot|claude|ccbot|perplexity|amazonbot|bytespider/i;

function cleanString(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function validPage(value) {
  const page = cleanString(value, 32);
  return PAGES.has(page) ? page : '';
}

function validVisitorId(value) {
  const id = cleanString(value, 80);
  return /^[A-Za-z0-9_-]{10,80}$/.test(id) ? id : '';
}

function validSessionId(value) {
  const id = cleanString(value, 80);
  return /^[A-Za-z0-9_-]{10,80}$/.test(id) ? id : '';
}

function validTimezone(value) {
  const zone = cleanString(value, 60);
  return /^[A-Za-z0-9_+\-/]{2,60}$/.test(zone) ? zone : '';
}

function validLocalHour(value) {
  const hour = Number(value);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

function validLocalDate(value) {
  const date = cleanString(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf()) ? null : date;
}

function detectBot({ userAgent, webdriver } = {}) {
  if (webdriver === true || webdriver === 'true') return true;
  return BOT_RE.test(String(userAgent || ''));
}

function detectDevice(userAgent) {
  const ua = String(userAgent || '');
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return 'tablet';
  if (/Mobi|Android|iPhone|iPod|Windows Phone/i.test(ua)) return 'mobile';
  return 'desktop';
}

function detectBrowser(userAgent) {
  const ua = String(userAgent || '');
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/Chrome\/|CriOS/i.test(ua)) return 'Chrome';
  if (/Firefox\/|FxiOS/i.test(ua)) return 'Firefox';
  if (/Safari\//i.test(ua)) return 'Safari';
  return 'Other';
}

function normalizeReferrer(value) {
  const raw = cleanString(value, 500);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.origin.slice(0, 120);
  } catch {
    return '';
  }
}

function fallbackVisitorId(req, userAgent) {
  const salt = process.env.ANALYTICS_SALT || 'scanr-analytics-v1';
  const ip = getClientIp(req);
  if (!ip) return '';
  return `h_${crypto.createHash('sha256').update(`${salt}|${ip}|${userAgent}`).digest('hex').slice(0, 24)}`;
}

function buildView(req, body, { country } = {}) {
  const page = validPage(body.page);
  if (!page) return null;

  const userAgent = cleanString(req.headers['user-agent'], 400);
  const visitorId = validVisitorId(body.visitorId)
    || validVisitorId(req.headers['x-scanr-visitor'])
    || fallbackVisitorId(req, userAgent);
  const sessionId = validSessionId(body.sessionId) || validSessionId(req.headers['x-scanr-session']) || '';
  const referrer = normalizeReferrer(body.referrer || req.headers.referer || req.headers.referrer);
  const timezone = validTimezone(body.timezone);
  const localHour = validLocalHour(body.localHour);
  const localDate = validLocalDate(body.localDate);
  const isBot = detectBot({ userAgent, webdriver: body.webdriver });

  return {
    page,
    country: country || 'Unknown',
    visitorId,
    sessionId,
    isBot,
    userAgent,
    referrer,
    device: detectDevice(userAgent),
    browser: detectBrowser(userAgent),
    timezone: timezone || '',
    localHour,
    localDate,
    language: cleanString(body.language, 24),
  };
}

module.exports = {
  PAGES,
  buildView,
  detectBot,
  detectBrowser,
  detectDevice,
  normalizeReferrer,
  validPage,
};
