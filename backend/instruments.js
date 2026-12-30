'use strict';

// Instrument registry + asset-class symbol helpers.
// Existing crypto flows still use their original Binance logic; this registry
// is additive: it seeds the universe and is the source of truth for forex
// instruments synced from OANDA.

const fs = require('fs');
const path = require('path');
const { Instrument } = require('./models');

// OANDA's trading week: Sunday 17:00 to Friday 17:00 America/New_York.
// FX_WEEK below is the summer (EDT) UTC rendering kept for stored-session
// compatibility; isMarketOpen() evaluates the NY wall clock so winter
// (EST, 22:00 UTC close) is correct too. [SCAN-17]
const FX_WEEK = {
    sun: [['21:00', '24:00']],
    mon: [['00:00', '24:00']],
    tue: [['00:00', '24:00']],
    wed: [['00:00', '24:00']],
    thu: [['00:00', '24:00']],
    fri: [['00:00', '21:00']],
};

function makeFxSeed(symbol, { pipDigits, precision, spreadPips, marginRate = 0.02, marketType = 'CURRENCY', contractSize = 100000 } = {}) {
    const [base, quote] = symbol.split('_');
    return {
        symbol,
        assetClass: 'forex',
        venue: 'oanda',
        displaySymbol: `${base}/${quote}`,
        base,
        quote,
        pipSize: Number((10 ** -pipDigits).toPrecision(8)),
        tickSize: Number((10 ** -precision).toPrecision(8)),
        lotStep: 1,
        minSize: 1,
        contractSize,
        maxLeverage: Math.max(1, Math.round(1 / marginRate)),
        marginRate,
        spreadPips,
        displayPrecision: precision,
        marketType,
        tradingSessions: FX_WEEK,
        source: 'seed',
        active: true,
    };
}

// Provisional OANDA-style specs for the FX universe. When a user connects an
// OANDA account these are overwritten with the account's real instrument
// metadata (pipLocation, displayPrecision, marginRate, min size, ...).
const FOREX_SEED = [
    makeFxSeed('EUR_USD', { pipDigits: 4, precision: 5, spreadPips: 1.0, marginRate: 0.02 }),
    makeFxSeed('GBP_USD', { pipDigits: 4, precision: 5, spreadPips: 1.3, marginRate: 0.02 }),
    makeFxSeed('AUD_USD', { pipDigits: 4, precision: 5, spreadPips: 1.2, marginRate: 0.02 }),
    makeFxSeed('NZD_USD', { pipDigits: 4, precision: 5, spreadPips: 1.8, marginRate: 0.02 }),
    makeFxSeed('USD_JPY', { pipDigits: 2, precision: 3, spreadPips: 1.2, marginRate: 0.02 }),
    makeFxSeed('USD_CHF', { pipDigits: 4, precision: 5, spreadPips: 1.5, marginRate: 0.02 }),
    makeFxSeed('USD_CAD', { pipDigits: 4, precision: 5, spreadPips: 1.5, marginRate: 0.02 }),
    makeFxSeed('EUR_GBP', { pipDigits: 4, precision: 5, spreadPips: 1.4, marginRate: 0.02 }),
    makeFxSeed('EUR_JPY', { pipDigits: 2, precision: 3, spreadPips: 1.5, marginRate: 0.02 }),
    makeFxSeed('GBP_JPY', { pipDigits: 2, precision: 3, spreadPips: 2.0, marginRate: 0.02 }),
    makeFxSeed('EUR_CHF', { pipDigits: 4, precision: 5, spreadPips: 1.6, marginRate: 0.02 }),
    makeFxSeed('EUR_AUD', { pipDigits: 4, precision: 5, spreadPips: 1.8, marginRate: 0.02 }),
    makeFxSeed('EUR_CAD', { pipDigits: 4, precision: 5, spreadPips: 1.9, marginRate: 0.02 }),
    makeFxSeed('EUR_NZD', { pipDigits: 4, precision: 5, spreadPips: 2.4, marginRate: 0.02 }),
    makeFxSeed('GBP_CHF', { pipDigits: 4, precision: 5, spreadPips: 2.0, marginRate: 0.02 }),
    makeFxSeed('GBP_AUD', { pipDigits: 4, precision: 5, spreadPips: 2.3, marginRate: 0.02 }),
    makeFxSeed('GBP_CAD', { pipDigits: 4, precision: 5, spreadPips: 2.4, marginRate: 0.02 }),
    makeFxSeed('GBP_NZD', { pipDigits: 4, precision: 5, spreadPips: 3.0, marginRate: 0.02 }),
    makeFxSeed('AUD_JPY', { pipDigits: 2, precision: 3, spreadPips: 1.6, marginRate: 0.02 }),
    makeFxSeed('CAD_JPY', { pipDigits: 2, precision: 3, spreadPips: 1.8, marginRate: 0.02 }),
    makeFxSeed('CHF_JPY', { pipDigits: 2, precision: 3, spreadPips: 2.0, marginRate: 0.02 }),
    makeFxSeed('NZD_JPY', { pipDigits: 2, precision: 3, spreadPips: 2.2, marginRate: 0.02 }),
    makeFxSeed('AUD_CAD', { pipDigits: 4, precision: 5, spreadPips: 1.9, marginRate: 0.02 }),
    makeFxSeed('AUD_CHF', { pipDigits: 4, precision: 5, spreadPips: 2.0, marginRate: 0.02 }),
    makeFxSeed('AUD_NZD', { pipDigits: 4, precision: 5, spreadPips: 1.8, marginRate: 0.02 }),
    makeFxSeed('CAD_CHF', { pipDigits: 4, precision: 5, spreadPips: 2.0, marginRate: 0.02 }),
    makeFxSeed('NZD_CAD', { pipDigits: 4, precision: 5, spreadPips: 2.2, marginRate: 0.02 }),
    makeFxSeed('NZD_CHF', { pipDigits: 4, precision: 5, spreadPips: 2.2, marginRate: 0.02 }),
    makeFxSeed('XAU_USD', { pipDigits: 1, precision: 2, spreadPips: 3.0, marginRate: 0.05, marketType: 'METAL', contractSize: 100 }),
    makeFxSeed('XAG_USD', { pipDigits: 3, precision: 3, spreadPips: 25, marginRate: 0.1, marketType: 'METAL', contractSize: 5000 }),
];

// Canonical crypto seed used when the frontend source tree is not deployed
// alongside the backend (production only ships backend/). Kept in sync with
// frontend/src/pages/settings/constants.js and utils/futuresUniverse.js.
const CRYPTO_SEED_SYMBOLS = [
    '1INCHUSDT', 'AAVEUSDT', 'ACHUSDT', 'ADAUSDT', 'AGIXUSDT', 'ALGOUSDT', 'ANKRUSDT', 'APEUSDT', 'APTUSDT', 'ARBUSDT',
    'ARKMUSDT', 'ARPAUSDT', 'ATOMUSDT', 'AVAXUSDT', 'AXSUSDT', 'BANDUSDT', 'BATUSDT', 'BCHUSDT', 'BELLUSDT', 'BERAUSDT',
    'BIOUSDT', 'BLURUSDT', 'BNBUSDT', 'BTCUSDT', 'C98USDT', 'CELOUSDT', 'CELRUSDT', 'CFXUSDT', 'CHRUSDT', 'CHZUSDT',
    'COMPUSDT', 'COTIUSDT', 'CRVUSDT', 'CTKUSDT', 'CTSIUSDT', 'CYBERUSDT', 'DASHUSDT', 'DENTUSDT', 'DOGEUSDT', 'DOTUSDT',
    'DUSKUSDT', 'DYDXUSDT', 'EGLDUSDT', 'ENJUSDT', 'ENSUSDT', 'ETCUSDT', 'ETHUSDT', 'FETUSDT', 'FILUSDT', 'FLOKIUSDT',
    'FLOWUSDT', 'FORMUSDT', 'GALAUSDT', 'GMXUSDT', 'GRTUSDT', 'GTCUSDT', 'HBARUSDT', 'HIGHUSDT', 'HIVEUSDT', 'HOTUSDT',
    'HYPERUSDT', 'ICPUSDT', 'IMXUSDT', 'INJUSDT', 'IOSTUSDT', 'JSTUSDT', 'JTOUSDT', 'JUPUSDT', 'KAVAUSDT', 'KEYUSDT',
    'KNCUSDT', 'KSMUSDT', 'LDOUSDT', 'LINAUSDT', 'LINKUSDT', 'LPTUSDT', 'LTCUSDT', 'MANAUSDT', 'MASKUSDT', 'MBOXUSDT',
    'MINAUSDT', 'MKRUSDT', 'NEARUSDT', 'NEOUSDT', 'NKNUSDT', 'NMRUSDT', 'OCEANUSDT', 'OMNIUSDT', 'ONDOUSDT', 'ONEUSDT',
    'ONTUSDT', 'ORDIUSDT', 'PAXGUSDT', 'PENDLEUSDT', 'PENGUUSDT', 'PEPEUSDT', 'PERPUSDT', 'PHBUSDT', 'POLUSDT', 'PYTHUSDT',
    'QNTUSDT', 'QTUMUSDT', 'RENDERUSDT', 'REZUSDT', 'RLCUSDT', 'RNDRUSDT', 'ROSEUSDT', 'RSRUSDT', 'RUNEUSDT', 'RVNUSDT',
    'SAGAUSDT', 'SANDUSDT', 'SEIUSDT', 'SFPUSDT', 'SKLUSDT', 'SOLUSDT', 'SOLVUSDT', 'STRKUSDT', 'STXUSDT', 'SUIUSDT',
    'SUPERUSDT', 'SUSHIUSDT', 'SXPUSDT', 'TAOUSDT', 'THETAUSDT', 'TIAUSDT', 'TLMUSDT', 'TNSRUSDT', 'TOKENUSDT', 'TONUSDT',
    'TRBUSDT', 'TRUMPUSDT', 'TRXUSDT', 'UMAUSDT', 'UNIUSDT', 'VANRYUSDT', 'VETUSDT', 'WIFUSDT', 'WLDUSDT', 'WOOUSDT',
    'XLMUSDT', 'XRPUSDT', 'XTZUSDT', 'XVSUSDT', 'YFIUSDT', 'YGGUSDT', 'ZECUSDT', 'ZILUSDT',
];

function extractArrayStrings(filePath, exportName) {
    try {
        const source = fs.readFileSync(filePath, 'utf8');
        const start = source.indexOf(`export const ${exportName}`);
        if (start < 0) return [];
        const open = source.indexOf('[', start);
        const close = source.indexOf('];', open);
        if (open < 0 || close < 0) return [];
        return [...source.slice(open, close).matchAll(/['"]([A-Z0-9]+)['"]/g)].map((m) => m[1]);
    } catch (_) {
        return [];
    }
}

function buildCryptoSeed() {
    const root = path.join(__dirname, '..', 'frontend', 'src');
    const symbols = new Set([
        ...CRYPTO_SEED_SYMBOLS,
        ...extractArrayStrings(path.join(root, 'pages', 'settings', 'constants.js'), 'UNIVERSE'),
        ...extractArrayStrings(path.join(root, 'utils', 'futuresUniverse.js'), 'FUTURES_UNIVERSE'),
    ]);
    // 'ZILLUSDT' was a legacy typo for ZILUSDT; skip it in the registry.
    symbols.delete('ZILLUSDT');
    return [...symbols].filter((s) => s.endsWith('USDT') && s.length > 6).map((symbol) => {
        const base = symbol.slice(0, -4);
        return {
            symbol,
            assetClass: 'crypto',
            venue: 'binance',
            displaySymbol: `${base}/USDT`,
            base,
            quote: 'USDT',
            pipSize: null,
            // Unknown until synced from Binance exchangeInfo — never
            // fabricate uniform tick/leverage/precision. [SCAN-17]
            tickSize: null,
            lotStep: null,
            minSize: null,
            contractSize: 1,
            maxLeverage: null,
            marginRate: null,
            spreadPips: null,
            displayPrecision: null,
            metadataSource: 'seed-unknown',
            marketType: 'CRYPTO',
            tradingSessions: null,
            source: 'seed',
            active: true,
        };
    });
}

// Populate crypto metadata from Binance public exchangeInfo (no API key).
// Pure mapper is exported for tests; the sync writes only real venue values.
function cryptoMetadataFromExchangeInfo(exchangeInfo) {
    const out = new Map();
    for (const sym of exchangeInfo?.symbols || []) {
        if (!sym?.symbol) continue;
        const priceFilter = (sym.filters || []).find((f) => f.filterType === 'PRICE_FILTER');
        const lotFilter = (sym.filters || []).find((f) => f.filterType === 'LOT_SIZE');
        const tickSize = Number(priceFilter?.tickSize);
        const stepSize = Number(lotFilter?.stepSize);
        out.set(sym.symbol, {
            tickSize: tickSize > 0 ? tickSize : null,
            lotStep: stepSize > 0 ? stepSize : null,
            minSize: Number(lotFilter?.minQty) > 0 ? Number(lotFilter.minQty) : null,
            displayPrecision: Number.isInteger(sym.pricePrecision) ? sym.pricePrecision : null,
            quantityPrecision: Number.isInteger(sym.quantityPrecision) ? sym.quantityPrecision : null,
            active: sym.status === 'TRADING',
            metadataSource: 'binance-exchangeInfo',
        });
    }
    return out;
}

async function syncCryptoMetadata(fetchImpl = fetch) {
    const res = await fetchImpl('https://fapi.binance.com/fapi/v1/exchangeInfo', { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Binance exchangeInfo: HTTP ${res.status}`);
    const meta = cryptoMetadataFromExchangeInfo(await res.json());
    const ops = [...meta.entries()].map(([symbol, fields]) => ({
        updateOne: { filter: { symbol, assetClass: 'crypto' }, update: { $set: fields } },
    }));
    if (!ops.length) return { updated: 0 };
    const result = await Instrument.bulkWrite(ops, { ordered: false });
    clearInstrumentCache();
    return { updated: result.modifiedCount || 0 };
}

let cryptoSeedCache = null;
function cryptoSeed() {
    if (!cryptoSeedCache) cryptoSeedCache = buildCryptoSeed();
    return cryptoSeedCache;
}

function seedInstrumentFor(symbol) {
    const normalized = String(symbol || '').trim().toUpperCase();
    return cryptoSeed().find((i) => i.symbol === normalized)
        || FOREX_SEED.find((i) => i.symbol === normalized)
        || null;
}

async function ensureInstrumentSeeds() {
    const docs = [...cryptoSeed(), ...FOREX_SEED];
    if (!docs.length) return { inserted: 0 };
    const ops = docs.map((doc) => {
        const { symbol, ...rest } = doc;
        // Do not overwrite values that a previous OANDA sync or admin edit saved.
        const setOnInsert = {};
        for (const [k, v] of Object.entries(rest)) setOnInsert[k] = v;
        return { updateOne: { filter: { symbol }, update: { $setOnInsert: setOnInsert }, upsert: true } };
    });
    const result = await Instrument.bulkWrite(ops, { ordered: false });
    return { inserted: (result.upsertedCount || 0) + (result.modifiedCount || 0) };
}

async function seedInstruments({ overwrite = false } = {}) {
    const docs = [...cryptoSeed(), ...FOREX_SEED];
    if (!docs.length) return { upserted: 0 };
    const ops = docs.map((doc) => {
        const { symbol, ...rest } = doc;
        return { updateOne: { filter: { symbol }, update: { $set: overwrite ? doc : rest, $setOnInsert: { symbol } }, upsert: true } };
    });
    const result = await Instrument.bulkWrite(ops, { ordered: false });
    return { upserted: result.upsertedCount || 0, modified: result.modifiedCount || 0 };
}

const instrumentCache = new Map();
const CACHE_MS = 30_000;

async function listInstruments(assetClass = '', { activeOnly = true } = {}) {
    const query = {};
    if (assetClass === 'crypto' || assetClass === 'forex') query.assetClass = assetClass;
    if (activeOnly) query.active = true;
    const docs = await Instrument.find(query).sort({ assetClass: 1, symbol: 1 }).lean();
    if (docs.length) return docs;
    // DB-empty fallback honours the same filters as the query. [SCAN-17]
    return [...cryptoSeed(), ...FOREX_SEED].filter((i) => (
        (!assetClass || i.assetClass === assetClass) && (!activeOnly || i.active !== false)
    ));
}

async function getInstrument(symbol) {
    const key = String(symbol || '').trim().toUpperCase();
    if (!key) return null;
    const hit = instrumentCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    let doc = null;
    try {
        doc = await Instrument.findOne({ symbol: key }).lean();
    } catch (_) { /* fall back to seed */ }
    if (!doc) doc = seedInstrumentFor(key);
    instrumentCache.set(key, { at: Date.now(), value: doc });
    return doc;
}

function clearInstrumentCache(symbol = '') {
    if (symbol) instrumentCache.delete(String(symbol).toUpperCase());
    else instrumentCache.clear();
}

// ── Symbol normalization ────────────────────────────────────────────────
function isForexSymbolShape(value) {
    return /^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(String(value || '').toUpperCase());
}

function normalizeForexSymbol(value) {
    let s = String(value || '').trim().toUpperCase()
        .replace(/\s+/g, '')
        .replace(/^OANDA:/, '')
        .replace(/[./-]/g, '_');
    if (!s) return '';
    if (isForexSymbolShape(s)) return s;
    if (/^[A-Z]{6}$/.test(s)) return `${s.slice(0, 3)}_${s.slice(3)}`;
    if (/^X(AU|AG|PT)USD$/.test(s)) return `${s.slice(0, 3)}_${s.slice(3)}`;
    return '';
}

function normalizeSymbol(value, assetClass = 'crypto') {
    const raw = String(value || '').trim().toUpperCase();
    if (assetClass === 'forex') return normalizeForexSymbol(raw);
    // Crypto: preserve legacy behavior (caller usually appends USDT when needed).
    return raw.replace(/[^A-Z0-9]/g, '');
}

function displaySymbolFor(symbol, instrument = null) {
    if (instrument?.displaySymbol) return instrument.displaySymbol;
    const s = String(symbol || '').toUpperCase();
    if (isForexSymbolShape(s)) return s.replace('_', '/');
    if (s.endsWith('USDT') && s.length > 4) return `${s.slice(0, -4)}/USDT`;
    return s;
}

// ── Sessions ────────────────────────────────────────────────────────────
function parseMinutes(hhmm) {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    if (!Number.isFinite(h)) return null;
    return Math.min(1440, Math.max(0, h * 60 + (Number.isFinite(m) ? m : 0)));
}

function isFxWeekSessions(sessions) {
    try { return JSON.stringify(sessions) === JSON.stringify(FX_WEEK); } catch (_) { return false; }
}

function isMarketOpen(instrument, now = new Date()) {
    const sessions = instrument?.tradingSessions;
    if (!sessions || typeof sessions !== 'object') return true; // crypto / unknown = 24/7
    if (instrument?.assetClass === 'forex' || isFxWeekSessions(sessions)) {
        // DST-aware: Sun 17:00 -> Fri 17:00 New York wall clock. [SCAN-17]
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York', weekday: 'short', hourCycle: 'h23',
            hour: '2-digit', minute: '2-digit',
        }).formatToParts(now);
        const v = Object.fromEntries(parts.map((x) => [x.type, x.value]));
        const minute = (Number(v.hour) % 24) * 60 + Number(v.minute);
        const close = 17 * 60;
        switch (v.weekday) {
            case 'Sat': return false;
            case 'Sun': return minute >= close;
            case 'Fri': return minute < close;
            default: return true; // Mon-Thu
        }
    }
    const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const day = days[now.getUTCDay()];
    const ranges = Array.isArray(sessions[day]) ? sessions[day] : [];
    if (!ranges.length) return false;
    const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
    return ranges.some((range) => {
        const [fromRaw, toRaw] = Array.isArray(range) ? range : String(range).split('-');
        const from = parseMinutes(fromRaw);
        const to = parseMinutes(toRaw);
        if (from == null || to == null) return false;
        return from <= to ? (minute >= from && minute < to) : (minute >= from || minute < to);
    });
}

module.exports = {
    FX_WEEK,
    FOREX_SEED,
    cryptoSeed,
    seedInstrumentFor,
    ensureInstrumentSeeds,
    seedInstruments,
    listInstruments,
    getInstrument,
    clearInstrumentCache,
    normalizeForexSymbol,
    normalizeSymbol,
    isForexSymbolShape,
    displaySymbolFor,
    isMarketOpen,
    extractArrayStrings,
    cryptoMetadataFromExchangeInfo,
    syncCryptoMetadata,
};
