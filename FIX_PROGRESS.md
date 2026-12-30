# Scanr bug-audit progress ledger

Source: Scanr-AI-agent-fix-prompt.md (555 tasks). Branch: fix/bug-audit-2026-12. Code commits: 7cbd2a8, 6a9f1f9, 457a374, 7d2aa96, 3f3a3b3, 8bf7d3a, 25f83b4, b196140, 981bc3a, 4e92d79, 2ae9a4e, 5e11307, 03a6ec2, 95d586d, d5e5784, fcf8fa7, 9d854b2, cbbf222, 78af5bd, ff6dd93, 3419567, f98a96a, 954d9ac, 3882010, 90b50b0, 8d2d3fc, 2256fd3, 115161b, 3da5070, 96bacc5, ce23328, 2dee9d5, bdc460d, da3be66, f914194.
Status values: DONE | ALREADY-FIXED | NOT-REPRODUCED | BLOCKED | WONTFIX-PROPOSED.
This pass fixed Phase-1 shared live-money safety items only; every other task is BLOCKED pending the next pass (NOT claimed as tested or fixed).

Counts: 555 tasks — 82 DONE, 473 BLOCKED (incl. partial fixes noted inline).
BOT-01 | BLOCKED | - | partial: enum fixed (DASH-03); pending-before-fill BotTrade still not implemented. | Forex/demo-forex strategy trades execute, then BotTrade creation fails enum validation
BOT-02 | BLOCKED | - | partial: broker clientOrderId support + DCA engine + classic/spot grid engines wired with persisted intents and timeout reconciliation (commits 7d2aa96, 3f3a3b3). Strategy bot (strategyBot.js) still does not pass client IDs / persist intents. | No order idempotency; order + record non-atomic (all engines)
BOT-03 | BLOCKED | - | partial: botBroker Binance stop is now sized reduce-only (no closePosition); strategyBot.js lines 1811/2291/2308 still symbol-scoped. | Whole-symbol close/protection endangers unrelated positions
BOT-04 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js + server boot | Retired Bybit Autopilot & AI day agent: boot no longer resumes them and stale running flags are cleared. | Half-removed Autopilot and Day Agent still boot-resume and can trade live Bybit
BOT-05 | DONE | commit 7cbd2a8 | retired by BOT-04 | Day agent cannot run; no AI parameters can reach an order. | Day Agent executes unvalidated AI trade parameters live at 10x
BOT-06 | DONE | commit 25f83b4 | backend/test/security-cascade.test.js | deleteUserCascade stops strategy/DCA/grid/legacy trading and cancels resting DCA/grid orders FIRST; any stop/cancel failure aborts deletion before any record is touched. Then purges every user-owned collection (all models with userId), support-thread replies, revokes session token, deletes User last, removes referenced journal/chat files and writes an audit entry. | Admin user deletion does not stop bots or cascade
BOT-07 | DONE | commit ce23328 | backend/test/strategy-alert-branches.test.js + scan-cycle.test.js | Alert-only entries now create a simulated BotTrade (conditionsMet.alertOnly=true). Alert-only exits close it through closeStrategyPosition with status=closed, exitPrice, closedAt, PnL and closeSource='alert_only' — atomic open->closed update (modifiedCount check), one exit alert, no exchange order. checkClosedTrades and _reconcileOpenTradesNow skip alert-only trades so exchange reconciliation can never fabricate their close. closeTradeManually closes an alert-only record from the last price without needing an execution store. Tests cover entry->exit->closed record, one exit alert, skip filters, and manual close. | 
BOT-08 | DONE | commit ce23328 | backend/test/strategy-alert-branches.test.js | Alert-only entries are recorded as simulated BotTrades keyed by conditionsMet.signalCandleTime; the open record blocks the symbol on later scans and a prior-signal lookup blocks a second alert on the same closed candle. If recording fails the alert is skipped rather than spammed. Test: condition true for 10 consecutive scans produces exactly one entry alert and one record. | 
BOT-09 | DONE | commit ce23328 | backend/test/strategy-alert-branches.test.js | Every entry (live and alert-only) stores conditionsMet.signalCandleTime (last closed candle behind the branch). Before entering, findPriorSignalTrade checks for any BotTrade of this strategy+symbol on that same candle (any status) and skips with a log line. Test: entry -> close -> same candle still true => no re-entry; next closed candle => entry allowed again. | 
BOT-10 | DONE | commit ce23328 | backend/test/strategy-alert-branches.test.js + strategy-rules.test.js | findMatchingIfBranch now takes an actionFilter and keeps walking past a matched branch that has no accepted action (without letting ELSE run after a matched condition). findExitAction passes an EXIT_POSITION-only filter so an entry branch above an exit branch can no longer starve the exit. Tests: entry-first + exit-second both true with an open trade => exit closes it; non-actionable branch above an actionable one => later branch fires; ELSE semantics preserved. | 
BOT-11 | DONE | commit 3da5070 | backend/test/strategy-lifecycle-controls.test.js | pauseBot/resumeBot/stopBot now take the requested strategy ID and check it against the strategy that is actually running for that account (utils/strategyGuard). Routes pass :id and return 409 with runningStrategyId instead of acting on the wrong bot; stop also verifies the strategy belongs to the user and only deactivates the strategy that was stopped. Tests cover guard mismatch/matching and pause/resume/stop routes returning 409 and passing the target ID. | Pause/resume/stop routes don't verify target ID matches running bot
BOT-12 | DONE | commit 3da5070 | backend/test/strategy-lifecycle-controls.test.js | The start guard is now a Map(userId→strategyId): a concurrent start returns an explicit {ok:false,inProgress:true,code:409,startingStrategyId,error} instead of a fake ok:true; the activate route returns that 409 conflict so deploy success only comes from the requested strategy actually starting. Tests cover route 409 and the engine guard shape. | Concurrent start silently returns success
BOT-13 | DONE | commit 2dee9d5 | backend/test/strategy-boot-resume.test.js | One active strategy per account, enforced in three places: pickActiveStrategyPerUser chooses deterministically at boot (most recently updated wins, tie-break higher _id); resumeActiveBots deactivates and logs every stale duplicate isActive row before resuming only the winner (resumeActiveBots accepts injectable start/pause for tests); startBot clears isActive on all other strategies of the user BEFORE activating the target. Tests cover the pure picker, boot resume with a duplicate (one start, duplicate deactivated + warned), and the real startBot write order. | 
BOT-14 | DONE | commit 3da5070 | backend/test/strategy-lifecycle-controls.test.js | DELETE /api/strategy/:id refuses (409) while any BotTrade is open for the strategy; otherwise it archives the strategy (archived/archivedAt, inactive) and no longer deletes BotTrades or BotLogs, preserving history/audit. Archived strategies are excluded from list/summary/report/update/activate/control lookups. Tests cover open-trade 409 with no mutation and archive path retaining history (deleteMany would throw). | Deleting inactive strategy deletes BotTrades/logs even with open position
BOT-15 | DONE | commit da3be66 | backend/test/strategy-running-edit.test.js | PUT /api/strategy/:id now refuses (409, nothing written) an account/venue change while any BotTrade is open for the strategy, and refuses removing a symbol that has an open position (adding/keeping symbols is allowed). Ordinary edits on a running strategy stay allowed: they are written in one atomic findOneAndUpdate with $inc configVersion (new Strategy.configVersion field, default 0) and a BotLog entry records the version, changed fields and that it applies on next scan. Tests cover 409 account switch with open position, 409 symbol removal, allowed switch when flat, and atomic version bump + log. Deeper strategy-block semantic validation remains tracked under BOT-26/STRAT-04. | 
BOT-16 | DONE | commit 3da5070 | backend/test/strategy-lifecycle-controls.test.js | Manual close now fails closed with a clear error when no execution store is connected, leaving the trade open instead of fabricating an exit. An explicit markOnly:true request is supported: it closes the Scanr record with closeSource:'marked_only', markedClosedOnly:true and a warning that the position may still be open, PnL 0, and logs a warning; the route forwards markOnly. Tests cover route forwarding and engine fail-closed/mark-only source contract. | Manual close without execution store fabricates closure
BOT-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Reconciliation is symbol-only; PnL excludes fees/funding
BOT-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No required stop loss; invalid protection can leave naked position
BOT-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Leverage set before entry mutates existing position; no per-symbol lock or bracket check
BOT-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawdown/max-trade guards have blind spots
BOT-21 | DONE | commit 7cbd2a8 | retired by BOT-04 | Autopilot cannot resume; stale state cleared. | Autopilot resume resets milestones and trusts stale stored position
BOT-22 | DONE | commit 7cbd2a8 | retired by BOT-04 | Autopilot milestone code unreachable. | Autopilot milestone consumed before success
BOT-23 | DONE | commit 7cbd2a8 | retired by BOT-04 | Day-agent demo monitor unreachable. | Day Agent demo trade can stick "in trade" forever
BOT-24 | DONE | commit 7cbd2a8 | retired by BOT-04 | Day-agent force-close unreachable. | Day Agent force-close assumes success; imports unrelated closed-PnL record
BOT-25 | DONE | commit 7cbd2a8 | retired by BOT-04 | Day-agent entry path unreachable. | Day Agent order-fill/DB-create gap orphans position
BOT-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Strategy save validation is shallow
BOT-27 | DONE | commit bdc460d | backend/test/strategy-account-validation.test.js | strategy_routes normalizers now fail closed: normalizeTradingAccount/normalizeExchangeAccount throw for unknown venues, cross-venue picks, removed testnet/demo ids, OANDA practice and malformed ids instead of returning '' (which used to fall back to legacy routing). POST /api/strategy and PUT /api/strategy/:id return 400 with the reason and never call create/update. Empty still means no explicit account; valid ids canonicalise (binance/binance:live -> binance:mainnet, oanda -> oanda:live, demo -> demo:paper). Tests cover 7 invalid and 7 valid create payloads plus invalid/valid updates. | 
BOT-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Filters/exits evaluated in branch timeframe, not documented timeframe
BOT-29 | DONE | commit f914194 | backend/test/oanda-fill-protection-time-exit.test.js | Time exit no longer uses wall-clock time since entry. countClosedBarsSince(candles5m, openedAtMs, tfMs) counts closed candles on the strategy timeframe whose close time (open time + tf) is after openedAt — a mid-bar entry counts its entry bar once it closes. runScanCycle compares barsHeld against timeExitBars. Tests: pure counter cases (mid-bar entry, bar open, 0 bars, invalid inputs) and a real scan-cycle test where 2 closed bars with N=3 do NOT exit while 3 do. | 
BOT-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | ATR period collision across blocks
BOT-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Balance-fetch fallbacks invent sizing
BOT-32 | DONE | commit f914194 | backend/test/oanda-fill-protection-time-exit.test.js | placeOandaOrder now sends the MARKET order with NO attached stopLossOnFill/takeProfitOnFill (those were computed from the stale signal price). After the fill it recomputes forexMath.resolveForexProtection at the actual fill price (SL/TP distances from fill = configured %/ATR/PnL), validates SL/TP sides, and applies them trade-scoped with new oanda.setTradeProtection (PUT /trades/{id}/orders) which formats to instrument precision and surfaces OANDA reject transactions. Missing fill price, wrong-side protection or a protection failure closes the just-opened trade by id (oanda.closeTrade) and throws — no naked position. Tests: fill-anchored distances vs stale signal stop, no pre-fill SL/TP on the order request, fail-closed close on rejection and missing price, and setTradeProtection request/format/rejection. | 
BOT-33 | DONE | commit 96bacc5 | backend/test/bot-hardening-batch.test.js | Daily/max drawdown save semantics: backend create and update reject negative or non-finite limits with 400 ("must be 0 (off) or a positive number"), while explicit 0 stays 0 (guard off) and 50 stays 50. Frontend Strategy builder loads an explicit 0 as "0" (no || 50), sends blank as default 50, rejects negatives before saving, and preserves numeric values exactly. Tests cover create/update 0/50/negative and frontend round-trip contract. | Daily drawdown 0/off becomes 50 on save; negative limit disables guard
BOT-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | One bot per user, in-process timers, no distributed lock; log caps fire-and-forget
BOT-35 | DONE | commit 7cbd2a8 | retired by BOT-04 | Autopilot code unreachable. | Autopilot miscellaneous defects
BOT-36 | DONE | commit 7cbd2a8 | retired by BOT-04 | Day-agent code unreachable. | Day Agent miscellaneous defects
BOT-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TradingView webhook defects
BOT-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal bot mirroring misses old trades and starves
BOT-39 | DONE | commit 96bacc5 | backend/test/bot-hardening-batch.test.js | Removed the dead Bybit-only executeSignal direct-execution function, its trade fallback branch/response and now-unused direct-execution imports from tradingViewWebhook.js; handlers reject mode 'trade' on config save and alert intake, and any unexpected mode returns 400 Unsupported webhook mode. Tests assert no executeSignal/order-helper path remains and trade mode is still rejected. | Dead direct-execution `executeSignal` remains
BOT-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AgentTrade `closedAt` is String with no default; resume query fragile
BOT-41 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | OANDA bot orders send positionFill REDUCE_ONLY when reduceOnly; normal entries stay DEFAULT; truthful reduceOnly flag on stop. | OANDA bot orders ignore reduceOnly; TP/stop can open a new position
BOT-42 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | OANDA instrument lookup handles the raw array: XAU tick 0.01, fractional tradeUnitsPrecision step, minimumTradeSize enforced. | OANDA instrument lookup always returns null
BOT-43 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | Units round DOWN to tradeUnitsPrecision and reject zero/below-minimum sizes; 1.56 XAU → 1.5 not 2. | OANDA unit rounding contradicts its own filters
BOT-44 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | Per-wallet async mutex around every paperwork broker read/mutate call; 25 concurrent orders all applied with no lost update. | Demo wallets have no locking; concurrent bots/polls lose updates and double-spend
BOT-45 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | Demo leverage reduce-only checks side vs position and caps qty; wrong side / flat rejected. | Demo leverage reduce-only market order can increase the position
BOT-46 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | Demo spot order state flips before wallet save; fill/cancel race credits exactly once; order persisted before funds move. | Demo spot fill/cancel race double-credits; wallet saved before order record
BOT-47 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js + dca-grid.test.js | normalizeAccount is a strict allow-list; unknown/omitted/cross-venue accounts are rejected. | Account coercion defaults to live
BOT-48 | BLOCKED | - | partial: DCA deploy payload now always carries explicit account; wizard account list/filter and live confirmation UI not finished. | Wizard lets user pick cross-venue account; silently becomes alert-only
BOT-49 | BLOCKED | - | partial: wizard DCA default now prefers Scanr Demo; full explicit account picker not built. | DCA account choice is implicit live-first, no demo picker
BOT-50 | DONE | commits 954d9ac, 3882010 | backend/test/dca-trigger.test.js | evaluateIndicatorConditions now takes tradeDir (default bullish) and the DCA engine passes short→bearish / long→bullish, so TREND_ALIGN and other direction-sensitive trigger blocks evaluate for the bot's direction (tested both ways on synthetic up/down trends). TRADINGVIEW_SIGNAL trigger blocks are rejected at save/edit with a clear message ("TradingView signal blocks cannot trigger a DCA bot. Use an indicator condition instead.") and legacy bots carrying one are refused at start/deploy. Unknown SMC_* types are rejected (known set only) instead of evaluating false forever. | Short DCA indicator triggers evaluate as bullish; TradingView blocks can never match
BOT-51 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance hedge-mode handling can silently degrade; positions netted
BOT-52 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal mirroring collisions and staleness (DCA/grid)
BOT-53 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | normalizeSide and OANDA placeOrder throw on unknown side/type instead of coercing to buy/market. | Unsafe side/venue/order-type coercion in new code
BOT-54 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance fill reporting fallbacks invent fills; commission asset ignored
BOT-55 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Rounding/filter gaps; signed() treats success code as error
BOT-56 | DONE | commit 6a9f1f9 | backend/test/bug-audit-phase1.test.js | OANDA fill lookup scans full transaction history through every page; unknown outcome throws non-missing error; cancel of completed order typed; getOpenOrders mapping still partial. | OANDA order-state gaps
BOT-57 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo simulation integrity (botBroker paper brokers)
BOT-58 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Models validation is thin for DCA/Grid/bot schemas
BOT-59 | BLOCKED | - | partial: generic 500 + ungated kill switches done; Pro-licensing product model decision still needed. | requireProAccess gate is nominal; raw errors returned
BOT-60 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bots Hub hides other-mode bots, swallows failures, mislabels accounts
BOT-61 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Wizard validation/deploy gaps; dead grid wizard code defaults live
BOT-62 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bots routing/detail fragility; dead/duplicate deploy UI
BOT-63 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Single-process boot/mount; register slug attribution bypasses click proof
BOT-64 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bot infra cleanups: missing closeMarket, cache-defeating broker recreation, BotPerformance stale selection, hub tag keys
BOT-65 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js source-checked | Hedge-mode STOP_MARKET now sends positionSide + quantity WITHOUT reduceOnly; one-way sends sized reduceOnly (no closePosition). Live testnet verification still advised. | Binance hedge-mode STOP_MARKET with reduceOnly + positionSide rejected/ignored
BOT-66 | DONE | commit 96bacc5 | backend/test/bot-hardening-batch.test.js | New utils/binanceResult.isBinanceErrorPayload treats a payload code as an error only when it is missing a numeric 200 (code 200 / '200' = success; negative codes remain errors with code+message). All shared signed-result checks (botBroker futures+spot, journal_sync, server, strategyBot) use the helper instead of "code !== undefined"; Binance credential test accepts code 200 as authenticated. Tests cover code 200, string 200, negative codes and source wiring. | Binance signed() treats `{code:200}` success as error
BOT-67 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA 5dp prices for XAU/XAG/JPY rejected, leaving positions unprotected
BOT-68 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance getOpenOrders may not surface botBroker algo stops
BOT-69 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo wallet document growth slows every poll
STRAT-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Warmup/sentinel indicator values trigger real conditions
STRAT-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | NEAR_SUPPORT/NEAR_RESISTANCE anchor on current candle
STRAT-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine export materially diverges and may not compile
STRAT-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No meaningful strategy save validation in builder
STRAT-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Saving a strategy erases crypto exchangeAccount and drops risk settings
STRAT-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Legacy migration destroys risk configuration
STRAT-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | EMA_CROSS / PRICE_EMA are state, not crossover events
STRAT-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | MACD/RSI_CROSS parameter and sentinel issues
STRAT-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | DONCHIAN / VOLUME_SPIKE / ATR block defects
STRAT-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | ADX/DMI/SUPERTREND/ICHIMOKU/VWAP/OBV/PSAR snapshot defects
STRAT-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | CANDLE_PATTERN / HIGHER_HIGH / LOWER_LOW semantics
STRAT-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TREND_1H/4H/MTF/ALIGN defects
STRAT-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TRADING_HOURS / DAY_OF_WEEK defects
STRAT-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | ENTER_POSITION defects
STRAT-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | CUSTOM indicator blocks silently never fire / stale references
STRAT-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SMC strategy path inherits shared detector defects
STRAT-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TREND_MTF `1D`/`1W` invalid Binance intervals → permanently neutral
STRAT-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI Copilot block vocabulary drift: 37/51 blocks, BB mult missing, branch rules differ
STRAT-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Backend-only legacy aliases and permanently-false blocks
STRAT-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No single source of truth for block definitions
SYS-01 | BLOCKED | - | partial: utils/secretBox.js encrypts at rest + masks on read. Covered now: Settings.discord.webhookUrl, Settings.ai.kimi/glm/claude keys, Settings.appPin + appPassword masking, KimiSettings.apiKey, AiProvider.apiKey (encrypted on create/update, blank/masked keeps, cleared with clearKey/null, decrypted in authHeaders), AppSettings.telegramBotToken; masked in /api/settings, /api/discord/config, /api/kimi-settings, /api/ai/settings, /api/ai/providers, /api/admin/settings, /api/telegram/config; consumers decrypt (aiAnalysis, aiProviders, Discord notifiers, telegram poller). Tests: security-secrets.test.js, security-auth.test.js. STILL PENDING: License.licenseKey/User.licenseKey hashing + migration, affiliate tokens (SYS-33), legacy per-user telegram tokens in calendar route partial; rotate secrets previously returned raw. | Plaintext secrets at rest and returned raw by settings APIs
SYS-02 | DONE | commit b196140 | backend/test/security-secrets.test.js | Telegram linking now requires a signed, expiring, single-use token (compact 60-char URL-safe: 24-char HMAC, user id never sent in clear). POST /api/telegram/link-token mints it (TelegramLinkToken collection, TTL + atomic consume); old /start user_<id> ignored; replays/expired/forged tokens ignored; per-chat attempt rate limit; relink notifies the previous chat; TelegramModal requests the token link instead of building user_<id>. | Telegram linking by unsigned `/start user_<userId>`
SYS-03 | DONE (current tree) | commit 25f83b4 | backend/test/security-cascade.test.js | /uploads now requires signed-in user AND owner/thread authorization: journal screenshots owner-only, public chat images signed-in, support-thread images owner/admin only, deleted-message images denied, payments admin-only; path traversal rejected. Payment screenshots untracked from git (git ls-files backend/uploads = 0; local files kept on disk). NOTE: old commits still contain those blobs — history rewrite/force-push needs owner approval. | `/uploads` authenticated but not owner-authorized; payment screenshots in repo
SYS-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend proxies API/payment/share/affiliate to hard-coded plain-HTTP backend IP
SYS-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No email verification, password reset, or MFA; password change without current password
SYS-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Licensing vestigial while pricing page sells access
SYS-07 | DONE | commit 981bc3a | backend/test/security-auth.test.js | utils/authGuard.js: sessionTokenProblem is fail-closed for non-admins (missing session token OR missing activeSessionToken → 401 reauth_required; mismatch → session_replaced; admin bypass explicit only for admins). Wired into requireAuth, requireActiveAuth and /api/auth/session-check (legacy tokenless sessions must re-login). /api/auth/me now returns publicUserDto allow-list only — no password/hash, activeSessionToken, licenseKey, IPs, fingerprints, loginHistory, blockedAttempts or referral internals; profile fields still merged from Settings + activeMode. | Single-session bypass; `/api/auth/me` returns full user document
SYS-08 | DONE | commit 4e92d79 | backend/test/security-ssrf-csrf.test.js | utils/csrfGuard.js + server middleware: every state-changing /api call must carry an allow-listed/same-host Origin or Referer; missing Origin/Referer is rejected 403 unless the client sends X-Requested-With (non-simple header, CORS-preflighted). Local dev origins allowed only outside production; only token-authenticated /api/webhook/tradingview/* exempt. NOTE: session cookie SameSite policy (None in production for cross-origin Vercel) still deferred until backend is same-origin/TLS (SYS-04). | CSRF check passes with no Origin/Referer; cookie SameSite=None
SYS-09 | BLOCKED | - | partial: utils/credentials.js rewritten as versioned key ring — v2 AES-256-GCM ciphertext with keyId, CREDENTIALS_KEY_RING (newest first) for rotation, SESSION_SECRET only as legacy v1 decrypt candidate, production boot refuses without dedicated CREDENTIALS_KEY (assertCredentialsKey called at boot), needsReencrypt/reencrypt helpers + scripts/migrate-credentials.js one-off migration, plaintext rejected via CREDENTIALS_STRICT=1 or CREDENTIALS_PLAINTEXT_CUTOFF. Tests: security-credentials-keyring.test.js. GAP: AAD binding is implemented and tested in the API (encrypt(value, aad)/decrypt(value, aad)) but existing store call sites do not yet pass per-user/venue/field AAD; migration script not executed against a live DB. DEPLOY NOTE: set dedicated CREDENTIALS_KEY in production before deploying (SESSION_SECRET alone now refuses to boot). | Credential encryption key derived from session secret; legacy plaintext accepted
SYS-10 | DONE | commit 4e92d79 | backend/test/security-ssrf-csrf.test.js | utils/safeFetch.js: manual redirects (max 5) with resolveOutboundTarget re-validated on EVERY hop, connection PINNED to the validated DNS addresses (custom lookup — closes DNS rebinding), blocks private/loopback/metadata/CGNAT/link-local on every hop, 20s default timeout + 2MB response cap. Wired into aiProviders requestJson (chat/models/test) and Kimi settings test; validateOutboundUrl now also honours allowLocalhost for 127.0.0.1/::1 in dev. | SSRF guard gaps: redirects and DNS rebinding
SYS-11 | DONE | commit 9d854b2 | backend/test/route-contract.test.js (+ frontend lint/build) | Removed dead frontend call sites: deleted never-imported AgentTab (/api/agent/settings, /api/agent/test-email), removed OrderForm's dead /api/autopilot/start + Auto Mode toggle, deleted dead useAutopilot hook + AutopilotPanel and removed the Autopilot tab/props from Terminal. New route-contract test scans every frontend /api call literal and asserts a real backend route (server routes + mounted routers; only external Binance-host paths allow-listed); ~178 call sites / ~300 routes match. Legacy /api/dashboard/{summary,futures-positions,spot-assets,orders} routes remain real (stub/legacy fallback only; Binance/OANDA use real endpoints). | Missing backend routes called by frontend; stub endpoints
SYS-12 | DONE | commit 5e11307 | backend/test/security-admin-dtos.test.js | utils/adminDtos.js: parsePaging default 50 / max 200 with regex-escaped server-side search; /api/admin/users, /licenses, /contacts return {items,total,page,limit,hasMore}; users/contacts/licenses mapped to allow-list DTOs (no password, activeSessionToken, deviceFingerprint, loginHistory, blockedAttempts, referral internals; user list masks license key + last IP; license DTO drops ipHistory/transferHistory/raw fingerprint; detail popup redacts session token + license key and writes an admin audit entry). Revenue grouped per currency (byCurrency/revenueByCurrency/monthlyByCurrency); legacy revenue/monthly are USD-only so $ totals are never mixed. Frontend AdminUsers/Contacts/Licenses read envelope + masked fields; lint + build pass. | Admin endpoints unpaginated full-collection dumps; revenue currency mixing; token exposure
SYS-13 | DONE | commit 2ae9a4e | backend/test/security-credentials-keyring.test.js (source contract) | /api/onboarding and /api/onboarding/tour now use requireActiveAuth (suspended/expired users blocked, session token enforced); onboarding returns publicUserDto instead of raw User doc; demo account creation is create-if-absent (demoBroker.createOrReset default reset:false; explicit reset only via /api/demo/account {reset:true}). Note: reset/create-if-absent logic already existed in demo_broker.js; this closes the suspended-user + DTO gaps. | Onboarding demo choice resets demo account; suspended users can onboard
SYS-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chat defects: no moderation, in-memory limits, unverified PnL cards, retained images, media authorization
SYS-15 | DONE | commit 3419567 | backend/test/security-broadcast.test.js | POST /api/admin/notifications/announcements keeps the confirmation gate (no confirm:true → 409 needsConfirmation + recipient count, nothing sent) and now applies a per-admin rate limit (5 confirmed broadcasts / 10 min; 429 + Retry-After) that only counts confirmed sends — previews never consume quota. Every confirmed send awaits an AppSettings admin_audit_announcement_* entry (actor, recipients, title, timestamp; never the body) before responding and reports auditLogged honestly if the audit write fails (error logged). Tests invoke the real Express route handlers and cover preview/no-quota, 5 sends + audit contents, 6th → 429, separate admin quota, preview after exhaustion, and audit-failure reporting. Scheduled/undo window not implemented (no delayed send queue). | Notifications: broadcast without safeguards; link validation unknown
SYS-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Referrals: inflatable clicks, alt-account farming, no payout, no audit
SYS-17 | BLOCKED | - | partial: last-good sanity guards added — macroSync aborts before bulkWrite/deleteMany when feed returns <50% of stored events (or 0); newsSync throws before any delete when 0 feeds/items usable and only prunes/cleans legacy rows on a healthy sync (>=5 items); unlockSync skips per-protocol prune when fresh payload is <50% of existing stale rows. Tests: security-sync-links.test.js (source contracts). STILL PENDING: shared/leader lock for in-process schedulers across instances, admin sync rate limit + audit, alert-checker indexed queries, keyword-sentiment labelling. | Calendar/news/unlocks sync defects
SYS-18 | DONE | commit cbbf222 | backend/test/security-notifier.test.js (+ frontend lint/build) | New OrderReceipt model (TTL 1h, per user+orderId) written by Binance futures/spot order route, Demo order route and OANDA order route after the venue accepts the order. /api/discord/notify/order now accepts ONLY { orderId }, loads the receipt for req.appUserId (404 when missing/expired/other user) and builds Discord/Telegram order summaries from the receipt — client-supplied symbol/qty/price/SL/TP are ignored; OrderForm posts only orderId. /api/discord/test rate-limited per user+webhook (5/min). Per-user telegram.botToken ignored on /api/settings save and no longer read anywhere: order/price/strategy/TradingView/calendar alerts use the single admin-global tgBot.getBotToken(); calendar + notifier + webhook updated. | Discord/Telegram notifier defects
SYS-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Auth/session lifecycle defects
SYS-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Raw error messages; in-memory limits/caches/jobs everywhere
SYS-21 | DONE | commit d5e5784 | backend/test/frontend-client-contract.test.js (+ frontend lint/build) | api/client.js: 20s hard timeout with AbortController + external signal support, distinct TIMEOUT/ABORTED/NETWORK errors, GET dedupe keyed by auth generation + API_BASE, resetApiCache() on login/register/logout, global 401 event (excluding login/register/session-check). AuthContext: 401/403 signs out; transient 5xx/network session-check errors retry 3x with backoff and keep the signed-in user (never drop on a transient failure); listens for scanr:unauthorized so ProtectedRoute redirects to /login?next=…; resets API cache on auth changes. | Frontend shell: api client and AuthContext defects
SYS-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Deployment drift and undocumented kill switches
SYS-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Coming-soon Vercel/Neon backend defects
SYS-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Coming-soon legacy backend and split subscriber stores
SYS-25 | DONE | commit 8d2d3fc | backend/test/pricing-settings.test.js | New utils/pricingSettings shared by admin save and public pricing endpoint. POST /api/admin/settings now validates the effective offer against currently stored values before saving: original must be a finite number > 0; a non-blank discounted price must be > 0 and strictly lower than the original (clear 400 messages otherwise); blank discounted = no discount; discount label must be plain text (no HTML/control chars), whitespace-collapsed, max 60 chars. GET /api/settings/pricing uses resolvePricing which never exposes an invalid legacy discount and sanitizes legacy labels. Admin Settings page already previews the offer. Tests cover valid/no-discount/patch cases, rejected combos, label rules, legacy invalid rows and route wiring. | Pricing endpoint validation
SYS-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Contact form: no admin notification, weak spam defence, unpaginated admin list
SYS-27 | BLOCKED | - | partial: dead Autopilot handlers after the 410 Gone routes and the retired Autopilot/Agent terminal UI are deleted (commit 9d854b2); route contract test guards against dead calls returning. STILL PENDING: docs/FEATURE_GUIDE.md refresh, prototype/3D assets in frontend/public (~33MB) relocation, stale design references grep/removal. | Stale references, dead handlers, prototype assets in production
SYS-28 | DONE | commits 2256fd3, 115161b | backend/test/security-admin-seed.test.js | Env-seeded admin bootstrap now validates ADMIN_EMAIL and enforces a strong ADMIN_PASSWORD via utils/passwordPolicy (>=12 chars, lower + upper + digit + symbol, not common/predictable, not containing the email local part); weak/missing values refuse seeding with a clear [admin-seed] error and credentials/email are no longer logged. Seeded admins are created with mustChangePassword=true; login returns the flag and both requireAuth and requireActiveAuth block every other route (403 Password change required) except change-password/logout/me/session-check until rotated. New POST /api/auth/change-password verifies the current password, enforces the policy, rejects reuse and clears the flag (passwordChangedAt set). Login screen intercepts mustChangePassword and shows a forced new-password form before continuing. Log asks operator to remove ADMIN_EMAIL/ADMIN_PASSWORD after seeding. Tests cover seed refusal, rotation helper with real bcrypt hashing, server wiring and Login UI contract. Frontend lint + build pass. NOTE: applies to newly seeded admins; existing admin accounts are not force-flagged retrospectively. | Admin seeding accepts weak env password, no forced rotation
SYS-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chat media ID access across support threads
SYS-30 | DONE | commit 03a6ec2 | backend/test/security-sync-links.test.js | notifications.sanitizeLink now accepts only internal paths: rejects javascript:/data:/http(s):, protocol-relative //, backslashes (browser /evil.com → //evil.com trick), control chars and caps length at 400; announcement route rejects any non-empty invalid link with 400. | Notification/announcement link open-redirect/XSS
SYS-31 | DONE | commit 95d586d | backend/test/terminal-protection-input.test.js | blank vs explicit-clear vs invalid semantics unified across Binance terminal, OANDA terminal and Scanr Demo; frontend modal uses "Leave blank to keep current" consistently and routes demo to the demo endpoint. | Blank SL/TP deletes the other protection leg (regression, unchanged)
SYS-32 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | OANDA instrument sync preserves contract size (XAU 100, XAG 5000, FX 100000) instead of overwriting with 100000. | OANDA contractSize overwrite breaks metals lot sizing (regression, unchanged)
SYS-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Affiliate token plaintext; payout details handling unverified
SYS-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo no-liquidation extended to new demo leverage broker (regression)
DCA-01 | DONE | commit 6a9f1f9 | backend/test/dca-partial-fills.test.js | Quantity ledger (closedQty/partialExits/realizedGross) records partial TP/SL/manual fills; remainder stays active & re-protected; completion only when nothing remains; full-ledger PnL. | Partial TP/SL/manual-close fill completes the deal and orphans the remainder
DCA-02 | DONE | commit 6a9f1f9 | backend/test/dca-partial-fills.test.js | Two-phase poll collects safety/TP/SL outcomes first, applies fills in exchange timestamp order, re-arms one TP/SL pair for remainder; safety+TP and safety+SL hand-calculated tests. | Safety + TP/SL filling in the same poll interval corrupts the deal
DCA-03 | DONE | commits 7d2aa96, 90b50b0 | backend/test/cross-engine-conflict.test.js, backend/test/dca-idempotency.test.js | Position-scoped protection: SL/manual close are sized reduce-only quantities for the deal (7d2aa96). Cross-engine conflict now enforced at the engine level: a DCA bot cannot be created/started/edited onto an account+symbol with an active (running/paused/error) grid bot (spot or classic), and grid start/deploy (spot via spotGrid.assertNoConflict, classic via new gridBot.assertNoConflict) refuses an active DCA bot or another grid on the same account+symbol; grid checks now include error-state bots that may still hold live orders, and classic grids were previously unchecked. Tests cover DCA↔grid refusal both directions, grid↔grid refusal, self-exclusion, and status/account filters. NOTE: manual trades placed outside Scanr on the same account are not visible to the engine; protection is sized to the bot-owned quantity. | Protection is symbol-scoped, not position-scoped — other bots/manual trades interfere
DCA-04 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | OANDA exits REDUCE_ONLY (see BOT-41); demo reduce-only side validation (see BOT-45). Trade-attached TP/SL not used; REDUCE_ONLY guards opening/flipping. | OANDA exits are not reduce-only and can open/flip a position
DCA-05 | DONE | commit 6a9f1f9 | backend/test/bug-audit-phase1.test.js + dca-partial-fills.test.js | Ledger bookkeeping fix: already fixed by commit 6a9f1f9 (tagged [DCA-05] in that commit, BOT-56). oanda.findOrderOutcome now scans full transaction history by default through every page (no 30-minute window), returns a typed outcome (filled/cancelled/unknown), and the OANDA broker adapter in botBroker.getOrder throws a non-missing outcome-unknown error instead of a vanished order, so DCA/Grid engines re-check next poll instead of re-placing. No 30-minute window remains in dcaBot/gridBot/spotGrid/botBroker/oanda; verified by source grep and the existing BOT-56 tests. | 
DCA-06 | DONE | commit 7d2aa96 | DONE (placement idempotency) — commit 7d2aa96 | backend/test/dca-idempotency.test.js | Deal persisted as 'opening' with deterministic base client ID before the market order; timeout/crash recovers/adopts the fill and activates exactly once. Safety/TP/SL intents persisted with deterministic client IDs; timeouts retry same ID and adopt existing order. NOTE: cancelQuiet verification/retry (DCA-28) still separate. | No order idempotency; ambiguous timeouts duplicate orders and deals
DCA-07 | DONE | commit 7cbd2a8 | dca_routes PUT | 409 if an active deal exists and any field other than name is edited; edit takes the engine per-bot lock; name-only allowed. | Stopped bot with active deal can be edited into a different symbol/venue/direction/config
DCA-08 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js source contract | pause/stop/close-deal/delete no longer require Pro; create/resume/edit stay gated. | Licence expiry locks user out of stopping/closing their own live bot
DCA-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Only one safety order rests at a time; gaps through multiple levels are not averaged as previewed
DCA-10 | DONE | commit f98a96a | backend/test/dca-pending-signal.test.js | New DcaBot.pendingSignal stores an indicator false→true edge that fires while the bot cannot open: during cooldown, while a deal is active/opening, or when openDeal fails (persisted before the attempt so failure/ambiguity keeps it). Expiry = end of the signal candle bucket + 1 minute grace (utils/dcaTrigger.pendingSignalExpiry); expired signals are cleared and never fire late. When free, the queued signal is honoured only if re-evaluated conditions are still true (false discards it; indicator error keeps it without opening blind). The signal is consumed only after a deal actually opens/creates its opening record; retries need no new edge. Tests cover edge during cooldown opening when cooldown ends, edge during active deal opening after deal close, failed-open retry without new edge, expired signal not firing, and condition-turned-false discard. | Indicator-trigger edge consumed by cooldown, open deal, or failed open — entry missed indefinitely
DCA-11 | DONE | commits 954d9ac, 3882010 | backend/test/dca-trigger.test.js | TREND_ALIGN/bias filters receive the bot's direction via tradeDir (short→bearish). Trigger params validated at config time (period/length 1-5000, multipliers 0-100, pct/threshold 0-1000, finite values). Custom indicator definitions are frozen in a per-bot entryIndicatorSnapshot at create/edit (and lazily pinned at start for older bots), and evaluateEntryTrigger evaluates against that snapshot so later edits/deletes cannot alter a live bot's trigger; a missing indicator is rejected clearly at save and at start. Unsupported/unusable blocks rejected with specific messages. | `TREND_ALIGN` always evaluates bullish; trigger params unvalidated; custom indicators mutable after deploy
DCA-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Safety level below exchange minimum blocks entire remaining ladder forever
DCA-13 | BLOCKED | - | partial: create/edit rejects ladders/configs with zero/negative safety/TP/SL prices (dca-grid.test.js); engine persistent-error path for mid-deal invalid prices still open. | Extreme-but-accepted config produces negative/zero prices and silently unprotected deal
DCA-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Live venues have no ladder affordability preflight; leverage errors swallowed
DCA-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TP/SL percentages are gross; small TP can close at net loss; funding/financing invisible
DCA-16 | DONE | commit 6a9f1f9 | backend/test/dca-partial-fills.test.js | Cumulative partial safety fills recorded incrementally with fees; average/TP/SL update immediately; terminal partial remainder explicitly abandoned or level completes. | Partial safety fill loses remainder and misstates average
DCA-17 | BLOCKED | - | backend/test/dca-partial-fills.test.js | partial: manual close places reduce-only market exit BEFORE cancelling protection, failure keeps TP/SL intact, partial fills re-protected (dca-partial-fills.test.js); external/liquidation close reconciliation with venue PnL still not implemented. | Manual close failure leaves deal unprotected; vanished position recorded as cancelled with no PnL/cooldown
DCA-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Conflict and duplicate-deal races; in-process locks only; stale whole-document writes
DCA-19 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js + dca-grid.test.js | Venue/account/direction strict; silent live→demo fallback removed; live not connected returns a clear 400. | Silent live→demo fallback and silent account/venue/direction coercion
DCA-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Rounding can move TP/SL/safety across market or average
DCA-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo wallet shared, symbol-keyed, unlocked read-modify-write; no liquidation
DCA-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Poll loop sequential with no per-bot timeout; one slow bot stalls all DCA bots
DCA-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Trigger bucketing vs candle cache evaluates previous candle and caches it as current
DCA-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal mirroring insert-only, window-limited, mislabels after bot deletion
DCA-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend quick-deploy modal Binance-centric; can deploy different bot than previewed
DCA-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Cooldown semantics inconsistent; `nextDealAt` decorative
DCA-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance hedge-mode handling inferred and fragile
DCA-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No notifications and weak observability for money events
DCA-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Symbol validation does not check tradability
DCA-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Start path leaves running bot with no deal and no retry distinction; failed create deletes bot/logs
DCA-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Ladder anchor documentation vs implementation
DCA-32 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `safetyOrdersFilled` derived from array length
DCA-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TP/SL re-arm cancels then replaces non-atomically; SL failure downgraded to warning
DCA-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Self-heal fights deliberate manual protection removal
DCA-35 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `exitPriceFallback` dead/confused logic
DCA-36 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Deal/bot counters stale read-modify-write; replayed close double-counts fees
DCA-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Preview ignores minimums, rounding, fees, funding, spread, slippage, liquidation, margin
DCA-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA sizing off mid price; demo forex prices Yahoo-derived
DCA-39 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance price basis inconsistent across UI, engine, and fill
DCA-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Trigger evaluation fetches unnecessary candles; rate-limit vector
DCA-41 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `entryConditions` Mixed storage; client summaries authoritative; duplicate IDs accepted
DCA-42 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Logs/list endpoints unbounded; detail history silently truncated
DCA-43 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | UI action state global; confirm dialogs capture stale snapshots
DCA-44 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Detail stats computed from truncated 200-deal fetch
DCA-45 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo fills optimistic; orders array truncation deletes resting order records
DCA-46 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `POLL_MS` can be 1s with no jitter/backoff — self-inflicted rate limits
DCA-47 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Schema vs UI vs preview defaults disagree
DCA-48 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `maxActiveDeals` field advertised but hard-coded to 1
DCA-49 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Name/symbol edits do not update deal history labels; journal uses current bot name
DCA-50 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance sibling TP may remain after SL triggers and fill against later position
DCA-51 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA stop trigger condition may fire earlier/later than configured SL%
DCA-52 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Scientific-notation step/tick mis-rounding for very small-priced symbols
GRID-01 | DONE | commit 7cbd2a8 | backend/gridBot.js + spotGrid.js | start only from stopped with atomic stopped→starting claim; failed start resets to stopped; existing ladder/aggregates untouched on repeat start. | Starting an already-running/paused classic grid orphans its ladder
GRID-02 | DONE | commit ff6dd93 | backend/test/grid-start-rollback.test.js | Classic + spot grid init now treat ANY rejected placement as a failed start (no more half-built ladders). On failure both engines cancel every order recorded on their levels; spot additionally sells back the initial base purchase. If rollback is proven complete the levels are removed and the bot returns to stopped with lastError; if any cancel fails the bot is kept in 'error' state with the live order IDs and level/order records (routes no longer delete error-state bots) so Stop can retry cleanup. Tests cover spot complete rollback (orders cancelled + base sold back), spot rollback failure (error state + IDs retained + levels kept), and classic both paths. | Create/start failure cleanup deletes records, not live orders
GRID-03 | DONE | commit 3f3a3b3 | backend/test/grid-idempotency.test.js | Classic & spot grid persist a deterministic clientId (bot/level/side/generation) BEFORE placing; poll adopts by client ID or retries the same ID; placement helper adopts existing order on timeout. Whole-grid market closes rely on reduceOnly. | No order idempotency anywhere; crash/timeout windows duplicate orders
GRID-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Cancel failures are swallowed and state cleared anyway
GRID-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Whole-grid TP/SL/auto-close evaluated before fills
GRID-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Occupied exit target leaves a lot with no exit indefinitely
GRID-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Partial fills strand remainders and dust (classic)
GRID-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Fill accounting is not idempotent or transactional
GRID-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Close-all-lots assumes full execution and erases residuals
GRID-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Trailing proceeds after failed inventory close; adverse lots retained
GRID-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Tick rounding can collapse levels; validation misses key filters
GRID-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No live margin/balance preflight; partial ladders start "running" and never heal
GRID-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Multiple classic grids / manual positions net against each other
GRID-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | "Neutral" is long; `convert_base`/`cancel` keep leveraged positions unmanaged
GRID-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Resume does not revalidate or settle paused-period fills
GRID-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Edge-level lots get same-price exits; re-arm is unconditional
GRID-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Classic preview overstates short profit and ignores fees
GRID-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Poll latency and redundant order queries
GRID-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA broker ignores `reduceOnly`
GRID-20 | DONE | commit 6a9f1f9 | backend/test/bug-audit-phase1.test.js + grid-idempotency.test.js | Ledger bookkeeping fix: same shared OANDA fill lookup fixed by commit 6a9f1f9 (BOT-56). Classic grid (gridBot) and spot grid use botBroker's OANDA adapter, which now resolves order state from full paginated ORDER_FILL/ORDER_CANCEL history and never reports an unconfirmed order as vanished; no 30-minute window remains in any grid engine path. | 
GRID-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA quantity rounding rounds to nearest whole unit, ignoring precision
GRID-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance hedge-mode handling fails open to one-way
GRID-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Commission accounting approximate and asset-blind
GRID-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo leverage wallet read-modify-write without locking; history truncation deletes resting orders
GRID-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo simulation divergences: crossed-order cancels, poll-only fills, no liquidation, global leverage
GRID-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo market reduce-only does not verify side
GRID-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo spot cancel of filled-but-unpolled order loses fill; wallets auto-create
GRID-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot symbol parsing assumes USDT economics for any pair
GRID-29 | BLOCKED | - | partial: spotGrid per-bot async lock + atomic start claim added; DB unique index for concurrent creates not added (needs dedupe/migration). | No per-bot lock in spot engine: actions race polling and each other
GRID-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Poll re-initialises running spot grid if levels missing
GRID-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Funding assumptions spend/sell assets not reserved for the bot
GRID-32 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Edge-level fills lose inventory / never re-enter (spot)
GRID-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Merged-order cancellation can erase lot accounting
GRID-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Partial fills strand inventory and shrink spot grid
GRID-35 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Auto top-up counts purchase principal as fees and inflates cost basis
GRID-36 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Sell-fill profit/fees/cycle metrics inconsistent (spot)
GRID-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Rebuild/resume/trailing loses lot granularity, dust, sizing model (spot)
GRID-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot trailing step can be double intended grid step
GRID-39 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot liquidation assumes full sale of recorded inventory
GRID-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Displayed spot stats do not reconcile to wallet reality
GRID-41 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot validation gaps
GRID-42 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stop on already-stopped spot bot is silent no-op; delete destroys fill history
GRID-43 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Initial buy can overspend budget; `both` funding fabricates cost basis
GRID-44 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot history truncation and global settle set
GRID-45 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Classic account selection ignores requested account; silent demo fallback
GRID-46 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js source contract | pause/stop/close-all/delete no longer require Pro; create/start/resume stay gated. | Pro-gating blocks stopping/deleting a running bot
GRID-47 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Inconsistent defaults between variants and layers
GRID-48 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Editing stopped bot with kept inventory orphans it on restart
GRID-49 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Silent clamping and user-controlled fee rate
GRID-50 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Symbol/venue validation mismatches
GRID-51 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Expensive picks/presets/backtest endpoints have no rate limiting
GRID-52 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No create idempotency; double-submit creates two bots
GRID-53 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Logs limit parsing bug
GRID-54 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | List/detail data loading N+1 and unbounded
GRID-55 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot picks lookahead: today's range tested on history
GRID-56 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot presets same-window ranking bias and ~1h lookback leakage
GRID-57 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot simulator does not mirror live spot engine
GRID-58 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot fill model ignores wicks and intra-candle path
GRID-59 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot backtest cash can go negative; investment exceeded
GRID-60 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Backtest level construction distorts requested range
GRID-61 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Backtest metrics mislabel cycles, drawdown, end state
GRID-62 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot backtest input validation allows fabricated results
GRID-63 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex presets centre on live price and test on past
GRID-64 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex simulator fill/cost model optimistic
GRID-65 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex entry/exit timing lookahead and path assumptions
GRID-66 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Candle continuity not validated; stale comments
GRID-67 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Setup validation ignores balances, funding base, account existence
GRID-68 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Legacy deploy modal: deploy enabled disconnected, demo undisclosed, no exits
GRID-69 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Wizard grid path half-dead and forex-blind
GRID-70 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | List/detail pricing and labels wrong for OANDA and spot bots
GRID-71 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Classic detail delete silently does nothing while running; no start/edit
GRID-72 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot detail gaps: no pause/resume, settings blocked by price, backtest omits config
GRID-73 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend/backend maths drift
GRID-74 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chart scaling/labels mislead on wicks and forex precision
GRID-75 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Backtest/live config mismatch for preset exits and behaviours
TERM-01 | BLOCKED | - | partial: unfilled limit entries no longer place pre-fill protection and are not cancelled; executed qty is protected quantity-scoped reduce-only (no closePosition). Protection top-up for later partial fills of a resting limit is not implemented yet (protectionPending flag returned). | Binance limit-entry SL/TP placed before fill, against whole position
TERM-02 | DONE | commit 8bf7d3a | backend/test/terminal-protection.test.js | rollback now closes ONLY the quantity this entry filled, reduce-only, with cleanupProtection:false so pre-existing position/protection is untouched; rollback failure returns code entryFilledProtectionFailedRollbackFailed + unprotected:true + filledQty (server.js wired to terminalOps). | Protection-failure rollback can flatten entire pre-existing position
TERM-03 | DONE | commit 8bf7d3a | backend/test/terminal-protection.test.js | protection legs placed sequentially with created algo IDs tracked; failure cancels created legs and verifies; cleanup failure surfaces strayOrderIds on the error and in the HTTP response. | Partial protection creation leaves stray live stop orders
TERM-04 | DONE | commit 8bf7d3a | backend/test/terminal-protection.test.js | close submits reduce-only market order BEFORE touching protection; replace places+verifies new legs before cancelling old ones; delete failures are never swallowed. | Close/protection-replace deletes protection before success is assured
TERM-05 | DONE | commit 8bf7d3a | backend/test/terminal-protection.test.js | algo-order fetch propagates (no catch→[]); positions mark protectionUnknown:true with null SL/TP; protection replacement fails closed with zero mutations when state unreadable. | Algo-order fetch failure masked as "no protection"
TERM-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Hedge-mode LONG+SHORT collapsed by symbol
TERM-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No order idempotency; no OANDA price bound
TERM-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Entry result ignores fill status/quantity
TERM-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Unsafe enum coercion can reverse side / convert limit to market
TERM-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Leverage/margin mutated before every entry, destructive defaults, no lock
TERM-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SL/TP side validation missing/skippable/not re-checked after rounding
TERM-12 | DONE | commit 95d586d | backend/test/terminal-protection-input.test.js | shared utils/protectionInput.js used by OANDA route, demo broker and Binance terminal: absent/blank = keep, null/clearSl|clearTp = remove that leg only, non-numeric/negative/zero/NaN/boolean = 400 before any venue call. OANDA setProtection validates rounded triggers against live pricing before any PUT; demo validates all matching lots before updating and requires a live mark price. | Invalid protection input deletes existing SL/TP
TERM-13 | DONE | commit 95d586d | backend/test/terminal-protection-input.test.js | ModifyPositionModal now checks demo FIRST (DASH-01), sends position.side, has a busy guard, and backend blank=keep on OANDA/demo/Binance terminal routes; editing only TP leaves SL intact (verified OANDA request contains only takeProfit; demo only updates supplied leg). | "Leave blank to keep current" deletes the other leg (Binance/demo)
TERM-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA protection update non-atomic across trades/sides
TERM-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA amend drops order fields and skips formatting
TERM-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot SL/TP discarded; spot and algo orders invisible/uncancellable
TERM-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Market-order sizing uses stale price fetched once
TERM-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Account-switch race can trade live when demo selected (or vice versa)
TERM-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | XAU/XAG lot size becomes 100,000 units after OANDA sync
TERM-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA pricing normaliser reads non-existent bid/ask fields
TERM-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo broker has no liquidation/margin call
TERM-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo fills ignore spread/slippage/fees/funding/gap-through
TERM-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo triggers sampled, not continuous; ordering artefacts
TERM-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pending demo limits don't reserve margin; failed fills silently deleted
TERM-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo spot sell opens short; positions never net; close-all closes bots
TERM-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo close at entry price on price outage; partial-close parsing flaws
TERM-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo forex conversion frozen at entry; failure defaults to 1; unknown margin 0
TERM-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo state changes non-transactional; in-process lock only
TERM-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Scientific-notation step/tick breaks rounding
TERM-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Exchange filters incomplete; invented fallbacks; ZILLUSDT typo
TERM-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance amend route unvalidated
TERM-32 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex preview maths: cross pairs, drifting pip stops, pip defaults, risk mismatch
TERM-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OrderForm sizing semantics and stale PnL-mode stops
TERM-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Close-50% can close 100%
TERM-35 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Terminal display/history maths errors
TERM-36 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Read caches never invalidated; credential-blind keys
TERM-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Polling races; error-emptying misread as position closed
TERM-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chart drag SL/TP clamped to entry, stale leg re-sent
TERM-39 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI apply-to-form stale/unvalidated levels; seeding artefacts
TERM-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Terminal journaling/notification misstates fills
TERM-41 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Price-alert checker duplicates notifications
TERM-42 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Price alerts level-triggered, unvalidated, consumed before delivery
TERM-43 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Alert symbol mapping invents symbols; basis switching; starvation; races
TERM-44 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Alert toast socket never connects from Terminal
TERM-45 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA practice/live defaulting and connection-test side effects
TERM-46 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo account shape misleading; no quantity constraints
TERM-47 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Error surfaces discard exchange codes; clock-offset rejections
TERM-48 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance margin-type success treated as error
TERM-49 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA close result misparsed; protection rejection reported success
TERM-50 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA close without side sends both sides
TERM-51 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Sibling SL/TP survives after other leg triggers
TERM-52 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA amend replacement can lose original order
TERM-53 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance close rounds to zero / leaves dust after protection deleted
TERM-54 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA dependent SL/TP orders listed as ordinary cancellable orders
DASH-01 | DONE | commit 78af5bd | backend/test/dashboard-protection-account.test.js (+ frontend lint/build) | New utils/accountGuard.js verifyProtectionAccount resolves the active trading account server-side for the market, requires an explicit accountId, returns 400 when missing, 409 when stale/mismatched, 409 when the active account is a different kind (demo active vs live endpoint), 503 on lookup failure — always before any protection mutation. Wired into /api/binance/terminal/protection (live binance:mainnet), /api/oanda/terminal/protection (live oanda:live) and /api/demo/terminal/protection (demo:paper only). ModifyPositionModal accepts accountId and sends it; Terminal chart protection + ModifyPositionModal and DashboardDetails modal pass the resolved activeAccountId. Demo-forex edits can only reach the demo endpoint while Scanr Demo is active. | Demo-forex TP/SL edits sent to live OANDA
DASH-02 | DONE | commit fcf8fa7 | backend/test/dashboard-identity.test.js (+ frontend lint/build) | DashboardDetails close (single + close-all) sends side + quantity + active accountId; /api/dashboard/close-position requires side and positive quantity, resolves the active account server-side via resolveTradingAccounts, rejects a stale/mismatched accountId with 409, and closes exactly that leg on demo (side+units), OANDA (side+units) or Binance live (terminalOps quantity-scoped reduce-only). Old symbol-only strategyBot.closeExternalPosition path removed. | Close-position has no side/qty/account identity
DASH-03 | DONE | commit 7cbd2a8 | backend/test/bug-audit-phase1.test.js | BotTrade.exchange enum now includes oanda and demo, so forex strategy trades can be recorded. | Forex bot trades cannot be recorded (BotTrade enum)
DASH-04 | DONE | commit fcf8fa7 | backend/test/dashboard-identity.test.js (+ frontend lint/build) | Dashboard and DashboardDetails are now thin wrappers that remount the inner view keyed by user+activeMode, resetting all state and cached snapshot refs on mode/user switch; Dashboard cache key includes the resolved active account (accountKey), so a snapshot is only ever stored under the identity it was loaded for. | Mode switch writes previous mode snapshot into new mode cache
DASH-05 | DONE | commit fcf8fa7 | backend/test/dashboard-identity.test.js (+ frontend lint/build) | On an active-account change the venue state (connected flags, assets, positions, account) is cleared before the new account loads; if the new account fetch fails nothing from the previous account can render under the new label. Mode/user switch remounts so demo/live labels never carry foreign money. | Demo/live switch displays previous account's money as new account
DASH-06 | DONE | commit 95d586d | backend/test/terminal-protection-input.test.js | Dashboard ModifyPositionModal routes by explicit demo prop first, sends side, and all three venue backends preserve an untouched leg; invalid input returns 400 with existing SL/TP unchanged. | Editing only TP or only SL deletes other protection (dashboard path)
DASH-07 | BLOCKED | - | partial: Binance terminal order/protection/close routes now use terminalOps safe sequencing (commit 8bf7d3a); strategyBot.closeExternalPosition / close helpers still need the same treatment. | Binance close/protection cancels before proving success (dashboard path)
DASH-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Equity curve and change % materially wrong
DASH-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | PnL calendar mixes modes/accounts and three timezones
DASH-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Goal/Closed PnL truncated, mixed, currency-unsafe, fee-excluding
DASH-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | History duplicates trades; opening fills shown as closed
DASH-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Crypto history includes forex bot trades
DASH-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Errors swallowed into false zero/empty; hero skeletons forever
DASH-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Overlapping polls overwrite newer data; no timeout
DASH-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Close-all unsafe with duplicates/partial failure
DASH-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Post-close refresh reads pre-close cache
DASH-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Allocation/total silently partial or renormalized
DASH-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo equity mixes crypto+forex, positions mode-filtered
DASH-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | History truncation/silent partial data presented complete
DASH-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Hero false offline/zero before venue resolves; snapshot never expires
DASH-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Change % masks wipeouts, explodes near zero base
DASH-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Garage "Still Need" ignores negative PnL
DASH-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Winrate counts partial closes, excludes breakeven, merges sources
DASH-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Position % is price move, not ROE
DASH-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance liquidation price never mapped; SL/TP first-match
DASH-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA grouped SL/TP first trade only; mark fallback hides move
DASH-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Demo dashboard simulation caveats unlabelled
DASH-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Read caches keyed by user, not credential; disconnect serves cache
DASH-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Single global active account prefers live over demo
DASH-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Strategy rows hard-code 1x/BTC/Live-Paper; stale list
DASH-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | BTC benchmark misaligned and flickers
DASH-32 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Hidden-tab polling and duplicate signed requests
DASH-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Sticky misattributed summary error banner
DASH-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | History sort sinks bot trades; row key collisions
DASH-35 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Modify modal double-submit and timer leaks (dashboard)
DASH-36 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Garage worker error loop, incomplete dispose, a11y
DASH-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Below-fold Details absent until scroll
DASH-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dashboard labels and formatting batch
DASH-39 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dead legacy dashboard stubs waste requests
DASH-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | PnL calendar unbounded load; bot-trades GET writes on poll
SCAN-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Failed settings/watchlist load overwrites saved board/watchlist
SCAN-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex calendar badges drop currency-specific events
SCAN-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | "% change" is three definitions, unlabelled
SCAN-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No RSI/MACD/divergence filtering in live scanner; dead modal layer
SCAN-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Price sort stale and cross-currency meaningless
SCAN-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drag reorder in sorted/filtered view; setState side effects
SCAN-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Saved-card load silently destroys data then persists it
SCAN-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Crypto quote failures invisible; request volume risk
SCAN-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Candle fetches unsequenced; state after unmount/mode switch
SCAN-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | CoinChartModal bias, chart crash, precision
SCAN-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | CoinDetail symbol, pct, AI staleness, fake-success save
SCAN-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI analysis maths/timeframe mapping (scanner-adjacent)
SCAN-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dead divergence code pivot misalignment
SCAN-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Flat-market RSI = 100 everywhere
SCAN-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator warmup honesty in frontend utils
SCAN-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex data staleness, bucket alignment, truncation, fabricated spread
SCAN-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Instruments DST, fabricated metadata, ZILLUSDT
SCAN-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawings/watchlist/settings endpoint data-loss races
SCAN-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Position calculator margin/fees/direction/leverage default
SCAN-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Scanner canvas fake volume, NaN blanking, resize, formatting
SCAN-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex search "gold" finds nothing; crypto search replace flaw
SCAN-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Zoom store device-bound and lossy
SCAN-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Zoom stepping from non-step values skips steps
SCAN-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Calendar badge shows highest-impact, not soonest
SCAN-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Market-data provider timeout/caps/timeframe fallback
IND-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | NOT of warmup/null evaluates true
IND-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Logic/SMC booleans fabricate 0/1 from bar 0 during warmup
IND-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SMC_SWEEP direction parameter ignored
IND-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bollinger Bands builtin silently returns upper band only
IND-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | MACD builtin silently returns histogram only
IND-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stochastic builtin returns %D-like series, %K mislabelled
IND-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stoch RSI returns %D only with nonstandard k=14
IND-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Ichimoku senkou spans unshifted
IND-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator cache-key collisions serve another series' values
IND-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SMC strategy cache has no TTL and sampled-close key
IND-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Supertrend period hidden in UI, unvalidated via API, defaults misstated
IND-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OBV period shown but ignored; summary fallbacks lie
IND-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Zone-output indicators silently always false in strategies
IND-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Band-output condition reads upper edge only
IND-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Boolean cross_above/cross_below thresholds can never fire
IND-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SHIFT_AHEAD indicators save, then break in live use
IND-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Three inconsistent ATR conventions
IND-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Flat-market conventions inconsistent across surfaces and Pine
IND-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | structureLookback is a dead parameter; stale swings re-fire
IND-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Order Block definition over-generates duplicate zones
IND-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Zones cannot enter/mitigate on creation/confirmation bar
IND-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Zone rectangles drawn backdated (visual repaint)
IND-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | One bad candle misaligns all SMC series
IND-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | NaN candles permanently poison sliding sums and recursive state
IND-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Preview ≠ terminal ≠ live bot ≠ backtest values
IND-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex preview volume ~0 breaks volume indicators
IND-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine export pane routing lost
IND-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine export stub/version/mismatch returned as usable script
IND-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend auto-wiring creates invalid pipelines
IND-30 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stale Pine copied/exported; unsaved-work and delete hazards
IND-31 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator validation gaps and unbounded storage
IND-32 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | isActive flag honoured nowhere
IND-33 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Duplicate-name 500 and name-uniqueness race
IND-34 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | indicators.js sentinel values masquerade as readings
IND-35 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine ATR/DMI/Supertrend seeding diverges from JS
IND-36 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine highest/lowest/sum expanding-window warmup divergence
IND-37 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine math.min/max ignore na vs JS null propagation
IND-38 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine flat-market na vs JS neutral values
IND-39 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pine EMA/RMA na-gap handling vs JS skip-and-carry
IND-40 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator preview/rendering polish defects
BT-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Automated backtest has no liquidation/margin-call model
BT-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No funding fees in automated backtest
BT-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Execution costs incomplete: maker/taker, partial fills, depth, tick/step/min-notional, borrow/swap
BT-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forex backtest conversion uses today's rate; fees unconverted
BT-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stats silently truncate at 5,000 trades
BT-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Final forced close does not update drawdown/peak
BT-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawdown marking optimistic (close-only, missing exit costs)
BT-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Daily-limit day attribution broken at PKT midnight; timezone hard-coded
BT-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Exit-condition fills at signal bar close, entries at next open
BT-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Single position/symbol, no re-entry on close bar, signal TF cap diverges from live
BT-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Warmup can trade pre-range bars
BT-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator seeding drift and custom-indicator rewriting history
BT-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Incomplete final candle treated as closed
BT-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Long ranges silently test only earliest chunk; gaps undetected
BT-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Queued run uses edited strategy, not snapshot
BT-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | One-run-per-user race; in-memory job state stuck running
BT-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dead/misleading backtest config and defaults overriding live settings
BT-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Invalid SL/TP dropped, trade proceeds unprotected; R excludes fees
BT-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Cached indicator snapshots mutated across branches/timeframes
BT-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Manual replay has no fees/spread/slippage/funding
BT-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay SL/TP fill exactly at level even on gaps
BT-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay has no margin/equity/liquidation constraint
BT-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay timeframe switching dodges stops
BT-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay forex cross conversion wrong; drag labels ignore lots/FX
BT-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay checkpoint race corrupts equity; equity definitions disagree
BT-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Backend trusts client replay PnL/equity; no idempotency
BT-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Replay state/UX defects
JRNL-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Same symbol/side entries double-count same position
JRNL-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Binance close attribution not linked to position
JRNL-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bybit close uses first record quantity as total entry quantity
JRNL-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Truncated fill/income fetches finalise partial closes
JRNL-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Income fallback sums all symbol income since entry
JRNL-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Funding omitted from crypto journal PnL
JRNL-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Partial closes invisible until flat, then aggregated/backdated
JRNL-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | orderId uniqueness collides across venues/sources
JRNL-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Exit screenshot attaches to newest same-symbol open trade
JRNL-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Screenshot references can point at/delete another user's file
JRNL-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal list truncates at 100, older entries unreachable
JRNL-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Bot mirroring misses old trades and starves; terminal sync window too small
JRNL-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Manual PnL and R wrong for non-account-currency forex
JRNL-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Inconsistent/forged journal trades accepted; source forgeable
JRNL-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Auto entries editable then overwritten; closed bot entries ignore corrections
JRNL-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | R multiple corrupted by live SL and stale stored values
JRNL-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal stats misleading
JRNL-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stats load unbounded; possible RangeError
JRNL-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot closes never reconcile
JRNL-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | OANDA/demo journal sync gaps
JRNL-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Close-reason misclassification
JRNL-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Screenshot upload abuse, orphans, weak validation
JRNL-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Journal UI/date/chart defects
CHAL-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Challenge SL/TP never execute
CHAL-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pass/fail/drawdown ignore unrealised equity
CHAL-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No margin/balance/size/liquidation constraint
CHAL-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pass beats earlier failure/expiry; post-deadline closing allowed
CHAL-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Rules retroactively editable after pass/fail
CHAL-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pending limits fill after challenge ended
CHAL-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Limit fills poll-dependent; wicks missed, gaps fill at limit
CHAL-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Daily drawdown is net UTC realised PnL, evadable and misdated
CHAL-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Total drawdown trailing realised, not static as labelled; unrealised ignored
CHAL-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pre-start/future trading allowed; daily series disagrees
CHAL-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No costs; last-price fills with stale cache
CHAL-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Recalc writes on every GET; races overwrite status
CHAL-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Placement not transactional/idempotent
CHAL-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend/backend limit comparisons disagree at exactly-at-limit
CHAL-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Challenge UI and model defects
AI-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | /api/ai/analyze bypasses free-pool quota
AI-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chat quota check-then-consume race; failures free; DB errors fail open
AI-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No AI input caps; cost amplification
AI-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stored API key sent to arbitrary override base URL
AI-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Saved AI key cannot be cleared
AI-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Localhost SSRF and misleading Ollama support
AI-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | SSRF guard does not cover redirects; HTTP providers allowed
AI-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Legacy AI keys raw to browser, plaintext at rest
AI-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Provider error bodies leak/persist; invalid IDs raw 500
AI-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Verified badge and provider-selection defects
AI-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Unbounded provider responses and storage
AI-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Proposal sanitization client-only; crafted proposals build raw
AI-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Unsafe AI risk values allowed; summary misclaims stop
AI-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Edit-target heuristics cause accidental overwrites
AI-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Stale proposal cards buildable; silent rollback under running bot
AI-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Normalizer silently changes proposal semantics
AI-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Numeric coercion and cross-field validation gaps in proposals
AI-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Symbol cleaning invents pairs; summaries contradict blocks
AI-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | No Build idempotency; mode mismatches save under wrong venue
AI-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Prompt-injection and undisclosed provider fallback
AI-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI JSON parsing fragile/inconsistent; quota consumed on parse failure
AI-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI trade levels unvalidated before order form
AI-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | AI result not bound to symbol/timeframe/time; stale levels apply
AI-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator maths/context fed to AI wrong
CHART-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Older-history/range race merges old-symbol candles into new chart
CHART-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Poll merges new symbol into old candles; overlapping polls overwrite newer data
CHART-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Prefs/drawings load failure overwrites server state (silent data loss)
CHART-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Multiple chart instances share prefs, keyboard handlers, polling, drawing saves
CHART-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawing backend unvalidated, race-prone, keyed without exchange/category
CHART-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Old-format drawings dropped, then permanently overwritten
CHART-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Spot chart silently shows futures data; Bybit category ignored
CHART-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chart-type switch loses ENTRY/SL/TP lines; series recreation can strand dead refs
CHART-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Custom-indicator and built-in recompute cost per tick
CHART-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `forcedTimeframe` is not forced
CHART-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Candle-change signature misses OHLCV-only updates
CHART-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Weak candle validation; no fetch abort/timeout
CHART-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator maths caveats and overstated "matches bot" claim
CHART-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Heikin Ashi / Baseline / Columns misleading semantics
CHART-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Screenshot excludes drawings/overlays; filename slash
CHART-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawing interaction: magnet, pan blocking, move distortion, gap time conversion, delete-all
CHART-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawing save reliability and arbitrary image URLs
CHART-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Forecast / anchored VWAP / regression / position / price-range tool logic
CHART-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Prefs quirks: dead field, whole-object replace, null coercion, colour regex, timezone, precision
CHART-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Range presets calendar-based; ALL loads 20k in 26 sequential pages, no cancel
CHART-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TradeShare creates public link without warning/revoke; blank popup and fallback flaws
CHART-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dead/disabled controls and keyboard accessibility
CHART-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Indicator pane lifecycle and stale custom indicators
CHART-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Legend values and forex volume indicators
CHART-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Drawing hit-test staleness and fixed-pixel annotations
CHART-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | TradeShare linkRef not reset when trade prop changes
CHART-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Continuous rAF/clock/SVG rebuild cost per instance
CHART-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Strategy-block spec duplicated three ways (AI 37/51, backend third copy)
AFF-01 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Self-referral trivial; link attribution has no self-check
AFF-02 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Attribution stolen/reset indefinitely; stale localStorage promo hijacks
AFF-03 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | `recordPayment` converts attribution before validating amounts
AFF-04 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Payout recording non-atomic, double-pays under concurrency/retry
AFF-05 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Refund/reversal after payout: no clawback, discount stays consumed
AFF-06 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Share cards unverified, permanent, indexable, no revoke
AFF-07 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Share storage abuse into primary Mongo
AFF-08 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Referral + affiliate double-dip, no shared first-purchase claim
AFF-09 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Commission/payment input trust, currency mixing, optional paymentId, webhook replay
AFF-10 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Suspended affiliates still accrue and get paid; discount still promised
AFF-11 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Expiry not enforced on read paths
AFF-12 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Cookie precedence, persistence, stuffing, click counting
AFF-13 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Slug/coupon edits break shared assets; predictable coupons, enumeration
AFF-14 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Application races, duplicates, reapply/captcha gaps
AFF-15 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Dashboard token permanent bearer credential in URL; excess identifiers
AFF-16 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Silent truncation and unbounded admin/dashboard lists
AFF-17 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Marketing promises vs implementation; no admin payment controls
AFF-18 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Pricing display maths and saved-code race
AFF-19 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Share origin/host-header trust; PNG polyglot validation
AFF-20 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Chat P&L-share removal silent regression
AFF-21 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Rate cap mismatch and empty-string rate editing
AFF-22 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Metrics semantics: owed includes pending, conversions after refund, currency formatting
AFF-23 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Frontend slug check guard and slugify mismatch
AFF-24 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Approve/payout subset and duplicate-id handling
AFF-25 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Share id collision 500, heldSeconds snapshot drift, BOM files
AFF-26 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Maintenance per-instance and env vars missing from render.yaml
AFF-27 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Attribution cookie Secure flag through proxy
AFF-28 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Coupon apply save-after-convert race
AFF-29 | BLOCKED | - | not attempted yet in this pass — requires a follow-up pass. | Share host-header cache poisoning; plain-HTTP proxy carries affiliate/share traffic
