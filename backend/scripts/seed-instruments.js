'use strict';

// Seed the Instrument registry without touching app runtime settings.
// Usage: node scripts/seed-instruments.js [--overwrite]
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectDB } = require('../db');
const instruments = require('../instruments');

(async () => {
    const overwrite = process.argv.includes('--overwrite');
    await connectDB();
    const result = await instruments.seedInstruments({ overwrite });
    const total = await mongoose.connection.collection('instruments').countDocuments();
    console.log(`Instrument seed complete (${overwrite ? 'overwrite' : 'insert-only'}):`, result, `total=${total}`);
    await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
