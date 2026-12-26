'use strict';

// Backend-only OANDA Practice smoke test (no database required).
//
//   OANDA_ACCOUNT_ID=101-004-... OANDA_API_TOKEN=... node scripts/oanda-smoke.js [--trade EUR_USD 1000]
//
// Reads:
//   GET  account summary
//   GET  EUR_USD M5 candles
//   GET  pricing
//   POST MARKET order + close  (only when --trade SYMBOL UNITS is passed)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const oanda = require('../oanda');

(async () => {
    const accountId = String(process.env.OANDA_ACCOUNT_ID || '').trim();
    const apiToken = String(process.env.OANDA_API_TOKEN || '').trim();
    const practice = String(process.env.OANDA_PRACTICE || 'true').toLowerCase() !== 'false';
    if (!accountId || !apiToken) {
        console.error('Set OANDA_ACCOUNT_ID and OANDA_API_TOKEN (practice token) first.');
        process.exit(2);
    }
    if (!practice && process.env.OANDA_LIVE_ENABLED !== 'true') {
        console.error('Live OANDA is disabled here. Run against a Practice account/token first.');
        process.exit(2);
    }
    const store = { accountId, apiToken, practice };
    const summary = await oanda.getAccountSummary(store);
    console.log('Account:', JSON.stringify(summary));
    const candles = await oanda.getCandles(store, 'EUR_USD', '5m', 5);
    console.log(`Candles: ${candles.length}; last=${JSON.stringify(candles[candles.length - 1])}`);
    const ticker = await oanda.getTicker(store, 'EUR_USD');
    console.log('Ticker:', JSON.stringify(ticker));

    const tradeIdx = process.argv.indexOf('--trade');
    if (tradeIdx >= 0) {
        const instrument = process.argv[tradeIdx + 1] || 'EUR_USD';
        const units = Math.abs(Number(process.argv[tradeIdx + 2]) || 1000);
        const order = await oanda.placeOrder(store, { symbol: instrument, side: 'Buy', type: 'MARKET', units });
        console.log('Opened:', JSON.stringify({ orderId: order.orderId, tradeId: order.tradeId, price: order.price, units: order.units }));
        if (!order.tradeId) throw new Error('Order filled but no trade id returned; close it manually.');
        const close = await oanda.closeTrade(store, order.tradeId, 'ALL');
        console.log('Closed:', JSON.stringify({ price: close.price, pnl: close.pnl, closedAt: close.closedAt }));
    } else {
        console.log('Read-only checks passed. Add --trade EUR_USD 1000 to test a practice market order + close.');
    }
})().catch((e) => { console.error('OANDA smoke test failed:', e.message); process.exit(1); });
