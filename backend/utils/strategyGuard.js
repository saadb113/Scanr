'use strict';

// BOT-11: control actions (pause/resume/stop) must target the strategy that is
// actually running for this user. Returns a result object; ok:false with
// conflict:true maps to HTTP 409 in the routes.
function guardRunningStrategy(bot, requestedStrategyId) {
    if (!bot || bot.status === 'stopped') {
        return { ok: false, code: 404, error: 'No bot is running' };
    }
    if (requestedStrategyId && String(bot.strategyId) !== String(requestedStrategyId)) {
        return {
            ok: false, conflict: true, code: 409, runningStrategyId: bot.strategyId,
            error: 'A different strategy is currently running for this account. Pause or stop the running strategy first.',
        };
    }
    return { ok: true };
}

module.exports = { guardRunningStrategy };
