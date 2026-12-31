// TERM-07: one idempotency key per order intent. The key is derived from the
// order fingerprint and kept in localStorage, so a timeout retry, a double
// click, or a second tab submitting the same order reuses the same key and
// the backend replays the original result instead of placing a duplicate.
// Changing any order field changes the fingerprint and mints a fresh key.
// The key is cleared only on a definitive outcome (success or rejection);
// on timeout/unknown outcome it is retained for the retry.

const PREFIX = 'scanr-order-intent:';

export function intentFingerprint(parts) {
  return Object.keys(parts || {})
    .sort()
    .map((k) => `${k}=${parts[k] ?? ''}`)
    .join('|');
}

function newKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `intent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getOrCreateIntentKey(scope, fingerprint) {
  const storageKey = `${PREFIX}${scope}:${fingerprint}`;
  try {
    const existing = localStorage.getItem(storageKey);
    if (existing) return existing;
    const key = newKey();
    localStorage.setItem(storageKey, key);
    return key;
  } catch {
    return newKey();
  }
}

export function clearIntentKey(scope, fingerprint) {
  try {
    localStorage.removeItem(`${PREFIX}${scope}:${fingerprint}`);
  } catch { /* storage unavailable */ }
}

// Timeout / network failure / explicit unknown-outcome: the order may have
// been placed. The UI must say so and keep the intent key for a safe retry.
export function isUnknownOutcome(error) {
  return Boolean(
    error?.data?.unknownOutcome
    || error?.code === 'TIMEOUT'
    || error?.code === 'NETWORK'
    || error?.status === 0
    || error?.status === 409,
  );
}

export const UNKNOWN_OUTCOME_MESSAGE = 'Outcome unknown — the order may already have been placed. Check your positions/orders before retrying. Retrying the same order is safe: it will not duplicate.';
