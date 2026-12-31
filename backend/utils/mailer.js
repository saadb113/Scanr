'use strict';

// SYS-05: outbound mail abstraction for verification / password-reset links.
//
// There is no mail provider configured in this repo yet (owner decision:
// provider + sending domain + SPF/DKIM). Until then:
//   - If MAIL_API_URL + MAIL_API_KEY + MAIL_FROM are set, POST JSON
//     { from, to, subject, text } with a Bearer key to that endpoint
//     (works with most transactional-mail HTTP APIs / a relay).
//   - In non-production, log the message (so local flows are testable).
//   - In production without configuration, FAIL CLOSED: report
//     { sent: false, reason: 'mail_not_configured' } — never pretend a
//     reset/verification email was delivered.

async function sendMail({ to, subject, text }, env = process.env, fetchFn = globalThis.fetch) {
    const from = String(env.MAIL_FROM || '').trim();
    const url = String(env.MAIL_API_URL || '').trim();
    const key = String(env.MAIL_API_KEY || '').trim();
    if (url && key && from) {
        try {
            const res = await fetchFn(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
                body: JSON.stringify({ from, to, subject, text }),
            });
            if (!res || !res.ok) return { sent: false, reason: `mail_provider_http_${res ? res.status : 'no_response'}` };
            return { sent: true };
        } catch (e) {
            return { sent: false, reason: `mail_provider_error:${e.message}` };
        }
    }
    if (env.NODE_ENV !== 'production') {
        console.log(`[mailer:dev] to=${to} subject="${subject}"\n${text}`);
        return { sent: true, dev: true };
    }
    console.error('[mailer] MAIL_API_URL/MAIL_API_KEY/MAIL_FROM not configured — email not sent.');
    return { sent: false, reason: 'mail_not_configured' };
}

function frontendBase(env = process.env) {
    return String(env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

module.exports = { sendMail, frontendBase };
