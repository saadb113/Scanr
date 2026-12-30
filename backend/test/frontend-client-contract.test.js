'use strict';

// SYS-21 frontend API client + AuthContext failure-handling contract.
// (No frontend test runner in this repo; verified together with `npm run lint` + `npm run build`.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', ...p), 'utf8');

test('SYS-21: api client has a hard timeout/abort path, auth-generation-scoped GET dedupe and global 401 sign-out event', () => {
    const client = src('api', 'client.js');
    assert.match(client, /DEFAULT_TIMEOUT_MS = 20000/);
    assert.match(client, /new AbortController\(\)/);
    assert.match(client, /setTimeout\(\(\) => \{ timedOut = true; controller\.abort\(\); \}/);
    assert.match(client, /signal: controller\.signal/);
    assert.match(client, /err\.code = timedOut \? 'TIMEOUT' : 'ABORTED'/);
    assert.match(client, /err\.code = 'NETWORK'/);
    assert.match(client, /clearTimeout\(timer\)/);
    // GET dedupe key includes the auth generation and API_BASE; reset clears it.
    assert.match(client, /const key = `\$\{generation\}\|\$\{API_BASE\}\|\$\{path\}`/);
    assert.match(client, /export function resetApiCache\(\)[\s\S]*?generation \+= 1;[\s\S]*?inflightGets\.clear\(\);/);
    // Global 401 event only for authenticated endpoints (not login/register failures).
    assert.match(client, /res\.status === 401 && !\/\^\\\/api\\\/auth\\\/\(login\|register\|session-check\)\/\.test\(path\)/);
    assert.match(client, /dispatchEvent\(new CustomEvent\('scanr:unauthorized'/);
});

test('SYS-21: AuthContext distinguishes 401 (sign out) from transient 5xx/network errors (retry + keep user), and resets the API cache on login/logout', () => {
    const auth = src('context', 'AuthContext.jsx');
    assert.match(auth, /if \(status === 401 \|\| status === 403\) \{ setUser\(null\); return; \}/);
    assert.match(auth, /for \(let attempt = 0; attempt < 3; attempt \+= 1\)/);
    assert.match(auth, /if \(attempt < 2\) \{ await wait\(400 \* \(attempt \+ 1\)\); continue; \}/);
    assert.match(auth, /if \(userRef\.current\) setUser\(userRef\.current\)/);
    assert.match(auth, /window\.addEventListener\('scanr:unauthorized'/);
    assert.match(auth, /api\.reset\(\)/);
    // The old behaviour (sign out on ANY rejected session-check) must be gone.
    assert.ok(!/if \(checkRes\.status === 'rejected'\) \{ setUser\(null\); return; \}/.test(auth));
});
