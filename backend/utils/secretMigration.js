'use strict';

// SYS-01 / SYS-33 boot migration: hash legacy plaintext license keys, user
// license copies and affiliate dashboard tokens so only digests remain at rest.
// Idempotent: rows that are already hashed are skipped. Never logs raw secrets.

const { License, User, Affiliate } = require('../models');
const secretHash = require('./secretHash');

async function migrateLicenseKeys() {
    const rawLicenses = await License.find({ licenseKey: { $not: /^[a-f0-9]{64}$/ } }).lean();
    let migrated = 0;
    let skipped = 0;
    for (const lic of rawLicenses || []) {
        const plain = String(lic.licenseKey || '').trim();
        if (!plain) { skipped += 1; continue; }
        const hash = secretHash.hashLicenseKey(plain);
        try {
            const res = await License.updateOne(
                { _id: lic._id, licenseKey: lic.licenseKey },
                {
                    $set: {
                        licenseKey: hash,
                        licenseKeyMasked: secretHash.maskLicenseKey(plain),
                        licenseKeyTail: secretHash.tailOf(plain, 4),
                    },
                },
            );
            if (res && res.modifiedCount) migrated += 1; else skipped += 1;
        } catch (error) {
            skipped += 1;
            console.warn(`[secrets] license ${String(lic._id)} left unhashed: ${error.message}`);
        }
    }

    // Users that still hold a plaintext license key (copied at activation before hashing).
    const rawUsers = await User.find({ licenseKey: { $ne: null, $not: /^[a-f0-9]{64}$/ } }).select('licenseKey').lean();
    let usersMigrated = 0;
    for (const user of rawUsers || []) {
        const plain = String(user.licenseKey || '').trim();
        if (!plain) continue;
        const hash = secretHash.hashLicenseKey(plain);
        // eslint-disable-next-line no-await-in-loop
        await User.updateOne(
            { _id: user._id },
            {
                $set: {
                    licenseKey: hash,
                    licenseKeyMasked: secretHash.maskLicenseKey(plain),
                    licenseKeyTail: secretHash.tailOf(plain, 4),
                },
            },
        ).catch(() => {});
        usersMigrated += 1;
    }

    // Hashed users without a display mask: copy it from their license row.
    const unmasked = await User.find({ licenseKey: { $regex: /^[a-f0-9]{64}$/ }, licenseKeyMasked: { $in: [null, ''] } })
        .select('licenseKey').lean().catch(() => []);
    for (const user of unmasked || []) {
        // eslint-disable-next-line no-await-in-loop
        const lic = await License.findOne({ licenseKey: user.licenseKey }).select('licenseKeyMasked licenseKeyTail').lean().catch(() => null);
        if (lic && (lic.licenseKeyMasked || lic.licenseKeyTail)) {
            // eslint-disable-next-line no-await-in-loop
            await User.updateOne({ _id: user._id }, {
                $set: {
                    licenseKeyMasked: lic.licenseKeyMasked || secretHash.maskLicenseKey(lic.licenseKeyTail),
                    licenseKeyTail: lic.licenseKeyTail || '',
                },
            }).catch(() => {});
        }
    }

    return { licenses: (rawLicenses || []).length, migrated, skipped, usersMigrated };
}

async function migrateAffiliateTokens() {
    // Read via the native collection: `token` is no longer a schema field.
    const raw = await Affiliate.collection.find({ token: { $exists: true, $nin: [null, ''] } }).toArray();
    let migrated = 0;
    let skipped = 0;
    for (const doc of raw || []) {
        const plain = String(doc.token || '').trim();
        if (!plain) { skipped += 1; continue; }
        const tokenHash = secretHash.hashAffiliateToken(plain);
        // eslint-disable-next-line no-await-in-loop
        const clash = await Affiliate.collection.findOne({ tokenHash, _id: { $ne: doc._id } });
        if (clash) { skipped += 1; continue; }
        // eslint-disable-next-line no-await-in-loop
        await Affiliate.collection.updateOne({ _id: doc._id }, { $set: { tokenHash }, $unset: { token: '' } });
        migrated += 1;
    }
    return { affiliates: (raw || []).length, migrated, skipped };
}

async function migrateHashedSecrets() {
    const licenses = await migrateLicenseKeys();
    const affiliates = await migrateAffiliateTokens();
    return { licenses, affiliates };
}

module.exports = { migrateLicenseKeys, migrateAffiliateTokens, migrateHashedSecrets };
