'use strict';

/**
 * Static macro-event seed schedule (FOMC / CPI / US jobs report).
 *
 * These are published well in advance by the Fed/BLS. They are seeded once
 * into the EconomicEvent collection as editable admin events (source
 * 'macro_seed', keyed by seedKey) so the team can adjust dates/times yearly
 * from the Admin Panel without a code deploy. Seeding uses $setOnInsert, so
 * edits made in Admin are never overwritten by a later boot.
 */

const { EconomicEvent, AppSettings } = require('./models');

const SEED_VERSION = '2026-2027-v1';

function etToUtc(year, month, day, hour, minute = 0) {
    // Approximate US Eastern → UTC (EDT=UTC-4 roughly Apr–Oct, EST=UTC-5 otherwise).
    const offset = (month >= 4 && month <= 10) ? 4 : 5;
    return new Date(Date.UTC(year, month - 1, day, hour + offset, minute, 0, 0));
}

const FOMC_DATES = {
    2026: [[1, 28], [3, 18], [4, 29], [6, 17], [7, 29], [9, 16], [10, 28], [12, 9]],
    2027: [[1, 27], [3, 17], [4, 28], [6, 16], [7, 28], [9, 22], [10, 27], [12, 8]],
};
const CPI_DATES = {
    2026: [[1, 13], [2, 11], [3, 11], [4, 10], [5, 12], [6, 10], [7, 14], [8, 12], [9, 11], [10, 13], [11, 10], [12, 10]],
    2027: [[1, 13], [2, 10], [3, 10], [4, 13], [5, 12], [6, 10], [7, 13], [8, 11], [9, 14], [10, 13], [11, 10], [12, 14]],
};
const NFP_DATES = {
    2026: [[1, 9], [2, 6], [3, 6], [4, 3], [5, 8], [6, 5], [7, 2], [8, 7], [9, 4], [10, 2], [11, 6], [12, 4]],
    2027: [[1, 8], [2, 5], [3, 5], [4, 2], [5, 7], [6, 4], [7, 2], [8, 6], [9, 3], [10, 1], [11, 5], [12, 3]],
};

function buildSeedEvents() {
    const events = [];
    const pad = (n) => String(n).padStart(2, '0');
    for (const [yearStr, dates] of Object.entries(FOMC_DATES)) {
        const year = Number(yearStr);
        for (const [month, day] of dates) {
            const dateKey = `${year}-${pad(month)}-${pad(day)}`;
            events.push({
                seedKey: `macro:FOMC:${dateKey}`,
                title: 'FOMC Rate Decision',
                type: 'macro',
                impact: 'high',
                startsAt: etToUtc(year, month, day, 14, 0),
                endsAt: null,
                allDay: false,
                coins: [],
                description: 'Federal Reserve interest-rate decision, statement and press conference (2:00 PM ET).',
                volatilityNote: 'FOMC decisions frequently trigger sharp BTC/ETH moves around the release and press conference.',
                details: { kind: 'FOMC', scheduleYear: year, timezone: 'America/New_York' },
                source: 'macro_seed',
                sourceUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
                isActive: true,
            });
        }
    }
    for (const [yearStr, dates] of Object.entries(CPI_DATES)) {
        const year = Number(yearStr);
        for (const [month, day] of dates) {
            const dateKey = `${year}-${pad(month)}-${pad(day)}`;
            events.push({
                seedKey: `macro:CPI:${dateKey}`,
                title: 'US CPI Release',
                type: 'macro',
                impact: 'high',
                startsAt: etToUtc(year, month, day, 8, 30),
                endsAt: null,
                allDay: false,
                coins: [],
                description: 'US Consumer Price Index inflation report from the Bureau of Labor Statistics (8:30 AM ET).',
                volatilityNote: 'CPI surprises move rate-cut expectations and often cause rapid BTC/ETH volatility.',
                details: { kind: 'CPI', scheduleYear: year, timezone: 'America/New_York' },
                source: 'macro_seed',
                sourceUrl: 'https://www.bls.gov/schedule/news_release/cpi.htm',
                isActive: true,
            });
        }
    }
    for (const [yearStr, dates] of Object.entries(NFP_DATES)) {
        const year = Number(yearStr);
        for (const [month, day] of dates) {
            const dateKey = `${year}-${pad(month)}-${pad(day)}`;
            events.push({
                seedKey: `macro:NFP:${dateKey}`,
                title: 'US Jobs Report (Nonfarm Payrolls)',
                type: 'macro',
                impact: 'high',
                startsAt: etToUtc(year, month, day, 8, 30),
                endsAt: null,
                allDay: false,
                coins: [],
                description: 'US Employment Situation / Nonfarm Payrolls report from the Bureau of Labor Statistics (8:30 AM ET).',
                volatilityNote: 'Jobs data shifts Fed policy expectations; expect elevated volatility across crypto majors.',
                details: { kind: 'NFP', scheduleYear: year, timezone: 'America/New_York' },
                source: 'macro_seed',
                sourceUrl: 'https://www.bls.gov/schedule/news_release/empsit.htm',
                isActive: true,
            });
        }
    }
    return events;
}

async function seedMacroSchedule({ force = false } = {}) {
    try {
        const existingFlag = await AppSettings.findOne({ key: 'macroScheduleSeedVersion' }).lean();
        if (!force && existingFlag?.value === SEED_VERSION) {
            return { ok: true, skipped: true, seeded: 0, version: SEED_VERSION };
        }
        const events = buildSeedEvents();
        let seeded = 0;
        for (const ev of events) {
            try {
                const res = await EconomicEvent.updateOne(
                    { seedKey: ev.seedKey },
                    { $setOnInsert: ev },
                    { upsert: true },
                );
                if (res?.upsertedCount) seeded += res.upsertedCount;
            } catch (err) {
                // Duplicate seedKey race or DB hiccup — log and continue with the rest.
                console.warn(`[MacroSeed] ${ev.seedKey} skipped: ${err.message}`);
            }
        }
        await AppSettings.findOneAndUpdate(
            { key: 'macroScheduleSeedVersion' },
            { $set: { value: SEED_VERSION } },
            { upsert: true },
        );
        console.log(`[MacroSeed] seeded ${seeded} macro event(s) (version ${SEED_VERSION})`);
        return { ok: true, skipped: false, seeded, total: events.length, version: SEED_VERSION };
    } catch (err) {
        console.error('[MacroSeed] failed to seed macro schedule:', err.message);
        return { ok: false, error: err.message };
    }
}

module.exports = {
    SEED_VERSION,
    buildSeedEvents,
    seedMacroSchedule,
};
