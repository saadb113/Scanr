import { useEffect, useState } from 'react';
import { api } from '../../api/client';

export default function AdminSettings() {
  const [appName, setAppName] = useState('');
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [walletTRC20, setWalletTRC20] = useState('');
  const [walletERC20, setWalletERC20] = useState('');
  const [walletBEP20, setWalletBEP20] = useState('');
  const [pricePlanStandard, setPricePlanStandard] = useState('');
  const [pricePlanPKR, setPricePlanPKR] = useState('');
  const [pricingOriginal, setPricingOriginal] = useState('');
  const [pricingDiscounted, setPricingDiscounted] = useState('');
  const [pricingLabel, setPricingLabel] = useState('');
  const [settingMsg, setSettingMsg] = useState(null);
  const [pricingMsg, setPricingMsg] = useState(null);

  useEffect(() => {
    api.get('/api/admin/settings').then((d) => {
      if (d.appName) setAppName(d.appName);
      if (d.telegramBotToken) setTelegramBotToken(d.telegramBotToken);
      if (d.walletTRC20) setWalletTRC20(d.walletTRC20);
      if (d.walletERC20) setWalletERC20(d.walletERC20);
      if (d.walletBEP20) setWalletBEP20(d.walletBEP20);
      if (d.pricePlanStandard) setPricePlanStandard(d.pricePlanStandard);
      if (d.pricePlanPKR) setPricePlanPKR(d.pricePlanPKR);
      if (d.pricing_lifetime_original) setPricingOriginal(d.pricing_lifetime_original);
      if (d.pricing_lifetime_discounted !== undefined) setPricingDiscounted(d.pricing_lifetime_discounted);
      if (d.pricing_discount_label !== undefined) setPricingLabel(d.pricing_discount_label);
    }).catch((e) => console.error(e));
  }, []);

  async function saveSettings() {
    setSettingMsg(null);
    try {
      await api.post('/api/admin/settings', {
        appName: appName.trim(),
        telegramBotToken: telegramBotToken.trim(),
        walletTRC20: walletTRC20.trim(),
        walletERC20: walletERC20.trim(),
        walletBEP20: walletBEP20.trim(),
        pricePlanStandard: String(pricePlanStandard ?? '').trim(),
        pricePlanPKR: String(pricePlanPKR ?? '').trim(),
      });
      setSettingMsg({ text: 'Settings saved!', ok: true });
      setTimeout(() => setSettingMsg(null), 3000);
    } catch (e) {
      setSettingMsg({ text: e.message || 'Could not save settings.', ok: false });
    }
  }

  async function savePricing() {
    setPricingMsg(null);
    try {
      await api.post('/api/admin/settings', {
        pricing_lifetime_original: String(pricingOriginal || 49),
        pricing_lifetime_discounted: pricingDiscounted === '' ? '' : String(pricingDiscounted),
        pricing_discount_label: pricingLabel.trim(),
      });
      try { sessionStorage.removeItem('scanr_pricing'); } catch { /* ignore */ }
      setPricingMsg({ text: 'Pricing saved!', ok: true });
      setTimeout(() => setPricingMsg(null), 3000);
    } catch (e) {
      setPricingMsg({ text: e.message || 'Could not save pricing.', ok: false });
    }
  }

  const original = Number(pricingOriginal) || 49;
  const discounted = pricingDiscounted === '' ? null : Number(pricingDiscounted);
  const preview = discounted && discounted > 0 && discounted < original
    ? `Lifetime: $${original} (strikethrough) $${discounted} (${Math.round(((original - discounted) / original) * 100)}% OFF)`
    : `Lifetime: $${original} (no discount)`;

  return (
    <div>
      <h1 style={{ fontSize: 15, fontWeight: 700, margin: '0 0 20px' }}>Admin Settings</h1>
      <div className="adm-card" style={{ maxWidth: 520 }}>
        <div className="adm-form-field">
          <label htmlFor="adm-app-name">App Name</label>
          <input id="adm-app-name" type="text" placeholder="e.g. Scanr" value={appName} onChange={(e) => setAppName(e.target.value)} />
        </div>
        <div className="adm-form-field">
          <label htmlFor="adm-tg-token">Telegram Bot Token</label>
          <input id="adm-tg-token" type="password" placeholder="123456:ABC-DEF..." autoComplete="off" value={telegramBotToken} onChange={(e) => setTelegramBotToken(e.target.value)} />
        </div>

        <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
          <h2 style={{ fontSize: 13, fontWeight: 700, margin: '0 0 16px' }}>Payment System Settings</h2>
          <div className="adm-form-field"><label htmlFor="adm-wallet-trc20">USDT TRC20 Wallet Address</label><input id="adm-wallet-trc20" type="text" placeholder="Tron wallet address" value={walletTRC20} onChange={(e) => setWalletTRC20(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-wallet-erc20">USDT ERC20 Wallet Address</label><input id="adm-wallet-erc20" type="text" placeholder="Ethereum wallet address" value={walletERC20} onChange={(e) => setWalletERC20(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-wallet-bep20">USDT BEP20 Wallet Address</label><input id="adm-wallet-bep20" type="text" placeholder="BSC wallet address" value={walletBEP20} onChange={(e) => setWalletBEP20(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-price-usd">Plan Price (USD)</label><input id="adm-price-usd" type="number" placeholder="69" step="0.01" value={pricePlanStandard} onChange={(e) => setPricePlanStandard(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-price-pkr">Plan Price (PKR)</label><input id="adm-price-pkr" type="number" placeholder="19500" step="0.01" value={pricePlanPKR} onChange={(e) => setPricePlanPKR(e.target.value)} /></div>
        </div>

        <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
          <h2 style={{ fontSize: 13, fontWeight: 700, margin: '0 0 16px' }}>Pricing</h2>
          <div className="adm-form-field"><label htmlFor="adm-pricing-original">Lifetime Original Price (USDT)</label><input id="adm-pricing-original" type="number" placeholder="69" step="0.01" value={pricingOriginal} onChange={(e) => setPricingOriginal(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-pricing-discounted">Lifetime Discounted Price (USDT)</label><input id="adm-pricing-discounted" type="number" placeholder="49" step="0.01" value={pricingDiscounted} onChange={(e) => setPricingDiscounted(e.target.value)} /></div>
          <div className="adm-form-field"><label htmlFor="adm-pricing-label">Discount Label</label><input id="adm-pricing-label" type="text" placeholder="Limited Time Offer" value={pricingLabel} onChange={(e) => setPricingLabel(e.target.value)} /></div>
          <button className="adm-save-btn" type="button" onClick={savePricing}>Save Pricing</button>
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
            <div>{preview}</div>
            <div style={{ opacity: 0.8 }}>Label: {pricingLabel || 'None'}</div>
          </div>
          {pricingMsg && <div className={`adm-form-msg ${pricingMsg.ok ? 'ok' : 'err'}`}>{pricingMsg.text}</div>}
        </div>

        <button className="adm-save-btn" style={{ marginTop: 24 }} type="button" onClick={saveSettings}>Save Settings</button>
        {settingMsg && <div className={`adm-form-msg ${settingMsg.ok ? 'ok' : 'err'}`}>{settingMsg.text}</div>}
      </div>
    </div>
  );
}
