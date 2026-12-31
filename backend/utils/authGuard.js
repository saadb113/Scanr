'use strict';

// Fail-closed single-session validation + safe /api/auth/me DTO [SYS-07].
// For non-admin users BOTH the session token and the user's activeSessionToken
// must be present and equal. Missing tokens are treated as an invalid legacy
// session (force re-login), never as "skip the check".
function sessionTokenProblem(user, sessionToken) {
    if (!user) return { status: 401, reason: 'user_not_found' };
    if (user.role === 'admin') return null; // admin bypass is explicit and documented (single-session not enforced for admins)
    if (!sessionToken) return { status: 401, reason: 'reauth_required' };
    if (!user.activeSessionToken) return { status: 401, reason: 'reauth_required' };
    if (String(user.activeSessionToken) !== String(sessionToken)) return { status: 401, reason: 'session_replaced' };
    return null;
}

// SYS-05: session revocation on password change/reset. sessionVersion is
// bumped in the DB; every session stamped with an older version is revoked —
// including admin sessions (which bypass single-session token enforcement).
// Legacy sessions carry no version and count as version 0, so they survive
// until the first password change bumps the version past them.
function sessionVersionProblem(user, sessionVersion) {
    if (!user) return { status: 401, reason: 'user_not_found' };
    const current = Number(user.sessionVersion) || 0;
    const stamped = Number(sessionVersion) || 0;
    if (stamped !== current) return { status: 401, reason: 'session_revoked' };
    return null;
}

// SYS-28: while a password change is required, only these auth endpoints
// stay reachable (shared by requireAuth/requireActiveAuth/requireAdmin).
function passwordChangeAllowed(url) {
    const path = String(url || '').split('?')[0];
    return path === '/api/auth/change-password' || path === '/api/auth/logout'
        || path === '/api/auth/me' || path === '/api/auth/session-check';
}

// C4: pre-mount admin routes must not bypass session revocation. This runs
// exactly the checks normal auth runs — single-session token (with its
// documented admin bypass), sessionVersion revocation (which DOES apply to
// admins, SYS-05) and mustChangePassword forced rotation (SYS-28) — so a
// revoked/bootstrap admin session is rejected on the admin API too.
function adminSessionProblem(user, session = {}, url = '') {
    if (!user) return { status: 401, reason: 'user_not_found' };
    const problem = sessionTokenProblem(user, session?.sessionToken)
        || sessionVersionProblem(user, session?.sessionVersion);
    if (problem) return problem;
    if (user.mustChangePassword && !passwordChangeAllowed(url)) {
        return { status: 403, reason: 'must_change_password' };
    }
    return null;
}

// Explicit allow-list DTO for /api/auth/me. Never includes password/hash, session
// tokens, license key, IPs, device fingerprints, login history or referral internals.
function publicUserDto(user, settings = null) {
    if (!user) return null;
    const out = {
        _id: user._id,
        id: user._id ? String(user._id) : undefined,
        firstName: settings?.firstName || user.firstName || '',
        lastName: settings?.lastName || user.lastName || '',
        email: user.email || '',
        phone: user.phone || '',
        role: user.role || 'user',
        licenseStatus: user.licenseStatus || 'inactive',
        licenseActivatedAt: user.licenseActivatedAt || null,
        licenseExpiresAt: user.licenseExpiresAt || null,
        suspiciousActivity: Boolean(user.suspiciousActivity),
        emailVerified: Boolean(user.emailVerifiedAt) || !user.emailVerificationRequired,
        emailVerificationRequired: Boolean(user.emailVerificationRequired) && !user.emailVerifiedAt,
        mfaEnabled: Boolean(user.totpEnabledAt),
        onboarding: user.onboarding || { required: false, completed: true },
        createdAt: user.createdAt || null,
        activeMode: settings?.activeMode === 'forex' ? 'forex' : 'crypto',
        profilePicture: settings?.profilePicture || '',
        displayName: settings?.displayName || '',
    };
    return out;
}

module.exports = { sessionTokenProblem, sessionVersionProblem, passwordChangeAllowed, adminSessionProblem, publicUserDto };
