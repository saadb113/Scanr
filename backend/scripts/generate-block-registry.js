'use strict';

// STRAT-20: generate backend/utils/blockRegistry.json from the canonical
// frontend catalogue (frontend/src/utils/strategyBlocks.js BLOCK_DEFS).
// Run after any block/param/default change:
//   node backend/scripts/generate-block-registry.js
// A contract test asserts the committed JSON matches the catalogue.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
  const cataloguePath = path.join(__dirname, '..', '..', 'frontend', 'src', 'utils', 'strategyBlocks.js');
  const { BLOCK_DEFS, PINE_UNSUPPORTED_BLOCKS } = await import(pathToFileURL(cataloguePath).href);
  const unsupported = new Set(PINE_UNSUPPORTED_BLOCKS || []);
  const out = {};
  for (const [type, def] of Object.entries(BLOCK_DEFS)) {
    out[type] = {
      label: def.label,
      category: def.category,
      zones: def.zones || [],
      defaults: def.defaults || {},
      pineSupported: !unsupported.has(type),
      params: (def.params || []).map((param) => {
        const entry = { key: param.key, label: param.label, type: param.type };
        if (param.min !== undefined) entry.min = param.min;
        if (param.max !== undefined) entry.max = param.max;
        if (param.step !== undefined) entry.step = param.step;
        if (param.options !== undefined) entry.options = param.options;
        return entry;
      }),
    };
  }
  const target = path.join(__dirname, '..', 'utils', 'blockRegistry.json');
  fs.writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`Wrote ${Object.keys(out).length} blocks to ${target}`);
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
