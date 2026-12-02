'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist');
const publicDir = path.join(root, 'public');

const staticFiles = [
  'index.html',
  'features.html',
  'about.html',
  'privacy.html',
  'admin.html',
  'styles.css',
  'app.js',
  'admin.css',
  'admin.js',
  'site-config.js',
];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const file of staticFiles) {
  fs.copyFileSync(path.join(root, file), path.join(out, file));
}

for (const entry of fs.readdirSync(publicDir, { withFileTypes: true })) {
  fs.cpSync(path.join(publicDir, entry.name), path.join(out, entry.name), { recursive: true });
}

console.log(`Static build ready: ${staticFiles.length} files plus public assets in dist/`);
