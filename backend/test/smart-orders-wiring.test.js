'use strict';

// Wiring checks for the Smart Orders module: every authenticated user (normal
// user or admin) reaches the same trade-only API, the engine is started, and
// closed Smart Orders are wired into the journal and notifications.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('smart-order routes are mounted after auth and expose the full control surface', () => {
  const server = read('server.js');
  const authAt = server.indexOf("app.use('/api/', requireActiveAuth)");
  const mountAt = server.indexOf("app.use('/api/smart-orders', smartOrderRoutes)");
  assert.ok(authAt > 0 && mountAt > authAt, 'Smart Orders must sit behind the authenticated /api middleware');
  assert.match(server, /smartOrders\.startEngine\(5000\)/);

  const routes = read('smartOrder_routes.js');
  for (const route of [
    "router.get('/capabilities'", "router.post('/preview'", "router.get('/',",
    "router.post('/',", "router.get('/:id'", "router.patch('/:id'",
    "router.post('/:id/activate'", "router.post('/:id/pause'", "router.post('/:id/resume'",
    "router.post('/:id/cancel'", "router.post('/:id/close'", "router.post('/:id/reconcile'",
    "router.delete('/:id'",
  ]) {
    assert.ok(routes.includes(route), `missing route ${route}`);
  }
  // No admin/pro-only restriction: both a normal user and an admin can trade.
  assert.equal(/requireAdmin|requireProAccess/.test(routes), false, 'Smart Orders must be available to every active account');
  // No withdrawal / transfer endpoint: trade-only permissions.
  assert.equal(/withdraw|transfer|payout/i.test(routes), false);
});

test('critical actions are idempotent and the service uses optimistic concurrency', () => {
  const routes = read('smartOrder_routes.js');
  const service = read('smartOrders.js');
  assert.match(routes, /Idempotency-Key/);
  assert.match(service, /actionReceipts/);
  assert.match(service, /version: Number\(doc\.version\) \|\| 0/);
  assert.match(service, /withOrderLock/);
  assert.match(service, /clientOrderId/);
});

test('Smart Orders are wired to notifications, paper wallet settlement and the journal', () => {
  const service = read('smartOrders.js');
  for (const evt of [
    'created', 'order_started', 'timeout_exit', 'entry_filled', 'protection_placed', 'protection_rejected',
    'break_even_activated', 'trailing_stop_activated', 'trailing_stop_updated',
    'trailing_tp_activated', 'trailing_tp_triggered', 'tp_filled', 'tp_partially_filled',
    'sl_triggered', 'sl_filled', 'order_closed', 'order_cancelled', 'order_expired',
    'order_failed', 'reconciliation_mismatch',
  ]) {
    assert.ok(service.includes(`${evt}:`), `notification mapping missing ${evt}`);
  }
  assert.match(service, /ensureJournalTrade/);
  assert.match(service, /source: 'smart_order'/);
  assert.match(service, /setup: 'Smart Order'/);
  assert.match(service, /'smart order'/);
  assert.match(service, /DemoAccount\.updateOne/);
  assert.match(service, /journalTradeId/);

  const models = read('models.js');
  assert.match(models, /enum: \['manual', 'terminal', 'bot', 'smart_order'\]/);
  assert.match(models, /smartOrderId: \{ type: String, default: '' \}/);
  assert.match(models, /const SmartOrderSchema/);
  assert.match(models, /smart_order_client_id_unique/);

  const journalRoutes = read('journal_routes.js');
  assert.match(journalRoutes, /new Set\(\['manual', 'terminal', 'bot', 'smart_order'\]\)/);
});

test('Smart Orders live inside the Terminal order form, not on a separate page', () => {
  const app = read('../frontend/src/App.jsx');
  assert.equal(app.includes('pages/SmartOrders'), false, 'no separate Smart Orders page');
  assert.equal(app.includes('path="/smart-orders"'), false, 'no separate Smart Orders route');
  const layout = read('../frontend/src/components/Layout.jsx');
  assert.equal(layout.includes("to: '/smart-orders'"), false, 'no separate Smart Orders nav entry');

  const terminal = read('../frontend/src/pages/Terminal.jsx');
  assert.match(terminal, /TerminalSmartOrdersPanel/);
  assert.match(terminal, /mode="working"/);
  assert.match(terminal, /mode="history"/);
  assert.match(terminal, /enableSmartOrders/);
  assert.match(terminal, /onSmartOrderCreated=\{focusSmartOrder\}/);
  assert.equal(terminal.includes("activeTab === 'smartorders'"), false, 'no standalone Smart Orders dock tab');
  assert.equal(terminal.includes("openTab('smartorders')"), false, 'new orders open under Open Orders, not a separate tab');

  const orderForm = read('../frontend/src/components/trading/OrderForm.jsx');
  assert.match(orderForm, /AltradyOrderTicket/);
  assert.match(orderForm, /enableSmartOrders/);
  assert.equal(orderForm.includes('TerminalSmartOrderForm'), false, 'no separate Smart Order order-type tab');
  const forexForm = read('../frontend/src/components/trading/ForexOrderForm.jsx');
  assert.match(forexForm, /AltradyOrderTicket/);
  assert.equal(forexForm.includes('TerminalSmartOrderForm'), false, 'no separate Smart Order order-type tab');

  const ticket = read('../frontend/src/components/trading/AltradyOrderTicket.jsx');
  assert.match(ticket, /\['limit', 'market', 'ladder'\]/);
  assert.match(ticket, /Presets/);
  assert.match(ticket, /Take profit/);
  assert.match(ticket, /Trailing stop/);
  assert.match(ticket, /Stop loss/);
  assert.match(ticket, /OCO/);
  assert.match(ticket, /Stop loss timeout/);
  assert.match(ticket, /Start at/);
  assert.match(ticket, /Expire at/);
  assert.match(ticket, /Time in force/);
  assert.match(ticket, /Expected PnL/);
  assert.match(ticket, /Potential loss/);

  const journal = read('../frontend/src/pages/Journal.jsx');
  assert.match(journal, /SOURCE_LABEL\.smart_order = 'Auto - Smart Order'/);
  assert.match(journal, /<option value="smart_order">Auto - Smart Order<\/option>/);
  const analytics = read('../frontend/src/utils/journalAnalytics.js');
  assert.match(analytics, /\['manual', 'terminal', 'bot', 'smart_order'\]/);

  const service = read('smartOrders.js');
  assert.match(service, /\/terminal\?smartOrder=/);
  assert.equal(service.includes('/smart-orders?id='), false, 'notification links target the Terminal, not the removed page');
});
