const path     = require('path');
const { isBinanceErrorPayload } = require('./utils/binanceResult');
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
    AgentSettings, AgentSession, AgentTrade, AgentState, AutopilotState,
    FundedChallenge, ChallengeTrade, Contact,
    Strategy, BotTrade, PriceAlert, AiProvider, CopilotUsage,
    OandaStore, DemoAccount, DemoPosition, DemoOrder, DemoTrade,
    ChatMessage, JournalTrade,
} = require('./models');
const allModels = require('./models');
const uploadsAuth = require('./uploadsAuth');
const userDeletion = require('./userDeletion');
const secretBox = require('./utils/secretBox');
const pricingSettings = require('./utils/pricingSettings');
const passwordPolicy = require('./utils/passwordPolicy');
const { createTelegramLinkToken } = require('./utils/telegramLink');
const { sessionTokenProblem, sessionVersionProblem, passwordChangeAllowed, adminSessionProblem, publicUserDto } = require('./utils/authGuard');
const authTokens = require('./utils/authTokens');
const mailer = require('./utils/mailer');
const loginRateLimit = require('./utils/loginRateLimit');
const { checkCsrfRequest } = require('./utils/csrfGuard');
const adminDtos = require('./utils/adminDtos');
const orderReceipts = require('./utils/orderReceipts');
const terminalInput = require('./utils/terminalInput');
const secretHash = require('./utils/secretHash');
const secretMigration = require('./utils/secretMigration');
const limitProtection = require('./utils/limitProtection');
const { verifyProtectionAccount } = require('./utils/accountGuard');
const idempotency = require('./utils/idempotency');
const leverageGuard = require('./utils/leverageGuard');
const orderFilters = require('./utils/orderFilters');
const { isKillSwitchRequest } = require('./utils/killSwitchPaths');
const drawingsStore = require('./drawingsStore');
const demoRoutes      = require('./demo_routes');
const demoBroker      = require('./demo_broker');
const autopilot      = require('./autopilot');
const dayAgent       = require('./dayAgent');
const strategyRoutes = require('./strategy_routes');
const terminalOps = require('./terminalOps');
const { closeAllPositions } = require('./utils/closeAll');
const indicatorRoutes = require('./indicator_routes');
const calendarRoutes = require('./calendar_routes');
const unlockSync = require('./unlockSync');
const newsSync = require('./newsSync');
const macroSync = require('./macroSync');
const journalRoutes = require('./journal_routes');
const copilotRoutes = require('./copilot_routes');
const notificationRoutes = require('./notification_routes');
const referralRoutes = require('./referral_routes');
const referrals = require('./referrals');
const shareRoutes = require('./share_routes');
const chartRoutes = require('./chart_routes');
const affiliateRoutes = require('./affiliate_routes');
const affiliates = require('./affiliates');
const chatService = require('./chat');
const chatRoutes = require('./chat_routes');
const notifications = require('./notifications');
const challengeRoutes = require('./challenge_routes');
const journalSync  = require('./journal_sync');
const journalBot   = require('./journal_bot');
const backtestRoutes = require('./backtest_routes');
const strategyBacktestRoutes = require('./strategyBacktestRoutes');
const strategyBot    = require('./strategyBot');
const dcaBot         = require('./dcaBot');
const gridBot        = require('./gridBot');
const dcaRoutes      = require('./dca_routes');
const gridRoutes     = require('./grid_routes');
const tradingViewWebhook = require('./tradingViewWebhook');
const binanceApi     = require('./binance');
const oandaRoutes    = require('./oanda_routes');
const screenerRoutes = require('./screener_routes');
const smartOrderRoutes = require('./smartOrder_routes');
const smartOrders = require('./smartOrders');
const oanda          = require('./oanda');
const forexData      = require('./forexData');
const instruments    = require('./instruments');
const { getOandaStore } = require('./utils/oandaStore');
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
    originOf:        aiOriginOf,
    resolveProviderConfig,
} = require('./aiProviders');

const app        = express();
const httpServer = http.createServer(app);
const PORT  = process.env.PORT || 3000;
const USER  = 'default';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
// SYS-09: fail boot in production without a dedicated credential encryption key.
credentials.assertCredentialsKey();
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

// SYS-04: unauthenticated health check for the platform/load balancer
// (render.yaml healthCheckPath). No data beyond liveness.
app.get('/api/health', (req, res) => res.json({ ok: true }));
if (IS_PRODUCTION) {
    for (const key of ['PUBLIC_BASE_URL', 'FRONTEND_URL']) {
        const v = String(process.env[key] || '').trim();
        if (v && (/^http:\/\//i.test(v) || /\/\/\d{1,3}(\.\d{1,3}){3}([:/]|$)/.test(v))) {
            console.warn(`[SYS-04] ${key} is plain HTTP or a bare IP (${v}) — production traffic must be TLS behind a real hostname.`);
        }
    }
    if (!String(process.env.PUBLIC_BASE_URL || '').trim()) {
        console.warn('[SYS-04] PUBLIC_BASE_URL is not set — webhook/share URLs will be derived from request headers.');
    }
}

const io = new Server(httpServer, { cors: corsOptions });
dayAgent.setIO(io);
strategyBot.setIO(io);
dcaBot.setIO(io);
gridBot.setIO(io);
// Realtime in-app notification push (the frontend also polls as a fallback).
notifications.setEmitter((userId, payload) => {
    try { io.to(String(userId)).emit('notification:new', payload); } catch (_) { /* best effort */ }
});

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

// SYS-08: fail-closed CSRF origin check for state-changing API calls. Requests with
// no Origin/Referer are rejected unless they opt in as an API client with the
// X-Requested-With header (preflight-controlled by CORS). Only the token-authenticated
// TradingView webhook path is exempt server-to-server.
app.use((req, res, next) => {
    const verdict = checkCsrfRequest({
        method: req.method, path: req.path,
        origin: req.headers.origin, referer: req.headers.referer,
        host: req.headers.host, forwardedHost: req.headers['x-forwarded-host'],
        allowedOrigins: ALLOWED_ORIGINS, isProduction: IS_PRODUCTION,
        requestedWith: req.headers['x-requested-with'],
    });
    if (verdict.ok) return next();
    return res.status(verdict.status || 403).json({ error: 'Cross-site request blocked', reason: verdict.reason });
});

// Share express-session with Socket.io so sockets know their userId
io.use((socket, next) => {
    const mockRes = { getHeader:()=>{}, setHeader:()=>{}, end:()=>{}, writeHead:()=>{}, on:()=>{}, once:()=>{}, removeListener:()=>{} };
    sessionMW(socket.request, mockRes, next);
});
io.on('connection', socket => {
    const uid = socket.request.session?.userId;
    if (uid) {
        socket.join(uid);
        // Community chat rooms: every signed-in socket receives public channel
        // events; admins also receive private support thread events.
        socket.join('chat-public');
        User.findById(uid).select('role').lean()
            .then((u) => { if (u && u.role === 'admin') socket.join('admins'); })
            .catch(() => {});
    }
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// Journal screenshots / chat images / payment proofs are private [SYS-03, SYS-14, SYS-29].
// Require a signed-in session AND owner/thread authorization for the exact file.
app.use('/uploads', async (req, res, next) => {
    try {
        if (!req.session || !req.session.userId) return res.status(401).json({ error: 'Not authenticated' });
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).json({ error: 'Method not allowed' });
        const user = await User.findById(req.session.userId).select('role').lean();
        if (!user) return res.status(401).json({ error: 'Not authenticated' });
        const check = await uploadsAuth.authorizeUpload({
            urlPath: `/uploads${req.path}`, userId: String(req.session.userId), isAdmin: user.role === 'admin',
            models: { JournalTrade, ChatMessage },
        });
        if (!check.allowed) return res.status(404).json({ error: 'Not found' });
        next();
    } catch (e) {
        console.error('[uploads] authorization error:', e.message);
        res.status(500).json({ error: 'Could not verify access to this file.' });
    }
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
// SYS-18: the Discord test endpoint is a webhook relay — throttle per user + webhook.
const discordTestRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 5, message: 'Too many Discord test messages. Wait a minute and try again.' })((req) => {
    const raw = String(req.body?.useSaved ? 'saved' : (req.body?.webhookUrl || '')).trim().toLowerCase();
    return `${req.session?.userId || req.appUserId || 'anon'}|${raw.slice(0, 160)}`;
});

// Requires logged-in session with a valid single-session token (no license check).
// SYS-07: tokenless/legacy sessions are rejected with 401 reauth_required.
// SYS-28: while a password change is required, only these auth endpoints stay reachable.
const _passwordChangeAllowed = passwordChangeAllowed;

async function requireAuth(req, res, next) {
    if (!req.session || !req.session.userId) {
        if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
        return res.redirect('/login');
    }
    try {
        const user = await User.findById(req.session.userId).select('role activeSessionToken mustChangePassword sessionVersion').lean();
        const problem = sessionTokenProblem(user, req.session.sessionToken) || sessionVersionProblem(user, req.session.sessionVersion);
        if (problem) {
            req.session.destroy(() => {});
            if (req.originalUrl.startsWith('/api/')) return res.status(problem.status).json({ error: problem.reason === 'session_replaced' ? 'session_ended' : 'reauth_required', reason: problem.reason });
            return res.redirect('/login');
        }
        // SYS-28: a bootstrap admin must rotate the seeded password before using anything else.
        if (user.mustChangePassword && !_passwordChangeAllowed(req.originalUrl)) {
            if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'Password change required before continuing.', mustChangePassword: true });
            return res.redirect('/settings');
        }
        req.appUserId = req.session.userId;
        next();
    } catch (e) {
        console.error('[auth] session validation failed:', e.message);
        res.status(500).json({ error: 'Could not verify your session. Please try again.' });
    }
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
    // Perf: several routes re-apply this middleware after the global mount;
    // the checks below already ran for this exact request/session.
    if (req.appUser && String(req.appUserId) === String(req.session.userId)) return next();
    try {
        const user = await User.findById(req.session.userId)
            .select('role licenseStatus licenseExpiresAt licenseKey mustChangePassword activeSessionToken sessionVersion').lean();
        if (!user) {
            req.session.destroy(() => {});
            if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
            return res.redirect('/login');
        }
        // Single-session enforcement, fail-closed: missing/mismatched tokens are rejected [SYS-07].
        const tokenProblem = sessionTokenProblem(user, req.session.sessionToken) || sessionVersionProblem(user, req.session.sessionVersion);
        if (tokenProblem) {
            req.session.destroy(() => {});
            if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: tokenProblem.reason === 'session_replaced' ? 'session_ended' : 'reauth_required', reason: tokenProblem.reason, message: tokenProblem.reason === 'session_replaced' ? 'Your session was ended because your account was accessed from another location.' : 'Please sign in again.' });
            return res.redirect('/login');
        }
        // SYS-28: forced rotation applies to every active-auth route as well.
        if (user.mustChangePassword && !_passwordChangeAllowed(req.originalUrl)) {
            if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'Password change required before continuing.', mustChangePassword: true });
            return res.redirect('/settings');
        }
        req.appUserId = req.session.userId;
        req.appUser = user;
        if (user.role === 'admin') return next();
        // SYS-06/BOT-59: kill switches are never licence-gated — a suspended
        // or expired user can always pause/stop/close/delete and close
        // positions, even though creating/resuming/trading stays blocked.
        if (isKillSwitchRequest(req.method, req.originalUrl)) return next();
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
        next();
    } catch (e) { res.status(500).json({ error: e.message }); }
}

// Requires admin role — verified against the database on every request so a
// demoted admin loses access immediately (session role alone can be stale).
// C4: these routes are defined BEFORE app.use('/api/', requireActiveAuth), so
// requireAdmin must itself run the same session checks normal auth runs
// (single-session token, sessionVersion revocation, mustChangePassword) —
// otherwise a revoked or bootstrap admin session keeps full admin API access.
async function requireAdmin(req, res, next) {
    if (!req.session?.userId) {
        if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'Admin only' });
        return res.redirect('/');
    }
    let user;
    try {
        user = await User.findById(req.session.userId)
            .select('role activeSessionToken mustChangePassword sessionVersion').lean();
    } catch (_) {
        return res.status(500).json({ error: 'Authorization check failed' });
    }
    if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const problem = adminSessionProblem(user, req.session, req.originalUrl);
    if (problem) {
        if (problem.reason === 'must_change_password') {
            return res.status(403).json({ error: 'Password change required before continuing.', mustChangePassword: true });
        }
        req.session.destroy(() => {});
        return res.status(problem.status || 401).json({
            error: problem.reason === 'session_replaced' ? 'session_ended' : 'reauth_required',
            reason: problem.reason,
        });
    }
    req.session.role = 'admin';
    req.appUserId = req.session.userId;
    return next();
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
        const { firstName, lastName, email, password, ref, aff } = req.body || {};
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
        try { passwordPolicy.assertStrongPassword(password, { email: cleanEmail }); }
        catch (e) { return res.status(400).json({ error: e.message }); }
        const existing = await User.findOne({ email: cleanEmail });
        // SYS-05: generic response — never confirm whether an email is registered.
        if (existing) return res.status(400).json({ error: 'Could not create account. If you already have an account, sign in or reset your password.' });
        const hash = await bcrypt.hash(password, 10);
        const sessionToken = crypto.randomUUID();
        const user = await User.create({
            firstName: cleanFirst,
            lastName:  cleanLast,
            email:     cleanEmail,
            password:  hash,
            licenseStatus: 'active',
            emailVerificationRequired: true,
            emailVerifiedAt: null,
            sessionVersion: 0,
            activeSessionToken: sessionToken,
            activeSessionAt: new Date(),
            onboarding: { required: true, completed: false, tourRequired: true, tourCompleted: false },
        });
        // Referral programme: attach the new account to the link that invited
        // it. A bad or unknown code never blocks sign-up.
        let referralResult = { applied: false, reason: 'no_code' };
        const refRaw = typeof ref === 'string' ? ref.trim().slice(0, 64) : '';
        if (refRaw) {
            try { referralResult = await referrals.attributeSignup(user, refRaw); }
            catch (err) { console.error('[register] referral attribution failed:', err.message); referralResult = { applied: false, reason: 'error' }; }
        }
        // Influencer / affiliate programme: the /r/<slug> cookie (or the `aff`
        // field forwarded from ?aff=slug) attributes this brand-new account.
        let affiliateResult = { applied: false, reason: 'no_link' };
        try {
            const affSlug = affiliates.cookieValue(req.headers.cookie, affiliates.AFFILIATE_COOKIE)
                || (typeof aff === 'string' ? aff.trim().slice(0, 48) : '');
            if (affSlug) affiliateResult = await affiliates.attributeSignupBySlug(user, affSlug);
        } catch (err) { console.error('[register] affiliate attribution failed:', err.message); affiliateResult = { applied: false, reason: 'error' }; }
        await regenerateSession(req);
        req.session.userId = user._id.toString();
        req.session.role   = user.role;
        req.session.sessionToken = sessionToken;
        req.session.sessionVersion = 0;
        // SYS-05: send the verification link (hashed token at rest, 24h expiry).
        // Mail failure never blocks sign-up; resend is available in settings.
        try {
            const verifyToken = authTokens.generateToken();
            await User.updateOne({ _id: user._id }, { $set: { emailVerifyTokenHash: authTokens.hashToken(verifyToken), emailVerifyTokenExpiresAt: new Date(Date.now() + 24 * 3600000) } });
            await mailer.sendMail({
                to: cleanEmail,
                subject: 'Verify your Scanr email',
                text: `Welcome to Scanr. Verify your email address:\n${mailer.frontendBase()}/verify-email?token=${verifyToken}\nThis link expires in 24 hours.`,
            });
        } catch (e) { console.error('[register] verification email failed:', e.message); }
        res.json({ ok: true, referral: referralResult, affiliate: affiliateResult });
    } catch (e) { console.error('[register]', e.message); res.status(500).json({ error: 'Could not create account' }); }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const ip          = req.ip || req.socket.remoteAddress || 'unknown';
        const userAgent   = String(req.headers['user-agent'] || '').slice(0, 300);
        const { email, password, deviceFingerprint, totpCode } = req.body || {};
        if (typeof email !== 'string' || typeof password !== 'string' || !email || !password)
            return res.status(400).json({ error: 'Email and password are required' });
        const cleanEmail = email.trim().toLowerCase();
        // SYS-05: per-IP + per-account throttling in the shared Mongo store
        // (survives restarts/instances); in-memory IP limiter is the fallback
        // if the store is unreachable.
        let rateBlocked = false;
        try {
            rateBlocked = (await loginRateLimit.checkLoginAllowed(allModels.AuthAttempt, { ip, email: cleanEmail })).blocked;
        } catch (_) { rateBlocked = !_checkRateLimit(ip); }
        if (rateBlocked)
            return res.status(429).json({ error: 'Too many login attempts. Try again in 15 minutes.' });
        const user = await User.findOne({ email: cleanEmail });
        // Dummy compare for unknown users: timing must not reveal registration.
        const passwordOk = user
            ? await bcrypt.compare(password, user.password)
            : await bcrypt.compare(password, '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv').catch(() => false);
        if (!user || !passwordOk) {
            _recordAttempt(ip);
            await loginRateLimit.recordLoginFailure(allModels.AuthAttempt, { ip, email: cleanEmail }).catch(() => {});
            return res.status(401).json({ error: 'Invalid email or password' });
        }
        // SYS-05 MFA: password alone is not enough when TOTP is enabled.
        if (user.totpEnabledAt && user.totpSecretEnc) {
            const code = typeof totpCode === 'string' ? totpCode.trim() : '';
            if (!code) return res.status(401).json({ error: 'Enter your authenticator code.', mfaRequired: true });
            const secret = credentials.decrypt(user.totpSecretEnc, credentials.aadFor(user._id, 'auth', 'totpSecret'));
            let mfaOk = secret && authTokens.verifyTotp(secret, code);
            if (!mfaOk && Array.isArray(user.totpRecoveryHashes) && user.totpRecoveryHashes.length) {
                const h = authTokens.hashRecoveryCode(code);
                if (user.totpRecoveryHashes.includes(h)) {
                    mfaOk = true;
                    await User.updateOne({ _id: user._id }, { $pull: { totpRecoveryHashes: h } });
                }
            }
            if (!mfaOk) {
                _recordAttempt(ip);
                await loginRateLimit.recordLoginFailure(allModels.AuthAttempt, { ip, email: cleanEmail }).catch(() => {});
                return res.status(401).json({ error: 'Invalid authenticator code.', mfaRequired: true });
            }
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
        req.session.sessionVersion = Number(user.sessionVersion) || 0;
        _loginAttempts.delete(ip);
        await loginRateLimit.clearLoginFailures(allModels.AuthAttempt, { ip, email: cleanEmail }).catch(() => {});
        res.json({ ok: true, licenseStatus: user.licenseStatus, role: user.role, mustChangePassword: user.mustChangePassword === true });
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
        if (!user) return res.status(401).json({ error: 'Not authenticated' });
        // SYS-07: explicit allow-list DTO — no license key, login history, IPs,
        // device fingerprints, session tokens or other internal fields.
        const settings = await Settings.findOne({ userId: req.session.userId }).lean();
        res.json(publicUserDto(user, settings));
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// SYS-28: authenticated password change (also clears the forced first-login rotation).
app.post('/api/auth/change-password', requireAuth, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body || {};
        const changed = await passwordPolicy.changePasswordForUser({
            User, bcrypt, userId: req.session.userId, currentPassword, newPassword,
        });
        // SYS-05: other sessions are revoked by the version bump; keep this one.
        req.session.sessionVersion = changed.sessionVersion;
        req.session.sessionToken = changed.sessionToken;
        res.json({ ok: true });
    } catch (e) {
        const msg = String(e.message || 'Could not change password.');
        const status = /Not authenticated/.test(msg) ? 401 : 400;
        res.status(status).json({ ok: false, error: msg });
    }
});

// ── SYS-05 account lifecycle: verification, reset, MFA ──────────
const forgotRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many requests. Try again in 15 minutes.' })();

// Always the same response, whether or not the email is registered.
app.post('/api/auth/forgot-password', forgotRateLimit, async (req, res) => {
    try {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        if (email) {
            const user = await User.findOne({ email }).select('_id email').lean();
            if (user) {
                const token = authTokens.generateToken();
                await User.updateOne({ _id: user._id }, { $set: { passwordResetTokenHash: authTokens.hashToken(token), passwordResetTokenExpiresAt: new Date(Date.now() + 3600000) } });
                const sent = await mailer.sendMail({
                    to: email,
                    subject: 'Reset your Scanr password',
                    text: `Reset your Scanr password:\n${mailer.frontendBase()}/reset-password?token=${token}\nThis link expires in 1 hour and can be used once. If you did not request this, ignore this email.`,
                });
                if (!sent.sent) console.error('[forgot-password] mail not sent:', sent.reason);
            }
        }
    } catch (e) { console.error('[forgot-password]', e.message); }
    res.json({ ok: true, message: 'If an account exists for that email, a reset link has been sent.' });
});

app.post('/api/auth/reset-password', forgotRateLimit, async (req, res) => {
    try {
        const { token, newPassword } = req.body || {};
        if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'Reset link is invalid or expired.' });
        const user = await User.findOne({ passwordResetTokenHash: authTokens.hashToken(token) }).lean();
        if (!user || !authTokens.tokenValid(token, user.passwordResetTokenHash, user.passwordResetTokenExpiresAt)) {
            return res.status(400).json({ error: 'Reset link is invalid or expired.' });
        }
        try { passwordPolicy.assertStrongPassword(newPassword, { email: user.email || '' }); }
        catch (e) { return res.status(400).json({ error: e.message }); }
        const hash = await bcrypt.hash(newPassword, 10);
        // Single-use token + revoke every existing session.
        await User.updateOne({ _id: user._id }, { $set: {
            password: hash, mustChangePassword: false, passwordChangedAt: new Date(),
            passwordResetTokenHash: null, passwordResetTokenExpiresAt: null,
            sessionVersion: (Number(user.sessionVersion) || 0) + 1,
            activeSessionToken: crypto.randomUUID(), activeSessionAt: new Date(),
        } });
        res.json({ ok: true, message: 'Password reset. Sign in with your new password.' });
    } catch (e) { console.error('[reset-password]', e.message); res.status(500).json({ error: 'Could not reset password.' }); }
});

app.post('/api/auth/verify-email', async (req, res) => {
    try {
        const { token } = req.body || {};
        if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'Verification link is invalid or expired.' });
        const user = await User.findOne({ emailVerifyTokenHash: authTokens.hashToken(token) }).lean();
        if (!user || !authTokens.tokenValid(token, user.emailVerifyTokenHash, user.emailVerifyTokenExpiresAt)) {
            return res.status(400).json({ error: 'Verification link is invalid or expired.' });
        }
        await User.updateOne({ _id: user._id }, { $set: { emailVerifiedAt: new Date(), emailVerifyTokenHash: null, emailVerifyTokenExpiresAt: null } });
        res.json({ ok: true, message: 'Email verified.' });
    } catch (e) { console.error('[verify-email]', e.message); res.status(500).json({ error: 'Could not verify email.' }); }
});

app.post('/api/auth/resend-verification', requireAuth, forgotRateLimit, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).select('email emailVerifiedAt').lean();
        if (!user) return res.status(401).json({ error: 'Not authenticated' });
        if (user.emailVerifiedAt) return res.json({ ok: true, message: 'Email already verified.' });
        const token = authTokens.generateToken();
        await User.updateOne({ _id: user._id }, { $set: { emailVerifyTokenHash: authTokens.hashToken(token), emailVerifyTokenExpiresAt: new Date(Date.now() + 24 * 3600000) } });
        const sent = await mailer.sendMail({
            to: user.email,
            subject: 'Verify your Scanr email',
            text: `Verify your Scanr email address:\n${mailer.frontendBase()}/verify-email?token=${token}\nThis link expires in 24 hours.`,
        });
        if (!sent.sent) return res.status(503).json({ error: 'Verification email could not be sent right now. Try again later.' });
        res.json({ ok: true, message: 'Verification email sent.' });
    } catch (e) { console.error('[resend-verification]', e.message); res.status(500).json({ error: 'Could not send verification email.' }); }
});

// MFA (TOTP): setup requires current password; enable verifies a live code
// and returns one-time recovery codes exactly once.
app.post('/api/auth/mfa/setup', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).lean();
        if (!user) return res.status(401).json({ error: 'Not authenticated' });
        if (!(await bcrypt.compare(String(req.body?.currentPassword || ''), user.password))) {
            return res.status(400).json({ error: 'Current password is incorrect.' });
        }
        const secret = authTokens.generateTotpSecret();
        await User.updateOne({ _id: user._id }, { $set: { totpPendingSecretEnc: credentials.encrypt(secret, credentials.aadFor(user._id, 'auth', 'totpSecret')) } });
        res.json({ ok: true, secret, otpauthUrl: authTokens.otpauthUrl(secret, user.email) });
    } catch (e) { console.error('[mfa/setup]', e.message); res.status(500).json({ error: 'Could not start MFA setup.' }); }
});

app.post('/api/auth/mfa/enable', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).lean();
        if (!user?.totpPendingSecretEnc) return res.status(400).json({ error: 'Start MFA setup first.' });
        const secret = credentials.decrypt(user.totpPendingSecretEnc, credentials.aadFor(user._id, 'auth', 'totpSecret'));
        if (!secret || !authTokens.verifyTotp(secret, req.body?.code)) {
            return res.status(400).json({ error: 'Invalid authenticator code.' });
        }
        const recoveryCodes = authTokens.generateRecoveryCodes(8);
        await User.updateOne({ _id: user._id }, { $set: {
            totpSecretEnc: user.totpPendingSecretEnc, totpPendingSecretEnc: null,
            totpEnabledAt: new Date(), totpRecoveryHashes: recoveryCodes.map(authTokens.hashRecoveryCode),
        } });
        res.json({ ok: true, recoveryCodes });
    } catch (e) { console.error('[mfa/enable]', e.message); res.status(500).json({ error: 'Could not enable MFA.' }); }
});

app.post('/api/auth/mfa/disable', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.session.userId).lean();
        if (!user) return res.status(401).json({ error: 'Not authenticated' });
        if (!(await bcrypt.compare(String(req.body?.currentPassword || ''), user.password))) {
            return res.status(400).json({ error: 'Current password is incorrect.' });
        }
        const secret = user.totpSecretEnc ? credentials.decrypt(user.totpSecretEnc, credentials.aadFor(user._id, 'auth', 'totpSecret')) : '';
        const code = String(req.body?.code || '').trim();
        const codeOk = (secret && authTokens.verifyTotp(secret, code))
            || (user.totpRecoveryHashes || []).includes(authTokens.hashRecoveryCode(code));
        if (user.totpEnabledAt && !codeOk) return res.status(400).json({ error: 'Invalid authenticator code.' });
        await User.updateOne({ _id: user._id }, { $set: { totpSecretEnc: null, totpPendingSecretEnc: null, totpEnabledAt: null, totpRecoveryHashes: [] } });
        res.json({ ok: true });
    } catch (e) { console.error('[mfa/disable]', e.message); res.status(500).json({ error: 'Could not disable MFA.' }); }
});

app.get('/api/auth/session-check', async (req, res) => {
    const userId = req.session && req.session.userId;
    if (!userId) return res.status(401).json({ reason: 'no_session' });
    try {
        const user = await User.findById(userId).select('activeSessionToken role sessionVersion').lean();
        const problem = sessionTokenProblem(user, req.session.sessionToken) || sessionVersionProblem(user, req.session.sessionVersion);
        if (problem) return res.status(problem.status).json({ reason: problem.reason });
        res.json({ valid: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Complete the post-signup onboarding wizard. Answers are shown to admins in
// the user detail popup; accountChoice decides which account becomes active.
const ONBOARDING_SOURCES = new Set([
    'YouTube', 'Google Search', 'TikTok', 'Instagram', 'X (Twitter)', 'Reddit',
    'Friend or referral', 'AI assistant', 'Other',
]);
const ONBOARDING_FOCUS = new Set(['Crypto', 'Forex', 'Crypto & Forex']);
const ONBOARDING_EXPERIENCE = new Set(['Beginner', 'Some experience', 'Experienced']);
const ONBOARDING_GOALS = new Set([
    'Learn & practice', 'Automate with bots', 'Track & journal trades', 'Build & backtest strategies',
]);
const ONBOARDING_ACCOUNT_CHOICES = new Set(['Binance live', 'OANDA live', 'Scanr demo']);

// SYS-13: onboarding/tour require the same active-account guard as the rest of the app
// (suspended/expired users are blocked), and re-running onboarding never resets the demo wallet.
app.post('/api/onboarding', requireActiveAuth, async (req, res) => {
    try {
        const userId = req.session.userId;
        const body = req.body || {};
        const source = String(body.source || '').trim();
        const sourceOther = String(body.sourceOther || '').trim().slice(0, 160);
        const tradingFocus = String(body.tradingFocus || '').trim();
        const experience = String(body.experience || '').trim();
        const goal = String(body.goal || '').trim();
        const accountChoice = String(body.accountChoice || '').trim();
        if (!ONBOARDING_SOURCES.has(source)) return res.status(400).json({ ok: false, error: 'Choose how you heard about Scanr.' });
        if (source === 'Other' && !sourceOther) return res.status(400).json({ ok: false, error: 'Tell us where you heard about Scanr.' });
        if (!ONBOARDING_FOCUS.has(tradingFocus)) return res.status(400).json({ ok: false, error: 'Choose what you trade.' });
        if (!ONBOARDING_EXPERIENCE.has(experience)) return res.status(400).json({ ok: false, error: 'Choose your trading experience.' });
        if (!ONBOARDING_GOALS.has(goal)) return res.status(400).json({ ok: false, error: 'Choose your main goal.' });
        if (!ONBOARDING_ACCOUNT_CHOICES.has(accountChoice)) return res.status(400).json({ ok: false, error: 'Choose an account option.' });

        // Starting a demo account creates it if the user chose "Scanr demo";
        // exchange choices require that exchange to actually be connected.
        const accounts = await demoRoutes.resolveTradingAccounts(userId, tradingFocus === 'Forex' ? 'forex' : 'crypto');
        let activeAccount = '';
        if (accountChoice === 'Scanr demo') {
            await demoBroker.createOrReset(userId);
            activeAccount = demoRoutes.DEMO_ACCOUNT_ID;
        } else if (accountChoice === 'Binance live') {
            if (!accounts.connections.binance) return res.status(400).json({ ok: false, error: 'Connect Binance before finishing with Binance live.' });
            activeAccount = 'binance:mainnet';
        } else if (accountChoice === 'OANDA live') {
            if (!accounts.connections.oanda) return res.status(400).json({ ok: false, error: 'Connect OANDA before finishing with OANDA live.' });
            activeAccount = 'oanda:live';
        }

        await User.findByIdAndUpdate(userId, {
            $set: {
                'onboarding.source': source,
                'onboarding.sourceOther': source === 'Other' ? sourceOther : '',
                'onboarding.tradingFocus': tradingFocus,
                'onboarding.experience': experience,
                'onboarding.goal': goal,
                'onboarding.accountChoice': accountChoice,
                'onboarding.completed': true,
                'onboarding.required': false,
                'onboarding.completedAt': new Date(),
            },
        });
        const settingsUpdate = { activeAccount };
        if (tradingFocus === 'Forex') settingsUpdate.activeMode = 'forex';
        if (tradingFocus === 'Crypto') settingsUpdate.activeMode = 'crypto';
        await Settings.findOneAndUpdate(
            { userId },
            { $set: settingsUpdate },
            { upsert: true, setDefaultsOnInsert: true },
        );

        const fresh = await User.findById(userId).select('-password -activeSessionToken').lean();
        res.json({ ok: true, user: publicUserDto(fresh), activeAccount, activeMode: settingsUpdate.activeMode });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Mark the Dashboard guided tour as seen (finished or skipped). Kept separate
// from the onboarding wizard so the tour only starts after the wizard closes.
app.post('/api/onboarding/tour', requireActiveAuth, async (req, res) => {
    try {
        const skipped = req.body?.skipped === true;
        await User.findByIdAndUpdate(req.session.userId, {
            $set: {
                'onboarding.tourCompleted': true,
                'onboarding.tourSkipped': skipped,
                'onboarding.tourCompletedAt': new Date(),
            },
        });
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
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
        // SYS-01: licence keys are stored as SHA-256 digests. Legacy plaintext rows
        // are still accepted and upgraded in place on first use.
        const keyHash = secretHash.hashLicenseKey(normalizedKey);
        let license = await License.findOne({ licenseKey: keyHash });
        if (!license) {
            const legacy = await License.findOne({ licenseKey: normalizedKey });
            if (legacy) {
                await License.updateOne(
                    { _id: legacy._id, licenseKey: normalizedKey },
                    { $set: { licenseKey: keyHash, licenseKeyMasked: secretHash.maskLicenseKey(normalizedKey), licenseKeyTail: secretHash.tailOf(normalizedKey, 4) } },
                ).catch(() => {});
                legacy.licenseKey = keyHash;
                license = legacy;
            }
        }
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
        const keyTail = claimed.licenseKeyTail || secretHash.tailOf(normalizedKey, 4);
        await User.findByIdAndUpdate(req.session.userId, {
            licenseKey:          claimed.licenseKey, // SHA-256 digest (same value as the License row)
            licenseKeyMasked:    claimed.licenseKeyMasked || secretHash.maskLicenseKey(normalizedKey),
            licenseKeyTail:      keyTail,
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
        const user = await User.findById(req.session.userId).select('licenseStatus licenseKey licenseKeyMasked').lean();
        // SYS-01: never return the stored digest or a raw key — only the masked form.
        const masked = user?.licenseKeyMasked
            || (user?.licenseKey && !secretHash.isSecretHash(user.licenseKey) ? secretHash.maskLicenseKey(user.licenseKey) : '');
        res.json({ status: user?.licenseStatus || 'inactive', key: masked, hasKey: Boolean(user?.licenseKey) });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════
//  ADMIN ROUTES
// ═══════════════════════════════════════════════════════════════

app.get('/api/admin/licenses', requireAdmin, async (req, res) => {
    try {
        const { page, limit, skip, search } = adminDtos.parsePaging(req.query, { defaultLimit: 50, maxLimit: 200 });
        const filter = {};
        if (search) {
            const re = new RegExp(adminDtos.escapeRegex(search), 'i');
            // SYS-01: stored keys are digests, so full-key search hashes the term; free text
            // matches buyer fields, status/currency, notes and the masked key tail only.
            const terms = [{ buyerName: re }, { buyerContact: re }, { status: re }, { currency: re }, { notes: re }, { licenseKeyTail: re }];
            const looksLikeKey = String(search || '').trim().length >= 8 && /^[A-Za-z0-9-]+$/.test(String(search || '').trim());
            if (looksLikeKey) terms.push({ licenseKey: secretHash.hashLicenseKey(search) });
            filter.$or = terms;
        }
        const [docs, total] = await Promise.all([
            License.find(filter).populate('activatedByUserId', 'firstName lastName email').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            License.countDocuments(filter),
        ]);
        // Allow-list DTO: no ipHistory / transfer internals / raw device fingerprint.
        res.json({ items: docs.map(adminDtos.publicAdminLicense), total, page, limit, hasMore: skip + docs.length < total });
    } catch (e) { res.status(500).json({ error: 'Could not load licenses.' }); }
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
        // SYS-01: persist only the SHA-256 digest + safe display mask; the raw key is
        // returned exactly once in this creation response for the admin to hand over.
        const license = await License.create({
            licenseKey:        secretHash.hashLicenseKey(key),
            licenseKeyMasked:  secretHash.maskLicenseKey(key),
            licenseKeyTail:    secretHash.tailOf(key, 4),
            buyerName:    buyerName.trim(),
            buyerContact: buyerContact.trim(),
            purchaseDate: new Date(purchaseDate),
            price:        parseFloat(price),
            currency:     currency || 'USD',
            notes:        notes || '',
            expiresAt,
        });
        res.json({ ok: true, key, license: adminDtos.publicAdminLicense(license) });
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

// SYS-12: bounded pagination + server-side search + allow-listed DTOs (no raw IPs,
// login history, session tokens or full license keys in the list response).
app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const { page, limit, skip, search } = adminDtos.parsePaging(req.query, { defaultLimit: 50, maxLimit: 200 });
        const filter = {};
        if (search) {
            const re = new RegExp(adminDtos.escapeRegex(search), 'i');
            filter.$or = [{ firstName: re }, { lastName: re }, { email: re }, { phone: re }];
        }
        const [docs, total] = await Promise.all([
            User.find(filter).select('-password -activeSessionToken').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            User.countDocuments(filter),
        ]);
        res.json({ items: docs.map(adminDtos.publicAdminUser), total, page, limit, hasMore: skip + docs.length < total });
    } catch (e) { res.status(500).json({ error: 'Could not load users.' }); }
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

// Services for the admin user-deletion cascade [BOT-06]: stop every trading system
// and cancel resting bot orders BEFORE any record is removed.
const userDeletionServices = {
    async stopStrategy(userId) {
        await strategyBot.stopBot(userId);
    },
    async stopDca(userId) {
        return dcaBot.cancelAllForUser(userId);
    },
    async stopGrids(userId) {
        const spotGrid = require('./spotGrid');
        const bots = await allModels.GridBot.find({ userId: String(userId) }).lean();
        const report = { stopped: 0, cancelledOrders: 0, warnings: [], failed: [] };
        for (const b of bots) {
            try {
                if (b.status === 'stopped') { report.stopped += 1; continue; }
                if (b.spotGrid) await spotGrid.stopBot(userId, b._id, { closePosition: false });
                else await gridBot.stopBot(userId, b._id, { closePosition: false });
                report.stopped += 1;
                if (Number(b.inventoryQty) > 0) report.warnings.push(`Grid bot ${b._id} (${b.symbol}) kept ${b.inventoryQty} inventory on the exchange after its resting orders were cancelled.`);
            } catch (e) {
                report.failed.push({ botId: String(b._id), error: e.message });
            }
        }
        return report;
    },
    async stopLegacy(userId) {
        await Promise.all([
            allModels.AutopilotState.updateMany({ userId }, { $set: { running: false } }),
            allModels.AgentState.updateMany({ userId }, { $set: { running: false, status: 'stopped' } }),
        ]);
    },
    async removeUpload(kind, name) {
        const dir = path.join(__dirname, 'uploads', kind);
        const full = path.join(dir, name);
        if (!full.startsWith(dir + path.sep)) { const e = new Error('Unsafe upload path'); e.code = 'EUNSAFE'; throw e; }
        await fs.promises.unlink(full);
    },
};
async function auditUserDeletion(entry) {
    const key = `admin_audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await AppSettings.create({ key, value: JSON.stringify(entry) });
    console.log('[admin-audit]', JSON.stringify(entry));
}

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'Not found' });
        if (user.role === 'admin') return res.status(400).json({ error: 'Cannot delete admin accounts' });
        const report = await userDeletion.deleteUserCascade({
            user, models: allModels, services: userDeletionServices, audit: auditUserDeletion,
        });
        res.json({ ok: true, report });
    } catch (e) {
        if (e.code === 'NOT_FOUND') return res.status(404).json({ error: 'Not found' });
        if (e.status === 400) return res.status(400).json({ error: e.message });
        console.error('[admin] user deletion failed:', e.message);
        res.status(500).json({ error: 'User deletion was aborted before removing data: ' + e.message });
    }
});

app.get('/api/admin/users/:id/detail', requireAdmin, async (req, res) => {
    try {
        // C5: never even load the secret fields for this response; the DTO
        // below is an allow-list regardless (defense in depth).
        const user = await User.findById(req.params.id)
            .select('-password -activeSessionToken -totpSecretEnc -totpPendingSecretEnc -totpRecoveryHashes -passwordResetTokenHash -emailVerifyTokenHash')
            .lean();
        if (!user) return res.status(404).json({ error: 'Not found' });
        const storedLicenseKey = user.licenseKey || '';
        delete user.licenseKey; // SYS-12/SYS-01: masked only — never the digest or a raw key
        const license = storedLicenseKey ? await License.findOne({ licenseKey: storedLicenseKey }).lean() : null;
        user.licenseKeyMasked = user.licenseKeyMasked
            || license?.licenseKeyMasked
            || (storedLicenseKey && !secretHash.isSecretHash(storedLicenseKey) ? secretHash.maskLicenseKey(storedLicenseKey) : '');
        const uniqueIPs  = new Set((license?.ipHistory || [])).size;
        const uniqueFps  = new Set((user.loginHistory || []).map(h => h.fingerprint).filter(Boolean)).size;
        // SYS-12: sensitive detail reads (login history / IP summary) are audited.
        AppSettings.create({
            key: `admin_audit_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            value: JSON.stringify({ action: 'admin_view_user_detail', actorId: String(req.session.userId || ''), targetUserId: String(req.params.id), at: new Date().toISOString() }),
        }).catch(() => {});
        // C5: allow-list DTO — raw user document (TOTP/reset secrets, token
        // hashes, raw login history) must never leave this endpoint.
        res.json({ user: adminDtos.publicAdminUserDetail(user), license: adminDtos.publicAdminLicense(license), uniqueIPs, uniqueFingerprints: uniqueFps });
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
        // Only the fields revenue needs (no buyer contact notes, IP history or secrets).
        const licenses = await License.find().select('price currency status purchaseDate').lean();
        // SYS-12: per-currency totals — never add USD + PKR into one number. The legacy
        // top-level `revenue`/`monthly` fields are USD only so the existing $ UI stays honest.
        res.json(adminDtos.revenueSummary(licenses));
    } catch (e) { res.status(500).json({ error: 'Could not load revenue.' }); }
});

app.get('/api/admin/settings', requireAdmin, async (req, res) => {
    try {
        const docs = await AppSettings.find().lean();
        const obj  = {};
        docs.forEach(d => {
            // SYS-01: the Telegram bot token is a credential — return a masked value only.
            obj[d.key] = d.key === 'telegramBotToken' && d.value ? secretBox.mask(d.value, credentials.aadFor('app', 'app-settings', 'telegramBotToken')) : d.value;
        });
        res.json(obj);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Keys the admin Settings screen can persist. Saving is a patch: only keys
// present in the request are touched, so saving one group never blanks another
// (the old handler rewrote `whatsapp` to '' on every save and silently dropped
// wallets, plan prices and pricing).
const ADMIN_SETTING_KEYS = {
    whatsapp: { max: 60 },
    appName: { max: 80 },
    telegramBotToken: { max: 250 },
    walletTRC20: { max: 120 },
    walletERC20: { max: 120 },
    walletBEP20: { max: 120 },
    pricePlanStandard: { max: 30 },
    pricePlanPKR: { max: 30 },
    pricing_lifetime_original: { max: 30 },
    pricing_lifetime_discounted: { max: 30 },
    // SYS-25: validated by utils/pricingSettings (plain text, <= 60 chars, real discount only).
    pricing_discount_label: { max: 200 },
};

app.post('/api/admin/settings', requireAdmin, async (req, res) => {
    try {
        const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
        const updates = {};
        for (const [key, rule] of Object.entries(ADMIN_SETTING_KEYS)) {
            if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
            const raw = body[key];
            if (raw !== null && raw !== undefined && typeof raw !== 'string' && typeof raw !== 'number') {
                return res.status(400).json({ ok: false, error: `${key} must be text or a number.` });
            }
            updates[key] = (key === 'telegramBotToken' && raw === null) ? null : (raw === null || raw === undefined ? '' : String(raw).trim().slice(0, rule.max));
        }
        if (!Object.keys(updates).length) {
            return res.status(400).json({ ok: false, error: 'No settings to save.' });
        }
        // SYS-25: validate the effective pricing offer (original > discounted > 0, or no
        // discount) and the label against the currently stored values before saving.
        const pricingKeys = ['pricing_lifetime_original', 'pricing_lifetime_discounted', 'pricing_discount_label'];
        if (pricingKeys.some((k) => updates[k] !== undefined)) {
            try {
                const stored = await AppSettings.find({ key: { $in: pricingKeys } }).lean().catch(() => []);
                const current = {};
                (stored || []).forEach((d) => { current[d.key] = d.value; });
                const normalized = pricingSettings.validatePricingUpdate(updates, current);
                Object.assign(updates, normalized);
            } catch (e) {
                return res.status(400).json({ ok: false, error: e.message });
            }
        }
        let restartTelegram = false;
        for (const [key, value] of Object.entries(updates)) {
            let toStore = value;
            if (key === 'telegramBotToken') {
                const prev = await AppSettings.findOne({ key }).lean();
                // Blank/masked input keeps the stored (encrypted) token; a new token is encrypted at rest.
                toStore = secretBox.sealFieldUpdate(value, prev?.value || '', credentials.aadFor('app', 'app-settings', 'telegramBotToken'));
                if ((prev?.value || '') !== toStore) restartTelegram = true;
            }
            await AppSettings.findOneAndUpdate({ key }, { key, value: toStore }, { upsert: true });
        }
        if (restartTelegram) {
            tgBot.stopTelegramPolling();
            tgBot.startTelegramPolling();
        }
        res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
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

// Public: lifetime pricing managed from Admin → Settings (Pricing). Consumed by
// the Home / Pricing / Setup Guide pages through useLifetimePrice().
app.get('/api/settings/pricing', async (req, res) => {
    try {
        const docs = await AppSettings.find({
            key: { $in: ['pricing_lifetime_original', 'pricing_lifetime_discounted', 'pricing_discount_label'] },
        }).lean();
        const map = {};
        docs.forEach((d) => { map[d.key] = d.value; });
        res.json(pricingSettings.resolvePricing(map));
    } catch (e) { res.status(500).json({ error: e.message }); }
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
        const { page, limit, skip, search } = adminDtos.parsePaging(req.query, { defaultLimit: 50, maxLimit: 200 });
        const filter = {};
        if (search) {
            const re = new RegExp(adminDtos.escapeRegex(search), 'i');
            filter.$or = [{ name: re }, { email: re }, { phone: re }, { message: re }];
        }
        const [docs, total] = await Promise.all([
            Contact.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Contact.countDocuments(filter),
        ]);
        res.json({ items: docs.map(adminDtos.publicAdminContact), total, page, limit, hasMore: skip + docs.length < total });
    } catch (e) { res.status(500).json({ error: 'Could not load contacts.' }); }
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
// BOT-37: header-token variant keeps the secret out of URLs/logs.
app.post('/api/webhook/tradingview', tradingViewWebhook.handleAlert);

// ═══════════════════════════════════════════════════════════════
//  ALL OTHER /api/* ROUTES REQUIRE ACTIVE AUTH
// ═══════════════════════════════════════════════════════════════
// Public referral helper endpoints (code validation + link click tracking).
app.use('/api/referrals', referralRoutes.publicRouter);
// Public P&L share cards (social link previews): /s/:id and /s/:id/image.png.
app.use('/s', shareRoutes.publicRouter);
// Influencer / affiliate programme: public application helpers + signed webhook.
app.use('/api/public', affiliateRoutes.publicRouter);
app.use('/api/', requireActiveAuth);
app.use('/api/share', shareRoutes.router);
app.use('/api/screener', screenerRoutes);
app.use('/api/chart', chartRoutes);
app.use('/api/affiliates', affiliateRoutes.router);
app.use('/api/referrals', referralRoutes.router);
app.use('/api/admin/referrals', referralRoutes.adminRouter);
app.use('/api/admin/affiliates', affiliateRoutes.adminRouter);
// Affiliate links: /r/<slug> → attribution cookie → /register?aff=<slug>.
app.use('/r', affiliateRoutes.redirectRouter);
app.use('/api/indicators', indicatorRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/strategy', strategyRoutes);
app.use('/api/dca', dcaRoutes);
app.use('/api/grid', gridRoutes);
app.use('/api/smart-orders', smartOrderRoutes);
app.use('/api/journal', journalRoutes);
app.use('/api/challenge', challengeRoutes.router);
app.use('/api/copilot', copilotRoutes);
app.use('/api/notifications', notificationRoutes.router);
app.use('/api/chat', chatRoutes.createRouter(io));
app.use('/api/admin/notifications', notificationRoutes.adminRouter);
app.use('/api/backtest/strategy', strategyBacktestRoutes);
app.use('/api/backtest', backtestRoutes);
// Forex/OANDA routes + instrument registry/market-data endpoints. All paths
// are additive; the existing Binance routes above remain untouched.
app.use('/api', oandaRoutes);
app.use('/api', demoRoutes);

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
        // SYS-01: never return stored secrets raw — masked values + has* flags only.
        res.json(secretBox.publicSettings(doc || {}));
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
        // SYS-05: password changes must verify the current password — the
        // settings path no longer accepts appPassword at all.
        if (appPassword) {
            return res.status(400).json({ error: 'Use the Security section to change your password (current password required).' });
        }
        const currentSettings = await Settings.findOne({ userId: req.appUserId }).lean() || {};
        const incomingDiscordUrl = rest.discord && typeof rest.discord === 'object' ? rest.discord.webhookUrl : undefined;
        const newDiscordUrl = typeof incomingDiscordUrl === 'string' && incomingDiscordUrl.trim() && !secretBox.isMaskedValue(incomingDiscordUrl);
        if (newDiscordUrl && !isDiscordWebhookUrl(incomingDiscordUrl)) {
            return res.status(400).json({ error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/…).' });
        }
        // Whitelist schema fields only — never let the body overwrite userId or
        // inject arbitrary paths/operators into the upsert.
        const settingsBody = {};
        for (const key of Object.keys(rest)) {
            if (SETTINGS_WHITELIST.has(key)) settingsBody[key] = rest[key];
        }
        // DASH-29: activeAccount must be a known id; mirror into the
        // per-mode slot so crypto/forex remember separate choices.
        if (Object.prototype.hasOwnProperty.call(rest, 'activeAccount')) {
            const { ACCOUNT_IDS, modeForAccount } = require('./utils/activeAccount');
            const id = String(rest.activeAccount || '').trim().toLowerCase();
            if (!ACCOUNT_IDS.has(id)) {
                return res.status(400).json({ error: 'Unknown trading account id.' });
            }
            settingsBody.activeAccount = id;
            const mode = String(rest.activeAccountMode || '').toLowerCase() === 'forex' ? 'forex'
                : String(rest.activeAccountMode || '').toLowerCase() === 'crypto' ? 'crypto'
                    : modeForAccount(id);
            const current = currentSettings.activeAccounts || {};
            const next = { crypto: current.crypto || '', forex: current.forex || '' };
            if (id === 'demo:paper') { next.crypto = id; next.forex = id; }
            else if (mode) next[mode] = id;
            settingsBody.activeAccounts = next;
        }
        // SYS-01: encrypt secret fields at rest. Blank or masked values keep the stored secret.
        if (Object.prototype.hasOwnProperty.call(rest, 'appPin')) {
            // appPin is a credential: encrypted at rest; blank/masked keeps the current one.
            settingsBody.appPin = secretBox.sealFieldUpdate(rest.appPin, currentSettings.appPin, credentials.aadFor(req.appUserId, 'settings', 'appPin'));
        }
        if (rest.discord && typeof rest.discord === 'object') {
            const cur = currentSettings.discord || {};
            const stored = secretBox.sealFieldUpdate(incomingDiscordUrl, cur.webhookUrl, credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl'));
            settingsBody.discord = { ...rest.discord, webhookUrl: stored };
        }
        if (rest.ai && typeof rest.ai === 'object') {
            const cur = currentSettings.ai || {};
            const ai = { ...rest.ai };
            for (const k of ['kimiApiKey', 'glmApiKey', 'claudeApiKey']) ai[k] = secretBox.sealFieldUpdate(rest.ai[k], cur[k], credentials.aadFor(req.appUserId, 'settings', `ai.${k}`));
            settingsBody.ai = ai;
        }
        if (rest.telegram && typeof rest.telegram === 'object') {
            // SYS-18: the Telegram bot token is admin-global (AppSettings/.env). Per-user
            // settings only keep chat linkage + alert toggles; ignore any client-sent token.
            const tg = { ...rest.telegram };
            delete tg.botToken;
            settingsBody.telegram = tg;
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
        const raw = req.body?.symbols;
        if (raw !== undefined && !Array.isArray(raw)) {
            return res.status(400).json({ ok: false, error: 'symbols must be an array' });
        }
        // Watchlist entries are market symbols only (BTCUSDT, EUR_USD, XAU_USD…):
        // drop non-strings, trim/uppercase, de-duplicate and cap the list.
        const symbols = [...new Set((raw || [])
            .filter((s) => typeof s === 'string')
            .map((s) => s.trim().toUpperCase())
            .filter((s) => /^[A-Z0-9_]{2,24}$/.test(s)))]
            .slice(0, 200);
        await upsert(Watchlist, { symbols }, req.appUserId);
        res.json({ ok: true, symbols });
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
        const raw = doc && doc.drawings ? doc.drawings : {};
        // Migrate legacy per-timeframe drawings to the symbol-wide key so
        // they persist across timeframes (TV/Altrady behaviour).
        const canonical = drawingsStore.canonicalDrawingStore(raw);
        if (drawingsStore.storeNeedsMigration(raw)) {
            await upsert(Drawings, { drawings: canonical }, req.appUserId);
        }
        res.json(canonical);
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
        const checked = drawingsStore.validateDrawingList(req.body?.objs ?? []);
        if (!checked.ok) return res.status(400).json({ error: checked.error });
        const objs = checked.objs;
        const doc  = await Drawings.findOne({ userId: req.appUserId });
        // Canonicalize first: a save from any timeframe writes the
        // symbol-wide list and drops legacy per-timeframe keys. The :tf
        // segment is kept for route compatibility ('_all' from new clients).
        const drawings = drawingsStore.canonicalDrawingStore(doc && doc.drawings ? doc.drawings : {});
        if (objs.length > 0) drawings[sym] = { [drawingsStore.ALL_KEY]: objs };
        else delete drawings[sym];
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
        const d = doc || {};
        // SYS-01: return masked key + hasKey only.
        res.json({ ...d, apiKey: secretBox.mask(d.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey')), apiKeyMasked: secretBox.mask(d.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey')), hasKey: Boolean(secretBox.open(d.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey'))) });
    } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/kimi-settings', async (req, res) => {
    try {
        const raw = (req.body && typeof req.body === 'object') ? req.body : {};
        const current = await KimiSettings.findOne({ userId: req.appUserId }).lean() || {};
        const body = {};
        for (const key of ['apiKey', 'model', 'baseUrl']) {
            if (typeof raw[key] === 'string') body[key] = raw[key].trim().slice(0, 500);
        }
        if ('apiKey' in raw) body.apiKey = secretBox.sealFieldUpdate(raw.apiKey, current.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey'));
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
        const storedKey = secretBox.open(doc?.apiKey || '', credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey'));
        if (!storedKey) return res.json({ ok: false, error: 'No API key stored in database' });
        const maskedKey = secretBox.mask(doc.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey'));
        const base = (doc.baseUrl || 'https://api.moonshot.ai/v1').trim().replace(/\/+$/, '');
        const check = await validateOutboundUrl(base, { allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true' });
        if (!check.ok) return res.json({ ok: false, error: check.error });
        // SYS-10: user-configured base URL → redirect-safe, IP-pinned fetch.
        const resp = await require('./utils/safeFetch').safeFetch(`${base}/chat/completions`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${storedKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: doc.model || 'moonshot-v1-8k',
                messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
                temperature: 0, max_tokens: 5,
            }),
        }, { timeoutMs: 20000, allowLocalhost: !IS_PRODUCTION || process.env.ALLOW_LOCAL_AI_URLS === 'true', maxBytes: 256 * 1024 });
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
        || binanceApi.maskApiKey(credentials.decrypt(doc?.apiKey || '', credentials.aadFor(doc?.userId, 'binance', 'apiKey')));
    return {
        connected: Boolean(doc?.connected && doc?.apiKey && doc?.apiSecret),
        scope: doc?.scope || 'futures',
        // Binance Demo Trading / testnet was removed; keys always target live.
        testnet: false,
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

        // Binance Demo Trading / testnet was removed: only live keys are accepted.
        const testnet = false;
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
                        apiKey: credentials.encrypt(apiKey, credentials.aadFor(req.appUserId, 'binance', 'apiKey')),
                        apiSecret: credentials.encrypt(apiSecret, credentials.aadFor(req.appUserId, 'binance', 'apiSecret')),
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
        let testnet = false;
        let scope = normalizeBinanceScope(body.scope);
        let savedDoc = null;

        if (!apiKey && !apiSecret) {
            savedDoc = await BinanceStore.findOne({ userId: req.appUserId });
            if (!savedDoc) {
                return res.status(400).json({ ok: false, error: 'Enter a Binance API key and secret first.' });
            }
            apiKey = credentials.decrypt(savedDoc.apiKey, credentials.aadFor(req.appUserId, 'binance', 'apiKey'));
            apiSecret = credentials.decrypt(savedDoc.apiSecret, credentials.aadFor(req.appUserId, 'binance', 'apiSecret'));
            if (!apiKey || !apiSecret) {
                return res.status(400).json({ ok: false, error: 'Saved Binance credentials could not be decrypted. Re-save them.' });
            }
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
    const apiKey = credentials.decrypt(doc.apiKey, credentials.aadFor(userId, 'binance', 'apiKey'));
    const apiSecret = credentials.decrypt(doc.apiSecret, credentials.aadFor(userId, 'binance', 'apiSecret'));
    if (!apiKey || !apiSecret) throw new Error('Saved Binance credentials could not be decrypted. Re-save them.');
    return { apiKey, apiSecret, testnet: false };
}

async function binanceTerminalRequest(store, method, path, params = {}, market = 'futures') {
    const result = await binanceApi.signedRequest({
        apiKey: store.apiKey,
        apiSecret: store.apiSecret,
        testnet: false,
        market,
        method,
        path,
        params,
    });
    if (!result.ok || isBinanceErrorPayload(result.data)) {
        throw new Error(binanceApi.binanceErrorMessage(result.data, result.status));
    }
    return result.data;
}

async function binanceTerminalDual(store) {
    const data = await binanceTerminalRequest(store, 'GET', '/fapi/v1/positionSide/dual');
    // BOT-51: unknown position mode fails closed, never defaults to one-way.
    if (typeof data?.dualSidePosition !== 'boolean') {
        throw new Error('Could not verify the Binance position mode (hedge vs one-way) — no order was sent.');
    }
    return data.dualSidePosition === true;
}

// Dependency bundle for the position-scoped terminal operations (terminalOps.js).
// Every call signs a fresh request with the user's encrypted Binance credentials.
function binanceTerminalOpsCtx(store) {
    return {
        request: (method, path, params = {}) => binanceTerminalRequest(store, method, path, params),
        getFilters: (symbol) => binanceApi.getExchangeFilters(symbol, false, 'futures'),
        dual: () => binanceTerminalDual(store),
        roundToTick: binanceApi.roundToTick,
        roundDownToStep: binanceApi.roundDownToStep,
        roundUpToStep: binanceApi.roundUpToStep,
        roundProtectionPrice: orderFilters.roundProtectionPrice,
    };
}

// TERM-05: a failed algo-order fetch propagates; it is NEVER treated as "no protection".
async function binanceTerminalAlgoOrders(store, symbol = null) {
    return terminalOps.getAlgoOrders(binanceTerminalOpsCtx(store), symbol);
}

async function binanceTerminalPositions(store) {
    const positions = await terminalOps.listPositions(binanceTerminalOpsCtx(store));
    return positions.map((p) => ({
        ...p,
        // Backwards-compatible fields; when protectionUnknown is true these are null, not 0.
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
    }));
}

// Close exactly one position leg by side/quantity; protection is cleaned only after a confirmed full close.
async function binanceTerminalClose(store, symbol, opts = {}) {
    const result = await terminalOps.closePositionScoped(binanceTerminalOpsCtx(store), {
        symbol, side: opts.side || '', quantity: opts.quantity != null && opts.quantity !== '' ? Number(opts.quantity) : null,
        cleanupProtection: opts.cleanupProtection !== false,
    });
    return result;
}

async function binanceTerminalPlaceProtection(store, position, sl, tp) {
    return terminalOps.placeProtection(binanceTerminalOpsCtx(store), position, { sl, tp });
}

// Tiny per-user read cache for hot Binance endpoints. Multiple mounted
// dashboard/terminal components and quick tab switches often ask for the same
// account snapshot within a few seconds; share that response instead of
// signing a fresh exchange request every time. TTLs stay short so positions and
// orders remain effectively live.
const _binanceReadCache = new Map();
async function binanceReadCached(userId, key, ttlMs, loader) {
    const cacheKey = `${userId}:${key}`;
    const hit = _binanceReadCache.get(cacheKey);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = await loader();
    _binanceReadCache.set(cacheKey, { at: Date.now(), value });
    if (_binanceReadCache.size > 1000) {
        const cutoff = Date.now() - 10 * 60 * 1000;
        for (const [k, v] of _binanceReadCache) if (v.at < cutoff) _binanceReadCache.delete(k);
        if (_binanceReadCache.size > 2000) _binanceReadCache.delete(_binanceReadCache.keys().next().value);
    }
    return value;
}

// TERM-01: never let intent calculation fail an order that is already placed.
function pendingIntentForLimitEntrySafe(input) {
    try { return limitProtection.pendingIntentForLimitEntry(input); } catch (_) { return null; }
}

// TERM-01: top up SL/TP for later fills of resting limit entries before the
// terminal reads positions/orders. Throttled per user; failures never block the read.
async function binanceTerminalTopUpLimitProtection(userId, store) {
    try {
        return await limitProtection.reconcilePendingProtections(userId, store, binanceTerminalOpsCtx(store), { throttleMs: 2500 });
    } catch (_) { return null; }
}

app.get('/api/binance/terminal/positions', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        await binanceTerminalTopUpLimitProtection(req.appUserId, store);
        const positions = await binanceReadCached(req.appUserId, 'terminal-positions', 3000, () => binanceTerminalPositions(store));
        res.json({ ok: true, positions });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.get('/api/binance/terminal/orders', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        await binanceTerminalTopUpLimitProtection(req.appUserId, store);
        const payload = await binanceReadCached(req.appUserId, 'terminal-orders', 3000, async () => {
            // TERM-16: futures regular + futures algo (SL/TP) + spot open orders,
            // each labelled by market/kind so the UI can cancel via the right route.
            // An unreadable algo list propagates (never shown as "no protection");
            // a spot-permission failure is surfaced in errors.spot, not hidden.
            const [futuresData, algos] = await Promise.all([
                binanceTerminalRequest(store, 'GET', '/fapi/v1/openOrders'),
                binanceTerminalAlgoOrders(store),
            ]);
            const errors = {};
            let spotData = [];
            try {
                spotData = await binanceTerminalRequest(store, 'GET', '/api/v3/openOrders', {}, 'spot');
            } catch (e) { errors.spot = e.message; }
            const mapRegular = (o, market) => ({
                orderId: String(o.orderId),
                clientOrderId: o.clientOrderId || '',
                symbol: o.symbol,
                side: o.side === 'BUY' ? 'Buy' : 'Sell',
                positionSide: o.positionSide || '',
                orderType: o.type === 'LIMIT' ? 'Limit' : o.type === 'MARKET' ? 'Market' : o.type,
                price: Number(o.price) || 0,
                qty: Number(o.origQty) || 0,
                executedQty: Number(o.executedQty) || 0,
                stopLoss: 0,
                takeProfit: 0,
                reduceOnly: o.reduceOnly === true || o.reduceOnly === 'true',
                market,
                kind: 'regular',
                orderStatus: o.status,
                createdTime: o.time,
            });
            const orders = [
                ...(Array.isArray(futuresData) ? futuresData : []).map((o) => mapRegular(o, 'futures')),
                ...(Array.isArray(spotData) ? spotData : []).map((o) => mapRegular(o, 'spot')),
                ...(algos || []).map((o) => {
                    const type = String(o.type || o.orderType || '').toUpperCase();
                    const trigger = Number(o.triggerPrice ?? o.stopPrice) || 0;
                    return {
                        orderId: String(o.algoId ?? o.orderId ?? ''),
                        clientOrderId: o.clientAlgoId || o.clientOrderId || '',
                        symbol: o.symbol,
                        side: o.side === 'BUY' ? 'Buy' : 'Sell',
                        positionSide: o.positionSide || '',
                        orderType: type,
                        price: Number(o.price) || 0,
                        qty: Number(o.quantity ?? o.origQty) || 0,
                        executedQty: Number(o.executedQty) || 0,
                        stopLoss: type.includes('STOP') && !type.includes('TAKE_PROFIT') ? trigger : 0,
                        takeProfit: type.includes('TAKE_PROFIT') ? trigger : 0,
                        triggerPrice: trigger,
                        reduceOnly: o.reduceOnly === true || o.reduceOnly === 'true' || o.closePosition === true,
                        market: 'futures',
                        kind: 'algo',
                        orderStatus: o.algoStatus || o.status || 'NEW',
                        createdTime: o.createTime || o.time || null,
                    };
                }),
            ];
            return { orders, errors };
        });
        res.json({ ok: true, orders: payload.orders, errors: payload.errors });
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
        const market = String(req.query.market || '').toLowerCase();
        const cacheKey = `${req.appUserId}:terminal-assets:${market || 'all'}`;
        const cachedSnapshot = _binanceReadCache.get(cacheKey);
        if (cachedSnapshot && Date.now() - cachedSnapshot.at < 5000) {
            return res.json(cachedSnapshot.value);
        }
        const store = await getBinanceTerminalStore(req.appUserId);

        if (market === 'spot') {
            const spot = await binanceSpotAssets(store);
            const payload = { ok: true, market: 'spot', ...spot, spot, futures: null };
            _binanceReadCache.set(cacheKey, { at: Date.now(), value: payload });
            return res.json(payload);
        }
        if (market === 'futures') {
            const futures = await binanceFuturesAssets(store);
            const payload = { ok: true, market: 'futures', ...futures, spot: null, futures };
            _binanceReadCache.set(cacheKey, { at: Date.now(), value: payload });
            return res.json(payload);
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
        const payload = {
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
        };
        _binanceReadCache.set(cacheKey, { at: Date.now(), value: payload });
        res.json(payload);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Real manual trading history + daily P&L from the Binance futures account.
// Income records are the authoritative realized P&L; userTrades (grouped by
// order) provide the fills behind each row.
app.get('/api/binance/terminal/history', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const days = Math.min(180, Math.max(1, Number(req.query.days) || 90));
        const historyCacheKey = `${req.appUserId}:terminal-history:${days}`;
        const cachedHistory = _binanceReadCache.get(historyCacheKey);
        if (cachedHistory && Date.now() - cachedHistory.at < 30000) return res.json(cachedHistory.value);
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

        const journalTrades = await JournalTrade.find({
            userId: String(req.appUserId || req.session?.userId || ''),
            status: 'closed',
            closedAt: { $gte: new Date(startTime - 3600000) },
        }).select('symbol side entryPrice exitPrice quantity leverage openedAt closedAt closeOrderId').lean().catch(() => []);
        const usedJournal = new Set();
        const trades = [...groups.values()]
            .map((row) => {
                // Entry context for the share card: exact order match first, then
                // the closest same-symbol journal close within 10 minutes.
                const at = Number(row.time) || 0;
                let j = journalTrades.find((jt) => String(jt.closeOrderId || '') === String(row.id) && jt.symbol === row.symbol && !usedJournal.has(String(jt._id)));
                if (!j) {
                    let best = 0;
                    for (const jt of journalTrades) {
                        if (jt.symbol !== row.symbol || usedJournal.has(String(jt._id)) || !jt.closedAt) continue;
                        const diff = Math.abs(new Date(jt.closedAt).getTime() - at);
                        if (diff <= 10 * 60 * 1000 && (!best || diff < best.diff)) best = { jt, diff };
                    }
                    j = best ? best.jt : null;
                }
                if (j) usedJournal.add(String(j._id));
                const exitPrice = row.qty > 0 ? row.quote / row.qty : 0;
                const side = row.side === 'SELL' ? 'SELL' : 'BUY';
                let entryPrice = Number(j?.entryPrice) || 0;
                if (!(entryPrice > 0) && row.qty > 0 && exitPrice > 0) {
                    entryPrice = side === 'SELL' ? exitPrice - row.pnl / row.qty : exitPrice + row.pnl / row.qty;
                }
                const leverage = Math.max(1, Number(j?.leverage) || 1);
                const notional = entryPrice * row.qty;
                const margin = leverage > 0 ? notional / leverage : notional;
                const pnlPct = margin > 0 ? (row.pnl / margin) * 100 : 0;
                return {
                    id: row.id,
                    symbol: row.symbol,
                    side,
                    qty: row.qty,
                    price: exitPrice,
                    pnl: row.pnl,
                    time: row.time,
                    status: 'closed',
                    source: 'binance',
                    entryPrice,
                    exitPrice,
                    pnlPct,
                    leverage,
                    openedAt: j?.openedAt || null,
                    closedAt: j?.closedAt || new Date(at).toISOString(),
                    fees: Math.abs(Number(row.commission) || 0),
                    currency: 'USDT',
                    venue: 'binance',
                };
            })
            .sort((a, b) => b.time - a.time)
            .slice(0, 100);

        const historyPayload = { ok: true, trades, daily };
        _binanceReadCache.set(historyCacheKey, { at: Date.now(), value: historyPayload });
        res.json(historyPayload);
    } catch (e) {
        res.status(400).json({ ok: false, error: e.message });
    }
});

app.get('/api/binance/terminal/leverage-bracket', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.query.symbol || '').trim().toUpperCase();
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const brackets = await binanceTerminalRequest(store, 'GET', '/fapi/v1/leverageBracket', { symbol });
        const maxLeverage = leverageGuard.bracketMaxLeverage(brackets, symbol, 0);
        if (maxLeverage == null) return res.status(400).json({ ok: false, error: `Could not read the leverage bracket for ${symbol}.` });
        res.json({ ok: true, symbol, maxLeverage });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/order', async (req, res) => {
    let claimRecord = null;
    let settingsChanged = null;
    try {
        const body = req.body || {};
        // TERM-18: the payload names its account; a stale/mismatched account id
        // (account switched since the form was shown) is rejected, never executed
        // against whichever account happens to be active now.
        const acct = await verifyProtectionAccount(req, res, { mode: 'crypto', allowed: ['binance:mainnet'] });
        if (!acct) return undefined;
        const store = await getBinanceTerminalStore(req.appUserId);
        // TERM-09: strict allow-lists — an unknown side/type/mode or a negative SL/TP is
        // rejected with 400 BEFORE any venue call, never coerced to BUY / MARKET / 0.
        let input; let idemKey;
        try {
            input = terminalInput.parseTerminalOrderInput(body);
            idemKey = idempotency.normalizeKey(body.idempotencyKey);
            if (idemKey && idemKey.length > 36) throw new Error('idempotencyKey must be at most 36 characters for Binance (use a UUID).');
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        const { symbol, side, orderType, qty, price, leverage, marginMode, sl, tp, market } = input;
        if (!symbol || !(qty > 0)) return res.status(400).json({ ok: false, error: 'Symbol and quantity are required.' });
        if (orderType === 'LIMIT' && !(price > 0)) return res.status(400).json({ ok: false, error: 'Limit price is required.' });
        // TERM-16: spot SL/TP is not implemented on this path — reject explicitly
        // instead of silently discarding the protection the user asked for.
        if (market === 'spot' && (sl > 0 || tp > 0)) {
            return res.status(400).json({ ok: false, error: 'Stop-loss/take-profit is not supported for Binance Spot orders in Scanr yet. Clear SL/TP to place the spot order, or use Futures/Demo for protected trades. No order was sent.' });
        }

        const filters = await binanceApi.getExchangeFilters(symbol, false, market);
        const isMarketOrder = orderType !== 'LIMIT';
        const qtyStep = isMarketOrder && Number(filters.marketStepSize) > 0 ? filters.marketStepSize : filters.stepSize;
        const qtyStr = binanceApi.roundDownToStep(qty, qtyStep);
        const finalQty = Number(qtyStr);
        if (!(finalQty > 0)) {
            return res.status(400).json({ ok: false, error: 'Quantity is too small after lot-size rounding.' });
        }
        // TERM-29: directional limit rounding (buy down / sell up).
        const limitPrice = orderType === 'LIMIT'
            ? Number(orderFilters.roundLimitPrice(price, filters.tickSize, side === 'BUY' ? 'buy' : 'sell')) : 0;

        // TERM-11: validate SL/TP BEFORE entry, after tick rounding, against the
        // limit price or a fresh executable quote. No reference = reject.
        let referencePrice = orderType === 'LIMIT' ? limitPrice : 0;
        if (market === 'futures' && (sl > 0 || tp > 0) && !(referencePrice > 0)) {
            try {
                const book = await binanceApi.publicRequest({
                    testnet: false, market: 'futures', path: '/fapi/v1/ticker/bookTicker', params: { symbol },
                });
                referencePrice = side === 'BUY' ? Number(book?.askPrice) : Number(book?.bidPrice);
            } catch (_) { referencePrice = 0; }
            if (!(referencePrice > 0)) {
                return res.status(400).json({ ok: false, error: 'Could not read a current Binance price to validate stop-loss/take-profit. No order was sent.' });
            }
        }
        if (market === 'futures' && (sl > 0 || tp > 0)) {
            try {
                terminalOps.validateProtectionTriggers(
                    { side: side === 'BUY' ? 'Buy' : 'Sell', markPrice: referencePrice },
                    sl > 0 ? Number(orderFilters.roundProtectionPrice(sl, filters.tickSize, side === 'BUY' ? 'Buy' : 'Sell')) : 0,
                    tp > 0 ? Number(orderFilters.roundProtectionPrice(tp, filters.tickSize, side === 'BUY' ? 'Buy' : 'Sell')) : 0,
                    { tickSize: filters.tickSize },
                );
            } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        }

        // TERM-30: full pre-send filter validation (min/max qty, market lot,
        // min/max price, min-notional incl. futures, percent-price band).
        try {
            let ref = referencePrice;
            if (!(ref > 0) && (isMarketOrder || Number(filters.percentPriceMultiplierUp) > 0)) {
                try {
                    const ticker = await binanceApi.publicRequest({
                        testnet: false, market,
                        path: market === 'spot' ? '/api/v3/ticker/price' : '/fapi/v1/ticker/price',
                        params: { symbol },
                    });
                    ref = Number(ticker?.price) || 0;
                } catch (_) { ref = 0; }
            }
            orderFilters.validateOrderFilters({
                filters, qty: finalQty, price: limitPrice, referencePrice: ref,
                symbol, market: isMarketOrder, requireNotionalPrice: true,
            });
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }

        // TERM-07: claim the idempotency key before any venue mutation. A
        // duplicate replays the original result; unknown outcome is a 409.
        if (idemKey) {
            const claim = await idempotency.claim({
                userId: req.appUserId, key: idemKey, scope: 'binance-terminal-order',
                payload: { symbol, side, orderType, qty: finalQty, price, leverage, marginMode, sl, tp, market, accountId: acct.active },
            });
            if (!claim.claimed) {
                const outcome = idempotency.duplicateOutcome(claim.record);
                if (outcome.kind === 'result') return res.json({ ...outcome.result, duplicate: true });
                return res.status(outcome.statusCode).json({ ok: false, error: outcome.message, unknownOutcome: Boolean(outcome.unknownOutcome) });
            }
            claimRecord = claim.record;
        }
        const completeClaim = async (payload) => {
            if (claimRecord) await idempotency.complete({ record: claimRecord, result: payload }).catch(() => {});
        };

        if (market === 'spot') {
            let refPrice = limitPrice || price;
            if (!(refPrice > 0)) {
                try {
                    const ticker = await binanceApi.publicRequest({
                        testnet: false,
                        market: 'spot',
                        path: '/api/v3/ticker/price',
                        params: { symbol },
                    });
                    refPrice = Number(ticker?.price) || 0;
                } catch (_) { /* handled below */ }
            }
            if (filters.minNotional > 0 && !(refPrice > 0)) {
                if (claimRecord) await idempotency.fail({ record: claimRecord, error: new Error('No spot reference price.') }).catch(() => {});
                return res.status(400).json({ ok: false, error: 'Could not read a current Binance Spot price to validate the order size. No order was sent.' });
            }
            if (filters.minNotional > 0 && finalQty * refPrice < filters.minNotional) {
                if (claimRecord) await idempotency.fail({ record: claimRecord, error: new Error('Below spot minimum notional.') }).catch(() => {});
                return res.status(400).json({ ok: false, error: `Order is below Binance Spot's $${filters.minNotional} minimum.` });
            }

            const spotParams = {
                symbol, side, type: orderType, quantity: qtyStr, newOrderRespType: 'RESULT',
            };
            if (idemKey) spotParams.newClientOrderId = idemKey;
            if (orderType === 'LIMIT') {
                spotParams.price = String(limitPrice);
                spotParams.timeInForce = 'GTC';
            }
            const order = await binanceTerminalRequest(store, 'POST', '/api/v3/order', spotParams, 'spot');
            // TERM-08: report the venue fill verbatim — an unfilled limit reports
            // executedQty 0, never the requested quantity.
            const executedQty = Number(order.executedQty ?? 0) || 0;
            const quoteQty = Number(order.cummulativeQuoteQty) || 0;
            const avgPrice = executedQty > 0 && quoteQty > 0
                ? quoteQty / executedQty
                : (Number(order.price) || refPrice || 0);
            const status = String(order.status || '').toUpperCase();
            if (executedQty > 0) notifications.notifyTrade(req.appUserId, {
                title: `Spot order filled: ${side === 'BUY' ? 'Buy' : 'Sell'} ${notifications.displaySymbol(symbol)}`,
                body: `${orderType} · qty ${executedQty} · price ${Number(avgPrice || 0).toLocaleString('en-US', { maximumFractionDigits: 6 })}`,
                link: `/terminal?symbol=${encodeURIComponent(symbol)}`,
                data: { symbol, side, orderType, qty: executedQty, price: avgPrice, market: 'spot' },
            }).catch(() => {});
            // SYS-18: server-side receipt for the spot order summary notification.
            await orderReceipts.recordOrderReceipt(req.appUserId, {
                orderId: order.orderId, symbol, side: side === 'BUY' ? 'Buy' : 'Sell', orderType: orderType === 'LIMIT' ? 'Limit' : 'Market',
                qty: executedQty, price: avgPrice, sl: 0, tp: 0, leverage: 1, market: 'spot',
            }).catch(() => {});
            const spotPayload = {
                ok: true, market: 'spot', orderId: order.orderId, status,
                executedQty, qty: executedQty, price: avgPrice, quoteQty,
            };
            await completeClaim(spotPayload);
            return res.json(spotPayload);
        }

        // TERM-10: leverage/margin are account settings, mutated only when the
        // request explicitly asks AND they differ from current venue state,
        // serialized per account+symbol with the entry itself. An order without
        // leverage/margin fields makes zero settings calls.
        const futuresResult = await leverageGuard.withSymbolLock(
            leverageGuard.accountSymbolKey(store.apiKey, symbol),
            async () => {
                let currentLeverage = null;
                let currentMarginMode = null;
                if (leverage != null || marginMode != null) {
                    const rows = await binanceTerminalRequest(store, 'GET', '/fapi/v2/positionRisk', { symbol });
                    const mine = (Array.isArray(rows) ? rows : []).filter((r) => String(r.symbol).toUpperCase() === symbol);
                    const open = mine.filter((r) => Number(r.positionAmt) !== 0);
                    currentMarginMode = String((open[0] || mine[0])?.marginType || '').toUpperCase() || null;
                    currentLeverage = Number((open[0] || mine[0])?.leverage) || null;
                    if (leverage != null) {
                        const plan = leverageGuard.planLeverageChange(rows, symbol, leverage);
                        if (plan.action === 'set') {
                            const brackets = await binanceTerminalRequest(store, 'GET', '/fapi/v1/leverageBracket', { symbol });
                            const notional = finalQty * (referencePrice || price || 0);
                            const max = leverageGuard.bracketMaxLeverage(brackets, symbol, notional);
                            if (max == null) throw new Error(`Could not verify the Binance leverage bracket for ${symbol} — leverage was not changed and no order was sent.`);
                            if (leverage > max) throw new Error(`Leverage ${leverage}x exceeds the Binance maximum of ${max}x for ${symbol}${notional > 0 ? ' at this order size' : ''}. No order was sent.`);
                            await binanceTerminalRequest(store, 'POST', '/fapi/v1/leverage', { symbol, leverage });
                            settingsChanged = { ...(settingsChanged || {}), leverage };
                            currentLeverage = leverage;
                        }
                    }
                    if (marginMode != null && currentMarginMode && marginMode !== currentMarginMode) {
                        if (open.length) {
                            throw new Error(`Refusing to change ${symbol} margin mode to ${marginMode}: an open position exists at ${currentMarginMode}, and changing it would move its liquidation price. Close the position first. No order was sent.`);
                        }
                        try {
                            // TERM-48: {code:200,msg:'success'} is success (binanceResult).
                            await binanceTerminalRequest(store, 'POST', '/fapi/v1/marginType', { symbol, marginType: marginMode });
                            settingsChanged = { ...(settingsChanged || {}), marginMode };
                        } catch (e) {
                            if (!/No need to change margin type/i.test(e.message)) throw e;
                        }
                        currentMarginMode = marginMode;
                    }
                }

                const dual = await binanceTerminalDual(store);
                const positionSide = dual ? (side === 'BUY' ? 'LONG' : 'SHORT') : undefined;
                const entryParams = {
                    symbol, side, type: orderType, quantity: qtyStr, newOrderRespType: 'RESULT',
                };
                if (idemKey) entryParams.newClientOrderId = idemKey;
                if (orderType === 'LIMIT') {
                    entryParams.price = String(limitPrice);
                    entryParams.timeInForce = 'GTC';
                }
                if (positionSide) entryParams.positionSide = positionSide;

                const entry = await binanceTerminalRequest(store, 'POST', '/fapi/v1/order', entryParams);
                // TERM-01/02/03/08: never invent a fill. A limit order may still be resting;
                // protection is only attached to the quantity the venue actually filled.
                const entryStatus = String(entry.status || '').toUpperCase();
                const entryExecuted = Number(entry.executedQty) || 0;
                const entryFilled = entryStatus === 'FILLED' || entryExecuted > 0;
                const entryPrice = entryFilled
                    ? (Number(entry.avgPrice) || Number(entry.price) || (orderType === 'LIMIT' ? Number(entryParams.price) : 0))
                    : (orderType === 'LIMIT' ? Number(entryParams.price) : 0);
                const filledQty = entryFilled ? entryExecuted : 0;
                let protection = [];
                let protectionPending = false;
                if ((sl > 0 || tp > 0) && !entryFilled) {
                    protectionPending = true;
                } else if ((sl > 0 || tp > 0) && entryFilled) {
                    const posSide = positionSide || (side === 'BUY' ? 'LONG' : 'SHORT');
                    const protectionPos = {
                        symbol, side: side === 'BUY' ? 'Buy' : 'Sell', positionSide: posSide,
                        size: filledQty, markPrice: entryPrice, avgPrice: entryPrice,
                    };
                    try {
                        protection = await binanceTerminalPlaceProtection(store, protectionPos, sl, tp);
                    } catch (firstProtectionError) {
                        try {
                            protection = await binanceTerminalPlaceProtection(store, protectionPos, sl, tp);
                        } catch (protError) {
                            let rollbackOk = false; let rollbackErr = '';
                            try {
                                const rb = await binanceTerminalClose(store, symbol, { side: protectionPos.side, quantity: filledQty, cleanupProtection: false });
                                rollbackOk = rb.executedQty + 1e-12 >= filledQty;
                            } catch (re) { rollbackErr = re.message; }
                            if (rollbackOk) {
                                throw new Error(`Binance protection order failed: ${protError.message}. The filled entry (${filledQty}) was closed again; no position was left open.${protError.strayOrderIds?.length ? ` Stray protection orders: ${protError.strayOrderIds.join(', ')}` : ''}`);
                            }
                            const critical = `CRITICAL: entry filled ${filledQty} ${symbol} but protection failed (${protError.message}) AND rollback failed (${rollbackErr || 'unknown error'}). An UNPROTECTED position may be open — check Binance immediately.`;
                            console.error('[terminal]', critical);
                            const err = new Error(critical);
                            err.httpStatus = 500;
                            err.payload = {
                                ok: false, code: 'entryFilledProtectionFailedRollbackFailed', unprotected: true,
                                filledQty, symbol, error: critical, strayOrderIds: protError.strayOrderIds || [],
                            };
                            throw err;
                        }
                    }
                }

                const pendingProtectionIntent = pendingIntentForLimitEntrySafe({
                    userId: req.appUserId, orderId: entry.orderId, symbol,
                    side: side === 'BUY' ? 'Buy' : 'Sell', positionSide: positionSide || '',
                    sl, tp, orderedQty: finalQty, filledQty, status: entryStatus,
                    entryRef: Number(entryParams.price) || entryPrice,
                });
                if (pendingProtectionIntent) {
                    await limitProtection.recordPendingProtection(pendingProtectionIntent).catch(() => {});
                }

                await orderReceipts.recordOrderReceipt(req.appUserId, {
                    orderId: entry.orderId, symbol, side: side === 'BUY' ? 'Buy' : 'Sell', orderType: orderType === 'LIMIT' ? 'Limit' : 'Market',
                    qty: filledQty, price: entryPrice, sl, tp, leverage: leverage ?? currentLeverage ?? 1, market: 'futures',
                }).catch(() => {});
                const payload = {
                    ok: true, orderId: entry.orderId, status: entryStatus,
                    executedQty: filledQty, qty: filledQty, price: entryPrice, sl, tp,
                    protection: protection.length, protectionPending,
                    leverage: leverage ?? currentLeverage, marginMode: marginMode ?? currentMarginMode,
                    settingsChanged,
                };
                if (entryFilled) notifications.notifyTrade(req.appUserId, {
                    title: `Order filled: ${side === 'BUY' ? 'Long' : 'Short'} ${notifications.displaySymbol(symbol)}`,
                    body: `${orderType} · qty ${filledQty}${entryPrice ? ` · price ${entryPrice}` : ''}${(leverage ?? currentLeverage) > 1 ? ` · ${leverage ?? currentLeverage}×` : ''}${sl ? ` · SL ${sl}` : ''}${tp ? ` · TP ${tp}` : ''}${protectionPending ? ' · protection pending fill' : ''}`,
                    link: `/terminal?symbol=${encodeURIComponent(symbol)}`,
                    data: { symbol, side, orderType, qty: filledQty, price: entryPrice, sl, tp, leverage: leverage ?? currentLeverage ?? 1, market: 'futures' },
                }).catch(() => {});
                setTimeout(() => { journalSync.syncUserJournal(req.appUserId).catch(() => {}); }, 3000);
                return payload;
            },
        );
        await completeClaim(futuresResult);
        return res.json(futuresResult);
    } catch (e) {
        if (claimRecord) {
            const unknown = /timed out|timeout|network|fetch failed|ECONN|socket/i.test(String(e?.message || e));
            await idempotency.fail({ record: claimRecord, error: e, unknown }).catch(() => {});
        }
        // TERM-10: if settings were changed before the entry failed, say so —
        // the account setting does not silently revert.
        const settingsNote = settingsChanged
            ? ` Note: ${Object.entries(settingsChanged).map(([k, v]) => `${k} was changed to ${v}`).join(' and ')} on Binance before this failure; that setting remains in effect.`
            : '';
        if (e.payload) return res.status(e.httpStatus || 500).json({ ...e.payload, error: `${e.payload.error}${settingsNote}` });
        return res.status(e.statusCode || 400).json({ ok: false, error: `${e.message}${settingsNote}` });
    }
});

app.post('/api/binance/terminal/close', async (req, res) => {
    try {
        // Stale-tab guard: close only while live Binance is still the active
        // crypto account the client saw (same binding as order/protection).
        const acct = await verifyProtectionAccount(req, res, { mode: 'crypto', allowed: ['binance:mainnet'] });
        if (!acct) return undefined;
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const side = String(req.body?.side || req.body?.positionSide || '').trim();
        // TERM-34: honour the forex-style `units` alias — ignoring it turned
        // a partial close into a full close. Conflicting aliases reject.
        const qRaw = req.body?.quantity != null && req.body.quantity !== '' ? Number(req.body.quantity) : null;
        const uRaw = req.body?.units != null && req.body.units !== '' ? Number(req.body.units) : null;
        if (qRaw != null && uRaw != null && Math.abs(qRaw - uRaw) > 1e-12) {
            return res.status(400).json({ ok: false, error: 'quantity and units disagree — send only one close size.' });
        }
        const quantity = qRaw != null ? qRaw : uRaw;
        const result = await binanceTerminalClose(store, symbol, { side, quantity });
        res.json({ ok: true, order: result.order, side: result.side, closedQty: result.executedQty, avgPrice: result.averagePrice, cleanupWarnings: result.cleanupWarnings || [], dustRemaining: result.dustRemaining || 0 });
        // Close the matching journal entry once the market order has filled.
        setTimeout(() => { journalSync.syncUserJournal(req.appUserId, { symbol }).catch(() => {}); }, 1800);
        setTimeout(() => { journalSync.syncUserJournal(req.appUserId, { symbol }).catch(() => {}); }, 6000);
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/cancel', async (req, res) => {
    try {
        const acct = await verifyProtectionAccount(req, res, { mode: 'crypto', allowed: ['binance:mainnet'] });
        if (!acct) return undefined;
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const orderId = String(req.body?.orderId || '').trim();
        if (!symbol || !orderId) return res.status(400).json({ ok: false, error: 'Symbol and order ID are required.' });
        // TERM-16: cancel via the route that matches the order's market/kind.
        const kind = String(req.body?.kind || 'regular').trim().toLowerCase();
        const market = String(req.body?.market || 'futures').trim().toLowerCase();
        if (!['regular', 'algo'].includes(kind)) return res.status(400).json({ ok: false, error: 'kind must be regular or algo.' });
        if (!['futures', 'spot'].includes(market)) return res.status(400).json({ ok: false, error: 'market must be futures or spot.' });
        if (kind === 'algo') {
            if (market !== 'futures') return res.status(400).json({ ok: false, error: 'Algo orders exist on Binance Futures only.' });
            await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/algoOrder', { symbol, algoId: orderId });
        } else if (market === 'spot') {
            await binanceTerminalRequest(store, 'DELETE', '/api/v3/order', { symbol, orderId }, 'spot');
        } else {
            await binanceTerminalRequest(store, 'DELETE', '/fapi/v1/order', { symbol, orderId });
        }
        res.json({ ok: true });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

app.post('/api/binance/terminal/protection', async (req, res) => {
    try {
        // DASH-01: the active account must be live Binance and match the one the client saw.
        const acct = await verifyProtectionAccount(req, res, { mode: 'crypto', allowed: ['binance:mainnet'] });
        if (!acct) return undefined;
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const body = req.body || {};
        const side = String(body.side || body.positionSide || '').trim();
        // TERM-04/05/11/12/13 + DASH-06/07: blank = keep current, explicit null/clear flag
        // removes that leg, invalid values reject without touching anything, new legs are
        // placed before old ones are cancelled, and an unreadable protection state aborts.
        const result = await terminalOps.replaceProtection(binanceTerminalOpsCtx(store), { symbol, side, body });
        // Keep bot-managed open trade records in sync with the protection that is really live.
        const protectionUpdate = {};
        if (result.stopLoss > 0) protectionUpdate.sl = result.stopLoss;
        if (result.takeProfit > 0) protectionUpdate.tp = result.takeProfit;
        if (Object.keys(protectionUpdate).length) {
            // TERM-06: sync only the leg that was edited, never both hedge legs.
            await BotTrade.updateMany(
                { userId: req.appUserId, symbol, status: 'open', side: result.position?.side === 'Sell' ? 'short' : 'long' },
                { $set: protectionUpdate },
            ).catch(() => {});
        }
        res.json({ ok: true, stopLoss: result.stopLoss, takeProfit: result.takeProfit, placed: result.placed.map((p) => ({ leg: p.leg, algoId: p.algoId, price: p.price })), cancelled: result.cancelled });
    } catch (e) {
        if (e.partialSuccess) return res.status(409).json({ ok: false, error: e.message, newOrderIds: e.newOrderIds || [], failedCancelIds: e.failedCancelIds || [] });
        res.status(400).json({ ok: false, error: e.message });
    }
});

app.post('/api/binance/terminal/amend', async (req, res) => {
    try {
        const store = await getBinanceTerminalStore(req.appUserId);
        const symbol = String(req.body?.symbol || '').trim().toUpperCase();
        const orderId = String(req.body?.orderId || '').trim();
        if (!symbol || !orderId) return res.status(400).json({ ok: false, error: 'Symbol and order ID are required.' });
        const market = String(req.body?.market || 'futures').trim().toLowerCase();
        if (market === 'spot') {
            return res.status(400).json({ ok: false, error: 'Binance Spot orders cannot be amended in place. Cancel the order and place a new one.' });
        }
        if (market !== 'futures') return res.status(400).json({ ok: false, error: 'market must be futures or spot.' });
        // TERM-11: SL/TP changes go through the protection endpoint, which
        // validates side/distance against the live mark — never piggyback here.
        if (req.body?.sl !== undefined || req.body?.tp !== undefined) {
            return res.status(400).json({ ok: false, error: 'Change stop-loss/take-profit via the protection editor, not order amend.' });
        }
        const hasPrice = req.body?.price !== undefined && req.body?.price !== null && req.body?.price !== '';
        const hasQty = req.body?.qty !== undefined && req.body?.qty !== null && req.body?.qty !== '';
        if (!hasPrice && !hasQty) return res.status(400).json({ ok: false, error: 'Enter a new price and/or quantity to amend.' });
        const price = hasPrice ? Number(req.body.price) : 0;
        const qty = hasQty ? Number(req.body.qty) : 0;
        if (hasPrice && !(price > 0)) return res.status(400).json({ ok: false, error: 'Amend price must be a positive number.' });
        if (hasQty && !(qty > 0)) return res.status(400).json({ ok: false, error: 'Amend quantity must be a positive number.' });
        // TERM-31: fetch the existing order first — amend must pass the same
        // validation as entry, which needs the unchanged field, side and type.
        const acct = await verifyProtectionAccount(req, res, { mode: 'crypto', allowed: ['binance:mainnet'] });
        if (!acct) return undefined;
        const existing = await binanceTerminalRequest(store, 'GET', '/fapi/v1/order', { symbol, orderId });
        if (!existing || String(existing.symbol || '').toUpperCase() !== symbol) {
            return res.status(404).json({ ok: false, error: 'Order not found on this account.' });
        }
        const oType = String(existing.type || existing.origType || '').toUpperCase();
        const oStatus = String(existing.status || '').toUpperCase();
        if (oType !== 'LIMIT' || !['NEW', 'PARTIALLY_FILLED'].includes(oStatus)) {
            return res.status(400).json({ ok: false, error: `Only a resting LIMIT order can be amended (this order is ${oType || 'unknown'} / ${oStatus || 'unknown'}).` });
        }
        const oSide = String(existing.side || '').toUpperCase();
        if (oSide !== 'BUY' && oSide !== 'SELL') {
            return res.status(400).json({ ok: false, error: 'Existing order side could not be verified — amend refused.' });
        }
        const filters = await binanceApi.getExchangeFilters(symbol, false, 'futures');
        const mergedPrice = hasPrice
            ? Number(orderFilters.roundLimitPrice(price, filters.tickSize, oSide === 'BUY' ? 'buy' : 'sell'))
            : Number(existing.price) || 0;
        const mergedQty = hasQty
            ? Number(binanceApi.roundDownToStep(qty, filters.stepSize))
            : Number(existing.origQty) || 0;
        let ref = 0;
        try {
            const ticker = await binanceApi.publicRequest({ testnet: false, market: 'futures', path: '/fapi/v1/ticker/price', params: { symbol } });
            ref = Number(ticker?.price) || 0;
        } catch (_) { ref = 0; }
        try {
            orderFilters.validateOrderFilters({ filters, qty: mergedQty, price: mergedPrice, referencePrice: ref, symbol });
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        const params = { symbol, orderId };
        if (hasPrice) params.price = String(mergedPrice);
        if (hasQty) params.quantity = binanceApi.roundDownToStep(qty, filters.stepSize);
        await binanceTerminalRequest(store, 'PUT', '/fapi/v1/order', params);
        res.json({ ok: true, price: mergedPrice, quantity: mergedQty });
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

// SCAN-14: dead dashCalcRSI removed (flat=100, no callers).

// Legacy Bybit dashboard summary. Bybit is retired; the React dashboard uses
// the Binance terminal endpoints. Keep the shape for older clients, but return
// immediately — this used to poll and fetch watchlist candles for every user.
app.get('/api/dashboard/summary', (req, res) => {
    res.json({
        balance: { available: 0, total: 0, mode: 'mainnet', connected: false, coins: [] },
        openPosition: null,
        watchlist: [],
    });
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
app.get('/api/dashboard/spot-assets', (req, res) => res.json({ ok: true, coins: [] }));
app.get('/api/dashboard/futures-positions', (req, res) => res.json({ ok: true, positions: [] }));
app.get('/api/dashboard/orders', (req, res) => res.json({ ok: true, orders: [] }));

// Dashboard position actions. Closing/moving protection from the dashboard must
// not expose exchange secrets to the browser, so both actions are signed here.
// DASH-02: dashboard close must identify the exact leg (side + quantity) and the
// account it was clicked on. The account is resolved server-side from the active
// trading account; a stale/mismatched accountId is rejected instead of closing
// whatever happens to be active now.
app.post('/api/dashboard/close-position', async (req, res) => {
    try {
        const body = req.body || {};
        const symbol = String(body.symbol || '').trim().toUpperCase();
        if (!symbol) return res.status(400).json({ ok: false, error: 'Symbol is required.' });
        const rawSide = String(body.side || '').trim().toLowerCase();
        const side = rawSide === 'buy' || rawSide === 'long' ? 'long' : rawSide === 'sell' || rawSide === 'short' ? 'short' : '';
        if (!side) return res.status(400).json({ ok: false, error: 'Close side is required (buy/sell) so only the clicked leg is closed — refresh the dashboard and retry.' });
        const qty = Number(body.quantity ?? body.units);
        if (!(Number.isFinite(qty) && qty > 0)) return res.status(400).json({ ok: false, error: 'Close quantity must be greater than zero — refresh the dashboard and retry.' });
        const mode = String(body.assetClass || '').toLowerCase() === 'forex' || String(body.venue || '').toLowerCase() === 'oanda' ? 'forex' : 'crypto';
        const ctx = await demoRoutes.resolveTradingAccounts(req.appUserId, mode);
        const active = String(ctx?.active || '');
        if (!active) return res.status(400).json({ ok: false, error: 'No active trading account for this market.' });
        const requested = String(body.accountId || body.account || '').trim().toLowerCase();
        if (requested && requested !== active.toLowerCase()) {
            return res.status(409).json({ ok: false, error: 'The active account changed since this position was shown. Refresh the dashboard and try again.' });
        }
        const account = (ctx.accounts || []).find((a) => String(a.id).toLowerCase() === active.toLowerCase());
        const kind = account?.kind || (active.toLowerCase().startsWith('demo') ? 'demo' : mode === 'forex' ? 'oanda' : 'binance');
        if (kind === 'demo') {
            const result = await demoBroker.closePosition(req.appUserId, { symbol, side: side === 'long' ? 'Buy' : 'Sell', units: qty, assetClass: mode });
            return res.json({ ok: true, symbol, exchange: 'demo', accountId: active, price: result.price || 0, pnl: result.pnl || 0, qty: result.qty || qty });
        }
        if (mode === 'forex' || kind === 'oanda') {
            const store = await strategyBot.getExecutionStore(req.appUserId, 'oanda', 'oanda:live');
            if (!store) return res.status(400).json({ ok: false, error: 'OANDA credentials are not configured.' });
            const oanda = require('./oanda');
            const result = await oanda.closePosition(store, symbol, { side: side === 'long' ? 'buy' : 'sell', units: qty });
            return res.json({ ok: true, symbol, exchange: 'oanda', accountId: active, price: result.price || 0, pnl: result.pnl || 0, qty: result.units || qty });
        }
        const store = await strategyBot.getExecutionStore(req.appUserId, 'binance', 'binance:mainnet');
        if (!store) return res.status(400).json({ ok: false, error: 'Binance credentials are not configured.' });
        const opsCtx = {
            request: (method, path, params = {}) => binanceTerminalRequest(store, method, path, params),
            getFilters: (sym) => binanceApi.getExchangeFilters(sym, false, 'futures'),
            dual: () => binanceTerminalDual(store),
            roundToTick: binanceApi.roundToTick,
            roundDownToStep: binanceApi.roundDownToStep,
            roundUpToStep: binanceApi.roundUpToStep,
            roundProtectionPrice: orderFilters.roundProtectionPrice,
        };
        const result = await terminalOps.closePositionScoped(opsCtx, { symbol, side: side === 'long' ? 'Buy' : 'Sell', quantity: qty, cleanupProtection: true });
        return res.json({ ok: true, symbol, exchange: 'binance', accountId: active, price: result.averagePrice || 0, qty: result.executedQty, cleanupWarnings: result.cleanupWarnings || [] });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// DASH-15: server-side close-all. Fresh positions are fetched here (never a
// stale client snapshot), each leg identity is closed exactly once at its
// full current quantity, and the response reports every position's exact
// outcome (closed / partial / failed). Retrying after a timeout is safe:
// already-closed legs are absent from the fresh list.
app.post('/api/dashboard/close-all', async (req, res) => {
    try {
        const body = req.body || {};
        const mode = String(body.assetClass || '').toLowerCase() === 'forex' || String(body.venue || '').toLowerCase() === 'oanda' ? 'forex' : 'crypto';
        const ctx = await demoRoutes.resolveTradingAccounts(req.appUserId, mode);
        const active = String(ctx?.active || '');
        if (!active) return res.status(400).json({ ok: false, error: 'No active trading account for this market.' });
        const requested = String(body.accountId || body.account || '').trim().toLowerCase();
        if (requested && requested !== active.toLowerCase()) {
            return res.status(409).json({ ok: false, error: 'The active account changed since these positions were shown. Refresh the dashboard and try again.' });
        }
        const account = (ctx.accounts || []).find((a) => String(a.id).toLowerCase() === active.toLowerCase());
        const kind = account?.kind || (active.toLowerCase().startsWith('demo') ? 'demo' : mode === 'forex' ? 'oanda' : 'binance');
        let positions;
        let closeOne;
        let skippedBotPositions = 0;
        if (kind === 'demo') {
            const all = await demoBroker.listPositions(req.appUserId, mode);
            // TERM-25 scope: a manual close-all never closes bot positions.
            positions = all.filter((p) => p.source === 'terminal' || p.source === 'limit');
            skippedBotPositions = all.length - positions.length;
            // Aggregate duplicate manual rows per symbol+side: the demo close
            // is FIFO-aggregate, so one attempt per leg identity.
            const byLeg = new Map();
            for (const p of positions) {
                const key = `${p.symbol}|${p.side}`;
                const prev = byLeg.get(key);
                if (prev) prev.size += p.size;
                else byLeg.set(key, { ...p });
            }
            positions = [...byLeg.values()];
            closeOne = async (p) => {
                const r = await demoBroker.closePosition(req.appUserId, { symbol: p.symbol, side: p.side, units: p.size, assetClass: mode });
                return { executedQty: r.qty, price: r.price || 0, pnl: r.pnl || 0 };
            };
        } else if (mode === 'forex' || kind === 'oanda') {
            const store = await strategyBot.getExecutionStore(req.appUserId, 'oanda', 'oanda:live');
            if (!store) return res.status(400).json({ ok: false, error: 'OANDA credentials are not configured.' });
            const oanda = require('./oanda');
            positions = await oanda.getPositions(store);
            closeOne = async (p) => {
                const r = await oanda.closePosition(store, p.symbol, { side: p.side === 'Buy' ? 'buy' : 'sell', units: p.size });
                return { executedQty: r.units, price: r.price || 0, pnl: r.pnl || 0 };
            };
        } else {
            const store = await strategyBot.getExecutionStore(req.appUserId, 'binance', 'binance:mainnet');
            if (!store) return res.status(400).json({ ok: false, error: 'Binance credentials are not configured.' });
            const opsCtx = {
                request: (method, path, params = {}) => binanceTerminalRequest(store, method, path, params),
                getFilters: (sym) => binanceApi.getExchangeFilters(sym, false, 'futures'),
                dual: () => binanceTerminalDual(store),
                roundToTick: binanceApi.roundToTick,
                roundDownToStep: binanceApi.roundDownToStep,
                roundUpToStep: binanceApi.roundUpToStep,
                roundProtectionPrice: orderFilters.roundProtectionPrice,
            };
            positions = await terminalOps.listPositions(opsCtx);
            closeOne = async (p) => {
                // cleanupProtection: the leg is gone, its algo SL/TP must not
                // survive to fire on a future position.
                const r = await terminalOps.closePositionScoped(opsCtx, { symbol: p.symbol, side: p.side, quantity: p.size, cleanupProtection: true });
                return { executedQty: r.executedQty, price: r.averagePrice || 0, pnl: null, cleanupWarnings: r.cleanupWarnings || [] };
            };
        }
        const outcome = await closeAllPositions(positions, closeOne);
        return res.json({ ok: outcome.failed === 0 && outcome.partial === 0, exchange: kind, accountId: active, skippedBotPositions, ...outcome });
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Bybit-only features retired alongside the Bybit integration.
app.all('/api/dashboard/protection', (req, res) => res.status(410).json({ ok: false, error: 'Bybit integration has been removed. Use the Binance Terminal for TP/SL edits.' }));
app.all('/api/autopilot', (req, res) => res.status(410).json({ ok: false, error: 'Autopilot was Bybit-only and has been removed.' }));
app.all('/api/autopilot/*', (req, res) => res.status(410).json({ ok: false, error: 'Autopilot was Bybit-only and has been removed.' }));

// ═══════════════════════════════════════════════════════════════
//  DISCORD INTEGRATION
// ═══════════════════════════════════════════════════════════════

app.get('/api/discord/config', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const d = doc?.discord || {};
        // SYS-01: never return the raw webhook URL (it is a bearer credential).
        res.json({ ...d, alerts: d.alerts || {}, webhookUrl: secretBox.mask(d.webhookUrl, credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl')), webhookUrlMasked: secretBox.mask(d.webhookUrl, credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl')), hasWebhook: Boolean(secretBox.open(d.webhookUrl, credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl'))) });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/discord/config', requireActiveAuth, async (req, res) => {
    try {
        const { webhookUrl, alerts } = req.body || {};
        const current = await Settings.findOne({ userId: req.appUserId }).lean() || {};
        const cur = current.discord || {};
        const incoming = typeof webhookUrl === 'string' ? webhookUrl.trim() : webhookUrl;
        const isNew = typeof incoming === 'string' && incoming && !secretBox.isMaskedValue(incoming);
        if (isNew && !isDiscordWebhookUrl(incoming)) {
            return res.status(400).json({ error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/…).' });
        }
        // Blank/masked input keeps the stored (encrypted) webhook [SYS-01].
        const stored = secretBox.sealFieldUpdate(incoming, cur.webhookUrl, credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl'));
        await upsert(Settings, { discord: { ...cur, webhookUrl: stored, alerts: (alerts && typeof alerts === 'object') ? alerts : (cur.alerts || {}) } }, req.appUserId);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: 'Could not save Discord settings' }); }
});

app.post('/api/discord/test', requireActiveAuth, discordTestRateLimit, async (req, res) => {
    try {
        const body = req.body || {};
        let webhookUrl = body.webhookUrl;
        if (body.useSaved || !webhookUrl || (typeof webhookUrl === 'string' && secretBox.isMaskedValue(webhookUrl))) {
            // Test the stored webhook without ever sending its raw URL back to the browser.
            const doc = await Settings.findOne({ userId: req.appUserId }).lean();
            webhookUrl = secretBox.open(doc?.discord?.webhookUrl || '', credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl'));
        }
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

// SYS-02: mint a signed, expiring, single-use Telegram deep-link token. The link
// carries this token — never the user's database id.
app.post('/api/telegram/link-token', requireActiveAuth, async (req, res) => {
    try {
        const botUsername = tgBot.getBotUsername();
        if (!botUsername) return res.status(400).json({ ok: false, error: 'Telegram bot is not configured by the admin yet.' });
        const userId = String(req.appUserId || req.session.userId || '').toLowerCase();
        if (!/^[a-f0-9]{24}$/.test(userId)) return res.status(400).json({ ok: false, error: 'Not authenticated' });
        const { token, nonce, expiresAt } = createTelegramLinkToken(userId, { ttlMs: 10 * 60 * 1000 });
        await allModels.TelegramLinkToken.deleteMany({ userId, usedAt: null });
        await allModels.TelegramLinkToken.create({ jti: nonce, userId, expiresAt: new Date(expiresAt) });
        res.json({ ok: true, token, url: `https://t.me/${botUsername}?start=${token}`, expiresAt, botUsername });
    } catch (e) { res.status(500).json({ ok: false, error: 'Could not create a Telegram link token.' }); }
});

app.get('/api/telegram/config', requireActiveAuth, async (req, res) => {
    try {
        const doc = await Settings.findOne({ userId: req.appUserId }).lean();
        const botUsername = tgBot.getBotUsername();
        const t = doc?.telegram || {};
        // Never expose a stored bot token; alerts + chat linkage only.
        res.json({ telegram: { ...t, botToken: secretBox.mask(t.botToken, credentials.aadFor(req.appUserId, 'settings', 'telegram.botToken')), hasBotToken: Boolean(secretBox.open(t.botToken, credentials.aadFor(req.appUserId, 'settings', 'telegram.botToken'))) }, botUsername });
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
        if (!botToken) return res.json({ ok: false, error: 'Admin has not configured Telegram yet. Add a bot token in Admin > Settings.' });
        if (!chatId) return res.json({ ok: false, error: 'Link your Telegram account first' });
        const base = String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
        const text = '<b>Scanr Notifications Connected</b>\n\nTelegram alerts are working correctly.\nYou will receive your selected alerts here.';
        const resp = await fetch(`${base}/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
            signal: AbortSignal.timeout(15000),
        });
        let data = null;
        try { data = await resp.json(); } catch (_) { /* non-JSON body */ }
        if (!resp.ok || (data && data.ok === false)) {
            return res.json({ ok: false, error: data?.description || `Telegram API returned ${resp.status}` });
        }
        res.json({ ok: true });
    } catch(e) { res.json({ ok: false, error: e.message }); }
});

// SYS-18: called from the frontend after placing an order. The client may send ONLY
// { orderId }; every notification field is read from the server-side order receipt
// written by the order route. Unknown/stale/forged order IDs send nothing.
app.post('/api/discord/notify/order', requireActiveAuth, async (req, res) => {
    try {
        const orderId = String(req.body?.orderId || '').trim();
        if (!orderId) return res.status(400).json({ ok: false, error: 'orderId is required' });
        const receipt = await orderReceipts.getOrderReceipt(req.appUserId, orderId);
        if (!receipt) return res.status(404).json({ ok: false, error: 'Order receipt not found for this account.' });
        const summary = orderReceipts.receiptToOrderSummary(receipt);
        res.json({ ok: true });
        try {
            const doc = await Settings.findOne({ userId: req.appUserId }).lean();
            const orderDiscordUrl = secretBox.open(doc?.discord?.webhookUrl || '', credentials.aadFor(req.appUserId, 'settings', 'discord.webhookUrl'));
            if (orderDiscordUrl && doc?.discord?.alerts?.orderSummary !== false) {
                sendDiscordAlert(orderDiscordUrl, orderSummaryEmbed(summary));
            }
            // Single admin-global Telegram bot token; per-user stores only the chat id.
            if (doc?.telegram?.chatId && doc?.telegram?.alerts?.orderSummary !== false) {
                sendTelegramMessage(tgBot.getBotToken(), doc.telegram.chatId, orderSummaryText(summary));
            }
        } catch (_) {}
    } catch (e) { res.status(500).json({ ok: false, error: 'Could not verify the order receipt.' }); }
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
        const { symbol, targetPrice, direction, currentPriceWhenSet } = req.body || {};
        if (!symbol || !targetPrice || !direction) return res.status(400).json({ error: 'Missing fields' });
        // Clean + validate instead of trusting the client: the scanner poller
        // compares live prices against targetPrice, so junk symbols, negative
        // or non-numeric prices and unknown directions are rejected up front.
        const rawSymbol = String(symbol).trim().toUpperCase().replace(/\//g, '_');
        let cleanSymbol = rawSymbol.slice(0, 24);
        if (!/^[A-Z0-9_]{2,24}$/.test(cleanSymbol) || !/[A-Z]/.test(cleanSymbol)) return res.status(400).json({ error: 'Enter a valid symbol such as BTCUSDT or EUR_USD.' });
        // Bare crypto tickers ("BTC") default to the Binance USDT pair ("BTCUSDT").
        if (!cleanSymbol.includes('_') && !/(USDT|USDC|BUSD|FDUSD)$/.test(cleanSymbol) && /^[A-Z0-9]{2,10}$/.test(cleanSymbol)) cleanSymbol += 'USDT';
        const price = Number(targetPrice);
        if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Enter a valid target price above zero.' });
        const dir = String(direction).toLowerCase();
        if (!['above', 'below'].includes(dir)) return res.status(400).json({ error: 'Direction must be above or below.' });
        const count = await PriceAlert.countDocuments({ userId: req.appUserId, triggered: false });
        if (count >= 10) return res.status(400).json({ error: 'Max 10 active alerts allowed' });
        const ref = Number(currentPriceWhenSet);
        const existing = await PriceAlert.findOne({ userId: req.appUserId, symbol: cleanSymbol, targetPrice: price, direction: dir, triggered: false }).lean();
        if (existing) return res.json({ ok: true, alert: existing, duplicate: true });
        const alert = await PriceAlert.create({ userId: req.appUserId, symbol: cleanSymbol, targetPrice: price, direction: dir, currentPriceWhenSet: Number.isFinite(ref) && ref > 0 ? ref : 0 });
        res.json({ ok: true, alert });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Move an existing alert (dragged on the chart): same validation as create,
// scoped to the owner and to still-active alerts only.
app.patch('/api/alerts/price/:id', requireActiveAuth, async (req, res) => {
    try {
        if (!/^[a-f0-9]{24}$/i.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Alert not found.' });
        const price = Number(req.body?.targetPrice);
        if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Enter a valid target price above zero.' });
        const dir = String(req.body?.direction || '').toLowerCase();
        if (!['above', 'below'].includes(dir)) return res.status(400).json({ error: 'Direction must be above or below.' });
        const ref = Number(req.body?.currentPriceWhenSet);
        const current = await PriceAlert.findOne({ _id: req.params.id, userId: req.appUserId, triggered: false }).lean();
        if (!current) return res.status(404).json({ error: 'Alert not found.' });
        const duplicate = await PriceAlert.findOne({
            _id: { $ne: req.params.id }, userId: req.appUserId, symbol: current.symbol,
            targetPrice: price, direction: dir, triggered: false,
        }).lean();
        if (duplicate) return res.status(400).json({ error: 'An alert already exists at that price.' });
        const alert = await PriceAlert.findOneAndUpdate(
            { _id: req.params.id, userId: req.appUserId, triggered: false },
            { $set: { targetPrice: price, direction: dir, currentPriceWhenSet: Number.isFinite(ref) && ref > 0 ? ref : current.currentPriceWhenSet } },
            { new: true },
        ).lean();
        if (!alert) return res.status(404).json({ error: 'Alert not found.' });
        res.json({ ok: true, alert });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/alerts/price/:id', requireActiveAuth, async (req, res) => {
    try {
        if (!/^[a-f0-9]{24}$/i.test(String(req.params.id || ''))) return res.status(404).json({ error: 'Alert not found.' });
        const result = await PriceAlert.deleteOne({ _id: req.params.id, userId: req.appUserId });
        if (!result.deletedCount) return res.status(404).json({ error: 'Alert not found.' });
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
        let kimiStored = ai.kimiApiKey || '';
        if (!secretBox.open(kimiStored, credentials.aadFor(req.appUserId, 'settings', 'ai.kimiApiKey'))) {
            const legacy = await KimiSettings.findOne({ userId: req.appUserId }).lean();
            if (legacy?.apiKey) kimiStored = legacy.apiKey;
        }
        // SYS-01: only masked keys + has* flags leave the server, never the raw key.
        res.json({
            provider: ai.provider === 'gemini' ? 'glm' : (ai.provider || 'glm'),
            kimiApiKey: secretBox.mask(kimiStored, credentials.aadFor(req.appUserId, 'settings', 'ai.kimiApiKey')) || secretBox.mask(kimiStored, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey')), glmApiKey: secretBox.mask(ai.glmApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.glmApiKey')), claudeApiKey: secretBox.mask(ai.claudeApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.claudeApiKey')),
            hasKimiKey: Boolean(secretBox.open(kimiStored, credentials.aadFor(req.appUserId, 'settings', 'ai.kimiApiKey')) || secretBox.open(kimiStored, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey'))), hasGlmKey: Boolean(secretBox.open(ai.glmApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.glmApiKey'))), hasClaudeKey: Boolean(secretBox.open(ai.claudeApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.claudeApiKey'))),
        });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/ai/settings', requireActiveAuth, async (req, res) => {
    try {
        const { provider, kimiApiKey, glmApiKey, claudeApiKey } = req.body || {};
        const current = await Settings.findOne({ userId: req.appUserId }).lean() || {};
        const cur = current.ai || {};
        let currentKimi = cur.kimiApiKey || '';
        if (!secretBox.open(currentKimi, credentials.aadFor(req.appUserId, 'settings', 'ai.kimiApiKey'))) {
            const legacy = await KimiSettings.findOne({ userId: req.appUserId }).lean();
            // Decrypt under the legacy context; sealFieldUpdate re-seals the
            // plaintext under the settings context (SYS-09 AAD migration).
            if (legacy?.apiKey) currentKimi = secretBox.open(legacy.apiKey, credentials.aadFor(req.appUserId, 'kimi-settings', 'apiKey')) || legacy.apiKey;
        }
        // Blank or masked values keep the stored key; new values are encrypted before saving.
        const ai = {
            provider: provider || cur.provider || 'glm',
            kimiApiKey: secretBox.sealFieldUpdate(kimiApiKey, currentKimi, credentials.aadFor(req.appUserId, 'settings', 'ai.kimiApiKey')),
            glmApiKey: secretBox.sealFieldUpdate(glmApiKey, cur.glmApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.glmApiKey')),
            claudeApiKey: secretBox.sealFieldUpdate(claudeApiKey, cur.claudeApiKey, credentials.aadFor(req.appUserId, 'settings', 'ai.claudeApiKey')),
        };
        await upsert(Settings, { ai }, req.appUserId);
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
};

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
        // Strategy/indicator JSON with several IF / ELSE IF branches needs
        // more room than a short chat answer; 1600 tokens truncated complex
        // proposals into unparseable JSON, so give the managed model headroom.
        maxTokens: Math.max(512, Number(process.env.GEMINI_MAX_TOKENS) || 3200),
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
        maxTokens: Math.max(512, Number(process.env.GROQ_MAX_TOKENS) || 3000),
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
        hasKey: doc.isManaged ? !!doc.hasKey : Boolean(secretBox.open(doc.apiKey || '', credentials.aadFor(doc.userId, 'ai-provider', 'apiKey'))),
        apiKeyMasked: doc.isManaged ? (doc.hasKey ? 'server-managed' : '') : secretBox.mask(doc.apiKey, credentials.aadFor(doc.userId, 'ai-provider', 'apiKey')),
        lastTestOk: doc.lastTestOk,
        lastTestMessage: doc.lastTestMessage,
        lastTestedAt: doc.lastTestedAt,
        updatedAt: doc.updatedAt,
    };
}

// Free Copilot allowance: chats answered by the server-managed pool are capped
// per user per UTC day (override with COPILOT_FREE_DAILY_LIMIT). Chats on a
// user-connected AI provider are unlimited and not counted.
const COPILOT_FREE_DAILY_LIMIT = Math.max(1, Number(process.env.COPILOT_FREE_DAILY_LIMIT) || 20);
function copilotDayKey(date = new Date()) { return date.toISOString().slice(0, 10); }
function copilotQuota(day, used) {
    const limit = COPILOT_FREE_DAILY_LIMIT;
    const count = Math.max(0, Number(used) || 0);
    return {
        day,
        limit,
        used: count,
        remaining: Math.max(0, limit - count),
        resetsAt: new Date(Date.parse(`${day}T00:00:00.000Z`) + 86400000).toISOString(),
    };
}
async function copilotUsageFor(userId) {
    const day = copilotDayKey();
    let doc = null;
    try { doc = await CopilotUsage.findOne({ userId, day }).lean(); } catch (_) { /* db hiccup */ }
    return copilotQuota(day, doc?.count || 0);
}
async function consumeCopilotUsage(userId) {
    const day = copilotDayKey();
    try {
        const doc = await CopilotUsage.findOneAndUpdate(
            { userId, day },
            { $inc: { count: 1 } },
            { upsert: true, new: true, setDefaultsOnInsert: true },
        ).lean();
        return copilotQuota(day, doc?.count || 0);
    } catch (_) {
        return copilotUsageFor(userId);
    }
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
        const copilot = await copilotUsageFor(req.session.userId || req.appUserId);
        res.json({ ok: true, providers, copilot });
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
        // Blank or masked apiKey on an update keeps the stored key; a new key is encrypted at rest [SYS-01].
        const incomingKey = req.body.apiKey;
        if (incomingKey === null || req.body.clearKey === true) payload.apiKey = '';
        else if (typeof incomingKey === 'string' && incomingKey.trim() && !secretBox.isMaskedValue(incomingKey)) payload.apiKey = secretBox.seal(incomingKey.trim(), credentials.aadFor(req.appUserId, 'ai-provider', 'apiKey'));

        if (_id === FREE_PROVIDER_ID) {
            return res.status(400).json({ ok: false, error: 'The free provider is managed by the server.' });
        }

        let doc;
        if (_id) {
            doc = await AiProvider.findOne({ _id, userId: req.appUserId });
            if (!doc) return res.status(404).json({ ok: false, error: 'Provider not found' });
            // AI-04: changing origin while keeping the stored key would send
            // that secret to a new host on the next call. Require explicit
            // key entry (or clearKey) when the origin changes.
            if (payload.apiKey === undefined && doc.apiKey
                && aiOriginOf(payload.baseUrl) !== aiOriginOf(doc.baseUrl)) {
                return res.status(400).json({
                    ok: false,
                    error: 'Base URL origin changed — re-enter the API key for the new provider (or clear the stored key). The stored key is only sent to its configured origin.',
                });
            }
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
            const resolved = resolveProviderConfig(doc, { baseUrl, model, apiStyle, apiKey });
            if (resolved.error) return res.json({ ok: false, error: resolved.error });
            cfg = resolved.cfg;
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
            const resolved = resolveProviderConfig(doc, { baseUrl, apiKey, apiStyle });
            if (resolved.error) return res.json({ ok: false, error: resolved.error });
            cfg = {
                baseUrl: resolved.cfg.baseUrl,
                apiKey: resolved.cfg.apiKey,
                apiStyle: resolved.cfg.apiStyle,
                userId: doc.userId,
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
        // The server-managed (free) pool has a daily per-user allowance; a
        // user-connected provider is unlimited and leaves the counter alone.
        const isFreeChat = Boolean(managedPool) || Boolean(provider.isManaged);
        const copilotUser = req.session.userId || req.appUserId;
        if (isFreeChat) {
            const before = await copilotUsageFor(copilotUser);
            if (before.remaining <= 0) {
                return res.status(429).json({
                    ok: false,
                    limitReached: true,
                    error: `Daily free Copilot limit reached (${before.used}/${before.limit}). It resets at midnight UTC — or connect your own AI provider in Settings → Integrations for unlimited chats.`,
                    copilot: before,
                });
            }
        }
        // Forex mode builds live context from OANDA instead of Binance/USDT
        // symbols. The crypto path below is unchanged.
        let oandaStore = null;
        let activeMode = 'crypto';
        try {
            const sDoc = await Settings.findOne({ userId: req.session.userId }).lean();
            activeMode = sDoc?.activeMode === 'forex' ? 'forex' : 'crypto';
            if (activeMode === 'forex') oandaStore = await getOandaStore(req.session.userId);
        } catch (_) { /* default crypto context */ }
        const marketContext = await buildMarketContext(messages, { assetClass: activeMode, oandaStore });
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
        const copilotAfter = isFreeChat ? await consumeCopilotUsage(copilotUser) : await copilotUsageFor(copilotUser);
        res.json({
            ok: true,
            reply: out.text,
            usage: out.usage,
            model: out.model,
            copilot: copilotAfter,
            provider: { label: usedProvider.label, model: out.model || usedProvider.model, managed: !!usedProvider.isManaged },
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
    // SYS-28: refuse weak/missing bootstrap values with a clear error; never log the
    // admin credentials or email. Seeded admins must rotate the password at first sign-in.
    let seed;
    try {
        seed = passwordPolicy.evaluateAdminSeed(process.env);
    } catch (e) {
        console.error(`[admin-seed] Refusing to create admin account: ${e.message}`);
        return;
    }
    if (!seed) {
        console.log('No ADMIN_EMAIL/ADMIN_PASSWORD set - skipping admin creation.');
        return;
    }
    const hash = await bcrypt.hash(seed.password, 10);
    await User.create({ firstName: 'Admin', lastName: '', email: seed.email, password: hash, role: 'admin', licenseStatus: 'active', mustChangePassword: true });
    console.log('Admin account seeded from environment. Password change is required at first sign-in; remove ADMIN_EMAIL and ADMIN_PASSWORD after seeding.');
}

// Price alert checker — runs every 30 seconds
async function checkPriceAlerts() {
    try {
        const alerts = await PriceAlert.find({ triggered: false }).lean();
        if (!alerts.length) return;
        // One bulk ticker request covers every symbol regardless of how many
        // users have alerts; fall back to per-symbol only if the bulk call fails.
        const symbols = [...new Set(alerts.map(a => a.symbol))];
        const prices = {};
        try {
            const r = await fetch('https://fapi.binance.com/fapi/v1/ticker/price', { signal: AbortSignal.timeout(8000) });
            const j = await r.json();
            if (Array.isArray(j)) {
                for (const row of j) {
                    const px = Number(row?.price);
                    if (row?.symbol && Number.isFinite(px) && px > 0) prices[row.symbol] = px;
                }
            }
        } catch (_) { /* fallback below */ }
        if (!Object.keys(prices).length) {
            await Promise.all(symbols.map(async sym => {
                try {
                    const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`, { signal: AbortSignal.timeout(8000) });
                    const j = await r.json();
                    if (j.price) prices[sym] = parseFloat(j.price);
                } catch (_) {}
            }));
        }
        // Spot fallback: coins that are not on Binance USDT-M futures (or when the
        // futures feed is unavailable) still resolve through the spot ticker.
        const missingCryptoSymbols = symbols.filter((sym) => !String(sym).includes('_') && !(Number(prices[sym]) > 0));
        if (missingCryptoSymbols.length) {
            await Promise.all(missingCryptoSymbols.slice(0, 20).map(async (sym) => {
                try {
                    const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(sym)}`, { signal: AbortSignal.timeout(6000) });
                    if (!r.ok) return;
                    const j = await r.json();
                    const px = Number(j?.price);
                    if (j?.symbol === sym && Number.isFinite(px) && px > 0) prices[sym] = px;
                } catch (_) {}
            }));
        }
        // Forex alerts (symbols such as EUR_USD) use the free forex data feed,
        // so they work whether or not an OANDA trading account is connected.
        const fxAlerts = alerts.filter((a) => String(a.symbol || '').includes('_'));
        if (fxAlerts.length) {
            try {
                const fxSymbols = [...new Set(fxAlerts.map((a) => instruments.normalizeForexSymbol(a.symbol)).filter(Boolean))];
                const rows = await forexData.getTickers(fxSymbols);
                for (const row of rows) if (row.price > 0) prices[row.symbol] = row.price;
            } catch (_) { /* skip FX alerts for this cycle */ }
        }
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
            // In-app notification (respects the user's price_alert preference)
            notifications.notifyPriceAlert(alert, currentPrice).catch(() => {});
            // Send Discord notification
            try {
                const settings = await Settings.findOne({ userId: alert.userId }).lean();
                const alertDiscordUrl = secretBox.open(settings?.discord?.webhookUrl || '', credentials.aadFor(alert.userId, 'settings', 'discord.webhookUrl'));
                if (alertDiscordUrl && settings?.discord?.alerts?.priceAlert !== false) {
                    sendDiscordAlert(alertDiscordUrl, priceAlertEmbed({ symbol: alert.symbol, targetPrice: alert.targetPrice, currentPrice, direction: alert.direction }));
                }
                if (settings?.telegram?.chatId && settings?.telegram?.alerts?.priceAlert !== false) {
                    sendTelegramMessage(tgBot.getBotToken(), settings.telegram.chatId, priceAlertText({ symbol: alert.symbol, targetPrice: alert.targetPrice, currentPrice, direction: alert.direction }));
                }
            } catch(_) {}
        }
    } catch(e) { console.error('[PriceAlerts] checker error:', e.message); }
}

connectDB()
    .then(async () => {
        await ensureSessionIndexes();
        // SYS-01/SYS-33: hash legacy plaintext licence keys and affiliate dashboard
        // tokens (idempotent), then build the indexes that go with the new fields.
        try {
            const migratedSecrets = await secretMigration.migrateHashedSecrets();
            const lic = migratedSecrets.licenses || {};
            const aff = migratedSecrets.affiliates || {};
            if (lic.migrated || lic.usersMigrated || aff.migrated) {
                console.log(`[secrets] hashed ${lic.migrated || 0} licence key(s), ${lic.usersMigrated || 0} user licence copy(ies), ${aff.migrated || 0} affiliate token(s)`);
            }
            await Promise.all([
                allModels.License.createIndexes().catch((e) => console.warn('[secrets] license index:', e.message)),
                allModels.Affiliate.createIndexes().catch((e) => console.warn('[secrets] affiliate index:', e.message)),
            ]);
        } catch (e) { console.warn('[secrets] hashing migration skipped:', e.message); }
        // GRID-29: backfill the unique active-grid slot on existing grid bots, drop
        // stale duplicates deterministically, then build the unique partial index.
        try {
            const gridSlot = require('./utils/gridSlot');
            const migrated = await gridSlot.migrateActiveGridSlots();
            if (migrated.deactivated) console.warn(`[grid] deactivated ${migrated.deactivated} duplicate active grid bot(s) at startup`);
            await allModels.GridBot.createIndexes().catch((e) => console.warn('[grid] active-slot index:', e.message));
        } catch (e) { console.warn('[grid] active-slot migration skipped:', e.message); }
        // Drop stale singleton_1 index from AppSettings (leftover from old schema)
        try { await AppSettings.collection.dropIndex('singleton_1'); } catch (_) {}
        // Seed the instrument registry (crypto universe from the frontend lists,
        // plus provisional OANDA forex instruments) without overwriting synced specs.
        try { await instruments.ensureInstrumentSeeds(); } catch (e) { console.warn('[instruments] seed skipped:', e.message); }
        await createAdminIfNeeded();
        try { await chatService.ensureSeed(); } catch (e) { console.warn('[chat] seed skipped:', e.message); }
        // Affiliate ledger upkeep: auto-approve commissions past the refund window
        // and expire stale pending attributions. Runs hourly + once at boot.
        const runAffiliateMaintenance = () => affiliates.runMaintenance().catch((e) => console.warn('[affiliates] maintenance failed:', e.message));
        runAffiliateMaintenance();
        setInterval(runAffiliateMaintenance, 60 * 60 * 1000).unref?.();
        // All features are currently available to every account, so make sure
        // previously registered normal users are not left stuck on the old
        // inactive-license screen.
        await User.updateMany(
            { role: 'user', licenseStatus: 'inactive' },
            { $set: { licenseStatus: 'active' } }
        );
        // Binance Demo Trading (testnet) and OANDA Practice were removed in
        // favour of Scanr's own per-user demo account. Old environment keys do
        // not work against live APIs; disconnect them so the user reconnects a
        // live key instead of hitting confusing auth errors.
        await BinanceStore.updateMany(
            { testnet: { $ne: false } },
            { $set: { testnet: false, connected: false, lastTestOk: false, lastTestMessage: 'Binance Demo Trading was removed. Add a live Binance API key, or use the Scanr demo account.' } },
        ).catch(() => {});
        await OandaStore.updateMany(
            { practice: { $ne: false } },
            { $set: { practice: false, connected: false, lastTestOk: false, lastTestMessage: 'OANDA Practice was removed. Connect a live OANDA account, or use the Scanr demo account.' } },
        ).catch(() => {});
        tgBot.startTelegramPolling();
        httpServer.listen(PORT, () => {
            console.log(`RSI + MACD Scanner running at http://localhost:${PORT}`);
            // Economic Calendar data jobs: macro feed (30m), DefiLlama unlocks (8h) + RSS news (10m).
            if (process.env.DISABLE_CALENDAR_JOBS !== '1') {
                macroSync.startMacroScheduler();
                unlockSync.startUnlockScheduler();
                newsSync.startNewsScheduler();
            }
            // Warm the shared calendar payload so the first page load is instant.
            calendarRoutes.warmEventsCache().catch(() => {});
            // Warm the shared screener caches so the first Scanner visit
            // after a restart already has rows + indicators.
            if (process.env.DISABLE_SCREENER_WARMUP !== '1') {
                require('./utils/screenerService').warmScreenerCache();
            }
        });
        // Trading jobs are heavy and can resume old bots on boot. Small hosts
        // can disable them with DISABLE_TRADING_JOBS=1 while keeping the rest
        // of the app (scanner, terminal, backtesting, strategy builder) live.
        if (process.env.DISABLE_TRADING_JOBS !== '1') {
            // Legacy Bybit Autopilot and the AI day agent are retired: their exchange
            // APIs and UIs no longer exist. Never resume them on boot — clear any stale
            // running flag left in the database so a restart can never revive them.
            try {
                const [apRetired, agentRetired] = await Promise.all([
                    AutopilotState.updateMany({ running: true }, { $set: { running: false } }),
                    AgentState.updateMany({ running: true }, { $set: { running: false, status: 'stopped' } }),
                ]);
                const retired = (apRetired.modifiedCount || 0) + (agentRetired.modifiedCount || 0);
                if (retired > 0) console.log(`[legacy-bots] Retired ${retired} stale Bybit Autopilot / day-agent session(s); they will not trade.`);
            } catch (e) {
                console.error('[legacy-bots] Could not clear retired session state:', e.message);
            }
            await strategyBot.resumeActiveBots();
            // Dedicated DCA & Grid bot engines (fill-event driven, own 5s polling loop).
            await dcaBot.resumeActiveBots();
            await gridBot.resumeActiveBots();
            // Smart Orders: one-shot trade plans tick against live demo prices.
            smartOrders.startEngine(5000);
            // Scanr demo accounts: check open positions / pending limit orders
            // against live prices even when no Terminal tab is open.
            demoBroker.startEngine(12000);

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
        // TERM-01: background top-up of SL/TP for fills of resting limit entries
        // (the workspace may be closed while a limit order fills on Binance).
        const sweepLimitProtection = async () => {
            if (sweepLimitProtection.busy) return;
            sweepLimitProtection.busy = true;
            try {
                const userIds = await allModels.PendingProtection.distinct('userId', { status: 'open' });
                for (const userId of userIds) {
                    try {
                        const store = await getBinanceTerminalStore(userId);
                        await limitProtection.reconcilePendingProtections(userId, store, binanceTerminalOpsCtx(store), { throttleMs: 2500 });
                    } catch (_) { /* user has no usable Binance account / transient */ }
                }
            } catch (_) { /* DB hiccup — next sweep retries */ } finally {
                sweepLimitProtection.busy = false;
            }
        };
        setInterval(sweepLimitProtection, 6000).unref?.();
        // TERM-51: cancel sibling/orphan reduce-only protection whose position
        // leg is gone (e.g. TP filled, SL left live for a reopened position).
        const orphanSweepAt = new Map();
        const sweepOrphanProtection = async () => {
            try {
                const userIds = await BinanceStore.distinct('userId', {});
                for (const userId of userIds) {
                    if (Date.now() - (orphanSweepAt.get(String(userId)) || 0) < 55000) continue;
                    orphanSweepAt.set(String(userId), Date.now());
                    try {
                        const store = await getBinanceTerminalStore(userId);
                        const r = await terminalOps.sweepOrphanProtection(binanceTerminalOpsCtx(store));
                        if (r.cancelled.length) console.log(`[orphan-protection] user ${userId}: cancelled ${r.cancelled.join(', ')}`);
                    } catch (_) { /* no usable Binance account / transient */ }
                }
            } catch (_) { /* DB hiccup — next sweep retries */ }
        };
        setInterval(sweepOrphanProtection, 60000).unref?.();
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
