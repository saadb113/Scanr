'use strict';

// SYS-28: password policy shared by admin bootstrap seeding and password rotation.

const MIN_LENGTH = 12;
const MAX_LENGTH = 128;
const WEAK_PATTERNS = [/^password/i, /^admin/i, /^scanr/i, /^qwerty/i, /^123456/, /^letmein/i, /^welcome/i];

// Throws Error with a clear, user-facing message when the password is too weak.
function assertStrongPassword(password, { email = '' } = {}) {
    const pw = typeof password === 'string' ? password : '';
    if (pw.length < MIN_LENGTH) throw new Error(`Password must be at least ${MIN_LENGTH} characters long.`);
    if (pw.length > MAX_LENGTH) throw new Error(`Password must be at most ${MAX_LENGTH} characters long.`);
    if (!/[a-z]/.test(pw)) throw new Error('Password must include a lowercase letter.');
    if (!/[A-Z]/.test(pw)) throw new Error('Password must include an uppercase letter.');
    if (!/[0-9]/.test(pw)) throw new Error('Password must include a number.');
    if (!/[^A-Za-z0-9]/.test(pw)) throw new Error('Password must include a symbol.');
    if (WEAK_PATTERNS.some((re) => re.test(pw))) throw new Error('Password is too common or predictable. Choose a stronger password.');
    const local = String(email || '').toLowerCase().split('@')[0];
    if (local && local.length >= 3 && pw.toLowerCase().includes(local)) {
        throw new Error('Password must not contain the account email name.');
    }
    return true;
}

// Validate the env bootstrap values. Returns null when seeding is not requested
// (either env var missing); throws a clear Error for an invalid email or weak password.
function evaluateAdminSeed(env = {}, assertPassword = assertStrongPassword) {
    const email = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
    const password = env.ADMIN_PASSWORD;
    if (!email || !password) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('ADMIN_EMAIL is not a valid email address.');
    assertPassword(String(password), { email });
    return { email, password: String(password) };
}

// Change a signed-in user's password after verifying the current one. Clears the
// forced-rotation flag. `User`/`bcrypt` are injectable so tests can use fakes.
async function changePasswordForUser({ User, bcrypt, userId, currentPassword, newPassword }) {
    const user = await User.findById(userId).lean();
    if (!user) throw new Error('Not authenticated');
    const current = typeof currentPassword === 'string' ? currentPassword : '';
    const next = typeof newPassword === 'string' ? newPassword : '';
    if (!current || !next) throw new Error('Current password and new password are required.');
    if (!(await bcrypt.compare(current, user.password))) throw new Error('Current password is incorrect.');
    assertStrongPassword(next, { email: user.email || '' });
    if (await bcrypt.compare(next, user.password)) throw new Error('The new password must be different from the current password.');
    const hash = await bcrypt.hash(next, 10);
    // SYS-05: revoke every other session — bump sessionVersion and rotate the
    // single-session token. The caller stamps its own session with the new
    // values so the user who changed the password stays signed in.
    const crypto = require('crypto');
    const sessionToken = crypto.randomUUID();
    const sessionVersion = (Number(user.sessionVersion) || 0) + 1;
    await User.updateOne({ _id: user._id }, { $set: { password: hash, mustChangePassword: false, passwordChangedAt: new Date(), sessionVersion, activeSessionToken: sessionToken, activeSessionAt: new Date() } });
    return { ok: true, sessionVersion, sessionToken };
}

module.exports = { MIN_LENGTH, MAX_LENGTH, assertStrongPassword, evaluateAdminSeed, changePasswordForUser };
