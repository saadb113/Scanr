import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/client';
import IntegrationsTab from './tabs/IntegrationsTab';
import ProfileTab from './tabs/ProfileTab';
import BinanceModal from './modals/BinanceModal';
import OandaModal from './modals/OandaModal';
import DemoModal from './modals/DemoModal';
import AiProviderModal from './modals/AiProviderModal';
import DiscordModal from './modals/DiscordModal';
import TelegramModal from './modals/TelegramModal';
import { useConfirm } from '../../components/ConfirmDialog';
import './Settings.css';

// Only the settings that still do something live here. The old legacy scanner
// preferences (Appearance, Indicators, Filters, Coins, Drawings) and the
// retired Day Agent tab were removed.
const TABS = [
  {
    id: 'integrations',
    icon: 'fa-link',
    label: 'Integrations',
    desc: 'Exchanges, AI providers and notifications',
  },
  {
    id: 'profile',
    icon: 'fa-user',
    label: 'Profile',
    desc: 'Your name, photo and login',
  },
];

const INTEGRATION_SECTIONS = [
  { id: 'settings-connections', label: 'Connections', icon: 'fa-plug' },
  { id: 'settings-ai', label: 'AI Providers', icon: 'fa-microchip' },
  { id: 'tradingview-webhook-card', label: 'TradingView Webhook', icon: 'fa-satellite-dish' },
  { id: 'settings-exchange', label: 'Trading Exchange', icon: 'fa-arrow-right-arrow-left' },
];

export default function Settings() {
  const { confirm } = useConfirm();
  const [tab, setTab] = useState('integrations');
  const [modal, setModal] = useState(null); // 'binance' | 'discord' | 'telegram' | 'ai-provider' | null
  const [editingProvider, setEditingProvider] = useState(null);
  const [integrationsRefreshKey, setIntegrationsRefreshKey] = useState(0);
  const [integrationQuery, setIntegrationQuery] = useState('');
  const refreshIntegrations = () => setIntegrationsRefreshKey((k) => k + 1);

  function jumpToSection(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openProviderModal(provider) {
    setEditingProvider(provider || null);
    setModal('ai-provider');
  }

  // Keep the page behind the popup still while it is open.
  useEffect(() => {
    if (!modal) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [modal]);

  // Move focus into the popup when it opens, close it on Escape (unless a
  // confirmation dialog is stacked on top), and give focus back to the row that
  // opened it when it closes.
  useEffect(() => {
    if (!modal) return undefined;
    const previous = document.activeElement;
    const focusTimer = window.setTimeout(() => {
      const root = document.querySelector('.int-modal-bg.open .int-modal');
      if (!root) return;
      const target = root.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')
        || root.querySelector('.int-modal-close');
      (target || root).focus?.();
    }, 60);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.cfd-overlay')) return; // ConfirmDialog owns Escape
      setModal(null);
      setEditingProvider(null);
      refreshIntegrations();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement && previous.isConnected && !previous.hasAttribute('disabled')) previous.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal]);

  // Popups: move focus inside on open, close on Escape (unless a confirm
  // dialog is on top of it), and hand focus back to the opener on close.
  useEffect(() => {
    if (!modal) return undefined;
    const opener = document.activeElement;
    const focusTimer = window.setTimeout(() => {
      const root = document.querySelector('.int-modal-bg.open .int-modal');
      if (!root) return;
      const first = root.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')
        || root.querySelector('.int-modal-close');
      (first || root).focus?.();
    }, 60);
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.cfd-overlay')) return; // confirm dialog owns Esc
      setModal(null);
      setEditingProvider(null);
      setIntegrationsRefreshKey((k) => k + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      if (opener instanceof HTMLElement && opener.isConnected && !opener.hasAttribute('disabled')) {
        opener.focus?.();
      }
    };
  }, [modal]);

  // Auto-open a tab when navigated here via "Edit Profile" or similar (Layout.jsx sets this).
  useEffect(() => {
    try {
      const requested = sessionStorage.getItem('settings_tab');
      if (!requested) return;
      sessionStorage.removeItem('settings_tab');
      if (requested === 'ai' || requested === 'ai-provider') {
        setTab('integrations');
        setTimeout(() => { setEditingProvider(null); setModal('ai-provider'); }, 100);
        return;
      }
      // Old links may still ask for a tab that no longer exists.
      if (TABS.some((item) => item.id === requested)) setTab(requested);
      else if (requested === 'agent' || requested === 'bybit') setTab('integrations');
    } catch { /* ignore */ }
  }, []);

  async function resetDefaults() {
    const ok = await confirm({
      title: 'Reset everything to defaults?',
      message: 'Your saved settings, exchange keys and preferences are cleared and the page reloads.',
      confirmLabel: 'Reset settings',
      tone: 'danger',
    });
    if (!ok) return;
    await api.del('/api/settings');
    window.location.reload();
  }

  return (
    <div className="settings-page">
      <header className="page-head settings-page-head">
        <div>
          <div className="eyebrow"><i className="fa-solid fa-sliders" />Workspace</div>
          <h1 className="page-title">Make Scanr <em>yours</em>.</h1>
          <div className="page-sub">Connections, alerts and your profile — all in one place.</div>
        </div>
      </header>

      <div id="settingsPanel" className="settings-panel">
        <div className="sp-header">
          <div className="sp-header-title">
            <span className="sp-header-mark"><i className="fa-solid fa-sliders" /></span>
            <span>Settings</span>
          </div>
          <div className="sp-header-actions">
            <button className="s-reset" type="button" onClick={resetDefaults}>
              <i className="fa-solid fa-rotate-left" /> Reset defaults
            </button>
          </div>
        </div>

        <div className="sp-layout">
          <div className="sp-nav" role="tablist" aria-label="Settings sections">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`sp-nav-item${tab === item.id ? ' active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                <span className="sp-nav-icon"><i className={`fa-solid ${item.icon}`} /></span>
                <span className="sp-nav-text">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                <i className="fa-solid fa-chevron-right sp-nav-chevron" aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="sp-body" role="tabpanel">
            {tab === 'integrations' && (
              <div className="settings-subnav" role="navigation" aria-label="Integration sections">
                <div className="settings-subnav-links">
                  {INTEGRATION_SECTIONS.map((section) => (
                    <button
                      key={section.id}
                      type="button"
                      className="settings-subnav-link"
                      onClick={() => jumpToSection(section.id)}
                    >
                      <i className={`fa-solid ${section.icon}`} /> {section.label}
                    </button>
                  ))}
                </div>
                <label className="settings-search">
                  <i className="fa-solid fa-magnifying-glass" />
                  <input
                    type="search"
                    value={integrationQuery}
                    onChange={(e) => setIntegrationQuery(e.target.value)}
                    placeholder="Search settings…"
                    aria-label="Search settings"
                  />
                  {integrationQuery && (
                    <button type="button" className="settings-search-clear" onClick={() => setIntegrationQuery('')} aria-label="Clear settings search">
                      <i className="fa-solid fa-xmark" />
                    </button>
                  )}
                </label>
              </div>
            )}
            {tab === 'integrations' && (
              <IntegrationsTab
                key={integrationsRefreshKey}
                onOpenModal={setModal}
                onEditProvider={openProviderModal}
                query={integrationQuery}
              />
            )}
            {tab === 'profile' && <ProfileTab />}
          </div>
        </div>

      </div>

      {/* The settings panel uses a backdrop blur, which makes it the containing
          block for position:fixed children. Portals keep every popup centred on
          the viewport instead of the tall panel. */}
      {createPortal(
        <>
          <BinanceModal open={modal === 'binance'} onClose={() => { setModal(null); refreshIntegrations(); }} onSaved={refreshIntegrations} />
          <OandaModal open={modal === 'oanda'} onClose={() => { setModal(null); refreshIntegrations(); }} onSaved={refreshIntegrations} />
          <DemoModal open={modal === 'demo'} onClose={() => { setModal(null); refreshIntegrations(); }} onSaved={refreshIntegrations} />
          <AiProviderModal
            open={modal === 'ai-provider'}
            provider={editingProvider}
            onClose={() => { setModal(null); setEditingProvider(null); refreshIntegrations(); }}
            onSaved={refreshIntegrations}
          />
          <DiscordModal open={modal === 'discord'} onClose={() => setModal(null)} onSaved={refreshIntegrations} />
          <TelegramModal open={modal === 'telegram'} onClose={() => setModal(null)} onSaved={refreshIntegrations} />
        </>,
        document.body,
      )}
    </div>
  );
}
