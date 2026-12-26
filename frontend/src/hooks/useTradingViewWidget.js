import { useEffect, useRef, useState } from 'react';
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
//
// Sizing: tv.js's autosize mode can leave the embedded chart stuck at its
// ~300px default iframe size on phones (small viewport, browser chrome
// settling, or remounting after a hidden tab), leaving dead space to the
// right and below the chart. We therefore measure the container and always
// build the widget with explicit pixel dimensions, rebuilding once the size
// settles after a resize or after the container returns from display:none.
export function useTradingViewWidget(containerRef, symbol, options = {}) {
  const scriptReady = useExternalScript('https://s3.tradingview.com/tv.js');
  const widgetRef = useRef(null);
  const optionsKey = JSON.stringify(options || {});

  const { exchange = 'BYBIT', suffix = '', ...widgetOptions } = options;
  const tvSymbol = `${exchange}:${String(symbol || '').toUpperCase()}${suffix}`;

  const [box, setBox] = useState({ w: 0, h: 0 });
  const [settled, setSettled] = useState({ w: 0, h: 0 });

  // Observe the real pixel box of the chart container.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    let raf = 0;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(measure);
      });
      observer.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [containerRef]);

  // Debounce size changes: a drag or mobile URL bar moving should rebuild the
  // chart once, at its final size, not on every frame. Going to 0x0 (hidden
  // behind the mobile ticket page) resets settled so returning rebuilds fresh.
  useEffect(() => {
    if (!box.w || !box.h) {
      setSettled((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      return undefined;
    }
    const timer = setTimeout(() => {
      setSettled((prev) => (prev.w === box.w && prev.h === box.h ? prev : { w: box.w, h: box.h }));
    }, 180);
    return () => clearTimeout(timer);
  }, [box.w, box.h]);

  useEffect(() => {
    if (!scriptReady || !window.TradingView || !containerRef.current || !symbol || !settled.w || !settled.h) return undefined;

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
      hide_side_toolbar: typeof window !== 'undefined' && window.innerWidth < 720,
      toolbar_bg: '#11141a',
      withdateranges: true,
      ...widgetOptions,
      autosize: false,
      width: settled.w,
      height: settled.h,
    });

    return () => {
      if (widgetRef.current) {
        try { widgetRef.current.remove(); } catch { /* ignore */ }
        widgetRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptReady, symbol, tvSymbol, optionsKey, settled.w, settled.h]);

  // Final safety net: remove the widget on unmount even if the effect above
  // didn't re-run (e.g., symbol never changed again before navigating away).
  useEffect(() => () => {
    if (widgetRef.current) {
      try { widgetRef.current.remove(); } catch { /* ignore */ }
      widgetRef.current = null;
    }
  }, []);
}
