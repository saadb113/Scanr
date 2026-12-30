'use strict';
// BOT-48/BOT-49: wizard account filtering, DCA paper-first picker default,
// explicit alert-only execution mode. Pure frontend util + backend guards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const utilUrl = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'wizardAccounts.js')).href;
const wizardSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'bots', 'DeployBotWizard.jsx'), 'utf8');

test('BOT-48: crypto wizard offers only Binance/demo/alert; forex only OANDA/demo/alert', async () => {
    const u = await import(utilUrl);
    const all = u.buildAccounts({ connected: true }, { connected: true }, { connected: true });
    assert.deepEqual(u.strategyAccountOptions(all, false).map((a) => a.id), ['binance:mainnet', 'demo:paper', 'alert-only']);
    assert.deepEqual(u.strategyAccountOptions(all, true).map((a) => a.id), ['oanda:live', 'demo:paper', 'alert-only']);
    assert.equal(u.executionModeLabel(all[0]), 'Live on Binance — real funds');
    assert.equal(u.executionModeLabel(all[1]), 'Live on OANDA — real funds');
    assert.equal(u.executionModeLabel(all[2]), 'Demo paper — Scanr Demo (virtual funds)');
    assert.equal(u.executionModeLabel(null), 'Alert only — no orders');
    assert.equal(u.executionModeLabel(u.alertOnlyOption()), 'Alert only — no orders');
});

test('BOT-49: DCA defaults to demo with live+demo available; live requires explicit pick', async () => {
    const u = await import(utilUrl);
    const all = u.buildAccounts({ connected: true }, { connected: true }, { connected: true });
    assert.equal(u.defaultDcaAccountId(all, 'binance'), 'demo:paper');
    assert.equal(u.defaultDcaAccountId(all, 'oanda'), 'demo:paper');
    assert.equal(u.resolveDcaAccount(all, 'binance', '').id, 'demo:paper');
    assert.equal(u.resolveDcaAccount(all, 'binance', 'binance:mainnet').id, 'binance:mainnet');
    // Stale cross-venue pick can never execute: falls back to paper default.
    assert.equal(u.resolveDcaAccount(all, 'binance', 'oanda:live').id, 'demo:paper');
    assert.equal(u.resolveDcaAccount(all, 'oanda', 'binance:mainnet').id, 'demo:paper');
    const liveOnly = u.buildAccounts({ connected: true }, null, null);
    assert.equal(u.defaultDcaAccountId(liveOnly, 'binance'), 'binance:mainnet');
    assert.equal(u.resolveDcaAccount(liveOnly, 'oanda', ''), null);
});

test('BOT-48: backend treats alert-only explicitly and never routes it to a live store', async () => {
    const strategyBot = require('../strategyBot');
    assert.equal(await strategyBot.__test.getExecutionStore('u1', 'binance', 'alert-only'), null);
    assert.equal(await strategyBot.__test.getExecutionStore('u1', 'oanda', 'alert-only'), null);
    const routes = fs.readFileSync(path.join(__dirname, '..', 'strategy_routes.js'), 'utf8');
    assert.match(routes, /alert-only/);
});

test('BOT-48/49: wizard wires the picker, alert option, live warning and explicit payload', () => {
    assert.match(wizardSrc, /wizardAccounts/);
    assert.match(wizardSrc, /strategyAccountOptions/);
    assert.match(wizardSrc, /resolveDcaAccount/);
    assert.match(wizardSrc, /executionModeLabel/);
    assert.match(wizardSrc, /dcaAccountId/);
    assert.match(wizardSrc, /LIVE/);
    // Deploy payload always carries the chosen account explicitly.
    assert.match(wizardSrc, /exchangeAccount: dcaExecAccount \? dcaExecAccount\.id/);
    assert.match(wizardSrc, /ALERT_ONLY_ID/);
});
