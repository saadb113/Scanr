'use strict';

const crypto = require('crypto');

// Binance mainnet/testnet endpoints for Spot and USDⓈ-M Futures.
const BASES = {
    mainnet: {
        spot: 'https://api.binance.com',
        futures: 'https://fapi.binance.com',
    },
    testnet: {
        spot: 'https://testnet.binance.vision',
        // Binance retired the old futures testnet UI; Demo Trading uses this API host.
        futures: 'https://demo-fapi.binance.com',
    },
};

function baseUrl(testnet, market) {
    return (testnet ? BASES.testnet : BASES.mainnet)[market];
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

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        search.append(key, String(value));
    }
    search.append('recvWindow', '5000');
    search.append('timestamp', String(Date.now()));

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
            const authenticated = response.ok
                && data.code === undefined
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
};
