'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const { handleAlert } = require('../tradingViewWebhook');

function mockRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
}

test('strategy mode stores a fresh signal for the strategy engine', async () => {
    const originals = {
        findOne: models.TradingViewWebhook.findOne,
        updateOne: models.TradingViewWebhook.updateOne,
        createSignal: models.ExternalSignal.create,
        updateSignals: models.ExternalSignal.updateMany,
        findUser: models.User.findById,
        createLog: models.BotLog.create,
    };

    let stored = null;
    let superseded = 0;
    const webhook = {
        _id: 'wh1',
        userId: 'user1',
        token: 'tok',
        enabled: true,
        mode: 'strategy',
        defaultSymbol: '',
        defaultQty: 0,
        maxQty: 0,
        save: async () => {},
    };
    models.TradingViewWebhook.findOne = async () => webhook;
    models.TradingViewWebhook.updateOne = async () => ({ acknowledged: true });
    models.ExternalSignal.updateMany = async () => { superseded += 1; return { modifiedCount: 0 }; };
    models.ExternalSignal.create = async (doc) => {
        stored = { ...doc, _id: 'signal1' };
        return stored;
    };
    models.User.findById = () => ({ select: () => ({ lean: async () => ({ role: 'admin' }) }) });
    models.BotLog.create = async () => ({});

    try {
        const req = {
            params: { token: 'tok' },
            body: { action: 'buy', symbol: 'BTCUSDT', signal: 'squeeze', price: 100, sl: 97, tp: 106 },
            headers: {},
            protocol: 'https',
            get: () => 'localhost:3000',
        };
        const res = mockRes();
        await handleAlert(req, res);

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.mode, 'strategy');
        assert.equal(res.body.signal, 'squeeze');
        assert.equal(res.body.action, 'buy');

        assert.ok(stored, 'signal must be stored');
        assert.equal(stored.userId, 'user1');
        assert.equal(stored.signal, 'squeeze');
        assert.equal(stored.symbol, 'BTCUSDT');
        assert.equal(stored.action, 'buy');
        assert.equal(stored.sl, 97);
        assert.equal(stored.tp, 106);
        assert.equal(stored.consumedAt, null, 'strategy signal must be available');
        assert.ok(stored.expiresAt.getTime() > Date.now(), 'signal must not be expired');
        assert.equal(superseded, 1, 'older duplicate signals must be superseded');
    } finally {
        models.TradingViewWebhook.findOne = originals.findOne;
        models.TradingViewWebhook.updateOne = originals.updateOne;
        models.ExternalSignal.create = originals.createSignal;
        models.ExternalSignal.updateMany = originals.updateSignals;
        models.User.findById = originals.findUser;
        models.BotLog.create = originals.createLog;
    }
});

test('alert-only mode never queues an actionable strategy signal', async () => {
    const originals = {
        findOne: models.TradingViewWebhook.findOne,
        updateOne: models.TradingViewWebhook.updateOne,
        createSignal: models.ExternalSignal.create,
        findUser: models.User.findById,
        createLog: models.BotLog.create,
        findSettings: models.Settings.findOne,
    };

    let stored = null;
    models.TradingViewWebhook.findOne = async () => ({
        _id: 'wh2',
        userId: 'user2',
        token: 'tok2',
        enabled: true,
        mode: 'alert',
        defaultSymbol: '',
        defaultQty: 0,
        maxQty: 0,
    });
    models.TradingViewWebhook.updateOne = async () => ({});
    models.ExternalSignal.create = async (doc) => {
        stored = { ...doc, _id: 'signal2' };
        return stored;
    };
    models.User.findById = () => ({ select: () => ({ lean: async () => ({ role: 'admin' }) }) });
    models.BotLog.create = async () => ({});
    models.Settings.findOne = () => ({ lean: async () => null });

    try {
        const req = {
            params: { token: 'tok2' },
            body: { action: 'sell', symbol: 'ETHUSDT', signal: 'breakdown' },
            headers: {},
            protocol: 'https',
            get: () => 'localhost:3000',
        };
        const res = mockRes();
        await handleAlert(req, res);

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.mode, 'alert');
        assert.ok(stored, 'alert should still be logged');
        assert.notEqual(stored.consumedAt, null, 'alert-only signal must not be actionable');
        assert.equal(stored.consumedBy, 'alert-only');
    } finally {
        models.TradingViewWebhook.findOne = originals.findOne;
        models.TradingViewWebhook.updateOne = originals.updateOne;
        models.ExternalSignal.create = originals.createSignal;
        models.User.findById = originals.findUser;
        models.BotLog.create = originals.createLog;
        models.Settings.findOne = originals.findSettings;
    }
});
