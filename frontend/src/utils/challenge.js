// Shared helpers for the Funded Account Challenge pages.
// Kept dependency-free and timezone-safe for YYYY-MM-DD challenge dates.

export const DAY_MS = 86400000;

export function dateKeyToUtc(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || '').trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const ms = Date.UTC(y, m - 1, d);
  const date = new Date(ms);
  // Reject overflow dates such as Feb 31, which Date.UTC silently rolls over.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return ms;
}

export function todayKeyUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function formatDateKey(key, opts = {}) {
  const ms = dateKeyToUtc(key);
  if (ms == null) return key || '—';
  try {
    return new Date(ms).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
      ...opts,
    });
  } catch {
    return String(key || '—');
  }
}

export function daysLeftFor(challenge, now = Date.now()) {
  const start = dateKeyToUtc(challenge?.startDate);
  if (start == null) return 0;
  const duration = Math.max(1, Number(challenge?.durationDays) || 30);
  return Math.max(0, Math.ceil((start + duration * DAY_MS - now) / DAY_MS));
}

export function deadlineFor(challenge) {
  const start = dateKeyToUtc(challenge?.startDate);
  if (start == null) return null;
  return start + Math.max(1, Number(challenge?.durationDays) || 30) * DAY_MS;
}

export function hasChallengeStarted(challenge, now = Date.now()) {
  const start = dateKeyToUtc(challenge?.startDate);
  return start == null || now >= start;
}

export function isChallengeExpired(challenge, now = Date.now()) {
  const deadline = deadlineFor(challenge);
  return deadline != null && now >= deadline;
}

export function fmtMoney(n, digits = 0) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtSignedMoney(n, digits = 2) {
  const v = Number(n) || 0;
  return `${v < 0 ? '-' : '+'}$${Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtPrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return v.toPrecision(6).replace(/0+$/, '').replace(/\.$/, '');
}

// The backend is the sole authority on pass/fail (CHAL-14): it evaluates
// equity drawdown chronologically and locks the verdict. The frontend only
// displays that verdict, plus an at-risk hint from backend metrics. Boundary
// semantics (shared with backend): reaching OR exceeding a drawdown limit
// fails; reaching the profit target passes.
export function challengeStatus(challenge, now = Date.now()) {
  if (!challenge) return 'active';
  if (challenge.status === 'passed' || challenge.status === 'failed') return challenge.status;
  if (isChallengeExpired(challenge, now)) return 'failed';
  const accountSize = Number(challenge.accountSize) || 0;
  const maxDD = accountSize * (Number(challenge.maxTotalDrawdownPct) || 0) / 100;
  const maxDayDD = accountSize * (Number(challenge.maxDailyDrawdownPct) || 0) / 100;
  const totalUsed = maxDD > 0 ? -Math.min(0, Number(challenge.totalDrawdown) || 0) / maxDD : 0;
  const dailyUsed = maxDayDD > 0 ? -Math.min(0, Number(challenge.dailyDrawdown) || 0) / maxDayDD : 0;
  if (totalUsed > 0.7 || dailyUsed > 0.7) return 'at-risk';
  return 'on-track';
}

// Rules lock once trading starts or the challenge ends (CHAL-05); only the
// title stays editable. Mirrors the backend PUT guard.
export function rulesLocked(challenge) {
  if (!challenge) return false;
  return challenge.status === 'passed' || challenge.status === 'failed'
    || challenge.hasTrades === true
    || (Number(challenge.tradesCount) || 0) > 0;
}

// Precise rule labels, shared everywhere the rules are shown (CHAL-08/09).
export const DAILY_DD_LABEL = 'Max daily drawdown (equity, from day-start UTC)';
export const TOTAL_DD_LABEL = 'Max total drawdown (static, from starting balance)';

export function validateChallengeForm(form) {
  const accountSize = Number(form.accountSize);
  if (!Number.isFinite(accountSize) || accountSize <= 0) return 'Enter a valid account size.';
  const profitTargetPct = Number(form.profitTargetPct);
  if (!Number.isFinite(profitTargetPct) || profitTargetPct <= 0 || profitTargetPct > 10000) {
    return 'Profit target must be a positive percentage.';
  }
  const maxDailyDrawdownPct = Number(form.maxDailyDrawdownPct);
  if (!Number.isFinite(maxDailyDrawdownPct) || maxDailyDrawdownPct <= 0 || maxDailyDrawdownPct > 100) {
    return 'Max daily drawdown must be between 0 and 100%.';
  }
  const maxTotalDrawdownPct = Number(form.maxTotalDrawdownPct);
  if (!Number.isFinite(maxTotalDrawdownPct) || maxTotalDrawdownPct <= 0 || maxTotalDrawdownPct > 100) {
    return 'Max total drawdown must be between 0 and 100%.';
  }
  if (!dateKeyToUtc(form.startDate)) return 'Choose a valid start date.';
  const durationDays = Number(form.durationDays);
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
    return 'Duration must be a whole number of days (1–3650).';
  }
  return '';
}

export function emptyChallengeForm() {
  return {
    title: 'My Challenge',
    accountSize: '',
    profitTargetPct: '10',
    maxDailyDrawdownPct: '5',
    maxTotalDrawdownPct: '10',
    startDate: todayKeyUtc(),
    durationDays: '30',
  };
}

export function formFromChallenge(challenge) {
  return {
    title: challenge?.title || 'My Challenge',
    accountSize: String(challenge?.accountSize ?? ''),
    profitTargetPct: String(challenge?.profitTargetPct ?? 10),
    maxDailyDrawdownPct: String(challenge?.maxDailyDrawdownPct ?? 5),
    maxTotalDrawdownPct: String(challenge?.maxTotalDrawdownPct ?? 10),
    startDate: challenge?.startDate || todayKeyUtc(),
    durationDays: String(challenge?.durationDays ?? 30),
  };
}

// Shared status presentation for challenge cards, the summary page and the
// chart header. `pill` maps to the bt-status-pill colour modifiers.
export const CHALLENGE_STATUS_META = {
  'on-track': { label: 'On Track', icon: 'fa-circle-check', pill: 'in-progress' },
  'at-risk': { label: 'At Risk', icon: 'fa-triangle-exclamation', pill: 'paused' },
  passed: { label: 'Passed', icon: 'fa-trophy', pill: 'completed' },
  failed: { label: 'Failed', icon: 'fa-circle-xmark', pill: 'failed' },
};

// Account balance after closed trades (challenges are virtual funded accounts).
export function challengeBalance(challenge) {
  return (Number(challenge?.accountSize) || 0) + (Number(challenge?.totalPnl) || 0);
}

// Profit target / drawdown limits in USD for a challenge.
export function challengeLimits(challenge) {
  const size = Number(challenge?.accountSize) || 0;
  return {
    size,
    target: size * (Number(challenge?.profitTargetPct) || 0) / 100,
    maxDailyDD: size * (Number(challenge?.maxDailyDrawdownPct) || 0) / 100,
    maxTotalDD: size * (Number(challenge?.maxTotalDrawdownPct) || 0) / 100,
  };
}

// Net unrealised PnL matching the backend cost model (0.05% taker fee per
// side; funding excluded from the live estimate). Returns null when there is
// no price — missing data must never render as $0 (CHAL-15).
export function unrealisedPnl(trade, price) {
  const cur = Number(price);
  const entry = Number(trade?.entryPrice) || 0;
  if (!Number.isFinite(cur) || cur <= 0 || entry <= 0) return null;
  const dir = trade.side === 'long' ? 1 : -1;
  const notional = (Number(trade.quantity) || 0) * (Number(trade.leverage) || 1);
  const gross = ((cur - entry) / entry) * notional * dir;
  const fees = 0.0005 * notional + 0.0005 * notional * (cur / entry);
  return Math.max(-(Number(trade.quantity) || 0), gross - fees);
}
