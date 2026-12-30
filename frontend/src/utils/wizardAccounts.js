// BOT-48/BOT-49: deploy-wizard account selection rules, kept pure so they can
// be unit-tested. The wizard must only ever offer accounts that match the
// bot's venue (plus Scanr Demo paper and, for strategy bots, explicit
// alert-only), DCA must default to paper when available, and the review step
// must state the execution mode in plain language.

export const ALERT_ONLY_ID = 'alert-only';

export function buildAccounts(binance, oanda, demo) {
  const list = [];
  if (binance?.connected) list.push({ id: 'binance:mainnet', exchange: 'binance', kind: 'live', label: 'Binance Live', hint: 'Real funds · Binance USD-M futures' });
  if (oanda?.connected) list.push({ id: 'oanda:live', exchange: 'oanda', kind: 'live', label: 'OANDA Live', hint: 'Real funds · OANDA forex & metals' });
  if (demo?.connected) list.push({ id: 'demo:paper', exchange: 'demo', kind: 'demo', label: 'Scanr Demo', hint: 'Paper trading · virtual balance' });
  return list;
}

// Accounts that may execute on a venue: that venue's live account + demo paper.
// A cross-venue live account is never offered.
export function accountsForVenue(accounts, venue) {
  const v = venue === 'oanda' ? 'oanda' : 'binance';
  return (accounts || []).filter((a) => a.exchange === v || a.exchange === 'demo');
}

export function alertOnlyOption() {
  return { id: ALERT_ONLY_ID, exchange: 'alert', kind: 'alert', label: 'Alert only', hint: 'No orders are placed — signals are logged only' };
}

// Strategy wizard options: venue-matched accounts + explicit alert-only.
export function strategyAccountOptions(accounts, isForex) {
  return [...accountsForVenue(accounts, isForex ? 'oanda' : 'binance'), alertOnlyOption()];
}

// BOT-49: paper first. Live is only ever an explicit pick.
export function defaultDcaAccountId(accounts, venue) {
  const options = accountsForVenue(accounts, venue);
  const demo = options.find((a) => a.kind === 'demo');
  if (demo) return demo.id;
  return options[0]?.id || '';
}

// Resolve the DCA execution account from the user's pick, falling back to the
// paper-first default. A stale/cross-venue pick can never execute.
export function resolveDcaAccount(accounts, venue, chosenId) {
  const options = accountsForVenue(accounts, venue);
  const chosen = options.find((a) => a.id === chosenId);
  if (chosen) return chosen;
  const fallbackId = defaultDcaAccountId(accounts, venue);
  return options.find((a) => a.id === fallbackId) || null;
}

// Plain-language execution mode for the review step.
export function executionModeLabel(account) {
  if (!account || account.kind === 'alert' || account.id === ALERT_ONLY_ID) return 'Alert only — no orders';
  if (account.kind === 'demo') return 'Demo paper — Scanr Demo (virtual funds)';
  if (account.exchange === 'oanda') return 'Live on OANDA — real funds';
  return 'Live on Binance — real funds';
}
