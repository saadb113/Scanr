import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';

// Loads the trading accounts available to this user for one market mode:
// the connected live exchange (Binance Live or OANDA Live) and/or the user's
// own Scanr Demo (paper) account. The active account is stored per user in
// Settings.activeAccount, so the Terminal and Bots page share the same choice.
export function useExchangeAccounts(mode = 'crypto') {
  const [state, setState] = useState({ loading: true, active: '', accounts: [], connections: {} });

  const load = useCallback(async () => {
    try {
      const d = await api.get(`/api/trading-accounts?mode=${mode === 'forex' ? 'forex' : 'crypto'}`);
      setState({
        loading: false,
        active: d?.active || '',
        accounts: Array.isArray(d?.accounts) ? d.accounts : [],
        connections: d?.connections || {},
      });
    } catch {
      setState((prev) => ({ ...prev, loading: false }));
    }
  }, [mode]);

  useEffect(() => {
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 20000);
    return () => clearInterval(id);
  }, [load]);

  const selectAccount = useCallback(async (id) => {
    if (!id) return;
    setState((prev) => ({ ...prev, active: id }));
    await api.post('/api/settings', { activeAccount: id }).catch(() => {});
    await load();
  }, [load]);

  const activeAccount = state.accounts.find((account) => account.id === state.active) || null;

  return {
    loaded: !state.loading,
    accounts: state.accounts,
    selectedAccountId: state.active,
    activeAccount,
    connections: state.connections,
    selectAccount,
    refresh: load,
    // Legacy shape kept for components that still read these fields.
    exchange: mode === 'forex' ? 'oanda' : 'binance',
    bybit: {},
    bybitCreds: { apiKey: '', apiSecret: '', env: 'mainnet' },
    hasBybit: false,
    binanceConnected: Boolean(state.connections.binance),
    binanceTestnet: false,
    clockOffset: 0,
  };
}
