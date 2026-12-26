'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { helpers } = require('../challenge_routes');

const {
    parseDateOnly,
    deadlineMs,
    isExpired,
    parseChallengeBody,
    round2,
} = helpers;

test('challenge dates parse strict YYYY-MM-DD dates', () => {
    const d = parseDateOnly('2026-12-19');
    assert.ok(d instanceof Date);
    assert.equal(d.toISOString(), '2026-12-19T00:00:00.000Z');
    assert.equal(parseDateOnly('2026-02-30'), null);
    assert.equal(parseDateOnly('19-12-2026'), null);
    assert.equal(parseDateOnly('not-a-date'), null);
});

test('challenge deadline is start date + duration days and expires at deadline', () => {
    const challenge = { startDate: '2026-12-01', durationDays: 30 };
    const deadline = deadlineMs(challenge);
    assert.equal(new Date(deadline).toISOString(), '2026-12-31T00:00:00.000Z');
    assert.equal(isExpired(challenge, deadline - 1), false);
    assert.equal(isExpired(challenge, deadline), true);
});

test('challenge create validation normalizes and rejects bad inputs', () => {
    const ok = parseChallengeBody({
        title: '  FTMO Phase 1  ',
        accountSize: '10000',
        profitTargetPct: '10',
        maxDailyDrawdownPct: '5',
        maxTotalDrawdownPct: '10',
        startDate: '2026-12-19',
        durationDays: '30',
    });
    assert.equal(ok.error, undefined);
    assert.deepEqual(ok.data, {
        title: 'FTMO Phase 1',
        accountSize: 10000,
        profitTargetPct: 10,
        maxDailyDrawdownPct: 5,
        maxTotalDrawdownPct: 10,
        startDate: '2026-12-19',
        durationDays: 30,
    });

    const base = {
        accountSize: 1000,
        profitTargetPct: 10,
        maxDailyDrawdownPct: 5,
        maxTotalDrawdownPct: 10,
        startDate: '2026-12-19',
        durationDays: 30,
    };
    assert.match(parseChallengeBody({ ...base, accountSize: 0 }).error, /Account size/i);
    assert.match(parseChallengeBody({ ...base, maxDailyDrawdownPct: 120 }).error, /daily drawdown/i);
    assert.match(parseChallengeBody({ ...base, profitTargetPct: -1 }).error, /Profit target/i);
    assert.match(parseChallengeBody({ ...base, startDate: '2026-13-01' }).error, /Start date/i);
    assert.match(parseChallengeBody({ ...base, durationDays: 1.5 }).error, /Duration/i);
});

test('challenge partial update only validates provided fields', () => {
    const parsed = parseChallengeBody({ title: 'Renamed', durationDays: 12 }, { partial: true });
    assert.equal(parsed.error, undefined);
    assert.deepEqual(parsed.data, { title: 'Renamed', durationDays: 12 });
    assert.equal(parseChallengeBody({}, { partial: true }).error, undefined);
});

test('challenge rounding keeps cents', () => {
    assert.equal(round2(12.3456), 12.35);
    assert.equal(round2(-0.0165), -0.02);
    assert.equal(round2(null), 0);
});
