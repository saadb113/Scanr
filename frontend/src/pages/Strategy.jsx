import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../components/ConfirmDialog';
import useFocusTrap from '../utils/useFocusTrap';
import './Strategy.css';

// Ported from public/js/strategy.js BLOCK_DEFS — the drag-and-drop block
// library + the rules for which canvas zones each block type may be dropped
// into ('filters' | 'conditions' | 'actions'; 'exit' validates as 'conditions').
const TIMEZONE_OPTIONS = [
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
const timezoneLabel = (value) => (
  TIMEZONE_OPTIONS.find((option) => option.value === value)?.label
  || value
  || 'Karachi · PKT'
);

const BLOCK_DEFS = {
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

// ── Custom Indicator Builder blocks ─────────────────────────────────────
// Saved custom indicators are registered dynamically as condition blocks
// (type `CUSTOM:<mongoId>`) so they can be dropped into filters, IF conditions
// and exit conditions just like built-in RSI / MACD blocks.
const CUSTOM_BLOCK_PREFIX = 'CUSTOM:';
const customIndicatorMeta = {};

function registerCustomIndicatorBlocks(indicators) {
  Object.keys(BLOCK_DEFS).forEach((key) => {
    if (key.startsWith(CUSTOM_BLOCK_PREFIX)) delete BLOCK_DEFS[key];
  });
  Object.keys(customIndicatorMeta).forEach((key) => { delete customIndicatorMeta[key]; });
  (indicators || []).forEach((ind) => {
    const id = String(ind._id || '');
    if (!id) return;
    const label = ind.name || 'Custom Indicator';
    const icon = String(ind.icon || '').trim() || '📈';
    const pineLines = String(ind.pineScript || '').split('\n').filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (trimmed.startsWith('//@version')) return false;
      if (/^indicator\(/.test(trimmed)) return false;
      if (/^(plot|hline|fill)\(/.test(trimmed)) return false;
      return true;
    });
    customIndicatorMeta[id] = {
      name: label,
      outputVar: ind.pineOutputVar || `custom_${id.replace(/[^a-z0-9]/gi, '')}`,
      bodyLines: pineLines,
    };
    BLOCK_DEFS[`${CUSTOM_BLOCK_PREFIX}${id}`] = {
      label,
      icon,
      category: 'CUSTOM',
      zones: ['filters', 'conditions'],
      defaults: { condition: '>', value: 0 },
      params: [
        {
          key: 'condition', label: 'Condition', type: 'select',
          options: [
            { value: '>', label: 'Value >' },
            { value: '<', label: 'Value <' },
            { value: '>=', label: 'Value ≥' },
            { value: '<=', label: 'Value ≤' },
            { value: '=', label: 'Value =' },
            { value: 'cross_above', label: 'Crosses above' },
            { value: 'cross_below', label: 'Crosses below' },
            { value: 'rising', label: 'Rising' },
            { value: 'falling', label: 'Falling' },
          ],
        },
        { key: 'value', label: 'Compare Value', type: 'number', min: -1000000000, max: 1000000000, step: 'any' },
      ],
      summary: (p) => `${label} ${p?.condition || '>'} ${p?.value ?? 0}`,
    };
  });
}

const LIB_CATEGORIES = ['CUSTOM', 'INDICATORS', 'SIGNALS', 'PRICE ACTION', 'SMC', 'TREND', 'TIME', 'ACTIONS', 'LOGIC'];
const CATEGORY_LABELS = { SMC: 'SMART MONEY' };
const categoryLabel = (cat) => CATEGORY_LABELS[cat] || cat;
const CATEGORY_ICONS = {
  CUSTOM: 'fa-wand-magic-sparkles',
  INDICATORS: 'fa-chart-line',
  SIGNALS: 'fa-bolt',
  'PRICE ACTION': 'fa-chart-simple',
  TREND: 'fa-arrow-trend-up',
  TIME: 'fa-clock',
  ACTIONS: 'fa-play',
  LOGIC: 'fa-code-branch',
};
const CATEGORY_TONES = {
  CUSTOM: 'blue',
  INDICATORS: 'violet',
  SIGNALS: 'blue',
  'PRICE ACTION': 'amber',
  TREND: 'green',
  TIME: 'cyan',
  ACTIONS: 'green',
  LOGIC: 'indigo',
};
const STRAT_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'];

const TF_TO_PINE = { '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '1D': 'D', '1W': 'W' };

function newId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function emptyIfBlocks() {
  return [{ id: 'if_main', type: 'if', timeframe: '5m', conditions: [], actions: [], children: [] }];
}

function normalizeBlock(b) {
  const out = { ...b };
  if (!out.id) out.id = newId('blk');
  out.params = { ...(BLOCK_DEFS[out.type]?.defaults || {}), ...(out.params || {}) };
  if (!out.operator) out.operator = 'AND';
  return out;
}

function normalizeIfBlock(ib) {
  const out = { ...ib };
  out.id = out.id || newId('if');
  out.type = out.type || 'if';
  out.timeframe = out.timeframe || '5m';
  out.conditions = (out.conditions || []).map(normalizeBlock);
  out.actions = (out.actions || []).map(normalizeBlock);
  out.children = (out.children || []).map(normalizeIfBlock);
  return out;
}

// "btc, ethusdt" -> ['BTCUSDT', 'ETHUSDT']: uppercase, no separators, and a
// missing quote currency is filled in so the bot and backtester get a pair
// Binance actually lists. Forex keeps OANDA's canonical BASE_QUOTE shape.
function parseCoins(text, isForex = false) {
  const parts = String(text || '').split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (isForex) {
    const list = parts.map((part) => {
      let s = part.replace(/^OANDA:/, '').replace(/[^A-Z0-9_/-]/g, '').replace(/[/-]/g, '_');
      if (/^[A-Z]{6}$/.test(s)) s = `${s.slice(0, 3)}_${s.slice(3)}`;
      return s;
    }).filter((s) => /^[A-Z0-9]{2,6}_[A-Z0-9]{2,5}$/.test(s) || /^X(AU|AG|PT|PD)_[A-Z]{3}$/.test(s));
    return [...new Set(list)].slice(0, 20);
  }
  return [...new Set(
    parts
      .map((part) => part.replace(/[^A-Z0-9]/g, ''))
      .filter(Boolean)
      .map((sym) => (!sym.endsWith('USDT') && sym.length <= 10 ? `${sym}USDT` : sym)),
  )].slice(0, 20);
}

// Old saved strategies used five separate action/risk blocks. The builder now
// exposes a single Enter Position block, so legacy actions are folded into it
// when a strategy is opened. Legacy execution support stays in the backend.
const LEGACY_ACTION_TYPES = new Set(['ENTER_LONG', 'ENTER_SHORT', 'STOP_LOSS', 'TAKE_PROFIT', 'POSITION_SIZE']);

function migrateLegacyActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return { actions: actions || [], migrated: false };
  const legacy = actions.filter((block) => LEGACY_ACTION_TYPES.has(block.type));
  if (legacy.length === 0) return { actions, migrated: false };

  const withoutLegacy = actions.filter((block) => !LEGACY_ACTION_TYPES.has(block.type));
  if (actions.some((block) => block.type === 'ENTER_POSITION')) {
    return { actions: withoutLegacy, migrated: true };
  }

  const dir = actions.find((block) => block.type === 'ENTER_LONG' || block.type === 'ENTER_SHORT');
  const size = actions.find((block) => block.type === 'POSITION_SIZE');
  const legacySl = actions.find((block) => block.type === 'STOP_LOSS');
  const legacyTp = actions.find((block) => block.type === 'TAKE_PROFIT');
  if (!dir && !size) return { actions: withoutLegacy, migrated: true };

  const anchor = dir || size;
  const sizeValue = Number(size?.params?.value) > 0 ? Number(size.params.value) : 2;
  const sizeType = size?.params?.type === 'fixed_usdt' ? 'fixed_usdt' : 'pct_capital';
  // Old RR stops were anchored to ATR at execution. Use a conservative 5% of
  // the fixed margin as the base risk so migrated strategies keep protection;
  // percentage-sized strategies fall back to a $25 base. The banner asks the
  // user to review these PnL targets.
  const baseRisk = sizeType === 'fixed_usdt' ? Math.max(1, sizeValue * 0.05) : 25;
  const slPnl = legacySl?.params?.type === 'rr'
    ? Number((baseRisk * (Number(legacySl.params.value) || 1)).toFixed(2))
    : 0;
  const tpPnl = legacyTp?.params?.type === 'rr'
    ? Number((baseRisk * (Number(legacyTp.params.value) || 2)).toFixed(2))
    : 0;

  const entry = {
    id: anchor.id || newId('blk'),
    type: 'ENTER_POSITION',
    operator: anchor.operator || 'AND',
    params: {
      direction: dir?.type === 'ENTER_SHORT' ? 'short' : 'long',
      sizeType,
      sizeValue,
      leverage: 1,
      slPnl,
      tpPnl,
    },
  };
  const index = Math.min(actions.indexOf(anchor), withoutLegacy.length);
  withoutLegacy.splice(index, 0, entry);
  return { actions: withoutLegacy, migrated: true };
}

function migrateLegacyCanvas(canvas) {
  let migrated = false;
  const walk = (chain) => (chain || []).map((ifBlock) => {
    const result = migrateLegacyActions(ifBlock.actions);
    if (result.migrated) migrated = true;
    return { ...ifBlock, actions: result.actions, children: walk(ifBlock.children) };
  });
  return { canvas: { ...canvas, ifBlocks: walk(canvas.ifBlocks) }, migrated };
}

function collectIfTimeframes(chain, set = new Set()) {
  for (const block of chain || []) {
    if (block.timeframe) set.add(block.timeframe);
    collectIfTimeframes(block.children || [], set);
  }
  return set;
}

function findIfInChain(chain, id) {
  for (const block of chain || []) {
    if (block.id === id) return block;
    const found = findIfInChain(block.children || [], id);
    if (found) return found;
  }
  return null;
}

function getIfDepth(chain, id, depth = 1) {
  for (const block of chain || []) {
    if (block.id === id) return depth;
    const found = getIfDepth(block.children || [], id, depth + 1);
    if (found) return found;
  }
  return 0;
}

function updateIfInChain(chain, id, updater) {
  return (chain || []).map((block) => {
    if (block.id === id) return updater(block);
    return { ...block, children: updateIfInChain(block.children || [], id, updater) };
  });
}

function getZoneArray(canvas, zoneKey) {
  if (zoneKey === 'filters') return canvas.filters;
  if (zoneKey === 'exit') return canvas.exitConditions;
  if (zoneKey.startsWith('if:')) {
    const parts = zoneKey.split(':');
    const ifb = findIfInChain(canvas.ifBlocks, parts[1]);
    return ifb ? ifb[parts[2]] : null;
  }
  return null;
}

function setZoneArray(canvas, zoneKey, newArr) {
  if (zoneKey === 'filters') return { ...canvas, filters: newArr };
  if (zoneKey === 'exit') return { ...canvas, exitConditions: newArr };
  if (zoneKey.startsWith('if:')) {
    const parts = zoneKey.split(':');
    return {
      ...canvas,
      ifBlocks: updateIfInChain(canvas.ifBlocks, parts[1], (block) => ({
        ...block,
        [parts[2]]: newArr,
      })),
    };
  }
  return canvas;
}

function findBlockInCanvas(canvas, blockId) {
  const zones = [
    { arr: canvas.filters, key: 'filters' },
    { arr: canvas.exitConditions, key: 'exit' },
  ];
  const walk = (chain) => {
    for (const ifb of chain || []) {
      zones.push({ arr: ifb.conditions, key: `if:${ifb.id}:conditions` });
      zones.push({ arr: ifb.actions, key: `if:${ifb.id}:actions` });
      walk(ifb.children || []);
    }
  };
  walk(canvas.ifBlocks);
  for (const { arr, key } of zones) {
    const block = arr.find((b) => b.id === blockId);
    if (block) return { block, zoneKey: key };
  }
  return null;
}

function computeMobileZones(blockType, canvas) {
  const def = BLOCK_DEFS[blockType];
  if (!def) return [];
  const zones = [];
  const isLogicBlock = ['IF', 'ELSE_IF', 'ELSE'].includes(blockType);

  if (def.zones.includes('filters')) {
    zones.push({
      key: 'filters',
      label: '📋 Filters',
      title: 'Filters',
      desc: 'All must pass before IF blocks run',
      icon: 'fa-filter',
      tone: 'violet',
    });
  }
  const walk = (chain, depth) => {
    for (const ifb of chain || []) {
      const typeLabel = ifb.type === 'if' ? `IF${depth > 1 ? ` ${depth}` : ''}` : ifb.type === 'elseif' ? 'ELSE IF' : 'ELSE';
      const emoji = ifb.type === 'if' ? '🔵' : ifb.type === 'elseif' ? '🟡' : '⚫';
      if (!isLogicBlock && ifb.type !== 'else' && def.zones.includes('conditions')) {
        zones.push({
          key: `if:${ifb.id}:conditions`,
          label: `${emoji} ${typeLabel} — Conditions`,
          title: `${typeLabel} conditions`,
          desc: 'Decides whether this branch runs',
          icon: 'fa-code-branch',
          tone: ifb.type === 'elseif' ? 'amber' : 'blue',
        });
      }
      if (def.zones.includes('actions') && (!isLogicBlock || depth < 3)) {
        zones.push({
          key: `if:${ifb.id}:actions`,
          label: isLogicBlock ? `🧩 Inside ${typeLabel} — THEN` : `⚡ ${typeLabel} — Actions`,
          title: isLogicBlock ? `Inside ${typeLabel} · THEN` : `${typeLabel} actions`,
          desc: ifb.type === 'else' ? 'Runs when earlier branches fail' : 'Runs when the conditions are met',
          icon: 'fa-bolt',
          tone: ifb.type === 'elseif' ? 'amber' : 'green',
        });
      }
      walk(ifb.children || [], depth + 1);
    }
  };
  walk(canvas.ifBlocks, 1);
  if (!isLogicBlock && def.zones.includes('conditions')) {
    zones.push({
      key: 'exit',
      label: '🚪 Exit Conditions',
      title: 'Exit Conditions',
      desc: 'Closes the position when met',
      icon: 'fa-right-from-bracket',
      tone: 'amber',
    });
  }

  // Two ELSE IF branches produce the same label, so the picker could not tell
  // one "ELSE IF - Actions" row from the other. Number the repeats.
  const seen = new Map();
  for (const zone of zones) {
    const base = zone.label;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    if (n > 1) {
      zone.label = `${base} (${n})`;
      zone.title = `${zone.title} (${n})`;
    }
  }
  return zones;
}

// The canvas is a nested IF chain, but the right-hand inspector only needs a
// flat view of it. Keep this pure so it can be memoized on canvas changes.
function flattenCanvas(canvas) {
  const conditions = [];
  const actions = [];
  const walk = (chain) => {
    for (const ib of chain || []) {
      conditions.push(...(ib.conditions || []));
      actions.push(...(ib.actions || []));
      walk(ib.children || []);
    }
  };
  walk(canvas.ifBlocks);
  return {
    filters: canvas.filters || [],
    conditions,
    actions,
    exits: canvas.exitConditions || [],
  };
}

function findEntryBlock(actions) {
  return actions.find((b) => b.type === 'ENTER_POSITION')
    || actions.find((b) => b.type === 'ENTER_LONG' || b.type === 'ENTER_SHORT')
    || null;
}

function pineOp(op) { return op === '=' ? '==' : op; }

// ── Pine Script generator — ported from public/js/strategy.js (reads the
// passed-in name/canvas instead of the DOM). ──
function blockToPine(block) {
  const p = block.params || {};
  if (String(block.type || '').startsWith(CUSTOM_BLOCK_PREFIX)) {
    const id = block.type.slice(CUSTOM_BLOCK_PREFIX.length);
    const meta = customIndicatorMeta[id];
    const varName = meta?.outputVar || `custom_${id.replace(/[^a-z0-9]/gi, '')}`;
    const op = p.condition || '>';
    const value = Number(p.value ?? 0) || 0;
    if (op === 'cross_above') return `ta.crossover(${varName}, ${value})`;
    if (op === 'cross_below') return `ta.crossunder(${varName}, ${value})`;
    if (op === 'rising') return `${varName} > ${varName}[1]`;
    if (op === 'falling') return `${varName} < ${varName}[1]`;
    return `${varName} ${pineOp(op)} ${value}`;
  }
  const mt = p.maType || 'EMA';
  const pfx = mt === 'SMA' ? 'sma' : 'ema';
  switch (block.type) {
    case 'RSI': return `rsiVal ${pineOp(p.condition)} ${p.value}`;
    case 'RSI_CROSS': return p.direction === 'cross_above'
      ? `ta.crossover(rsiVal, ${p.level})`
      : `ta.crossunder(rsiVal, ${p.level})`;
    case 'MACD_CROSS': return p.direction === 'bullish' ? '(histLine > 0 and histPrev <= 0)' : '(histLine < 0 and histPrev >= 0)';
    case 'MACD_HIST': return p.condition === 'above' ? 'histLine > 0' : 'histLine < 0';
    case 'EMA_CROSS':
    case 'MA_CROSS': return p.direction === 'above'
      ? `${pfx}${p.fastPeriod} > ${pfx}${p.slowPeriod}`
      : `${pfx}${p.fastPeriod} < ${pfx}${p.slowPeriod}`;
    case 'PRICE_EMA':
    case 'PRICE_MA': return p.direction === 'above' ? `close > ${pfx}${p.period}` : `close < ${pfx}${p.period}`;
    case 'BB': return p.condition === 'above_upper' ? 'close > bbUpper' : 'close < bbLower';
    case 'DONCHIAN': {
      const period = Math.max(2, Math.round(+(p.period ?? 55)));
      return p.condition === 'breakout_low'
        ? `low < ta.lowest(low, ${period})[1]`
        : `high > ta.highest(high, ${period})[1]`;
    }
    case 'VOLUME_SPIKE': return `volRatio >= ${p.multiplier}`;
    case 'ATR': return `atrVal ${pineOp(p.condition)} ${p.value}`;
    case 'STOCHASTIC': {
      const cond = p.condition || 'k_below';
      const val = p.value ?? 20;
      if (cond === 'k_cross_above_d') return 'ta.crossover(stochK, stochD)';
      if (cond === 'k_cross_below_d') return 'ta.crossunder(stochK, stochD)';
      if (cond === 'k_below') return `stochK < ${val}`;
      if (cond === 'k_above') return `stochK > ${val}`;
      if (cond === 'kd_both_below') return `stochK < ${val} and stochD < ${val}`;
      if (cond === 'kd_both_above') return `stochK > ${val} and stochD > ${val}`;
      return 'true';
    }
    case 'ADX': return `adxVal ${pineOp(p.condition)} ${p.value}`;
    case 'DMI': return p.direction === 'bearish' ? 'diMinus > diPlus' : 'diPlus > diMinus';
    case 'SUPERTREND': {
      const cond = p.condition || 'bullish';
      if (cond === 'bullish') return 'stDir < 0';
      if (cond === 'bearish') return 'stDir > 0';
      if (cond === 'flip_bullish') return 'stDir < 0 and stDirPrev > 0';
      if (cond === 'flip_bearish') return 'stDir > 0 and stDirPrev < 0';
      return 'true';
    }
    case 'ICHIMOKU': {
      const cond = p.condition || 'above_cloud';
      if (cond === 'above_cloud') return 'close > math.max(ichiCloudA, ichiCloudB)';
      if (cond === 'below_cloud') return 'close < math.min(ichiCloudA, ichiCloudB)';
      if (cond === 'in_cloud') return 'close >= math.min(ichiCloudA, ichiCloudB) and close <= math.max(ichiCloudA, ichiCloudB)';
      if (cond === 'tk_cross_above') return 'ta.crossover(ichiTenkan, ichiKijun)';
      if (cond === 'tk_cross_below') return 'ta.crossunder(ichiTenkan, ichiKijun)';
      return 'true';
    }
    case 'VWAP': {
      if (p.condition === 'below') return 'close < vwapVal';
      if (p.condition === 'cross_above') return 'ta.crossover(close, vwapVal)';
      if (p.condition === 'cross_below') return 'ta.crossunder(close, vwapVal)';
      return 'close > vwapVal';
    }
    case 'STOCH_RSI': {
      const cond = p.condition || 'k_below';
      const val = p.value ?? 20;
      if (cond === 'k_cross_above_d') return 'ta.crossover(stochRsiK, stochRsiD)';
      if (cond === 'k_cross_below_d') return 'ta.crossunder(stochRsiK, stochRsiD)';
      if (cond === 'k_below') return `stochRsiK < ${val}`;
      if (cond === 'k_above') return `stochRsiK > ${val}`;
      if (cond === 'kd_both_below') return `stochRsiK < ${val} and stochRsiD < ${val}`;
      if (cond === 'kd_both_above') return `stochRsiK > ${val} and stochRsiD > ${val}`;
      return 'true';
    }
    case 'CCI': {
      const val = p.value ?? 100;
      if (p.condition === 'below') return `cciVal < ${val}`;
      if (p.condition === 'cross_above') return `ta.crossover(cciVal, ${val})`;
      if (p.condition === 'cross_below') return `ta.crossunder(cciVal, ${val})`;
      return `cciVal > ${val}`;
    }
    case 'WILLIAMS_R': return p.condition === 'above' ? `wprVal > ${p.value}` : `wprVal < ${p.value}`;
    case 'MFI': return p.condition === 'below' ? `mfiVal < ${p.value}` : `mfiVal > ${p.value}`;
    case 'OBV': {
      if (p.condition === 'below_ema') return 'obvVal < obvEma';
      if (p.condition === 'rising') return 'obvVal > obvVal[1]';
      if (p.condition === 'falling') return 'obvVal < obvVal[1]';
      return 'obvVal > obvEma';
    }
    case 'PSAR': {
      if (p.condition === 'bearish') return 'close < psarVal';
      if (p.condition === 'flip_bullish') return 'close > psarVal and close[1] <= psarPrev';
      if (p.condition === 'flip_bearish') return 'close < psarVal and close[1] >= psarPrev';
      return 'close > psarVal';
    }
    case 'CANDLE_PATTERN': {
      const pat = p.pattern || 'hammer';
      if (pat === 'doji') return 'math.abs(close - open) <= (high - low) * 0.1';
      if (pat === 'hammer') return '(math.min(open,close) - low >= math.abs(close-open)*2) and (high - math.max(open,close) <= math.abs(close-open)*0.5)';
      if (pat === 'shooting_star') return '(high - math.max(open,close) >= math.abs(close-open)*2) and (math.min(open,close) - low <= math.abs(close-open)*0.5)';
      if (pat === 'bullish_engulfing') return '(close > open) and (close[1] < open[1]) and (close > open[1]) and (open < close[1])';
      if (pat === 'bearish_engulfing') return '(close < open) and (close[1] > open[1]) and (open > close[1]) and (close < open[1])';
      if (pat === 'pinbar') return 'math.max(high-math.max(open,close), math.min(open,close)-low) >= math.abs(close-open)*2.5';
      if (pat === 'morning_star') return '(close[2] < open[2]) and (math.abs(close[1]-open[1]) <= (high[1]-low[1])*0.4) and (close > open) and (close > (open[2] + close[2]) / 2)';
      if (pat === 'evening_star') return '(close[2] > open[2]) and (math.abs(close[1]-open[1]) <= (high[1]-low[1])*0.4) and (close < open) and (close < (open[2] + close[2]) / 2)';
      return `true // candle pattern: ${pat}`;
    }
    case 'NEAR_SUPPORT': return `(close >= ta.lowest(low, 50) and close <= ta.lowest(low, 50) * (1 + ${+(p.pct ?? 1)} / 100))`;
    case 'NEAR_RESISTANCE': return `(close <= ta.highest(high, 50) and close >= ta.highest(high, 50) * (1 - ${+(p.pct ?? 1)} / 100))`;
    case 'HIGHER_HIGH': return '(not na(ta.pivothigh(high, 2, 2)) and not na(ta.pivothigh(high[1], 2, 2)) and ta.pivothigh(high, 2, 2) > ta.pivothigh(high[1], 2, 2))';
    case 'LOWER_LOW': return '(not na(ta.pivotlow(low, 2, 2)) and not na(ta.pivotlow(low[1], 2, 2)) and ta.pivotlow(low, 2, 2) < ta.pivotlow(low[1], 2, 2))';
    case 'TREND_MTF': {
      const v = `mtf${(p.timeframe || '4h').replace(/[^a-zA-Z0-9]/g, '')}`;
      if ((p.direction || 'bullish') === 'any') return `(math.abs(${v}Close - ${v}Ema50) / ${v}Ema50 > 0.002)`;
      return (p.direction === 'bearish') ? `${v}Close < ${v}Ema50` : `${v}Close > ${v}Ema50`;
    }
    case 'TREND_ALIGN': {
      const vA = `mtf${(p.tfA || '1h').replace(/[^a-zA-Z0-9]/g, '')}`;
      const vB = `mtf${(p.tfB || '4h').replace(/[^a-zA-Z0-9]/g, '')}`;
      if ((p.alignment || 'full') === 'partial') return `(${vA}Close > ${vA}Ema50 or ${vB}Close > ${vB}Ema50)`;
      return `((${vA}Close > ${vA}Ema50 and ${vB}Close > ${vB}Ema50) or (${vA}Close < ${vA}Ema50 and ${vB}Close < ${vB}Ema50))`;
    }
    case 'TRADINGVIEW_SIGNAL': return `true // TradingView webhook signal${p.signal ? `: ${p.signal}` : ''}`;
    default: return `true // ${BLOCK_DEFS[block.type]?.summary(p) || block.type}`;
  }
}

function condsToPine(blocks) {
  return blocks.map((b, i) => {
    const op = i === 0 ? '' : (b.operator === 'OR' ? ' or ' : ' and ');
    return op + blockToPine(b);
  }).join('');
}

function generatePineScript(name, canvas) {
  const allCondBlocks = [
    ...canvas.filters,
    ...canvas.ifBlocks.flatMap((b) => b.conditions),
    ...canvas.exitConditions,
  ];
  const usesRSI = allCondBlocks.some((b) => b.type === 'RSI');
  const usesRSICross = allCondBlocks.some((b) => b.type === 'RSI_CROSS');
  const usesMACD = allCondBlocks.some((b) => ['MACD_CROSS', 'MACD_HIST'].includes(b.type));
  const usesATR = [...allCondBlocks, ...canvas.ifBlocks.flatMap((b) => b.actions)].some((b) => b.type === 'ATR');
  const usesBB = allCondBlocks.some((b) => b.type === 'BB');
  const usesVol = allCondBlocks.some((b) => b.type === 'VOLUME_SPIKE');
  const usesStoch = allCondBlocks.some((b) => b.type === 'STOCHASTIC');
  const usesADX = allCondBlocks.some((b) => ['ADX', 'DMI'].includes(b.type));
  const adxBlock = allCondBlocks.find((b) => ['ADX', 'DMI'].includes(b.type));
  const adxPeriod = adxBlock?.params.period || 14;
  const supertrendBlock = allCondBlocks.find((b) => b.type === 'SUPERTREND');
  const usesSupertrend = Boolean(supertrendBlock);
  const supertrendPeriod = supertrendBlock?.params.period || 10;
  const supertrendMultiplier = supertrendBlock?.params.multiplier || 3;
  const ichimokuBlock = allCondBlocks.find((b) => b.type === 'ICHIMOKU');
  const usesIchimoku = Boolean(ichimokuBlock);
  const ichimokuTenkan = ichimokuBlock?.params.tenkan || 9;
  const ichimokuKijun = ichimokuBlock?.params.kijun || 26;
  const ichimokuSenkouB = ichimokuBlock?.params.senkouB || 52;
  const vwapBlock = allCondBlocks.find((b) => b.type === 'VWAP');
  const usesVWAP = Boolean(vwapBlock);
  const vwapPeriod = vwapBlock?.params.period || 20;
  const stochRsiBlock = allCondBlocks.find((b) => b.type === 'STOCH_RSI');
  const usesStochRsi = Boolean(stochRsiBlock);
  const stochRsiRsiPeriod = stochRsiBlock?.params.rsiPeriod || 14;
  const stochRsiStochPeriod = stochRsiBlock?.params.stochPeriod || 14;
  const stochRsiKPeriod = stochRsiBlock?.params.kPeriod || 3;
  const stochRsiDPeriod = stochRsiBlock?.params.dPeriod || 3;
  const cciBlock = allCondBlocks.find((b) => b.type === 'CCI');
  const usesCCI = Boolean(cciBlock);
  const cciPeriod = cciBlock?.params.period || 20;
  const williamsBlock = allCondBlocks.find((b) => b.type === 'WILLIAMS_R');
  const usesWilliams = Boolean(williamsBlock);
  const williamsPeriod = williamsBlock?.params.period || 14;
  const mfiBlock = allCondBlocks.find((b) => b.type === 'MFI');
  const usesMFI = Boolean(mfiBlock);
  const mfiPeriod = mfiBlock?.params.period || 14;
  const obvBlock = allCondBlocks.find((b) => b.type === 'OBV');
  const usesOBV = Boolean(obvBlock);
  const obvEmaPeriod = obvBlock?.params.emaPeriod || 20;
  const psarBlock = allCondBlocks.find((b) => b.type === 'PSAR');
  const usesPSAR = Boolean(psarBlock);
  const psarStep = psarBlock?.params.step || 0.02;
  const psarMax = psarBlock?.params.max || 0.2;
  const emaPeriods = new Set();
  const smaPeriods = new Set();
  allCondBlocks.forEach((b) => {
    if (b.type === 'EMA_CROSS' || b.type === 'MA_CROSS') {
      const mt = b.params.maType || 'EMA';
      if (mt === 'SMA') { smaPeriods.add(b.params.fastPeriod); smaPeriods.add(b.params.slowPeriod); }
      else { emaPeriods.add(b.params.fastPeriod); emaPeriods.add(b.params.slowPeriod); }
    }
    if (b.type === 'PRICE_EMA' || b.type === 'PRICE_MA') {
      const mt = b.params.maType || 'EMA';
      if (mt === 'SMA') smaPeriods.add(b.params.period);
      else emaPeriods.add(b.params.period);
    }
  });

  const mtfTfSet = new Set();
  allCondBlocks.forEach((b) => {
    if (b.type === 'TREND_MTF' && b.params.timeframe) mtfTfSet.add(b.params.timeframe);
    if (b.type === 'TREND_ALIGN') {
      if (b.params.tfA) mtfTfSet.add(b.params.tfA);
      if (b.params.tfB) mtfTfSet.add(b.params.tfB);
    }
  });

  const L = [];
  L.push('//@version=5');
  L.push(`strategy("${name}", overlay=true, default_qty_type=strategy.percent_of_equity, default_qty_value=1)`);
  L.push('');
  L.push('// ── Indicators ──');
  const customBlockIds = [...new Set(allCondBlocks
    .filter((b) => String(b.type || '').startsWith(CUSTOM_BLOCK_PREFIX))
    .map((b) => b.type.slice(CUSTOM_BLOCK_PREFIX.length)))];
  for (const id of customBlockIds) {
    const meta = customIndicatorMeta[id];
    if (!meta) continue;
    L.push(`// Custom indicator: ${meta.name}`);
    for (const line of meta.bodyLines) L.push(line);
  }
  if (usesRSI || usesRSICross) {
    const p = allCondBlocks.find((b) => b.type === 'RSI' || b.type === 'RSI_CROSS')?.params.period || 14;
    L.push(`rsiVal = ta.rsi(close, ${p})`);
    if (usesRSICross) L.push('rsiPrev = rsiVal[1]');
  }
  if (usesMACD) {
    L.push('[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)');
    L.push('histPrev = histLine[1]');
  }
  if (usesATR) L.push('atrVal = ta.atr(14)');
  [...emaPeriods].forEach((p) => L.push(`ema${p} = ta.ema(close, ${p})`));
  [...smaPeriods].forEach((p) => L.push(`sma${p} = ta.sma(close, ${p})`));
  if (usesBB) {
    const p = allCondBlocks.find((b) => b.type === 'BB')?.params.period || 20;
    L.push(`[bbMid, bbUpper, bbLower] = ta.bb(close, ${p}, 2.0)`);
  }
  if (usesVol) {
    L.push('volAvg = ta.sma(volume, 20)');
    L.push('volRatio = volume / volAvg');
  }
  if (usesStoch) {
    const stochBlock = allCondBlocks.find((b) => b.type === 'STOCHASTIC');
    const kp = stochBlock?.params.kPeriod || 14;
    const dp = stochBlock?.params.dPeriod || 3;
    L.push(`stochK = ta.stoch(close, high, low, ${kp})`);
    L.push(`stochD = ta.sma(stochK, ${dp})`);
    L.push('stochKPrev = stochK[1]');
    L.push('stochDPrev = stochD[1]');
  }
  if (usesADX) {
    L.push(`[diPlus, diMinus, adxVal] = ta.dmi(${adxPeriod}, ${adxPeriod})`);
  }
  if (usesSupertrend) {
    L.push(`[stValue, stDir] = ta.supertrend(${supertrendMultiplier}, ${supertrendPeriod})`);
    L.push('stDirPrev = stDir[1]');
  }
  if (usesIchimoku) {
    L.push(`ichiTenkan = (ta.highest(high, ${ichimokuTenkan}) + ta.lowest(low, ${ichimokuTenkan})) / 2`);
    L.push(`ichiKijun = (ta.highest(high, ${ichimokuKijun}) + ta.lowest(low, ${ichimokuKijun})) / 2`);
    L.push(`ichiSenkouB = (ta.highest(high, ${ichimokuSenkouB}) + ta.lowest(low, ${ichimokuSenkouB})) / 2`);
    L.push('ichiSenkouA = (ichiTenkan + ichiKijun) / 2');
    L.push(`ichiCloudA = ichiSenkouA[${ichimokuKijun}]`);
    L.push(`ichiCloudB = ichiSenkouB[${ichimokuKijun}]`);
  }
  if (usesVWAP) {
    L.push(`vwapVal = math.sum(hlc3 * volume, ${vwapPeriod}) / math.sum(volume, ${vwapPeriod})`);
  }
  if (usesStochRsi) {
    L.push(`stochRsiBase = ta.rsi(close, ${stochRsiRsiPeriod})`);
    L.push(`stochRsiRaw = ta.stoch(stochRsiBase, stochRsiBase, stochRsiBase, ${stochRsiStochPeriod})`);
    L.push(`stochRsiK = ta.sma(stochRsiRaw, ${stochRsiKPeriod})`);
    L.push(`stochRsiD = ta.sma(stochRsiK, ${stochRsiDPeriod})`);
  }
  if (usesCCI) L.push(`cciVal = ta.cci(close, ${cciPeriod})`);
  if (usesWilliams) L.push(`wprVal = ta.wpr(${williamsPeriod})`);
  if (usesMFI) L.push(`mfiVal = ta.mfi(hlc3, ${mfiPeriod})`);
  if (usesOBV) {
    L.push('obvVal = ta.obv');
    L.push(`obvEma = ta.ema(obvVal, ${obvEmaPeriod})`);
  }
  if (usesPSAR) {
    L.push(`psarVal = ta.sar(${psarStep}, ${psarStep}, ${psarMax})`);
    L.push('psarPrev = psarVal[1]');
  }
  if (mtfTfSet.size > 0) {
    L.push('// ── Multi-Timeframe Trends ──');
    mtfTfSet.forEach((tf) => {
      const ptf = TF_TO_PINE[tf] || '60';
      const v = `mtf${tf.replace(/[^a-zA-Z0-9]/g, '')}`;
      L.push(`${v}Close = request.security(syminfo.tickerid, "${ptf}", close)`);
      L.push(`${v}Ema50 = request.security(syminfo.tickerid, "${ptf}", ta.ema(close, 50))`);
    });
  }

  if (canvas.filters.length > 0) {
    L.push('');
    L.push('// ── Filters ──');
    const fConds = canvas.filters.map((b) => blockToPine(b)).filter(Boolean);
    L.push(`filterPass = ${fConds.join(' and ')}`);
  } else {
    L.push('filterPass = true');
  }

  L.push('');
  L.push('// ── Entry Logic ──');
  const protection = [];
  let branchSeq = 0;
  const ENTRY_TYPES = ['ENTER_POSITION', 'ENTER_LONG', 'ENTER_SHORT'];

  const branchHasAction = (b) => (b.actions || []).some((a) => (
    ENTRY_TYPES.includes(a.type) || a.type === 'EXIT_POSITION' || a.type === 'ALERT_ONLY'
  ));
  const chainHasAction = (chain) => (chain || []).some((b) => branchHasAction(b) || chainHasAction(b.children || []));
  const branchHasExit = (b) => (b.actions || []).some((a) => a.type === 'EXIT_POSITION');
  const chainHasExit = (chain) => (chain || []).some((b) => branchHasExit(b) || chainHasExit(b.children || []));

  // Translate one IF branch's actions. Returns raw (unindented) Pine lines.
  // mode 'entry' emits the position-opening side; mode 'exit' emits close_all
  // for branches that carry an EXIT_POSITION action.
  const actionLines = (ifBlock, seq, mode = 'entry') => {
    const actions = ifBlock.actions || [];
    const entry = actions.find((b) => ENTRY_TYPES.includes(b.type));
    const alertOnly = actions.some((b) => b.type === 'ALERT_ONLY');
    const exit = actions.some((b) => b.type === 'EXIT_POSITION');
    const lines = [];
    if (mode === 'exit') {
      if (exit) lines.push(`strategy.close_all(comment="Exit Block ${seq}", immediately=true)`);
      return lines;
    }
    if (entry) {
      const isShort = entry.type === 'ENTER_POSITION'
        ? entry.params?.direction === 'short'
        : entry.type === 'ENTER_SHORT';
      const leverage = entry.type === 'ENTER_POSITION'
        ? Math.max(1, Math.min(125, Number(entry.params?.leverage) || 1))
        : 1;
      const sizeType = entry.type === 'ENTER_POSITION' ? entry.params?.sizeType : 'pct_capital';
      const sizeValue = entry.type === 'ENTER_POSITION'
        ? Math.max(0.01, Number(entry.params?.sizeValue) || 2)
        : 2;
      const slPnl = entry.type === 'ENTER_POSITION' ? Math.max(0, Number(entry.params?.slPnl) || 0) : 0;
      const tpPnl = entry.type === 'ENTER_POSITION' ? Math.max(0, Number(entry.params?.tpPnl) || 0) : 0;
      const stopMode = entry.type === 'ENTER_POSITION' ? (entry.params?.stopMode || 'pnl') : 'pnl';
      const atrMult = Math.max(0.1, Number(entry.params?.atrMult) || 2);
      const atrStopPeriod = Math.max(1, Math.round(Number(entry.params?.atrPeriod) || 20));
      const entryName = isShort ? `"Short${seq}"` : `"Long${seq}"`;
      const stratDir = isShort ? 'strategy.short' : 'strategy.long';
      const qtyVar = `qty${seq}`;
      const qtyExpr = sizeType === 'fixed_usdt'
        ? `(${sizeValue} * ${leverage}) / close`
        : `(strategy.equity * ${sizeValue / 100} * ${leverage}) / close`;
      lines.push(`${qtyVar} = ${qtyExpr}`);
      lines.push(`strategy.entry(${entryName}, ${stratDir}, qty=${qtyVar})`);

      // Stops are set in their own block below, from the real fill price.
      if (stopMode === 'atr' || slPnl > 0 || tpPnl > 0) {
        protection.push({ index: seq, entryName, isShort, slPnl, tpPnl, stopMode, atrMult, atrStopPeriod });
      }
    } else if (alertOnly) {
      lines.push('alert("Strategy signal triggered", alert.freq_once_per_bar)');
    }
    return lines;
  };

  // Emit an IF / ELSE IF / ELSE chain (nested chains included). A branch with
  // no action still has to exist in the chain: the Scanr engine stops at the
  // first matching branch even when that branch does nothing, so dropping it
  // would let a later branch fire when it must not. Pine needs a statement in
  // every block, so empty branches get a harmless local assignment.
  //
  // mode 'entry' emits the chain that opens positions (gated by filterPass by
  // the caller). mode 'exit' emits the same branch structure with only the
  // close_all calls, and it is emitted OUTSIDE the filter gate: the engine's
  // findExitAction skips filters, so an old entry filter must never leave a
  // TradeView position open that the app would have closed.
  const emitChain = (chain, indent, fallback = [], mode = 'entry') => {
    const lines = [];
    const branches = chain || [];
    const hasOwn = mode === 'exit' ? branchHasExit : branchHasAction;
    const hasKids = mode === 'exit' ? chainHasExit : chainHasAction;
    const hasAny = branches.some((b) => hasOwn(b) || hasKids(b.children || []))
      || fallback.length > 0;
    if (!hasAny) return lines;

    let emitted = 0;
    let hasElse = false;
    for (const b of branches) {
      branchSeq += 1;
      const seq = branchSeq;
      const own = actionLines(b, seq, mode);
      const kids = (b.children || []).length > 0 && hasKids(b.children);
      let body;
      if (kids) {
        const childFallback = own.length ? own : fallback;
        body = emitChain(b.children, `${indent}    `, childFallback, mode);
        if (!body.length) {
          const raw = childFallback.length ? childFallback : [`noop${seq} = false`];
          body = raw.map((line) => `${indent}    ${line}`);
        }
      } else {
        const raw = own.length ? own : (fallback.length ? fallback : [`noop${seq} = false`]);
        body = raw.map((line) => `${indent}    ${line}`);
      }

      let keyword;
      let condition = '';
      if (b.type === 'else') {
        // An ELSE with no earlier branch is "always": give it a real IF header.
        if (emitted === 0) { keyword = 'if'; condition = ' true'; } else { keyword = 'else'; }
      } else {
        keyword = emitted === 0 ? 'if' : 'else if';
        condition = ` ${b.conditions.length > 0 ? condsToPine(b.conditions) : 'false'}`;
      }
      lines.push(`${indent}${keyword}${condition}`);
      lines.push(...body);
      emitted += 1;
      if (b.type === 'else') { hasElse = true; break; }
    }

    if (fallback.length && !hasElse) {
      lines.push(`${indent}else`);
      lines.push(...fallback.map((line) => `${indent}    ${line}`));
    }
    return lines;
  };

  // Exit actions first: they must run whether or not the entry filters pass.
  const exitLines = emitChain(canvas.ifBlocks, '', [], 'exit');
  if (exitLines.length) {
    L.push('// Exit actions (closures run even when the entry filters fail)');
    L.push('if strategy.position_size != 0');
    L.push(...exitLines.map((line) => `    ${line}`));
  }

  const entryLines = emitChain(canvas.ifBlocks, '    ');
  if (entryLines.length) {
    L.push('if filterPass');
    L.push(...entryLines);
  }

  // SL/TP must be measured from the price the entry actually filled at, and
  // only once per trade. Issuing strategy.exit inside the entry block anchored
  // it to the signal bar's close and re-issued it on every qualifying bar, so
  // the stop drifted with price instead of staying where it was placed.
  if (protection.length) {
    L.push('');
    L.push('// ── Stops and targets (from the real fill price, set once per trade) ──');
    for (const p of protection) {
      const i = p.index;
      const side = p.isShort ? 'strategy.position_size < 0' : 'strategy.position_size > 0';
      const qty = `posQty${i}`;
      const entryVar = `posEntry${i}`;
      L.push(`if ${side} and strategy.position_size[1] == 0`);
      L.push(`    ${entryVar} = strategy.position_avg_price`);
      L.push(`    ${qty} = math.abs(strategy.position_size)`);
      const exitArgs = [];
      if (p.stopMode === 'atr') {
        const dist = `(ta.atr(${p.atrStopPeriod}) * ${p.atrMult})`;
        exitArgs.push(p.isShort ? `stop=${entryVar} + ${dist}` : `stop=${entryVar} - ${dist}`);
      } else if (p.slPnl > 0) {
        exitArgs.push(p.isShort ? `stop=${entryVar} + ${p.slPnl} / ${qty}` : `stop=${entryVar} - ${p.slPnl} / ${qty}`);
      }
      if (p.tpPnl > 0) exitArgs.push(p.isShort ? `limit=${entryVar} - ${p.tpPnl} / ${qty}` : `limit=${entryVar} + ${p.tpPnl} / ${qty}`);
      L.push(`    strategy.exit("Exit${i}", from_entry=${p.entryName}, ${exitArgs.join(', ')})`);
    }
  }

  if (canvas.exitConditions.length > 0) {
    L.push('');
    L.push('// ── Exit Conditions ──');
    L.push('if strategy.position_size != 0');
    L.push(`    if ${condsToPine(canvas.exitConditions)}`);
    // immediately=true fills at this bar's close, like the Scanr engine; a plain
    // strategy.close_all() would fill at the next bar's open.
    L.push('        strategy.close_all(comment="Exit condition", immediately=true)');
  }

  return L.join('\n');
}

export default function Strategy() {
  return <StrategyContent />;
}

function BlockCard({ block, idx, zoneKey, onRemove, onToggleOp, onEdit }) {
  const def = BLOCK_DEFS[block.type];
  if (!def) return null;
  const isConditionZone = zoneKey === 'exit' || (zoneKey.startsWith('if:') && zoneKey.endsWith(':conditions'));
  const showOp = isConditionZone && idx > 0;
  const op = block.operator || 'AND';
  return (
    <div className="strat-block-card" onClick={() => onEdit(zoneKey, block.id)}>
      {showOp && (
        <button
          type="button"
          className={`bc-op ${op.toLowerCase()}`}
          title="Click to toggle"
          onClick={(e) => { e.stopPropagation(); onToggleOp(zoneKey, block.id); }}
        >
          {op}
        </button>
      )}
      <span className="bc-icon">{def.icon}</span>
      <span className="bc-label">{def.label}</span>
      <span className="bc-params">{def.summary(block.params)}</span>
      <button type="button" className="bc-remove" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(zoneKey, block.id); }}>✕</button>
    </div>
  );
}

function IfBlockCard({
  ifb, idx, parentId, depth, canDelete, timeframes = STRAT_TIMEFRAMES,
  dragOverZone,
  onDragOverZone, onDragLeaveZone, onDropZone,
  onRemoveBlock, onToggleOperator, onEditBlock,
  onRemoveIf, onAddElseIf, onAddElse, onIfTimeframeChange,
}) {
  const typeLabel = ifb.type === 'if' ? '🔵 IF' : ifb.type === 'elseif' ? '🟡 ELSE IF' : '⚫ ELSE';
  const condZoneKey = `if:${ifb.id}:conditions`;
  const actZoneKey = `if:${ifb.id}:actions`;

  return (
    <div
      className={`strat-if-block if-type-${ifb.type}${depth > 1 ? ' nested-if' : ''}`}
      style={depth > 1 ? { marginLeft: '0.85rem' } : undefined}
    >
      <div className="strat-if-header">
        <span className="if-header-type">{typeLabel}</span>
        {ifb.type !== 'else' && (
          <select
            className="if-tf-sel"
            title="Timeframe for this IF block's conditions"
            value={ifb.timeframe || '5m'}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onIfTimeframeChange(ifb.id, e.target.value)}
          >
            {timeframes.map((tf) => (
              <option key={tf} value={tf}>{tf === '1d' ? '1D' : tf}</option>
            ))}
          </select>
        )}
        <span className="if-depth-badge">L{depth}</span>
        {canDelete && (
          <button type="button" className="if-delete-btn" title="Delete block" onClick={() => onRemoveIf(ifb.id)}>✕</button>
        )}
      </div>

      <div className="strat-if-body">
        {ifb.type !== 'else' && (
          <>
            <div className="strat-if-sublabel">Conditions — drag here</div>
            <div
              data-zone-key={condZoneKey}
              className={`strat-zone-drop${dragOverZone === condZoneKey ? ' drag-over' : ''}`}
              onDragOver={(e) => onDragOverZone(e, condZoneKey)}
              onDragLeave={() => onDragLeaveZone(condZoneKey)}
              onDrop={(e) => onDropZone(e, condZoneKey)}
            >
              {ifb.conditions.length === 0
                ? <div className="strat-zone-empty">Drop condition blocks here</div>
                : ifb.conditions.map((blk, i) => (
                  <BlockCard
                    key={blk.id}
                    block={blk}
                    idx={i}
                    zoneKey={condZoneKey}
                    onRemove={onRemoveBlock}
                    onToggleOp={onToggleOperator}
                    onEdit={onEditBlock}
                  />
                ))}
            </div>
          </>
        )}

        <div className="strat-then-label">THEN</div>
        <div
          data-zone-key={actZoneKey}
          className={`strat-zone-drop${dragOverZone === actZoneKey ? ' drag-over' : ''}`}
          onDragOver={(e) => onDragOverZone(e, actZoneKey)}
          onDragLeave={() => onDragLeaveZone(actZoneKey)}
          onDrop={(e) => onDropZone(e, actZoneKey)}
        >
          {ifb.actions.length === 0 && (ifb.children || []).length === 0 && (
            <div className="strat-zone-empty">
              {depth >= 3
                ? 'Drop action blocks here (Enter Position, Exit, Alert)'
                : 'Drop actions or IF / ELSE blocks here (Enter Position, Exit, Alert)'}
            </div>
          )}

          {ifb.actions.map((blk, i) => (
            <BlockCard
              key={blk.id}
              block={blk}
              idx={i}
              zoneKey={actZoneKey}
              onRemove={onRemoveBlock}
              onToggleOp={onToggleOperator}
              onEdit={onEditBlock}
            />
          ))}

          {(ifb.children || []).length > 0 && (
            <IfChain
              blocks={ifb.children}
              parentId={ifb.id}
              depth={depth + 1}
              timeframes={timeframes}
              dragOverZone={dragOverZone}
              onDragOverZone={onDragOverZone}
              onDragLeaveZone={onDragLeaveZone}
              onDropZone={onDropZone}
              onRemoveBlock={onRemoveBlock}
              onToggleOperator={onToggleOperator}
              onEditBlock={onEditBlock}
              onRemoveIf={onRemoveIf}
              onAddElseIf={onAddElseIf}
              onAddElse={onAddElse}
              onIfTimeframeChange={onIfTimeframeChange}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function IfChain(props) {
  const {
    blocks, parentId, depth, timeframes = STRAT_TIMEFRAMES,
  } = props;
  const list = blocks || [];
  const nonElse = list.filter((block) => block.type !== 'else');
  const hasElse = list.some((block) => block.type === 'else');

  return list.map((ifb, idx) => (
    <Fragment key={ifb.id}>
      <IfBlockCard
        ifb={ifb}
        idx={idx}
        parentId={parentId}
        depth={depth}
        canDelete={!(depth === 1 && idx === 0)}
        timeframes={timeframes}
        dragOverZone={props.dragOverZone}
        onDragOverZone={props.onDragOverZone}
        onDragLeaveZone={props.onDragLeaveZone}
        onDropZone={props.onDropZone}
        onRemoveBlock={props.onRemoveBlock}
        onToggleOperator={props.onToggleOperator}
        onEditBlock={props.onEditBlock}
        onRemoveIf={props.onRemoveIf}
        onAddElseIf={props.onAddElseIf}
        onAddElse={props.onAddElse}
        onIfTimeframeChange={props.onIfTimeframeChange}
      />
      {ifb.type !== 'else' && (
        <div className="strat-add-btn-wrap" style={depth > 1 ? { marginLeft: '0.85rem' } : undefined}>
          <button type="button" className="strat-add-if-btn" onClick={() => props.onAddElseIf(parentId, idx)}>+ Add ELSE IF</button>
          {!hasElse && idx === nonElse.length - 1 && (
            <button type="button" className="strat-add-if-btn else" onClick={() => props.onAddElse(parentId)}>+ Add ELSE</button>
          )}
        </div>
      )}
    </Fragment>
  ));
}

function StrategyContent() {
  const navigate = useNavigate();
  const { confirm, alert: notify } = useConfirm();
  const { activeMode } = useAuth();
  const isForex = activeMode === 'forex';
  const defaultTf = isForex ? '15m' : '5m';
  const fxTimeframes = STRAT_TIMEFRAMES.filter((tf) => tf !== '3m');
  const freshCanvas = () => ({
    filters: [],
    ifBlocks: [{ ...emptyIfBlocks()[0], timeframe: defaultTf }],
    exitConditions: [],
  });
  // ── Strategy meta + canvas state ──
  const [stratName, setStratName] = useState('Untitled Strategy');
  const [coinsText, setCoinsText] = useState(() => (activeMode === 'forex' ? 'EUR_USD' : 'BTCUSDT'));
  const [timeframe, setTimeframe] = useState(defaultTf);
  const [scanInterval, setScanInterval] = useState('30');
  const [exchange, setExchange] = useState(isForex ? 'oanda' : 'binance');
  const [exchangeAccount, setExchangeAccount] = useState('');
  const [defaultExchange, setDefaultExchange] = useState(isForex ? 'oanda' : 'binance');
  const [maxTrades, setMaxTrades] = useState('3');
  const [drawdownLimit, setDrawdownLimit] = useState('50');
  const [canvas, setCanvas] = useState(freshCanvas);
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [currentStrategyId, setCurrentStrategyId] = useState(null);
  const [strategies, setStrategies] = useState([]);
  const [customIndicators, setCustomIndicators] = useState([]);

  // ── Block edit modal ──
  const [editingBlock, setEditingBlock] = useState(null); // { zoneKey, blockId, type }
  const [editValues, setEditValues] = useState({});
  const [previewExpanded, setPreviewExpanded] = useState(false);

  // ── Overwrite modal ──
  const [overwrite, setOverwrite] = useState(null); // { name, existing, body }

  // ── Pine modal ──
  const [pineOpen, setPineOpen] = useState(false);

  // ── Misc UI ──
  const [dragOverZone, setDragOverZone] = useState(null);
  const [mobilePicker, setMobilePicker] = useState(null);
  const [touchDragType, setTouchDragType] = useState(null);
  const touchDragRef = useRef(null);
  const touchGhostRef = useRef(null);
  const suppressChipClickRef = useRef(false);
  const [collapsedCats, setCollapsedCats] = useState(() => new Set());
  const [mobileCat, setMobileCat] = useState('ALL');
  const [toast, setToast] = useState(null);
  const [blockSearch, setBlockSearch] = useState('');
  const [libCategory, setLibCategory] = useState('ALL');
  // Desktop block library stays open; the "All blocks" button in its heading
  // opens a quick-pick popup with search + category pills (same pattern as the
  // Indicator Builder's Add Step picker).
  const [libPopOpen, setLibPopOpen] = useState(false);
  const [libPopSearch, setLibPopSearch] = useState('');
  const [libPopCat, setLibPopCat] = useState('ALL');
  const libPopRef = useRef(null);
  useFocusTrap(libPopRef, libPopOpen);

  const toastTimerRef = useRef(null);
  const blockSearchRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2500);
  }, []);

  // ── Data loading ──
  const loadStrategies = useCallback(async () => {
    try {
      const d = await api.get('/api/strategy');
      if (!d.ok) return;
      setStrategies((d.strategies || []).filter((s) => (s.assetClass === 'forex') === isForex));
    } catch (e) { console.error('loadStrategies', e); }
  }, [isForex]);

  useEffect(() => {
    loadStrategies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Saved custom indicators become a "CUSTOM" category in the block palette.
  useEffect(() => {
    let cancelled = false;
    api.get('/api/indicators')
      .then((d) => {
        if (cancelled) return;
        const list = d?.indicators || [];
        registerCustomIndicatorBlocks(list);
        setCustomIndicators(list);
      })
      .catch(() => { /* no custom indicators available */ });
    return () => { cancelled = true; };
  }, []);

  // ── Auto-scroll canvas while dragging a block near the viewport edge ──
  useEffect(() => {
    let scrollInterval = null;
    let dragClientY = 0;
    const ZONE = 100, SPEED = 8;
    function tick() {
      const wh = window.innerHeight;
      if (dragClientY > wh - ZONE) window.scrollBy(0, SPEED * ((dragClientY - (wh - ZONE)) / ZONE));
      else if (dragClientY < ZONE) window.scrollBy(0, -SPEED * ((ZONE - dragClientY) / ZONE));
    }
    function onDragOver(e) {
      dragClientY = e.clientY;
      if (!scrollInterval) scrollInterval = setInterval(tick, 16);
    }
    function stop() { if (scrollInterval) { clearInterval(scrollInterval); scrollInterval = null; } }
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragend', stop);
    document.addEventListener('drop', stop);
    return () => {
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragend', stop);
      document.removeEventListener('drop', stop);
      stop();
    };
  }, []);

  useEffect(() => {
    api.get('/api/settings')
      .then(() => setDefaultExchange('binance'))
      .catch(() => {});
  }, []);

  // ── Save / load / delete ──
  const applyStrategy = useCallback((s) => {
    const savedCoins = (s.coins || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    setCurrentStrategyId(s._id);
    setStratName(s.name || 'My Strategy');
    setCoinsText(savedCoins.join(', '));
    setTimeframe(s.timeframe || defaultTf);
    setScanInterval(String(s.scanInterval || 30));
    setExchange(isForex ? 'oanda' : 'binance');
    setExchangeAccount(isForex ? (s.exchangeAccount || '') : '');
    setMaxTrades(String(s.maxTradesPerDay || 3));
    setDrawdownLimit(String(s.dailyDrawdownLimit || 50));

    const blk = (s.blocks && typeof s.blocks === 'object' && !Array.isArray(s.blocks)) ? s.blocks : {};
    const asList = (value) => (Array.isArray(value) ? value : []);
    let nextCanvas;
    if (Array.isArray(blk.ifBlocks) && blk.ifBlocks.length > 0) {
      nextCanvas = {
        filters: asList(blk.filters).map(normalizeBlock),
        ifBlocks: asList(blk.ifBlocks).map(normalizeIfBlock),
        exitConditions: asList(blk.exitConditions).map(normalizeBlock),
      };
    } else {
      nextCanvas = {
        filters: asList(blk.filters).map(normalizeBlock),
        ifBlocks: [normalizeIfBlock({ id: 'if_main', type: 'if', conditions: asList(blk.conditions), actions: asList(blk.actions) })],
        exitConditions: [],
      };
    }
    if (nextCanvas.ifBlocks.length === 0) nextCanvas.ifBlocks = emptyIfBlocks();
    const migrated = migrateLegacyCanvas(nextCanvas);
    setCanvas(migrated.canvas);
    setLegacyNotice(migrated.migrated);
  }, [defaultTf, isForex]);

  const stratLoad = useCallback((id) => {
    if (!id) return;
    const s = strategies.find((s2) => s2._id === id);
    if (!s) return;
    applyStrategy(s);
  }, [strategies, applyStrategy]);

  // Deep link from the Strategies studio: /strategy?load=<id> opens that saved
  // strategy straight into the canvas (used by "Configure" / "Open builder").
  const deepLinkApplied = useRef(false);
  useEffect(() => {
    if (deepLinkApplied.current || !strategies.length) return;
    const id = new URLSearchParams(window.location.search).get('load');
    if (!id) return;
    deepLinkApplied.current = true;
    stratLoad(id);
    // Drop the query param so a later refresh doesn't re-apply a stale id.
    window.history.replaceState({}, '', window.location.pathname);
  }, [strategies, stratLoad]);

  const stratNew = useCallback(() => {
    setCurrentStrategyId(null);
    setCanvas({ filters: [], ifBlocks: [{ ...emptyIfBlocks()[0], timeframe: defaultTf }], exitConditions: [] });
    setLegacyNotice(false);
    setStratName('Untitled Strategy');
    setCoinsText(isForex ? 'EUR_USD' : '');
    setTimeframe(defaultTf);
    setScanInterval('30');
    setExchange(isForex ? 'oanda' : defaultExchange);
    setExchangeAccount('');
    setMaxTrades('3');
    setDrawdownLimit('50');
  }, [defaultExchange, defaultTf, isForex]);

  const clearCanvas = useCallback(async () => {
    const ok = await confirm({
      title: 'Clear every block?',
      message: 'All filters, IF conditions and actions are removed. The strategy name and settings stay.',
      confirmLabel: 'Clear canvas',
      tone: 'danger',
    });
    if (!ok) return;
    setCanvas({ filters: [], ifBlocks: emptyIfBlocks(), exitConditions: [] });
    setLegacyNotice(false);
    showToast('Canvas cleared');
  }, [confirm, showToast]);

  const doPostStrategy = useCallback(async (body) => {
    try {
      const d = await api.post('/api/strategy', body);
      if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown error' }); return null; }
      setCurrentStrategyId(d.strategy._id);
      setLegacyNotice(false);
      showToast('Strategy saved ✓');
      loadStrategies();
      return d.strategy._id;
    } catch (e) { notify({ title: 'Save failed', message: e.message }); return null; }
  }, [loadStrategies, notify, showToast]);

  const stratSave = useCallback(async () => {
    const name = stratName.trim() || 'Untitled Strategy';
    const pineScript = generatePineScript(name, canvas);
    const ifTimeframes = [...collectIfTimeframes(canvas.ifBlocks)];
    const parsedCoins = parseCoins(coinsText, isForex);
    const body = {
      name,
      blocks: canvas,
      pineScript,
      coins: parsedCoins,
      // The hidden primary is only a fallback for filters/exit conditions.
      timeframe: ifTimeframes[0] || timeframe || defaultTf,
      extraTimeframes: [],
      scanInterval: parseInt(scanInterval, 10) || 30,
      exchange: isForex ? 'oanda' : exchange,
      venue: isForex ? 'oanda' : 'binance',
      assetClass: isForex ? 'forex' : 'crypto',
      exchangeAccount: isForex ? exchangeAccount : '',
      maxTradesPerDay: parseInt(maxTrades, 10) || 3,
      dailyDrawdownLimit: parseFloat(drawdownLimit) || 50,
    };
    try {
      if (currentStrategyId) {
        const d = await api.put(`/api/strategy/${currentStrategyId}`, body);
        if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown error' }); return null; }
        setLegacyNotice(false);
        showToast('Strategy saved ✓');
        loadStrategies();
        return currentStrategyId;
      } else {
        const existing = strategies.find((s) => (s.assetClass === 'forex') === isForex && s.name.trim().toLowerCase() === name.toLowerCase());
        if (existing) { setOverwrite({ name, existing, body }); return null; }
        return await doPostStrategy(body);
      }
    } catch (e) { notify({ title: 'Save failed', message: e.message }); return null; }
  }, [stratName, canvas, coinsText, timeframe, scanInterval, exchange, exchangeAccount, maxTrades, drawdownLimit, currentStrategyId, strategies, doPostStrategy, loadStrategies, notify, showToast, isForex, defaultTf]);

  const openBacktest = useCallback(async () => {
    const id = await stratSave();
    if (id) navigate(`/backtest?mode=strategy&strategy=${id}`);
  }, [stratSave, navigate]);

  const confirmOverwrite = useCallback(async () => {
    if (!overwrite) return;
    const { existing, body } = overwrite;
    setOverwrite(null);
    try {
      const d = await api.put(`/api/strategy/${existing._id}`, body);
      if (!d.ok) { notify({ title: 'Save failed', message: d.error || 'Unknown' }); return; }
      setCurrentStrategyId(existing._id);
      setLegacyNotice(false);
      showToast('Strategy overwritten ✓');
      loadStrategies();
    } catch (e) { notify({ title: 'Could not save', message: e.message }); }
  }, [overwrite, loadStrategies, notify, showToast]);

  const saveOverwriteAsNew = useCallback(async () => {
    if (!overwrite) return;
    const { body } = overwrite;
    setOverwrite(null);
    await doPostStrategy(body);
  }, [overwrite, doPostStrategy]);

  const stratDelete = useCallback(async () => {
    if (!currentStrategyId) return;
    const ok = await confirm({
      title: `Delete "${stratName.trim() || 'this strategy'}"?`,
      message: 'The strategy and its saved rules are removed permanently. This cannot be undone.',
      confirmLabel: 'Delete strategy',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const d = await api.del(`/api/strategy/${currentStrategyId}`);
      if (!d.ok) { notify({ title: 'Delete failed', message: d.error || 'Unknown' }); return; }
      showToast('Strategy deleted');
      const delId = currentStrategyId;
      const dList = await api.get('/api/strategy');
      const list = dList.strategies || [];
      setStrategies(list);
      const remaining = list.filter((s) => s._id !== delId);
      if (remaining.length > 0) stratLoad(remaining[0]._id);
      else stratNew();
    } catch (e) { notify({ title: 'Could not delete', message: e.message }); }
  }, [confirm, currentStrategyId, stratName, stratLoad, stratNew, showToast, notify]);

  // ── IF timeframe controls ──
  const setIfTimeframe = useCallback((id, value) => {
    const nextValue = value || '5m';
    const current = findIfInChain(canvas.ifBlocks, id);
    if (current?.timeframe === nextValue) return;

    const others = new Set();
    const walk = (chain) => {
      for (const block of chain || []) {
        if (block.id !== id && block.timeframe) others.add(block.timeframe);
        walk(block.children || []);
      }
    };
    walk(canvas.ifBlocks);
    if (!others.has(nextValue) && others.size >= 3) {
      showToast('Maximum 3 different timeframes per strategy');
      return;
    }

    setCanvas((prev) => ({
      ...prev,
      ifBlocks: updateIfInChain(prev.ifBlocks, id, (block) => ({
        ...block,
        timeframe: nextValue,
      })),
    }));
  }, [canvas, showToast]);

  // ── Canvas block CRUD ──
  const handleBlockDrop = useCallback((zoneKey, blockType) => {
    const def = BLOCK_DEFS[blockType];
    if (!def) return false;

    const isLogicBlock = ['IF', 'ELSE_IF', 'ELSE'].includes(blockType);
    if (isLogicBlock) {
      if (!zoneKey.startsWith('if:') || !zoneKey.endsWith(':actions')) return false;
      const parentId = zoneKey.split(':')[1];
      const parent = findIfInChain(canvas.ifBlocks, parentId);
      const depth = getIfDepth(canvas.ifBlocks, parentId);
      if (!parent || !depth || depth >= 3) return false;

      const type = blockType === 'ELSE_IF' ? 'elseif' : blockType === 'ELSE' ? 'else' : 'if';
      const child = {
        id: newId('if'), type, timeframe: parent.timeframe || '5m', conditions: [], actions: [], children: [],
      };
      const children = [...(parent.children || [])];
      if (type === 'else') {
        if (children.some((item) => item.type === 'else')) return false;
        children.push(child);
      } else {
        const elseIdx = children.findIndex((item) => item.type === 'else');
        children.splice(elseIdx >= 0 ? elseIdx : children.length, 0, child);
      }
      setCanvas((prev) => ({
        ...prev,
        ifBlocks: updateIfInChain(prev.ifBlocks, parentId, (block) => ({ ...block, children })),
      }));
      return true;
    }

    let zoneType = zoneKey;
    if (zoneKey.startsWith('if:')) zoneType = zoneKey.split(':')[2];
    else if (zoneKey === 'exit') zoneType = 'conditions';
    if (!def.zones.includes(zoneType)) return false;

    const block = { id: newId('blk'), type: blockType, params: { ...def.defaults }, operator: 'AND' };
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, [...arr, block]);
    });
    return true;
  }, [canvas]);

  const removeBlock = useCallback((zoneKey, blockId) => {
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, arr.filter((b) => b.id !== blockId));
    });
  }, []);

  const toggleOperator = useCallback((zoneKey, blockId) => {
    setCanvas((prev) => {
      const arr = getZoneArray(prev, zoneKey);
      if (!arr) return prev;
      return setZoneArray(prev, zoneKey, arr.map((b) => (b.id === blockId ? { ...b, operator: b.operator === 'AND' ? 'OR' : 'AND' } : b)));
    });
  }, []);

  const addElseIf = useCallback((parentId, afterIdx) => {
    const insert = (chain) => {
      const list = [...(chain || [])];
      const elseIdx = list.findIndex((b) => b.type === 'else');
      const insertAt = elseIdx >= 0 ? Math.min(afterIdx + 1, elseIdx) : afterIdx + 1;
      list.splice(insertAt, 0, {
        id: newId('if'), type: 'elseif', timeframe: list[0]?.timeframe || '5m', conditions: [], actions: [], children: [],
      });
      return list;
    };
    setCanvas((prev) => ({
      ...prev,
      ifBlocks: parentId
        ? updateIfInChain(prev.ifBlocks, parentId, (block) => ({
          ...block,
          children: insert(block.children || []),
        }))
        : insert(prev.ifBlocks),
    }));
  }, []);

  const addElse = useCallback((parentId) => {
    const append = (chain) => (chain || []).some((b) => b.type === 'else')
      ? chain
      : [...(chain || []), {
        id: newId('if_else'), type: 'else', timeframe: chain?.[0]?.timeframe || '5m', conditions: [], actions: [], children: [],
      }];
    setCanvas((prev) => ({
      ...prev,
      ifBlocks: parentId
        ? updateIfInChain(prev.ifBlocks, parentId, (block) => ({
          ...block,
          children: append(block.children || []),
        }))
        : append(prev.ifBlocks),
    }));
  }, []);

  const removeIfBlock = useCallback((id) => {
    setCanvas((prev) => {
      if (prev.ifBlocks[0]?.id === id) return prev;
      const remove = (chain) => (chain || [])
        .filter((b) => b.id !== id)
        .map((b) => ({ ...b, children: remove(b.children || []) }));
      return { ...prev, ifBlocks: remove(prev.ifBlocks) };
    });
  }, []);

  const openBlockEdit = useCallback((zoneKey, blockId) => {
    const found = findBlockInCanvas(canvas, blockId);
    if (!found) return;
    const def = BLOCK_DEFS[found.block.type];
    if (!def || def.params.length === 0) return;
    setEditValues({ ...found.block.params });
    setPreviewExpanded(false);
    setEditingBlock({ zoneKey, blockId, type: found.block.type });
  }, [canvas]);

  const applyBlockEdit = useCallback(() => {
    if (!editingBlock) return;
    const def = BLOCK_DEFS[editingBlock.type];
    const newParams = {};
    def.params.forEach((p) => {
      const raw = editValues[p.key];
      let value = p.type === 'number' ? parseFloat(raw) : raw;
      if (p.type === 'number') {
        if (!Number.isFinite(value)) value = p.min ?? 0;
        if (p.min != null) value = Math.max(p.min, value);
        if (p.max != null) value = Math.min(p.max, value);
      }
      newParams[p.key] = value;
    });

    if (editingBlock.type === 'ENTER_POSITION') {
      newParams.leverage = Math.max(1, Math.min(125, Math.round(Number(newParams.leverage) || 1)));
      newParams.sizeValue = Math.max(0.01, Number(newParams.sizeValue) || 0.01);
      newParams.slPnl = Math.max(0, Number(newParams.slPnl) || 0);
      newParams.tpPnl = Math.max(0, Number(newParams.tpPnl) || 0);
      if (newParams.slPnl === 0 && newParams.tpPnl === 0) {
        showToast('No SL/TP set — this position will only close on exit rules.');
      }
    }

    setCanvas((prev) => {
      const arr = getZoneArray(prev, editingBlock.zoneKey);
      if (!arr) return prev;
      const newArr = arr.map((b) => (b.id === editingBlock.blockId ? { ...b, params: newParams } : b));
      return setZoneArray(prev, editingBlock.zoneKey, newArr);
    });
    setEditingBlock(null);
  }, [editingBlock, editValues, showToast]);

  const deleteEditingBlock = useCallback(() => {
    if (!editingBlock) return;
    removeBlock(editingBlock.zoneKey, editingBlock.blockId);
    setEditingBlock(null);
    showToast('Block removed');
  }, [editingBlock, removeBlock, showToast]);

  // ── Drag & drop handlers (native HTML5 DnD, no library) ──
  const onDropZone = useCallback((e, zoneKey) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverZone(null);
    const type = e.dataTransfer.getData('block-type');
    if (!type || !BLOCK_DEFS[type]) return;
    if (!handleBlockDrop(zoneKey, type)) notify({
      title: 'Block cannot go here',
      message: `"${BLOCK_DEFS[type].label}" does not fit this zone. Drop it into filters, IF conditions or actions.`,
    });
  }, [handleBlockDrop, notify]);

  const onDragOverZone = useCallback((e, zoneKey) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragOverZone(zoneKey);
  }, []);

  const onDragLeaveZone = useCallback((zoneKey) => {
    setDragOverZone((z) => (z === zoneKey ? null : z));
  }, []);

  // Touch / pen drag of the mobile block chips onto a canvas zone (filters,
  // IF / ELSE IF conditions and actions, exit conditions). HTML5 drag events
  // don't fire on touch screens, so this tracks the pointer directly.
  const startTouchBlockDrag = useCallback((event, type) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const el = event.currentTarget;
    touchDragRef.current = {
      type, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, active: false, zoneKey: null, el,
    };
    try { el.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }, []);

  const moveTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    if (!s.active) {
      const dx = event.clientX - s.startX;
      const dy = event.clientY - s.startY;
      if (Math.hypot(dx, dy) < 9) return;
      // A clearly horizontal swipe scrolls the chip row; don't hijack it.
      if (Math.abs(dx) > Math.abs(dy) * 1.15) return;
      s.active = true;
      suppressChipClickRef.current = true;
      setTouchDragType(s.type);
    }
    if (event.cancelable) event.preventDefault();
    s.x = event.clientX;
    s.y = event.clientY;
    if (touchGhostRef.current) {
      touchGhostRef.current.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0) translate(-50%, -50%)`;
    }
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const zoneEl = under && under.closest ? under.closest('[data-zone-key]') : null;
    const zoneKey = zoneEl ? zoneEl.getAttribute('data-zone-key') : null;
    if (zoneKey !== s.zoneKey) {
      s.zoneKey = zoneKey;
      setDragOverZone(zoneKey);
    }
    // Auto-scroll the page near the top / bottom edges while dragging.
    if (event.clientY < 90) window.scrollBy(0, -14);
    else if (event.clientY > window.innerHeight - 90) window.scrollBy(0, 14);
  }, []);

  const endTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    const wasActive = s.active;
    const zoneKey = s.zoneKey;
    const type = s.type;
    touchDragRef.current = null;
    try { s.el.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (!wasActive) return;
    if (event.cancelable) event.preventDefault();
    setTouchDragType(null);
    setDragOverZone(null);
    if (zoneKey) {
      const placed = handleBlockDrop(zoneKey, type);
      if (!placed) showToast(`"${BLOCK_DEFS[type].label}" can't go there`);
    }
    window.setTimeout(() => { suppressChipClickRef.current = false; }, 80);
  }, [handleBlockDrop, showToast]);

  const cancelTouchBlockDrag = useCallback((event) => {
    const s = touchDragRef.current;
    if (!s || s.pointerId !== event.pointerId) return;
    touchDragRef.current = null;
    try { s.el.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    suppressChipClickRef.current = false;
    setTouchDragType(null);
    setDragOverZone(null);
  }, []);

  // Keep dragging usable over long distances: while a block is being dragged,
  // auto-scroll whichever list (palette or canvas) the pointer is near.
  useEffect(() => {
    const EDGE = 120;
    let pointerX = 0;
    let pointerY = 0;
    let rafId = null;

    const findScroller = (start) => {
      let el = start;
      while (el && el !== document.body && el !== document.documentElement) {
        const style = window.getComputedStyle(el);
        if (/(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 2) {
          return el;
        }
        el = el.parentElement;
      }
      return null;
    };

    const step = () => {
      rafId = null;
      const scroller = findScroller(document.elementFromPoint(pointerX, pointerY));
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const fromTop = pointerY - rect.top;
        const fromBottom = rect.bottom - pointerY;
        if (fromTop < EDGE) {
          scroller.scrollTop -= Math.max(6, Math.round((EDGE - fromTop) / 5));
        } else if (fromBottom < EDGE) {
          scroller.scrollTop += Math.max(6, Math.round((EDGE - fromBottom) / 5));
        }
      } else if (pointerY < EDGE) {
        window.scrollBy(0, -Math.max(6, Math.round((EDGE - pointerY) / 5)));
      } else if (pointerY > window.innerHeight - EDGE) {
        window.scrollBy(0, Math.max(6, Math.round((EDGE - (window.innerHeight - pointerY)) / 5)));
      }
      rafId = window.requestAnimationFrame(step);
    };

    const isBlockDrag = (e) => {
      const types = e.dataTransfer?.types;
      return types ? Array.from(types).includes('block-type') : false;
    };

    const handleDragOver = (e) => {
      if (!isBlockDrag(e)) return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      if (rafId == null) rafId = window.requestAnimationFrame(step);
    };

    const stop = () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      rafId = null;
    };

    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragend', stop, true);
    document.addEventListener('drop', stop, true);
    return () => {
      stop();
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragend', stop, true);
      document.removeEventListener('drop', stop, true);
    };
  }, []);

  // ── Mobile tap-to-add zone picker ──
  const openMobilePicker = useCallback((type) => {
    const zones = computeMobileZones(type, canvas);
    if (zones.length === 0) { showToast('No valid zones for this block'); return; }
    setMobilePicker(type);
  }, [canvas, showToast]);

  const pickMobileZone = useCallback((zoneKey) => {
    const type = mobilePicker;
    setMobilePicker(null);
    if (!type) return;
    if (!handleBlockDrop(zoneKey, type)) showToast(`"${BLOCK_DEFS[type].label}" can't go there`);
  }, [mobilePicker, handleBlockDrop, showToast]);

  const toggleCat = useCallback((cat) => {
    setCollapsedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });
  }, []);

  // ── Pine script ──
  const pineScript = useMemo(() => generatePineScript(stratName.trim() || 'My Strategy', canvas), [stratName, canvas]);

  const copyPine = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(pineScript);
      showToast('Copied ✓');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = pineScript;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast('Copied ✓');
      } catch { /* ignore */ }
    }
  }, [pineScript, showToast]);

  const blocksByCategory = useMemo(() => {
    const map = {};
    LIB_CATEGORIES.forEach((cat) => {
      map[cat] = Object.entries(BLOCK_DEFS).filter(([, def]) => def.category === cat);
    });
    return map;
    // customIndicators triggers recompute after registerCustomIndicatorBlocks()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customIndicators]);

  // Library search + category filter (mirrors the design-v3 block library).
  const visibleLibrary = useMemo(() => {
    const q = blockSearch.trim().toLowerCase();
    return LIB_CATEGORIES
      .map((cat) => ({
        cat,
        items: (blocksByCategory[cat] || []).filter(([, def]) => {
          if (libCategory !== 'ALL' && cat !== libCategory) return false;
          if (!q) return true;
          return def.label.toLowerCase().includes(q) || cat.toLowerCase().includes(q) || categoryLabel(cat).toLowerCase().includes(q);
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [blocksByCategory, blockSearch, libCategory]);

  // Flat list for the "All blocks" popup: search matches block label or category.
  const libPopBlocks = useMemo(() => {
    const q = libPopSearch.trim().toLowerCase();
    const list = [];
    for (const cat of LIB_CATEGORIES) {
      for (const [type, def] of (blocksByCategory[cat] || [])) {
        if (libPopCat !== 'ALL' && cat !== libPopCat) continue;
        if (q && !def.label.toLowerCase().includes(q) && !cat.toLowerCase().includes(q) && !categoryLabel(cat).toLowerCase().includes(q)) continue;
        list.push([type, def]);
      }
    }
    return list;
  }, [blocksByCategory, libPopSearch, libPopCat]);

  // Derived inspector data — read-only summaries of the canvas.
  const summary = useMemo(() => flattenCanvas(canvas), [canvas]);
  const entryBlock = useMemo(() => findEntryBlock(summary.actions), [summary]);

  const risk = useMemo(() => {
    if (!entryBlock) {
      return {
        direction: '—', margin: '—', leverage: '—', sl: '—', tp: '—', rr: '—',
      };
    }
    const p = entryBlock.params || {};
    const sl = Math.max(0, Number(p.slPnl) || 0);
    const tp = Math.max(0, Number(p.tpPnl) || 0);
    const atrStop = p.stopMode === 'atr';
    return {
      direction: p.direction === 'short' ? 'Short' : 'Long',
      margin: p.sizeType === 'fixed_usdt' ? `${p.sizeValue ?? 0} ${isForex ? 'acct ccy' : 'USDT'}` : `${p.sizeValue ?? 0}%`,
      leverage: `${Math.max(1, Number(p.leverage) || 1)}x`,
      sl: atrStop
        ? `${Number(p.atrMult) || 2}×ATR`
        : (sl > 0 ? `-${sl} ${isForex ? 'acct ccy' : 'USDT'}` : '—'),
      tp: tp > 0 ? `+${tp} ${isForex ? 'acct ccy' : 'USDT'}` : '—',
      rr: sl > 0 && tp > 0 ? `1 : ${(tp / sl).toFixed(1)}` : '—',
    };
  }, [entryBlock, isForex]);

  // Markets / pairs the strategy scans and backtests on (edited in the inspector).
  const marketList = useMemo(() => parseCoins(coinsText, isForex), [coinsText, isForex]);
  const marketPresets = isForex ? ['EUR_USD', 'GBP_USD', 'USD_JPY', 'XAU_USD'] : ['BTC', 'ETH', 'SOL', 'XRP'];
  const toggleMarket = useCallback((token) => {
    setCoinsText((prev) => {
      const cur = parseCoins(prev, isForex);
      const canonical = parseCoins(token, isForex)[0];
      if (!canonical) return prev;
      const next = cur.includes(canonical) ? cur.filter((c) => c !== canonical) : [...cur, canonical];
      return next.join(', ');
    });
  }, [isForex]);

  const health = useMemo(() => {
    const p = entryBlock?.params || {};
    const hasStop = Number(p.slPnl) > 0 || p.stopMode === 'atr';
    const marketCount = parseCoins(coinsText, isForex).length;
    const items = [
      {
        key: 'entry',
        label: 'Entry action',
        ok: Boolean(entryBlock),
        hint: entryBlock ? 'Enter Position is in a THEN zone.' : 'Add Enter Position to a THEN zone.',
      },
      {
        key: 'trigger',
        label: 'Entry trigger',
        ok: summary.conditions.length > 0,
        hint: summary.conditions.length > 0
          ? `${summary.conditions.length} condition${summary.conditions.length === 1 ? '' : 's'} set.`
          : 'Drop a condition into an IF block.',
      },
      {
        key: 'risk',
        label: 'Risk management',
        ok: hasStop || summary.exits.length > 0,
        hint: hasStop || summary.exits.length > 0
          ? 'Stop, target or exit rule defined.'
          : 'Set SL/TP or add an exit condition.',
      },
      {
        key: 'markets',
        label: 'Markets',
        ok: marketCount > 0,
        hint: marketCount > 0
          ? `${marketCount} ${isForex ? 'pair' : 'coin'}${marketCount === 1 ? '' : 's'} configured.`
          : `No ${isForex ? 'pairs' : 'coins'} configured for this strategy.`,
      },
    ];
    const passed = items.filter((item) => item.ok).length;
    const pct = Math.round((passed / items.length) * 100);
    let title = 'Ready to run';
    let text = 'Entry, risk and markets are configured. Save and backtest it.';
    if (passed === 0) {
      title = "Let's get started";
      text = 'Add an entry action to begin building your strategy.';
    } else if (passed < items.length) {
      title = 'Almost there';
      text = 'Finish the remaining checks before running this strategy.';
    }
    return { items, passed, total: items.length, pct, title, text };
  }, [entryBlock, summary, coinsText, isForex]);

  // "/" focuses the block search, like the prototype (opening the library first).
  useEffect(() => {
    function onKey(e) {
      if (e.key !== '/') return;
      const target = e.target;
      if (target instanceof HTMLElement
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT' || target.isContentEditable)) return;
      e.preventDefault();
      blockSearchRef.current?.focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Move focus into the block picker's search field once it has rendered.
  useEffect(() => {
    if (!libPopOpen) return undefined;
    const id = window.setTimeout(() => {
      libPopRef.current?.querySelector('.slp-body input[type="search"]')?.focus();
    }, 30);
    return () => window.clearTimeout(id);
  }, [libPopOpen]);

  // Escape closes the block editor, like the design-v3 modal.
  useEffect(() => {
    if (!editingBlock) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setEditingBlock(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editingBlock]);

  // Escape also dismisses the block picker, the zone picker and the Pine export window.
  useEffect(() => {
    if (!libPopOpen && !mobilePicker && !pineOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (libPopOpen) setLibPopOpen(false);
      else if (mobilePicker) setMobilePicker(null);
      else if (pineOpen) setPineOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [libPopOpen, mobilePicker, pineOpen]);

  useEffect(() => {
    if (!overwrite) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOverwrite(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [overwrite]);

  function handleLibraryBlockClick(type) {
    // Tap/click is a fallback to dragging: pick the destination zone from a
    // list, so a block can be added even when the target is off-screen.
    openMobilePicker(type);
  }

  return (
    <div className="strat-page">
      <h1 className="visually-hidden">Strategy Builder — build rules visually</h1>
      {/* ── Toolbar ── */}
      <div className="strat-toolbar">
        <div className="strat-name-wrap">
          <span className="strat-eyebrow">STRATEGY</span>
          <div className="strat-name-line">
            <input
              className="strat-name-input"
              type="text"
              placeholder="Untitled Strategy"
              maxLength={60}
              aria-label="Strategy name"
              value={stratName}
              onChange={(e) => setStratName(e.target.value)}
            />
            <span className={`strat-draft-pill${currentStrategyId ? ' saved' : ''}`}>
              {currentStrategyId ? 'Saved' : 'Draft'}
            </span>
          </div>
        </div>
        <div className="strat-actions">
          <select
            className="strat-load-sel"
            aria-label="Switch strategy"
            value={currentStrategyId || ''}
            onChange={(e) => { if (e.target.value) stratLoad(e.target.value); }}
          >
            <option value="">Switch Strategy…</option>
            {strategies.map((s) => (
              <option key={s._id} value={s._id}>{s.name}</option>
            ))}
          </select>
          <button type="button" className="strat-btn ghost" onClick={stratNew}>
            <i className="fa-solid fa-plus" /> New
          </button>
          <button type="button" className="strat-btn ghost" onClick={openBacktest}>
            <i className="fa-solid fa-flask" /> Backtest
          </button>
          <button type="button" className="strat-btn ghost" onClick={() => setPineOpen(true)}>
            <i className="fa-solid fa-code" /> Pine
          </button>
          <button type="button" className="strat-btn primary" onClick={stratSave}>
            <i className="fa-solid fa-floppy-disk" /> Save
          </button>
          {currentStrategyId && (
            <button type="button" className="strat-btn danger-ghost" onClick={stratDelete}>
              <i className="fa-regular fa-trash-can" /> Delete
            </button>
          )}
        </div>
      </div>

      {legacyNotice && (
        <div className="strat-legacy-notice" role="status">
          <span>
            <strong>Block model updated.</strong> Legacy entry / SL / TP / size blocks were merged into
            {' '}<b>Enter Position</b>. Set your stop and target in PnL ({isForex ? 'account currency' : 'USDT'}), then save.
          </span>
          <button type="button" onClick={() => setLegacyNotice(false)} aria-label="Dismiss">✕</button>
        </div>
      )}

      {/* ── 3-column builder ── */}
      <div className="strat-builder">
        {/* LEFT: Block library */}
        <aside className="strat-lib-outer">
          <div className="strat-lib-heading">
            <span className="strat-lib-title">
              Block library
              <span className="strat-lib-count">{Object.keys(BLOCK_DEFS).length}</span>
            </span>
            <button
              type="button"
              className="strat-lib-toggle"
              onClick={() => { setLibPopSearch(''); setLibPopCat('ALL'); setLibPopOpen(true); }}
              aria-haspopup="dialog"
              aria-expanded={libPopOpen}
              title="Browse all blocks"
              aria-label="Browse all blocks"
            >
              <i className="fa-solid fa-table-cells-large" aria-hidden="true" />
              All blocks
            </button>
          </div>

          <div className="strat-lib-body" id="strat-block-library">

          <div className="strat-search">
            <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
            <input
              ref={blockSearchRef}
              type="search"
              placeholder="Search blocks…"
              aria-label="Search blocks"
              value={blockSearch}
              onChange={(e) => setBlockSearch(e.target.value)}
            />
            <kbd>/</kbd>
          </div>

          <div className="strat-cat-filter">
            {['ALL', ...LIB_CATEGORIES].map((cat) => (
              <button
                key={cat}
                type="button"
                className={`strat-cat-pill${libCategory === cat ? ' active' : ''}`}
                onClick={() => setLibCategory(cat)}
              >
                {cat === 'ALL' ? 'All' : categoryLabel(cat)}
              </button>
            ))}
          </div>

          <div className="strat-library">
            {visibleLibrary.length === 0 && (
              <div className="strat-lib-empty">No blocks match “{blockSearch}”.</div>
            )}
            {visibleLibrary.map(({ cat, items }) => {
              const collapsed = collapsedCats.has(cat) && !blockSearch.trim();
              return (
                <Fragment key={cat}>
                  <div className={`strat-lib-cat${collapsed ? ' collapsed' : ''}`} onClick={() => toggleCat(cat)}>
                    {categoryLabel(cat)}<span className="cat-arrow">▾</span>
                  </div>
                  {!collapsed && items.map(([type, def]) => (
                    <div
                      key={type}
                      className="strat-lib-block"
                      draggable
                      role="button"
                      tabIndex={0}
                      aria-label={`Add ${def.label} block`}
                      title="Drag into a zone, or click to choose one"
                      onDragStart={(e) => { e.dataTransfer.setData('block-type', type); e.dataTransfer.effectAllowed = 'copy'; }}
                      onClick={() => handleLibraryBlockClick(type)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleLibraryBlockClick(type); } }}
                    >
                      <span className="blk-icon">{def.icon}</span>
                      <span className="blk-label">{def.label}</span>
                    </div>
                  ))}
                </Fragment>
              );
            })}
          </div>

          <div className="strat-lib-foot">
            <i className="fa-regular fa-lightbulb" aria-hidden="true" />
            <span>Drag onto the canvas, or click a block to choose a zone.</span>
          </div>
          </div>
        </aside>

        {/* CENTER: Canvas */}
        <section className="strat-canvas-panel">
          <div className="strat-canvas-toolbar">
            <div className="strat-canvas-title">
              <span className="strat-canvas-dot" aria-hidden="true" />
              <strong>Strategy logic</strong>
              <span>Filters → IF → Actions</span>
            </div>
            <div className="strat-canvas-tools">
              <button
                type="button"
                className="strat-tool-btn"
                title="Clear canvas"
                aria-label="Clear canvas"
                onClick={clearCanvas}
              >
                <i className="fa-regular fa-trash-can" />
              </button>
            </div>
          </div>

          <div className="strat-canvas">
            <div className="strat-zone strat-zone-filters">
              <div className="strat-zone-header">
                <span className="zh-emoji"><i className="fa-solid fa-filter" /></span> Filters
                <span className="strat-zone-hint">All must pass before IF blocks run</span>
              </div>
              <div
                data-zone-key="filters"
                className={`strat-zone-drop${dragOverZone === 'filters' ? ' drag-over' : ''}`}
                onDragOver={(e) => onDragOverZone(e, 'filters')}
                onDragLeave={() => onDragLeaveZone('filters')}
                onDrop={(e) => onDropZone(e, 'filters')}
              >
                {canvas.filters.length === 0
                  ? <div className="strat-zone-empty">Drag filter blocks here</div>
                  : canvas.filters.map((blk, idx) => (
                    <BlockCard key={blk.id} block={blk} idx={idx} zoneKey="filters" onRemove={removeBlock} onToggleOp={toggleOperator} onEdit={openBlockEdit} />
                  ))}
              </div>
            </div>

            <div className="strat-zone-arrow">↓</div>

            <IfChain
              blocks={canvas.ifBlocks}
              parentId={null}
              depth={1}
              timeframes={isForex ? fxTimeframes : STRAT_TIMEFRAMES}
              dragOverZone={dragOverZone}
              onDragOverZone={onDragOverZone}
              onDragLeaveZone={onDragLeaveZone}
              onDropZone={onDropZone}
              onRemoveBlock={removeBlock}
              onToggleOperator={toggleOperator}
              onEditBlock={openBlockEdit}
              onRemoveIf={removeIfBlock}
              onAddElseIf={addElseIf}
              onAddElse={addElse}
              onIfTimeframeChange={setIfTimeframe}
            />

            <div className="strat-zone strat-zone-exit">
              <div className="strat-zone-header">
                <span className="zh-emoji">🚪</span> Exit Conditions
                <span className="strat-zone-hint">Optional — closes the position when met</span>
              </div>
              <div
                data-zone-key="exit"
                className={`strat-zone-drop${dragOverZone === 'exit' ? ' drag-over' : ''}`}
                onDragOver={(e) => onDragOverZone(e, 'exit')}
                onDragLeave={() => onDragLeaveZone('exit')}
                onDrop={(e) => onDropZone(e, 'exit')}
              >
                {canvas.exitConditions.length === 0
                  ? <div className="strat-zone-empty">Drag condition blocks here</div>
                  : canvas.exitConditions.map((blk, idx) => (
                    <BlockCard key={blk.id} block={blk} idx={idx} zoneKey="exit" onRemove={removeBlock} onToggleOp={toggleOperator} onEdit={openBlockEdit} />
                  ))}
              </div>
            </div>
          </div>

          <div className="strat-canvas-status">
            <span>
              <i className="fa-solid fa-circle-check" />
              <strong>{health.passed === health.total ? 'All rules valid' : `${health.passed} of ${health.total} checks ready`}</strong>
            </span>
            <span><i className="fa-solid fa-keyboard" /> Drag to add · Click a block to edit</span>
          </div>
        </section>

        {/* RIGHT: Strategy inspector */}
        <aside className="strat-inspector">
          <div className="strat-inspector-head">
            <span className="strat-eyebrow">OVERVIEW</span>
            <h2>Strategy health</h2>
          </div>

          <div className="strat-health-card">
            <div className="strat-health-ring" style={{ '--pct': `${health.pct}` }}>
              <span>{health.pct}%</span>
            </div>
            <div className="strat-health-copy">
              <strong>{health.title}</strong>
              <p>{health.text}</p>
            </div>
          </div>

          <div className="strat-inspector-card strat-markets-card">
            <div className="strat-card-title">
              <span><i className={`fa-solid ${isForex ? 'fa-money-bill-transfer' : 'fa-coins'}`} /> {isForex ? 'Currency pairs' : 'Markets'}</span>
              <span className="strat-mini-pill">
                {marketList.length
                  ? `${marketList.length} ${isForex ? (marketList.length === 1 ? 'pair' : 'pairs') : (marketList.length === 1 ? 'coin' : 'coins')}`
                  : 'None'}
              </span>
            </div>
            <label className="strat-market-input">
              <span className="visually-hidden">{isForex ? 'Traded forex pairs' : 'Traded coins'}</span>
              <input
                type="text"
                value={coinsText}
                onChange={(e) => setCoinsText(e.target.value)}
                placeholder={isForex ? 'EUR_USD, GBP_USD, XAU_USD' : 'BTC, ETH, SOL'}
                aria-label={isForex ? 'Traded forex pairs' : 'Traded coins'}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <div className="strat-market-chips" role="group" aria-label={isForex ? 'Quick add forex pair' : 'Quick add coin'}>
              {marketPresets.map((preset) => {
                const canonical = parseCoins(preset, isForex)[0];
                const on = marketList.includes(canonical);
                return (
                  <button
                    key={canonical}
                    type="button"
                    className={`strat-market-chip${on ? ' on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleMarket(preset)}
                  >
                    {isForex ? preset.replace('_', '/') : preset}
                  </button>
                );
              })}
            </div>
            <p className="strat-market-help">
              {isForex
                ? 'OANDA format (EUR_USD) or EUR/USD, separated by commas. Used for scanning and backtests.'
                : 'Separate coins with commas — USDT is added automatically (BTC → BTCUSDT).'}
            </p>
            {marketList.length > 0 && (
              <div className="strat-market-canon" aria-label="Saved symbols">
                {marketList.map((sym) => <code key={sym}>{sym}</code>)}
              </div>
            )}
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-shield-halved" /> Risk preview</span>
              <span className="strat-mini-pill">Paper</span>
            </div>
            <div className="strat-risk-grid">
              <div><span>Direction</span><strong>{risk.direction}</strong></div>
              <div><span>Margin</span><strong>{risk.margin}</strong></div>
              <div><span>Leverage</span><strong>{risk.leverage}</strong></div>
              <div><span>Stop loss</span><strong>{risk.sl}</strong></div>
              <div><span>Take profit</span><strong>{risk.tp}</strong></div>
              <div><span>R : R</span><strong>{risk.rr}</strong></div>
            </div>
          </div>

          <div className="strat-inspector-card">
            <div className="strat-card-title">
              <span><i className="fa-solid fa-list-check" /> Validation</span>
              <span className="strat-mini-pill">{health.passed} / {health.total}</span>
            </div>
            <ul className="strat-checklist">
              {health.items.map((item) => (
                <li key={item.key} className={item.ok ? 'ok' : 'todo'}>
                  <i className={`fa-solid ${item.ok ? 'fa-circle-check' : 'fa-circle'}`} />
                  <div>
                    <strong>{item.label}</strong>
                    <span>{item.hint}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* MOBILE block library */}
        <div className="mobile-lib-panel">
          <div className="mobile-lib-cats">
            {['ALL', ...LIB_CATEGORIES].map((cat) => (
              <button key={cat} type="button" className={`mobile-cat-pill${mobileCat === cat ? ' active' : ''}`} onClick={() => setMobileCat(cat)}>
                {cat === 'ALL' ? 'All Blocks' : categoryLabel(cat)}
              </button>
            ))}
          </div>
          <div className="mobile-lib-blocks">
            {Object.entries(BLOCK_DEFS).filter(([, def]) => mobileCat === 'ALL' || def.category === mobileCat).map(([type, def]) => (
              <button
                key={type}
                type="button"
                className="mobile-lib-chip"
                onPointerDown={(event) => startTouchBlockDrag(event, type)}
                onPointerMove={moveTouchBlockDrag}
                onPointerUp={endTouchBlockDrag}
                onPointerCancel={cancelTouchBlockDrag}
                onClick={() => {
                  if (suppressChipClickRef.current) { suppressChipClickRef.current = false; return; }
                  openMobilePicker(type);
                }}
                title="Drag onto a zone, or tap to choose one"
              >
                <span>{def.icon}</span>{def.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ── Block Edit Modal ── */}
      {editingBlock && (() => {
        const def = BLOCK_DEFS[editingBlock.type];
        if (!def) return null;
        const isEntry = editingBlock.type === 'ENTER_POSITION';
        const sizeVal = Math.max(0, Number(editValues.sizeValue) || 0);
        const leverage = Math.max(1, Math.min(125, Number(editValues.leverage) || 1));
        const isPct = editValues.sizeType !== 'fixed_usdt';
        const slVal = Math.max(0, Number(editValues.slPnl) || 0);
        const tpVal = Math.max(0, Number(editValues.tpPnl) || 0);
        const notional = isPct ? null : sizeVal * leverage;
        const atrStop = editValues.stopMode === 'atr';
        const atrMult = Math.max(0.1, Number(editValues.atrMult) || 2);
        const atrPeriod = Math.max(1, Math.round(Number(editValues.atrPeriod) || 20));
        const stopPct = !atrStop && notional > 0 && slVal > 0 ? (slVal / notional) * 100 : null;
        const tone = CATEGORY_TONES[def.category] || 'blue';
        const categoryIcon = CATEGORY_ICONS[def.category] || 'fa-cube';
        const previewParams = { ...def.defaults, ...editValues };
        let previewSummary = def.label;
        try {
          previewSummary = def.summary(previewParams) || def.label;
        } catch { /* keep the label as a fallback */ }
        const previewStats = def.params.slice(0, 4).map((p) => {
          const raw = editValues[p.key];
          if (p.type === 'select') {
            const option = p.options.find((opt) => (typeof opt === 'object' ? opt.value : opt) === raw);
            return {
              label: p.label,
              value: option && typeof option === 'object' ? option.label : (raw ?? '—'),
            };
          }
          return { label: p.label, value: raw === '' || raw == null ? '—' : raw };
        });
        return (
          <div className="strat-modal-bg open">
            <div className="strat-modal strat-edit-modal" role="dialog" aria-modal="true" aria-labelledby="stratEditTitle">
              <header className="strat-modal-head">
                <div className="strat-modal-title">
                  <span className={`strat-modal-icon tone-${tone}`}>
                    <i className={`fa-solid ${categoryIcon}`} />
                  </span>
                  <div>
                    <span className="strat-eyebrow">{def.category}</span>
                    <h2 id="stratEditTitle">{def.label}</h2>
                  </div>
                </div>
                <button type="button" className="strat-modal-x" onClick={() => setEditingBlock(null)} aria-label="Close">
                  <i className="fa-solid fa-xmark" />
                </button>
              </header>

              <div className="strat-modal-body">
                <div className="strat-form-grid">
                  {isForex && editingBlock?.type === 'ENTER_POSITION' && (
                    <div className="strat-field-help" style={{ gridColumn: '1 / -1', marginBottom: 2, padding: '9px 11px', borderRadius: 9, background: 'rgba(43,182,115,.09)', border: '1px solid rgba(43,182,115,.22)', lineHeight: 1.55 }}>
                      <strong>Forex sizing (OANDA units):</strong> Risk % sizes units from account equity, stop distance and pip value; fixed-margin modes commit account-currency margin and OANDA&apos;s margin rate sets leverage. PnL-mode SL/TP amounts are in your account currency.
                    </div>
                  )}
                  {def.params.map((p, index) => (
                    <div className="strat-field" style={{ '--i': index }} key={p.key}>
                      <label>{isForex && editingBlock?.type === 'ENTER_POSITION' ? p.label.replace(/USDT/g, 'account ccy') : p.label}</label>
                      {p.type === 'select' ? (
                        <div className="strat-select-wrap">
                          <select
                            aria-label={p.label}
                            value={editValues[p.key] ?? ''}
                            autoFocus={index === 0}
                            onChange={(e) => setEditValues((v) => ({ ...v, [p.key]: e.target.value }))}
                          >
                            {p.options.map((opt) => {
                              const value = typeof opt === 'object' ? opt.value : opt;
                              let label = typeof opt === 'object' ? opt.label : opt;
                              if (isForex && editingBlock?.type === 'ENTER_POSITION') label = label.replace(/USDT/g, 'account ccy');
                              return <option key={value} value={value}>{label}</option>;
                            })}
                          </select>
                          <i className="fa-solid fa-chevron-down" aria-hidden="true" />
                        </div>
                      ) : (
                        <input
                          aria-label={p.label}
                          type={p.type || 'text'}
                          min={p.min}
                          max={p.max}
                          step={p.step}
                          placeholder={p.placeholder}
                          value={editValues[p.key] ?? ''}
                          autoFocus={index === 0}
                          onChange={(e) => setEditValues((v) => ({ ...v, [p.key]: e.target.value }))}
                        />
                      )}
                      {p.help && <div className="strat-field-help">{isForex && editingBlock?.type === 'ENTER_POSITION' ? p.help.replace(/USDT/g, 'account currency') : p.help}</div>}
                    </div>
                  ))}
                </div>

                {isEntry && (
                  <div className="strat-entry-note">
                    <i className="fa-solid fa-circle-info" />
                    <span>
                      {atrStop
                        ? `Stop distance = ${atrMult}×ATR(${atrPeriod}), recalculated on every signal.`
                        : 'SL/TP are converted to price levels from the final position size.'}
                    </span>
                  </div>
                )}
                {stopPct != null && stopPct < 0.15 && (
                  <div className="strat-entry-warning">
                    <i className="fa-solid fa-triangle-exclamation" />
                    <span>Very tight stop: {stopPct.toFixed(2)}% of notional. It can trigger inside a single candle — increase the SL or reduce leverage/size.</span>
                  </div>
                )}
              </div>

              <div className={`strat-modal-preview${previewExpanded ? ' is-expanded' : ''}`}>
                <div className="strat-preview-head">
                  <div className="strat-preview-label">
                    <i className="fa-solid fa-wand-magic-sparkles" /> Live preview
                  </div>
                  <button
                    type="button"
                    className="strat-preview-toggle"
                    aria-expanded={previewExpanded}
                    aria-controls="stratPreviewStats"
                    onClick={() => setPreviewExpanded((v) => !v)}
                  >
                    {previewExpanded ? 'Hide details' : 'Details'}
                    <i className={`fa-solid fa-chevron-${previewExpanded ? 'up' : 'down'}`} aria-hidden="true" />
                  </button>
                </div>
                <div className="strat-preview-rule">
                  <span className="strat-preview-chip">{def.label}</span>
                  <strong>{previewSummary}</strong>
                </div>
                <div className="strat-preview-stats" id="stratPreviewStats">
                  {isEntry ? (
                    <>
                      <div><span>Margin</span><strong>{isPct ? `${sizeVal}% of equity` : `${sizeVal} ${isForex ? 'acct ccy' : 'USDT'}`}</strong></div>
                      <div><span>Notional</span><strong>{isPct ? `${sizeVal}% × equity × ${leverage}x` : `${(sizeVal * leverage).toFixed(2)} ${isForex ? 'acct ccy' : 'USDT'}`}</strong></div>
                      <div><span>Stop loss</span><strong>{atrStop ? `${atrMult}×ATR` : (slVal > 0 ? `-${slVal} ${isForex ? 'acct ccy' : 'USDT'}` : 'None')}</strong></div>
                      <div><span>Take profit</span><strong>{tpVal > 0 ? `+${tpVal} ${isForex ? 'acct ccy' : 'USDT'}` : 'None'}</strong></div>
                    </>
                  ) : previewStats.map((stat) => (
                    <div key={stat.label}>
                      <span>{stat.label}</span>
                      <strong>{String(stat.value)}</strong>
                    </div>
                  ))}
                </div>
              </div>

              <footer className="strat-modal-foot">
                <button type="button" className="strat-btn danger-ghost" onClick={deleteEditingBlock}>
                  <i className="fa-regular fa-trash-can" /> Delete block
                </button>
                <div className="strat-modal-foot-right">
                  <button type="button" className="strat-btn ghost" onClick={() => setEditingBlock(null)}>Cancel</button>
                  <button type="button" className="strat-btn primary" onClick={applyBlockEdit}>
                    <i className="fa-solid fa-check" /> Apply changes
                  </button>
                </div>
              </footer>
            </div>
          </div>
        );
      })()}

      {/* ── Overwrite Conflict Modal ── */}
      {overwrite && (
        <div className="strat-modal-bg open">
          <div className="strat-modal" role="dialog" aria-modal="true" aria-labelledby="overwriteTitle">
            <h3 id="overwriteTitle">Strategy Already Exists</h3>
            <p style={{ color: '#9aa5b4', fontSize: '0.88rem', margin: '0 0 1rem' }}>
              Strategy &quot;{overwrite.name}&quot; already exists. Overwrite it or save as a new strategy?
            </p>
            <div className="strat-modal-btns">
              <button type="button" className="strat-btn danger" style={{ flex: 1 }} onClick={confirmOverwrite}>Overwrite</button>
              <button type="button" className="strat-btn" style={{ flex: 1 }} onClick={saveOverwriteAsNew}>Save as New</button>
              <button type="button" className="strat-btn" style={{ flex: 1 }} onClick={() => setOverwrite(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Pine Script Modal ── */}
      {pineOpen && (
        <div className="strat-modal-bg open" id="pineModal">
          <div className="strat-modal" role="dialog" aria-modal="true" aria-labelledby="pineModalTitle">
            <div className="pine-modal-hdr">
              <span id="pineModalTitle">📜 Pine Script Export</span>
              <button type="button" onClick={() => setPineOpen(false)} aria-label="Close Pine Script export" autoFocus>✕</button>
            </div>
            <pre className="strat-pine-out">{pineScript}</pre>
            <div className="pine-modal-ftr">
              <button type="button" className="strat-btn" onClick={copyPine}>Copy</button>
              <button type="button" className="strat-btn" onClick={() => window.open('https://www.tradingview.com/chart/', '_blank')}>TradingView ↗</button>
              <button type="button" className="strat-btn" onClick={() => setPineOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Destination picker (block click) ── */}
      {/* All blocks popup: search + category pills + grid (same pattern as the Indicator Builder picker) */}
      {libPopOpen && (
        <div className="strat-modal-bg open" onClick={(e) => { if (e.target === e.currentTarget) setLibPopOpen(false); }}>
          <div className="strat-modal slp-modal" ref={libPopRef} role="dialog" aria-modal="true" aria-labelledby="slpTitle">
            <header className="strat-modal-head">
              <div className="strat-modal-title">
                <span className="strat-modal-icon tone-blue"><i className="fa-solid fa-table-cells-large" /></span>
                <div>
                  <span className="strat-eyebrow">BLOCK LIBRARY</span>
                  <h2 id="slpTitle">Choose a block</h2>
                </div>
              </div>
              <button type="button" className="strat-modal-x" onClick={() => setLibPopOpen(false)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </header>
            <div className="strat-modal-body slp-body">
              <div className="strat-search">
                <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Search blocks..."
                  aria-label="Search blocks"
                  value={libPopSearch}
                  onChange={(e) => setLibPopSearch(e.target.value)}
                />
              </div>
              <div className="slp-cats" role="group" aria-label="Block category">
                {['ALL', ...LIB_CATEGORIES].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`strat-cat-pill${libPopCat === cat ? ' active' : ''}`}
                    aria-pressed={libPopCat === cat}
                    onClick={() => setLibPopCat(cat)}
                  >
                    {cat === 'ALL' ? 'All' : categoryLabel(cat)}
                  </button>
                ))}
              </div>
              <div className="slp-grid">
                {libPopBlocks.length === 0 && (
                  <div className="slp-empty">
                    No blocks{libPopSearch.trim() ? ' match' : ' found'}{libPopSearch.trim() ? ` matching "${libPopSearch.trim()}"` : ''}{libPopCat !== 'ALL' ? ` in ${libPopCat}` : ''}.
                  </div>
                )}
                {libPopBlocks.map(([type, def]) => (
                  <button
                    key={type}
                    type="button"
                    className="slp-item"
                    onClick={() => { setLibPopOpen(false); handleLibraryBlockClick(type); }}
                  >
                    <span className="slp-ic" aria-hidden="true">{def.icon}</span>
                    <span>
                      <strong>{def.label}</strong>
                      <small>{def.category}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {mobilePicker && (
        <div className="mobile-zone-bg open" onClick={(e) => { if (e.target === e.currentTarget) setMobilePicker(null); }}>
          <div className="mobile-zone-sheet strat-picker-sheet" role="dialog" aria-modal="true" aria-labelledby="stratPickerTitle">
            <div className="mobile-zone-handle" />

            <header className="strat-picker-head">
              <div className="strat-modal-title">
                <span className="strat-modal-icon tone-blue">
                  <i className="fa-solid fa-arrow-down-wide-short" />
                </span>
                <div>
                  <span className="strat-eyebrow">ADD BLOCK</span>
                  <h2 id="stratPickerTitle">Where should this block go?</h2>
                </div>
              </div>
              <button type="button" className="strat-modal-x" onClick={() => setMobilePicker(null)} aria-label="Close">
                <i className="fa-solid fa-xmark" />
              </button>
            </header>

            <div className="strat-picker-body">
              <div className="strat-picker-block">
                <span className="blk-icon">{BLOCK_DEFS[mobilePicker]?.icon}</span>
                <div>
                  <strong>{BLOCK_DEFS[mobilePicker]?.label}</strong>
                  <small>{BLOCK_DEFS[mobilePicker]?.category}</small>
                </div>
              </div>
              <div className="strat-zone-options">
                {computeMobileZones(mobilePicker, canvas).map((z, index) => (
                  <button key={z.key} type="button" className="strat-zone-option" autoFocus={index === 0} onClick={() => pickMobileZone(z.key)}>
                    <span className={`strat-zone-option-icon tone-${z.tone}`}>
                      <i className={`fa-solid ${z.icon}`} />
                    </span>
                    <span className="strat-zone-option-copy">
                      <strong>{z.title}</strong>
                      <small>{z.desc}</small>
                    </span>
                    <i className="fa-solid fa-chevron-right strat-zone-option-arrow" />
                  </button>
                ))}
              </div>
            </div>

            <footer className="strat-picker-foot">
              <span className="strat-picker-hint">
                <i className="fa-regular fa-lightbulb" /> You can also drag the block onto a zone.
              </span>
              <button type="button" className="strat-btn ghost" onClick={() => setMobilePicker(null)}>Cancel</button>
            </footer>
          </div>
        </div>
      )}

      {toast && <div className="strat-toast">{toast}</div>}
      {touchDragType && createPortal(
        <div ref={touchGhostRef} className="strat-touch-ghost" aria-hidden="true">
          <span className="blk-icon">{BLOCK_DEFS[touchDragType]?.icon}</span>
          <span className="blk-label">{BLOCK_DEFS[touchDragType]?.label}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
