(() => {
  const loginView = document.querySelector('#login-view');
  const dashboard = document.querySelector('#dashboard');
  const message = document.querySelector('#login-message');
  const adminMessage = document.querySelector('#admin-message');
  const signOut = document.querySelector('#logout');
  let subscribers = [];

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const formatDate = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const formatViewTime = (view) => {
    const date = new Date(view.viewedAt);
    if (Number.isNaN(date.valueOf())) return '—';
    const options = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
    if (view.timezone) options.timeZone = view.timezone;
    try {
      return new Intl.DateTimeFormat(undefined, options).format(date);
    } catch {
      delete options.timeZone;
      return new Intl.DateTimeFormat(undefined, options).format(date);
    }
  };

  async function loadData() {
    adminMessage.textContent = 'Refreshing dashboard…';
    try {
      const response = await fetch('/api/admin/data', { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) { dashboard.hidden = true; signOut.hidden = true; loginView.hidden = false; return; }
      if (!response.ok) throw new Error(data.error || 'Could not load dashboard data.');
      subscribers = data.subscribers || [];
      render(data);
      loginView.hidden = true; dashboard.hidden = false; signOut.hidden = false;
      adminMessage.textContent = 'Updated just now.';
    } catch (error) { adminMessage.textContent = error.message; }
  }

  function render(data) {
    const views = data.views || {};
    const daily = views.daily || [];
    const pages = views.pages || [];
    const countries = views.countries || [];
    const hourly = views.hourly || [];
    const referrers = views.referrers || [];
    const recent = views.recent || [];

    document.querySelector('#subscriber-total').textContent = subscribers.length.toLocaleString();
    const uniqueTotal = Number(views.uniqueVisitors || 0);
    document.querySelector('#unique-total').textContent = uniqueTotal.toLocaleString();
    document.querySelector('#unique-note').textContent = uniqueTotal
      ? `${Number(views.uniqueVisitors30Days || 0).toLocaleString()} in the last 30 days`
      : (Number(views.human || 0) ? 'Starts with new views' : 'Waiting for the first view');
    document.querySelector('#views-total').textContent = Number(views.human || 0).toLocaleString();
    document.querySelector('#views-note').textContent = `${Number(views.bots || 0).toLocaleString()} bot / preview views filtered`;
    document.querySelector('#views-today').textContent = Number(views.today || 0).toLocaleString();
    document.querySelector('#views-week').textContent = `${Number(views.last7Days || 0).toLocaleString()} in the last 7 days`;

    drawChart(daily);
    drawPageTable(pages);
    drawTable('#country-table', countries.map((row) => [row.country, `${Number(row.views || row.count || 0).toLocaleString()} · ${Number(row.unique || 0).toLocaleString()} unique`]), 'Country data is still being collected.');
    drawHourly(hourly);
    drawTable('#referrer-table', referrers.map((row) => [sourceLabel(row.referrer), `${Number(row.count || 0).toLocaleString()} views`]), 'No referrer data yet.');
    renderRecent(recent);
    renderSubscribers();
  }

  function pageName(path) {
    return ({ '/': 'Overview', '/features': 'Features', '/about': 'About', '/privacy': 'Privacy notice' })[path] || path;
  }

  function sourceLabel(value) {
    if (!value || value === 'Direct') return 'Direct';
    try { if (new URL(value).origin === location.origin) return 'Internal'; } catch { /* keep raw label */ }
    return value;
  }

  function drawTable(selector, rows, emptyText) {
    const holder = document.querySelector(selector);
    holder.innerHTML = rows.length ? rows.map(([name, count]) => `<div class="data-row"><span>${esc(name)}</span><b>${esc(count)}</b></div>`).join('') : `<div class="empty-state">${esc(emptyText)}</div>`;
  }

  function drawPageTable(pages) {
    const holder = document.querySelector('#page-table');
    holder.innerHTML = pages.length ? pages.map((row) => {
      const views = Number(row.views ?? row.count ?? 0);
      const unique = Number(row.unique || 0);
      return `<div class="data-row"><span>${esc(pageName(row.page))}</span><b>${views.toLocaleString()} <small>${unique.toLocaleString()} unique</small></b></div>`;
    }).join('') : '<div class="empty-state">No page views recorded yet.</div>';
  }

  function drawChart(points) {
    const svg = document.querySelector('#views-chart');
    const NS = 'http://www.w3.org/2000/svg';
    svg.replaceChildren();
    const views = points.map((item) => Number(item.views || 0));
    const uniques = points.map((item) => Number(item.unique || 0));
    const max = Math.max(1, ...views, ...uniques);
    const left = 14; const right = 710; const top = 14; const bottom = 180;

    for (let i = 0; i < 5; i++) {
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', left); line.setAttribute('x2', right);
      line.setAttribute('y1', top + (bottom - top) * i / 4);
      line.setAttribute('y2', top + (bottom - top) * i / 4);
      line.setAttribute('class', 'grid-line'); svg.append(line);
    }
    if (!views.length) return;

    const coordsFor = (series) => series.map((value, index) => {
      const x = left + (series.length === 1 ? 0 : (right - left) * index / (series.length - 1));
      const y = bottom - (bottom - top) * value / max;
      return [x, y];
    });
    const viewCoords = coordsFor(views);
    const uniqueCoords = coordsFor(uniques);

    const defs = document.createElementNS(NS, 'defs');
    defs.innerHTML = '<linearGradient id="viewsFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2b7fff" stop-opacity=".27"/><stop offset="1" stop-color="#2b7fff" stop-opacity="0"/></linearGradient>';
    svg.append(defs);

    const area = document.createElementNS(NS, 'path');
    area.setAttribute('class', 'area');
    area.setAttribute('d', `M${viewCoords[0][0]},${bottom} ${viewCoords.map((point) => `L${point[0]},${point[1]}`).join(' ')} L${viewCoords.at(-1)[0]},${bottom} Z`);
    svg.append(area);

    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('class', 'line');
    line.setAttribute('points', viewCoords.map((point) => point.join(',')).join(' '));
    svg.append(line);

    const uniqueLine = document.createElementNS(NS, 'polyline');
    uniqueLine.setAttribute('class', 'line unique');
    uniqueLine.setAttribute('points', uniqueCoords.map((point) => point.join(',')).join(' '));
    svg.append(uniqueLine);

    for (const point of viewCoords.filter((_, index) => index % 5 === 0 || index === viewCoords.length - 1)) {
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('cx', point[0]); circle.setAttribute('cy', point[1]); circle.setAttribute('r', '3.5');
      svg.append(circle);
    }
  }

  function drawHourly(points) {
    const holder = document.querySelector('#hourly-chart');
    const NS = 'http://www.w3.org/2000/svg';
    holder.replaceChildren();
    if (!points.length) { holder.innerHTML = '<div class="empty-state">No timing data yet.</div>'; return; }

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 720 180');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'hour-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Human page views by hour of day');

    const defs = document.createElementNS(NS, 'defs');
    defs.innerHTML = '<linearGradient id="hourFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#66a6ff"/><stop offset="1" stop-color="#2b7fff"/></linearGradient>';
    svg.append(defs);

    const max = Math.max(1, ...points.map((item) => Number(item.views || 0)));
    const left = 8; const right = 712; const top = 10; const bottom = 160;
    for (let i = 0; i < 4; i++) {
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', left); line.setAttribute('x2', right);
      line.setAttribute('y1', top + (bottom - top) * i / 3);
      line.setAttribute('y2', top + (bottom - top) * i / 3);
      line.setAttribute('class', 'grid-line');
      svg.append(line);
    }

    const slot = (right - left) / points.length;
    const width = slot * 0.62;
    points.forEach((item, index) => {
      const value = Number(item.views || 0);
      const height = value ? Math.max(4, (bottom - top) * value / max) : 0;
      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('x', left + slot * index + (slot - width) / 2);
      rect.setAttribute('y', bottom - height);
      rect.setAttribute('width', width);
      rect.setAttribute('height', height || 1);
      rect.setAttribute('rx', '3');
      rect.setAttribute('class', value ? 'hour-rect' : 'hour-rect is-empty');
      const title = document.createElementNS(NS, 'title');
      title.textContent = `${value} views at ${item.hour}:00 visitor time`;
      rect.append(title);
      svg.append(rect);
    });

    holder.append(svg);
  }

  function renderRecent(recent) {
    const holder = document.querySelector('#recent-views');
    document.querySelector('#activity-count').textContent = recent.length ? `${recent.length} most recent` : 'No views yet';
    holder.innerHTML = recent.length ? recent.map((view) => `
      <div class="activity-row${view.isBot ? ' is-bot' : ''}">
        <span class="activity-main"><b>${esc(pageName(view.page))}</b><small>${esc(view.country || 'Unknown')} · ${esc(view.device || 'unknown device')} · ${esc(view.browser || 'unknown browser')}</small></span>
        <span class="activity-source">${esc(sourceLabel(view.referrer))}</span>
        <span class="activity-time">${esc(formatViewTime(view))}${view.isBot ? '<b class="bot-badge">BOT</b>' : ''}</span>
      </div>`).join('') : '<div class="empty-state">New page views will appear here with their exact date and time.</div>';
  }

  function renderSubscribers() {
    const query = document.querySelector('#subscriber-search').value.trim().toLowerCase();
    const matching = subscribers.filter((item) => String(item.email).toLowerCase().includes(query));
    const holder = document.querySelector('#subscriber-table');
    holder.innerHTML = matching.length ? matching.map((item) => `<div class="data-row"><span>${esc(item.email)}</span><b>${esc(formatDate(item.subscribedAt))}</b></div>`).join('') : `<div class="empty-state">${query ? 'No email matches that search.' : 'No subscribers yet. New signups will appear here.'}</div>`;
  }

  const loginForm = document.querySelector('#login-form');
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault(); message.textContent = 'Signing in…'; message.classList.remove('error');
    const password = loginForm.elements.password.value;
    try {
      const response = await fetch('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Sign-in failed.');
      loginForm.reset(); await loadData();
    } catch (error) { message.textContent = error.message; message.classList.add('error'); }
  });
  document.querySelector('#refresh').addEventListener('click', loadData);
  document.querySelector('#subscriber-search').addEventListener('input', renderSubscribers);
  document.querySelector('#export-csv').addEventListener('click', () => {
    const lines = [['Email', 'Subscribed at'], ...subscribers.map((item) => [item.email, item.subscribedAt])];
    const csv = lines.map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `scanr-subscribers-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url);
  });
  signOut.addEventListener('click', async () => { await fetch('/api/admin/logout', { method: 'POST' }); dashboard.hidden = true; signOut.hidden = true; loginView.hidden = false; });
  loadData();
})();
