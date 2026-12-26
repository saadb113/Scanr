import React from 'react';

/**
 * Scanr brand lockup, matching the landing page (scanrhq.vercel.app):
 * a Space Grotesk wordmark followed by a glowing blue dot.
 */
export default function Brand({ name = 'Scanr', className = '', dot = true }) {
  const label = /^scanr$/i.test(String(name || '').trim()) ? 'Scanr' : (name || 'Scanr');
  return (
    <span className={`brand-lockup${className ? ` ${className}` : ''}`}>
      <span className="brand-word">{label}</span>
      {dot && <i className="brand-dot" aria-hidden="true" />}
    </span>
  );
}
