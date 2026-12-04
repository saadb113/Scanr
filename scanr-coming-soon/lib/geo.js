'use strict';

const { getClientIp } = require('./http');

function isPrivateIp(ip) {
  const value = String(ip || '').replace(/^::ffff:/, '');
  if (!value) return true;
  if (value.includes(':')) {
    return value === '::1' || value === '::' || /^f[cd]/i.test(value) || /^fe[89ab]/i.test(value) || /^2001:db8:/i.test(value);
  }
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127);
}

function countryFromRequest(req) {
  const candidates = [
    req.headers['x-vercel-ip-country'],
    req.headers['cf-ipcountry'],
    req.headers['cloudfront-viewer-country'],
  ];
  for (const value of candidates) {
    const header = String(value || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(header) && header !== 'XX') return header;
  }

  const ip = getClientIp(req);
  if (isPrivateIp(ip)) return 'Development';
  return 'Unknown';
}

module.exports = { countryFromRequest, isPrivateIp };
