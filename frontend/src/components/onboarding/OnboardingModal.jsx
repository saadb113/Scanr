import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/client';
import BinanceModal from '../../pages/settings/modals/BinanceModal';
import OandaModal from '../../pages/settings/modals/OandaModal';
import './Onboarding.css';

const SOURCES = [
  { value: 'YouTube', icon: 'fa-brands fa-youtube', hint: 'Videos & tutorials' },
  { value: 'Google Search', icon: 'fa-brands fa-google', hint: 'Found us in search results' },
  { value: 'TikTok', icon: 'fa-brands fa-tiktok', hint: 'Short clips' },
  { value: 'Instagram', icon: 'fa-brands fa-instagram', hint: 'Reels & posts' },
  { value: 'X (Twitter)', icon: 'fa-brands fa-x-twitter', hint: 'Posts & threads' },
  { value: 'Reddit', icon: 'fa-brands fa-reddit-alien', hint: 'Community threads' },
  { value: 'Friend or referral', icon: 'fa-solid fa-user-group', hint: 'Someone told me about it' },
  { value: 'AI assistant', icon: 'fa-solid fa-robot', hint: 'ChatGPT, Claude, Gemini…' },
  { value: 'Other', icon: 'fa-solid fa-ellipsis', hint: 'Somewhere else' },
];

const FOCUS = [
  { value: 'Crypto', icon: 'fa-solid fa-coins', title: 'Crypto', hint: 'Bitcoin, altcoins & perpetual futures' },
  { value: 'Forex', icon: 'fa-solid fa-money-bill-transfer', title: 'Forex', hint: 'Currency pairs, gold & metals' },
  { value: 'Crypto & Forex', icon: 'fa-solid fa-layer-group', title: 'Crypto & Forex', hint: 'Both markets, switch any time' },
];

const EXPERIENCE = [
  { value: 'Beginner', icon: 'fa-solid fa-seedling', hint: 'New to trading' },
  { value: 'Some experience', icon: 'fa-solid fa-chart-line', hint: 'I have placed trades before' },
  { value: 'Experienced', icon: 'fa-solid fa-graduation-cap', hint: 'I trade regularly' },
];

const GOALS = [
  { value: 'Learn & practice', icon: 'fa-solid fa-flask', hint: 'Try strategies without risking money' },
  { value: 'Automate with bots', icon: 'fa-solid fa-robot', hint: 'Deploy strategies that trade for me' },
  { value: 'Track & journal trades', icon: 'fa-solid fa-book-open', hint: 'Review my entries and exits' },
  { value: 'Build & backtest strategies', icon: 'fa-solid fa-flask', hint: 'Test ideas on historical data' },
];

const TOTAL_STEPS = 4;

export default function OnboardingModal({ onDone }) {
  const [step, setStep] = useState(0);
  const [source, setSource] = useState('');
  const [sourceOther, setSourceOther] = useState('');
  const [tradingFocus, setTradingFocus] = useState('');
  const [experience, setExperience] = useState('');
  const [goal, setGoal] = useState('');
  const [exchangeModal, setExchangeModal] = useState(null); // 'binance' | 'oanda' | null
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const busyRef = useRef(false);

  const sourceReady = Boolean(source) && (source !== 'Other' || sourceOther.trim().length > 0);
  const canContinue = step === 0 ? sourceReady
    : step === 1 ? Boolean(tradingFocus)
      : step === 2 ? (Boolean(experience) && Boolean(goal))
        : false;

  function next() {
    if (!canContinue) return;
    setError('');
    setStep((s) => Math.min(3, s + 1));
  }

  function back() {
    if (busy) return;
    setError('');
    setStep((s) => Math.max(0, s - 1));
  }

  async function finish(accountChoice) {
    if (busyRef.current) return;
    busyRef.current = true;
    setError('');
    setBusy(accountChoice === 'Scanr demo' ? 'demo' : 'finish');
    try {
      if (accountChoice === 'Scanr demo') {
        const created = await api.post('/api/demo/account', {});
        if (!created?.ok) throw new Error(created?.error || 'Could not create the demo account.');
      }
      const res = await api.post('/api/onboarding', {
        source,
        sourceOther: source === 'Other' ? sourceOther.trim() : '',
        tradingFocus,
        experience,
        goal,
        accountChoice,
      });
      if (!res?.ok) throw new Error(res?.error || 'Could not save your answers.');
      await onDone?.();
    } catch (e) {
      setError(e.message || 'Something went wrong. Please try again.');
      setBusy('');
      busyRef.current = false;
    }
  }

  function handleBinanceSaved() {
    setExchangeModal(null);
    finish('Binance live');
  }

  function handleOandaSaved() {
    setExchangeModal(null);
    finish('OANDA live');
  }

  const stepLabels = ['How you found us', 'What you trade', 'Your experience', 'Your account'];

  const modal = (
    <div className="ob-backdrop" role="presentation">
      <div className="ob-card" role="dialog" aria-modal="true" aria-labelledby="ob-title">
        <header className="ob-head">
          <div className="ob-brand brand-lockup">
            <span className="brand-word">Scanr</span>
            <i className="brand-dot" aria-hidden="true" />
          </div>
          <div className="ob-progress" aria-label={`Step ${step + 1} of ${TOTAL_STEPS}: ${stepLabels[step]}`}>
            {Array.from({ length: TOTAL_STEPS }).map((_, index) => (
              <span key={index} className={`ob-dot${index === step ? ' active' : ''}${index < step ? ' done' : ''}`} />
            ))}
            <span className="ob-progress-text">Step {step + 1} of {TOTAL_STEPS}</span>
          </div>
        </header>

        <div className="ob-body">
          {step === 0 && (
            <div className="ob-step">
              <div className="ob-eyebrow"><i className="fa-solid fa-wand-magic-sparkles" /> Welcome to Scanr</div>
              <h2 id="ob-title" className="ob-title">How did you hear about us?</h2>
              <p className="ob-sub">This helps us reach more traders like you. Pick the one that fits best.</p>
              <div className="ob-options ob-grid-3">
                {SOURCES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`ob-option${source === item.value ? ' selected' : ''}`}
                    aria-pressed={source === item.value}
                    onClick={() => { setSource(item.value); setError(''); }}
                  >
                    <i className={`${item.icon} ob-option-icon`} aria-hidden="true" />
                    <span className="ob-option-text">
                      <strong>{item.value}</strong>
                      <small>{item.hint}</small>
                    </span>
                    <span className="ob-radio" aria-hidden="true" />
                  </button>
                ))}
              </div>
              {source === 'Other' && (
                <label className="ob-other">
                  <span>Where did you hear about Scanr?</span>
                  <input
                    type="text"
                    value={sourceOther}
                    maxLength={120}
                    placeholder="e.g. a Discord community, newsletter, podcast…"
                    autoFocus
                    onChange={(e) => setSourceOther(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="ob-step">
              <div className="ob-eyebrow"><i className="fa-solid fa-chart-pie" /> Your market</div>
              <h2 id="ob-title" className="ob-title">What do you trade?</h2>
              <p className="ob-sub">We&apos;ll open Scanr in the right market mode. You can switch between Crypto and Forex any time from the header.</p>
              <div className="ob-options ob-grid-1">
                {FOCUS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`ob-option ob-option-lg${tradingFocus === item.value ? ' selected' : ''}`}
                    aria-pressed={tradingFocus === item.value}
                    onClick={() => { setTradingFocus(item.value); setError(''); }}
                  >
                    <span className="ob-option-badge"><i className={`${item.icon} ob-option-icon`} aria-hidden="true" /></span>
                    <span className="ob-option-text">
                      <strong>{item.title}</strong>
                      <small>{item.hint}</small>
                    </span>
                    <span className="ob-radio" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="ob-step">
              <div className="ob-eyebrow"><i className="fa-solid fa-bullseye" /> About your trading</div>
              <h2 id="ob-title" className="ob-title">Where are you starting from?</h2>
              <p className="ob-sub">Two quick questions so Scanr fits how you trade. There are no wrong answers.</p>

              <div className="ob-question">
                <div className="ob-question-label">How much trading experience do you have?</div>
                <div className="ob-chips" role="group" aria-label="Trading experience">
                  {EXPERIENCE.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={`ob-chip${experience === item.value ? ' selected' : ''}`}
                      aria-pressed={experience === item.value}
                      onClick={() => { setExperience(item.value); setError(''); }}
                    >
                      <i className={`${item.icon}`} aria-hidden="true" />
                      <span>
                        <strong>{item.value}</strong>
                        <small>{item.hint}</small>
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="ob-question">
                <div className="ob-question-label">What do you want to do first on Scanr?</div>
                <div className="ob-options ob-grid-2">
                  {GOALS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={`ob-option${goal === item.value ? ' selected' : ''}`}
                      aria-pressed={goal === item.value}
                      onClick={() => { setGoal(item.value); setError(''); }}
                    >
                      <i className={`${item.icon} ob-option-icon`} aria-hidden="true" />
                      <span className="ob-option-text">
                        <strong>{item.value}</strong>
                        <small>{item.hint}</small>
                      </span>
                      <span className="ob-radio" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="ob-step">
              <div className="ob-eyebrow"><i className="fa-solid fa-plug" /> Last step</div>
              <h2 id="ob-title" className="ob-title">Set up your trading account</h2>
              <p className="ob-sub">Connect a live exchange for real-money trading, or start risk-free with your own Scanr Demo account.</p>

              <div className="ob-account-list">
                {tradingFocus !== 'Forex' && (
                  <div className="ob-account">
                    <span className="ob-account-icon binance"><i className="fa-solid fa-coins" aria-hidden="true" /></span>
                    <span className="ob-account-copy">
                      <strong>Binance Live <em>Crypto</em></strong>
                      <small>Trade crypto spot &amp; futures with your live Binance API key. Real funds.</small>
                    </span>
                    <button type="button" className="ob-ghost" disabled={Boolean(busy)} onClick={() => setExchangeModal('binance')}>
                      Connect Binance
                    </button>
                  </div>
                )}

                {tradingFocus !== 'Crypto' && (
                  <div className="ob-account">
                    <span className="ob-account-icon oanda"><i className="fa-solid fa-money-bill-transfer" aria-hidden="true" /></span>
                    <span className="ob-account-copy">
                      <strong>OANDA Live <em>Forex</em></strong>
                      <small>Trade forex pairs, gold &amp; metals with your live OANDA account. Real funds.</small>
                    </span>
                    <button type="button" className="ob-ghost" disabled={Boolean(busy)} onClick={() => setExchangeModal('oanda')}>
                      Connect OANDA
                    </button>
                  </div>
                )}

                <div className="ob-account demo">
                  <span className="ob-account-icon demo"><i className="fa-solid fa-flask" aria-hidden="true" /></span>
                  <span className="ob-account-copy">
                    <strong>Scanr Demo <em>Risk-free</em></strong>
                    <small>Your own paper account with <b>$10,000</b> virtual balance. Trade crypto &amp; forex, place all order types and run bots with no API keys.</small>
                  </span>
                  <button type="button" className="ob-primary ob-demo-btn" disabled={Boolean(busy)} onClick={() => finish('Scanr demo')}>
                    {busy === 'demo' ? <><i className="fa-solid fa-spinner fa-spin" /> Creating…</> : 'Create demo account'}
                  </button>
                </div>
              </div>

              <div className="ob-fineprint">
                <i className="fa-solid fa-shield-halved" aria-hidden="true" /> API keys and tokens are encrypted and stay on the Scanr server. You can add or switch accounts later in Settings.
              </div>
            </div>
          )}

          {error && <div className="ob-error" role="alert"><i className="fa-solid fa-circle-exclamation" aria-hidden="true" /> {error}</div>}
        </div>

        <footer className="ob-foot">
          {step > 0 ? (
            <button type="button" className="ob-back" onClick={back} disabled={Boolean(busy)}>
              <i className="fa-solid fa-arrow-left" aria-hidden="true" /> Back
            </button>
          ) : <span />}
          {step < 3 ? (
            <button type="button" className="ob-primary" onClick={next} disabled={!canContinue}>
              Continue <i className="fa-solid fa-arrow-right" aria-hidden="true" />
            </button>
          ) : (
            <span className="ob-foot-hint">{busy === 'finish' ? 'Finishing your setup…' : 'Choose an option above to finish'}</span>
          )}
        </footer>
      </div>

      {/* Reuse the real Settings exchange modals so onboarding saves exactly the
          same encrypted credentials as the Settings page. */}
      <BinanceModal open={exchangeModal === 'binance'} onClose={() => setExchangeModal(null)} onSaved={handleBinanceSaved} />
      <OandaModal open={exchangeModal === 'oanda'} onClose={() => setExchangeModal(null)} onSaved={handleOandaSaved} />
    </div>
  );

  if (typeof document === 'undefined') return modal;
  return createPortal(modal, document.body);
}
