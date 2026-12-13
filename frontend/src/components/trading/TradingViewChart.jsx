import { useRef } from 'react';
import { useTradingViewWidget } from '../../hooks/useTradingViewWidget';

// The free TradingView embed cannot draw exchange position lines. It stays
// available as a read-only chart mode behind the Scanr/TradingView toggle.
export default function TradingViewChart({ symbol, exchange = 'bybit', category = 'linear' }) {
  const containerRef = useRef(null);
  useTradingViewWidget(containerRef, symbol, {
    autosize: true,
    exchange: exchange === 'binance' ? 'BINANCE' : 'BYBIT',
    suffix: category === 'linear' ? '.P' : '',
    interval: '5',
    withdateranges: false,
    allow_symbol_change: false,
  });

  return <div ref={containerRef} id="termTradingViewChart" className="term-tradingview-chart" />;
}
