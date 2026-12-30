'use strict';

// Public P&L share cards: "Share on social media" from the terminal creates a
// snapshot here (sanitized trade + caption + the browser-rendered 1200x900
// PNG), then social apps open a composer pointing at /s/:id. That page ships
// Open Graph / Twitter-card meta tags so X, Facebook, LinkedIn, WhatsApp,
// Telegram and Reddit unfurl the card image and caption.

const express = require('express');
const crypto = require('crypto');
const { TradeShare } = require('./models');
const { sanitizeTradeCard } = require('./chat');
const { createRateLimiter } = require('./utils/security');

const publicRouter = express.Router(); // mounted at /s (no login)
const router = express.Router();       // mounted at /api/share (signed in)

const MAX_IMAGE_BYTES = 1.6 * 1024 * 1024;
const MAX_CAPTION = 1000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

const shareLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    max: 40,
    message: 'Too many share links created. Try again in a few minutes.',
});

function uid(req) {
    return String(req.appUserId || req.user?.id || req.session?.userId || '');
}

// ── formatting helpers (kept in step with frontend/src/utils/tradeShare.js) ──

const num = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
};
function fmtNum2(n) {
    return num(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtSignedMoney(v, currency = 'USDT') {
    const n = num(v);
    return `${n >= 0 ? '+' : '-'}${fmtNum2(Math.abs(n))} ${currency}`;
}
function fmtPct(v) {
    const n = Math.max(-9999, Math.min(9999, num(v)));
    return `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}%`;
}
function fmtPrice(v) {
    const n = num(v);
    if (n <= 0) return '—';
    const abs = Math.abs(n);
    const maxDec = abs >= 1000 ? 2 : abs >= 100 ? 3 : abs >= 1 ? 4 : abs >= 0.01 ? 5 : 7;
    return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(2, maxDec), maximumFractionDigits: maxDec });
}
function fmtDuration(seconds) {
    const s = Math.round(num(seconds));
    if (s <= 0) return '—';
    if (s < 60) return '<1m';
    const mins = Math.floor(s / 60);
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const remM = mins % 60;
    if (hours < 24) return remM ? `${hours}h ${remM}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return remH && days < 7 ? `${days}d ${remH}h` : `${days} day${days === 1 ? '' : 's'}`;
}
function heldSeconds(trade, now = Date.now()) {
    const start = trade?.openedAt ? new Date(trade.openedAt).getTime() : NaN;
    if (!Number.isFinite(start)) {
        const sec = num(trade?.durationSec);
        return sec > 0 ? sec : 0;
    }
    const end = trade?.status === 'open' ? now : new Date(trade?.closedAt || '').getTime();
    const sec = ((Number.isFinite(end) ? end : now) - start) / 1000;
    return sec > 0 ? sec : 0;
}
const sideLabel = (side) => (/short|sell/i.test(String(side || '')) ? 'Short' : 'Long');

function defaultCaption(trade) {
    const up = num(trade.pnl) >= 0;
    const open = trade.status === 'open';
    const sym = trade.displaySymbol || trade.symbol;
    const state = open ? (up ? 'running in profit' : 'running in loss') : (up ? 'closed in profit' : 'closed in loss');
    const exitLabel = open ? 'Mark' : 'Exit';
    return [
        `${up ? '✅' : '🔻'} ${trade.market} · ${sym} ${sideLabel(trade.side)} ${state} ${fmtPct(trade.pnlPct)}`,
        `${open ? 'Unrealized' : 'Net'} P&L: ${fmtSignedMoney(trade.pnl, trade.currency)} · Entry ${fmtPrice(trade.entryPrice)} · ${exitLabel} ${fmtPrice(open ? trade.markPrice : trade.exitPrice)}`,
        `Held ${fmtDuration(heldSeconds(trade))}${trade.leverage > 1 ? ` · ${trade.leverage}x` : ''} · Shared from Scanr`,
        '#trading #crypto #scanr',
    ].join('\n');
}

function cleanCaption(raw) {
    return String(raw ?? '')
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim()
        .slice(0, MAX_CAPTION);
}

function parsePngDataUrl(raw) {
    if (typeof raw !== 'string') return { error: 'Share image is required.' };
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(raw.trim());
    if (!m) return { error: 'Share image must be a PNG data URL.' };
    const b64 = m[1].replace(/\s+/g, '');
    if (b64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) return { error: 'Share image is too large.' };
    let buffer;
    try { buffer = Buffer.from(b64, 'base64'); } catch { return { error: 'Share image could not be read.' }; }
    if (buffer.length > MAX_IMAGE_BYTES) return { error: 'Share image is too large.' };
    if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_MAGIC)) return { error: 'Share image is not a valid PNG.' };
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width !== 1200 || height !== 900) return { error: 'Share image must be 1200×900.' };
    return { buffer, width, height };
}

function requestOrigin(req) {
    const protoRaw = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    const proto = protoRaw === 'http' ? 'http' : 'https';
    let host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (!/^[a-z0-9.\-:[\]]+$/i.test(host)) host = 'localhost:3000';
    return `${proto}://${host}`;
}

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function jsonForScript(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function socialLinks(origin, id, caption) {
    const url = `${origin}/s/${id}`;
    const text = encodeURIComponent(caption);
    const shareUrl = encodeURIComponent(url);
    const title = encodeURIComponent(String(caption.split('\n')[0] || 'My trade on Scanr').slice(0, 110));
    return {
        x: `https://twitter.com/intent/tweet?text=${text}&url=${shareUrl}`,
        facebook: `https://www.facebook.com/sharer/sharer.php?u=${shareUrl}`,
        linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${shareUrl}`,
        whatsapp: `https://wa.me/?text=${encodeURIComponent(`${caption}\n${url}`)}`,
        telegram: `https://t.me/share/url?url=${shareUrl}&text=${text}`,
        reddit: `https://www.reddit.com/submit?url=${shareUrl}&title=${title}`,
    };
}

// ── HTML pages ───────────────────────────────────────────────────────────────

const PAGE_CSS = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;background:#08080b;color:#f4f4f5;font-family:'Inter',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;
background-image:radial-gradient(900px 480px at 85% -10%,rgba(88,101,242,.22),transparent 65%),radial-gradient(700px 420px at 0% 0%,rgba(61,220,151,.10),transparent 60%);background-repeat:no-repeat}
a{color:inherit}
.page{width:min(860px,100%);margin:0 auto;padding:26px 18px 40px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
.brand{display:inline-flex;align-items:center;gap:10px;text-decoration:none;font-weight:800;font-size:20px;letter-spacing:-.01em}
.mark{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;font-size:17px;color:#fff;background:linear-gradient(135deg,#5865f2,#3b82f6)}
.badge{font-size:12px;font-weight:600;color:#a2a2aa;border:1px solid #2b2b31;border-radius:999px;padding:6px 11px;background:rgba(24,24,27,.7)}
.card{background:linear-gradient(180deg,#17171b,#111114);border:1px solid #27272e;border-radius:20px;padding:14px;box-shadow:0 30px 80px rgba(0,0,0,.45)}
.shot{display:block;width:100%;height:auto;aspect-ratio:4/3;border-radius:12px;border:1px solid #26262c;background:#0f0f12}
.panel{padding:16px 4px 2px}
.cap{white-space:pre-line;font-size:15px;line-height:1.55;color:#e4e4e7;background:#0f0f12;border:1px solid #24242a;border-radius:12px;padding:12px 14px;margin-bottom:12px;overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:42px;padding:0 18px;border-radius:10px;border:1px solid #33333b;background:#232329;color:#f4f4f5;font:600 14px inherit;text-decoration:none;cursor:pointer;transition:background .15s ease,border-color .15s ease}
.btn:hover{background:#2d2d35;border-color:#44444e}
.btn.primary{background:#5865f2;border-color:#5865f2;color:#fff}
.btn.primary:hover{background:#4752c4;border-color:#4752c4}
.copied{font-size:12.5px;color:#7ee2a8;min-height:1em}
.share{margin-top:18px;background:rgba(23,23,27,.72);border:1px solid #27272e;border-radius:16px;padding:16px}
.share h2{margin:0 0 11px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#a2a2aa;font-weight:700}
.socials{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.soc{display:flex;align-items:center;justify-content:center;height:40px;padding:0 10px;border-radius:9px;border:1px solid #2f2f37;background:#1c1c21;color:#e4e4e7;text-decoration:none;font-size:13px;font-weight:600;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.soc:hover{background:#27272e;border-color:#3d3d47}
footer{margin-top:22px;text-align:center;font-size:12px;line-height:1.6;color:#7c7c86}
@media (max-width:560px){.page{padding:18px 12px 30px}.card{padding:10px;border-radius:16px}.panel{padding:12px 2px 0}.socials{grid-template-columns:repeat(2,minmax(0,1fr))}.btn{flex:1 1 auto}}
`;

function sharePageHtml({ origin, id, trade, caption, createdAt }) {
    const pageUrl = `${origin}/s/${id}`;
    const imageUrl = `${origin}/s/${id}/image.png`;
    const up = num(trade.pnl) >= 0;
    const open = trade.status === 'open';
    const sym = trade.displaySymbol || trade.symbol;
    const state = open ? (up ? 'running in profit' : 'running in loss') : (up ? 'closed in profit' : 'closed in loss');
    const headline = `${up ? '✅' : '🔻'} ${sym} ${sideLabel(trade.side)} ${state} ${fmtPct(trade.pnlPct)}`;
    const title = `${headline} · Scanr`;
    const description = caption.replace(/\s+/g, ' ').trim().slice(0, 240);
    const links = socialLinks(origin, id, caption);
    const published = new Date(createdAt || Date.now()).toISOString();
    const accent = up ? '#3ddc97' : '#ff7a8a';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(pageUrl)}">
<meta name="robots" content="index,follow">
<meta name="theme-color" content="#08080b">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Scanr">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(pageUrl)}">
<meta property="og:image" content="${esc(imageUrl)}">
<meta property="og:image:secure_url" content="${esc(imageUrl)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="900">
<meta property="og:image:alt" content="${esc(headline)}">
<meta property="article:published_time" content="${esc(published)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(imageUrl)}">
<meta name="twitter:image:alt" content="${esc(headline)}">
<style>${PAGE_CSS}</style>
</head>
<body>
<div class="page">
  <header class="top">
    <a class="brand" href="/"><span class="mark" aria-hidden="true">S</span><span>Scanr</span></a>
    <span class="badge">Shared P&amp;L card</span>
  </header>
  <main class="card">
    <img class="shot" src="/s/${esc(id)}/image.png" width="1200" height="900" alt="${esc(headline)}">
    <div class="panel">
      <div class="cap" id="caption">${esc(caption)}</div>
      <div class="row">
        <button type="button" class="btn" id="copyBtn">Copy caption</button>
        <a class="btn primary" href="/">Trade on Scanr</a>
        <span class="copied" id="copied" role="status" aria-live="polite"></span>
      </div>
    </div>
  </main>
  <section class="share" aria-label="Share this trade">
    <h2>Share this trade</h2>
    <div class="socials">
      <a class="soc" data-social="x" href="${esc(links.x)}" target="_blank" rel="noopener noreferrer">Share on X</a>
      <a class="soc" data-social="facebook" href="${esc(links.facebook)}" target="_blank" rel="noopener noreferrer">Facebook</a>
      <a class="soc" data-social="linkedin" href="${esc(links.linkedin)}" target="_blank" rel="noopener noreferrer">LinkedIn</a>
      <a class="soc" data-social="whatsapp" href="${esc(links.whatsapp)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>
      <a class="soc" data-social="telegram" href="${esc(links.telegram)}" target="_blank" rel="noopener noreferrer">Telegram</a>
      <a class="soc" data-social="reddit" href="${esc(links.reddit)}" target="_blank" rel="noopener noreferrer">Reddit</a>
    </div>
  </section>
  <footer>Scanr — scanner, strategy builder, backtesting, journal &amp; terminal in one trading workspace.<br><span style="color:${accent}">●</span> Shared from Scanr · ${esc(trade.market)}</footer>
</div>
<script>
(function () {
  var caption = ${jsonForScript(caption)};
  var btn = document.getElementById('copyBtn');
  var note = document.getElementById('copied');
  function flash(text) { note.textContent = text; setTimeout(function () { note.textContent = ''; }, 2400); }
  btn.addEventListener('click', async function () {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(caption); }
      else {
        var ta = document.createElement('textarea'); ta.value = caption; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      }
      flash('Caption copied');
    } catch (e) { flash('Select the caption and copy it.'); }
  });
})();
</script>
</body>
</html>`;
}

function notFoundHtml() {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Share link not found · Scanr</title><meta name="robots" content="noindex"><style>${PAGE_CSS}</style></head><body><div class="page"><header class="top"><a class="brand" href="/"><span class="mark">S</span><span>Scanr</span></a></header><main class="card" style="padding:34px 24px;text-align:center"><h1 style="margin:0 0 8px;font-size:24px">This share link is not available</h1><p style="margin:0 0 20px;color:#a2a2aa;font-size:14px">The card may have been removed, or the link is incomplete.</p><a class="btn primary" href="/">Go to Scanr</a></main></div></body></html>`;
}

// ── Public: share page + image (no login; social crawlers fetch these) ──────

publicRouter.get('/:id/image.png', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return res.status(404).type('text/plain').send('Not found');
        // Not .lean(): Mongoose casts the stored Binary to a Node Buffer on the document.
        const doc = await TradeShare.findById(id).select('image imageMime createdAt');
        if (!doc || !doc.image) return res.status(404).type('text/plain').send('Not found');
        const bytes = Buffer.isBuffer(doc.image) ? doc.image : Buffer.from(doc.image);
        res.setHeader('Content-Type', doc.imageMime || 'image/png');
        res.setHeader('Content-Length', String(bytes.length));
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Last-Modified', new Date(doc.createdAt || Date.now()).toUTCString());
        return res.status(200).end(bytes);
    } catch (e) {
        return res.status(500).type('text/plain').send('Could not load image');
    }
});

publicRouter.get('/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return res.status(404).type('html').send(notFoundHtml());
        const doc = await TradeShare.findById(id).select('trade caption createdAt').lean();
        if (!doc) return res.status(404).type('html').send(notFoundHtml());
        const origin = requestOrigin(req);
        const html = sharePageHtml({ origin, id, trade: doc.trade, caption: doc.caption || defaultCaption(doc.trade), createdAt: doc.createdAt });
        res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
        return res.type('html').send(html);
    } catch (e) {
        return res.status(500).type('html').send(notFoundHtml());
    }
});

// ── Signed-in: create a share link ───────────────────────────────────────────

router.post('/trade', shareLimiter((req) => uid(req) || req.ip), async (req, res) => {
    try {
        const owner = uid(req);
        if (!owner) return res.status(401).json({ ok: false, error: 'Sign in to share your trade.' });
        const trade = sanitizeTradeCard(req.body?.trade);
        if (!trade) return res.status(400).json({ ok: false, error: 'This trade P&L card could not be shared.' });
        const caption = cleanCaption(req.body?.caption) || defaultCaption(trade);
        const png = parsePngDataUrl(req.body?.image);
        if (png.error) return res.status(400).json({ ok: false, error: png.error });

        let id = '';
        for (let i = 0; i < 5; i += 1) {
            const candidate = crypto.randomBytes(9).toString('base64url');
            // eslint-disable-next-line no-await-in-loop
            if (!(await TradeShare.exists({ _id: candidate }))) { id = candidate; break; }
        }
        if (!id) return res.status(500).json({ ok: false, error: 'Could not create a share link. Try again.' });

        const doc = await TradeShare.create({
            _id: id,
            userId: owner,
            trade,
            caption,
            image: png.buffer,
            imageMime: 'image/png',
            imageSize: png.buffer.length,
            createdAt: new Date(),
        });
        const origin = requestOrigin(req);
        return res.status(201).json({
            ok: true,
            id,
            path: `/s/${id}`,
            imagePath: `/s/${id}/image.png`,
            url: `${origin}/s/${id}`,
            imageUrl: `${origin}/s/${id}/image.png`,
            createdAt: doc.createdAt,
        });
    } catch (e) {
        console.error('[share] create failed:', e.message);
        return res.status(500).json({ ok: false, error: 'Could not create a share link.' });
    }
});

// Revoke a share link (owner only) [CHART-21].
router.delete('/trade/:id', async (req, res) => {
    try {
        const owner = uid(req);
        if (!owner) return res.status(401).json({ ok: false, error: 'Sign in to manage share links.' });
        const id = String(req.params.id || '');
        if (!ID_RE.test(id)) return res.status(404).json({ ok: false, error: 'Share link not found.' });
        const deleted = await TradeShare.findOneAndDelete({ _id: id, userId: owner });
        if (!deleted) return res.status(404).json({ ok: false, error: 'Share link not found.' });
        return res.json({ ok: true, revoked: id });
    } catch { return res.status(500).json({ ok: false, error: 'Could not revoke share link.' }); }
});

module.exports = { publicRouter, router, defaultCaption, cleanCaption, parsePngDataUrl, _internal: { fmtPct, fmtPrice, fmtDuration, fmtSignedMoney, socialLinks, sharePageHtml } };
