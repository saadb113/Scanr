import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import './GuidedTour.css';

// Short Dashboard tour shown once to newly-created accounts after the
// onboarding wizard. Only the main areas are covered; every step can be
// skipped, and completion/skip is saved on the user.
const STEPS = [
  {
    id: 'welcome',
    eyebrow: 'Quick tour',
    title: 'Welcome to Scanr',
    body: 'Your workspace is ready. Here is a 30-second look at the main areas so you know where everything lives.',
  },
  {
    id: 'nav',
    selector: '.v5-nav',
    eyebrow: 'Top navigation',
    title: 'Move around Scanr',
    body: 'These tabs take you to the main parts of the app:',
    points: [
      ['Overview', 'your account and performance dashboard'],
      ['Scanner', 'live market setups across coins and pairs'],
      ['Strategies & Backtest', 'build, save and test trading ideas'],
      ['Terminal', 'place manual trades and manage positions'],
      ['More', 'Bots, Journal, Calendar, Settings and Admin'],
    ],
  },
  {
    id: 'mode',
    selector: '.v5-nav .v5-mode-switch',
    fallback: '.v5-mode-switch',
    eyebrow: 'Market mode',
    title: 'Crypto or Forex — one switch',
    body: 'Flip this switch to change the whole workspace between Crypto and Forex. Scanr keeps the scanner, terminal, strategies and accounts for each market separate.',
  },
  {
    id: 'stats',
    selector: '.dashv2-rail-left',
    fallback: '.dashv2-rail-left .stat-card',
    eyebrow: 'Account overview',
    title: 'Your account at a glance',
    body: 'These cards update automatically from the account you are using — a connected exchange or your Scanr Demo account.',
    points: [
      ['Total Equity', 'live balance or your Scanr Demo virtual balance'],
      ['Open P&L', 'mark-to-market profit and loss on open positions'],
      ['Win Rate', 'share of winning closed trades over the last 30 days'],
    ],
  },
  {
    id: 'progress',
    selector: '.dashv2-rail-right',
    fallback: '.dashv2-rail-right .stat-card',
    eyebrow: 'Progress',
    title: 'Closed P&L and goals',
    body: 'Closed P&L tracks realized profit from your bot trades, and Trader’s Garage shows how close you are to the goal. It stays at zero until your first trade closes.',
  },
  {
    id: 'next',
    eyebrow: 'You are all set',
    title: 'Where to next?',
    body: 'Start with one of the main areas below, or finish the tour and explore at your own pace.',
    links: [
      { to: '/terminal', icon: 'fa-solid fa-arrow-right-arrow-left', label: 'Terminal', hint: 'Place a trade' },
      { to: '/bots', icon: 'fa-solid fa-robot', label: 'Bots', hint: 'Run a strategy' },
      { to: '/journal', icon: 'fa-solid fa-book-open', label: 'Journal', hint: 'Review your trades' },
      { to: '/settings', icon: 'fa-solid fa-sliders', label: 'Settings', hint: 'Accounts & keys' },
    ],
  },
];

function findVisibleTarget(step) {
  const selectors = [step.selector, step.fallback].filter(Boolean);
  for (const selector of selectors) {
    const nodes = [...document.querySelectorAll(selector)];
    const found = nodes.find((node) => {
      const r = node.getBoundingClientRect();
      const cs = window.getComputedStyle(node);
      return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !node.closest('.tour-root');
    });
    if (found) return found;
  }
  return null;
}

export default function GuidedTour({ user, onDone }) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const [tipPos, setTipPos] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const cardRef = useRef(null);
  const rafRef = useRef(0);
  const step = STEPS[index];
  const total = STEPS.length;

  const measure = useCallback((scroll = false) => {
    if (!step.selector) {
      setRect(null);
      return;
    }
    const el = findVisibleTarget(step);
    if (!el) {
      setRect(null);
      return;
    }
    if (scroll) {
      const r0 = el.getBoundingClientRect();
      const navWrap = document.querySelector('.v5-nav-wrap');
      // Header/sticky-nav targets stay put; content is scrolled so it lands
      // below the sticky navigation instead of hiding under it.
      if (!navWrap || !navWrap.contains(el)) {
        const navBottom = navWrap ? Math.max(0, navWrap.getBoundingClientRect().bottom) : 0;
        const safeTop = navBottom + 12;
        const safeBottom = window.innerHeight - 12;
        const available = Math.max(120, safeBottom - safeTop);
        const fullyVisible = r0.top >= safeTop - 2 && r0.bottom <= safeBottom;
        if (!fullyVisible) {
          const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
          const desiredTop = r0.height > available
            ? safeTop
            : safeTop + (available - r0.height) / 2;
          const targetY = Math.max(0, window.scrollY + r0.top - desiredTop);
          window.scrollTo({ top: Math.round(targetY), behavior: reduce ? 'auto' : 'smooth' });
        }
      }
    }
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    const br = parseFloat(cs.borderTopLeftRadius) || 12;
    setRect({
      top: r.top, left: r.left, width: r.width, height: r.height,
      radius: Math.max(10, Math.min(26, br + 6)),
    });
  }, [step]);

  // Re-measure when the step changes (including after the smooth scroll).
  useEffect(() => {
    measure(true);
    const timers = [180, 420, 700, 1000].map((ms) => window.setTimeout(() => measure(false), ms));
    const onMove = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => measure(false));
    };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [index, measure]);

  // Keep the tooltip beside the highlighted target (or centered when there is none).
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tw = card.offsetWidth;
    const th = card.offsetHeight;
    const margin = 12;
    const gap = 14;
    if (!rect) {
      // Centered steps (welcome / quick links) have no highlighted target.
      setTipPos({ mode: 'center', left: Math.max(margin, (vw - tw) / 2), top: Math.max(margin, (vh - th) / 2) });
      return;
    }
    const top = rect.top - 7;
    const bottom = rect.top + rect.height + 7;
    const left = rect.left - 7;
    const right = rect.left + rect.width + 7;
    const spaceBelow = vh - bottom - gap - margin;
    const spaceAbove = top - gap - margin;
    const spaceRight = vw - right - gap - margin;
    const spaceLeft = left - gap - margin;
    let mode = 'bottom';
    let posLeft;
    let posTop;
    if (spaceBelow >= th || (spaceBelow >= spaceAbove && spaceBelow >= 110)) {
      mode = 'bottom';
      posTop = bottom + gap;
      posLeft = rect.left + rect.width / 2 - tw / 2;
    } else if (spaceAbove >= th || spaceAbove >= 110) {
      mode = 'above';
      posTop = top - gap - th;
      posLeft = rect.left + rect.width / 2 - tw / 2;
    } else if (spaceRight >= tw + 24) {
      mode = 'right';
      posLeft = right + gap;
      posTop = rect.top + Math.min(28, Math.max(0, (rect.height - th) / 2));
    } else if (spaceLeft >= tw + 24) {
      mode = 'left';
      posLeft = left - gap - tw;
      posTop = rect.top + Math.min(28, Math.max(0, (rect.height - th) / 2));
    } else {
      mode = 'center';
      posLeft = (vw - tw) / 2;
      posTop = (vh - th) / 2;
    }
    posLeft = Math.max(margin, Math.min(vw - tw - margin, posLeft));
    posTop = Math.max(margin, Math.min(vh - th - margin, posTop));
    setTipPos({ mode, left: posLeft, top: posTop });
  }, [rect, index]);

  const complete = useCallback(async (skipped, navigateTo = '') => {
    if (leaving) return;
    setLeaving(true);
    try {
      await api.post('/api/onboarding/tour', { skipped });
    } catch { /* never trap the user in the tour */ }
    onDone?.();
    if (navigateTo) navigate(navigateTo);
    else if (!skipped) window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [leaving, navigate, onDone]);

  const next = useCallback(() => {
    if (index >= total - 1) { complete(false); return; }
    setIndex((i) => Math.min(total - 1, i + 1));
  }, [index, total, complete]);

  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  // Keyboard: Esc skips, arrows move between steps.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); complete(true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft' && index > 0) { e.preventDefault(); back(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [complete, next, back, index]);

  // Focus the card on each step for keyboard users without scrolling the page.
  useEffect(() => {
    const t = window.setTimeout(() => cardRef.current?.focus?.({ preventScroll: true }), 80);
    return () => window.clearTimeout(t);
  }, [index]);

  const firstName = user?.firstName || user?.name || '';
  const hasSpotlight = Boolean(step.selector && rect);
  const title = step.id === 'welcome' && firstName ? `Welcome to Scanr, ${firstName.split(' ')[0]}!` : step.title;
  const isLast = index === total - 1;

  const root = (
    <div className="tour-root" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      <div className={hasSpotlight ? 'tour-blocker' : 'tour-dim'} aria-hidden="true" />
      {hasSpotlight && (
        <div
          className="tour-spotlight"
          aria-hidden="true"
          style={{
            top: rect.top - 7, left: rect.left - 7,
            width: rect.width + 14, height: rect.height + 14,
            borderRadius: rect.radius,
            boxShadow: '0 0 0 3px rgba(43, 127, 255, .5), 0 0 0 9999px rgba(15, 23, 42, .78)',
          }}
        />
      )}
      <div
        ref={cardRef}
        tabIndex={-1}
        className={`tour-card${hasSpotlight ? ' has-target' : ' centered'}${tipPos?.mode === 'center' ? ' centered' : ''}`}
        style={{
          left: tipPos ? tipPos.left : -9999,
          top: tipPos ? tipPos.top : -9999,
          visibility: tipPos ? 'visible' : 'hidden',
        }}
      >
        <div className="tour-card-top">
          <span className="tour-eyebrow"><i className="fa-solid fa-compass" aria-hidden="true" /> {step.eyebrow}</span>
          <button type="button" className="tour-skip" onClick={() => complete(true)} disabled={leaving}>
            Skip tour
          </button>
        </div>

        <h2 id="tour-title" className="tour-title">{title}</h2>
        <p id="tour-body" className="tour-body">{step.body}</p>

        {step.points && (
          <ul className="tour-points">
            {step.points.map(([label, text]) => (
              <li key={label}><strong>{label}</strong><span>{text}</span></li>
            ))}
          </ul>
        )}

        {step.links && (
          <div className="tour-links">
            {step.links.map((link) => (
              <button key={link.to} type="button" className="tour-link" disabled={leaving} onClick={() => complete(false, link.to)}>
                <i className={link.icon} aria-hidden="true" />
                <span><strong>{link.label}</strong><small>{link.hint}</small></span>
                <i className="fa-solid fa-chevron-right tour-link-arrow" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        <div className="tour-foot">
          <div className="tour-progress" aria-label={`Step ${index + 1} of ${total}`}>
            {STEPS.map((s, i) => (
              <span key={s.id} className={`tour-pip${i === index ? ' active' : ''}${i < index ? ' done' : ''}`} />
            ))}
            <span className="tour-count">Step {index + 1} of {total}</span>
          </div>
          <div className="tour-actions">
            {index > 0 && (
              <button type="button" className="tour-btn ghost" onClick={back} disabled={leaving}>
                <i className="fa-solid fa-arrow-left" aria-hidden="true" /> Back
              </button>
            )}
            <button type="button" className="tour-btn primary" onClick={next} disabled={leaving}>
              {index === 0 ? 'Start tour' : isLast ? 'Finish tour' : 'Next'}
              {!isLast && <i className="fa-solid fa-arrow-right" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return root;
  return createPortal(root, document.body);
}
