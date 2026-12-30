'use strict';

const { Settings } = require('./models');
const tgBot = require('./telegramBot');

function tgApiBase() {
    return String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
}

async function sendTelegramMessage(botToken, chatId, text) {
    if (!chatId || !text) return { ok: false, error: 'Missing chat or text' };
    // Fallback to the global bot token (Admin Settings / .env) when the caller
    // has none: per-user settings only store the chat id.
    let token = String(botToken || '').trim();
    if (!token) token = tgBot.getBotToken() || '';
    if (!token) {
        console.warn('[Telegram] No bot token configured - message not sent');
        return { ok: false, error: 'No bot token configured' };
    }
    try {
        const url = `${tgApiBase()}/bot${token}/sendMessage`;
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                parse_mode: 'HTML',
                disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(15000),
        });
        let data = null;
        try { data = await resp.json(); } catch (_) { /* non-JSON body */ }
        if (!resp.ok || (data && data.ok === false)) {
            const desc = data?.description || `HTTP ${resp.status}`;
            console.error('[Telegram] sendMessage failed:', desc);
            return { ok: false, error: desc };
        }
        return { ok: true, result: data?.result };
    } catch (e) {
        console.error('Telegram alert failed:', e.message);
        return { ok: false, error: e.message };
    }
}

function esc(v) {
    return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function orderSummaryText(order) {
    const isLong = order.side === 'Buy' || order.side === 'long';
    const title = isLong ? '<b>ORDER PLACED — LONG</b>' : '<b>ORDER PLACED — SHORT</b>';
    return `${title}
<b>Symbol:</b> ${esc(order.symbol)}
<b>Type:</b> ${esc(order.orderType)}
<b>Entry Price:</b> ${esc(order.price?.toString() || 'Market')}
<b>Quantity:</b> ${esc(order.qty?.toString())}
<b>Stop Loss:</b> ${esc(order.sl?.toString() || 'Not set')}
<b>Take Profit:</b> ${esc(order.tp?.toString() || 'Not set')}

<i>Scanr Trading</i>`;
}

function positionClosedText(trade) {
    const isWin = trade.pnl > 0;
    const title = isWin ? '<b>POSITION CLOSED — WIN</b>' : '<b>POSITION CLOSED — LOSS</b>';
    return `${title}
<b>Symbol:</b> ${esc(trade.symbol)}
<b>Direction:</b> ${esc(trade.side)}
<b>Entry:</b> ${esc(trade.entryPrice?.toString())}
<b>Exit:</b> ${esc(trade.exitPrice?.toString())}
<b>PnL:</b> ${isWin ? '+' : ''}${esc(trade.pnl?.toFixed(4))} USDT
<b>Closed by:</b> ${esc(trade.closeReason || 'Manual')}

<i>Scanr Trading</i>`;
}

function autopilotMilestoneText(data) {
    return `<b>AUTOPILOT MILESTONE</b>
<b>Symbol:</b> ${esc(data.symbol)}
<b>Milestone:</b> ${esc(data.milestone)}
<b>Action:</b> ${esc(data.action)}
<b>New SL:</b> ${esc(data.newSl?.toString() || '-')}
<b>New TP:</b> ${esc(data.newTp?.toString() || '-')}

<i>Scanr Trading</i>`;
}

function priceAlertText(data) {
    return `<b>PRICE ALERT TRIGGERED</b>
<b>Symbol:</b> ${esc(data.symbol)}
<b>Target Price:</b> ${esc(data.targetPrice?.toString())}
<b>Current Price:</b> ${esc(data.currentPrice?.toString())}
<b>Alert Type:</b> ${data.direction === 'above' ? 'Price went above target' : 'Price went below target'}

<i>Scanr Trading</i>`;
}

function pktTime() {
    return new Date(Date.now() + 5 * 3600000).toISOString().replace('T', ' ').slice(0, 19) + ' PKT';
}

function stratBotStartText(data) {
    return `<b>Strategy Bot Started</b>
<b>Strategy:</b> ${esc(data.strategyName || 'Unknown')}
<b>Timeframe:</b> ${esc(data.timeframe || '-')}
<b>Coins:</b> ${esc(String(data.coinCount || 0))}
<b>Time:</b> ${pktTime()}

<i>Scanr Strategy Bot</i>`;
}

function stratBotTradeText(data) {
    const isLong = data.direction === 'LONG';
    const title = isLong ? '<b>Bot Trade Opened — LONG</b>' : '<b>Bot Trade Opened — SHORT</b>';
    const rr = (data.sl != null && data.tp != null && data.entryPrice)
        ? Math.abs((data.tp - data.entryPrice) / (data.entryPrice - data.sl)).toFixed(2)
        : '-';
    return `${title}
<b>Coin:</b> ${esc(data.symbol || '-')}
<b>Direction:</b> ${esc(data.direction || '-')}
<b>Entry Price:</b> ${esc(String(data.entryPrice ?? '-'))}
<b>Stop Loss:</b> ${esc(data.sl != null ? String(data.sl) : 'Not set')}
<b>Take Profit:</b> ${esc(data.tp != null ? String(data.tp) : 'Not set')}
<b>RR:</b> ${esc(String(rr))}
<b>Position Size:</b> ${esc(String(data.qty ?? '-'))}
<b>Strategy:</b> ${esc(data.strategyName || '-')}
<b>Time:</b> ${pktTime()}

<i>Scanr Strategy Bot</i>`;
}

function stratBotCloseText(type, data) {
    const pnlStr = data.pnl != null ? `${data.pnl >= 0 ? '+' : ''}${data.pnl.toFixed(4)} USDT` : '-';
    const pnlPctStr = data.pnlPct != null ? ` (${data.pnlPct >= 0 ? '+' : ''}${data.pnlPct.toFixed(2)}%)` : '';
    const meta = {
        tp_hit:       { title: '<b>Bot Trade — Take Profit Hit</b>' },
        sl_hit:       { title: '<b>Bot Trade — Stop Loss Hit</b>' },
        manual_close: { title: '<b>Bot Trade — Manually Closed</b>' },
    }[type] || { title: '<b>Bot Trade Closed</b>' };

    return `${meta.title}
<b>Coin:</b> ${esc(data.symbol || '-')}
<b>Direction:</b> ${esc(data.direction || '-')}
<b>Entry:</b> ${esc(String(data.entryPrice ?? '-'))}
<b>Exit:</b> ${esc(String(data.exitPrice ?? '-'))}
<b>PnL:</b> ${esc(pnlStr)}${esc(pnlPctStr)}
<b>Strategy:</b> ${esc(data.strategyName || '-')}
<b>Time:</b> ${pktTime()}

<i>Scanr Strategy Bot</i>`;
}

async function sendStrategyBotAlert(botToken, chatId, type, data) {
    botToken = botToken || tgBot.getBotToken();
    if (!botToken || !chatId) return { ok: false, error: 'Telegram is not linked' };
    let text;
    if (type === 'bot_start') text = stratBotStartText(data);
    else if (type === 'trade_placed') text = stratBotTradeText(data);
    else if (['tp_hit', 'sl_hit', 'manual_close'].includes(type)) text = stratBotCloseText(type, data);
    else return { ok: false, error: 'Unknown alert type' };
    return sendTelegramMessage(botToken, chatId, text);
}

function agentStartText(data) {
    const coins = Array.isArray(data.coins) ? data.coins.join(', ') : (data.coins || '50+ coins');
    return `<b>AI Agent Started</b>
<b>Mode:</b> ${esc(data.mode || 'Live')}
<b>Timeframe:</b> ${esc(data.timeframe || '5m')}
<b>Min Score:</b> ${esc(String(data.minScore ?? 75))}
<b>Max Trades / Day:</b> ${esc(String(data.maxTrades ?? 3))}
<b>Coins Scanning:</b> ${esc(coins)}
<b>Time (PKT):</b> ${pktTime()}

<i>Scanr AI Agent</i>`;
}

function agentTradePlacedText(data) {
    const isLong = (data.direction || '').toLowerCase() === 'long';
    const title = isLong ? '<b>AI Agent Trade Opened — LONG</b>' : '<b>AI Agent Trade Opened — SHORT</b>';
    const rr = (data.sl != null && data.tp != null && data.entry)
        ? Math.abs((data.tp - data.entry) / (data.entry - data.sl)).toFixed(2)
        : '-';
    const reasoning = data.reasoning
        ? (data.reasoning.length > 100 ? data.reasoning.slice(0, 100) + '...' : data.reasoning)
        : '-';

    return `${title}
<b>Coin:</b> ${esc(data.symbol || '-')}
<b>Direction:</b> ${isLong ? 'LONG' : 'SHORT'}
<b>Confidence Score:</b> ${esc(String(data.score ?? '-'))}
<b>Entry Price:</b> ${esc(String(data.entry ?? '-'))}
<b>Stop Loss:</b> ${esc(String(data.sl ?? '-'))}
<b>Take Profit:</b> ${esc(String(data.tp ?? '-'))}
<b>RR:</b> ${esc(String(rr))}
<b>Position Size:</b> ${esc(String(data.qty ?? '-'))}
<b>AI Reasoning:</b> ${esc(reasoning)}
<b>Time (PKT):</b> ${pktTime()}

<i>Scanr AI Agent</i>`;
}

function agentTradeClosedText(type, data) {
    const pnlStr = data.pnl != null ? `${data.pnl >= 0 ? '+' : ''}${parseFloat(data.pnl).toFixed(4)} USDT` : '-';
    const pnlPctStr = data.pnlPercent != null ? ` (${data.pnlPercent >= 0 ? '+' : ''}${parseFloat(data.pnlPercent).toFixed(2)}%)` : '';
    const meta = type === 'tp_hit'
        ? { title: '<b>AI Agent — Take Profit Hit</b>' }
        : { title: '<b>AI Agent — Stop Loss Hit</b>' };

    return `${meta.title}
<b>Coin:</b> ${esc(data.symbol || '-')}
<b>Direction:</b> ${esc((data.direction || '').toUpperCase() || '-')}
<b>Confidence Score:</b> ${esc(String(data.aiScore ?? '-'))}
<b>Entry:</b> ${esc(String(data.entryPrice ?? '-'))}
<b>Exit:</b> ${esc(String(data.closePrice ?? '-'))}
<b>PnL:</b> ${esc(pnlStr)}${esc(pnlPctStr)}
<b>Time (PKT):</b> ${pktTime()}

<i>Scanr AI Agent</i>`;
}

async function sendAgentAlert(userId, type, data) {
    try {
        const settingsDoc = await Settings.findOne({ userId }).lean();
        // SYS-18: single admin-global bot token; never read a legacy per-user token.
        const botToken = tgBot.getBotToken();
        const chatId = settingsDoc?.telegram?.chatId;
        if (!chatId) return { ok: false, error: 'Telegram is not linked' };
        if (settingsDoc?.telegram?.alerts?.aiAgentAlerts === false) return { ok: false, error: 'AI agent alerts are turned off' };

        let text;
        if (type === 'agent_start') text = agentStartText(data);
        else if (type === 'trade_placed') text = agentTradePlacedText(data);
        else if (type === 'tp_hit' || type === 'sl_hit') text = agentTradeClosedText(type, data);
        else return { ok: false, error: 'Unknown alert type' };

        return await sendTelegramMessage(botToken, chatId, text);
    } catch (e) {
        console.error('[AgentAlert] Telegram send failed:', e.message);
        return { ok: false, error: e.message };
    }
}

module.exports = {
    sendTelegramMessage,
    orderSummaryText,
    positionClosedText,
    autopilotMilestoneText,
    priceAlertText,
    sendStrategyBotAlert,
    sendAgentAlert
};
