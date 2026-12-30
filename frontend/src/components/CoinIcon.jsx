import { useEffect, useState } from 'react';

// Real coin logos from the open cryptocurrency-icons set (SVG, colour).
// Unknown/new listings fall back to a coloured monogram instead of a broken
// image, so every table and card still renders cleanly.
// Binance's public asset CDN covers almost every listed perpetual, including
// new listings that the generic icon sets do not have yet. CoinCap and the
// spothq SVG set fill the gaps, then a monogram is the last resort.
const ICON_SOURCES = [
  (base) => `https://bin.bnbstatic.com/static/assets/logos/${base}.png`,
  (base) => `https://assets.coincap.io/assets/icons/${base.toLowerCase()}@2x.png`,
  (base) => `https://cdn.jsdelivr.net/gh/spothq/cryptocurrency-icons@0.18.1/svg/color/${base.toLowerCase()}.svg`,
];

const COLORS = {
  BTC: '#F7931A', ETH: '#7C8CF8', BNB: '#F0B90B', SOL: '#14F195', XRP: '#4A86F0',
  DOGE: '#C2A633', ADA: '#0033AD', AVAX: '#E84142', USDT: '#26A17B', USDC: '#2775CA',
  SUI: '#4DA2FF', LINK: '#2A5ADA', ATOM: '#6F7390', FIL: '#3B8CFF', ETC: '#3AB83A',
  DOT: '#E6007A', MATIC: '#8247E5', POL: '#8247E5', LTC: '#345D9D', TRX: '#FF060A',
  NEAR: '#00EC97', APT: '#00BFA5', ARB: '#28A0F0', OP: '#FF0420', TON: '#0098EA',
  SHIB: '#F00500', PEPE: '#4B8B3B', WIF: '#B58B5C', BONK: '#F7A600', JUP: '#25C2A0',
};
const GLYPHS = { BTC: '₿', ETH: 'Ξ', SOL: '◎', DOGE: 'Ð', XRP: 'X', BNB: 'B' };

export function isForexSymbol(symbol) {
  return /_/.test(String(symbol || ''));
}

export function coinBase(symbol) {
  const raw = String(symbol || '').toUpperCase();
  // Stablecoins that are written with the quote suffix (USDT, USDC …) are a
  // coin on their own — don't strip the whole ticker down to nothing.
  if (['USDT', 'USDC', 'FDUSD', 'BUSD', 'TUSD'].includes(raw)) return raw;
  // OANDA pairs use BASE_QUOTE (EUR_USD, XAU_USD): keep both legs and show
  // them as a currency pair instead of stripping a USDT suffix.
  if (raw.includes('_')) return raw.replace('_', '/');
  return raw.replace(/USDT$/i, '').replace(/^1000/, '');
}

export default function CoinIcon({ symbol, size = 24, className = '' }) {
  const base = coinBase(symbol);
  const [sourceIndex, setSourceIndex] = useState(0);

  useEffect(() => { setSourceIndex(0); }, [base]);

  if (!base) return null;
  if (isForexSymbol(symbol)) {
    return (
      <span className={`coin-logo coin-logo-fx ${className}`.trim()} style={{ width: size, height: size }} aria-hidden="true">
        <span className="coin-logo-fallback" style={{ background: '#1c7c63', color: '#eafff7', fontSize: Math.max(7, Math.round(size * 0.34)), fontWeight: 800, letterSpacing: '.02em' }}>FX</span>
      </span>
    );
  }
  const color = COLORS[base] || '#2B7FFF';
  const glyph = GLYPHS[base] || base.slice(0, 1);
  const source = ICON_SOURCES[sourceIndex];

  return (
    <span className={`coin-logo ${className}`.trim()} style={{ width: size, height: size }} aria-hidden="true">
      {source ? (
        <img
          key={`${base}-${sourceIndex}`}
          src={source(base)}
          alt=""
          loading="lazy"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setSourceIndex((index) => index + 1)}
        />
      ) : (
        <span className="coin-logo-fallback" style={{ background: color, fontSize: Math.max(8, Math.round(size * 0.42)) }}>{glyph}</span>
      )}
    </span>
  );
}
