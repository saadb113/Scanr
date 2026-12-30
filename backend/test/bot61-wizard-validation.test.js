'use strict';
// BOT-61: wizard full re-validation at deploy, numeric bounds, busy reset,
// explicit grid account. Pure validation util + source contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const utilUrl = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'wizardValidation.js')).href;
const wizardSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'components', 'bots', 'DeployBotWizard.jsx'), 'utf8');

const goodDca = {
    venue: 'binance', baseOrderSize: 100, safetyOrderSize: 50, safetyOrderSizeScale: 1.5,
    maxSafetyOrders: 5, priceDeviationPct: 1.5, priceDeviationScale: 1.2,
    takeProfitPct: 1.5, stopLossPct: 0, cooldownAfterCloseMinutes: 15, leverage: 1,
};

test('BOT-61: DCA validation rejects zero safety size with safety enabled and unbounded values', async () => {
    const u = await import(utilUrl);
    assert.deepEqual(u.validateDcaConfig(goodDca), {});
    assert.ok(u.validateDcaConfig({ ...goodDca, safetyOrderSize: 0 }).safetyOrderSize);
    assert.deepEqual(u.validateDcaConfig({ ...goodDca, maxSafetyOrders: 0, safetyOrderSize: 0, priceDeviationPct: 0 }), {});
    assert.ok(u.validateDcaConfig({ ...goodDca, baseOrderSize: 1e9 }).baseOrderSize);
    assert.ok(u.validateDcaConfig({ ...goodDca, takeProfitPct: 9999 }).takeProfitPct);
    assert.ok(u.validateDcaConfig({ ...goodDca, cooldownAfterCloseMinutes: 999999 }).cooldownAfterCloseMinutes);
    assert.ok(u.validateDcaConfig({ ...goodDca, leverage: 500 }).leverage);
    assert.ok(u.validateDcaConfig({ ...goodDca, baseOrderSize: 'abc' }).baseOrderSize);
});

test('BOT-61: grid validation bounds investment and range', async () => {
    const u = await import(utilUrl);
    const good = { lowerPrice: 90, upperPrice: 110, gridCount: 20, investmentAmount: 500, leverage: 1 };
    assert.deepEqual(u.validateGridConfig(good), {});
    assert.ok(u.validateGridConfig({ ...good, investmentAmount: 1e12 }).investmentAmount);
    assert.ok(u.validateGridConfig({ ...good, upperPrice: 80 }).upperPrice);
    assert.ok(u.validateGridConfig({ ...good, gridCount: 500 }).gridCount);
});

test('BOT-61: deploy re-validates all steps, resets busy in finally, grid carries explicit account', () => {
    assert.match(wizardSrc, /wizardValidation/);
    assert.match(wizardSrc, /validateAllSteps/);
    assert.match(wizardSrc, /finally\s*\{[^}]*setBusy\(false\)/s);
    assert.match(wizardSrc, /gridAccountId/);
    assert.match(wizardSrc, /exchangeAccount: gridExecAccount/);
    // Empty coin list restates the default pairs on review.
    assert.match(wizardSrc, /Default pairs.*will be used|will be used.*[Dd]efault/);
});
