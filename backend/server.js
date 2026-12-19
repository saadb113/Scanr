const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express  = require('express');
const http     = require('http');
const session  = require('express-session');
const bcrypt   = require('bcrypt');
const cors     = require('cors');
const { Server } = require('socket.io');
const { connectDB } = require('./db');
const tgBot = require('./telegramBot');
const {
    User, License, AppSettings,
    Settings, Watchlist, FilterVis, PosSettings,
    Drawings, KimiSettings, KimiCache, BybitStore, BinanceStore,
    AgentSettings, AgentSession, AgentTrade, AgentState,
    FundedChallenge, ChallengeTrade, Contact,
    Strategy, BotTrade, PriceAlert, AiProvider, AiUsage,
} = require('./models');
const autopilot      = require('./autopilot');
const dayAgent       = require('./dayAgent');
const strategyRoutes = require('./strategy_routes');
const indicatorRoutes = require('./indicator_routes');
const calendarRoutes = require('./calendar_routes');
const unlockSync = require('./unlockSync');
const newsSync = require('./newsSync');
const macroSchedule = require('./macroSchedule');
const journalRoutes = require('./journal_routes');
const copilotRoutes = require('./copilot_routes');
const journalSync  = require('./journal_sync');
const journalBot   = require('./journal_bot');
const backtestRoutes = require('./backtest_routes');
const strategyBacktestRoutes = require('./strategyBacktestRoutes');
const strategyBot    = require('./strategyBot');
const tradingViewWebhook = require('./tradingViewWebhook');
const binanceApi     = require('./binance');
const credentials    = require('./utils/credentials');
const { validateOutboundUrl, isDiscordWebhookUrl, createRateLimiter } = require('./utils/security');
const { MongoSessionStore, ensureSessionIndexes } = require('./utils/sessionStore');
const { sendDiscordAlert, orderSummaryEmbed, priceAlertEmbed } = require('./discordNotifier');
const { sendTelegramMessage, orderSummaryText, priceAlertText } = require('./telegramNotifier');
const { testAIProvider }                                    = require('./aiAnalysis');
const { buildMarketContext }                                   = require('./aiMarketContext');
const {
    chatCompletion:  chatWithProvider,
    listModels:      listProviderModels,
    testProvider:    testProviderConnection,
} = require('./aiProviders');

const app        = express();
const httpServer = http.createServer(app);
const PORT  = process.env.PORT || 3000;
const USER  = 'default';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
// Frontend origin(s) allowed to call this API cross-origin (Vercel frontend
// talking to this Render backend). Comma-separated for multiple (e.g. a
// preview deployment URL alongside the production one). Same-origin/local
// dev (Vite proxy) never needs this — it's only for split hosting.
const ALLOWED_ORIGINS = (process.env.FRONTEND_URL || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
// Local/LAN/Tailscale origins for dev (includes CGNAT 100.64.0.0/10 used by Tailscale).
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)(:\d+)?$/i;
const REQUEST_MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// In production, reflecting any origin while allowing credentials is a real
// CSRF-style hole — only do that in local dev (convenient, and same-origin
// requests don't hit CORS at all anyway). Production with no FRONTEND_URL
// configured just has cross-origin calls denied, same-origin unaffected.
const corsOptions = {
    origin(origin, cb) { cb(null, isAllowedCorsOrigin(origin)); },
    credentials: true,
};
if (IS_PRODUCTION && !ALLOWED_ORIGINS.length) {
    console.warn('[CORS] FRONTEND_URL is not set — cross-origin requests will be denied.');
}

// Only explicit FRONTEND_URL origins (production) and local dev origins are
// allowed. Never reflect an arbitrary Origin together with credentials.
function isAllowedCorsOrigin(origin) {
    if (!origin) return true; // same-origin requests, curl, server-to-server
    if (ALLOWED_ORIGINS.includes(origin)) return true;
    return !IS_PRODUCTION && LOCAL_ORIGIN_RE.test(origin);
}

// Security headers on every response (no extra dependency needed).
app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    if (IS_PRODUCTION) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    next();
});

// Render terminates TLS in front of this app, so trust its proxy headers —
// required for `cookie.secure` below to work correctly.
if (IS_PRODUCTION) app.set('trust proxy', 1);

const io = new Server(httpServer, { cors: corsOptions });
dayAgent.setIO(io);
strategyBot.setIO(io);

app.use(cors(corsOptions));
app.use(express.json({ limit: '4mb' }));

// Gzip JSON responses to browsers that accept it. Large payloads (the Economic
// Calendar's event list is ~900 KB of JSON, journal/bot-trade histories tens of
// KB) shrink roughly 10–20× on the wire, which matters most on remote backends
// (Render) and mobile connections. Implemented on res.json only, so streaming
// and non-JSON routes are untouched; responses under 1 KB stay uncompressed.
const zlib = require('zlib');
app.use((req, res, next) => {
    if (!/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) return next();
    const sendJson = res.json.bind(res);
    res.json = (body) => {
        try {
            if (res.headersSent || res.getHeader('Content-Encoding')) return sendJson(body);
            const buf = Buffer.from(JSON.stringify(body === undefined ? null : body));
            if (buf.length < 1024) return sendJson(body);
            zlib.gzip(buf, { level: 6 }, (err, zipped) => {
                if (err || res.headersSent) return sendJson(body);
                res.setHeader('Content-Encoding', 'gzip');
                res.setHeader('Vary', 'Accept-Encoding');
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.setHeader('Content-Length', zipped.length);
                res.end(zipped);
            });
        } catch (e) {
            return sendJson(body);
        }
        return undefined;
    };
    next();
});
// TradingView alerts may arrive as JSON or plain text.
app.use(express.text({ type: 'text/plain', limit: '8kb' }));
// Session cookie policy. SameSite=None + Secure is correct for a cross-origin
// frontend, but a same-origin proxy (e.g. Vercel rewrites -> backend) can use
// Lax so the cookie is still set when the proxy does not forward the HTTPS
// protocol header. Override with COOKIE_SAMESITE / COOKIE_SECURE when needed.
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true'
    || (IS_PRODUCTION && process.env.COOKIE_SECURE !== 'false');
const COOKIE_SAME_SITE = process.env.COOKIE_SAMESITE || (IS_PRODUCTION ? 'none' : 'lax');
// Never fall back to a hard-coded session secret. Production refuses to boot
// without one; development uses an ephemeral secret (sessions reset on restart).
let SESSION_SECRET = String(process.env.SESSION_SECRET || '').trim();
if (!SESSION_SECRET || SESSION_SECRET === 'monty-fallback-secret' || SESSION_SECRET.length < 16) {
    if (IS_PRODUCTION) {
        console.error('FATAL: SESSION_SECRET must be set to a strong random value (16+ chars) in production.');
        process.exit(1);
    }
    console.warn('[session] SESSION_SECRET is missing or weak — using an ephemeral development secret.');
    SESSION_SECRET = crypto.randomBytes(32).toString('hex');
}
const sessionMW = session({
    // Persist logins in MongoDB so a backend restart (nodemon, deploy, crash)
    // does not sign everyone out.
    store:             new MongoSessionStore(),
    secret:            SESSION_SECRET,
    resave:            false,
    saveUninitialized: false,
    cookie: {
        maxAge:   7 * 24 * 60 * 60 * 1000,
        httpOnly: true,
        sameSite: COOKIE_SAME_SITE,
        secure:   COOKIE_SECURE,
    },
});
app.use(sessionMW);

// CSRF origin check for state-changing cookie-authenticated API calls.
// Browsers always send Origin on cross-site POST/PUT/PATCH/DELETE; reject any
// request whose Origin (or Referer fallback) is not our own host / frontend.
// The TradingView webhook is server-to-server and uses a URL token instead.
app.use((req, res, next) => {
    if (!REQUEST_MUTATING.has(req.method)) return next();
    if (!req.path.startsWith('/api/')) return next();
    if (req.path.startsWith('/api/webhook/tradingview/')) return next();
    const originHeader = String(req.headers.origin || '').trim();
    let origin = originHeader;
    if (!origin && req.headers.referer) {
        try { origin = new URL(req.headers.referer).origin; } catch (_) { origin = ''; }
    }
    if (!origin) return next(); // non-browser clients (curl, tests) don't send Origin
    let originHost = '';
    try { originHost = new URL(origin).host; } catch (_) { return res.status(403).json({ error: 'Cross-site request blocked' }); }
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (isAllowedCorsOrigin(origin) || originHost.toLowerCase() === host) return next();
    return res.status(403).json({ error: 'Cross-site request blocked' });
});

// Share express-session with Socket.io so sockets know their userId
io.use((socket, next) => {
    const mockRes = { getHeader:()=>{}, setHeader:()=>{}, end:()=>{}, writeHead:()=>{}, on:()=>{}, once:()=>{}, removeListener:()=>{} };
    sessionMW(socket.request, mockRes, next);
});
io.on('connection', socket => {
    const uid = socket.request.session?.userId;
    if (uid) socket.join(uid);
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// Journal screenshots contain private trade data — require a signed-in session.
app.use('/uploads', (req, res, next) => {
    if (!req.session || !req.session.userId) return res.status(401).json({ error: 'Not authenticated' });
    next();
}, express.static(path.join(__dirname, 'uploads'), { index: false, dotfiles: 'deny' }));

// ── helper: upsert single-user doc ────────────────────────────────────────
async function upsert(Model, update, uid) {
    return Model.findOneAndUpdate(
        { userId: uid || USER },
        { $set: update },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
}

// ═══════════════════════════════════════════════════════════════
//  AUTH MIDDLEWARE
// ═══════════════════════════════════════════════════════════════

// Simple in-memory rate limiter: max 5 failed login attempts per IP per 15 min
const _loginAttempts = new Map();
function _checkRateLimit(ip) {
    const now = Date.now(), window = 15 * 60 * 1000, max = 5;
    if (_loginAttempts.size > 5000) {
        for (const [key, list] of _loginAttempts) {
            if (!list.length || now - list[list.length - 1] > window) _loginAttempts.delete(key);
        }
    }
    const list = (_loginAttempts.get(ip) || []).filter(t => now - t < window);
    _loginAttempts.set(ip, list);
    return list.length < max;
}
function _recordAttempt(ip) {
    const list = _loginAttempts.get(ip) || [];
    list.push(Date.now());
    _loginAttempts.set(ip, list);
}
const registerRateLimit = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, message: 'Too many sign-up attempts. Try again later.' })();
const licenseRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many license attempts. Try again in 15 minutes.' })();
const contactRateLimit = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 5, message: 'Too many messages. Try again shortly.' })();

// Requires logged-in session only (no license check)
function requireAuth(req, res, next) {
    if (!req.session.userId) {
        if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
        return res.redirect('/login');
    }
    req.appUserId = req.session.userId;
    next();
}

// Requires logged-in + active license (or admin)
async function requireActiveAuth(req, res, next) {
    // req.originalUrl (not req.path) because this is also mounted via
    // app.use('/api/', requireActiveAuth) — inside that middleware, req.path is
    // relative to the mount point (e.g. '/dashboard/summary'), which always failed
    // the '/api/' prefix check and silently redirected API callers to HTML pages
    // instead of returning JSON errors. req.originalUrl keeps the full request path.
    if (!req.session.userId) {
        if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
        return res.redirect('/login');
    }
    try {
        const user = await User.findById(req.session.userId).lean();
        if (!user) {
            req.session.destroy(() => {});
            if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
            return res.redirect('/login');
        }
        // Single-session enforcement: check session token (skip for admin)
        if (user.role !== 'admin' && req.session.sessionToken && user.activeSessionToken) {
            if (user.activeSessionToken !== req.session.sessionToken) {
                req.session.destroy(() => {});
                if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'session_ended', message: 'Your session was ended because your account was accessed from another location.' });
                return res.redirect('/login');
            }
        }
        req.appUserId = req.session.userId;
        req.appUser = user;
        if (user.role === 'admin') return next();
        if (user.licenseStatus === 'suspended') {
            if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'License suspended' });
            return res.redirect('/suspended');
        }
        if (user.licenseStatus === 'active' && user.licenseExpiresAt && new Date() > new Date(user.licenseExpiresAt)) {
            await Promise.all([
                User.findByIdAndUpdate(req.session.userId, { licenseStatus: 'suspended' }),
                License.findOneAndUpdate({ licenseKey: user.licenseKey }, { status: 'suspended' }),
            ]);
            if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'License expired' });
            return res.redirect('/suspended?reason=expired');
        }
        if (user.licenseStatus !== 'active') {
            if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'License not active' });
            return res.redirect('/license');
        }
        next();
    } catch (e) { res.status(500).json({ error: e.message }); }
}

// Requires admin role — verified against the database on every request so a
// demoted admin loses access immediately (session role alone can be stale).
function requireAdmin(req, res, next) {
    if (!req.session.userId) {
        if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'Admin only' });
        return res.redirect('/');
    }
    User.findById(req.session.userId).select('role').lean()
        .then((user) => {
            if (user && user.role === 'admin') {
                req.session.role = 'admin';
                return next();
            }
            return res.status(403).json({ error: 'Admin only' });
        })
        .catch(() => res.status(500).json({ error: 'Authorization check failed' }));
}

// Session regeneration helper (prevents session fixation on login/register).
function regenerateSession(req) {
    return new Promise((resolve, reject) => {
        req.session.regenerate((err) => (err ? reject(err) : resolve()));
    });
}

// ═══════════════════════════════════════════════════════════════
//  AUTH ROUTES  (no protection — public)
// ═══════════════════════════════════════════════════════════════

app.post('/api/auth/register', registerRateLimit, async (req, res) => {
    try {
        const { firstName, lastName, email, password } = req.body || {};
        if (typeof firstName !== 'string' || typeof lastName !== 'string'
            || typeof email !== 'string' || typeof password !== 'string') {
            return res.status(400).json({ error: 'All fields are required' });
        }
        const cleanFirst = firstName.trim().slice(0, 60);
        const cleanLast = lastName.trim().slice(0, 60);
        const cleanEmail = email.trim().toLowerCase();
        if (!cleanFirst || !cleanLast || !cleanEmail || !password)
            return res.status(400).json({ error: 'All fields are required' });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 254)
            return res.status(400).json({ error: 'Enter a valid email address' });
        if (password.length < 8 || password.length > 128)
            return res.status(400).json({ error: 'Password must be 8–128 characters' });
        const existing = await User.findOne({ email: cleanEmail });
        if (existing) return res.status(400).json({ error: 'An account with this email already exists' });
        const hash = await bcrypt.hash(password, 10);
        const sessionToken = crypto.randomUUID();
        const user = await User.create({
            firstName: cleanFirst,
            lastName:  cleanLast,
            email:     cleanEmail,
            password:  hash,
            activeSessionToken: sessionToken,
            activeSessionAt: new Date(),
        });
        await regenerateSession(req);
        req.session.userId = user._id.toString();
        req.session.role   = user.role;
        req.session.sessionToken = sessionToken;
        res.json({ ok: true });
    } catch (e) { console.error('[register]', e.message); res.status(500).json({ error: 'Could not create account' }); }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const ip          = req.ip || req.socket.remoteAddress || 'unknown';
        const userAgent   = String(req.headers['user-agent'] || '').slice(0, 300);
        if (!_checkRateLimit(ip))
            return res.status(429).json({ error: 'Too many login attempts. Try again in 15 minutes.' });
        const { email, password, deviceFingerprint } = req.body || {};
        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password)
            return res.status(400).json({ error: 'Email and password are required' });
        const user = await User.findOne({ email: email.trim().toLowerCase() });
        if (!user || !(await bcrypt.compare(password, user.password))) {
            _recordAttempt(ip);
            return res.status(401).json({ error: 'Invalid email or password' });
        }
        const fingerprint = typeof deviceFingerprint === 'string' ? deviceFingerprint.slice(0, 200) : '';
        // Generate new session token for single-session enforcement
        const sessionToken = crypto.randomUUID();
        // Build login history entry
        const fingerprintMatch = !user.deviceFingerprint || !fingerprint || user.deviceFingerprint === fingerprint;
        const histEntry = { ip, userAgent, timestamp: new Date(), fingerprint, fingerprintMatch };
        // Update user: session token, last login, login history (capped at 20)
        const updatedUser = await User.findByIdAndUpdate(user._id, {
            lastIp:              ip,
            lastLogin:           new Date(),
            activeSessionToken:  sessionToken,
            activeSessionAt:     new Date(),
            $push: { loginHistory: { $each: [histEntry], $slice: -20 } },
            $addToSet: { },
        }, { new: true }).lean();
        // Track IP on license
        if (user.licenseKey) {
            await License.findOneAndUpdate({ licenseKey: user.licenseKey }, { $addToSet: { ipHistory: ip } });
        }
        // Suspicious activity detection
        const allFingerprints = (updatedUser?.loginHistory || []).map(h => h.fingerprint).filter(Boolean);
        const uniqueFingerprints = new Set(allFingerprints);
        const licenseDoc = user.licenseKey ? await License.findOne({ licenseKey: user.licenseKey }).lean() : null;
        const uniqueIPs = (licenseDoc?.ipHistory || []).length;
        if (user.role !== 'admin' && (uniqueIPs > 5 || uniqueFingerprints.size >= 3)) {
            await User.findByIdAndUpdate(user._id, { suspiciousActivity: true });
        }
        // Rotate the session id before granting the logged-in identity
        // (prevents session fixation with a pre-set cookie).
        await regenerateSession(req);
        req.session.userId       = user._id.toString();
        req.session.role         = user.role;
        req.session.sessionToken = sessionToken;
        _loginAttempts.delete(ip);
        res.json({ ok: true, licenseStatus: user.licenseStatus, role: user.role });
    } catch (e) {
        console.error('[login]', e.message);
        res.status(500).json({ error: 'Could not sign in. Try again.' });
    }
});

app.post('/api/auth/logout', (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).select('-password -activeSessionToken').lean();
        if (!user) return res.json({});
        // Merge profile fields from Settings (profilePicture, displayName, and
        // name overrides saved via the profile settings form)
        const settings = await Settings.findOne({ userId: req.session.userId }).lean();
        if (settings) {
            if (settings.firstName)      user.firstName      = settings.firstName;
            if (settings.lastName)       user.lastName       = settings.lastName;
            if (settings.displayName)    user.displayName    = settings.displayName;
            if (settings.profilePicture) user.profilePicture = settings.profilePicture;
        }
        // Admins always have full platform access, regardless of what is stored
        // in the accountTier field (older admin docs predate that field).
        user.accountTier = user.role === 'admin' ? 'premium' : (user.accountTier || 'free');
        res.json(user);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/auth/session-check', async (req, res) => {
    const userId = req.session && req.session.userId;
    if (!userId) return res.status(401).json({ reason: 'no_session' });
    try {
        const user = await User.findById(userId).select('activeSessionToken role').lean();
        if (!user) return res.status(401).json({ reason: 'user_not_found' });
        if (user.role !== 'admin' && req.session.sessionToken && user.activeSessionToken) {
            if (user.activeSessionToken !== req.session.sessionToken) {
                return res.status(401).json({ reason: 'session_replaced' });
            }
        }
        res.json({ valid: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════
//  LICENSE ROUTES  (require login, not necessarily active)
// ═══════════════════════════════════════════════════════════════

app.post('/api/license/activate', licenseRateLimit, requireAuth, async (req, res) => {
    try {
        const { key, deviceFingerprint } = req.body || {};
        if (typeof key !== 'string' || !key.trim()) return res.status(400).json({ error: 'License key is required' });
        const normalizedKey = key.trim().toUpperCase();
        if (normalizedKey.length > 64) return res.status(400).json({ error: 'Invalid license key' });
        const fingerprint = typeof deviceFingerprint === 'string' ? deviceFingerprint.slice(0, 200) : '';
        const license = await License.findOne({ licenseKey: normalizedKey });
        if (!license)
            return res.status(400).json({ error: 'Invalid license key' });
        if (license.status === 'suspended')
            return res.status(400).json({ error: 'This license has been suspended. Contact admin.' });
        if (license.status === 'active')
            return res.status(400).json({ error: 'This license key is already in use' });
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        // Atomic claim: two accounts activating the same key at once can't both win.
        const claimed = await License.findOneAndUpdate(
            { _id: license._id, status: { $nin: ['active', 'suspended'] } },
            {
                $set: {
                    status:              'active',
                    activatedByUserId:   req.session.userId,
                    activatedAt:         new Date(),
                    deviceFingerprint:   fingerprint,
                },
                $addToSet: { ipHistory: ip },
            },
            { new: true }
        );
        if (!claimed) return res.status(400).json({ error: 'This license key is already in use' });
        await User.findByIdAndUpdate(req.session.userId, {
            licenseKey:          claimed.licenseKey,
            licenseStatus:       'active',
            licenseActivatedAt:  new Date(),
            licenseExpiresAt:    claimed.expiresAt || null,
            deviceFingerprint:   fingerprint,
        });
        req.session.licenseStatus = 'active';
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not activate license' }); }
});

app.get('/api/license/status', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).select('licenseStatus licenseKey').lean();
        res.json({ status: user?.licenseStatus || 'inactive', key: user?.licenseKey });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════
//  ADMIN ROUTES
// ═══════════════════════════════════════════════════════════════

app.get('/api/admin/licenses', requireAdmin, async (req, res) => {
    try {
        const licenses = await License.find()
            .populate('activatedByUserId', 'firstName lastName email')
            .sort({ createdAt: -1 }).lean();
        res.json(licenses);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/licenses/create', requireAdmin, async (req, res) => {
    try {
        const { buyerName, buyerContact, purchaseDate, price, currency, notes, expiresAmount, expiresUnit } = req.body;
        if (!buyerName || !buyerContact || !purchaseDate || price == null)
            return res.status(400).json({ error: 'buyerName, buyerContact, purchaseDate and price are required' });
        // Calculate expiry date if provided
        const unitMs  = { minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000, months: 2592000000 };
        const expiresAt = (expiresAmount && expiresUnit && unitMs[expiresUnit])
            ? new Date(Date.now() + parseInt(expiresAmount) * unitMs[expiresUnit])
            : null;
        // Generate SCAN-XXXX-XXXX-XXXX-XXXX
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        const seg   = () => Array.from({ length: 4 }, () => chars[crypto.randomInt(0, chars.length)]).join('');
        const key   = `SCAN-${seg()}-${seg()}-${seg()}-${seg()}`;
        const license = await License.create({
            licenseKey:   key,
            buyerName:    buyerName.trim(),
            buyerContact: buyerContact.trim(),
            purchaseDate: new Date(purchaseDate),
            price:        parseFloat(price),
            currency:     currency || 'USD',
            notes:        notes || '',
            expiresAt,
        });
        res.json({ ok: true, key, license });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/licenses/suspend/:id', requireAdmin, async (req, res) => {
    try {
        const license = await License.findByIdAndUpdate(req.params.id, { status: 'suspended' }, { new: true });
        if (license?.activatedByUserId)
            await User.findByIdAndUpdate(license.activatedByUserId, { licenseStatus: 'suspended' });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/licenses/reactivate/:id', requireAdmin, async (req, res) => {
    try {
        const license = await License.findByIdAndUpdate(req.params.id, { status: 'active' }, { new: true });
        if (license?.activatedByUserId)
            await User.findByIdAndUpdate(license.activatedByUserId, { licenseStatus: 'active' });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/licenses/transfer/:id', requireAdmin, async (req, res) => {
    try {
        const license = await License.findById(req.params.id);
        if (!license) return res.status(404).json({ error: 'Not found' });
        if (license.transferCount >= license.maxTransfers)
            return res.status(400).json({ error: `Transfer limit reached (${license.maxTransfers} transfers allowed). Contact admin directly to override.` });
        const oldFingerprint = license.deviceFingerprint;
        await License.findByIdAndUpdate(req.params.id, {
            deviceFingerprint: null,
            $inc: { transferCount: 1 },
            $push: { transferHistory: { date: new Date(), adminId: req.session.userId, oldFingerprint: oldFingerprint || '' } },
        });
        if (license.activatedByUserId)
            await User.findByIdAndUpdate(license.activatedByUserId, { deviceFingerprint: null });
        res.json({ ok: true, transferCount: license.transferCount + 1, maxTransfers: license.maxTransfers });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/licenses/:id', requireAdmin, async (req, res) => {
    try {
        const license = await License.findById(req.params.id);
        if (!license) return res.status(404).json({ error: 'Not found' });
        await License.findByIdAndDelete(req.params.id);
        // If the license was active, revoke the linked user's access immediately
        if (license.status === 'active' && license.activatedByUserId) {
            await User.findByIdAndUpdate(license.activatedByUserId, { licenseStatus: 'inactive', licenseKey: null });
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const users = await User.find().select('-password').sort({ createdAt: -1 }).lean();
        res.json(users);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users/suspend/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findByIdAndUpdate(req.params.id, { licenseStatus: 'suspended' }, { new: true });
        if (user?.licenseKey)
            await License.findOneAndUpdate({ licenseKey: user.licenseKey }, { status: 'suspended' });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users/reactivate/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findByIdAndUpdate(req.params.id, { licenseStatus: 'active' }, { new: true });
        if (user?.licenseKey)
            await License.findOneAndUpdate({ licenseKey: user.licenseKey }, { status: 'active' });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Change a user's account tier (free | premium). Admin accounts are always
// premium and cannot be downgraded through this endpoint.
app.post('/api/admin/users/:id/tier', requireAdmin, async (req, res) => {
    try {
        const { accountTier } = req.body;
        if (!['free', 'premium'].includes(accountTier))
            return res.status(400).json({ error: 'accountTier must be "free" or "premium"' });
        const user = await User.findById(req.params.id).select('role').lean();
        if (!user) return res.status(404).json({ error: 'Not found' });
        if (user.role === 'admin' && accountTier !== 'premium')
            return res.status(400).json({ error: 'Admin accounts always keep premium access' });
        await User.findByIdAndUpdate(req.params.id, { accountTier });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users/flag-suspicious/:id', requireAdmin, async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.params.id, { suspiciousActivity: true });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users/:id/clear-security-logs', requireAdmin, async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.params.id, {
            loginHistory: [],
            suspiciousActivity: false,
            blockedAttempts: []
        });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'Not found' });
        if (user.role === 'admin') return res.status(400).json({ error: 'Cannot delete admin accounts' });
        await User.findByIdAndDelete(req.params.id);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/users/:id/detail', requireAdmin, async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select('-password').lean();
        if (!user) return res.status(404).json({ error: 'Not found' });
        const license = user.licenseKey ? await License.findOne({ licenseKey: user.licenseKey }).lean() : null;
        const uniqueIPs  = new Set((license?.ipHistory || [])).size;
        const uniqueFps  = new Set((user.loginHistory || []).map(h => h.fingerprint).filter(Boolean)).size;
        res.json({ user, license, uniqueIPs, uniqueFingerprints: uniqueFps });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/users/:id/clear-device-lock', requireAdmin, async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.params.id, { deviceFingerprint: null });
        // Also clear on the associated license
        const user = await User.findById(req.params.id).select('licenseKey').lean();
        if (user?.licenseKey) await License.findOneAndUpdate({ licenseKey: user.licenseKey }, { deviceFingerprint: null });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/revenue', requireAdmin, async (req, res) => {
    try {
        const licenses = await License.find().lean();
        const total     = licenses.length;
        const revenue   = licenses.reduce((s, l) => s + (l.price || 0), 0);
        const active    = licenses.filter(l => l.status === 'active').length;
        const inactive  = licenses.filter(l => l.status === 'inactive').length;
        const suspended = licenses.filter(l => l.status === 'suspended').length;
        const monthly   = {};
        licenses.forEach(l => {
            if (!l.purchaseDate) return;
            const d   = new Date(l.purchaseDate);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            if (!monthly[key]) monthly[key] = { count: 0, revenue: 0, currency: l.currency || 'USD' };
            monthly[key].count++;
            monthly[key].revenue += l.price || 0;
        });
        res.json({ total, revenue, active, inactive, suspended, monthly });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/settings', requireAdmin, async (req, res) => {
    try {
        const docs = await AppSettings.find().lean();
        const obj  = {};
        docs.forEach(d => { obj[d.key] = d.value; });
        res.json(obj);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/settings', requireAdmin, async (req, res) => {
    try {
        const { whatsapp, appName, telegramBotToken } = req.body;
        await AppSettings.findOneAndUpdate({ key: 'whatsapp' }, { key: 'whatsapp', value: whatsapp || '' }, { upsert: true });
        await AppSettings.findOneAndUpdate({ key: 'appName'  }, { key: 'appName',  value: appName  || '' }, { upsert: true });
        if (telegramBotToken !== undefined) {
            await AppSettings.findOneAndUpdate({ key: 'telegramBotToken' }, { key: 'telegramBotToken', value: telegramBotToken.trim() }, { upsert: true });
            tgBot.stopTelegramPolling();
            tgBot.startTelegramPolling();
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Public: fetch WhatsApp number for license/suspended pages
app.get('/api/public/whatsapp', async (req, res) => {
    try {
        const doc = await AppSettings.findOne({ key: 'whatsapp' }).lean();
        res.json({ whatsapp: doc?.value || '' });
    } catch (e) { res.json({ whatsapp: '' }); }
});

// Public: fetch app name for all pages
app.get('/api/public/app-name', async (req, res) => {
    try {
        const doc = await AppSettings.findOne({ key: 'appName' }).lean();
        res.json({ appName: doc?.value || '' });
    } catch (e) { res.json({ appName: '' }); }
});

app.post('/api/public/contact', contactRateLimit, async (req, res) => {
    try {
        const { name, email, phone, message } = req.body || {};
        if (typeof name !== 'string' || typeof email !== 'string' || typeof message !== 'string'
            || !name.trim() || !email.trim() || !message.trim()) {
            return res.status(400).json({ error: 'Name, email and message are required.' });
        }
        if (name.trim().length > 120 || email.trim().length > 254 || message.trim().length > 4000) {
            return res.status(400).json({ error: 'One of the fields is too long.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            return res.status(400).json({ error: 'Enter a valid email address.' });
        }
        await Contact.create({
            name: name.trim(),
            email: email.trim().toLowerCase(),
            phone: typeof phone === 'string' ? phone.trim().slice(0, 40) : '',
            message: message.trim(),
        });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not send message' }); }
});

// ── Admin: contact form submissions ────────────────────────────
app.get('/api/admin/contacts', requireAdmin, async (req, res) => {
    try {
        const contacts = await Contact.find().sort({ createdAt: -1 }).lean();
        res.json(contacts);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/contacts/:id/read', requireAdmin, async (req, res) => {
    try {
        await Contact.findByIdAndUpdate(req.params.id, { read: true });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/contacts/:id', requireAdmin, async (req, res) => {
    try {
        await Contact.findByIdAndDelete(req.params.id);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Public TradingView alert endpoint. The random token in the URL is the
// credential; TradingView cannot send a session cookie.
app.post('/api/webhook/tradingview/:token', tradingViewWebhook.handleAlert);

// ═══════════════════════════════════════════════════════════════
//  ALL OTHER /api/* ROUTES REQUIRE ACTIVE AUTH
// ═══════════════════════════════════════════════════════════════
app.use('/api/', requireActiveAuth);
app.use('/api/indicators', indicatorRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/strategy', strategyRoutes);
app.use('/api/journal', journalRoutes);
app.use('/api/copilot', copilotRoutes);
app.use('/api/backtest/strategy', strategyBacktestRoutes);
app.use('/api/backtest', backtestRoutes);

// ─────────────────────────────────────────────────────────────
//  API ROUTES  (all protected by requireActiveAuth above)
// ─────────────────────────────────────────────────────────────

// ── TradingView webhook settings ──────────────────────────────
app.get('/api/tradingview/webhook', tradingViewWebhook.getConfig);
app.post('/api/tradingview/webhook', tradingViewWebhook.saveConfig);
app.post('/api/tradingview/webhook/rotate', tradingViewWebhook.rotateToken);

// ── Scanner settings ──────────────────────────────────────────
app.get('/api/settings', async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        res.json(doc || {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
const SETTINGS_WHITELIST = new Set(
    Object.keys(Settings.schema.paths).filter((k) => !['_id', 'userId', '__v', 'createdAt', 'updatedAt', 'appPassword'].includes(k))
);
app.post('/api/settings', async (req, res) => {
    try {
        const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
        const { appPassword, firstName, lastName, ...rest } = body;
        // Sync name to User model so /api/auth/me returns updated name
        const userUpdate = {};
        if (typeof firstName === 'string') userUpdate.firstName = firstName.trim().slice(0, 60);
        if (typeof lastName === 'string')  userUpdate.lastName = lastName.trim().slice(0, 60);
        if (Object.keys(userUpdate).length) {
            await User.findByIdAndUpdate(req.appUserId, userUpdate);
        }
        // Handle password change
        if (appPassword) {
            if (typeof appPassword !== 'string' || appPassword.length < 8 || appPassword.length > 128) {
                return res.status(400).json({ error: 'Password must be 8–128 characters' });
            }
            const hash = await bcrypt.hash(appPassword, 10);
            await User.findByIdAndUpdate(req.appUserId, { password: hash });
        }
        if (rest.discord && typeof rest.discord === 'object' && rest.discord.webhookUrl) {
            if (!isDiscordWebhookUrl(rest.discord.webhookUrl)) {
                return res.status(400).json({ error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/…).' });
            }
        }
        // Whitelist schema fields only — never let the body overwrite userId or
        // inject arbitrary paths/operators into the upsert.
        const settingsBody = {};
        for (const key of Object.keys(rest)) {
            if (SETTINGS_WHITELIST.has(key)) settingsBody[key] = rest[key];
        }
        if (typeof firstName === 'string') settingsBody.firstName = firstName.trim().slice(0, 60);
        if (typeof lastName === 'string') settingsBody.lastName = lastName.trim().slice(0, 60);
        await upsert(Settings, settingsBody, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not save settings' }); }
});
app.delete('/api/settings', async (req, res) => {
    try {
        await Settings.deleteOne({ userId: req.appUserId });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Watchlist ──────────────────────────────────────────────────
app.get('/api/watchlist', async (req, res) => {
    try {
        const doc = await Watchlist.findOne({ userId: req.appUserId }).lean();
        res.json(doc ? doc.symbols : []);
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/watchlist', async (req, res) => {
    try {
        await upsert(Watchlist, { symbols: req.body.symbols || [] }, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Filter visibility ──────────────────────────────────────────
app.get('/api/filter-vis', async (req, res) => {
    try {
        const doc = await FilterVis.findOne({ userId: req.appUserId }).lean();
        res.json(doc ? doc.state : {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/filter-vis', async (req, res) => {
    try {
        await upsert(FilterVis, { state: req.body }, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Position calculator settings ──────────────────────────────
app.get('/api/pos-settings', async (req, res) => {
    try {
        const doc = await PosSettings.findOne({ userId: req.appUserId }).lean();
        res.json(doc || {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/pos-settings', async (req, res) => {
    try {
        const raw = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
        const body = {};
        for (const key of ['capital', 'riskPerTrade', 'risk', 'feeRate', 'accountType']) {
            if (raw[key] !== undefined) body[key] = raw[key];
        }
        // Normalize: accept riskPerTrade or legacy risk field
        if (body.riskPerTrade == null && body.risk != null) body.riskPerTrade = body.risk;
        const doc = await upsert(PosSettings, body, req.appUserId);
        res.json({ ok: true, settings: doc });
    } catch (e) {
        console.error('[pos-settings] error:', e.message);
        res.status(500).json({ error: 'Could not save position settings' });
    }
});

// ── Chart drawings ─────────────────────────────────────────────
app.get('/api/drawings', async (req, res) => {
    try {
        const doc = await Drawings.findOne({ userId: req.appUserId }).lean();
        res.json(doc ? doc.drawings : {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
function isSafeObjectKey(value) {
    return typeof value === 'string'
        && /^[A-Za-z0-9._-]{1,24}$/.test(value)
        && !(value in Object.prototype)
        && value !== '__proto__';
}
app.post('/api/drawings/:sym/:tf', async (req, res) => {
    try {
        const { sym, tf } = req.params;
        if (!isSafeObjectKey(sym) || !isSafeObjectKey(tf)) return res.status(400).json({ error: 'Invalid symbol or timeframe' });
        const objs = req.body?.objs || [];
        const doc  = await Drawings.findOne({ userId: req.appUserId });
        const drawings = (doc && doc.drawings) ? { ...doc.drawings } : {};
        if (objs.length > 0) {
            if (!drawings[sym]) drawings[sym] = {};
            drawings[sym][tf] = objs;
        } else {
            if (drawings[sym]) {
                delete drawings[sym][tf];
                if (Object.keys(drawings[sym]).length === 0) delete drawings[sym];
            }
        }
        await upsert(Drawings, { drawings }, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/drawings/:sym/:tf', async (req, res) => {
    try {
        const { sym, tf } = req.params;
        if (!isSafeObjectKey(sym) || !isSafeObjectKey(tf)) return res.status(400).json({ error: 'Invalid symbol or timeframe' });
        const doc = await Drawings.findOne({ userId: req.appUserId });
        if (doc && doc.drawings) {
            const drawings = { ...doc.drawings };
            if (drawings[sym]) {
                delete drawings[sym][tf];
                if (Object.keys(drawings[sym]).length === 0) delete drawings[sym];
            }
            await upsert(Drawings, { drawings }, req.appUserId);
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/drawings/:sym', async (req, res) => {
    try {
        const { sym } = req.params;
        if (!isSafeObjectKey(sym)) return res.status(400).json({ error: 'Invalid symbol' });
        const doc = await Drawings.findOne({ userId: req.appUserId });
        if (doc && doc.drawings) {
            const drawings = { ...doc.drawings };
            delete drawings[sym];
            await upsert(Drawings, { drawings }, req.appUserId);
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/drawings', async (req, res) => {
    try {
        await upsert(Drawings, { drawings: {} }, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Kimi AI settings ───────────────────────────────────────────
app.get('/api/kimi-settings', async (req, res) => {
    try {
        const doc = await KimiSettings.findOne({ userId: req.appUserId }).lean();
        res.json(doc || {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/kimi-settings', async (req, res) => {
    try {
        const raw = (req.body && typeof req.body === 'object') ? req.body : {};
        const body = {};
        for (const key of ['apiKey', 'model', 'baseUrl']) {
            if (typeof raw[key] === 'string') body[key] = raw[key].trim().slice(0, 500);
        }
        if (body.baseUrl) {
            if (/[?#\\]/.test(body.baseUrl)) return res.status(400).json({ error: 'Base URL must not contain a query, fragment or backslash.' });
            const check = await validateOutboundUrl(body.baseUrl, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
            if (!check.ok) return res.status(400).json({ error: check.error });
        }
        await upsert(KimiSettings, body, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not save Kimi settings' }); }
});
app.post('/api/kimi-settings/test', async (req, res) => {
    try {
        const doc = await KimiSettings.findOne({ userId: req.appUserId }).lean();
        if (!doc?.apiKey) return res.json({ ok: false, error: 'No API key stored in database' });
        const maskedKey = doc.apiKey.slice(0, 6) + '…' + doc.apiKey.slice(-4);
        const base = (doc.baseUrl || 'https://api.moonshot.ai/v1').trim().replace(/\/+$/, '');
        const check = await validateOutboundUrl(base, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
        if (!check.ok) return res.json({ ok: false, error: check.error });
        const resp = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${doc.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: doc.model || 'moonshot-v1-8k',
                messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
                temperature: 0, max_tokens: 5,
            }),
        });
        if (!resp.ok) {
            const body = await resp.text().catch(() => '');
            return res.json({ ok: false, error: `Kimi API returned ${resp.status}`, maskedKey, detail: body.slice(0, 200) });
        }
        res.json({ ok: true, maskedKey, model: doc.model || 'moonshot-v1-8k', baseUrl: base });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Kimi AI cache ──────────────────────────────────────────────
app.get('/api/kimi-cache', async (req, res) => {
    try {
        const doc = await KimiCache.findOne({ userId: req.appUserId }).lean();
        res.json(doc ? doc.cache : {});
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/kimi-cache', async (req, res) => {
    try {
        const { key, value } = req.body || {};
        if (typeof key !== 'string' || !key.trim() || key.length > 200
            || key in Object.prototype || key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return res.status(400).json({ error: 'Invalid cache key' });
        }
        const doc   = await KimiCache.findOne({ userId: req.appUserId });
        const cache = (doc && doc.cache) ? { ...doc.cache } : {};
        cache[key]  = value;
        await upsert(KimiCache, { cache }, req.appUserId);
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: 'Could not save cache' }); }
});
app.delete('/api/kimi-cache', async (req, res) => {
    try {
        const { key } = req.body || {};
        if (key) {
            const doc   = await KimiCache.findOne({ userId: req.appUserId });
            const cache = (doc && doc.cache) ? { ...doc.cache } : {};
            delete cache[key];
            await upsert(KimiCache, { cache }, req.appUserId);
        } else {
            await upsert(KimiCache, { cache: {} }, req.appUserId);
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Bybit credentials ──────────────────────────────────────────
// Bybit integration has been removed — Scanr now trades only on Binance.
// Keep the old URLs closed with a clear 410 so stale clients cannot use them.
function bybitRetired(req, res) {
    res.status(410).json({ ok: false, error: 'Bybit integration has been removed. Use Binance.' });
}
app.all('/api/bybit-store', bybitRetired);
app.all('/api/bybit-store/*', bybitRetired);
app.all('/api/bybit/test', bybitRetired);
app.all('/api/bybit/*', bybitRetired);

// ── Binance credentials ───────────────────────────────────────
const BINANCE_SCOPES = new Set(['spot_futures', 'spot', 'futures']);

function normalizeBinanceScope(value, fallback = 'futures') {
    return BINANCE_SCOPES.has(value) ? value : fallback;
}

function binancePublicStatus(doc) {
    const masked = doc?.apiKeyMasked
        || binanceApi.maskApiKey(credentials.decrypt(doc?.apiKey || ''));
    return {
        connected: Boolean(doc?.connected && doc?.apiKey && doc?.apiSecret),
        scope: doc?.scope || 'futures',
        testnet: doc ? doc.testnet !== false : true,
        apiKeyMasked: masked || '',
        lastTestedAt: doc?.lastTestedAt || null,
        lastTestOk: doc?.lastTestOk ?? null,
        lastTestMessage: doc?.lastTestMessage || '',
    };
}

app.get('/api/binance-store', async (req, res) => {
    try {
        const doc = await BinanceStore.findOne({ userId: req.appUserId }).lean();
        res.json(binancePublicStatus(doc));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/settings/binance/save', async (req, res) => {
    try {
        const body = req.body || {};
        if (body.disconnect === true) {
            await BinanceStore.deleteOne({ userId: req.appUserId });
            return res.json({ ok: true, binance: binancePublicStatus(null) });
        }

        const testnet = body.testnet === true || body.testnet === 'true';
        const scope = normalizeBinanceScope(body.scope);
        const apiKey = String(body.apiKey || '').trim();
        const apiSecret = String(body.apiSecret || '').trim();
        const hasAnyKey = Boolean(apiKey || apiSecret);
        let doc = await BinanceStore.findOne({ userId: req.appUserId });

        if (hasAnyKey) {
            if (!apiKey || !apiSecret) {
                return res.status(400).json({ ok: false, error: 'Enter both the API key and API secret.' });
            }
            if (apiKey.length < 16 || apiSecret.length < 16) {
                return res.status(400).json({ ok: false, error: 'That does not look like a valid Binance API key/secret.' });
            }
            doc = await BinanceStore.findOneAndUpdate(
                { userId: req.appUserId },
                {
                    $set: {
                        apiKey: credentials.encrypt(apiKey),
                        apiSecret: credentials.encrypt(apiSecret),
                        apiKeyMasked: binanceApi.maskApiKey(apiKey),
                        connected: true,
                        testnet,
                        scope,
                        lastTestOk: null,
                        lastTestMessage: '',
                    },
                },
                { new: true, upsert: true, setDefaultsOnInsert: true }
            );
        } else if (doc) {
            // No new key supplied: update the selected scope/environment only.
            doc.testnet = testnet;
            doc.scope = scope;
            await doc.save();
        } else {
            return res.status(400).json({ ok: false, error: 'Enter a Binance API key and secret first.' });
        }

        res.json({ ok: true, binance: binancePublicStatus(doc) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

app.post('/api/settings/binance/test', async (req, res) => {
    try {
        const body = req.body || {};
        let apiKey = String(body.apiKey || '').trim();
        let apiSecret = String(body.apiSecret || '').trim();
        let testnet = body.testnet === true || body.testnet === 'true';
        let scope = normalizeBinanceScope(body.scope);
        let savedDoc = null;

        if (!apiKey && !apiSecret) {
            savedDoc = await BinanceStore.findOne({ userId: req.appUserId });
            if (!savedDoc) {
                return res.status(400).json({ ok: false, error: 'Enter a Binance API key and secret first.' });
            }
            apiKey = credentials.decrypt(savedDoc.apiKey);
            apiSecret = credentials.decrypt(savedDoc.apiSecret);
            if (!apiKey || !apiSecret) {
                return res.status(400).json({ ok: false, error: 'Saved Binance credentials could not be decrypted. Re-save them.' });
            }
            if (body.testnet === undefined) testnet = savedDoc.testnet !== false;
            if (body.scope === undefined) scope = savedDoc.scope || 'futures';
        } else if (!apiKey || !apiSecret) {
            return res.status(400).json({ ok: false, error: 'Enter both the API key and API secret.' });
        }

        const result = await binanceApi.testBinanceCredentials({ apiKey, apiSecret, testnet, scope });

        if (savedDoc) {
            savedDoc.lastTestedAt = new Date();
            savedDoc.lastTestOk = result.ok;
            savedDoc.lastTestMessage = result.message || '';
            await savedDoc.save().catch(() => {});
        }

        res.json(result);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

app.delete('/api/binance-store', async (req, res) => {
    try {
        await BinanceStore.deleteOne({ userId: req.appUserId });
        res.json({ ok: true, binance: binancePublicStatus(null) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Binance Futures terminal ────────────────────────────────────────────────
// Bybit requests are signed in the browser; Binance credentials are encrypted
// at rest, so these routes are the server-side proxy for the terminal. They
// normalize Binance data into the same shapes the existing UI uses for Bybit.

async function getBinanceTerminalStore(userId) {
    const doc = await BinanceStore.findOne({ userId });
    if (!doc?.connected || !doc.apiKey || !doc.apiSecret) {
        throw new Error('Binance is not connected. Add Binance Spot/Futures credentials in Settings → Integrations.');
    }
    const apiKey = credentials.decrypt(doc.apiKey);
    const apiSecret = credentials.decrypt(doc.apiSecret);
    if (!apiKey || !apiSecret) throw new Error('Saved Binance credentials could not be decrypted. Re-save them.');
    return { apiKey, apiSecret, testnet: doc.testnet !== false };
}

async function binanceTerminalRequest(store, method, path, params = {}, market = 'futures') {
    const result = await binanceApi.signedRequest({
        apiKey: store.apiKey,
        apiSecret: store.apiSecret,
        testnet: store.testnet !== false,
        market,
        method,
        path,
        params,
    });
    if (!result.ok || result.data?.code !== undefined) {
        throw new Error(binanceApi.binanceErrorMessage(result.data, result.status));
    }
    return result.data;
}

async function binanceTerminalDual(store) {
    const data = await binanceTerminalRequest(store, 'GET', '/fapi/v1/positionSide/dual');
    return data.dualSidePosition === true;
}

async function binanceTerminalAlgoOrders(store, symbol = null) {
    try {
        const data = await binanceTerminalRequest(store, 'GET', '/fapi/v1/openAlgoOrders', symbol ? { symbol } : {});
        return Array.isArray(data) ? data : (data?.orders || []);
    } catch (_) {
        return [];
    }
}

async function binanceTerminalPositions(store) {
    const [risk, algos] = await Promise.all([
        binanceTerminalRequest(store, 'GET', '/fapi/v2/positionRisk'),
        binanceTerminalAlgoOrders(store),
    ]);
    return (Array.isArray(risk) ? risk : [])
        .filter((p) => Number(p.positionAmt) !== 0)
        .map((p) => {
            const amount = Number(p.positionAmt) || 0;
            const mark = Number(p.markPrice) || 0;
            const related = algos.filter((a) => a.symbol === p.symbol);
            const sl = related.find((a) => String(a.type || a.orderType || '').includes('STOP'));
            const tp = related.find((a) => String(a.type || a.orderType || '').includes('TAKE_PROFIT'));
            return {
                symbol: p.symbol,
                side: amount > 0 ? 'Buy' : 'Sell',
                size: Math.abs(amount),
                avgPrice: Number(p.entryPrice) || 0,
                markPrice: mark,
                leverage: Number(p.leverage) || 1,
                unrealisedPnl: Number(p.unRealizedProfit) || 0,
                positionValue: Math.abs(amount) * mark,
                positionIM: Number(p.positionInitialMargin) || 0,
                stopLoss: Number(sl?.triggerPrice || sl?.stopPrice) || 0,
                takeProfit: Number(tp?.triggerPrice || tp?.stopPrice) || 0,
            };
        });
}

async function binanceTerminalClose(store, symbol) {
    const protection = await binanceTerminalAlgoOrders(store, symbol);
    for (const order of protection) {
        if (!order.algoId) continue;
        await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/algoOrder', { symbol, algoId: order.algoId }).catch(() => {});
    }
    const positions = await binanceTerminalPositions(store);
    const position = positions.find((p) => String(p.symbol).toUpperCase() === String(symbol).toUpperCase());
    if (!position) throw new Error(`No open Binance position for ${symbol}.`);
    const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false);
    const dual = await binanceTerminalDual(store);
    const params = {
        symbol,
        side: position.side === 'Buy' ? 'SELL' : 'BUY',
        type: 'MARKET',
        quantity: binanceApi.roundDownToStep(position.size, filters.stepSize),
        newOrderRespType: 'RESULT',
    };
    if (dual) params.positionSide = position.side === 'Buy' ? 'LONG' : 'SHORT';
    else params.reduceOnly = 'true';
    return binanceTerminalRequest(store, 'POST', '/fapi/v1/order', params);
}

async function binanceTerminalPlaceProtection(store, position, sl, tp) {
    const filters = await binanceApi.getExchangeFilters(position.symbol, store.testnet !== false);
    const dual = await binanceTerminalDual(store);
    const positionSide = dual ? (position.side === 'Buy' ? 'LONG' : 'SHORT') : undefined;
    const place = (type, trigger) => {
        const params = {
            algoType: 'CONDITIONAL',
            symbol: position.symbol,
            side: position.side === 'Buy' ? 'SELL' : 'BUY',
            type,
            triggerPrice: binanceApi.roundToTick(trigger, filters.tickSize),
            closePosition: 'true',
            workingType: 'MARK_PRICE',
        };
        if (positionSide) params.positionSide = positionSide;
        return binanceTerminalRequest(store, 'POST', '/fapi/v1/algoOrder', params);
    };
    const created = [];
    if (sl > 0) created.push(await place('STOP_MARKET', sl));
    if (tp > 0) created.push(await place('TAKE_PROFIT_MARKET', tp));
    return created;
}

app.get('/api/binance/terminal/positions', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        res.json({ ok: true, positions: await binanceTerminalPositions(store) });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.get('/api/binance/terminal/orders', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const data = await binanceTerminalRequest(store, 'GET', '/fapi/v1/openOrders');
        const orders = (Array.isArray(data) ? data : []).map((o) => ({
            orderId: String(o.orderId),
            symbol: o.symbol,
            side: o.side === 'BUY' ? 'Buy' : 'Sell',
            orderType: o.type === 'LIMIT' ? 'Limit' : o.type === 'MARKET' ? 'Market' : o.type,
            price: o.price,
            qty: o.origQty,
            stopLoss: 0,
            takeProfit: 0,
            orderStatus: o.status,
            createdTime: o.time,
        }));
        res.json({ ok: true, orders });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

const BINANCE_USD_STABLES = new Set(['USDT', 'USDC', 'FDUSD', 'DAI', 'TUSD', 'BUSD']);

async function binanceUsdPrice(asset) {
    if (BINANCE_USD_STABLES.has(asset)) return 1;
    for (const market of ['spot', 'futures']) {
        try {
            const data = await binanceApi.publicRequest({
                testnet: false,
                market,
                path: market === 'spot' ? '/api/v3/ticker/price' : '/fapi/v1/ticker/price',
                params: { symbol: `${asset}USDT` },
            });
            const price = Number(data?.price);
            if (price > 0) return price;
        } catch (_) { /* try the next market */ }
    }
    return 0;
}

async function binanceFuturesAssets(store) {
    const account = await binanceTerminalRequest(store, 'GET', '/fapi/v2/account');
    const rawAssets = (account.assets || []).filter((asset) => Number(asset.walletBalance) > 0);
    const coins = await Promise.all(rawAssets.map(async (asset) => {
        const qty = Number(asset.walletBalance) || 0;
        const price = await binanceUsdPrice(asset.asset);
        return {
            coin: asset.asset,
            walletBalance: qty,
            availableToWithdraw: Number(asset.availableBalance) || 0,
            usdValue: qty * price,
            markets: ['futures'],
        };
    }));
    coins.sort((a, b) => b.usdValue - a.usdValue);
    return {
        equity: Number(account.totalMarginBalance) || Number(account.totalWalletBalance) || 0,
        available: Number(account.availableBalance) || 0,
        coins,
    };
}

async function binanceSpotAssets(store) {
    const account = await binanceTerminalRequest(store, 'GET', '/api/v3/account', {}, 'spot');
    const raw = (account.balances || []).filter((balance) => (
        (Number(balance.free) || 0) + (Number(balance.locked) || 0) > 0
    ));
    const coins = await Promise.all(raw.map(async (balance) => {
        const free = Number(balance.free) || 0;
        const locked = Number(balance.locked) || 0;
        const qty = free + locked;
        const price = await binanceUsdPrice(balance.asset);
        return {
            coin: balance.asset,
            walletBalance: qty,
            availableToWithdraw: free,
            usdValue: qty * price,
            markets: ['spot'],
        };
    }));
    coins.sort((a, b) => b.usdValue - a.usdValue);
    const usdt = raw.find((balance) => balance.asset === 'USDT');
    return {
        equity: coins.reduce((sum, coin) => sum + (Number(coin.usdValue) || 0), 0),
        available: Number(usdt?.free) || 0,
        coins,
    };
}

function mergeBinanceCoins(spotCoins = [], futuresCoins = []) {
    const merged = new Map();
    for (const [market, list] of [['spot', spotCoins], ['futures', futuresCoins]]) {
        for (const coin of list) {
            const row = merged.get(coin.coin) || {
                coin: coin.coin,
                walletBalance: 0,
                availableToWithdraw: 0,
                usdValue: 0,
                markets: [],
            };
            row.walletBalance += Number(coin.walletBalance) || 0;
            row.availableToWithdraw += Number(coin.availableToWithdraw) || 0;
            row.usdValue += Number(coin.usdValue) || 0;
            if (!row.markets.includes(market)) row.markets.push(market);
            merged.set(coin.coin, row);
        }
    }
    return [...merged.values()].sort((a, b) => b.usdValue - a.usdValue);
}

app.get('/api/binance/terminal/assets', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const market = String(req.query.market || '').toLowerCase();

        if (market === 'spot') {
            const spot = await binanceSpotAssets(store);
            return res.json({ ok: true, market: 'spot', ...spot, spot, futures: null });
        }
        if (market === 'futures') {
            const futures = await binanceFuturesAssets(store);
            return res.json({ ok: true, market: 'futures', ...futures, spot: null, futures });
        }

        const [spotResult, futuresResult] = await Promise.allSettled([
            binanceSpotAssets(store),
            binanceFuturesAssets(store),
        ]);
        const spot = spotResult.status === 'fulfilled' ? spotResult.value : null;
        const futures = futuresResult.status === 'fulfilled' ? futuresResult.value : null;
        if (!spot && !futures) {
            const reasons = [
                spotResult.status === 'rejected' ? `Spot: ${spotResult.reason?.message}` : '',
                futuresResult.status === 'rejected' ? `Futures: ${futuresResult.reason?.message}` : '',
            ].filter(Boolean).join(' · ');
            throw new Error(reasons || 'Could not load Binance balances.');
        }
        if (spot && futures) {
            await BinanceStore.updateOne(
                { userId: req.appUserId },
                { $set: { scope: 'spot_futures' } },
            ).catch(() => {});
        }
        res.json({
            ok: true,
            coins: mergeBinanceCoins(spot?.coins || [], futures?.coins || []),
            equity: (spot?.equity || 0) + (futures?.equity || 0),
            available: (spot?.available || 0) + (futures?.available || 0),
            spot,
            futures,
            errors: {
                spot: spotResult.status === 'rejected' ? (spotResult.reason?.message || 'Spot unavailable') : '',
                futures: futuresResult.status === 'rejected' ? (futuresResult.reason?.message || 'Futures unavailable') : '',
            },
        });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Real manual trading history + daily P&L from the Binance futures account.
// Income records are the authoritative realized P&L; userTrades (grouped by
// order) provide the fills behind each row.
app.get('/api/binance/terminal/history', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const days = Math.min(180, Math.max(1, Number(req.query.days) || 90));
        const startTime = Date.now() - days * 86400000;

        const [realized, commission, funding] = await Promise.all([
            binanceTerminalRequest(store, 'GET', '/fapi/v1/income', { incomeType: 'REALIZED_PNL', startTime, limit: 1000 }).catch(() => []),
            binanceTerminalRequest(store, 'GET', '/fapi/v1/income', { incomeType: 'COMMISSION', startTime, limit: 1000 }).catch(() => []),
            binanceTerminalRequest(store, 'GET', '/fapi/v1/income', { incomeType: 'FUNDING_FEE', startTime, limit: 1000 }).catch(() => []),
        ]);

        const daily = {};
        const dayKeyOf = (ms) => new Date(ms).toISOString().slice(0, 10);
        const addIncome = (rows, countTrades) => {
            (Array.isArray(rows) ? rows : []).forEach((row) => {
                const key = dayKeyOf(Number(row.time));
                if (!daily[key]) daily[key] = { pnl: 0, trades: 0, wins: 0 };
                const amount = Number(row.income) || 0;
                daily[key].pnl += amount;
                if (countTrades && amount !== 0) {
                    daily[key].trades += 1;
                    if (amount > 0) daily[key].wins += 1;
                }
            });
        };
        addIncome(realized, true);
        addIncome(commission, false);
        addIncome(funding, false);

        const symbols = [...new Set((Array.isArray(realized) ? realized : []).map((row) => row.symbol).filter(Boolean))].slice(0, 40);
        const groups = new Map();
        await Promise.all(symbols.map(async (symbol) => {
            try {
                // Binance ignores userTrades when startTime is older than its
                // supported window on Demo Trading; request the latest fills.
                const fills = await binanceTerminalRequest(store, 'GET', '/fapi/v1/userTrades', { symbol, limit: 100 });
                (Array.isArray(fills) ? fills : []).forEach((fill) => {
                    const key = `${symbol}:${fill.orderId}`;
                    const current = groups.get(key) || {
                        id: String(fill.orderId), symbol, side: fill.side === 'SELL' ? 'SELL' : 'BUY',
                        qty: 0, quote: 0, pnl: 0, commission: 0, time: Number(fill.time) || 0,
                    };
                    const qty = Number(fill.qty) || 0;
                    current.qty += qty;
                    current.quote += Number(fill.quoteQty) || qty * (Number(fill.price) || 0);
                    current.pnl += Number(fill.realizedPnl) || 0;
                    current.commission += Number(fill.commission) || 0;
                    current.time = Math.min(current.time || Number(fill.time) || 0, Number(fill.time) || current.time);
                    groups.set(key, current);
                });
            } catch { /* one symbol can fail without hiding the rest */ }
        }));

        const trades = [...groups.values()]
            .map((row) => ({
                id: row.id,
                symbol: row.symbol,
                side: row.side,
                qty: row.qty,
                price: row.qty > 0 ? row.quote / row.qty : 0,
                pnl: row.pnl,
                time: row.time,
                status: 'closed',
                source: 'binance',
            }))
            .sort((a, b) => b.time - a.time)
            .slice(0, 100);

        res.json({ ok: true, trades, daily });
    } catch (e) {
        res.status(400).json({ ok: false, error: e.message });
    }
});

app.post('/api/binance/terminal/order', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const body = req.body || {};
        const symbol = String(body.symbol || '').trim().toUpperCase();
        const side = body.side === 'Sell' ? 'SELL' : 'BUY';
        const orderType = body.orderType === 'Limit' ? 'LIMIT' : 'MARKET';
        const qty = Number(body.qty);
        const price = Number(body.price) || 0;
        const leverage = Math.max(1, Math.min(Number(body.leverage) || 1, 125));
        const marginMode = body.marginMode === 'CROSS' ? 'CROSSED' : 'ISOLATED';
        const sl = Number(body.sl) || 0;
        const tp = Number(body.tp) || 0;
        const market = body.market === 'spot' || body.category === 'spot' ? 'spot' : 'futures';
        if (!symbol || !(qty > 0)) return res.status(400).json({ ok: false, error: 'Symbol and quantity are required.' });
        if (orderType === 'LIMIT' && !(price > 0)) return res.status(400).json({ ok: false, error: 'Limit price is required.' });

        const filters = await binanceApi.getExchangeFilters(symbol, store.testnet !== false, market);
        const qtyStr = binanceApi.roundDownToStep(qty, filters.stepSize);
        const finalQty = Number(qtyStr);
        if (!(finalQty > 0) || finalQty < filters.minQty) {
            return res.status(400).json({ ok: false, error: `Quantity is too small (min ${filters.minQty}).` });
        }

        if (market === 'spot') {
            let refPrice = price;
            if (!(refPrice > 0)) {
                for (const testnet of [store.testnet !== false, false]) {
                    try {
                        const ticker = await binanceApi.publicRequest({
                            testnet,
                            market: 'spot',
                            path: '/api/v3/ticker/price',
                            params: { symbol },
                        });
                        refPrice = Number(ticker?.price) || 0;
                        if (refPrice > 0) break;
                    } catch (_) { /* try mainnet */ }
                }
            }
            if (filters.minNotional > 0 && refPrice > 0 && finalQty * refPrice < filters.minNotional) {
                return res.status(400).json({ ok: false, error: `Order is below Binance Spot's $${filters.minNotional} minimum.` });
            }

            const spotParams = {
                symbol, side, type: orderType, quantity: qtyStr, newOrderRespType: 'RESULT',
            };
            if (orderType === 'LIMIT') {
                spotParams.price = binanceApi.roundToTick(price, filters.tickSize);
                spotParams.timeInForce = 'GTC';
            }
            const order = await binanceTerminalRequest(store, 'POST', '/api/v3/order', spotParams, 'spot');
            const executedQty = Number(order.executedQty) || finalQty;
            const quoteQty = Number(order.cummulativeQuoteQty) || 0;
            const avgPrice = executedQty > 0 && quoteQty > 0
                ? quoteQty / executedQty
                : (Number(order.price) || refPrice || 0);
            return res.json({
                ok: true, market: 'spot', orderId: order.orderId,
                qty: executedQty, price: avgPrice, quoteQty,
            });
        }

        try {
            await binanceTerminalRequest(store, 'POST', '/fapi/v1/leverage', { symbol, leverage });
        } catch (e) {
            if (!/No need to change leverage/i.test(e.message)) throw e;
        }
        try {
            await binanceTerminalRequest(store, 'POST', '/fapi/v1/marginType', { symbol, marginType: marginMode });
        } catch (e) {
            if (!/No need to change margin type/i.test(e.message)) throw e;
        }

        const dual = await binanceTerminalDual(store);
        const positionSide = dual ? (side === 'BUY' ? 'LONG' : 'SHORT') : undefined;
        const entryParams = {
            symbol, side, type: orderType, quantity: qtyStr, newOrderRespType: 'RESULT',
        };
        if (orderType === 'LIMIT') {
            entryParams.price = binanceApi.roundToTick(price, filters.tickSize);
            entryParams.timeInForce = 'GTC';
        }
        if (positionSide) entryParams.positionSide = positionSide;

        const entry = await binanceTerminalRequest(store, 'POST', '/fapi/v1/order', entryParams);
        const entryPrice = orderType === 'LIMIT'
            ? Number(entryParams.price)
            : Number(entry.avgPrice) || Number(entry.price) || 0;

        const protection = [];
        try {
            if (sl > 0 || tp > 0) {
                protection.push(...(await binanceTerminalPlaceProtection(store, {
                    symbol, side: side === 'BUY' ? 'Buy' : 'Sell',
                }, sl, tp)));
            }
        } catch (error) {
            if (orderType === 'LIMIT') {
                await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/order', { symbol, orderId: entry.orderId }).catch(() => {});
            } else {
                await binanceTerminalClose(store, symbol).catch(() => {});
            }
            throw new Error(`Binance protection order failed: ${error.message}`);
        }

        res.json({ ok: true, orderId: entry.orderId, qty: finalQty, price: entryPrice, sl, tp, protection: protection.length });
        // The terminal journals this order right after it gets the response;
        // pick up the exchange's real average fill price and SL/TP shortly after.
        setTimeout(() => { journalSync.syncUserJournal(req.appUserId).catch(() => {}); }, 3000);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/close', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const order = await binanceTerminalClose(store, symbol);
        res.json({ ok: true, order });
        // Close the matching journal entry once the market order has filled.
        setTimeout(() => { journalSync.syncUserJournal(req.appUserId, { symbol }).catch(() => {}); }, 1800);
        setTimeout(() => { journalSync.syncUserJournal(req.appUserId, { symbol }).catch(() => {}); }, 6000);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/cancel', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const orderId = String(req.body?.orderId || '').trim();
        if (!symbol || !orderId) return res.status(400).json({ ok: false, error: 'Symbol and order ID are required.' });
        await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/order', { symbol, orderId });
        res.json({ ok: true });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/protection', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const sl = Number(req.body?.sl) || 0;
        const tp = Number(req.body?.tp) || 0;
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const positions = await binanceTerminalPositions(store);
        const position = positions.find((p) => String(p.symbol).toUpperCase() === symbol);
        if (!position) return res.status(400).json({ ok: false, error: `No open Binance position for ${symbol}.` });
        const existing = await binanceTerminalAlgoOrders(store, symbol);
        for (const order of existing) {
            if (!order.algoId) continue;
            await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/algoOrder', { symbol, algoId: order.algoId }).catch(() => {});
        }
        if (sl > 0 || tp > 0) await binanceTerminalPlaceProtection(store, position, sl, tp);
        res.json({ ok: true });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/amend', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const orderId = String(req.body?.orderId || '').trim();
        const price = Number(req.body?.price) || 0;
        const qty = Number(req.body?.qty) || 0;
        if (!symbol || !orderId) return res.status(400).json({ ok: false, error: 'Symbol and order ID are required.' });
        const params = { symbol, orderId };
        if (price > 0) params.price = String(price);
        if (qty > 0) params.quantity = String(qty);
        await binanceTerminalRequest(store, 'PUT', '/fapi/v1/order', params);
        res.json({ ok: true });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Retired: this route signed arbitrary Bybit paths for the caller and built
// the URL by string concatenation, which allowed host escape / SSRF and leaked
// signed headers. Nothing in the app calls it anymore; keep it closed.
app.post('/api/bybit/proxy', async (req, res) => {
    return res.status(410).json({ retCode: -1, retMsg: 'This endpoint has been retired.' });
});

// ── PnL Calendar ───────────────────────────────────────────────
app.get('/api/pnl-calendar', async (req, res) => {
    try {
        // Use AgentTrade.closedAt grouped by date in UTC+5 (PKT) timezone
        const TZ_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC+5
        const trades = await AgentTrade.find({
            userId: req.appUserId,
            closedAt: { $exists: true, $ne: null }
        }).lean();
        const data = {};
        for (const t of trades) {
            if (!t.closedAt || !t.pnl) continue;
            // Convert ISO timestamp to UTC+5 date string
            const ts = new Date(t.closedAt).getTime();
            if (isNaN(ts)) continue;
            const localDate = new Date(ts + TZ_OFFSET_MS);
            const dateStr = localDate.toISOString().slice(0, 10); // YYYY-MM-DD
            if (!data[dateStr]) data[dateStr] = { pnl: 0, trades: 0, wins: 0, losses: 0 };
            data[dateStr].pnl    += parseFloat(t.pnl || 0);
            data[dateStr].trades += 1;
            if ((t.pnl || 0) > 0) data[dateStr].wins++;
            else data[dateStr].losses++;
        }
        // Round PnL values
        for (const d of Object.keys(data)) data[d].pnl = parseFloat(data[d].pnl.toFixed(2));
        // Fallback: also include AgentSession data if no trades found
        if (!trades.length) {
            const sessions = await AgentSession.find({ userId: req.appUserId, date: { $exists: true } }).lean();
            for (const s of sessions) {
                if (!s.date) continue;
                data[s.date] = {
                    pnl:    parseFloat((s.totalPnl || 0).toFixed(2)),
                    trades: s.tradesTaken || 0,
                    wins:   s.wins || 0,
                    losses: s.losses || 0,
                };
            }
        }
        res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Funded Account Challenges ──────────────────────────────────
app.get('/api/challenge', async (req, res) => {
    try {
        const docs = await FundedChallenge.find({ userId: req.appUserId }).sort({ createdAt: -1 }).lean();
        res.json({ ok: true, challenges: docs });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/challenge', async (req, res) => {
    try {
        const { title, accountSize, profitTargetPct, maxDailyDrawdownPct, maxTotalDrawdownPct, startDate, durationDays } = req.body;
        if (!accountSize) return res.status(400).json({ ok: false, error: 'Account size is required' });
        const doc = await FundedChallenge.create({
            userId: req.appUserId, title: title || 'My Challenge',
            accountSize: parseFloat(accountSize),
            profitTargetPct:     parseFloat(profitTargetPct)     || 10,
            maxDailyDrawdownPct: parseFloat(maxDailyDrawdownPct) || 5,
            maxTotalDrawdownPct: parseFloat(maxTotalDrawdownPct) || 10,
            startDate: startDate || new Date().toISOString().split('T')[0],
            durationDays: parseInt(durationDays) || 30,
        });
        res.json({ ok: true, challenge: doc });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.delete('/api/challenge/:id', async (req, res) => {
    try {
        await FundedChallenge.deleteOne({ _id: req.params.id, userId: req.appUserId });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Challenge detail routes ────────────────────────────────────
const BNFUT = 'https://fapi.binance.com/fapi/v1/ticker/price';

async function bnPrice(symbol) {
    const r = await fetch(`${BNFUT}?symbol=${symbol.toUpperCase()}`);
    const d = await r.json();
    return parseFloat(d.price);
}

async function recalcChallenge(challenge) {
    const uid = challenge.userId;
    const cid = challenge._id.toString();
    const trades = await ChallengeTrade.find({ challengeId: cid, userId: uid, status: 'closed' }).lean();
    const today  = new Date().toISOString().split('T')[0];

    let totalPnl = 0, dailyPnl = 0, wins = 0, losses = 0;
    let peakPnl = 0, totalDrawdown = 0, dailyDrawdown = 0;
    let runningPnl = 0;

    for (const t of trades) {
        const pnl = t.pnl || 0;
        totalPnl += pnl;
        runningPnl += pnl;
        if (runningPnl > peakPnl) peakPnl = runningPnl;
        const dd = runningPnl - peakPnl;
        if (dd < totalDrawdown) totalDrawdown = dd;
        const tDate = t.closedAt ? new Date(t.closedAt).toISOString().split('T')[0] : null;
        if (tDate === today) { dailyPnl += pnl; }
        if (pnl > 0) wins++; else losses++;
    }
    // Compute worst daily PnL among all days
    const byDay = {};
    for (const t of trades) {
        const d = t.closedAt ? new Date(t.closedAt).toISOString().split('T')[0] : 'unknown';
        byDay[d] = (byDay[d] || 0) + (t.pnl || 0);
    }
    for (const v of Object.values(byDay)) { if (v < dailyDrawdown) dailyDrawdown = v; }

    const maxDD     = challenge.accountSize * (challenge.maxTotalDrawdownPct / 100);
    const maxDayDD  = challenge.accountSize * (challenge.maxDailyDrawdownPct / 100);
    const target    = challenge.accountSize * (challenge.profitTargetPct / 100);
    let status = challenge.status === 'passed' || challenge.status === 'failed' ? challenge.status : 'active';
    if (status === 'active') {
        if (totalPnl >= target)             status = 'passed';
        else if (-dailyPnl >= maxDayDD)     status = 'failed';
        else if (-totalDrawdown >= maxDD)   status = 'failed';
    }

    await FundedChallenge.updateOne({ _id: challenge._id }, {
        totalPnl, dailyPnl, dailyDate: today, peakPnl,
        dailyDrawdown, totalDrawdown, tradesCount: trades.length, wins, losses, status,
    });
    return { totalPnl, dailyPnl, dailyDrawdown, totalDrawdown, wins, losses, tradesCount: trades.length, status };
}

app.get('/api/challenge/:id', async (req, res) => {
    try {
        const doc = await FundedChallenge.findOne({ _id: req.params.id, userId: req.appUserId }).lean();
        if (!doc) return res.status(404).json({ ok: false, error: 'Not found' });
        res.json({ ok: true, challenge: doc });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/challenge/:id/trades', async (req, res) => {
    try {
        const trades = await ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId })
            .sort({ openedAt: -1 }).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/challenge/:id/trades/open', async (req, res) => {
    try {
        const trades = await ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'open' })
            .sort({ openedAt: -1 }).lean();
        res.json({ ok: true, trades });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/challenge/:id/trade/place', async (req, res) => {
    try {
        const challenge = await FundedChallenge.findOne({ _id: req.params.id, userId: req.appUserId });
        if (!challenge) return res.status(404).json({ ok: false, error: 'Challenge not found' });
        if (challenge.status !== 'active') return res.status(400).json({ ok: false, error: 'Challenge is not active' });
        const { symbol, side, orderType, quantity, leverage, sl, tp } = req.body;
        if (!symbol || !side || !quantity) return res.status(400).json({ ok: false, error: 'symbol, side, quantity required' });
        if (!sl || !tp) return res.status(400).json({ ok: false, error: 'Stop loss and take profit are required' });
        // Fetch current price from Binance Futures
        const entryPrice = await bnPrice(symbol);
        const trade = await ChallengeTrade.create({
            userId: req.appUserId, challengeId: req.params.id,
            symbol: symbol.toUpperCase(), side: side.toLowerCase(),
            orderType: orderType || 'market',
            entryPrice, quantity: parseFloat(quantity),
            leverage: parseInt(leverage) || 1,
            sl: parseFloat(sl), tp: parseFloat(tp),
            status: 'open',
        });
        res.json({ ok: true, trade });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/challenge/:id/trade/close', async (req, res) => {
    try {
        const challenge = await FundedChallenge.findOne({ _id: req.params.id, userId: req.appUserId });
        if (!challenge) return res.status(404).json({ ok: false, error: 'Challenge not found' });
        const { tradeId } = req.body;
        if (!tradeId) return res.status(400).json({ ok: false, error: 'tradeId required' });
        const trade = await ChallengeTrade.findOne({ _id: tradeId, challengeId: req.params.id, userId: req.appUserId, status: 'open' });
        if (!trade) return res.status(404).json({ ok: false, error: 'Open trade not found' });
        // Fetch current price
        const exitPrice = await bnPrice(trade.symbol);
        // Calculate PnL: (exitPrice - entryPrice) / entryPrice * quantity * leverage * (side === 'long' ? 1 : -1)
        const dir  = trade.side === 'long' ? 1 : -1;
        const pnl  = ((exitPrice - trade.entryPrice) / trade.entryPrice) * trade.quantity * (trade.leverage || 1) * dir;
        const rrAchieved = trade.sl && trade.tp
            ? parseFloat((Math.abs(exitPrice - trade.entryPrice) / Math.abs(trade.sl - trade.entryPrice)).toFixed(2))
            : null;
        await ChallengeTrade.updateOne({ _id: tradeId }, { exitPrice, pnl, rrAchieved, status: 'closed', closedAt: new Date() });
        const metrics = await recalcChallenge(challenge);
        res.json({ ok: true, exitPrice, pnl, metrics });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/challenge/:id/daily-pnl', async (req, res) => {
    try {
        const challenge = await FundedChallenge.findOne({ _id: req.params.id, userId: req.appUserId }).lean();
        if (!challenge) return res.status(404).json({ ok: false, error: 'Not found' });
        const trades = await ChallengeTrade.find({ challengeId: req.params.id, userId: req.appUserId, status: 'closed' }).lean();
        const byDay = {};
        for (const t of trades) {
            const d = t.closedAt ? new Date(t.closedAt).toISOString().split('T')[0] : null;
            if (!d) continue;
            byDay[d] = (byDay[d] || 0) + (t.pnl || 0);
        }
        // Fill dates from startDate to today
        const start  = new Date(challenge.startDate);
        const end    = new Date();
        const result = [];
        let running  = 0;
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const ds  = d.toISOString().split('T')[0];
            const pnl = byDay[ds] || 0;
            running  += pnl;
            result.push({ date: ds, pnl: parseFloat(pnl.toFixed(2)), running: parseFloat(running.toFixed(2)) });
        }
        res.json({ ok: true, data: result });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Dashboard summary ──────────────────────────────────────────
async function dashBybitReq(creds, method, path, params = {}, body = null) {
    const crypto = require('crypto');
    const base   = creds.env === 'testnet' ? 'https://api-demo.bybit.com' : 'https://api.bybit.com';
    const ts     = Date.now().toString();
    const recv   = '20000';
    const qs     = new URLSearchParams(params).toString();
    const bodyText = body ? JSON.stringify(body) : '';
    const sign   = crypto.createHmac('sha256', creds.apiSecret).update(ts + creds.apiKey + recv + qs + bodyText).digest('hex');
    const r = await fetch(`${base}${path}${qs ? '?' + qs : ''}`, {
        method,
        headers: {
            'X-BAPI-API-KEY': creds.apiKey,
            'X-BAPI-SIGN': sign,
            'X-BAPI-TIMESTAMP': ts,
            'X-BAPI-RECV-WINDOW': recv,
            ...(bodyText ? { 'Content-Type': 'application/json' } : {}),
        },
        body: bodyText || undefined,
    });
    return r.json();
}

function dashCalcRSI(closes, period = 14) {
    if (closes.length < period + 1) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const d = closes[i] - closes[i - 1];
        if (d > 0) gains += d; else losses -= d;
    }
    let avgG = gains / period, avgL = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
        const d = closes[i] - closes[i - 1];
        avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
        avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
    }
    return avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
}

app.get('/api/dashboard/summary', async (req, res) => {
    try {
        const bybitDoc = credentials.decryptBybitStoreDoc(await BybitStore.findOne({ userId: req.appUserId }).lean());
        const env      = bybitDoc?.activeEnv || 'mainnet';
        const cred     = bybitDoc?.[env];
        const creds    = cred?.apiKey && cred?.apiSecret ? { ...cred, env } : null;

        let balance = { available: 0, total: 0, mode: env, connected: !!creds, coins: [] };
        if (creds) {
            try {
                const r = await dashBybitReq(creds, 'GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' });
                const w = r.result?.list?.[0];
                balance.total     = parseFloat(w?.totalEquity)           || 0;
                balance.available = parseFloat(w?.totalAvailableBalance) || 0;
                balance.coins     = (w?.coin || [])
                    .map(c => ({
                        coin: c.coin,
                        walletBalance: parseFloat(c.walletBalance) || 0,
                        usdValue: parseFloat(c.usdValue) || 0,
                    }))
                    .filter(c => c.walletBalance > 0 || c.usdValue > 0)
                    .sort((a, b) => b.usdValue - a.usdValue);
            } catch {}
        }

        let openPositions = [];
        if (creds) {
            try {
                const r = await dashBybitReq(creds, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' });
                openPositions = (r.result?.list || []).filter(p => +p.size > 0);
            } catch {}
        }
        const primaryPos = openPositions[0] || null;
        let openPosition = null;
        if (primaryPos) {
            const ep   = parseFloat(primaryPos.avgPrice);
            const mp   = parseFloat(primaryPos.markPrice);
            const upnl = parseFloat(primaryPos.unrealisedPnl);
            const pct  = ep > 0 ? (upnl / (ep * parseFloat(primaryPos.size))) * 100 : 0;
            openPosition = { symbol: primaryPos.symbol, side: primaryPos.side, entryPrice: ep, markPrice: mp, unrealizedPnl: upnl, pnlPercent: parseFloat(pct.toFixed(2)) };
        }

        const wlDoc  = await Watchlist.findOne({ userId: req.appUserId }).lean();
        const syms   = (wlDoc?.symbols || []).filter(Boolean);
        const openSymMap = {};
        openPositions.forEach(p => { openSymMap[p.symbol] = parseFloat(p.unrealisedPnl); });

        const watchlist = await Promise.all(syms.map(async sym => {
            try {
                const [tkRes, klRes] = await Promise.all([
                    fetch(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${sym}`).then(r => r.json()),
                    fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=5m&limit=50`).then(r => r.json()),
                ]);
                const price    = parseFloat(tkRes.lastPrice) || 0;
                const change24 = parseFloat(tkRes.priceChangePercent) || 0;
                const closes   = Array.isArray(klRes) ? klRes.map(c => parseFloat(c[4])) : [];
                const rsi      = dashCalcRSI(closes);
                const hasPos   = sym in openSymMap;
                return { symbol: sym, price, rsi: parseFloat(rsi.toFixed(1)), change24h: parseFloat(change24.toFixed(2)), hasPosition: hasPos, positionPnl: hasPos ? openSymMap[sym] : null };
            } catch {
                return { symbol: sym, price: 0, rsi: 50, change24h: 0, hasPosition: sym in openSymMap, positionPnl: null };
            }
        }));

        res.json({ balance, openPosition, watchlist });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Dashboard market overview (public Binance data, cached) ─────
// One shared cache for every user: the data is public and identical, so this
// keeps Binance + CoinGecko requests well under their rate limits no matter
// how many people have the dashboard open.
const DASH_MAJOR_COINS = [
    { symbol: 'BTCUSDT',  name: 'Bitcoin'  },
    { symbol: 'ETHUSDT',  name: 'Ethereum' },
    { symbol: 'BNBUSDT',  name: 'BNB'      },
    { symbol: 'SOLUSDT',  name: 'Solana'   },
    { symbol: 'XRPUSDT',  name: 'XRP'      },
    { symbol: 'DOGEUSDT', name: 'Dogecoin' },
    { symbol: 'ADAUSDT',  name: 'Cardano'  },
    { symbol: 'AVAXUSDT', name: 'Avalanche'},
];
let dashMarketsCache = { at: 0, data: null };
let dashGlobalCache  = { at: 0, data: null };

async function dashFetchJson(url, timeoutMs = 8000) {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
}

async function dashAdd7dChange(coins) {
    await Promise.all(coins.map(async (coin) => {
        try {
            const kl = await dashFetchJson(`https://fapi.binance.com/fapi/v1/klines?symbol=${coin.symbol}&interval=1d&limit=8`);
            if (Array.isArray(kl) && kl.length > 1) {
                const first = parseFloat(kl[0][4]);
                const last  = parseFloat(kl[kl.length - 1][4]);
                coin.change7d = first > 0 ? ((last - first) / first) * 100 : null;
            } else {
                coin.change7d = null;
            }
        } catch {
            coin.change7d = null;
        }
    }));
    return coins;
}

async function dashLoadGlobal() {
    const cacheAge = Date.now() - dashGlobalCache.at;
    const cacheTtl = dashGlobalCache.data?.ok ? 5 * 60 * 1000 : 30 * 1000;
    if (dashGlobalCache.data && cacheAge < cacheTtl) {
        return dashGlobalCache.data;
    }

    const data = {
        ok: false,
        btcDominance: null,
        marketCap: null,
        marketCapChange24h: null,
        fearGreed: null,
    };
    // Fetch both public APIs concurrently and cap each at 4s so a slow or
    // rate-limited provider never holds the whole dashboard request open.
    const [cgResult, fngResult] = await Promise.allSettled([
        dashFetchJson('https://api.coingecko.com/api/v3/global', 4000),
        dashFetchJson('https://api.alternative.me/fng/?limit=1', 4000),
    ]);
    if (cgResult.status === 'fulfilled') {
        const g = cgResult.value;
        data.btcDominance       = g?.data?.market_cap_percentage?.btc ?? null;
        data.marketCap          = g?.data?.total_market_cap?.usd ?? null;
        data.marketCapChange24h = g?.data?.market_cap_change_percentage_24h_usd ?? null;
        data.ok = data.btcDominance != null || data.marketCap != null;
    }
    if (fngResult.status === 'fulfilled') {
        const row = fngResult.value?.data?.[0];
        if (row) data.fearGreed = { value: Number(row.value), label: row.value_classification };
    }
    dashGlobalCache = { at: Date.now(), data };
    return data;
}

app.get('/api/dashboard/markets', async (req, res) => {
    try {
        if (dashMarketsCache.data && Date.now() - dashMarketsCache.at < 60 * 1000) {
            return res.json(dashMarketsCache.data);
        }

        const [tickers, global] = await Promise.all([
            dashFetchJson('https://fapi.binance.com/fapi/v1/ticker/24hr'),
            dashLoadGlobal(),
        ]);
        if (!Array.isArray(tickers)) throw new Error('Unexpected ticker response');
        const bySymbol = new Map(tickers.map(t => [t.symbol, t]));

        const majors = DASH_MAJOR_COINS.map(({ symbol, name }) => {
            const t = bySymbol.get(symbol);
            if (!t) return null;
            return {
                symbol,
                name,
                price:      parseFloat(t.lastPrice) || 0,
                change24h:  parseFloat(t.priceChangePercent) || 0,
                change7d:   null,
                quoteVolume: parseFloat(t.quoteVolume) || 0,
            };
        }).filter(Boolean);
        await dashAdd7dChange(majors);

        const gainers = tickers
            .filter(t => t.symbol.endsWith('USDT'))
            .filter(t => !/^.+?(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol))
            .filter(t => (parseFloat(t.quoteVolume) || 0) > 10_000_000)
            .sort((a, b) => (parseFloat(b.priceChangePercent) || 0) - (parseFloat(a.priceChangePercent) || 0))
            .slice(0, 5)
            .map(t => ({
                symbol: t.symbol,
                name:   t.symbol.replace('USDT', ''),
                price:  parseFloat(t.lastPrice) || 0,
                change24h: parseFloat(t.priceChangePercent) || 0,
                change7d: null,
            }));
        await dashAdd7dChange(gainers);

        const data = {
            ok: true,
            majors,
            gainers,
            btcDominance:       global.btcDominance,
            marketCap:          global.marketCap,
            marketCapChange24h: global.marketCapChange24h,
            fearGreed:          global.fearGreed,
            updatedAt:          Date.now(),
        };
        dashMarketsCache = { at: Date.now(), data };
        res.json(data);
    } catch (e) {
        // Serve the last good snapshot if Binance is briefly unavailable.
        if (dashMarketsCache.data) return res.json({ ...dashMarketsCache.data, stale: true });
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Dashboard tab endpoints ─────────────────────────────────────
async function getDashCreds(userId) {
    const doc  = credentials.decryptBybitStoreDoc(await BybitStore.findOne({ userId }).lean());
    const env  = doc?.activeEnv || 'mainnet';
    const cred = doc?.[env];
    if (!cred?.apiKey || !cred?.apiSecret) return null;
    return { ...cred, env };
}
app.get('/api/dashboard/spot-assets', async (req, res) => {
    try {
        const creds = await getDashCreds(req.appUserId);
        if (!creds) return res.json({ ok: true, coins: [] });
        const r = await dashBybitReq(creds, 'GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' });
        const coins = (r.result?.list?.[0]?.coin || []).filter(c =>
            parseFloat(c.walletBalance) > 0 || parseFloat(c.usdValue) > 0
        );
        res.json({ ok: true, coins });
    } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/dashboard/futures-positions', async (req, res) => {
    try {
        const creds = await getDashCreds(req.appUserId);
        if (!creds) return res.json({ ok: true, positions: [] });
        const r = await dashBybitReq(creds, 'GET', '/v5/position/list', { category: 'linear', settleCoin: 'USDT' });
        const positions = (r.result?.list || []).filter(p => +p.size > 0);
        res.json({ ok: true, positions });
    } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/dashboard/orders', async (req, res) => {
    try {
        const creds = await getDashCreds(req.appUserId);
        if (!creds) return res.json({ ok: true, orders: [] });
        const r = await dashBybitReq(creds, 'GET', '/v5/order/realtime', { category: 'linear', settleCoin: 'USDT' });
        const orders = r.result?.list || [];
        res.json({ ok: true, orders });
    } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Dashboard position actions. Closing/moving protection from the dashboard must
// not expose exchange secrets to the browser, so both actions are signed here.
app.post('/api/dashboard/close-position', async (req, res) => {
    try {
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const exchange = 'binance';
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const store = await strategyBot.getExecutionStore(req.appUserId, exchange);
        if (!store) {
            return res.status(400).json({
                ok: false,
                error: 'Binance credentials are not configured.',
            });
        }
        const result = await strategyBot.closeExternalPosition(req.appUserId, symbol, store);
        if (!result?.closed) {
            return res.status(400).json({ ok: false, error: `No open Binance position for ${symbol}.` });
        }
        res.json({ ok: true, symbol, exchange, price: result.price || 0 });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Bybit-only features retired alongside the Bybit integration.
app.all('/api/dashboard/protection', (req, res) => res.status(410).json({ ok: false, error: 'Bybit integration has been removed. Use the Binance Terminal for TP/SL edits.' }));
app.all('/api/autopilot', (req, res) => res.status(410).json({ ok: false, error: 'Autopilot was Bybit-only and has been removed.' }));
app.all('/api/autopilot/*', (req, res) => res.status(410).json({ ok: false, error: 'Autopilot was Bybit-only and has been removed.' }));

// ═══════════════════════════════════════════════════════════════
app.get('/api/autopilot/status', async (req, res) => {
    try { res.json(await autopilot.getStatus(req.appUserId)); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/autopilot/start', async (req, res) => {
    try { await autopilot.apStart(req.appUserId, req.body); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/autopilot/stop', async (req, res) => {
    try { autopilot.apStop(req.appUserId); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════
//  DISCORD INTEGRATION
// ═══════════════════════════════════════════════════════════════

app.get('/api/discord/config', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        res.json(doc?.discord || {});
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/discord/config', requireActiveAuth, async (req, res) => {
    try {
        const { webhookUrl, alerts } = req.body || {};
        const url = typeof webhookUrl === 'string' ? webhookUrl.trim() : '';
        if (url && !isDiscordWebhookUrl(url)) {
            return res.status(400).json({ error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/…).' });
        }
        await upsert(Settings, { discord: { webhookUrl: url, alerts: (alerts && typeof alerts === 'object') ? alerts : {} } }, req.appUserId);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: 'Could not save Discord settings' }); }
});

app.post('/api/discord/test', requireActiveAuth, async (req, res) => {
    try {
        const { webhookUrl } = req.body || {};
        if (!webhookUrl || typeof webhookUrl !== 'string') return res.json({ ok: false, error: 'No webhook URL provided' });
        if (!isDiscordWebhookUrl(webhookUrl)) {
            return res.json({ ok: false, error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/…).' });
        }
        const resp = await fetch(webhookUrl.trim(), {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ embeds: [{ title: '✅ Scanr Notifications Connected', description: 'Discord alerts are working correctly.\nYou will receive trade notifications here.', color: 0x00e5a0 }] }),
        });
        if (!resp.ok) throw new Error(`Discord returned ${resp.status}`);
        res.json({ ok: true });
    } catch(e) { res.json({ ok: false, error: e.message }); }
});

app.get('/api/telegram/config', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const botUsername = tgBot.getBotUsername();
        res.json({ telegram: doc?.telegram || {}, botUsername });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/telegram/config', requireActiveAuth, async (req, res) => {
    try {
        const { alerts } = req.body;
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const currentTg = doc?.telegram || {};
        await upsert(Settings, { telegram: { ...currentTg, alerts: alerts || currentTg.alerts || {} } }, req.appUserId);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/telegram/disconnect', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const currentTg = doc?.telegram || {};
        currentTg.chatId = null; // Unlink
        await upsert(Settings, { telegram: currentTg }, req.appUserId);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/telegram/test', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const chatId = doc?.telegram?.chatId;
        const botToken = tgBot.getBotToken();
        if (!botToken) return res.json({ ok: false, error: 'Admin has not configured Telegram' });
        if (!chatId) return res.json({ ok: false, error: 'Link your Telegram account first' });
        const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
        const text = '✅ <b>Scanr Notifications Connected</b>\n\nTelegram alerts are working correctly.\nYou will receive trade notifications here.';
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
        });
        if (!resp.ok) throw new Error(`Telegram API returned ${resp.status}`);
        res.json({ ok: true });
    } catch(e) { res.json({ ok: false, error: e.message }); }
});

// Called from frontend after placing an order to send Discord notification (server-side only)
app.post('/api/discord/notify/order', requireActiveAuth, async (req, res) => {
    res.json({ ok: true }); // respond instantly
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        if (doc?.discord?.webhookUrl && doc?.discord?.alerts?.orderSummary !== false) {
            sendDiscordAlert(doc.discord.webhookUrl, orderSummaryEmbed(req.body));
        }
        // The bot token is admin-level (AppSettings/.env); per-user stores only
        // the chat id. sendTelegramMessage falls back to the global token.
        if (doc?.telegram?.chatId && doc?.telegram?.alerts?.orderSummary !== false) {
            sendTelegramMessage(doc.telegram.botToken, doc.telegram.chatId, orderSummaryText(req.body));
        }
    } catch(_) {}
});

// ═══════════════════════════════════════════════════════════════
//  PRICE ALERTS
// ═══════════════════════════════════════════════════════════════

app.get('/api/alerts/price', requireActiveAuth, async (req, res) => {
    try {
        const alerts = await PriceAlert.find({ userId: req.appUserId, triggered: false }).sort({ createdAt: -1 }).lean();
        res.json(alerts);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/alerts/price', requireActiveAuth, async (req, res) => {
    try {
        const { symbol, targetPrice, direction, currentPriceWhenSet } = req.body;
        if (!symbol || !targetPrice || !direction) return res.status(400).json({ error: 'Missing fields' });
        const count = await PriceAlert.countDocuments({ userId: req.appUserId, triggered: false });
        if (count >= 10) return res.status(400).json({ error: 'Max 10 active alerts allowed' });
        const alert = await PriceAlert.create({ userId: req.appUserId, symbol: symbol.toUpperCase(), targetPrice: parseFloat(targetPrice), direction, currentPriceWhenSet: parseFloat(currentPriceWhenSet) || 0 });
        res.json({ ok: true, alert });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/alerts/price/:id', requireActiveAuth, async (req, res) => {
    try {
        await PriceAlert.deleteOne({ _id: req.params.id, userId: req.appUserId });
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════
//  AI ANALYSIS ROUTES
// ═══════════════════════════════════════════════════════════════

// Get AI settings — with migration from legacy KimiSettings collection
app.get('/api/ai/settings', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const ai  = doc?.ai || {};
        // Migration: if no kimiApiKey yet, pull from legacy KimiSettings
        if (!ai.kimiApiKey) {
            const legacy = await KimiSettings.findOne({ userId: req.appUserId }).lean();
            if (legacy?.apiKey) ai.kimiApiKey = legacy.apiKey;
        }
        res.json({ provider: ai.provider === 'gemini' ? 'glm' : (ai.provider || 'glm'), kimiApiKey: ai.kimiApiKey || '', glmApiKey: ai.glmApiKey || '', claudeApiKey: ai.claudeApiKey || '' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/ai/settings', requireActiveAuth, async (req, res) => {
    try {
        const { provider, kimiApiKey, glmApiKey, claudeApiKey } = req.body;
        await upsert(Settings, { ai: { provider: provider || 'glm', kimiApiKey: kimiApiKey || '', glmApiKey: glmApiKey || '', claudeApiKey: claudeApiKey || '' } }, req.appUserId);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/ai/test', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const result = await testAIProvider(doc);
        res.json(result);
    } catch(e) { res.json({ ok: false, error: e.message }); }
});

// Proxy AI analysis — frontend sends a chart/candle prompt. This now uses the
// same provider pool and the same daily free-AI ledger as the strategy chat.
app.post('/api/ai/analyze', requireActiveAuth, async (req, res) => {
    try {
        const { prompt } = req.body;
        if (!prompt) return res.status(400).json({ ok: false, error: 'No prompt provided' });

        let provider = await AiProvider.findOne({ userId: req.appUserId, isDefault: true }).lean()
            || await AiProvider.findOne({ userId: req.appUserId }).sort({ createdAt: 1 }).lean();
        let managedPool = null;
        if (!provider) {
            managedPool = managedProviderPool();
            provider = managedPool[0] || null;
        }
        if (!provider) {
            return res.status(400).json({ ok: false, error: 'No AI provider connected. Add one in Settings → Integrations.' });
        }

        let quota = null;
        if (provider.isManaged) {
            quota = await consumeFreeQuota(req.appUserId, aiDailyLimitFor(req.appUser));
            if (!quota.ok) {
                return res.status(429).json({
                    ok: false,
                    error: 'limit_reached',
                    message: quota.error,
                    usage: {
                        used: quota.used,
                        limit: quota.limit,
                        remaining: 0,
                        percentRemaining: 0,
                    },
                });
            }
        }

        const candidates = managedPool || [provider];
        let out = null;
        let lastError = null;
        for (const candidate of candidates) {
            try {
                out = await chatWithProvider(candidate, [{ role: 'user', content: prompt }], {
                    system: 'You are Scanr AI, an expert crypto futures technical analyst. Answer with the exact JSON requested by the user. No markdown fences, no prose outside the JSON.',
                    temperature: 0.2,
                    maxTokens: 1200,
                });
                if (String(out?.text || '').trim()) break;
                lastError = new Error('The AI provider returned an empty analysis. Try again.');
                out = null;
            } catch (e) {
                lastError = e;
                if (!managedPool) throw e;
            }
        }
        if (!out) throw lastError || new Error('No AI provider is available right now. Try again shortly.');
        const text = String(out.text || '').trim();
        if (!text) throw new Error('The AI provider returned an empty analysis. Try again.');

        res.json({
            ok: true,
            result: text,
            usage: quota ? {
                used: quota.used,
                limit: quota.limit,
                remaining: quota.remaining,
                percentRemaining: quota.percentRemaining,
                isPremium: false,
            } : null,
        });
    } catch(e) {
        const msg = e.message || 'AI analysis failed';
        res.json({ ok: false, error: msg });
    }
});

// ═══════════════════════════════════════════════════════════════
//  AI PROVIDER CONNECTIONS
//  A user can connect any OpenAI-compatible or Anthropic-compatible
//  endpoint. The default connection powers Build with AI (strategy
//  copilot) and the automatic AI analysis used by the scanner.
// ═══════════════════════════════════════════════════════════════

function maskKey(key) {
    const k = String(key || '').trim();
    if (!k) return '';
    return k.length > 8 ? `${k.slice(0, 4)}••••${k.slice(-4)}` : '••••';
}

// ── Server-managed provider pool ───────────────────────────────────────
// Priority: Gemini Flash-Lite → Groq Qwen → Pollinations (keyless demo).
// The pool is only used when a user has not connected their own provider.
// All managed providers count against the same per-user daily ledger.
const FREE_PROVIDER_ID = 'env-default';
const FREE_AI_ENABLED = String(process.env.DEFAULT_AI_ENABLED ?? 'true').toLowerCase() !== 'false';
const FREE_AI = {
    label: process.env.DEFAULT_AI_LABEL || 'Scanr Free',
    // Pollinations fallback, retained for when no Gemini/Groq key is set.
    baseUrl: String(process.env.DEFAULT_AI_BASE_URL || 'https://text.pollinations.ai').replace(/\/+$/, ''),
    model: process.env.DEFAULT_AI_MODEL || 'openai',
    apiStyle: process.env.DEFAULT_AI_API_STYLE === 'anthropic' ? 'anthropic' : 'openai',
    apiKey: process.env.DEFAULT_AI_API_KEY || '',
    temperature: Number.isFinite(Number(process.env.DEFAULT_AI_TEMPERATURE)) ? Number(process.env.DEFAULT_AI_TEMPERATURE) : 0.4,
    maxTokens: Math.max(256, Number(process.env.DEFAULT_AI_MAX_TOKENS) || 1024),
    dailyLimit: Math.max(1, Number(process.env.DEFAULT_AI_DAILY_LIMIT) || 20),
    premiumDailyLimit: Math.max(1, Number(process.env.PREMIUM_AI_DAILY_LIMIT) || 200),
    adminDailyLimit: Math.max(1, Number(process.env.ADMIN_AI_DAILY_LIMIT) || 1000),
};

function aiDailyLimitFor(user) {
    if (!user) return FREE_AI.dailyLimit;
    if (user.role === 'admin') return FREE_AI.adminDailyLimit;
    if (user.accountTier === 'premium') return FREE_AI.premiumDailyLimit;
    return FREE_AI.dailyLimit;
}

// Gemini's OpenAI-compatible endpoint is a full path, not a bare host.
const MANAGED_PROVIDERS = [];
if (process.env.GEMINI_API_KEY) {
    MANAGED_PROVIDERS.push({
        _id: 'managed-gemini',
        label: 'Gemini Flash-Lite',
        baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        apiStyle: 'openai',
        apiKey: process.env.GEMINI_API_KEY,
        temperature: 0.4,
        maxTokens: Math.max(512, Number(process.env.GEMINI_MAX_TOKENS) || 1600),
        isManaged: true,
        hasKey: true,
        apiKeyMasked: 'server-managed',
    });
}
if (process.env.GROQ_API_KEY) {
    MANAGED_PROVIDERS.push({
        _id: 'managed-groq',
        label: 'Groq Qwen',
        baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
        model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
        apiStyle: 'openai',
        apiKey: process.env.GROQ_API_KEY,
        temperature: 0.35,
        maxTokens: Math.max(512, Number(process.env.GROQ_MAX_TOKENS) || 1600),
        isManaged: true,
        hasKey: true,
        apiKeyMasked: 'server-managed',
    });
}
if (FREE_AI_ENABLED) {
    MANAGED_PROVIDERS.push({
        _id: 'managed-pollinations',
        label: FREE_AI.label,
        baseUrl: FREE_AI.baseUrl,
        model: FREE_AI.model,
        apiStyle: FREE_AI.apiStyle,
        apiKey: FREE_AI.apiKey,
        temperature: FREE_AI.temperature,
        maxTokens: FREE_AI.maxTokens,
        isManaged: true,
        hasKey: !!FREE_AI.apiKey,
        apiKeyMasked: FREE_AI.apiKey ? 'server-managed' : '',
    });
}

function managedProviderPool() {
    return FREE_AI_ENABLED ? MANAGED_PROVIDERS.map((provider) => ({ ...provider })) : [];
}

function freeProvider() {
    const pool = managedProviderPool();
    if (!pool.length) return null;
    const primary = pool[0];
    return {
        ...primary,
        _id: FREE_PROVIDER_ID,
        label: FREE_AI.label,
        isDefault: true,
        isManaged: true,
        hasKey: !!primary.apiKey,
        apiKeyMasked: primary.apiKey ? 'server-managed' : '',
    };
}

// Per-user daily counters stored in MongoDB. Every account has its own
// independent cap — there is no shared global cap.
async function consumeFreeQuota(userId, limit) {
    const day = new Date().toISOString().slice(0, 10);
    const max = Math.max(1, Number(limit) || FREE_AI.dailyLimit);

    // Atomic conditional increment: only succeeds while count < limit.
    let doc = await AiUsage.findOneAndUpdate(
        { userId, day, count: { $lt: max } },
        { $inc: { count: 1 } },
        { new: true }
    );

    if (!doc) {
        // First request of the day for this user — create the counter.
        try {
            doc = await AiUsage.create({ userId, day, count: 1 });
        } catch (e) {
            if (e?.code === 11000) {
                // A concurrent request created it; retry the conditional
                // increment once so both requests still count correctly.
                doc = await AiUsage.findOneAndUpdate(
                    { userId, day, count: { $lt: max } },
                    { $inc: { count: 1 } },
                    { new: true }
                );
            } else {
                throw e;
            }
        }
    }

    if (!doc) {
        const current = await AiUsage.findOne({ userId, day }).lean();
        const used = current?.count || max;
        return {
            ok: false,
            error: `The free AI limit (${max} messages/day) is used up. Connect your own provider in Settings → Integrations to keep building.`,
            used,
            limit: max,
            remaining: 0,
            percentRemaining: 0,
        };
    }

    const remaining = Math.max(0, max - doc.count);
    return {
        ok: true,
        used: doc.count,
        limit: max,
        remaining,
        percentRemaining: max > 0 ? Math.round((remaining / max) * 1000) / 10 : 0,
    };
}

// Read-only quota summary for the UI (chat header, chart-analysis panels,
// and the home/copilot meters). Does not increment usage.
async function getAiQuota(user) {
    const day = new Date().toISOString().slice(0, 10);
    const limit = aiDailyLimitFor(user);
    const userId = String(user?._id || user || '');
    const doc = userId ? await AiUsage.findOne({ userId, day }).lean() : null;
    const used = doc?.count || 0;
    const remaining = Math.max(0, limit - used);
    return {
        used,
        limit,
        remaining,
        percentRemaining: limit > 0 ? Math.round((remaining / limit) * 1000) / 10 : 0,
        isPremium: false,
    };
}

app.get('/api/ai/quota', requireActiveAuth, async (req, res) => {
    try {
        res.json({ ok: true, ...(await getAiQuota(req.appUser)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// Legacy chart-analysis usage endpoint used by useAiAnalysis / Terminal /
// CoinDetail. It now reports the same shared daily ledger.
app.get('/api/analysis/usage', requireActiveAuth, async (req, res) => {
    try {
        res.json({ ok: true, ...(await getAiQuota(req.appUser)) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// Never send a raw key back to the browser.
function publicProvider(doc) {
    return {
        _id: doc._id,
        label: doc.label,
        baseUrl: doc.baseUrl,
        model: doc.model,
        apiStyle: doc.apiStyle,
        temperature: doc.temperature,
        maxTokens: doc.maxTokens,
        isDefault: !!doc.isDefault,
        isManaged: !!doc.isManaged,
        hasKey: doc.isManaged ? !!doc.hasKey : !!String(doc.apiKey || '').trim(),
        apiKeyMasked: doc.isManaged ? (doc.hasKey ? 'server-managed' : '') : maskKey(doc.apiKey),
        lastTestOk: doc.lastTestOk,
        lastTestMessage: doc.lastTestMessage,
        lastTestedAt: doc.lastTestedAt,
        updatedAt: doc.updatedAt,
    };
}

async function validateProviderInput(body) {
    const label = String(body?.label || '').trim();
    const baseUrl = String(body?.baseUrl || '').trim();
    const model = String(body?.model || '').trim();
    if (!label) return 'Give this connection a name.';
    if (!/^https?:\/\/.+/i.test(baseUrl)) return 'Base URL must start with http:// or https://';
    if (/[?#\\]/.test(baseUrl)) return 'Base URL must not contain a query, fragment or backslash.';
    const check = await validateOutboundUrl(baseUrl, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
    if (!check.ok) return check.error;
    if (!model) return 'Pick or type a model name.';
    return '';
}

app.get('/api/ai/providers', requireActiveAuth, async (req, res) => {
    try {
        const docs = await AiProvider.find({ userId: req.appUserId }).sort({ isDefault: -1, updatedAt: -1 }).lean();
        const providers = docs.map(publicProvider);
        const free = freeProvider();
        if (free) {
            const hasDefault = providers.some((p) => p.isDefault);
            providers.push({ ...publicProvider(free), isDefault: !hasDefault });
        }
        res.json({ ok: true, providers });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/ai/providers', requireActiveAuth, async (req, res) => {
    try {
        const problem = await validateProviderInput(req.body);
        if (problem) return res.status(400).json({ ok: false, error: problem });

        const { _id, label, baseUrl, model, apiStyle, temperature, maxTokens } = req.body;
        const makeDefault = !!req.body.isDefault;
        const payload = {
            label: String(label).trim().slice(0, 60),
            baseUrl: String(baseUrl).trim().replace(/\/+$/, ''),
            model: String(model).trim().slice(0, 120),
            apiStyle: apiStyle === 'anthropic' ? 'anthropic' : 'openai',
            temperature: Number.isFinite(Number(temperature)) ? Math.min(2, Math.max(0, Number(temperature))) : 0.4,
            maxTokens: Number.isFinite(Number(maxTokens)) ? Math.min(32000, Math.max(16, Number(maxTokens))) : 1024,
        };
        // An empty apiKey on an update means "keep the stored key".
        const incomingKey = req.body.apiKey;
        if (typeof incomingKey === 'string' && incomingKey.trim()) payload.apiKey = incomingKey.trim();

        if (_id === FREE_PROVIDER_ID) {
            return res.status(400).json({ ok: false, error: 'The free provider is managed by the server.' });
        }

        let doc;
        if (_id) {
            doc = await AiProvider.findOne({ _id, userId: req.appUserId });
            if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
            const wasDefault = doc.isDefault;
            Object.assign(doc, payload);
            await doc.save();
            // Unticking "Use as default" hands the role to another connection.
            if (wasDefault && req.body.isDefault === false) {
                const other = await AiProvider.findOne({ userId: req.appUserId, _id: { $ne: doc._id } }).sort({ updatedAt: -1 });
                if (other) {
                    doc.isDefault = false;
                    await doc.save();
                    other.isDefault = true;
                    await other.save();
                }
            }
        } else {
            const count = await AiProvider.countDocuments({ userId: req.appUserId });
            doc = await AiProvider.create({
                ...payload,
                userId: req.appUserId,
                isDefault: makeDefault || count === 0,
            });
        }

        if (makeDefault) {
            await AiProvider.updateMany({ userId: req.appUserId, _id: { $ne: doc._id } }, { $set: { isDefault: false } });
            doc.isDefault = true;
            await doc.save();
        }
        res.json({ ok: true, provider: publicProvider(doc) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.delete('/api/ai/providers/:id', requireActiveAuth, async (req, res) => {
    try {
        if (req.params.id === FREE_PROVIDER_ID) {
            return res.status(400).json({ ok: false, error: 'The free provider is managed by the server.' });
        }
        const doc = await AiProvider.findOneAndDelete({ _id: req.params.id, userId: req.appUserId });
        if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
        // Promote another connection so there is always a usable default.
        if (doc.isDefault) {
            const next = await AiProvider.findOne({ userId: req.appUserId }).sort({ updatedAt: -1 });
            if (next) { next.isDefault = true; await next.save(); }
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/ai/providers/:id/default', requireActiveAuth, async (req, res) => {
    try {
        if (req.params.id === FREE_PROVIDER_ID) {
            return res.status(400).json({ ok: false, error: 'The free provider is managed by the server.' });
        }
        const doc = await AiProvider.findOne({ _id: req.params.id, userId: req.appUserId });
        if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
        await AiProvider.updateMany({ userId: req.appUserId }, { $set: { isDefault: false } });
        doc.isDefault = true;
        await doc.save();
        res.json({ ok: true, provider: publicProvider(doc) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Test either a saved connection (by id) or the values currently in the form.
app.post('/api/ai/providers/test', requireActiveAuth, async (req, res) => {
    try {
        const { _id, providerId, baseUrl, apiKey, model, apiStyle } = req.body;
        let cfg = null;
        const id = _id || providerId;
        if (id === FREE_PROVIDER_ID) {
            const primary = freeProvider();
            return res.json({
                ok: true,
                message: `${FREE_AI.label} is managed by Scanr and ready to use.`,
                reply: primary?.model || FREE_AI.model,
            });
        }
        if (id) {
            const doc = await AiProvider.findOne({ _id: id, userId: req.appUserId }).lean();
            if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
            cfg = {
                ...doc,
                ...(baseUrl ? { baseUrl } : {}),
                ...(model ? { model } : {}),
                ...(apiStyle ? { apiStyle } : {}),
                ...(apiKey ? { apiKey } : {}),
            };
        } else {
            cfg = { baseUrl, apiKey, model, apiStyle };
        }
        // A failed test is a normal outcome — record it instead of letting the
        // throw skip the update (that used to leave a stale "Verified" badge).
        const urlCheck = await validateOutboundUrl(cfg.baseUrl, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
        if (!urlCheck.ok) return res.json({ ok: false, error: urlCheck.error });
        let result;
        try {
            result = await testProviderConnection(cfg);
        } catch (e) {
            result = { ok: false, error: e.message };
        }
        if (id && id !== FREE_PROVIDER_ID) {
            await AiProvider.updateOne(
                { _id: id, userId: req.appUserId },
                { $set: { lastTestOk: !!result.ok, lastTestMessage: result.ok ? result.message : (result.error || ''), lastTestedAt: new Date() } }
            );
        }
        res.json(result);
    } catch (e) { res.json({ ok: false, error: e.message }); }
});

app.post('/api/ai/providers/models', requireActiveAuth, async (req, res) => {
    try {
        const { providerId, baseUrl, apiKey, apiStyle } = req.body;
        if (providerId === FREE_PROVIDER_ID) {
            const primary = freeProvider();
            return res.json({ ok: true, models: [primary?.model || FREE_AI.model] });
        }
        let cfg = { baseUrl, apiKey, apiStyle };
        if (providerId) {
            const doc = await AiProvider.findOne({ _id: providerId, userId: req.appUserId }).lean();
            if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
            cfg = {
                baseUrl: baseUrl || doc.baseUrl,
                apiKey: apiKey || doc.apiKey,
                apiStyle: apiStyle || doc.apiStyle,
            };
        }
        const urlCheck = await validateOutboundUrl(cfg.baseUrl, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
        if (!urlCheck.ok) return res.json({ ok: false, error: urlCheck.error });
        const models = await listProviderModels(cfg);
        res.json({ ok: true, models });
    } catch (e) { res.json({ ok: false, error: e.message }); }
});

// Chat used by the Build with AI page. Falls back to the default connection.
app.post('/api/ai/chat', requireActiveAuth, async (req, res) => {
    try {
        const { messages, providerId, system, temperature } = req.body;
        if (!Array.isArray(messages) || !messages.length) {
            return res.status(400).json({ ok: false, error: 'No messages to send.' });
        }
        let provider = null;
        let managedPool = null;
        if (providerId === FREE_PROVIDER_ID) {
            managedPool = managedProviderPool();
            provider = managedPool[0] || null;
        } else if (providerId) {
            if (!mongoose.Types.ObjectId.isValid(providerId)) {
                return res.status(400).json({ ok: false, error: 'That AI provider no longer exists. Refresh the page and try again.' });
            }
            provider = await AiProvider.findOne({ _id: providerId, userId: req.appUserId }).lean();
        } else {
            provider = await AiProvider.findOne({ userId: req.appUserId, isDefault: true }).lean()
                || await AiProvider.findOne({ userId: req.appUserId }).sort({ createdAt: 1 }).lean();
            if (!provider) {
                managedPool = managedProviderPool();
                provider = managedPool[0] || null;
            }
        }
        if (!provider) {
            return res.status(400).json({ ok: false, error: 'No AI provider connected. Add one in Settings → Integrations.' });
        }
        let freeQuota = null;
        if (provider.isManaged) {
            freeQuota = await consumeFreeQuota(req.appUserId, aiDailyLimitFor(req.appUser));
            if (!freeQuota.ok) {
                return res.status(429).json({
                    ok: false,
                    error: freeQuota.error,
                    usage: {
                        used: freeQuota.used,
                        limit: freeQuota.limit,
                        remaining: 0,
                        percentRemaining: 0,
                    },
                });
            }
        }
        const marketContext = await buildMarketContext(messages);
        const combinedSystem = [system, marketContext].filter(Boolean).join('\n\n');

        // Try the managed pool in order (Gemini → Groq → Pollinations).
        // A user-connected provider is used directly with no hidden fallback.
        const candidates = managedPool || [provider];
        let out = null;
        let usedProvider = provider;
        let lastError = null;
        for (const candidate of candidates) {
            try {
                out = await chatWithProvider(candidate, messages, { system: combinedSystem, temperature });
                // (chatWithProvider validates candidate.baseUrl against private/internal hosts)
                usedProvider = candidate;
                if (String(out?.text || '').trim()) break;
                lastError = new Error('The model answered with internal reasoning only. Raise "Max tokens" for this provider in Settings → Integrations (try 4096).');
                out = null;
            } catch (e) {
                lastError = e;
                if (!managedPool) throw e;
            }
        }
        if (!out) throw lastError || new Error('No AI provider is available right now. Try again shortly.');
        if (!String(out.text || '').trim()) {
            throw new Error('The model answered with internal reasoning only. Raise "Max tokens" for this provider in Settings → Integrations (try 4096).');
        }
        res.json({
            ok: true,
            reply: out.text,
            usage: out.usage,
            model: out.model,
            provider: { label: usedProvider.label, model: out.model || usedProvider.model, managed: !!usedProvider.isManaged },
            free: freeQuota ? {
                used: freeQuota.used,
                limit: freeQuota.limit,
                remaining: freeQuota.remaining,
                percentRemaining: freeQuota.percentRemaining,
            } : undefined,
        });
    } catch (e) {
        res.status(502).json({ ok: false, error: e.message });
    }
});

// ═══════════════════════════════════════════════════════════════
//  SPA PAGE ROUTES
//  The frontend (frontend/) is normally deployed separately (e.g. Vercel)
//  against this backend's API, so public-react/ won't exist here in that
//  setup — only API/socket routes above apply, and any other GET 404s as
//  JSON. If public-react/ IS present (a local single-origin build, built
//  via `npm run build` in frontend/), serve it with an SPA fallback so
//  React Router can resolve client-side routes too.
// ═══════════════════════════════════════════════════════════════
// Body-parser and other middleware errors come back as JSON (not an HTML
// error page) so the UI can show a readable message — for example a journal
// screenshot that is over the 4 MB request limit.
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'That file is too large. Use a screenshot under 3 MB.' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Request body is not valid JSON.' });
    return res.status(err?.status || 500).json({ ok: false, error: err?.message || 'Server error.' });
});

const REACT_BUILD = path.join(__dirname, 'public-react');
const REACT_INDEX = path.join(REACT_BUILD, 'index.html');
const hasReactBuild = fs.existsSync(REACT_INDEX);

if (hasReactBuild) {
    app.use(express.static(REACT_BUILD, { index: false }));
    app.get('*', (req, res) => res.sendFile(REACT_INDEX));
} else {
    app.get('*', (req, res) => res.status(404).json({ error: 'Not found' }));
}

// ═══════════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════════
async function createAdminIfNeeded() {
    const existing = await User.findOne({ role: 'admin' });
    if (existing) return;
    const email    = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) {
        console.log('No ADMIN_EMAIL/ADMIN_PASSWORD in .env — skipping admin creation.');
        return;
    }
    const hash = await bcrypt.hash(password, 10);
    await User.create({ firstName: 'Admin', lastName: '', email: email.toLowerCase(), password: hash, role: 'admin', accountTier: 'premium', licenseStatus: 'active' });
    console.log(`Admin account created: ${email}`);
}

// Price alert checker — runs every 30 seconds
async function checkPriceAlerts() {
    try {
        const alerts = await PriceAlert.find({ triggered: false }).lean();
        if (!alerts.length) return;
        // Group by symbol to batch fetch
        const symbols = [...new Set(alerts.map(a => a.symbol))];
        const prices = {};
        await Promise.all(symbols.map(async sym => {
            try {
                const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${sym}`);
                const j = await r.json();
                if (j.price) prices[sym] = parseFloat(j.price);
            } catch(_) {}
        }));
        for (const alert of alerts) {
            const currentPrice = prices[alert.symbol];
            if (!currentPrice) continue;
            const triggered =
                (alert.direction === 'above' && currentPrice >= alert.targetPrice) ||
                (alert.direction === 'below' && currentPrice <= alert.targetPrice);
            if (!triggered) continue;
            await PriceAlert.findByIdAndUpdate(alert._id, { triggered: true, triggeredAt: new Date() });
            // Emit to user's socket room
            io.to(alert.userId).emit('price_alert:triggered', { ...alert, currentPrice });
            // Send Discord notification
            try {
                const settings = await Settings.findOne({ userId: alert.userId }).lean();
                if (settings?.discord?.webhookUrl && settings?.discord?.alerts?.priceAlert !== false) {
                    sendDiscordAlert(settings.discord.webhookUrl, priceAlertEmbed({ symbol: alert.symbol, targetPrice: alert.targetPrice, currentPrice, direction: alert.direction }));
                }
                if (settings?.telegram?.chatId && settings?.telegram?.alerts?.priceAlert !== false) {
                    sendTelegramMessage(settings.telegram.botToken, settings.telegram.chatId, priceAlertText({ symbol: alert.symbol, targetPrice: alert.targetPrice, currentPrice, direction: alert.direction }));
                }
            } catch(_) {}
        }
    } catch(e) { console.error('[PriceAlerts] checker error:', e.message); }
}

connectDB()
    .then(async () => {
        await ensureSessionIndexes();
        // Drop stale singleton_1 index from AppSettings (leftover from old schema)
        try { await AppSettings.collection.dropIndex('singleton_1'); } catch (_) {}
        await createAdminIfNeeded();
        // Promote pre-existing admin accounts (created before accountTier
        // existed) so the admin UI and every premium check see them as premium.
        await User.updateMany(
            { role: 'admin', accountTier: { $ne: 'premium' } },
            { $set: { accountTier: 'premium' } }
        );
        tgBot.startTelegramPolling();
        // Seed the editable FOMC/CPI/Jobs macro schedule once (idempotent).
        macroSchedule.seedMacroSchedule().catch((e) => console.error('[MacroSeed] startup failed:', e.message));
        httpServer.listen(PORT, () => {
            console.log(`RSI + MACD Scanner running at http://localhost:${PORT}`);
            // Economic Calendar data jobs: DefiLlama unlocks (8h) + CryptoPanic news (10m).
            if (process.env.DISABLE_CALENDAR_JOBS !== '1') {
                unlockSync.startUnlockScheduler();
                newsSync.startNewsScheduler();
            }
        });
        // Trading jobs are heavy and can resume old bots on boot. Small hosts
        // can disable them with DISABLE_TRADING_JOBS=1 while keeping the rest
        // of the app (scanner, terminal, backtesting, strategy builder) live.
        if (process.env.DISABLE_TRADING_JOBS !== '1') {
            await autopilot.resumeOnBoot();
            await dayAgent.resumeOnBoot();
            await strategyBot.resumeActiveBots();

            // Exchange TP/SL can close a position after a strategy has stopped
            // (max drawdown, manual stop). Keep the local records accurate even
            // when no scan cycle is running.
            const reconcileBotTrades = async () => {
                try {
                    const userIds = await BotTrade.distinct('userId', { status: 'open' });
                    for (const userId of userIds) {
                        await strategyBot.reconcileOpenTrades(userId, { throttleMs: 60000 });
                    }
                } catch (_) { /* exchange/DB hiccup — retry next minute */ }
            };
            reconcileBotTrades();
            setInterval(reconcileBotTrades, 60000);
        }
        setInterval(checkPriceAlerts, 30000);
        // Economic Calendar Discord/Telegram alerts for watchlisted coins.
        const runCalendarAlerts = () => calendarRoutes.checkCalendarAlerts()
            .catch((e) => console.error('[CalendarAlerts] checker error:', e.message));
        runCalendarAlerts();
        setInterval(runCalendarAlerts, 60000);
        // Auto-journaled terminal trades: refresh open entries and close them
        // with the exchange's real exit fill, P&L and exit chart context.
        journalSync.startJournalSync(15000);
        // Strategy-bot trades land in the journal the same way, with entry and
        // exit chart context drawn as screenshots by the journal page.
        journalBot.startBotJournalSync(15000);
    })
    .catch(err => {
        console.error('Failed to connect to MongoDB:', err.message);
        process.exit(1);
    });
