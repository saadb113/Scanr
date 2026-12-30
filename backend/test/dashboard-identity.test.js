'use strict';

// DASH-01/DASH-02/DASH-04/DASH-05 dashboard account-identity + cache reset contracts.
// (Frontend has no unit-test runner here; verified together with `npm run lint` + `npm run build`.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('DASH-04/05: Dashboard and DashboardDetails remount on user/mode change; cache and venue data are keyed/cleared by resolved account', () => {
    const dash = read('frontend', 'src', 'pages', 'Dashboard.jsx');
    assert.match(dash, /function DashboardInner\(\)/);
    assert.match(dash, /export default function Dashboard\(\)[\s\S]*const identity = `\$\{user\?\._id \|\| user\?\.id \|\| user\?\.email \|\| 'anon'\}:\$\{activeMode \|\| 'crypto'\}`;/);
    assert.match(dash, /return <DashboardInner key=\{identity\} \/>;/);
    // Cache identity includes resolved account; account switch clears previous money.
    assert.match(dash, /const \[accountKey, setAccountKey\] = useState\(''\)/);
    assert.match(dash, /const cacheKey = `\$\{DASH_CACHE_PREFIX\}:\$\{user\?\.id \|\| user\?\._id \|\| user\?\.email \|\| 'me'\}:\$\{activeMode \|\| 'crypto'\}:\$\{accountKey \|\| 'pending'\}`/);
    assert.match(dash, /if \(accountKeyRef\.current && accountKeyRef\.current !== nextKey\) \{[\s\S]*?setBinance\(null\); setBinanceAssets\(null\); setBinancePositions\(null\);/);
    assert.match(dash, /setOanda\(null\); setOandaAccount\(null\); setOandaPositions\(null\);/);
    assert.match(dash, /\[cacheKey, accountKey, summary, futures, binance/);

    const details = read('frontend', 'src', 'pages', 'DashboardDetails.jsx');
    assert.match(details, /function DashboardDetailsInner\(\)/);
    assert.match(details, /export default function DashboardDetails\(\)[\s\S]*const identity = `\$\{user\?\._id \|\| user\?\.id \|\| 'anon'\}:\$\{activeMode \|\| 'crypto'\}`;[\s\S]*return <DashboardDetailsInner key=\{identity\} \/>;/);
    assert.match(details, /const \[activeAccountId, setActiveAccountId\] = useState\(''\)/);
    assert.match(details, /setActiveAccountId\(ctx\?\.active \|\| ''\);/);
});

test('DASH-02: dashboard close sends side + quantity + active accountId, and only the clicked leg is closed', () => {
    const details = read('frontend', 'src', 'pages', 'DashboardDetails.jsx');
    const closeOne = details.slice(details.indexOf('async function closeOnePosition'), details.indexOf('async function closeAllPositions'));
    assert.match(closeOne, /side: position\.side/);
    assert.match(closeOne, /quantity: closeQty/);
    assert.match(closeOne, /accountId: activeAccountId \|\| undefined/);
    const closeAll = details.slice(details.indexOf('async function closeAllPositions'), details.indexOf('useEffect(() => {\n    if (!positionMenu)'));
    assert.match(closeAll, /side: position\.side/);
    assert.match(closeAll, /quantity: Math\.abs\(num\(position\.size \?\? position\.qty \?\? position\.units \?\? position\.amount\)\)/);
    assert.match(closeAll, /accountId: activeAccountId \|\| undefined/);

    const src = read('backend', 'server.js');
    const route = src.slice(src.indexOf("app.post('/api/dashboard/close-position'"), src.indexOf("// Bybit-only features retired"));
    // Requires explicit side + positive quantity and resolves the active account server-side.
    assert.match(route, /Close side is required/);
    assert.match(route, /Close quantity must be greater than zero/);
    assert.match(route, /demoRoutes\.resolveTradingAccounts\(req\.appUserId, mode\)/);
    assert.match(route, /if \(requested && requested !== active\.toLowerCase\(\)\)/);
    assert.match(route, /status\(409\)\.json\(\{ ok: false, error: 'The active account changed/);
    // Every venue gets the side/quantity — never a symbol-only close.
    assert.match(route, /demoBroker\.closePosition\(req\.appUserId, \{ symbol, side: side === 'long' \? 'Buy' : 'Sell', units: qty, assetClass: mode \}\)/);
    assert.match(route, /oanda\.closePosition\(store, symbol, \{ side: side === 'long' \? 'buy' : 'sell', units: qty \}\)/);
    assert.match(route, /terminalOps\.closePositionScoped\(opsCtx, \{ symbol, side: side === 'long' \? 'Buy' : 'Sell', quantity: qty, cleanupProtection: false \}\)/);
    assert.ok(!/strategyBot\.closeExternalPosition\(req\.appUserId, symbol, store\)/.test(route), 'old symbol-only close path removed');
});
