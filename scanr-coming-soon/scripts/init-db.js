'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { neon } = require('@neondatabase/serverless');

const root = path.join(__dirname, '..');
const envPath = path.join(root, '.env');

// Support a local .env for `npm run db:init` without adding a dependency.
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Add it to scanr-coming-soon/.env or your shell environment.');
  process.exit(1);
}

(async () => {
  const sql = neon(process.env.DATABASE_URL);
  const schema = fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8');
  const statements = schema.split(';').map((statement) => statement.trim()).filter(Boolean);

  for (const statement of statements) {
    await sql.query(statement);
    console.log(`✓ ${statement.split('\n')[0].slice(0, 80)}`);
  }

  console.log('Database schema is ready.');
})().catch((error) => {
  console.error('Database setup failed:', error.message);
  process.exit(1);
});
