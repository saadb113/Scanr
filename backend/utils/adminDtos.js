'use strict';

// Admin listing helpers [SYS-12]: bounded pagination/search, allow-listed DTOs and
// currency-correct revenue aggregation. Raw secrets/session tokens/IP lists never leave here.

const secretHash = require('./secretHash');

function parsePaging(query = {}, { defaultLimit = 50, maxLimit = 200 } = {}) {
    const pageRaw = Number.parseInt(query.page, 10);
    const limitRaw = Number.parseInt(query.limit, 10);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const limit = Math.min(maxLimit, Math.max(1, Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : defaultLimit));
    const search = String(query.search || query.q || '').trim().slice(0, 120);
    return { page, limit, skip: (page - 1) * limit, search };
}

function escapeRegex(s) { return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function maskTail(value, visible = 4) {
    const s = String(value || '');
    if (!s) return '';
    if (s.length <= visible) return '••••';
    return `••••${s.slice(-visible)}`;
}

function maskIp(ip) {
    const s = String(ip || '').trim();
    if (!s) return '';
    // Keep network hint only: 203.0.113.x style masking for IPv4, full mask for IPv6.
    if (s.includes(':')) return '••••••••';
    const parts = s.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
    return '••••';
}

function publicAdminUser(u) {
    if (!u) return null;
    return {
        _id: u._id,
        firstName: u.firstName || '',
        lastName: u.lastName || '',
        email: u.email || '',
        phone: u.phone || '',
        role: u.role || 'user',
        licenseStatus: u.licenseStatus || 'inactive',
        // SYS-01: user.licenseKey is a SHA-256 digest — never mask/return the digest itself.
        // Legacy pre-migration plaintext rows still display their last 4 chars only.
        licenseKeyMasked: u.licenseKeyMasked
            || (u.licenseKey && !secretHash.isSecretHash(u.licenseKey) ? maskTail(u.licenseKey, 4) : ''),
        hasLicense: Boolean(u.licenseKey),
        licenseActivatedAt: u.licenseActivatedAt || null,
        licenseExpiresAt: u.licenseExpiresAt || null,
        suspiciousActivity: Boolean(u.suspiciousActivity),
        lastLogin: u.lastLogin || null,
        lastIpMasked: maskIp(u.lastIp),
        loginCount: Array.isArray(u.loginHistory) ? u.loginHistory.length : 0,
        onboarding: u.onboarding ? {
            required: Boolean(u.onboarding.required), completed: Boolean(u.onboarding.completed),
            tradingFocus: u.onboarding.tradingFocus || '', experience: u.onboarding.experience || '', goal: u.onboarding.goal || '',
            accountChoice: u.onboarding.accountChoice || '', completedAt: u.onboarding.completedAt || null,
        } : null,
        createdAt: u.createdAt || null,
    };
}

// C5: admin user-detail DTO — same allow-list discipline as the list DTO,
// plus the detail-only fields the admin UI needs, sanitized. NEVER includes
// password/session tokens, license key/digest, TOTP secrets or recovery
// hashes, reset/verify token hashes, raw IPs, raw device fingerprints or the
// raw login/blocked history (bounded, masked summaries only).
function publicAdminUserDetail(u) {
    if (!u) return null;
    const base = publicAdminUser(u);
    const history = Array.isArray(u.loginHistory) ? u.loginHistory.slice(-20) : [];
    const blocked = Array.isArray(u.blockedAttempts) ? u.blockedAttempts.slice(-20) : [];
    return {
        ...base,
        onboarding: u.onboarding ? {
            ...base.onboarding,
            source: u.onboarding.source || '',
            sourceOther: u.onboarding.sourceOther || '',
        } : null,
        emailVerified: Boolean(u.emailVerifiedAt),
        emailVerificationRequired: Boolean(u.emailVerificationRequired) && !u.emailVerifiedAt,
        mfaEnabled: Boolean(u.totpEnabledAt),
        mustChangePassword: Boolean(u.mustChangePassword),
        passwordChangedAt: u.passwordChangedAt || null,
        activeSessionAt: u.activeSessionAt || null,
        hasDeviceFingerprint: Boolean(u.deviceFingerprint),
        deviceFingerprintMasked: u.deviceFingerprint ? maskTail(u.deviceFingerprint, 4) : '',
        loginHistory: history.map((h) => ({
            timestamp: h?.timestamp || null,
            ipMasked: maskIp(h?.ip),
            userAgent: String(h?.userAgent || '').slice(0, 120),
            fingerprintMatch: Boolean(h?.fingerprintMatch),
        })),
        blockedAttempts: blocked.map((b) => ({
            timestamp: b?.timestamp || null,
            ipMasked: maskIp(b?.ip),
            fingerprintMasked: b?.fingerprint ? maskTail(b.fingerprint, 4) : '',
        })),
        blockedCount: Array.isArray(u.blockedAttempts) ? u.blockedAttempts.length : 0,
        updatedAt: u.updatedAt || null,
    };
}

function publicAdminContact(c) {
    if (!c) return null;
    return { _id: c._id, name: c.name || '', email: c.email || '', phone: c.phone || '', message: c.message || '', read: Boolean(c.read), createdAt: c.createdAt || null };
}

function publicAdminLicense(l) {
    if (!l) return null;
    const activated = l.activatedByUserId && typeof l.activatedByUserId === 'object'
        ? { _id: l.activatedByUserId._id, firstName: l.activatedByUserId.firstName || '', lastName: l.activatedByUserId.lastName || '', email: l.activatedByUserId.email || '' }
        : l.activatedByUserId || null;
    const displayKey = l.licenseKeyMasked
        || (l.licenseKey && !secretHash.isSecretHash(l.licenseKey) ? `SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-${String(l.licenseKey).trim().slice(-4)}` : '');
    return {
        // SYS-01: never expose the stored digest; `licenseKey` here is the display mask.
        _id: l._id, licenseKey: displayKey, licenseKeyTail: l.licenseKeyTail || '', buyerName: l.buyerName || '', buyerContact: l.buyerContact || '',
        purchaseDate: l.purchaseDate || null, price: Number(l.price) || 0, currency: String(l.currency || 'USD').toUpperCase(),
        notes: l.notes || '', status: l.status || 'inactive', activatedByUserId: activated,
        activatedAt: l.activatedAt || null, expiresAt: l.expiresAt || null, transferCount: Number(l.transferCount) || 0,
        maxTransfers: Number(l.maxTransfers) || 0, deviceLocked: Boolean(l.deviceFingerprint), createdAt: l.createdAt || null,
    };
}

function monthKey(d) { const dt = new Date(d); return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`; }

// Revenue grouped strictly by currency — never sum USD + PKR into one number.
function revenueSummary(licenses) {
    const byCurrency = {};
    let total = 0; let active = 0; let inactive = 0; let suspended = 0;
    for (const l of licenses || []) {
        total += 1;
        if (l.status === 'active') active += 1; else if (l.status === 'suspended') suspended += 1; else inactive += 1;
        const cur = String(l.currency || 'USD').toUpperCase();
        if (!byCurrency[cur]) byCurrency[cur] = { currency: cur, count: 0, revenue: 0, active: 0, inactive: 0, suspended: 0, monthly: {} };
        const bucket = byCurrency[cur];
        bucket.count += 1;
        bucket.revenue = Number((bucket.revenue + (Number(l.price) || 0)).toFixed(2));
        if (l.status === 'active') bucket.active += 1; else if (l.status === 'suspended') bucket.suspended += 1; else bucket.inactive += 1;
        if (l.purchaseDate) {
            const mk = monthKey(l.purchaseDate);
            if (!bucket.monthly[mk]) bucket.monthly[mk] = { count: 0, revenue: 0 };
            bucket.monthly[mk].count += 1;
            bucket.monthly[mk].revenue = Number((bucket.monthly[mk].revenue + (Number(l.price) || 0)).toFixed(2));
        }
    }
    const revenueByCurrency = {};
    for (const [cur, b] of Object.entries(byCurrency)) revenueByCurrency[cur] = b.revenue;
    const usd = byCurrency.USD || { revenue: 0, monthly: {} };
    return {
        total, active, inactive, suspended,
        // Backward-compatible USD-only totals (UI displays $), plus explicit per-currency data.
        revenue: usd.revenue,
        revenueByCurrency,
        byCurrency,
        monthly: usd.monthly,
        monthlyByCurrency: Object.fromEntries(Object.entries(byCurrency).map(([c, b]) => [c, b.monthly])),
    };
}

module.exports = { parsePaging, escapeRegex, maskTail, maskIp, publicAdminUser, publicAdminUserDetail, publicAdminContact, publicAdminLicense, revenueSummary };
