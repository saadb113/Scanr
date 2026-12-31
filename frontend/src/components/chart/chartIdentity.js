// CHART-01/02: async chart work is tied to the identity generation it was
// started for. Switching symbol/timeframe/exchange/category bumps the
// generation; completions from older generations are discarded and must
// not touch busy/hasMore flags belonging to the current chart.

export function chartIdentityKey({ exchange, category, testnet, symbol, timeframe }) {
  return [exchange || '', category || '', testnet ? 'testnet' : 'live', symbol || '', timeframe || ''].join('|');
}

export function createGenerationGuard() {
  let generation = 0;
  let identity = '';
  return {
    // Returns the new generation when identity changed, else current.
    bump(nextIdentity) {
      if (nextIdentity !== identity) {
        identity = nextIdentity;
        generation += 1;
      }
      return generation;
    },
    current() { return generation; },
    identity() { return identity; },
    isCurrent(gen) { return gen === generation; },
  };
}

// Poll merge: incoming wins per timestamp, but only within the same
// generation — callers check the guard before merging. Kept pure so the
// out-of-order poll behaviour is unit-testable.
export function mergePollCandles(existing, latest) {
  const byTime = new Map();
  for (const c of existing || []) byTime.set(c.time, c);
  for (const c of latest || []) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
