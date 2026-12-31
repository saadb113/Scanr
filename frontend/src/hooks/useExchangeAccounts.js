import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

// Loads the trading accounts available to this user for one market mode:
// the connected live exchange (Binance Live or OANDA Live) and/or the user's
// own Scanr Demo (paper) account. The active account is stored per user in
// Settings.activeAccount, so the Terminal and Bots page share the same choice.
//
// TERM-18: switching is pending until the backend confirms. The previous
// account stays active (and order placement is gated by `switching`) until
// the settings write + reload verify the new account; a failed switch keeps
// the old account and surfaces `switchError`. Polls never overwrite a newer
// selection: loads are sequence-numbered and skipped while switching.
export function useExchangeAccounts(mode = 'crypto') {
  const [state, setState] = useState({ loading: true, active: '', accounts: [], connections: {}, needsSelection: false });
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const loadSeq = useRef(0);
  const switchingRef = useRef(false);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const d = await api.get(`/api/trading-accounts?mode=${mode === 'forex' ? 'forex' : 'crypto'}`);
      if (seq !== loadSeq.current || switchingRef.current) return null;
      const next = {
        loading: false,
        active: d?.active || '',
        accounts: Array.isArray(d?.accounts) ? d.accounts : [],
        connections: d?.connections || {},
        needsSelection: Boolean(d?.needsSelection),
      };
      setState(next);
      return next;
    } catch {
      if (seq === loadSeq.current) setState((prev) => ({ ...prev, loading: false }));
      return null;
    }
  }, [mode]);

  useEffect(() => {
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 20000);
    return () => clearInterval(id);
  }, [load]);

  const selectAccount = useCallback(async (id) => {
    if (!id || switchingRef.current) return false;
    switchingRef.current = true;
    setSwitching(true);
    setSwitchError('');
    try {
      await api.post('/api/settings', { activeAccount: id, activeAccountMode: mode === 'forex' ? 'forex' : 'crypto' });
      // Verify against the backend before treating the switch as done.
      loadSeq.current += 1;
      const d = await api.get(`/api/trading-accounts?mode=${mode === 'forex' ? 'forex' : 'crypto'}`);
      if ((d?.active || '') !== id) {
        throw new Error('The account switch was not confirmed by the server. Your previous account is still active.');
      }
      setState({
        loading: false,
        active: d.active,
        accounts: Array.isArray(d?.accounts) ? d.accounts : [],
        connections: d?.connections || {},
        needsSelection: Boolean(d?.needsSelection),
      });
      return true;
    } catch (e) {
      setSwitchError(e?.message || 'Account switch failed. Your previous account is still active.');
      return false;
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  }, [mode]);

  const activeAccount = state.accounts.find((account) => account.id === state.active) || null;

  return {
    loaded: !state.loading,
    loading: state.loading,
    switching,
    switchError,
    accounts: state.accounts,
    selectedAccountId: state.active,
    needsSelection: Boolean(state.needsSelection),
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
