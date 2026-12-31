'use strict';

// SYS-09 one-off migration: re-encrypt legacy v1 / old-key / plaintext / unbound-v2
// secrets with the active CREDENTIALS_KEY (or first key of CREDENTIALS_KEY_RING) in
// the v3 AAD-bound format (owner|scope|field). Run BEFORE setting
// CREDENTIALS_STRICT=1 / CREDENTIALS_REQUIRE_AAD=1; the script refuses to run
// under those flags because plaintext/unbound values would be unreadable.
// Usage (from backend/):  node scripts/migrate-credentials.js [--dry-run]
// Requires MONGODB_URI and CREDENTIALS_KEY / CREDENTIALS_KEY_RING in the environment.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectDB } = require('../db');
const credentials = require('../utils/credentials');
const models = require('../models');

const DRY = process.argv.includes('--dry-run');
const report = {};

async function migrateField(Model, doc, getter, setter, label, aad = '') {
    const current = getter(doc);
    if (!current || !credentials.needsReencrypt(current, aad)) return;
    const next = credentials.reencrypt(current, aad);
    if (!next || next === current) { report[`${label}:failed`] = (report[`${label}:failed`] || 0) + 1; return; }
    report[label] = (report[label] || 0) + 1;
    if (!DRY) { setter(next); await doc.save(); }
}

async function run() {
    if (process.env.CREDENTIALS_STRICT === '1' || process.env.CREDENTIALS_REQUIRE_AAD === '1') {
        throw new Error('Refusing to migrate under CREDENTIALS_STRICT/CREDENTIALS_REQUIRE_AAD: unset them, migrate, then set them.');
    }
    credentials.assertCredentialsKey();
    await connectDB();
    const storeFields = {
        BinanceStore: { fields: ['apiKey', 'apiSecret'], scope: 'binance' },
        OandaStore: { fields: ['apiToken'], scope: 'oanda' },
        AiProvider: { fields: ['apiKey'], scope: 'ai-provider' },
        KimiSettings: { fields: ['apiKey'], scope: 'kimi-settings' },
    };
    for (const [name, { fields, scope }] of Object.entries(storeFields)) {
        const Model = models[name];
        if (!Model) continue;
        for (const doc of await Model.find({})) {
            for (const f of fields) {
                if (Model.schema.path(f) && typeof doc[f] === 'string') {
                    await migrateField(Model, doc, (d) => d[f], (v) => { doc[f] = v; }, `${name}.${f}`, credentials.aadFor(doc.userId, scope, f));
                }
            }
        }
    }
    if (models.Affiliate) {
        for (const doc of await models.Affiliate.find({})) {
            if (typeof doc.payoutDetails === 'string' && doc.payoutDetails) {
                await migrateField(models.Affiliate, doc, (d) => d.payoutDetails, (v) => { doc.payoutDetails = v; }, 'Affiliate.payoutDetails', credentials.aadFor(doc._id, 'affiliate', 'payoutDetails'));
            }
        }
    }
    if (models.BybitStore) {
        for (const doc of await models.BybitStore.find({})) {
            for (const env of ['mainnet', 'testnet']) {
                if (!doc[env]) continue;
                for (const f of ['apiKey', 'apiSecret']) {
                    const aad = credentials.aadFor(doc.userId, `bybit-${env}`, f);
                    const cur = doc[env][f]; if (!cur || !credentials.needsReencrypt(cur, aad)) continue;
                    doc[env][f] = credentials.reencrypt(cur, aad);
                    doc.markModified(env); report[`BybitStore.${env}.${f}`] = (report[`BybitStore.${env}.${f}`] || 0) + 1;
                }
            }
            if (!DRY) await doc.save();
        }
    }
    for (const doc of await models.Settings.find({})) {
        if (doc.appPin) await migrateField(models.Settings, doc, (d) => d.appPin, (v) => { d.appPin = v; doc.markModified('appPin'); }, 'Settings.appPin', credentials.aadFor(doc.userId, 'settings', 'appPin'));
        if (doc.discord?.webhookUrl) {
            const aad = credentials.aadFor(doc.userId, 'settings', 'discord.webhookUrl');
            const next = credentials.needsReencrypt(doc.discord.webhookUrl, aad) ? credentials.reencrypt(doc.discord.webhookUrl, aad) : doc.discord.webhookUrl;
            if (next !== doc.discord.webhookUrl) { doc.discord.webhookUrl = next; doc.markModified('discord'); report['Settings.discord.webhookUrl'] = (report['Settings.discord.webhookUrl'] || 0) + 1; }
        }
        if (doc.ai) for (const f of ['kimiApiKey', 'glmApiKey', 'claudeApiKey']) {
            const aad = credentials.aadFor(doc.userId, 'settings', `ai.${f}`); const cur = doc.ai[f]; if (cur && credentials.needsReencrypt(cur, aad)) { doc.ai[f] = credentials.reencrypt(cur, aad); doc.markModified('ai'); report[`Settings.ai.${f}`] = (report[`Settings.ai.${f}`] || 0) + 1; }
        }
        const tgAad = credentials.aadFor(doc.userId, 'settings', 'telegram.botToken');
        if (doc.telegram?.botToken && credentials.needsReencrypt(doc.telegram.botToken, tgAad)) {
            doc.telegram.botToken = credentials.reencrypt(doc.telegram.botToken, tgAad); doc.markModified('telegram'); report['Settings.telegram.botToken'] = (report['Settings.telegram.botToken'] || 0) + 1;
        }
        if (!DRY) await doc.save();
    }
    for (const doc of await models.AppSettings.find({ key: 'telegramBotToken' })) {
        const aad = credentials.aadFor('app', 'app-settings', 'telegramBotToken');
        if (doc.value && credentials.needsReencrypt(doc.value, aad)) {
            const next = credentials.reencrypt(doc.value, aad);
            if (next && next !== doc.value) { doc.value = next; report['AppSettings.telegramBotToken'] = (report['AppSettings.telegramBotToken'] || 0) + 1; if (!DRY) await doc.save(); }
        }
    }
    console.log(`[migrate-credentials] ${DRY ? '(dry run) ' : ''}active key ${credentials.activeKeyId()}:`, JSON.stringify(report));
    await mongoose.disconnect();
}

run().catch((e) => { console.error('[migrate-credentials] failed:', e.message); process.exit(1); });
