import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';

// Scanr now trades only on Binance. This hook loads the single Binance store
// and keeps the legacy return shape (exchange/accounts/bybitCreds…) so the
// Terminal and related trading components can stay unchanged.
export function useExchangeAccounts() {
  const [binance, setBinance] = useState({});
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const n = await api.get('/api/binance-store').catch(() => ({}));
      setBinance(n && typeof n === 'object' ? n : {});
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const binanceConnected = Boolean(binance.connected);
  const binanceTestnet = binance.testnet !== false;

  const accounts = binanceConnected ? [{
    id: `binance:${binanceTestnet ? 'testnet' : 'mainnet'}`,
    exchange: 'binance',
    env: binanceTestnet ? 'testnet' : 'mainnet',
    label: `Binance · ${binanceTestnet ? 'Demo' : 'Live'}`,
  }] : [];
  const selectedAccountId = accounts[0]?.id || '';

  const selectAccount = useCallback(async () => {
    api.post('/api/settings', { defaultExchange: 'binance' }).catch(() => {});
  }, []);

  return {
    loaded,
    bybit: {},
    binance,
    exchange: 'binance',
    accounts,
    selectedAccountId,
    selectAccount,
    bybitEnv: 'mainnet',
    bybitCreds: { apiKey: '', apiSecret: '', env: 'mainnet' },
    hasBybit: false,
    binanceConnected,
    binanceTestnet,
    clockOffset: 0,
    refresh: load,
  };
}
