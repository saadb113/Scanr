'use strict';

// SYS-01 / SYS-33: licence keys, user licence copies and affiliate dashboard
// tokens are hashed at rest; raw values are only returned once at creation.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../models');
const secretHash = require('../utils/secretHash');
const secretMigration = require('../utils/secretMigration');
const adminDtos = require('../utils/adminDtos');
const affiliates = require('../affiliates');
const credentials = require('../utils/credentials');

const query = (value) => {
    const p = Promise.resolve(value);
    const q = { lean: async () => value, select: () => q, sort: () => q, limit: () => q, then: (r, j) => p.then(r, j), catch: (j) => p.catch(j) };
    return q;
};

const RAW_KEY = 'SCAN-AAAA-BBBB-CCCC-DDDD';

test('SYS-01: secretHash normalises licence keys, masks them, and hashes affiliate tokens case-sensitively', () => {
    const h1 = secretHash.hashLicenseKey(RAW_KEY);
    const h2 = secretHash.hashLicenseKey(`  ${RAW_KEY.toLowerCase()}  `);
    assert.match(h1, /^[a-f0-9]{64}$/);
    assert.equal(h1, h2, 'case/whitespace-insensitive licence key lookup');
    assert.notEqual(h1, secretHash.hashLicenseKey('SCAN-AAAA-BBBB-CCCC-DDDE'));
    assert.equal(secretHash.maskLicenseKey(RAW_KEY), 'SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-DDDD');
    assert.ok(!secretHash.maskLicenseKey(RAW_KEY).includes('AAAA'), 'mask hides the key body');
    assert.equal(secretHash.tailOf(RAW_KEY, 4), 'DDDD');
    assert.equal(secretHash.hashLicenseKey(''), '');

    const t = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    assert.equal(secretHash.hashAffiliateToken(t), secretHash.hashAffiliateToken(` ${t} `));
    assert.notEqual(secretHash.hashAffiliateToken(t), secretHash.hashAffiliateToken(t.toLowerCase()), 'tokens are case-sensitive');
    assert.match(secretHash.hashAffiliateToken(t), /^[a-f0-9]{64}$/);
    assert.equal(secretHash.isSecretHash(h1), true);
    assert.equal(secretHash.isSecretHash(RAW_KEY), false);
});

test('SYS-01/SYS-33: schemas store digests + masks only (Affiliate.token removed, tokenHash indexed)', () => {
    assert.ok(models.License.schema.path('licenseKeyMasked'));
    assert.ok(models.License.schema.path('licenseKeyTail'));
    assert.ok(models.User.schema.path('licenseKeyMasked'));
    assert.ok(models.Affiliate.schema.path('tokenHash'));
    assert.equal(models.Affiliate.schema.path('token'), undefined, 'plaintext token field removed from the schema');
    const affIndexes = models.Affiliate.schema.indexes();
    const tokenHashIndex = affIndexes.find(([fields]) => fields && fields.tokenHash === 1);
    assert.ok(tokenHashIndex, 'tokenHash index defined');
    assert.equal(tokenHashIndex[1].unique, true);
    assert.equal(tokenHashIndex[1].sparse, true);
    assert.equal(affIndexes.find(([fields]) => fields && fields.token === 1), undefined, 'old plaintext token index removed from the schema');
});

test('SYS-01: admin DTOs never expose the stored digest — only the display mask', () => {
    const digest = secretHash.hashLicenseKey(RAW_KEY);
    const lic = adminDtos.publicAdminLicense({
        _id: 'l1', licenseKey: digest, licenseKeyMasked: secretHash.maskLicenseKey(RAW_KEY), licenseKeyTail: 'DDDD',
        buyerName: 'Buyer', buyerContact: 'b@example.com', price: 49, currency: 'usd', status: 'active',
    });
    assert.equal(lic.licenseKey, 'SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-DDDD');
    assert.ok(!JSON.stringify(lic).includes(digest), 'digest is not returned');

    const user = adminDtos.publicAdminUser({
        _id: 'u1', firstName: 'A', lastName: 'B', email: 'a@example.com',
        licenseKey: digest, licenseKeyMasked: secretHash.maskLicenseKey(RAW_KEY), licenseStatus: 'active',
    });
    assert.equal(user.licenseKeyMasked, 'SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-DDDD');
    assert.ok(!JSON.stringify(user).includes(digest));
    assert.equal(Object.prototype.hasOwnProperty.call(user, 'licenseKey'), false);
});

test('SYS-01: boot migration hashes plaintext licence keys and user copies; already-hashed rows are skipped', async () => {
    const orig = {
        licenseFind: models.License.find, licenseUpdateOne: models.License.updateOne,
        userFind: models.User.find, userUpdateOne: models.User.updateOne,
    };
    const licUpdates = [];
    const userUpdates = [];
    let hash = secretHash.hashLicenseKey(RAW_KEY);
    let rawLicenseRow = { _id: 'l1', licenseKey: RAW_KEY, buyerName: 'B' };
    models.License.find = (q) => {
        // First call: raw (non-hash) licences; after the migration wrote the digest: none left.
        if (q.licenseKey && q.licenseKey.$not) return query(rawLicenseRow ? [rawLicenseRow] : []);
        return query([]);
    };
    models.License.updateOne = async (filter, update) => {
        licUpdates.push({ filter, set: update.$set });
        rawLicenseRow = null;
        return { modifiedCount: 1 };
    };
    let userFindCalls = 0;
    models.User.find = () => {
        userFindCalls += 1;
        if (userFindCalls === 1) return query([{ _id: 'u1', licenseKey: ` ${RAW_KEY.toLowerCase()} ` }]); // legacy plaintext copy
        return query([]); // unmasked-hash backfill query: nothing to do
    };
    models.User.updateOne = async (filter, update) => { userUpdates.push({ filter, set: update.$set }); return { modifiedCount: 1 }; };
    try {
        const out = await secretMigration.migrateLicenseKeys();
        assert.equal(out.migrated, 1);
        assert.equal(out.usersMigrated, 1);
        assert.equal(licUpdates.length, 1);
        assert.equal(licUpdates[0].set.licenseKey, hash, 'licence key stored as SHA-256 digest');
        assert.equal(licUpdates[0].set.licenseKeyMasked, 'SCAN-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-DDDD');
        assert.equal(licUpdates[0].set.licenseKeyTail, 'DDDD');
        assert.ok(!JSON.stringify(licUpdates.map((u) => u.set)).includes(RAW_KEY), 'raw key is never written again');
        assert.equal(userUpdates.length, 1);
        assert.equal(userUpdates[0].set.licenseKey, hash, 'user copy points at the same digest');
        assert.ok(!JSON.stringify(userUpdates).includes(RAW_KEY));

        // Already-hashed rows: the regex query excludes them, so a re-run is a no-op.
        const again = await secretMigration.migrateLicenseKeys();
        assert.equal(again.migrated, 0);
        assert.equal(licUpdates.length, 1);
    } finally {
        models.License.find = orig.licenseFind; models.License.updateOne = orig.licenseUpdateOne;
        models.User.find = orig.userFind; models.User.updateOne = orig.userUpdateOne;
    }
});

test('SYS-33: boot migration replaces plaintext affiliate tokens with tokenHash and unsets the raw token', async () => {
    const origCollection = models.Affiliate.collection;
    const updates = [];
    const rawToken = 'Tok_AbCdEfGhIjKlMnOpQrStUvWxYz0123';
    models.Affiliate.collection = {
        find: () => ({ toArray: async () => [{ _id: 'a1', token: rawToken }, { _id: 'a2', token: '' }] }),
        findOne: async () => null, // no hash collision
        updateOne: async (filter, update) => { updates.push({ filter, update }); return { modifiedCount: 1 }; },
    };
    try {
        const out = await secretMigration.migrateAffiliateTokens();
        assert.equal(out.migrated, 1);
        assert.equal(out.skipped, 1);
        assert.equal(updates.length, 1);
        assert.equal(updates[0].filter._id, 'a1');
        assert.equal(updates[0].update.$set.tokenHash, secretHash.hashAffiliateToken(rawToken));
        assert.equal(updates[0].update.$unset.token, '', 'raw token removed from the document');
        assert.ok(!JSON.stringify(updates[0].update.$set).includes(rawToken));
    } finally {
        models.Affiliate.collection = origCollection;
    }
});

test('SYS-33: affiliate dashboard resolves by token digest and upgrades a legacy plaintext token once', async () => {
    const orig = {
        findOne: models.Affiliate.findOne, updateOne: models.Affiliate.updateOne,
        affFind: models.AffiliateAttribution.find, affAgg: models.AffiliateAttribution.aggregate,
        comFind: models.AffiliateCommission.find, comAgg: models.AffiliateCommission.aggregate,
        payFind: models.AffiliatePayout.find,
    };
    const rawToken = 'dash-token-0123456789abcdefghijklmnop';
    const hash = secretHash.hashAffiliateToken(rawToken);
    const doc = {
        _id: '65f1c2d3e4b5a6c7d8e9f003', name: 'Ali', status: 'approved', slug: 'ali', couponCode: 'ALI20', discountPct: 20, commissionPct: 20,
        payoutMethod: 'bank', clicks: 3, appliedAt: new Date(), approvedAt: new Date(), tokenHash: hash,
    };
    const calls = [];
    const legacyUpdates = [];
    let legacyDoc = null;
    models.Affiliate.findOne = (q) => {
        calls.push(q);
        if (q.tokenHash === hash) return query(legacyDoc ? null : doc);
        if (q.token) return query(legacyDoc && q.token === legacyDoc.token ? legacyDoc : null);
        return query(null);
    };
    models.Affiliate.updateOne = async (filter, update) => { legacyUpdates.push({ filter, update }); return { modifiedCount: 1 }; };
    models.AffiliateAttribution.find = () => query([]);
    models.AffiliateAttribution.aggregate = async () => [];
    models.AffiliateCommission.find = () => query([]);
    models.AffiliateCommission.aggregate = async () => [];
    models.AffiliatePayout.find = () => query([]);
    try {
        const ok = await affiliates.getDashboardByToken(rawToken);
        assert.equal(ok.ok, true);
        assert.equal(ok.affiliate.name, 'Ali');
        assert.deepEqual(calls[0], { tokenHash: hash }, 'lookup by digest, never by raw token first');

        // Wrong token → 404, no raw-token lookup unless a legacy row might exist.
        calls.length = 0;
        const bad = await affiliates.getDashboardByToken('another-wrong-token-1234567890');
        assert.equal(bad.ok, false);
        assert.equal(bad.status, 404);

        // Legacy plaintext row: matched by raw token once, then upgraded to tokenHash and raw unset.
        calls.length = 0;
        legacyDoc = { ...doc, token: rawToken };
        delete legacyDoc.tokenHash;
        const upgraded = await affiliates.getDashboardByToken(rawToken);
        assert.equal(upgraded.ok, true);
        assert.ok(calls.some((q) => q.token === rawToken), 'legacy raw lookup only happens as fallback');
        assert.equal(legacyUpdates.length, 1, 'legacy row upgraded to a digest');
        assert.equal(legacyUpdates[0].update.$set.tokenHash, hash);
        assert.equal(legacyUpdates[0].update.$unset.token, 1);
    } finally {
        models.Affiliate.findOne = orig.findOne; models.Affiliate.updateOne = orig.updateOne;
        models.AffiliateAttribution.find = orig.affFind; models.AffiliateAttribution.aggregate = orig.affAgg;
        models.AffiliateCommission.find = orig.comFind; models.AffiliateCommission.aggregate = orig.comAgg;
        models.AffiliatePayout.find = orig.payFind;
    }
});

test('SYS-33: approving an affiliate stores only the token digest, returns the raw link once, and encrypts payout details', async () => {
    const orig = {
        findById: models.Affiliate.findById, exists: models.Affiliate.exists, updateOne: models.Affiliate.updateOne,
        attrFind: models.AffiliateAttribution.find, attrAgg: models.AffiliateAttribution.aggregate,
        comFind: models.AffiliateCommission.find, comAgg: models.AffiliateCommission.aggregate,
        payFind: models.AffiliatePayout.find, userFind: models.User.find,
    };
    const doc = {
        _id: '65f1c2d3e4b5a6c7d8e9f001', status: 'pending', requestedSlug: 'ali', payoutMethod: 'bank',
        discountPct: 20, commissionPct: 20, payoutDetails: '', notes: '',
        save: async () => { doc.saved = true; },
        lean: async () => ({ ...doc }),
    };
    models.Affiliate.findById = () => doc;
    models.Affiliate.exists = async () => null;
    models.Affiliate.updateOne = async () => ({ modifiedCount: 1 });
    models.AffiliateAttribution.find = () => query([]);
    models.AffiliateAttribution.aggregate = async () => [];
    models.AffiliateCommission.find = () => query([]);
    models.AffiliateCommission.aggregate = async () => [];
    models.AffiliatePayout.find = () => query([]);
    models.User.find = () => query([]);
    try {
        const res = await affiliates.approveAffiliate(doc._id, { payoutMethod: 'jazzcash', payoutDetails: '0300-1234567' }, { id: 'admin1' });
        assert.equal(res.ok, true);
        const token = res.affiliate.oneTimeToken;
        assert.ok(typeof token === 'string' && token.length >= 32, 'raw dashboard token returned once');
        assert.equal(res.affiliate.dashboardPath, `/affiliate/${token}`);
        assert.equal(doc.tokenHash, secretHash.hashAffiliateToken(token), 'only the digest is stored');
        assert.equal(doc.token, undefined, 'no plaintext token stored');
        assert.ok(doc.payoutDetails && doc.payoutDetails !== '0300-1234567', 'payout details encrypted at rest');
        assert.ok(credentials.isEncrypted(doc.payoutDetails));
        // SYS-09: ciphertext is AAD-bound to this affiliate/field.
        assert.equal(credentials.decrypt(doc.payoutDetails), '');
        assert.equal(credentials.decrypt(doc.payoutDetails, credentials.aadFor(doc._id, 'affiliate', 'payoutDetails')), '0300-1234567');

        // Re-reading the admin detail later never returns the token.
        const detail = await affiliates.getAdminDetail(doc._id);
        assert.equal(detail.affiliate.token, '');
        assert.equal(detail.affiliate.tokenSet, true);
        assert.equal(detail.affiliate.oneTimeToken, undefined, 'raw token is not readable after creation');
        assert.ok(!JSON.stringify(detail).includes(token));
    } finally {
        models.Affiliate.findById = orig.findById; models.Affiliate.exists = orig.exists; models.Affiliate.updateOne = orig.updateOne;
        models.AffiliateAttribution.find = orig.attrFind; models.AffiliateAttribution.aggregate = orig.attrAgg;
        models.AffiliateCommission.find = orig.comFind; models.AffiliateCommission.aggregate = orig.comAgg;
        models.AffiliatePayout.find = orig.payFind; models.User.find = orig.userFind;
    }
});

test('SYS-33: rotating the dashboard token invalidates the old digest and returns the new raw token once', async () => {
    const orig = {
        findById: models.Affiliate.findById, exists: models.Affiliate.exists,
        attrFind: models.AffiliateAttribution.find, attrAgg: models.AffiliateAttribution.aggregate,
        comFind: models.AffiliateCommission.find, comAgg: models.AffiliateCommission.aggregate,
        payFind: models.AffiliatePayout.find, userFind: models.User.find,
    };
    const previousHash = secretHash.hashAffiliateToken('old-token-0123456789abcdefghijklmnop');
    const doc = {
        _id: '65f1c2d3e4b5a6c7d8e9f002', status: 'approved', name: 'Ali', slug: 'ali', couponCode: 'ALI20',
        discountPct: 20, commissionPct: 20, payoutMethod: 'bank', tokenHash: previousHash,
        save: async () => { doc.saved = true; },
        lean: async () => ({ ...doc }),
    };
    models.Affiliate.findById = () => doc;
    models.Affiliate.exists = async () => null;
    models.AffiliateAttribution.find = () => query([]);
    models.AffiliateAttribution.aggregate = async () => [];
    models.AffiliateCommission.find = () => query([]);
    models.AffiliateCommission.aggregate = async () => [];
    models.AffiliatePayout.find = () => query([]);
    models.User.find = () => query([]);
    try {
        const res = await affiliates.rotateDashboardToken(doc._id);
        assert.equal(res.ok, true);
        const token = res.affiliate.oneTimeToken;
        assert.ok(token && token.length >= 32);
        assert.notEqual(doc.tokenHash, previousHash, 'old link hash replaced');
        assert.equal(doc.tokenHash, secretHash.hashAffiliateToken(token));
        assert.equal(doc.saved, true);
        assert.equal(res.affiliate.dashboardPath, `/affiliate/${token}`);

        // Pending applications cannot have a dashboard link generated.
        doc.status = 'pending';
        const blocked = await affiliates.rotateDashboardToken(doc._id);
        assert.equal(blocked.ok, false);
        assert.equal(blocked.status, 409);
    } finally {
        models.Affiliate.findById = orig.findById; models.Affiliate.exists = orig.exists;
        models.AffiliateAttribution.find = orig.attrFind; models.AffiliateAttribution.aggregate = orig.attrAgg;
        models.AffiliateCommission.find = orig.comFind; models.AffiliateCommission.aggregate = orig.comAgg;
        models.AffiliatePayout.find = orig.payFind; models.User.find = orig.userFind;
    }
});
