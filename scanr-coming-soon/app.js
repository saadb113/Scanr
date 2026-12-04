(() => {
  const config = window.SCANR_CONFIG || {};

  const readStorage = (storage, key) => { try { return storage.getItem(key); } catch { return null; } };
  const writeStorage = (storage, key, value) => { try { storage.setItem(key, value); } catch { /* storage can be blocked */ } };
  const randomId = () => {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto?.getRandomValues?.(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('') || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  };

  function visitorId() {
    let id = readStorage(window.localStorage, 'scanr_visitor_id');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id || '')) {
      id = randomId();
      writeStorage(window.localStorage, 'scanr_visitor_id', id);
    }
    return id;
  }

  function sessionId() {
    let id = readStorage(window.sessionStorage, 'scanr_session_id');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id || '')) {
      id = randomId();
      writeStorage(window.sessionStorage, 'scanr_session_id', id);
    }
    return id;
  }

  const creator = (config.creatorName || 'Saad').trim();
  document.querySelectorAll('[data-creator-name]').forEach((node) => { node.textContent = creator; });
  document.querySelectorAll('[data-avatar]').forEach((node) => { node.textContent = creator.slice(0, 1).toUpperCase(); });
  document.querySelectorAll('[data-year]').forEach((node) => { node.textContent = new Date().getFullYear(); });

  const pagePath = ({ '/': '/', '/features': '/features', '/features.html': '/features', '/about': '/about', '/about.html': '/about', '/privacy': '/privacy', '/privacy.html': '/privacy' })[location.pathname];
  if (pagePath) {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    const localDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const payload = {
      page: pagePath,
      visitorId: visitorId(),
      sessionId: sessionId(),
      referrer: document.referrer || '',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      localHour: now.getHours(),
      localDate,
      language: navigator.language || '',
      webdriver: navigator.webdriver === true,
    };
    fetch('/api/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), keepalive: true }).catch(() => {});
  }

  const configuredSocials = Object.entries(config.socialLinks || {}).filter(([, url]) => {
    try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol); } catch { return false; }
  });
  document.querySelectorAll('[data-social-links]').forEach((holder) => {
    holder.replaceChildren(...configuredSocials.map(([name, url]) => {
      const anchor = document.createElement('a'); anchor.href = url; anchor.textContent = name;
      anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; anchor.setAttribute('aria-label', `${name} profile (opens in new tab)`);
      return anchor;
    }));
  });
  document.querySelectorAll('[data-social-empty]').forEach((node) => { node.hidden = configuredSocials.length > 0; });

  const header = document.querySelector('.site-header');
  const menu = document.querySelector('.menu-toggle');
  menu?.addEventListener('click', () => {
    const open = header.classList.toggle('menu-open');
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  });
  document.querySelectorAll('.main-nav a').forEach((link) => link.addEventListener('click', () => {
    header?.classList.remove('menu-open'); menu?.setAttribute('aria-expanded', 'false');
  }));
  const setScrolled = () => header?.classList.toggle('scrolled', window.scrollY > 12);
  setScrolled(); window.addEventListener('scroll', setScrolled, { passive: true });

  const revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add('visible'); observer.unobserve(entry.target); }
    }), { threshold: 0.12 });
    revealEls.forEach((node, i) => { node.style.transitionDelay = `${Math.min(i % 4, 3) * 65}ms`; observer.observe(node); });
  } else revealEls.forEach((node) => node.classList.add('visible'));

  const NEWSLETTER_STATE_KEY = 'scanr_newsletter_state';
  const NEWSLETTER_COOLDOWN = 7 * 24 * 60 * 60 * 1000;
  const newsletterState = () => {
    try { return JSON.parse(readStorage(window.localStorage, NEWSLETTER_STATE_KEY) || '{}') || {}; } catch { return {}; }
  };
  const setNewsletterState = (patch) => {
    const next = { ...newsletterState(), ...patch };
    writeStorage(window.localStorage, NEWSLETTER_STATE_KEY, JSON.stringify(next));
  };
  let closeNewsletter = () => {};

  function setupNewsletterPopup() {
    if (document.querySelector('#newsletter-popup')) return;
    const state = newsletterState();
    if (state.status === 'subscribed') return;
    if (Number(state.dismissedAt) && Date.now() - Number(state.dismissedAt) < NEWSLETTER_COOLDOWN) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'newsletter-popup';
    wrapper.className = 'newsletter-popup';
    wrapper.hidden = true;
    wrapper.innerHTML = `
      <div class="newsletter-backdrop" data-newsletter-close></div>
      <section class="newsletter-dialog" role="dialog" aria-modal="true" aria-labelledby="newsletter-title">
        <button class="newsletter-close" type="button" aria-label="Close newsletter signup" data-newsletter-close>×</button>
        <span class="eyebrow"><span class="status-dot"></span> Launch updates</span>
        <h2 id="newsletter-title">Be here when <span>Scanr is ready.</span></h2>
        <p>One short email when there is real progress. No trading tips, no spam.</p>
        <form class="subscribe-form newsletter-form" data-subscribe-form>
          <label class="visually-hidden" for="newsletter-email">Your email address</label>
          <input id="newsletter-email" name="email" type="email" placeholder="you@example.com" autocomplete="email" required>
          <input class="hp-field" name="company" tabindex="-1" autocomplete="off" aria-hidden="true">
          <button class="button button-primary" type="submit">Join the list <span aria-hidden="true">→</span></button>
        </form>
        <label class="consent"><input type="checkbox" data-consent><span>I agree to receive occasional Scanr launch updates. I can unsubscribe at any time.</span></label>
        <p class="form-message" aria-live="polite" data-form-message></p>
        <small class="privacy-note">Your email is used only for Scanr launch updates. <a href="/privacy">Privacy notice</a></small>
      </section>`;
    document.body.append(wrapper);

    const dialog = wrapper.querySelector('.newsletter-dialog');
    const emailInput = wrapper.querySelector('input[name="email"]');
    let previousFocus = null;
    let isOpen = false;

    function open() {
      if (isOpen) return;
      isOpen = true;
      previousFocus = document.activeElement;
      wrapper.hidden = false;
      document.body.classList.add('newsletter-open');
      requestAnimationFrame(() => {
        wrapper.classList.add('visible');
        emailInput?.focus();
      });
    }

    function close(reason) {
      if (!isOpen) return;
      isOpen = false;
      wrapper.classList.remove('visible');
      document.body.classList.remove('newsletter-open');
      if (reason === 'dismiss') setNewsletterState({ dismissedAt: Date.now() });
      setTimeout(() => { wrapper.hidden = true; }, 220);
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    }

    closeNewsletter = close;

    wrapper.querySelectorAll('[data-newsletter-close]').forEach((node) => {
      node.addEventListener('click', () => close('dismiss'));
    });
    document.addEventListener('keydown', (event) => {
      if (!isOpen) return;
      if (event.key === 'Escape') { event.preventDefault(); close('dismiss'); return; }
      if (event.key !== 'Tab') return;
      const focusable = dialog.querySelectorAll('button, input:not([tabindex="-1"]), a[href]');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    setTimeout(open, 3000);
  }

  setupNewsletterPopup();

  document.querySelectorAll('[data-subscribe-form]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const copy = form.closest('.waitlist-copy') || form.closest('.newsletter-dialog');
      const message = copy?.querySelector('[data-form-message]');
      const consent = copy?.querySelector('[data-consent]');
      const button = form.querySelector('button[type="submit"]');
      if (!consent?.checked) {
        if (message) { message.textContent = 'Please confirm you want to receive launch updates.'; message.classList.add('error'); }
        consent?.focus(); return;
      }
      const email = form.elements.email.value.trim();
      if (message) { message.textContent = 'Adding you to the launch list…'; message.classList.remove('error'); }
      button.disabled = true; button.setAttribute('aria-busy', 'true');
      try {
        const response = await fetch('/api/subscribe', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, consent: true, company: form.elements.company.value }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'We couldn’t save your email right now. Please try again shortly.');
        if (message) { message.textContent = result.alreadySubscribed ? 'You’re already on the list. Thanks for following Scanr.' : 'You’re on the list. I’ll email you when there’s a meaningful Scanr update.'; message.classList.remove('error'); }
        form.reset();
        if (form.closest('.newsletter-popup')) {
          setNewsletterState({ status: 'subscribed', subscribedAt: Date.now() });
          setTimeout(() => closeNewsletter('subscribed'), 1400);
        }
      } catch (error) {
        if (message) { message.textContent = error.message || 'Something went wrong. Please try again.'; message.classList.add('error'); }
      } finally { button.disabled = false; button.removeAttribute('aria-busy'); }
    });
  });
})();
