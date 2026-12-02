'use strict';

const crypto = require('crypto');

const COOKIE_NAME = 'scanr_admin';
const SESSION_SECONDS = 8 * 60 * 60;

function authSecret() {
  return process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || '';
}

function sign(expiry) {
  return crypto.createHmac('sha256', authSecret()).update(String(expiry)).digest('base64url');
}

function isSecure(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https';
  return Boolean(process.env.VERCEL);
}

function sessionCookie(req) {
  const expiry = Date.now() + SESSION_SECONDS * 1000;
  const value = `${expiry}.${sign(expiry)}`;
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${isSecure(req) ? '; Secure' : ''}`;
}

function clearCookie(req) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isSecure(req) ? '; Secure' : ''}`;
}

function parseCookies(header) {
  return Object.fromEntries(
    String(header || '')
      .split(';')
      .map((part) => part.trim().split(/=(.*)/s).slice(0, 2))
      .filter(([key, value]) => key && value !== undefined)
      .map(([key, value]) => {
        try { return [key, decodeURIComponent(value)]; } catch { return [key, '']; }
      })
  );
}

function isAuthenticated(req) {
  if (!authSecret()) return false;
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token) return false;

  const [expiryRaw, signature] = token.split('.');
  const expiry = Number(expiryRaw);
  if (!Number.isFinite(expiry) || expiry < Date.now() || !signature) return false;

  const expected = sign(expiry);
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function passwordMatches(supplied) {
  const expected = String(process.env.ADMIN_PASSWORD || '');
  if (!expected) return false;

  const suppliedBuf = Buffer.from(String(supplied || ''));
  const expectedBuf = Buffer.from(expected);
  return suppliedBuf.length === expectedBuf.length && crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}

module.exports = {
  COOKIE_NAME,
  SESSION_SECONDS,
  authSecret,
  sessionCookie,
  clearCookie,
  isAuthenticated,
  passwordMatches,
};
