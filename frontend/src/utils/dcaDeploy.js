// DCA-25: pure helpers for the DCA quick-deploy modal / wizard so preview
// labels, validation and post-deploy messaging match what actually deployed
// on every venue. Kept dependency-free for unit tests.

export function currencyForVenue(venue) {
  return venue === 'oanda' ? 'USD' : 'USDT';
}

export function accountLabel(exchangeAccount) {
  const a = String(exchangeAccount || '');
  if (a.startsWith('demo')) return 'Scanr Demo (paper)';
  if (a === 'oanda:live') return 'OANDA Live';
  if (a === 'binance:mainnet') return 'Binance Live';
  return a || 'the selected account';
}

// Message built ONLY from the backend response: explicit outcome, the
// account the bot actually saved, whether a deal is open, and any warning.
export function deployOutcomeMessage(res, requestedAccount = '') {
  const bot = res?.bot || {};
  const account = accountLabel(bot.exchangeAccount || requestedAccount);
  const symbol = bot.symbol || 'DCA';
  const warning = res?.warning ? ` Warning: ${res.warning}` : '';
  switch (res?.outcome) {
    case 'deal_opened':
      return `DCA bot deployed on ${account} — deal opened for ${symbol}${res.activeDeal?.pendingSafety ? ', first safety order resting' : ''}.${warning}`;
    case 'waiting_trigger':
      return `DCA bot deployed on ${account} — waiting for the entry trigger on ${symbol}; no deal opened yet.${warning}`;
    case 'cooldown': {
      const until = res.nextDealAt || bot.nextDealAt;
      return `DCA bot deployed on ${account} — in cooldown${until ? ` until ${new Date(until).toLocaleString('en-GB')}` : ''}; no deal opened yet.${warning}`;
    }
    case 'deal_opening':
      return `DCA bot deployed on ${account} — base order for ${symbol} is being reconciled; check the bot in a few seconds.${warning}`;
    case 'error':
      return `DCA bot saved on ${account} but could not start: ${res.error || 'unknown error'} It is kept in error state for inspection/retry.`;
    default:
      return res?.activeDeal
        ? `DCA bot deployed on ${account} — deal opened for ${symbol}.${warning}`
        : `DCA bot deployed on ${account} — running, no deal opened yet.${warning}`;
  }
}

export const PRICE_STALE_MS = 30000;

// A live preview price older than PRICE_STALE_MS (and not manually entered)
// is stale: preview maths may no longer match the market.
export function priceIsStale(priceAt, now = Date.now(), manual = false) {
  if (manual) return false;
  if (!priceAt) return true;
  return now - priceAt > PRICE_STALE_MS;
}

export const OANDA_USD_SYMBOLS = new Set(['EUR_USD', 'GBP_USD', 'AUD_USD', 'NZD_USD', 'XAU_USD', 'XAG_USD']);
export function symbolValidForVenue(symbol, venue) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (venue === 'oanda') return OANDA_USD_SYMBOLS.has(sym);
  return /^[A-Z0-9]+(USDT|USDC)$/.test(sym);
}
