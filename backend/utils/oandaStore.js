'use strict';

const { OandaStore } = require('../models');
const credentials = require('./credentials');

function publicOandaStatus(doc) {
    return {
        connected: Boolean(doc?.connected && doc?.accountId && doc?.apiToken),
        accountId: doc?.accountId || '',
        // OANDA Practice was removed; only live OANDA accounts are supported.
        practice: false,
        currency: doc?.currency || 'USD',
        lastBalance: doc?.lastBalance ?? null,
        lastEquity: doc?.lastEquity ?? null,
        lastTestedAt: doc?.lastTestedAt || null,
        lastTestOk: doc?.lastTestOk ?? null,
        lastTestMessage: doc?.lastTestMessage || '',
    };
}

function decryptOandaDoc(doc) {
    if (!doc) return null;
    const token = credentials.decrypt(doc.apiToken || '', credentials.aadFor(doc.userId, 'oanda', 'apiToken'));
    return {
        userId: doc.userId,
        accountId: doc.accountId,
        apiToken: token,
        practice: false,
        currency: doc.currency || 'USD',
        connected: Boolean(doc.connected),
        venue: 'oanda',
    };
}

function credsFromStoreDoc(doc) {
    const dec = decryptOandaDoc(doc);
    if (!dec || !dec.connected || !dec.accountId || !dec.apiToken) return null;
    return dec;
}

async function getOandaStore(userId) {
    try {
        const doc = await OandaStore.findOne({ userId }).lean();
        return credsFromStoreDoc(doc);
    } catch (_) {
        return null;
    }
}

module.exports = { publicOandaStatus, decryptOandaDoc, credsFromStoreDoc, getOandaStore };
