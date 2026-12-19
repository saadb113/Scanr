'use strict';

const { Settings } = require('./models');
const { isDiscordWebhookUrl } = require('./utils/security');

async function sendDiscordAlert(webhookUrl, embed) {
    if (!webhookUrl) return;
    // Only real Discord webhooks — never let this become a generic POST fetcher.
    if (!isDiscordWebhookUrl(webhookUrl)) return;
    try {
        await fetch(webhookUrl, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ embeds: [embed] }),
        });
    } catch (e) {
        console.error('Discord alert failed:', e.message);
    }
}

function orderSummaryEmbed(order) {
    const isLong = order.side === 'Buy' || order.side === 'long';
    return {
        title:  isLong ? '🟢 ORDER PLACED — LONG' : '🔴 ORDER PLACED — SHORT',
        color:  isLong ? 0x00e5a0 : 0xff4d6d,
        fields: [
            { name: 'Symbol',      value: order.symbol,                          inline: true },
            { name: 'Type',        value: order.orderType,                       inline: true },
            { name: 'Entry Price', value: order.price?.toString() || 'Market',   inline: true },
            { name: 'Quantity',    value: order.qty?.toString(),                 inline: true },
            { name: 'Stop Loss',   value: order.sl?.toString()  || 'Not set',    inline: true },
            { name: 'Take Profit', value: order.tp?.toString()  || 'Not set',    inline: true },
        ],
        footer:    { text: 'Scanr Trading' },
        timestamp: new Date().toISOString(),
    };
}

function positionClosedEmbed(trade) {
    const isWin = trade.pnl > 0;
    return {
        title:  isWin ? '✅ POSITION CLOSED — WIN' : '❌ POSITION CLOSED — LOSS',
        color:  isWin ? 0x00e5a0 : 0xff4d6d,
        fields: [
            { name: 'Symbol',    value: trade.symbol,                                              inline: true },
            { name: 'Direction', value: trade.side,                                                inline: true },
            { name: 'Entry',     value: trade.entryPrice?.toString(),                              inline: true },
            { name: 'Exit',      value: trade.exitPrice?.toString(),                               inline: true },
            { name: 'PnL',       value: `${isWin ? '+' : ''}${trade.pnl?.toFixed(4)} USDT`,       inline: true },
            { name: 'Closed by', value: trade.closeReason || 'Manual',                            inline: true },
        ],
        footer:    { text: 'Scanr Trading' },
        timestamp: new Date().toISOString(),
    };
}

function autopilotMilestoneEmbed(data) {
    return {
        title:  '<i class="fa-solid fa-robot" ></i> AUTOPILOT MILESTONE',
        color:  0xf59e0b,
        fields: [
            { name: 'Symbol',    value: data.symbol,                inline: true },
            { name: 'Milestone', value: data.milestone,             inline: true },
            { name: 'Action',    value: data.action,                inline: true },
            { name: 'New SL',    value: data.newSl?.toString() || '-', inline: true },
            { name: 'New TP',    value: data.newTp?.toString() || '-', inline: true },
        ],
        footer:    { text: 'Scanr Trading' },
        timestamp: new Date().toISOString(),
    };
}

function priceAlertEmbed(data) {
    return {
        title:  '💰 PRICE ALERT TRIGGERED',
        color:  0x63b3ed,
        fields: [
            { name: 'Symbol',        value: data.symbol,                inline: true },
            { name: 'Target Price',  value: data.targetPrice?.toString(), inline: true },
            { name: 'Current Price', value: data.currentPrice?.toString(), inline: true },
            {
                name:   'Alert Type',
                value:  data.direction === 'above' ? '📈 Price went above target' : '📉 Price went below target',
                inline: false,
            },
        ],
        footer:    { text: 'Scanr Trading' },
        timestamp: new Date().toISOString(),
    };
}

function newRegistrationEmbed(data) {
    return {
        title: '🆕 New User Registration',
        color: 0x22c55e,
        fields: [
            { name: 'Name', value: `${data.firstName || ''} ${data.lastName || ''}`.trim() || '—', inline: true },
            { name: 'Email', value: data.email || '—', inline: true },
            { name: 'Tier', value: (data.accountTier || 'free').toUpperCase(), inline: true },
            { name: 'User ID', value: data.userId || '—', inline: false },
        ],
        footer: { text: 'Scanr Admin Alerts' },
        timestamp: new Date().toISOString(),
    };
}

function newContactEmbed(data) {
    const msg = (data.message || '').trim();
    const shortened = msg.length > 900 ? msg.slice(0, 900) + '...' : msg;
    return {
        title: '📬 New Contact Form Submission',
        color: 0x3b82f6,
        fields: [
            { name: 'Name', value: data.name || '—', inline: true },
            { name: 'Email', value: data.email || '—', inline: true },
            { name: 'Phone', value: data.phone || '—', inline: true },
            { name: 'Message', value: shortened || '—', inline: false },
        ],
        footer: { text: 'Scanr Admin Alerts' },
        timestamp: new Date(data.createdAt || Date.now()).toISOString(),
    };
}

function newPaymentSubmissionEmbed(data) {
    return {
        title: '💳 New Payment Submitted',
        color: 0xf59e0b,
        fields: [
            { name: 'Buyer', value: data.buyerName || '—', inline: true },
            { name: 'Email', value: data.buyerEmail || '—', inline: true },
            { name: 'Phone', value: data.buyerPhone || '—', inline: true },
            { name: 'Plan', value: (data.planType || 'lifetime').toUpperCase(), inline: true },
            { name: 'Amount', value: `${data.amount ?? '—'} USDT`, inline: true },
            { name: 'Network', value: data.network || '—', inline: true },
            { name: 'TxID', value: data.txId || '—', inline: false },
            { name: 'Payment ID', value: data.paymentId || '—', inline: false },
            { name: 'Screenshot', value: data.screenshotPath || '—', inline: false },
        ],
        footer: { text: 'Scanr Admin Alerts' },
        timestamp: new Date(data.createdAt || Date.now()).toISOString(),
    };
}

function pktTime() {
    return new Date(Date.now() + 5 * 3600000).toISOString().replace('T', ' ').slice(0, 19) + ' PKT';
}

function stratBotStartEmbed(data) {
    return {
        title:  '<i class="fa-solid fa-robot" ></i> Strategy Bot Started',
        color:  0x3b82f6,
        fields: [
            { name: 'Strategy',  value: data.strategyName || 'Unknown',  inline: true },
            { name: 'Timeframe', value: data.timeframe || '—',           inline: true },
            { name: 'Coins',     value: String(data.coinCount || 0),     inline: true },
            { name: 'Time',      value: pktTime(),                       inline: false },
        ],
        footer:    { text: 'Scanr Strategy Bot' },
        timestamp: new Date().toISOString(),
    };
}

function stratBotTradeEmbed(data) {
    const isLong = data.direction === 'LONG';
    const rr = (data.sl != null && data.tp != null && data.entryPrice)
        ? Math.abs((data.tp - data.entryPrice) / (data.entryPrice - data.sl)).toFixed(2)
        : '—';
    return {
        title:  isLong ? '📈 Bot Trade Opened — LONG' : '📉 Bot Trade Opened — SHORT',
        color:  isLong ? 0x22c55e : 0xef4444,
        fields: [
            { name: 'Coin',          value: data.symbol || '—',                      inline: true },
            { name: 'Direction',     value: data.direction || '—',                   inline: true },
            { name: 'Entry Price',   value: String(data.entryPrice ?? '—'),          inline: true },
            { name: 'Stop Loss',     value: data.sl != null ? String(data.sl) : 'Not set', inline: true },
            { name: 'Take Profit',   value: data.tp != null ? String(data.tp) : 'Not set', inline: true },
            { name: 'RR',            value: String(rr),                              inline: true },
            { name: 'Position Size', value: String(data.qty ?? '—'),                 inline: true },
            { name: 'Strategy',      value: data.strategyName || '—',               inline: true },
            { name: 'Time',          value: pktTime(),                               inline: false },
        ],
        footer:    { text: 'Scanr Strategy Bot' },
        timestamp: new Date().toISOString(),
    };
}

function stratBotCloseEmbed(type, data) {
    const pnlStr    = data.pnl != null ? `${data.pnl >= 0 ? '+' : ''}${data.pnl.toFixed(4)} USDT` : '—';
    const pnlPctStr = data.pnlPct != null ? ` (${data.pnlPct >= 0 ? '+' : ''}${data.pnlPct.toFixed(2)}%)` : '';
    const meta = {
        tp_hit:       { title: '✅ Bot Trade — Take Profit Hit', color: 0x22c55e },
        sl_hit:       { title: '❌ Bot Trade — Stop Loss Hit',   color: 0xef4444 },
        manual_close: { title: '🔒 Bot Trade — Manually Closed', color: 0xf97316 },
    }[type] || { title: 'Bot Trade Closed', color: 0x6b7280 };
    return {
        title:  meta.title,
        color:  meta.color,
        fields: [
            { name: 'Coin',      value: data.symbol || '—',                    inline: true },
            { name: 'Direction', value: data.direction || '—',                 inline: true },
            { name: 'Entry',     value: String(data.entryPrice ?? '—'),        inline: true },
            { name: 'Exit',      value: String(data.exitPrice ?? '—'),         inline: true },
            { name: 'PnL',       value: pnlStr + pnlPctStr,                   inline: true },
            { name: 'Strategy',  value: data.strategyName || '—',             inline: true },
            { name: 'Time',      value: pktTime(),                             inline: false },
        ],
        footer:    { text: 'Scanr Strategy Bot' },
        timestamp: new Date().toISOString(),
    };
}

async function sendStrategyBotAlert(webhookUrl, type, data) {
    if (!webhookUrl) return;
    let embed;
    if (type === 'bot_start')   embed = stratBotStartEmbed(data);
    else if (type === 'trade_placed') embed = stratBotTradeEmbed(data);
    else if (['tp_hit', 'sl_hit', 'manual_close'].includes(type)) embed = stratBotCloseEmbed(type, data);
    else return;
    await sendDiscordAlert(webhookUrl, embed);
}

module.exports = {
    sendDiscordAlert,
    orderSummaryEmbed,
    positionClosedEmbed,
    autopilotMilestoneEmbed,
    priceAlertEmbed,
    newRegistrationEmbed,
    newContactEmbed,
    newPaymentSubmissionEmbed,
    sendStrategyBotAlert,
};
