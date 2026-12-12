import { useEffect, useRef } from 'react';
import { useExternalScript } from '../utils/useExternalScript';

// Mounts a TradingView "Advanced Chart" widget into `containerRef` and tears
// it down (via widget.remove()) whenever the symbol/options change or the
// component unmounts. React Router doesn't force a full page reload between
// routes like the old multi-page app did, so without an explicit remove()
// here, navigating Terminal -> another route -> Terminal would stack up
// zombie TradingView iframes/containers.
//
// The free tv.js widget exposes no chart/event API, so changing the symbol
// means rebuilding it with the new options. `options` carries `exchange`
// (BYBIT/BINANCE) and `suffix` (.P for perpetuals) rather than a raw symbol;
// symbol changes always arrive from the page (terminal picker or order form),
// which keeps the chart and the order ticket on the same coin.
export function useTradingViewWidget(containerRef, symbol, options = {}) {
  const scriptReady = useExternalScript('https://s3.tradingview.com/tv.js');
  const widgetRef = useRef(null);
  const optionsKey = JSON.stringify(options || {});

  const { exchange = 'BYBIT', suffix = '', ...widgetOptions } = options;
  const tvSymbol = `${exchange}:${String(symbol || '').toUpperCase()}${suffix}`;

  useEffect(() => {
    if (!scriptReady || !window.TradingView || !containerRef.current || !symbol) return undefined;

    if (widgetRef.current) {
      try { widgetRef.current.remove(); } catch { /* ignore */ }
      widgetRef.current = null;
    }
    containerRef.current.innerHTML = '';

    widgetRef.current = new window.TradingView.widget({
      container_id: containerRef.current.id,
      symbol: tvSymbol,
      interval: '5',
      theme: 'dark',
      style: '1',
      locale: 'en',
      allow_symbol_change: false,
      hide_side_toolbar: false,
      toolbar_bg: '#131722',
      withdateranges: true,
      ...widgetOptions,
    });

    return () => {
      if (widgetRef.current) {
        try { widgetRef.current.remove(); } catch { /* ignore */ }
        widgetRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptReady, symbol, tvSymbol, optionsKey]);

  // Final safety net: remove the widget on unmount even if the effect above
  // didn't re-run (e.g. symbol never changed again before navigating away).
  useEffect(() => () => {
    if (widgetRef.current) {
      try { widgetRef.current.remove(); } catch { /* ignore */ }
      widgetRef.current = null;
    }
  }, []);
}
