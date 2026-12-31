'use strict';

const crypto = require('crypto');

// Binance mainnet/testnet endpoints for Spot and USDⓈ-M Futures.
const BASES = {
    mainnet: {
        spot: 'https://api.binance.com',
        futures: 'https://fapi.binance.com',
    },
    testnet: {
        // Binance Demo Trading hosts both Spot and USDⓈ-M Futures. This is a
        // different environment from the standalone Spot Testnet.
        spot: 'https://demo-api.binance.com',
        // Binance retired the old futures testnet UI; Demo Trading uses this API host.
        futures: 'https://demo-fapi.binance.com',
    },
};

function baseUrl(testnet, market) {
    return (testnet ? BASES.testnet : BASES.mainnet)[market];
}

function stepDecimals(step) {
    // DCA-52: String(1e-7) === '1e-7' has no '.', so naive parsing gave 0
    // decimals and rounded tiny-price quantities/prices to integers/zero.
    // Decimals = mantissa fractional digits - exponent (2.5e-7 needs 8dp).
    const text = String(step).trim().toLowerCase();
    const [mantissa, expText] = text.split('e');
    const exp = expText !== undefined ? parseInt(expText, 10) || 0 : 0;
    const frac = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
    return Math.max(0, Math.min(18, frac - exp));
}

function roundDownToStep(value, step) {
    const number = Number(value);
    const size = Number(step);
    if (!Number.isFinite(number) || !Number.isFinite(size) || size <= 0) return '0';
    // TERM-29: epsilon scaled to the quotient magnitude — an absolute 1e-9
    // is wrong at very large qty/step ratios (float error grows with q).
    const q = number / size;
    const steps = Math.floor(q + Math.max(1e-9, Math.abs(q) * 1e-12));
    return (steps * size).toFixed(stepDecimals(size));
}

function roundUpToStep(value, step) {
    const number = Number(value);
    const size = Number(step);
    if (!Number.isFinite(number) || !Number.isFinite(size) || size <= 0) return '0';
    const q = number / size;
    return (Math.ceil(q - Math.max(1e-9, Math.abs(q) * 1e-12)) * size).toFixed(stepDecimals(size));
}

function roundToTick(value, tick) {
    const number = Number(value);
    const size = Number(tick);
    if (!Number.isFinite(number) || !Number.isFinite(size) || size <= 0) return '0';
    return (Math.round(number / size) * size).toFixed(stepDecimals(size));
}

// BOT-55: side-aware tick rounding. Nearest-tick rounding can round a buy
// limit UP through the intended level or a stop across its trigger.
function roundDownToTick(value, tick) {
    const number = Number(value);
    const size = Number(tick);
    if (!Number.isFinite(number) || !Number.isFinite(size) || size <= 0) return '0';
    const q = number / size;
    return (Math.floor(q + Math.max(1e-9, Math.abs(q) * 1e-12)) * size).toFixed(stepDecimals(size));
}

function roundUpToTick(value, tick) {
    const number = Number(value);
    const size = Number(tick);
    if (!Number.isFinite(number) || !Number.isFinite(size) || size <= 0) return '0';
    const q = number / size;
    return (Math.ceil(q - Math.max(1e-9, Math.abs(q) * 1e-12)) * size).toFixed(stepDecimals(size));
}

const _filterCache = new Map();
const FILTER_TTL_MS = 5 * 60 * 1000;

async function publicRequest({ testnet = false, market = 'futures', path, params = {}, timeoutMs = 10000 }) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.append(key, String(value));
    }
    const query = search.toString();
    const url = `${baseUrl(testnet, market)}${path}${query ? `?${query}` : ''}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { signal: controller.signal });
        const text = await response.text();
        let data;
        try {
            data = text ? JSON.parse(text) : {};
        } catch (_) {
            data = { raw: text };
        }
        if (!response.ok) throw new Error(data?.msg || `Binance public request failed (${response.status})`);
        return data;
    } finally {
        clearTimeout(timer);
    }
}

async function getExchangeFilters(symbol, testnet = false, market = 'futures') {
    const key = `${testnet ? 'demo' : 'live'}:${market}:${symbol}`;
    const cached = _filterCache.get(key);
    if (cached && Date.now() - cached.cachedAt < FILTER_TTL_MS) return cached.value;

    const data = await publicRequest({
        testnet,
        market,
        path: market === 'spot' ? '/api/v3/exchangeInfo' : '/fapi/v1/exchangeInfo',
        params: { symbol },
    });
    const info = data.symbols?.find((item) => item.symbol === symbol); // GRID-50: never fall back to another symbol's filters
    if (!info) throw new Error(`Binance symbol ${symbol} not found.`);
    const lot = info.filters.find((filter) => filter.filterType === 'LOT_SIZE') || {};
    const marketLot = info.filters.find((filter) => filter.filterType === 'MARKET_LOT_SIZE') || {};
    const price = info.filters.find((filter) => filter.filterType === 'PRICE_FILTER') || {};
    const notional = info.filters.find((filter) => filter.filterType === 'NOTIONAL')
        || info.filters.find((filter) => filter.filterType === 'MIN_NOTIONAL')
        || {};
    const percent = info.filters.find((filter) => filter.filterType === 'PERCENT_PRICE_BY_SIDE')
        || info.filters.find((filter) => filter.filterType === 'PERCENT_PRICE')
        || {};
    // TERM-30: fail closed — never round/validate against invented
    // constraints. LOT_SIZE and PRICE_FILTER are mandatory venue metadata;
    // absent optional filters stay 0 (not invented) and are not enforced.
    if (!(Number(lot.stepSize) > 0) || !(Number(price.tickSize) > 0)) {
        throw new Error(`Binance exchange filters for ${symbol} are unavailable (missing LOT_SIZE/PRICE_FILTER) — refusing to trade against invented constraints.`);
    }
    const value = {
        stepSize: Number(lot.stepSize),
        minQty: Number(lot.minQty) || Number(lot.stepSize),
        maxQty: Number(lot.maxQty) || 0,
        marketStepSize: Number(marketLot.stepSize) || 0,
        marketMinQty: Number(marketLot.minQty) || 0,
        marketMaxQty: Number(marketLot.maxQty) || 0,
        tickSize: Number(price.tickSize),
        minPrice: Number(price.minPrice) || 0,
        maxPrice: Number(price.maxPrice) || 0,
        minNotional: Number(notional.minNotional ?? notional.notional) || 0,
        percentPriceMultiplierUp: Number(percent.multiplierUp ?? percent.bidMultiplierUp) || 0,
        percentPriceMultiplierDown: Number(percent.multiplierDown ?? percent.askMultiplierDown) || 0,
    };
    _filterCache.set(key, { value, cachedAt: Date.now() });
    return value;
}

function maskApiKey(key) {
    const value = String(key || '');
    if (!value) return '';
    if (value.length <= 8) return '••••';
    return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

function binanceErrorMessage(data, status) {
    const code = Number(data?.code);
    const msg = data?.msg || `Binance returned HTTP ${status || 'error'}.`;
    if (code === -2015) {
        return 'Invalid API key, IP, or permissions. Enable the required trading permission and check the API key IP whitelist.';
    }
    if (code === -2014) return 'The API key format is invalid.';
    if (code === -1022) return 'Invalid API signature. Check that the API secret is correct.';
    if (code === -1021) return 'Binance rejected the request timestamp. Check the server clock and try again.';
    return msg;
}

/**
 * Signed Binance request. Credentials never leave the backend.
 * For GET requests the signed parameters live in the query string.
 */
const _binanceClockCache = new Map();
const _binanceClockPending = new Map();

async function syncBinanceClock(testnet = false, market = 'futures') {
    const key = `${testnet ? 'demo' : 'live'}:${market}`;
    const cached = _binanceClockCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.offset;
    if (_binanceClockPending.has(key)) return _binanceClockPending.get(key);

    const pending = (async () => {
        try {
            const time = await publicRequest({
                testnet,
                market,
                path: market === 'spot' ? '/api/v3/time' : '/fapi/v1/time',
            });
            const serverTime = Number(time?.serverTime);
            if (Number.isFinite(serverTime) && serverTime > 0) {
                const offset = serverTime - Date.now();
                _binanceClockCache.set(key, { offset, at: Date.now() });
                return offset;
            }
        } catch (_) { /* fall back to the local clock */ }
        return 0;
    })();
    _binanceClockPending.set(key, pending);
    try {
        return await pending;
    } finally {
        _binanceClockPending.delete(key);
    }
}

async function signedRequest({
    apiKey,
    apiSecret,
    testnet = false,
    market = 'futures',
    method = 'GET',
    path,
    params = {},
    timeoutMs = 12000,
}) {
    if (!apiKey || !apiSecret) throw new Error('API key and secret are required.');
    if (!path) throw new Error('Binance request path is required.');

    const clockOffset = await syncBinanceClock(testnet, market);
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.append(key, String(value));
    }
    search.append('recvWindow', '10000');
    search.append('timestamp', String(Date.now() + clockOffset));

    const query = search.toString();
    const signature = crypto.createHmac('sha256', apiSecret).update(query).digest('hex');
    const url = `${baseUrl(testnet, market)}${path}?${query}&signature=${signature}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            method,
            headers: { 'X-MBX-APIKEY': apiKey },
            signal: controller.signal,
        });
        const text = await response.text();
        let data;
        try {
            data = text ? JSON.parse(text) : {};
        } catch (_) {
            data = { raw: text };
        }
        return { ok: response.ok, status: response.status, data };
    } finally {
        clearTimeout(timer);
    }
}

async function testBinanceCredentials({
    apiKey,
    apiSecret,
    testnet = false,
    scope = 'futures',
}) {
    const markets = scope === 'spot'
        ? ['spot']
        : scope === 'futures'
            ? ['futures']
            : ['spot', 'futures'];
    const results = {};

    for (const market of markets) {
        try {
            const path = market === 'spot' ? '/api/v3/account' : '/fapi/v2/account';
            const response = await signedRequest({ apiKey, apiSecret, testnet, market, path });
            const data = response.data || {};
            const codeOk = data.code === undefined || Number(data.code) === 200;
            const authenticated = response.ok
                && codeOk
                && (data.canTrade !== undefined || Array.isArray(data.balances) || Array.isArray(data.assets));

            if (!authenticated) {
                results[market] = {
                    ok: false,
                    error: binanceErrorMessage(data, response.status),
                    code: data.code ?? null,
                };
                continue;
            }

            results[market] = {
                ok: true,
                canTrade: data.canTrade === true,
                readOnly: data.canTrade === false,
                balance: market === 'futures'
                    ? Number(data.totalWalletBalance) || 0
                    : undefined,
            };
        } catch (error) {
            results[market] = {
                ok: false,
                error: error.name === 'AbortError'
                    ? 'Binance request timed out.'
                    : error.message,
            };
        }
    }

    const failures = Object.entries(results)
        .filter(([, result]) => !result.ok)
        .map(([market, result]) => `${market}: ${result.error}`);
    const ok = failures.length === 0;

    return {
        ok,
        scope,
        testnet: Boolean(testnet),
        ...results,
        message: ok
            ? (Object.values(results).some((result) => result.canTrade === false)
                ? 'Connected, but trading permission is disabled on this key.'
                : 'Connection OK.')
            : failures.join(' · '),
        testedAt: new Date().toISOString(),
    };
}

module.exports = {
    signedRequest,
    testBinanceCredentials,
    maskApiKey,
    binanceErrorMessage,
    baseUrl,
    publicRequest,
    getExchangeFilters,
    roundDownToStep,
    roundUpToStep,
    stepDecimals,
    roundToTick,
    roundDownToTick,
    roundUpToTick,
};
