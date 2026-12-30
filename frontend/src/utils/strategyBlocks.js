'use strict';

// Strategy Builder block catalog shared by the builder, Copilot helpers and the
// DCA bot entry-trigger builder. Pure data: labels, icons, categories, defaults,
// parameter schemas and summary formatters.

export const TIMEZONE_OPTIONS = [
  { value: 'UTC', label: 'UTC' },
  { value: 'Asia/Karachi', label: 'Karachi · PKT' },
  { value: 'Asia/Dubai', label: 'Dubai · GST' },
  { value: 'Asia/Kolkata', label: 'Kolkata · IST' },
  { value: 'Asia/Singapore', label: 'Singapore · SGT' },
  { value: 'Asia/Tokyo', label: 'Tokyo · JST' },
  { value: 'Europe/London', label: 'London · GMT/BST' },
  { value: 'Europe/Berlin', label: 'Berlin · CET' },
  { value: 'America/New_York', label: 'New York · ET' },
  { value: 'America/Chicago', label: 'Chicago · CT' },
  { value: 'America/Los_Angeles', label: 'Los Angeles · PT' },
  { value: 'Australia/Sydney', label: 'Sydney · AET' },
];
export const timezoneLabel = (value) => (
  TIMEZONE_OPTIONS.find((option) => option.value === value)?.label
  || value
  || 'Karachi · PKT'
);

export const BLOCK_DEFS = {
  RSI: {
    label: 'RSI Value', icon: '📈', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, condition: '<', value: 30 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 500 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['<', '>', '=', '<=', '>='] },
      { key: 'value', label: 'Value', type: 'number', min: 0, max: 100 },
    ],
    summary: (p) => `RSI(${p.period}) ${p.condition} ${p.value}`,
  },
  RSI_CROSS: {
    label: 'RSI Cross', icon: '📈', category: 'INDICATORS', zones: ['conditions'],
    defaults: { period: 14, level: 50, direction: 'cross_above' },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 500 },
      { key: 'level', label: 'Level', type: 'number', min: 0, max: 100 },
      { key: 'direction', label: 'Direction', type: 'select', options: ['cross_above', 'cross_below'] },
    ],
    summary: (p) => `RSI(${p.period}) crosses ${p.direction === 'cross_above' ? 'above' : 'below'} ${p.level}`,
  },
  MACD_CROSS: {
    label: 'MACD Cross', icon: '📊', category: 'INDICATORS', zones: ['conditions'],
    defaults: { direction: 'bullish' },
    params: [{ key: 'direction', label: 'Direction', type: 'select', options: ['bullish', 'bearish'] }],
    summary: (p) => `MACD Cross ${p.direction}`,
  },
  MACD_HIST: {
    label: 'MACD Histogram', icon: '📊', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { condition: 'above' },
    params: [{ key: 'condition', label: 'Histogram', type: 'select', options: ['above', 'below'] }],
    summary: (p) => `MACD Hist ${p.condition} zero`,
  },
  EMA_CROSS: {
    label: 'MA Cross', icon: '〰', category: 'INDICATORS', zones: ['conditions'],
    defaults: { maType: 'EMA', fastPeriod: 12, slowPeriod: 26, direction: 'above' },
    params: [
      { key: 'maType', label: 'MA Type', type: 'select', options: ['EMA', 'SMA'] },
      { key: 'fastPeriod', label: 'Fast Period', type: 'number', min: 1, max: 500 },
      { key: 'slowPeriod', label: 'Slow Period', type: 'number', min: 1, max: 500 },
      { key: 'direction', label: 'Fast MA is', type: 'select', options: ['above', 'below'] },
    ],
    summary: (p) => `${p.maType || 'EMA'}(${p.fastPeriod}) ${p.direction} ${p.maType || 'EMA'}(${p.slowPeriod})`,
  },
  PRICE_EMA: {
    label: 'Price vs MA', icon: '〰', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { maType: 'EMA', period: 200, direction: 'above' },
    params: [
      { key: 'maType', label: 'MA Type', type: 'select', options: ['EMA', 'SMA'] },
      { key: 'period', label: 'Period', type: 'number', min: 1, max: 500 },
      { key: 'direction', label: 'Price is', type: 'select', options: ['above', 'below'] },
    ],
    summary: (p) => `Price ${p.direction} ${p.maType || 'EMA'}(${p.period})`,
  },
  BB: {
    label: 'Bollinger Band', icon: '🎯', category: 'INDICATORS', zones: ['conditions'],
    defaults: { period: 20, mult: 2, condition: 'below_lower' },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'mult', label: 'Std-dev multiplier (σ)', type: 'number', min: 0.1, max: 20, step: 0.1 },
      { key: 'condition', label: 'Price', type: 'select', options: ['above_upper', 'below_lower'] },
    ],
    summary: (p) => `Price ${p.condition.replace('_', ' ')} BB(${p.period}${Number(p.mult) && Number(p.mult) !== 2 ? `, ${p.mult}σ` : ''})`,
  },
  DONCHIAN: {
    label: 'Donchian Breakout', icon: '📐', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 55, condition: 'breakout_high' },
    params: [
      { key: 'period', label: 'Lookback (bars)', type: 'number', min: 2, max: 300 },
      {
        key: 'condition',
        label: 'Condition',
        type: 'select',
        options: [
          { value: 'breakout_high', label: 'Breaks above N-bar high' },
          { value: 'breakout_low', label: 'Breaks below N-bar low' },
        ],
      },
    ],
    summary: (p) => (p.condition === 'breakout_low'
      ? `Donchian ${p.period}-bar low break`
      : `Donchian ${p.period}-bar high break`),
  },
  VOLUME_SPIKE: {
    label: 'Volume Spike', icon: '🔊', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { multiplier: 2 },
    params: [{ key: 'multiplier', label: 'X times avg', type: 'number', min: 1, max: 20 }],
    summary: (p) => `Volume ≥ ${p.multiplier}× avg`,
  },
  ATR: {
    label: 'ATR Value', icon: '📏', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, condition: '>', value: 0.5 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 1, max: 100 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['>', '<', '>=', '<='] },
      { key: 'value', label: 'Value', type: 'number', min: 0, max: 9999999 },
    ],
    summary: (p) => `ATR(${p.period}) ${p.condition} ${p.value}`,
  },
  STOCHASTIC: {
    label: 'Stochastic', icon: '〽', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { kPeriod: 14, dPeriod: 3, condition: 'k_below', value: 20 },
    params: [
      { key: 'kPeriod', label: 'K Period', type: 'number', min: 2, max: 200 },
      { key: 'dPeriod', label: 'D Period', type: 'number', min: 1, max: 50 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above'] },
      { key: 'value', label: 'Level (for threshold conditions)', type: 'number', min: 0, max: 100 },
    ],
    summary: (p) => `Stoch(${p.kPeriod},${p.dPeriod}) ${p.condition.replace(/_/g, ' ')} ${['k_cross_above_d', 'k_cross_below_d'].includes(p.condition) ? '' : p.value}`.trim(),
  },
  ADX: {
    label: 'ADX (trend strength)', icon: '📶', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, condition: '>', value: 25 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['>', '<', '>=', '<='] },
      { key: 'value', label: 'ADX level', type: 'number', min: 0, max: 100 },
    ],
    summary: (p) => `ADX(${p.period}) ${p.condition} ${p.value}`,
  },
  DMI: {
    label: 'DMI (+DI / −DI)', icon: '📶', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, direction: 'bullish' },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'direction', label: 'Direction', type: 'select', options: ['bullish', 'bearish'] },
    ],
    summary: (p) => `${p.direction === 'bearish' ? '−DI > +DI' : '+DI > −DI'} (${p.period})`,
  },
  SUPERTREND: {
    label: 'Supertrend', icon: '📈', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 10, multiplier: 3, condition: 'bullish' },
    params: [
      { key: 'period', label: 'ATR Period', type: 'number', min: 1, max: 100 },
      { key: 'multiplier', label: 'Multiplier', type: 'number', min: 0.5, max: 10, step: 0.1 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['bullish', 'bearish', 'flip_bullish', 'flip_bearish'] },
    ],
    summary: (p) => `Supertrend(${p.period}, ${p.multiplier}) ${(p.condition || 'bullish').replace(/_/g, ' ')}`,
  },
  ICHIMOKU: {
    label: 'Ichimoku Cloud', icon: '☁️', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { tenkan: 9, kijun: 26, senkouB: 52, condition: 'above_cloud' },
    params: [
      { key: 'tenkan', label: 'Tenkan Period', type: 'number', min: 2, max: 100 },
      { key: 'kijun', label: 'Kijun Period', type: 'number', min: 2, max: 100 },
      { key: 'senkouB', label: 'Senkou B Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['above_cloud', 'below_cloud', 'in_cloud', 'tk_cross_above', 'tk_cross_below'] },
    ],
    summary: (p) => `Ichimoku ${(p.condition || 'above_cloud').replace(/_/g, ' ')}`,
  },
  VWAP: {
    label: 'VWAP (rolling)', icon: '💧', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 20, condition: 'above' },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 500 },
      { key: 'condition', label: 'Price', type: 'select', options: ['above', 'below', 'cross_above', 'cross_below'] },
    ],
    summary: (p) => `Price ${(p.condition || 'above').replace(/_/g, ' ')} VWAP(${p.period})`,
  },
  STOCH_RSI: {
    label: 'Stochastic RSI', icon: '〽', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { rsiPeriod: 14, stochPeriod: 14, kPeriod: 3, dPeriod: 3, condition: 'k_below', value: 20 },
    params: [
      { key: 'rsiPeriod', label: 'RSI Period', type: 'number', min: 2, max: 100 },
      { key: 'stochPeriod', label: 'Stoch Period', type: 'number', min: 2, max: 100 },
      { key: 'kPeriod', label: 'K Smoothing', type: 'number', min: 1, max: 50 },
      { key: 'dPeriod', label: 'D Smoothing', type: 'number', min: 1, max: 50 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['k_cross_above_d', 'k_cross_below_d', 'k_below', 'k_above', 'kd_both_below', 'kd_both_above'] },
      { key: 'value', label: 'Level', type: 'number', min: 0, max: 100 },
    ],
    summary: (p) => `StochRSI(${p.rsiPeriod},${p.stochPeriod}) ${(p.condition || 'k_below').replace(/_/g, ' ')} ${['k_cross_above_d', 'k_cross_below_d'].includes(p.condition) ? '' : p.value}`.trim(),
  },
  CCI: {
    label: 'CCI', icon: '🌊', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 20, condition: 'above', value: 100 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['above', 'below', 'cross_above', 'cross_below'] },
      { key: 'value', label: 'Level', type: 'number', min: -500, max: 500 },
    ],
    summary: (p) => `CCI(${p.period}) ${(p.condition || 'above').replace(/_/g, ' ')} ${p.value}`,
  },
  WILLIAMS_R: {
    label: 'Williams %R', icon: '📉', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, condition: 'below', value: -80 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['above', 'below'] },
      { key: 'value', label: 'Level', type: 'number', min: -100, max: 0 },
    ],
    summary: (p) => `Williams %R(${p.period}) ${p.condition} ${p.value}`,
  },
  MFI: {
    label: 'MFI (money flow)', icon: '💵', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { period: 14, condition: 'above', value: 80 },
    params: [
      { key: 'period', label: 'Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['above', 'below'] },
      { key: 'value', label: 'Level', type: 'number', min: 0, max: 100 },
    ],
    summary: (p) => `MFI(${p.period}) ${p.condition} ${p.value}`,
  },
  OBV: {
    label: 'OBV (on-balance volume)', icon: '📊', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { emaPeriod: 20, condition: 'above_ema' },
    params: [
      { key: 'emaPeriod', label: 'OBV EMA Period', type: 'number', min: 2, max: 200 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['above_ema', 'below_ema', 'rising', 'falling'] },
    ],
    summary: (p) => `OBV ${(p.condition || 'above_ema').replace(/_/g, ' ')}${(p.condition || 'above_ema').includes('ema') ? ` EMA(${p.emaPeriod})` : ''}`,
  },
  PSAR: {
    label: 'Parabolic SAR', icon: '🎯', category: 'INDICATORS', zones: ['filters', 'conditions'],
    defaults: { step: 0.02, max: 0.2, condition: 'bullish' },
    params: [
      { key: 'step', label: 'Step', type: 'number', min: 0.001, max: 1, step: 0.001 },
      { key: 'max', label: 'Max', type: 'number', min: 0.01, max: 2, step: 0.01 },
      { key: 'condition', label: 'Condition', type: 'select', options: ['bullish', 'bearish', 'flip_bullish', 'flip_bearish'] },
    ],
    summary: (p) => `PSAR ${(p.condition || 'bullish').replace(/_/g, ' ')}`,
  },
  CANDLE_PATTERN: {
    label: 'Candle Pattern', icon: '🕯', category: 'PRICE ACTION', zones: ['conditions'],
    defaults: { pattern: 'hammer' },
    params: [{ key: 'pattern', label: 'Pattern', type: 'select', options: [
      'hammer', 'shooting_star', 'doji', 'bullish_engulfing', 'bearish_engulfing',
      'morning_star', 'evening_star', 'pinbar',
    ] }],
    summary: (p) => `Candle: ${p.pattern.replace(/_/g, ' ')}`,
  },
  NEAR_SUPPORT: {
    label: 'Price near Support', icon: '🔽', category: 'PRICE ACTION', zones: ['conditions'],
    defaults: { pct: 1.5 },
    params: [{ key: 'pct', label: 'Within % of swing low', type: 'number', min: 0.1, max: 20 }],
    summary: (p) => `Price within ${p.pct}% of support`,
  },
  NEAR_RESISTANCE: {
    label: 'Price near Resistance', icon: '🔼', category: 'PRICE ACTION', zones: ['conditions'],
    defaults: { pct: 1.5 },
    params: [{ key: 'pct', label: 'Within % of swing high', type: 'number', min: 0.1, max: 20 }],
    summary: (p) => `Price within ${p.pct}% of resistance`,
  },
  HIGHER_HIGH: {
    label: 'Higher High formed', icon: '📐', category: 'PRICE ACTION', zones: ['conditions'],
    defaults: {}, params: [], summary: () => 'Higher High formed',
  },
  LOWER_LOW: {
    label: 'Lower Low formed', icon: '📐', category: 'PRICE ACTION', zones: ['conditions'],
    defaults: {}, params: [], summary: () => 'Lower Low formed',
  },
  TREND_4H: {
    label: '4H Trend', icon: '📡', category: 'TREND', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish' },
    params: [{ key: 'direction', label: 'Direction', type: 'select', options: ['bullish', 'bearish', 'neutral'] }],
    summary: (p) => `4H Trend = ${p.direction}`,
  },
  TREND_1H: {
    label: '1H Trend', icon: '📡', category: 'TREND', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish' },
    params: [{ key: 'direction', label: 'Direction', type: 'select', options: ['bullish', 'bearish', 'neutral'] }],
    summary: (p) => `1H Trend = ${p.direction}`,
  },
  TREND_MTF: {
    label: 'Trend (Multi-TF)', icon: '📡', category: 'TREND', zones: ['filters', 'conditions'],
    defaults: { timeframe: '4h', direction: 'bullish' },
    params: [
      { key: 'timeframe', label: 'Timeframe', type: 'select', options: ['15m', '30m', '1h', '2h', '4h', '1D', '1W'] },
      { key: 'direction', label: 'Direction', type: 'select', options: ['bullish', 'bearish', 'any'] },
    ],
    summary: (p) => `${p.timeframe} Trend: ${p.direction}`,
  },
  TREND_ALIGN: {
    label: 'Trend Alignment', icon: '📡', category: 'TREND', zones: ['filters', 'conditions'],
    defaults: { tfA: '1h', tfB: '4h', alignment: 'full' },
    params: [
      { key: 'tfA', label: 'Timeframe A', type: 'select', options: ['15m', '30m', '1h', '2h', '4h', '1D', '1W'] },
      { key: 'tfB', label: 'Timeframe B', type: 'select', options: ['15m', '30m', '1h', '2h', '4h', '1D', '1W'] },
      { key: 'alignment', label: 'Alignment', type: 'select', options: ['full', 'partial'] },
    ],
    summary: (p) => `${p.tfA} & ${p.tfB} ${p.alignment} alignment`,
  },
  TRADING_HOURS: {
    label: 'Trading Hours', icon: '🕐', category: 'TIME', zones: ['filters'],
    defaults: { timezone: 'Asia/Karachi', startHour: 8, endHour: 18 },
    params: [
      { key: 'timezone', label: 'Timezone', type: 'select', options: TIMEZONE_OPTIONS },
      { key: 'startHour', label: 'Start hour (0-23)', type: 'number', min: 0, max: 23 },
      { key: 'endHour', label: 'End hour (0-23)', type: 'number', min: 0, max: 23 },
    ],
    summary: (p) => `${p.startHour}:00–${p.endHour}:00 · ${timezoneLabel(p.timezone)}`,
  },
  DAY_OF_WEEK: {
    label: 'Day of Week', icon: '📅', category: 'TIME', zones: ['filters'],
    defaults: { days: 'Mon,Tue,Wed,Thu,Fri' },
    params: [{ key: 'days', label: 'Days (comma sep)', type: 'text', placeholder: 'Mon,Tue,Wed,Thu,Fri' }],
    summary: (p) => `Days: ${p.days}`,
  },
  TRADINGVIEW_SIGNAL: {
    label: 'TradingView Signal', icon: '📡', category: 'SIGNALS', zones: ['filters', 'conditions'],
    defaults: { signal: '', direction: 'buy', maxAge: 10 },
    params: [
      { key: 'signal', label: 'Alert name (blank = any)', type: 'text', placeholder: 'e.g. squeeze' },
      { key: 'direction', label: 'Signal', type: 'select', options: ['buy', 'sell', 'close', 'any'] },
      { key: 'maxAge', label: 'Max age (minutes, ≤10)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `TradingView${p.signal ? ` "${p.signal}"` : ''} ${(p.direction || 'any').toUpperCase()} signal`,
  },
  ENTER_POSITION: {
    label: 'Enter Position', icon: '🚀', category: 'ACTIONS', zones: ['actions'],
    defaults: {
      direction: 'long',
      sizeType: 'pct_capital',
      sizeValue: 2,
      leverage: 1,
      stopMode: 'pnl',
      slPnl: 50,
      slPct: 1,
      atrPeriod: 20,
      atrMult: 2,
      tpMode: 'pnl',
      tpPnl: 100,
      tpRr: 2,
      tpAtrMult: 2,
      timeExitBars: 0,
    },
    params: [
      {
        key: 'direction',
        label: 'Direction',
        type: 'select',
        options: [{ value: 'long', label: 'Long (buy)' }, { value: 'short', label: 'Short (sell)' }],
      },
      {
        key: 'sizeType',
        label: 'Position size mode',
        type: 'select',
        options: [
          { value: 'pct_capital', label: '% of equity (margin)' },
          { value: 'fixed_usdt', label: 'Fixed USDT (margin)' },
          { value: 'risk_pct', label: 'Risk % of equity (via stop distance)' },
        ],
      },
      {
        key: 'sizeValue',
        label: 'Position size / Risk %',
        type: 'number',
        min: 0.01,
        max: 10000000,
        step: 0.01,
        help: 'Margin committed to the trade, or equity % risked when Risk % mode is selected (capped by leverage × equity). Notional = margin × leverage.',
      },
      {
        key: 'leverage',
        label: 'Leverage (futures)',
        type: 'number',
        min: 1,
        max: 125,
        step: 1,
        help: '1x means no leverage. Futures only — the engine sets this on the exchange before entry.',
      },
      {
        key: 'stopMode',
        label: 'Stop loss mode',
        type: 'select',
        options: [
          { value: 'pnl', label: 'Fixed USDT loss (PnL)' },
          { value: 'atr', label: 'ATR multiple (volatility)' },
          { value: 'percent', label: '% from entry price' },
        ],
        help: 'ATR mode widens the stop when volatility rises; % mode sets a fixed price distance; Risk % sizing uses % or ATR stop distance.',
      },
      {
        key: 'slPnl',
        label: 'Stop loss (PnL, USDT)',
        type: 'number',
        min: 0,
        max: 10000000,
        step: 0.01,
        help: 'Used with the fixed USDT loss mode. USDT loss at the stop (before fees).',
      },
      {
        key: 'slPct',
        label: 'Stop distance % from entry',
        type: 'number',
        min: 0.01,
        max: 50,
        step: 0.01,
        help: 'Used by the % stop mode, and by Risk % sizing when stop mode is fixed PnL or %.',
      },
      {
        key: 'atrPeriod',
        label: 'ATR period',
        type: 'number',
        min: 1,
        max: 100,
        help: 'Used with ATR stop mode. 20 is the classic trend-following default.',
      },
      {
        key: 'atrMult',
        label: 'ATR multiple',
        type: 'number',
        min: 0.1,
        max: 10,
        step: 0.1,
        help: 'Stop distance = ATR × this multiple. 2×ATR is standard for daily breakouts.',
      },
      {
        key: 'tpMode',
        label: 'Take profit mode',
        type: 'select',
        options: [
          { value: 'pnl', label: 'Fixed USDT profit (PnL)' },
          { value: 'rr', label: 'Risk : Reward multiple of SL' },
          { value: 'atr', label: 'ATR multiple' },
        ],
        help: 'RR mode places TP at SL distance × multiple; ATR mode uses ATR × multiple.',
      },
      {
        key: 'tpPnl',
        label: 'Take profit (PnL, USDT)',
        type: 'number',
        min: 0,
        max: 10000000,
        step: 0.01,
        help: 'Used with fixed USDT profit mode. USDT profit at the target (before fees). 0 disables the target.',
      },
      {
        key: 'tpRr',
        label: 'Risk : Reward multiple',
        type: 'number',
        min: 0.1,
        max: 100,
        step: 0.1,
        help: 'Used with RR mode. Example: 2 = take profit is twice the stop-loss distance.',
      },
      {
        key: 'tpAtrMult',
        label: 'Take profit ATR multiple',
        type: 'number',
        min: 0.1,
        max: 20,
        step: 0.1,
        help: 'Used with ATR take-profit mode. Target distance = ATR × multiple.',
      },
      {
        key: 'timeExitBars',
        label: 'Exit after N bars (0 = off)',
        type: 'number',
        min: 0,
        max: 10000,
        step: 1,
        help: 'Closes the position after holding this many candles on the strategy primary timeframe.',
      },
    ],
    summary: (p) => {
      const dir = p.direction === 'short' ? 'SHORT' : 'LONG';
      const size = p.sizeType === 'fixed_usdt'
        ? `${p.sizeValue ?? 0} USDT`
        : p.sizeType === 'risk_pct' ? `Risk ${p.sizeValue ?? 0}%` : `${p.sizeValue ?? 0}%`;
      const lev = Number(p.leverage) > 1 ? ` · ${p.leverage}x` : '';
      const atrStop = p.stopMode === 'atr';
      const pctStop = p.stopMode === 'percent' || (p.sizeType === 'risk_pct' && !atrStop);
      const sl = atrStop
        ? `SL ${Number(p.atrMult) || 2}×ATR(${Number(p.atrPeriod) || 20})`
        : pctStop ? `SL ${Number(p.slPct) || 1}%`
        : (Number(p.slPnl) > 0 ? `SL $${p.slPnl}` : 'SL —');
      const tpMode = p.tpMode || 'pnl';
      const tp = tpMode === 'rr'
        ? `TP ${Number(p.tpRr) || 2}R`
        : tpMode === 'atr'
          ? `TP ${Number(p.tpAtrMult) || 2}×ATR`
          : (Number(p.tpPnl) > 0 ? `TP $${p.tpPnl}` : 'TP —');
      const timeExit = Number(p.timeExitBars) > 0 ? ` · exit after ${p.timeExitBars} bars` : '';
      const stopPct = !atrStop && p.sizeType === 'fixed_usdt' && Number(p.sizeValue) > 0 && Number(p.leverage) > 0 && Number(p.slPnl) > 0
        ? (Number(p.slPnl) / (Number(p.sizeValue) * Number(p.leverage))) * 100
        : null;
      return `${dir} · ${size}${lev} · ${sl} / ${tp}${stopPct != null ? ` · ${stopPct.toFixed(2)}% stop` : ''}${timeExit}`;
    },
  },
  // ── SMC: Smart Money Concepts (stateful FVG / Order Block / structure) ──
  SMC_FVG_PRICE: {
    label: 'Price in FVG Zone', icon: '🟦', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', minGapMode: 'atr', minGap: 0.1, fillPct: 100 },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish FVG (demand)' }, { value: 'bearish', label: 'Bearish FVG (supply)' }] },
      { key: 'minGapMode', label: 'Measure min gap as', type: 'select', options: [{ value: 'atr', label: 'ATR multiple' }, { value: 'percent', label: '% of price' }] },
      { key: 'minGap', label: 'Min gap size (0 = any)', type: 'number', min: 0, max: 50 },
      { key: 'fillPct', label: 'Fill threshold %', type: 'number', min: 1, max: 100 },
    ],
    summary: (p) => `Price in ${p.direction === 'bearish' ? 'bearish' : 'bullish'} FVG zone`,
  },
  SMC_FVG_MITIGATED: {
    label: 'FVG Zone Mitigated', icon: '🟦', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', minGapMode: 'atr', minGap: 0.1, fillPct: 100 },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish FVG (demand)' }, { value: 'bearish', label: 'Bearish FVG (supply)' }] },
      { key: 'minGapMode', label: 'Measure min gap as', type: 'select', options: [{ value: 'atr', label: 'ATR multiple' }, { value: 'percent', label: '% of price' }] },
      { key: 'minGap', label: 'Min gap size (0 = any)', type: 'number', min: 0, max: 50 },
      { key: 'fillPct', label: 'Fill threshold %', type: 'number', min: 1, max: 100 },
    ],
    summary: (p) => `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} FVG mitigated`,
  },
  SMC_FVG_COUNT: {
    label: 'Active FVG Zones', icon: '🟦', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'both', condition: '>=', count: 1, minGapMode: 'atr', minGap: 0.1, fillPct: 100 },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'both', label: 'Both directions' }, { value: 'bullish', label: 'Bullish FVG only' }, { value: 'bearish', label: 'Bearish FVG only' }] },
      { key: 'condition', label: 'Condition', type: 'select', options: ['>=', '>', '<=', '<', '='] },
      { key: 'count', label: 'Count', type: 'number', min: 0, max: 100 },
      { key: 'minGapMode', label: 'Measure min gap as', type: 'select', options: [{ value: 'atr', label: 'ATR multiple' }, { value: 'percent', label: '% of price' }] },
      { key: 'minGap', label: 'Min gap size (0 = any)', type: 'number', min: 0, max: 50 },
      { key: 'fillPct', label: 'Fill threshold %', type: 'number', min: 1, max: 100 },
    ],
    summary: (p) => `${p.condition || '>='} ${p.count ?? 1} active ${p.direction === 'both' ? '' : `${p.direction} `}FVG zones`,
  },
  SMC_PRICE_IN_OB: {
    label: 'Price in Order Block', icon: '🧱', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'wick' },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish OB (demand)' }, { value: 'bearish', label: 'Bearish OB (supply)' }] },
      { key: 'impulseMult', label: 'Impulse multiplier (ATR ×)', type: 'number', min: 0.1, max: 20 },
      { key: 'confirmBars', label: 'Confirmation bars (delay)', type: 'number', min: 1, max: 10 },
      { key: 'mitigationMode', label: 'Mitigation mode', type: 'select', options: [{ value: 'wick', label: 'Wick touch' }, { value: 'close', label: 'Close through zone' }] },
    ],
    summary: (p) => `Price in ${p.direction === 'bearish' ? 'bearish' : 'bullish'} Order Block`,
  },
  SMC_OB_MITIGATED: {
    label: 'Order Block Mitigated', icon: '🧱', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', impulseMult: 1.5, confirmBars: 2, mitigationMode: 'wick' },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish OB (demand)' }, { value: 'bearish', label: 'Bearish OB (supply)' }] },
      { key: 'impulseMult', label: 'Impulse multiplier (ATR ×)', type: 'number', min: 0.1, max: 20 },
      { key: 'confirmBars', label: 'Confirmation bars (delay)', type: 'number', min: 1, max: 10 },
      { key: 'mitigationMode', label: 'Mitigation mode', type: 'select', options: [{ value: 'wick', label: 'Wick touch' }, { value: 'close', label: 'Close through zone' }] },
    ],
    summary: (p) => `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} Order Block mitigated`,
  },
  SMC_OB_CONFIRMED: {
    label: 'Order Block Confirmed', icon: '🧱', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', impulseMult: 1.5, confirmBars: 2 },
    params: [
      { key: 'direction', label: 'Zone direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish OB (demand)' }, { value: 'bearish', label: 'Bearish OB (supply)' }] },
      { key: 'impulseMult', label: 'Impulse multiplier (ATR ×)', type: 'number', min: 0.1, max: 20 },
      { key: 'confirmBars', label: 'Confirmation bars (delay)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `${p.direction === 'bearish' ? 'Bearish' : 'Bullish'} Order Block confirmed`,
  },
  SMC_BOS: {
    label: 'Break of Structure (BOS)', icon: '📈', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', strength: 2 },
    params: [
      { key: 'direction', label: 'Direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish BOS' }, { value: 'bearish', label: 'Bearish BOS' }] },
      { key: 'strength', label: 'Swing strength (bars each side)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `BOS ${p.direction === 'bearish' ? 'bearish' : 'bullish'}`,
  },
  SMC_CHOCH: {
    label: 'Change of Character (CHoCH)', icon: '🔄', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', strength: 2 },
    params: [
      { key: 'direction', label: 'Direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish CHoCH (bias flips up)' }, { value: 'bearish', label: 'Bearish CHoCH (bias flips down)' }] },
      { key: 'strength', label: 'Swing strength (bars each side)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `CHoCH ${p.direction === 'bearish' ? 'bearish' : 'bullish'}`,
  },
  SMC_STRUCTURE_BIAS: {
    label: 'Structure Bias', icon: '🧭', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { bias: 'bullish', strength: 2 },
    params: [
      { key: 'bias', label: 'Bias is', type: 'select', options: [{ value: 'bullish', label: 'Bullish' }, { value: 'bearish', label: 'Bearish' }, { value: 'neutral', label: 'Neutral' }] },
      { key: 'strength', label: 'Swing strength (bars each side)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `Structure bias ${p.bias || 'bullish'}`,
  },
  SMC_LIQUIDITY_SWEEP: {
    label: 'Liquidity Sweep', icon: '🌊', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { direction: 'bullish', strength: 2 },
    params: [
      { key: 'direction', label: 'Sweep direction', type: 'select', options: [{ value: 'bullish', label: 'Bullish sweep (takes lows, closes back above)' }, { value: 'bearish', label: 'Bearish sweep (takes highs, closes back below)' }] },
      { key: 'strength', label: 'Swing strength (bars each side)', type: 'number', min: 1, max: 10 },
    ],
    summary: (p) => `Liquidity sweep ${p.direction === 'bearish' ? 'bearish' : 'bullish'}`,
  },
  SMC_PREMIUM_DISCOUNT: {
    label: 'Premium / Discount Zone', icon: '⚖️', category: 'SMC', zones: ['filters', 'conditions'],
    defaults: { zone: 'premium', strength: 2, equilibriumBand: 5 },
    params: [
      { key: 'zone', label: 'Price in zone', type: 'select', options: [{ value: 'premium', label: 'Premium (upper half)' }, { value: 'discount', label: 'Discount (lower half)' }, { value: 'equilibrium', label: 'Equilibrium (midpoint band)' }] },
      { key: 'strength', label: 'Swing strength (bars each side)', type: 'number', min: 1, max: 10 },
      { key: 'equilibriumBand', label: 'Equilibrium band (% of range)', type: 'number', min: 0, max: 50 },
    ],
    summary: (p) => `Price in ${p.zone || 'premium'} zone`,
  },
  EXIT_POSITION: {
    label: 'Exit Position', icon: '⬛', category: 'ACTIONS', zones: ['actions'],
    defaults: {}, params: [], summary: () => 'Exit Position',
  },
  ALERT_ONLY: {
    label: 'Send Alert Only', icon: '🔔', category: 'ACTIONS', zones: ['actions'],
    defaults: {}, params: [], summary: () => 'Alert only (no order)',
  },
  IF: {
    label: 'IF Block', icon: '🔵', category: 'LOGIC', zones: ['actions'],
    defaults: {}, params: [], summary: () => 'IF block',
  },
  ELSE_IF: {
    label: 'ELSE IF Block', icon: '🟡', category: 'LOGIC', zones: ['actions'],
    defaults: {}, params: [], summary: () => 'ELSE IF block',
  },
  ELSE: {
    label: 'ELSE Block', icon: '⚫', category: 'LOGIC', zones: ['actions'],
    defaults: {}, params: [], summary: () => 'ELSE block',
  },
};

// ── Single-source generators for Strategy AI [CHART-28] ──────────────────────
// AI spec / sanitiser rules / labels / zones are derived from BLOCK_DEFS so
// coverage is always 51/51 and cannot drift from the builder catalog.
const optionValues = (options) => (options || []).map((o) => (o && typeof o === 'object' ? o.value : o));

export function buildBlockSpec() {
  const lines = ['STRATEGY BLOCKS (generated from the builder catalog; zones in brackets)'];
  for (const [type, def] of Object.entries(BLOCK_DEFS)) {
    const params = (def.params || []).map((p) => {
      if (p.type === 'select') return `${p.key} ${optionValues(p.options).map((v) => `"${v}"`).join('|')}`;
      if (p.type === 'number') return `${p.key} ${p.min ?? ''}-${p.max ?? ''}`;
      return `${p.key} text`;
    }).join(', ');
    lines.push(`  ${type} [${(def.zones || []).join('/')}] ${def.label} { ${params} } defaults ${JSON.stringify(def.defaults || {})}`);
  }
  lines.push('  Logic: IF / ELSE_IF / ELSE are branch types in ifBlocks (type "if"|"elseif"|"else"), not condition blocks.');
  return lines.join('\n');
}

export function buildBlockParams() {
  const out = {};
  for (const [type, def] of Object.entries(BLOCK_DEFS)) {
    out[type] = {};
    for (const p of def.params || []) {
      const defVal = def.defaults?.[p.key];
      if (p.type === 'number') out[type][p.key] = { kind: 'number', def: defVal ?? p.min ?? 0, min: p.min, max: p.max };
      else if (p.type === 'select') out[type][p.key] = { kind: 'enum', def: defVal ?? optionValues(p.options)[0], options: optionValues(p.options) };
      else out[type][p.key] = { kind: 'string', def: defVal ?? '', maxLength: 200 };
    }
  }
  return out;
}

export const BLOCK_LABELS = Object.fromEntries(
  Object.entries(BLOCK_DEFS).map(([type, def]) => [type, def.label]),
);
export const FILTER_ONLY_BLOCKS = new Set(
  Object.entries(BLOCK_DEFS).filter(([, d]) => d.zones?.length === 1 && d.zones[0] === 'filters').map(([t]) => t),
);
export const CONDITION_ONLY_BLOCKS = new Set(
  Object.entries(BLOCK_DEFS).filter(([, d]) => d.zones?.length === 1 && d.zones[0] === 'conditions').map(([t]) => t),
);
export const ACTION_ONLY_BLOCKS = new Set(
  Object.entries(BLOCK_DEFS).filter(([, d]) => d.zones?.includes('actions')).map(([t]) => t),
);
