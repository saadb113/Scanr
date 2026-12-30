'use strict';

// SYS-18: order-summary notifications must come from server-side order records only.
// The order routes write a short-lived receipt after the venue accepts the order; the
// notify endpoint accepts only { orderId } and reads everything else from that receipt.
const { OrderReceipt } = require('../models');
const TTL_MS = 60 * 60 * 1000;

function cleanText(v, max = 40) { return String(v == null ? '' : v).trim().slice(0, max); }
function cleanNum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

async function recordOrderReceipt(userId, data = {}) {
    const uid = String(userId || '');
    const orderId = cleanText(data.orderId, 80);
    const symbol = cleanText(data.symbol, 30).toUpperCase();
    if (!uid || !orderId || !symbol) return null;
    const doc = {
        userId: uid, orderId, symbol,
        side: cleanText(data.side, 10), orderType: cleanText(data.orderType, 16),
        qty: cleanNum(data.qty), price: cleanNum(data.price), sl: cleanNum(data.sl), tp: cleanNum(data.tp),
        leverage: Math.max(1, Math.round(cleanNum(data.leverage) || 1)), market: cleanText(data.market, 16),
        expiresAt: new Date(Date.now() + TTL_MS),
    };
    return OrderReceipt.findOneAndUpdate({ userId: uid, orderId }, { $set: doc }, { upsert: true, new: true });
}

async function getOrderReceipt(userId, orderId) {
    const id = cleanText(orderId, 80);
    if (!id || !userId) return null;
    const doc = await OrderReceipt.findOne({ userId: String(userId), orderId: id, expiresAt: { $gt: new Date() } }).lean();
    return doc || null;
}

// Build the notification payload strictly from the verified receipt; any client-supplied
// fields (symbol/qty/price/sl/tp/side) are ignored.
function receiptToOrderSummary(receipt) {
    if (!receipt) return null;
    return {
        orderId: receipt.orderId, symbol: receipt.symbol, side: receipt.side, orderType: receipt.orderType,
        qty: receipt.qty, price: receipt.price, sl: receipt.sl, tp: receipt.tp, leverage: receipt.leverage, market: receipt.market,
    };
}

module.exports = { recordOrderReceipt, getOrderReceipt, receiptToOrderSummary, TTL_MS };
