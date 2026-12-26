'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const chat = require('../chat');

test('channel catalogue: the requested channels, in order, with groups', () => {
  assert.deepEqual(chat.CHANNELS.map((c) => c.name), [
    'Announcements', "What's New", 'Introductions', 'General', 'Feedback', 'Feature Requests',
  ]);
  assert.deepEqual(chat.CHANNELS.map((c) => c.id), [
    'announcements', 'whats-new', 'introductions', 'general', 'feedback', 'feature-requests',
  ]);
  assert.equal(chat.CHANNELS.some((c) => c.id === 'news' || c.id === 'economic-calendar'), false, 'News and Economic Calendar are not chat channels');
  assert.deepEqual(chat.GROUPS, ['Welcome', 'Community']);
  assert.equal(new Set(chat.CHANNELS.map((c) => c.id)).size, 6, 'channel ids are unique');
  for (const c of chat.CHANNELS) assert.ok(c.name && c.desc && c.icon && c.group, `missing meta on ${c.id}`);
  assert.equal(chat.SUPPORT.id, 'support');
  assert.equal(chat.SUPPORT.private, true);
  assert.equal(chat.SUPPORT.name, 'Private Support');
});

test('posting rights: community channels open to users, broadcast channels admin-only', () => {
  const adminOnly = chat.CHANNELS.filter((c) => c.postRoles && c.postRoles.includes('admin')).map((c) => c.id);
  assert.deepEqual(adminOnly, ['announcements', 'whats-new']);
  for (const c of chat.CHANNELS) {
    const adminCan = chat.canPostInChannel(c, true);
    const userCan = chat.canPostInChannel(c, false);
    assert.equal(adminCan, true, `admin can post in ${c.id}`);
    if (adminOnly.includes(c.id)) {
      assert.equal(userCan, false, `user cannot post in ${c.id}`);
      assert.ok(c.readOnlyNote, `read-only note for ${c.id}`);
    } else {
      assert.equal(userCan, true, `user can post in ${c.id}`);
    }
  }
  assert.equal(chat.canPostInChannel(null, true), false);
});

test('reaction catalogue: 8 real emoji reactions with unique keys', () => {
  assert.equal(chat.REACTIONS.length, 8);
  assert.equal(new Set(chat.REACTIONS.map((r) => r.key)).size, 8);
  for (const r of chat.REACTIONS) assert.ok(r.emoji && /\p{Extended_Pictographic}/u.test(r.emoji) && r.label, `bad reaction ${r.key}`);
  assert.deepEqual(chat.REACTIONS.map((r) => r.emoji), ['👍', '🔥', '❤️', '😂', '😮', '🎯', '🚀', '👏']);
  assert.equal(chat.REACTION_KEYS.has('like'), true);
  assert.equal(chat.REACTION_KEYS.has('poop'), false);
});

test('sanitizeTradeCard: validates and clamps shared terminal trade cards', () => {
  const card = chat.sanitizeTradeCard({
    status: 'closed', symbol: 'woousdt', displaySymbol: 'WOO/USDT', side: 'Sell', market: 'Binance Futures',
    currency: 'USDT', leverage: 500, entryPrice: 0.01297, exitPrice: 0.01647, pnl: 141.5, pnlPct: 'x',
    qty: 0.5, openedAt: '2026-12-10T10:00:00Z', closedAt: '2026-12-23T10:00:00Z', fees: -1, closeReason: 'TP',
  });
  assert.equal(card.status, 'closed');
  assert.equal(card.symbol, 'WOOUSDT');
  assert.equal(card.displaySymbol, 'WOO/USDT');
  assert.equal(card.side, 'SHORT');
  assert.equal(card.leverage, 125);
  assert.equal(card.pnl, 141.5);
  assert.equal(card.pnlPct, 0);
  assert.equal(card.fees, 0);
  assert.equal(card.openedAt, '2026-12-10T10:00:00.000Z');
  assert.equal(chat.sanitizeTradeCard({ status: 'open', symbol: 'BTCUSDT', side: 'LONG', entryPrice: 100, markPrice: 110, pnl: 10, pnlPct: 10 }).status, 'open');
  assert.equal(chat.sanitizeTradeCard({ status: 'closed', symbol: '<script>' }), null);
  assert.equal(chat.sanitizeTradeCard(null), null);
  const base = {
    _id: 'm9', channel: 'general', userId: 'u1', authorName: 'A', authorRole: 'user', kind: 'text', body: '', pnl: null,
    reactions: [], createdAt: new Date('2026-12-25T10:00:00Z'), deletedAt: null,
  };
  const authors = new Map([['u1', 'A']]);
  const formatted = chat.formatMessage({ ...base, kind: 'trade', body: '', trade: card }, { authors, viewerId: 'u1', viewerIsAdmin: false });
  assert.equal(formatted.kind, 'trade');
  assert.deepEqual(formatted.trade, card);
  const gone = chat.formatMessage({ ...base, kind: 'trade', trade: card, deletedAt: new Date() }, { authors, viewerId: 'u1', viewerIsAdmin: false });
  assert.equal(gone.trade, null);
});

test('cleanText: normalises line endings, strips control chars, trims', () => {
  assert.equal(chat.cleanText('  hello\r\nworld  '), 'hello\nworld');
  assert.equal(chat.cleanText('a\u0000b\u0007c\td'), 'abc\td');
  assert.equal(chat.cleanText(null), '');
  assert.equal(chat.cleanText('   '), '');
});

test('linkifyParts: extracts links, keeps trailing punctuation as text', () => {
  assert.deepEqual(chat.linkifyParts('Check https://scanr.me/pricing, and https://example.com/a?b=1.'), [
    { type: 'text', text: 'Check ' },
    { type: 'link', text: 'https://scanr.me/pricing' },
    { type: 'text', text: ',' },
    { type: 'text', text: ' and ' },
    { type: 'link', text: 'https://example.com/a?b=1' },
    { type: 'text', text: '.' },
  ]);
  assert.deepEqual(chat.linkifyParts('plain text'), [{ type: 'text', text: 'plain text' }]);
  assert.deepEqual(chat.linkifyParts(''), []);
});

test('summarizeReactions: counts per key, marks mine, orders by catalogue, ignores junk', () => {
  const out = chat.summarizeReactions([
    { key: 'fire', userId: 'u1' }, { key: 'like', userId: 'u1' }, { key: 'fire', userId: 'u2' }, { key: 'nope', userId: 'u1' },
  ], 'u1');
  assert.deepEqual(out, [
    { key: 'like', count: 1, mine: true },
    { key: 'fire', count: 2, mine: true },
  ]);
  const other = chat.summarizeReactions([{ key: 'fire', userId: 'u1' }], 'u9');
  assert.deepEqual(other, [{ key: 'fire', count: 1, mine: false }]);
  assert.deepEqual(chat.summarizeReactions(undefined, 'u1'), []);
});

test('publicAuthorName: first name + last initial', () => {
  assert.equal(chat.publicAuthorName({ firstName: 'Saad', lastName: 'Baig' }), 'Saad B.');
  assert.equal(chat.publicAuthorName({ firstName: 'saad', lastName: '' }), 'saad');
  assert.equal(chat.publicAuthorName(null), 'Scanr user');
});

test('formatMessage: hides deleted content, flags canDelete for author/admin, marks mine', () => {
  const base = {
    _id: 'm1', channel: 'general', userId: 'u1', authorName: 'Old name', authorRole: 'user', kind: 'text', body: 'hello', pnl: null,
    reactions: [{ key: 'like', userId: 'u2' }, { key: 'like', userId: 'u1' }], createdAt: new Date('2026-12-25T10:00:00Z'), deletedAt: null,
  };
  const authors = new Map([['u1', 'Bilal K.']]);
  const mine = chat.formatMessage(base, { authors, viewerId: 'u1', viewerIsAdmin: false });
  assert.equal(mine.authorName, 'Bilal K.');
  assert.equal(mine.mine, true);
  assert.equal(mine.canDelete, true);
  assert.deepEqual(mine.reactions, [{ key: 'like', count: 2, mine: true }]);

  const other = chat.formatMessage(base, { authors, viewerId: 'u3', viewerIsAdmin: false });
  assert.equal(other.mine, false);
  assert.equal(other.canDelete, false, 'other users cannot delete someone else\'s message');
  assert.equal(other.reactions[0].mine, false);

  const admin = chat.formatMessage(base, { authors, viewerId: 'adm', viewerIsAdmin: true });
  assert.equal(admin.canDelete, true, 'admins can delete any message');
  assert.equal(admin.mine, false);

  const deleted = chat.formatMessage({ ...base, body: '', deletedAt: new Date(), deletedBy: 'u2' }, { authors, viewerId: 'u1', viewerIsAdmin: false });
  assert.equal(deleted.body, '');
  assert.equal(deleted.pnl, null);
  assert.deepEqual(deleted.reactions, []);
  assert.equal(deleted.canDelete, false);
  assert.ok(deleted.deletedAt);

  const support = chat.formatMessage({ ...base, channel: 'support', supportUserId: 'u1' }, { authors, viewerId: 'adm', viewerIsAdmin: true });
  assert.equal(support.supportUserId, 'u1');
  assert.equal(support.channel, 'support');
  assert.deepEqual(chat.PNL_PERIODS['30d'], { days: 30, label: 'Last 30 days' });
});

test('formatMessage: carries thread parent, reply stats and images; hides images once deleted', () => {
  const doc = {
    _id: 'm2', channel: 'general', userId: 'u1', authorName: 'A', authorRole: 'user', kind: 'text', body: 'look',
    images: [{ id: 'abc123abc123abc123abc123', url: '/api/chat/media/abc123abc123abc123abc123', name: 'chart.png', width: 800, height: 600, size: 1234, mime: 'image/png' }],
    reactions: [], createdAt: new Date(), deletedAt: null, parentId: null,
  };
  const out = chat.formatMessage(doc, { authors: new Map(), viewerId: 'u2', viewerIsAdmin: false, stats: { count: 3, lastReplyAt: new Date('2026-12-25T11:00:00Z') } });
  assert.equal(out.parentId, null);
  assert.equal(out.replyCount, 3);
  assert.ok(out.lastReplyAt);
  assert.equal(out.images.length, 1);
  assert.equal(out.images[0].name, 'chart.png');
  assert.equal(out.images[0].url, '/api/chat/media/abc123abc123abc123abc123');

  const reply = chat.formatMessage({ ...doc, _id: 'm3', parentId: 'm2' }, { authors: new Map(), viewerId: 'u2', viewerIsAdmin: false });
  assert.equal(reply.parentId, 'm2');
  assert.equal(reply.replyCount, 0);
  assert.equal(reply.lastReplyAt, null);

  const deleted = chat.formatMessage({ ...doc, body: '', images: [], deletedAt: new Date() }, { authors: new Map(), viewerId: 'u2', viewerIsAdmin: false });
  assert.deepEqual(deleted.images, []);
});

test('detectImageType / decodeImageDataUrl: accepts real PNG, JPEG, WebP, GIF only', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(70, 1)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(70, 2)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(70, 3)]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(70, 4)]);
  assert.deepEqual(chat.detectImageType(png), { ext: 'png', mime: 'image/png' });
  assert.deepEqual(chat.detectImageType(jpg), { ext: 'jpg', mime: 'image/jpeg' });
  assert.deepEqual(chat.detectImageType(webp), { ext: 'webp', mime: 'image/webp' });
  assert.deepEqual(chat.detectImageType(gif), { ext: 'gif', mime: 'image/gif' });
  assert.equal(chat.detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);

  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
  const decoded = chat.decodeImageDataUrl(dataUrl);
  assert.equal(decoded.ext, 'png');
  assert.equal(decoded.buffer.length, png.length);
  assert.equal(chat.decodeImageDataUrl('data:text/html;base64,PGh0bWw+'), null);
  assert.equal(chat.decodeImageDataUrl(`data:image/png;base64,${Buffer.from('not an image at all, just text padding padding padding').toString('base64')}`), null);
  assert.equal(chat.decodeImageDataUrl(''), null);
});

test('resolvePendingImages: enforces ownership, limit and format of uploaded ids', () => {
  const id = 'a'.repeat(24);
  assert.deepEqual(chat.resolvePendingImages(undefined, 'u1'), { ok: true, images: [] });
  assert.equal(chat.resolvePendingImages('nope', 'u1').ok, false);
  assert.equal(chat.resolvePendingImages(Array(5).fill(id), 'u1').ok, false);
  const missing = chat.resolvePendingImages([id], 'u1');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /expired|attach/i);
});
