import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { syncBybitClock } from '../utils/bybit';

// Loads both exchange stores and exposes one selected terminal account.
// Bybit keeps live/demo keys in one document; Binance stores a single
// encrypted key with a testnet flag.
export function useExchangeAccounts() {
  const [bybit, setBybit] = useState({});
  const [binance, setBinance] = useState({});
  const [exchange, setExchange] = useState('bybit');
  const [loaded, setLoaded] = useState(false);
  const clockOffsetRef = useRef(0);
  const initializedRef = useRef(false);

  const load = useCallback(async () => {
    const [bybitStore, binanceStore, settings, offset] = await Promise.all([
      api.get('/api/bybit-store').catch(() => ({})),
      api.get('/api/binance-store').catch(() => ({})),
      api.get('/api/settings').catch(() => ({})),
      syncBybitClock(),
    ]);
    const b = bybitStore && typeof bybitStore === 'object' ? bybitStore : {};
    const n = binanceStore && typeof binanceStore === 'object' ? binanceStore : {};
    setBybit(b);
    setBinance(n);
    clockOffsetRef.current = offset;

    if (!initializedRef.current) {
      initializedRef.current = true;
      const bybitConnected = Boolean(b.mainnet?.apiKey || b.testnet?.apiKey);
      const binanceConnected = Boolean(n.connected);
      const preferred = settings?.defaultExchange === 'binance' ? 'binance' : 'bybit';
      if (preferred === 'binance' && binanceConnected) setExchange('binance');
      else if (bybitConnected) setExchange('bybit');
      else if (binanceConnected) setExchange('binance');
      else setExchange('bybit');
    }
    setLoaded(true);
  }, []);

  useEffect(() => { load(); }, [load]);

  const storedBybitEnv = bybit.activeEnv || 'mainnet';
  const bybitEnv = bybit[storedBybitEnv]?.apiKey
    ? storedBybitEnv
    : bybit.testnet?.apiKey
      ? 'testnet'
      : bybit.mainnet?.apiKey
        ? 'mainnet'
        : storedBybitEnv;
  const bybitCreds = { ...(bybit[bybitEnv] || {}), env: bybitEnv };
  const hasBybit = Boolean(bybitCreds.apiKey && bybitCreds.apiSecret);
  const binanceConnected = Boolean(binance.connected);
  const binanceTestnet = binance.testnet !== false;

  const accounts = [];
  if (bybit.mainnet?.apiKey) accounts.push({ id: 'bybit:mainnet', exchange: 'bybit', env: 'mainnet', label: 'Bybit · Live' });
  if (bybit.testnet?.apiKey) accounts.push({ id: 'bybit:testnet', exchange: 'bybit', env: 'testnet', label: 'Bybit · Demo' });
  if (binanceConnected) {
    accounts.push({
      id: `binance:${binanceTestnet ? 'testnet' : 'mainnet'}`,
      exchange: 'binance',
      env: binanceTestnet ? 'testnet' : 'mainnet',
      label: `Binance · ${binanceTestnet ? 'Demo' : 'Live'}`,
    });
  }

  const selectedAccountId = exchange === 'binance'
    ? accounts.find((a) => a.exchange === 'binance')?.id || ''
    : accounts.find((a) => a.exchange === 'bybit' && a.env === bybitEnv)?.id || '';

  const selectAccount = useCallback(async (id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) return;
    if (account.exchange === 'bybit') {
      setExchange('bybit');
      if (account.env !== storedBybitEnv) {
        setBybit((prev) => ({ ...prev, activeEnv: account.env }));
        await api.post('/api/bybit-store', { activeEnv: account.env }).catch(() => {});
      }
    } else {
      setExchange('binance');
    }
    api.post('/api/settings', { defaultExchange: account.exchange }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts.map((a) => a.id).join(','), storedBybitEnv]);

  return {
    loaded,
    bybit,
    binance,
    exchange,
    accounts,
    selectedAccountId,
    selectAccount,
    bybitEnv,
    bybitCreds,
    hasBybit,
    binanceConnected,
    binanceTestnet,
    clockOffset: clockOffsetRef.current,
    refresh: load,
  };
}
