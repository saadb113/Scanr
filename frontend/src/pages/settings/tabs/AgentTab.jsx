import { useEffect, useState } from 'react';
import { api } from '../../../api/client';

const DEFAULTS = {
  startTime: '08:00', endTime: '18:00', maxTrades: 3, scanInterval: 30, cooldownMinutes: 15,
  minScore: 75, timeframe: '5m', basePositionSize: 0, maxLossPerTradePct: 1,
  dailyDrawdownPct: 5, maxConsecutiveLosses: 3, minVolume: 30, atrMin: 0, atrMax: 9999999,
  customCoins: '', demoMode: false, emailRecipient: '',
  notifyOnAgentShutdown: true, notifyOnTradePlaced: true, notifyOnTradeClosed: true, notifyOnDailySummary: true,
};

export default function AgentTab() {
  const [s, setS] = useState(DEFAULTS);
  const [savedMsg, setSavedMsg] = useState(false);
  const [testMsg, setTestMsg] = useState(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    api.get('/api/agent/settings').then((j) => {
      if (j.ok && j.settings) setS((prev) => ({ ...prev, ...j.settings }));
    }).catch(() => {});
  }, []);

  function set(key, value) {
    setS((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    const body = {
      startTime: s.startTime, endTime: s.endTime,
      maxTrades: parseInt(s.maxTrades, 10), scanInterval: parseInt(s.scanInterval, 10),
      cooldownMinutes: parseInt(s.cooldownMinutes, 10), minScore: parseInt(s.minScore, 10),
      basePositionSize: parseFloat(s.basePositionSize) || 0, maxLossPerTradePct: parseFloat(s.maxLossPerTradePct),
      dailyDrawdownPct: parseFloat(s.dailyDrawdownPct), maxConsecutiveLosses: parseInt(s.maxConsecutiveLosses, 10),
      minVolume: parseFloat(s.minVolume), atrMin: parseFloat(s.atrMin) || 0, atrMax: parseFloat(s.atrMax) || 9999999,
      timeframe: s.timeframe || '5m', customCoins: s.customCoins.trim(), demoMode: s.demoMode,
      emailRecipient: s.emailRecipient.trim(),
      notifyOnAgentShutdown: s.notifyOnAgentShutdown, notifyOnTradePlaced: s.notifyOnTradePlaced,
      notifyOnTradeClosed: s.notifyOnTradeClosed, notifyOnDailySummary: s.notifyOnDailySummary,
    };
    try {
      const j = await api.post('/api/agent/settings', body);
      if (j.ok) { setSavedMsg(true); setTimeout(() => setSavedMsg(false), 2200); }
    } catch (e) { console.warn('agSaveSettings', e); }
  }

  async function testEmail() {
    setTesting(true);
    setTestMsg(null);
    try {
      const j = await api.post('/api/agent/test-email');
      setTestMsg(j.ok ? { ok: true, text: 'Test email sent.' } : { ok: false, text: j.error || 'Could not send the test email.' });
    } catch (e) {
      setTestMsg({ ok: false, text: e.message });
    }
    setTesting(false);
    setTimeout(() => setTestMsg(null), 5000);
  }

  return (
    <div className="sa-page">
      <div className="sa-head">
        <div>
          <div className="sa-eyebrow"><i className="fa-solid fa-robot" /> Automated trading</div>
          <h2 className="sa-title">Day Agent</h2>
          <p className="sa-desc">Scans your markets during the trading window, scores setups and manages risk. Changes apply from the next scan.</p>
        </div>
        <span className={`sa-badge ${s.demoMode ? 'demo' : 'live'}`}>
          <i className={`fa-solid ${s.demoMode ? 'fa-flask' : 'fa-bolt'}`} />
          {s.demoMode ? 'Demo mode' : 'Live orders'}
        </span>
      </div>

      <div className="sa-grid">
        <section className="sa-card">
          <div className="sa-card-head">
            <span className="sa-card-icon"><i className="fa-regular fa-clock" /></span>
            <div>
              <div className="sa-card-title">Trading window</div>
              <div className="sa-card-sub">Hours the agent may open positions (PST)</div>
            </div>
          </div>
          <div className="sa-fields">
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-start">Start</label>
              <input id="sa-start" type="time" className="sa-input" value={s.startTime} onChange={(e) => set('startTime', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-end">End · hard stop</label>
              <input id="sa-end" type="time" className="sa-input" value={s.endTime} onChange={(e) => set('endTime', e.target.value)} />
            </div>
            <div className="sa-field full">
              <label className="sa-switch-row" htmlFor="sa-demo">
                <span className="sa-switch-text">
                  <strong>Demo mode</strong>
                  <small>Simulate trades without placing real orders</small>
                </span>
                <span className="sa-switch">
                  <input id="sa-demo" type="checkbox" checked={s.demoMode} onChange={(e) => set('demoMode', e.target.checked)} />
                  <span className="sa-switch-track" />
                </span>
              </label>
            </div>
          </div>
        </section>

        <section className="sa-card">
          <div className="sa-card-head">
            <span className="sa-card-icon"><i className="fa-solid fa-satellite-dish" /></span>
            <div>
              <div className="sa-card-title">Scan &amp; entries</div>
              <div className="sa-card-sub">How often the agent looks and when it may enter</div>
            </div>
          </div>
          <div className="sa-fields">
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-max-trades">Max trades / day</label>
              <input id="sa-max-trades" type="number" className="sa-input" min="1" max="20" value={s.maxTrades} onChange={(e) => set('maxTrades', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-scan-interval">Scan interval · min</label>
              <input id="sa-scan-interval" type="number" className="sa-input" min="5" max="120" value={s.scanInterval} onChange={(e) => set('scanInterval', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-cooldown">Cooldown after trade · min</label>
              <input id="sa-cooldown" type="number" className="sa-input" min="0" max="120" value={s.cooldownMinutes} onChange={(e) => set('cooldownMinutes', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-min-score">Min AI score</label>
              <input id="sa-min-score" type="number" className="sa-input" min="0" max="100" value={s.minScore} onChange={(e) => set('minScore', e.target.value)} />
              <span className="sa-hint">0 – 100; higher means fewer, stronger signals</span>
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-timeframe">Scan timeframe</label>
              <select id="sa-timeframe" className="sa-input" value={s.timeframe} onChange={(e) => set('timeframe', e.target.value)}>
                {['1m', '3m', '5m', '15m', '30m', '1h'].map((tf) => <option key={tf} value={tf}>{tf}</option>)}
              </select>
            </div>
          </div>
        </section>

        <section className="sa-card">
          <div className="sa-card-head">
            <span className="sa-card-icon"><i className="fa-solid fa-shield-halved" /></span>
            <div>
              <div className="sa-card-title">Risk controls</div>
              <div className="sa-card-sub">Position size and the limits that stop the day</div>
            </div>
          </div>
          <div className="sa-fields">
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-position">Base position · USDT</label>
              <input id="sa-position" type="number" className="sa-input" min="0" step="any" value={s.basePositionSize} onChange={(e) => set('basePositionSize', e.target.value)} />
              <span className="sa-hint">0 = size automatically from available margin</span>
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-max-loss">Max loss / trade · %</label>
              <input id="sa-max-loss" type="number" className="sa-input" min="0.1" max="10" step="0.1" value={s.maxLossPerTradePct} onChange={(e) => set('maxLossPerTradePct', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-drawdown">Daily drawdown limit · %</label>
              <input id="sa-drawdown" type="number" className="sa-input" min="1" max="50" step="0.5" value={s.dailyDrawdownPct} onChange={(e) => set('dailyDrawdownPct', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-losses">Max consecutive losses</label>
              <input id="sa-losses" type="number" className="sa-input" min="1" max="10" value={s.maxConsecutiveLosses} onChange={(e) => set('maxConsecutiveLosses', e.target.value)} />
            </div>
          </div>
        </section>

        <section className="sa-card">
          <div className="sa-card-head">
            <span className="sa-card-icon"><i className="fa-solid fa-sliders" /></span>
            <div>
              <div className="sa-card-title">Market filters</div>
              <div className="sa-card-sub">Which markets the agent is allowed to trade</div>
            </div>
          </div>
          <div className="sa-fields">
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-volume">Min volume · M USDT</label>
              <input id="sa-volume" type="number" className="sa-input" min="0" value={s.minVolume} onChange={(e) => set('minVolume', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-atr-min">ATR min</label>
              <input id="sa-atr-min" type="number" className="sa-input" min="0" step="any" value={s.atrMin} onChange={(e) => set('atrMin', e.target.value)} />
            </div>
            <div className="sa-field">
              <label className="sa-label" htmlFor="sa-atr-max">ATR max</label>
              <input id="sa-atr-max" type="number" className="sa-input" min="0" step="any" value={s.atrMax} onChange={(e) => set('atrMax', e.target.value)} />
            </div>
            <div className="sa-field full">
              <label className="sa-label" htmlFor="sa-coins">Custom coin list</label>
              <input id="sa-coins" type="text" className="sa-input" placeholder="BTCUSDT, ETHUSDT, SOLUSDT" value={s.customCoins} onChange={(e) => set('customCoins', e.target.value)} />
              <span className="sa-hint">Leave blank to use the scanner board and your saved watchlist</span>
            </div>
          </div>
        </section>

        <section className="sa-card wide">
          <div className="sa-card-head">
            <span className="sa-card-icon"><i className="fa-regular fa-bell" /></span>
            <div>
              <div className="sa-card-title">Notifications</div>
              <div className="sa-card-sub">Email alerts for the events that matter</div>
            </div>
          </div>
          <div className="sa-fields">
            <div className="sa-field full">
              <label className="sa-label" htmlFor="sa-email">Recipient email</label>
              <input id="sa-email" type="email" className="sa-input" placeholder="you@example.com" value={s.emailRecipient} onChange={(e) => set('emailRecipient', e.target.value)} />
            </div>
            <div className="sa-field full">
              <div className="sa-checks">
                <label className="sa-check"><input type="checkbox" checked={s.notifyOnAgentShutdown} onChange={(e) => set('notifyOnAgentShutdown', e.target.checked)} /><span>Agent start / stop</span></label>
                <label className="sa-check"><input type="checkbox" checked={s.notifyOnTradePlaced} onChange={(e) => set('notifyOnTradePlaced', e.target.checked)} /><span>Trade placed</span></label>
                <label className="sa-check"><input type="checkbox" checked={s.notifyOnTradeClosed} onChange={(e) => set('notifyOnTradeClosed', e.target.checked)} /><span>Trade closed</span></label>
                <label className="sa-check"><input type="checkbox" checked={s.notifyOnDailySummary} onChange={(e) => set('notifyOnDailySummary', e.target.checked)} /><span>Daily summary</span></label>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="sa-footer">
        <div className="sa-footer-text">
          <strong>Ready when you are.</strong>
          <span>Save applies to the agent's next scan.</span>
        </div>
        <div className="sa-footer-actions">
          <button type="button" className="btn" onClick={testEmail} disabled={testing}>
            <i className="fa-regular fa-paper-plane" /> {testing ? 'Sending…' : 'Test email'}
          </button>
          <button type="button" className="btn btn-primary" onClick={save}>
            <i className="fa-solid fa-floppy-disk" /> Save changes
          </button>
        </div>
      </div>

      {savedMsg && <div className="sa-msg ok">Settings saved.</div>}
      {testMsg && <div className={`sa-msg ${testMsg.ok ? 'ok' : 'bad'}`}>{testMsg.text}</div>}
    </div>
  );
}
