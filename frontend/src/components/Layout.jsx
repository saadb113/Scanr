import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import './AppShell.css';

// v5 floating navigation. Primary tabs mirror the design; every existing
// destination (Bots, Challenges, Settings, Admin) lives in the More panel or
// the profile menu, so no feature loses its door.
const PRIMARY_LINKS = [
  { to: '/dashboard', label: 'Overview' },
  { to: '/scanner', label: 'Scanner' },
  { to: '/strategies', label: 'Strategies' },
  { to: '/backtest', label: 'Backtest' },
  { to: '/terminal', label: 'Terminal' },
];

const MORE_LINKS = [
  { to: '/copilot', label: 'Scanr Copilot', icon: 'fa-wand-magic-sparkles' },
  { to: '/indicators', label: 'Indicator Builder', icon: 'fa-chart-line' },
  { to: '/economic-calendar', label: 'Economic Calendar', icon: 'fa-calendar-days' },
  { to: '/bots', label: 'Bots', icon: 'fa-robot' },
  { to: '/journal', label: 'Journal', icon: 'fa-book-open' },
  { to: '/challenge', label: 'Challenges', icon: 'fa-trophy' },
  { to: '/settings', label: 'Settings', icon: 'fa-gear' },
];

const PALETTE_ACTIONS = [
  { label: 'Toggle theme', icon: 'fa-circle-half-stroke', action: 'theme' },
  { label: 'Open Settings', icon: 'fa-gear', to: '/settings' },
  { label: 'Ask Scanr Copilot', icon: 'fa-wand-magic-sparkles', to: '/copilot' },
  { label: 'Build a strategy', icon: 'fa-diagram-project', to: '/strategy' },
  { label: 'Build an indicator', icon: 'fa-chart-line', to: '/indicators' },
  { label: 'Economic Calendar', icon: 'fa-calendar-days', to: '/economic-calendar' },
  { label: 'Backtest a strategy', icon: 'fa-clock-rotate-left', to: '/backtest' },
];

const ALL_LINKS = [
  ...PRIMARY_LINKS.map((l, i) => ({ ...l, icon: ['fa-gauge', 'fa-magnifying-glass-chart', 'fa-diagram-project', 'fa-clock-rotate-left', 'fa-bolt'][i] })),
  ...MORE_LINKS,
];

function isRouteActive(pathname, to) {
  if (to === '/strategy') return pathname === '/strategy';
  if (to === '/strategies') {
    return pathname === '/strategies' || pathname === '/strategy-ai' || pathname === '/copilot';
  }
  return pathname === to || pathname.startsWith(`${to}/`);
}

export default function Layout({ children }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [appName, setAppName] = useState('scanr');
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

  const clockTimezoneRef = useRef('America/New_York');
  const ddRef = useRef(null);
  const moreRef = useRef(null);
  const paletteInputRef = useRef(null);
  const routeTimerRef = useRef(null);
  const firstRouteRef = useRef(true);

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

  const upgradeVisible = user && user.role !== 'admin' && user.accountTier !== 'premium';
  const paletteItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    const links = ALL_LINKS.map((l) => ({ ...l, kind: 'page' }));
    const actions = PALETTE_ACTIONS.map((a) => ({ ...a, kind: 'action' }));
    return [...links, ...actions].filter((i) => !q || i.label.toLowerCase().includes(q) || i.to?.includes(q));
  }, [paletteQuery]);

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

  const initials = (user?.firstName || user?.name || user?.email || 'SA').slice(0, 2).toUpperCase();
  const routeLabel = ALL_LINKS.find((link) => isRouteActive(location.pathname, link.to))?.label || 'workspace';

  return (
    <div className="v5-app">
      <header className="v5-nav-wrap">
        <div className="v5-nav">
          <NavLink to="/dashboard" className="v5-brand" aria-label="Dashboard">
            <span className="v5-mark">S</span>
            <span className="v5-word">{appName}</span>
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
                className={`v5-tab v5-more-btn${moreOpen ? ' active' : ''}`}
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

          <button type="button" className="v5-search" onClick={() => setPaletteOpen(true)} aria-label="Search pages and actions">
            <i className="fa-solid fa-magnifying-glass" />
            <span>Search markets, pages…</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="v5-actions">
            <span className="v5-status"><i />LIVE</span>
            <button type="button" className="v5-icon-btn" data-theme-toggle onClick={toggleTheme} aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} title={theme === 'light' ? 'Dark theme' : 'Light theme'}>
              <i className={`fa-solid ${theme === 'light' ? 'fa-moon' : 'fa-sun'}`} />
            </button>
            {upgradeVisible && (
              <button className="v5-upgrade" type="button" onClick={() => window.showUpgradeModal?.({ forceAllBenefits: true })}>
                <i className="fa-solid fa-rocket" /> Upgrade
              </button>
            )}
            <div className="v5-account" ref={ddRef}>
              <button className="v5-avatar" type="button" aria-label="Account menu" onClick={(e) => { e.stopPropagation(); setDropdownOpen((v) => !v); }}>
                {user?.profilePicture ? <img src={user.profilePicture} alt="" /> : initials}
              </button>
              <div className={`v5-account-menu${dropdownOpen ? ' open' : ''}`}>
                <div className="v5-account-head">
                  <b>{user?.firstName || user?.name || 'Trader'}</b>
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
            <button type="button" className="v5-icon-btn v5-menu-btn" onClick={() => setMobileOpen((v) => !v)} aria-label="Open navigation">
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

      <main className="v5-main">{children}</main>

      <div className={`v5-route-loader${routeLoading ? ' show' : ''}`} role="status" aria-live="polite" aria-hidden={!routeLoading}>
        <div className="v5-route-bar"><span /></div>
        <div className="v5-route-pill">
          <span className="v5-route-mark">S</span>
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
                placeholder="Search pages and actions…"
                value={paletteQuery}
                onChange={(e) => { setPaletteQuery(e.target.value); setPaletteIndex(0); }}
                onKeyDown={onPaletteKey}
              />
              <span className="v5-kbd">ESC</span>
            </div>
            <div className="v5-palette-list">
              {paletteItems.length ? paletteItems.map((item, i) => (
                <button
                  key={`${item.label}-${item.to || item.action || i}`}
                  type="button"
                  className={`v5-palette-item${i === paletteIndex ? ' active' : ''}`}
                  onMouseEnter={() => setPaletteIndex(i)}
                  onClick={() => runPalette(item)}
                >
                  <i className={`fa-solid ${item.icon || 'fa-circle-half-stroke'}`} />
                  <span>{item.label}</span>
                  <em>{item.kind === 'action' ? 'Action' : 'Page'}</em>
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
