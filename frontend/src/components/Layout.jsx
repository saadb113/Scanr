import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import NotificationBell from './NotificationBell';
import Brand from './Brand';
import './AppShell.css';

// Header navigation ordered by daily value for a Scanr trader:
//   Overview  -> where am I (account, P&L, garage)
//   Scanner   -> what is moving (the core Scanr workflow)
//   Terminal  -> act on it (chart, ticket, positions)
//   Strategies-> plan / build / validate the edge
//   Bots      -> put the edge to work automatically
// Everything supporting sits in More, then Settings last.
const PRIMARY_LINKS = [
  { to: '/dashboard', label: 'Overview', icon: 'fa-gauge' },
  { to: '/scanner', label: 'Scanner', icon: 'fa-magnifying-glass-chart' },
  { to: '/terminal', label: 'Terminal', icon: 'fa-bolt' },
  { to: '/strategies', label: 'Strategies', icon: 'fa-diagram-project' },
  { to: '/bots', label: 'Bots', icon: 'fa-robot' },
];

const MORE_LINKS = [
  { to: '/copilot', label: 'Scanr Copilot', icon: 'fa-wand-magic-sparkles' },
  { to: '/chat', label: 'Community', icon: 'fa-comments' },
  { to: '/backtest', label: 'Backtest', icon: 'fa-clock-rotate-left' },
  { to: '/journal', label: 'Journal', icon: 'fa-book-open' },
  { to: '/economic-calendar', label: 'Economic Calendar', icon: 'fa-calendar-days' },
  { to: '/indicators', label: 'Indicator Builder', icon: 'fa-chart-line' },
  { to: '/referrals', label: 'Refer & Earn', icon: 'fa-user-plus' },
  { to: '/challenge', label: 'Challenges', icon: 'fa-trophy' },
  { to: '/settings', label: 'Settings', icon: 'fa-gear' },
];

const PALETTE_ACTIONS = [
  { label: 'Toggle theme', icon: 'fa-circle-half-stroke', action: 'theme' },
  { label: 'Open Settings', icon: 'fa-gear', to: '/settings' },
  { label: 'Ask Scanr Copilot', icon: 'fa-wand-magic-sparkles', to: '/copilot' },
  { label: 'Build a strategy', icon: 'fa-diagram-project', to: '/strategy' },
  { label: 'Build an indicator', icon: 'fa-chart-line', to: '/indicators' },
  { label: 'Backtest a strategy', icon: 'fa-clock-rotate-left', to: '/backtest' },
];

// When a query matches several markets, the ones traders look for most come
// first (matching the Scanner's default board / the usual FX majors).
const MARKET_STARTERS = {
  crypto: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'SUIUSDT', 'PEPEUSDT'],
  forex: ['EUR_USD', 'GBP_USD', 'USD_JPY', 'AUD_USD', 'USD_CAD', 'USD_CHF', 'NZD_USD', 'EUR_JPY', 'GBP_JPY', 'XAU_USD'],
};

const ALL_LINKS = [...PRIMARY_LINKS, ...MORE_LINKS];

// Each nav item is active only on its own page (plus known aliases that render
// the very same page). The Copilot is its own destination — it must never light
// up Strategies, and the builder at /strategy is not the Strategies hub.
const ROUTE_ALIASES = {
  '/copilot': ['/copilot', '/strategy-ai'],
  '/indicators': ['/indicators', '/indicator-builder'],
};

function isRouteActive(pathname, to) {
  const path = String(pathname || '').replace(/\/+$/, '') || '/';
  const accepted = ROUTE_ALIASES[to] || [to];
  return accepted.some((base) => path === base || path.startsWith(`${base}/`));
}

export default function Layout({ children }) {
  const { user, logout, activeMode, setActiveMode } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [appName, setAppName] = useState('Scanr');
  const [clockText, setClockText] = useState('');
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('scanr-theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [routeLoading, setRouteLoading] = useState(false);
  const [paletteCoins, setPaletteCoins] = useState([]);

  const clockTimezoneRef = useRef('America/New_York');
  const ddRef = useRef(null);
  const moreRef = useRef(null);
  const paletteInputRef = useRef(null);
  const routeTimerRef = useRef(null);
  const firstRouteRef = useRef(true);
  const coinsCacheRef = useRef({});
  const marketMode = activeMode === 'forex' ? 'forex' : 'crypto';

  const updateClock = useCallback(() => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: clockTimezoneRef.current,
      day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
    }).formatToParts(new Date());
    const day = parts.find((p) => p.type === 'day')?.value || '';
    const mon = parts.find((p) => p.type === 'month')?.value || '';
    const hr = parts.find((p) => p.type === 'hour')?.value || '';
    const mm = parts.find((p) => p.type === 'minute')?.value || '';
    const ampm = parts.find((p) => p.type === 'dayPeriod')?.value || '';
    const tz = clockTimezoneRef.current.split('/').pop().replace('_', ' ');
    setClockText(`${day} ${mon}, ${hr}:${mm}${ampm} ${tz}`);
  }, []);

  useEffect(() => {
    api.get('/api/public/app-name').then((d) => {
      if (d?.appName) setAppName(d.appName);
    }).catch(() => {});
    api.get('/api/settings').then((s) => {
      clockTimezoneRef.current = s?.clockTimezone || 'America/New_York';
      updateClock();
    }).catch(() => {});
    updateClock();
    const id = setInterval(updateClock, 30000);
    return () => clearInterval(id);
  }, [updateClock]);

  // Theme applies to <html data-theme>; the v5 tokens do the rest.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('scanr-theme', theme); } catch { /* ignore */ }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'light' ? 'dark' : 'light'));
  }, []);

  const toggleMode = useCallback(async () => {
    const next = activeMode === 'forex' ? 'crypto' : 'forex';
    try {
      await setActiveMode(next);
    } catch (_) {
      // If saving fails, leave the user in the current mode.
      return;
    }
    // Reload into the dashboard so every page refetches against the new
    // market (crypto/Binance or forex/OANDA) with no stale state.
    window.location.assign('/dashboard');
  }, [activeMode, setActiveMode]);

  useEffect(() => {
    function onDocClick(e) {
      if (ddRef.current && !ddRef.current.contains(e.target)) setDropdownOpen(false);
      if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false);
    }
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  useEffect(() => {
    function onKey(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setMobileOpen(false);
        setDropdownOpen(false);
        setPaletteOpen(false);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    setMoreOpen(false);
    setMobileOpen(false);
    setDropdownOpen(false);
    setPaletteOpen(false);
  }, [location.pathname]);

  // Page-to-page loading state: a top progress bar plus a small glass pill.
  // Kept brief so navigation still feels immediate.
  useEffect(() => {
    if (firstRouteRef.current) {
      firstRouteRef.current = false;
      return undefined;
    }
    setRouteLoading(true);
    clearTimeout(routeTimerRef.current);
    routeTimerRef.current = setTimeout(() => setRouteLoading(false), 420);
    return () => clearTimeout(routeTimerRef.current);
  }, [location.pathname]);

  useEffect(() => {
    if (!paletteOpen) return;
    setPaletteQuery('');
    setPaletteIndex(0);
    setTimeout(() => paletteInputRef.current?.focus(), 20);
  }, [paletteOpen]);

  // The palette searches the same markets the app is currently in: crypto
  // pairs (Binance) in Crypto mode, forex pairs + metals (OANDA) in Forex mode.
  // Fetched once per mode and cached for the session.
  useEffect(() => {
    const cached = coinsCacheRef.current[marketMode];
    if (cached) { setPaletteCoins(cached); return undefined; }
    setPaletteCoins([]);
    let cancelled = false;
    api.get(`/api/instruments?assetClass=${marketMode}`)
      .then((d) => {
        const starters = MARKET_STARTERS[marketMode] || [];
        const list = (Array.isArray(d?.instruments) ? d.instruments : [])
          .filter((i) => i && i.symbol)
          .map((i) => {
            const display = i.displaySymbol || i.symbol;
            return {
              symbol: i.symbol,
              label: display,
              key: String(display).toLowerCase().replace(/[^a-z0-9]/g, ''),
              rank: starters.indexOf(i.symbol),
            };
          });
        coinsCacheRef.current[marketMode] = list;
        if (!cancelled) setPaletteCoins(list);
      })
      .catch(() => { if (!cancelled) setPaletteCoins([]); });
    return () => { cancelled = true; };
  }, [marketMode]);

  async function handleSignOut() {
    setDropdownOpen(false);
    try {
      await logout();
    } finally {
      navigate('/login');
    }
  }

  function handleEditProfile() {
    setDropdownOpen(false);
    try { sessionStorage.setItem('settings_tab', 'profile'); } catch { /* ignore */ }
    navigate('/settings');
  }

  const paletteItems = useMemo(() => {
    const raw = paletteQuery.trim().toLowerCase();
    const q = raw.replace(/[^a-z0-9]/g, '');
    const links = ALL_LINKS.map((l) => ({ ...l, kind: 'page' }));
    const actions = PALETTE_ACTIONS.map((a) => ({ ...a, kind: 'action' }));
    const pages = [...links, ...actions].filter((i) => !raw || i.label.toLowerCase().includes(raw) || i.to?.includes(raw));
    const coins = raw && q
      ? paletteCoins
          .filter((c) => c.key.includes(q) || c.symbol.toLowerCase().includes(q))
          .sort((a, b) => (
            (a.key.startsWith(q) ? 0 : 1) - (b.key.startsWith(q) ? 0 : 1)
            || (a.rank < 0 ? 999 : a.rank) - (b.rank < 0 ? 999 : b.rank)
            || a.key.length - b.key.length
            || a.key.localeCompare(b.key)
          ))
          .slice(0, 8)
          .map((c) => ({
            kind: 'coin',
            label: c.label,
            symbol: c.symbol,
            icon: marketMode === 'forex' ? 'fa-money-bill-transfer' : 'fa-coins',
            tag: marketMode === 'forex' ? 'Forex' : 'Crypto',
            to: `/terminal?symbol=${encodeURIComponent(c.symbol)}`,
          }))
      : [];
    return [...coins, ...pages];
  }, [paletteQuery, paletteCoins, marketMode]);

  function runPalette(item) {
    if (!item) return;
    setPaletteOpen(false);
    if (item.action === 'theme') { toggleTheme(); return; }
    if (item.to) navigate(item.to);
  }

  function onPaletteKey(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setPaletteIndex((i) => Math.min(i + 1, paletteItems.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setPaletteIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runPalette(paletteItems[paletteIndex]);
    }
  }

  // The More button reflects the current page when that page lives in the More menu.
  const moreActive = MORE_LINKS.some((link) => isRouteActive(location.pathname, link.to));
  const shownName = user?.displayName || user?.firstName || user?.name || 'Trader';
  const initials = (user?.displayName || user?.firstName || user?.name || user?.email || 'SA').slice(0, 2).toUpperCase();
  const routeLabel = ALL_LINKS.find((link) => isRouteActive(location.pathname, link.to))?.label || 'workspace';

  return (
    <div className={`v5-app${location.pathname === '/chat' ? ' v5-app-fill' : ''}`}>
      <header className="v5-nav-wrap">
        <div className="v5-nav">
          <NavLink to="/dashboard" className="v5-brand" aria-label={`${appName} dashboard`}>
            <Brand name={appName} />
          </NavLink>

          <nav className="v5-tabs" aria-label="Primary">
            {PRIMARY_LINKS.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                className={() => `v5-tab${isRouteActive(location.pathname, link.to) ? ' active' : ''}`}
              >
                {link.label}
              </NavLink>
            ))}
            <div className="v5-more" ref={moreRef}>
              <button
                type="button"
                className={`v5-tab v5-more-btn${moreOpen || moreActive ? ' active' : ''}`}
                onClick={(e) => { e.stopPropagation(); setMoreOpen((v) => !v); }}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
              >
                More <i className="fa-solid fa-chevron-down" />
              </button>
              {moreOpen && (
                <div className="v5-more-menu" role="menu">
                  {MORE_LINKS.map((link) => (
                    <NavLink key={link.to} to={link.to} role="menuitem" className="v5-more-item">
                      <i className={`fa-solid ${link.icon}`} />
                      {link.label}
                    </NavLink>
                  ))}
                  {user?.role === 'admin' && (
                    <NavLink to="/admin" role="menuitem" className="v5-more-item">
                      <i className="fa-solid fa-shield-halved" /> Admin
                    </NavLink>
                  )}
                </div>
              )}
            </div>
          </nav>

          <button type="button" className="v5-search" onClick={() => setPaletteOpen(true)} aria-label="Search coins, pages and actions">
            <i className="fa-solid fa-magnifying-glass" />
            <span>{marketMode === 'forex' ? 'Search forex pairs, pages…' : 'Search coins, pages…'}</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="v5-actions">
            <span className="v5-status"><i />{activeMode === 'forex' ? 'FX · OANDA' : 'LIVE'}</span>
            <button
              type="button"
              className="v5-mode-switch"
              role="switch"
              aria-checked={activeMode === 'forex'}
              aria-label="Market mode: Crypto or Forex"
              title={`${activeMode === 'forex' ? 'Forex (OANDA)' : 'Crypto (Binance)'} — click to switch to ${activeMode === 'forex' ? 'Crypto' : 'Forex'}`}
              onClick={toggleMode}
            >
              <span className="v5-mode-thumb" aria-hidden="true" />
              <span className={`v5-mode-opt${activeMode === 'crypto' ? ' active' : ''}`}>Crypto</span>
              <span className={`v5-mode-opt${activeMode === 'forex' ? ' active' : ''}`}>Forex</span>
            </button>
            <NotificationBell />
            <button type="button" className="v5-icon-btn" data-theme-toggle onClick={toggleTheme} aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} title={theme === 'light' ? 'Dark theme' : 'Light theme'}>
              <i className={`fa-solid ${theme === 'light' ? 'fa-moon' : 'fa-sun'}`} />
            </button>
            <div className="v5-account" ref={ddRef}>
              <button className="v5-avatar" type="button" aria-label="Account menu" aria-haspopup="menu" aria-expanded={dropdownOpen} onClick={(e) => { e.stopPropagation(); setDropdownOpen((v) => !v); }}>
                {user?.profilePicture ? <img src={user.profilePicture} alt="" /> : initials}
              </button>
              <div className={`v5-account-menu${dropdownOpen ? ' open' : ''}`}>
                <div className="v5-account-head">
                  <b>{shownName}</b>
                  <span>{user?.email || 'Signed in'}</span>
                  <em>{clockText}</em>
                </div>
                <button className="v5-account-item" onClick={handleEditProfile}>
                  <i className="fa-solid fa-user" /> Edit profile
                </button>
                <button className="v5-account-item" onClick={() => { setDropdownOpen(false); navigate('/settings'); }}>
                  <i className="fa-solid fa-gear" /> Settings
                </button>
                <div className="v5-account-sep" />
                <button className="v5-account-item danger" onClick={handleSignOut}>
                  <i className="fa-solid fa-arrow-right-from-bracket" /> Sign out
                </button>
              </div>
            </div>
            <button type="button" className="v5-icon-btn v5-menu-btn" onClick={() => setMobileOpen((v) => !v)} aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={mobileOpen}>
              <i className={`fa-solid ${mobileOpen ? 'fa-xmark' : 'fa-bars'}`} />
            </button>
          </div>
        </div>

        {mobileOpen && (
          <nav className="v5-mobile-nav" aria-label="Mobile navigation">
            {ALL_LINKS.map((link) => (
              <NavLink key={link.to} to={link.to} className={() => `v5-mobile-link${isRouteActive(location.pathname, link.to) ? ' active' : ''}`}>
                <i className={`fa-solid ${link.icon || 'fa-circle'}`} /> {link.label}
              </NavLink>
            ))}
            {user?.role === 'admin' && (
              <NavLink to="/admin" className="v5-mobile-link"><i className="fa-solid fa-shield-halved" /> Admin</NavLink>
            )}
          </nav>
        )}
      </header>

      <main className={`v5-main${location.pathname === '/chat' ? ' v5-main-fill' : ''}`}>{children}</main>

      <div className={`v5-route-loader${routeLoading ? ' show' : ''}`} role="status" aria-live="polite" aria-hidden={!routeLoading}>
        <div className="v5-route-bar"><span /></div>
        <div className="v5-route-pill">
          <Brand name="Scanr" className="v5-route-mark" />
          <span>Loading {routeLabel}…</span>
          <span className="v5-route-dots" aria-hidden="true"><b /><b /><b /></span>
        </div>
      </div>

      {paletteOpen && (
        <div className="v5-palette-backdrop" onClick={() => setPaletteOpen(false)}>
          <div className="v5-palette" role="dialog" aria-modal="true" aria-label="Command palette" onClick={(e) => e.stopPropagation()}>
            <div className="v5-palette-input">
              <i className="fa-solid fa-magnifying-glass" />
              <input
                ref={paletteInputRef}
                type="text"
                placeholder={marketMode === 'forex' ? 'Search forex pairs, pages and actions…' : 'Search coins, pages and actions…'}
                aria-label="Search coins, pages and actions"
                value={paletteQuery}
                onChange={(e) => { setPaletteQuery(e.target.value); setPaletteIndex(0); }}
                onKeyDown={onPaletteKey}
              />
              <span className="v5-kbd">ESC</span>
            </div>
            <div className="v5-palette-list">
              {paletteItems.length ? paletteItems.map((item, i) => (
                <button
                  key={`${item.kind}-${item.label}-${i}`}
                  type="button"
                  className={`v5-palette-item${i === paletteIndex ? ' active' : ''}`}
                  onMouseEnter={() => setPaletteIndex(i)}
                  onClick={() => runPalette(item)}
                >
                  <i className={`fa-solid ${item.icon || 'fa-circle-half-stroke'}`} />
                  <span>{item.label}</span>
                  <em>{item.tag || (item.kind === 'action' ? 'Action' : 'Page')}</em>
                </button>
              )) : (
                <div className="v5-palette-empty">No results</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
