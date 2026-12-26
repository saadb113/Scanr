import { useRef } from 'react';
import { useTradingViewWidget } from '../../hooks/useTradingViewWidget';

// The free TradingView embed cannot draw exchange position lines. It stays
// available as a read-only chart mode behind the Scanr/TradingView toggle.
export default function TradingViewChart({ symbol, exchange = 'bybit', category = 'linear' }) {
  const containerRef = useRef(null);
  const isForex = exchange === 'oanda' || exchange === 'forex';
  const raw = String(symbol || '').toUpperCase();
  // OANDA symbols use BASE_QUOTE on Scanr; TradingView's OANDA feed uses
  // BASEQUOTE (e.g. OANDA:EURUSD, OANDA:XAUUSD).
  const tvSymbol = isForex ? raw.replace(/[^A-Z0-9]/g, '') : raw;
  useTradingViewWidget(containerRef, tvSymbol, {
    exchange: isForex ? 'OANDA' : (exchange === 'binance' ? 'BINANCE' : 'BYBIT'),
    suffix: isForex ? '' : (category === 'linear' ? '.P' : ''),
    interval: '5',
    withdateranges: false,
    allow_symbol_change: false,
  });

  return <div ref={containerRef} id="termTradingViewChart" className="term-tradingview-chart" />;
}
