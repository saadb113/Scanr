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
        onboarding: user.onboarding || { required: false, completed: true },
        createdAt: user.createdAt || null,
        activeMode: settings?.activeMode === 'forex' ? 'forex' : 'crypto',
        profilePicture: settings?.profilePicture || '',
        displayName: settings?.displayName || '',
    };
    return out;
}

module.exports = { sessionTokenProblem, publicUserDto };
