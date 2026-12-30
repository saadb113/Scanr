# FIX_PROGRESS — 555 audit tasks
Branch fix/bug-audit-555 from main bda52e7. Status: TODO/DONE/BLOCKED/NOT-REPRODUCED/ALREADY-FIXED

BOT-01 | TODO | Critical | Forex/demo-forex strategy trades execute, then BotTrade creation fails enum validation
BOT-02 | TODO | Critical | No order idempotency; order + record non-atomic (all engines)
BOT-03 | TODO | Critical | Whole-symbol close/protection endangers unrelated positions
BOT-04 | TODO | Critical | Half-removed Autopilot and Day Agent still boot-resume and can trade live Bybit
BOT-05 | TODO | Critical | Day Agent executes unvalidated AI trade parameters live at 10x
BOT-06 | TODO | Critical | Admin user deletion does not stop bots or cascade
BOT-07 | TODO | High | Alert-only exit never closes the DB trade
BOT-08 | TODO | High | Alert-only entry spam, no dedupe/cooldown
BOT-09 | TODO | High | Same-signal re-entry after close
BOT-10 | TODO | High | First matching branch blocks later branches; exit branch starved by entry branch
BOT-11 | TODO | High | Pause/resume/stop routes don't verify target ID matches running bot
BOT-12 | TODO | High | Concurrent start silently returns success
BOT-13 | TODO | High | Boot resume with multiple active strategies leaves only the last
BOT-14 | TODO | High | Deleting inactive strategy deletes BotTrades/logs even with open position
BOT-15 | TODO | High | Updating a running strategy applies next scan with no validation; venue switch mid-position reconciles against wrong venue
BOT-16 | TODO | High | Manual close without execution store fabricates closure
BOT-17 | TODO | High | Reconciliation is symbol-only; PnL excludes fees/funding
BOT-18 | TODO | High | No required stop loss; invalid protection can leave naked position
BOT-19 | TODO | High | Leverage set before entry mutates existing position; no per-symbol lock or bracket check
BOT-20 | TODO | High | Drawdown/max-trade guards have blind spots
BOT-21 | TODO | High | Autopilot resume resets milestones and trusts stale stored position
BOT-22 | TODO | High | Autopilot milestone consumed before success
BOT-23 | TODO | High | Day Agent demo trade can stick "in trade" forever
BOT-24 | TODO | High | Day Agent force-close assumes success; imports unrelated closed-PnL record
BOT-25 | TODO | High | Day Agent order-fill/DB-create gap orphans position
BOT-26 | TODO | High | Strategy save validation is shallow
BOT-27 | TODO | High | Account normalization silently clears/coerces invalid account instead of failing closed
BOT-28 | TODO | Medium | Filters/exits evaluated in branch timeframe, not documented timeframe
BOT-29 | TODO | Medium | Time exit uses strategy timeframe + wall-clock, not bars held
BOT-30 | TODO | Medium | ATR period collision across blocks
BOT-31 | TODO | Medium | Balance-fetch fallbacks invent sizing
BOT-32 | TODO | Medium | OANDA protection calculated from stale signal price, not actual fill
BOT-33 | TODO | Medium | Daily drawdown 0/off becomes 50 on save; negative limit disables guard
BOT-34 | TODO | Medium | One bot per user, in-process timers, no distributed lock; log caps fire-and-forget
BOT-35 | TODO | Medium | Autopilot miscellaneous defects
BOT-36 | TODO | Medium | Day Agent miscellaneous defects
BOT-37 | TODO | Medium | TradingView webhook defects
BOT-38 | TODO | Medium | Journal bot mirroring misses old trades and starves
BOT-39 | TODO | Low | Dead direct-execution `executeSignal` remains
BOT-40 | TODO | Low | AgentTrade `closedAt` is String with no default; resume query fragile
BOT-41 | TODO | High | OANDA bot orders ignore reduceOnly; TP/stop can open a new position
BOT-42 | TODO | High | OANDA instrument lookup always returns null
BOT-43 | TODO | High | OANDA unit rounding contradicts its own filters
BOT-44 | TODO | High | Demo wallets have no locking; concurrent bots/polls lose updates and double-spend
BOT-45 | TODO | High | Demo leverage reduce-only market order can increase the position
BOT-46 | TODO | High | Demo spot fill/cancel race double-credits; wallet saved before order record
BOT-47 | TODO | High | Account coercion defaults to live
BOT-48 | TODO | High | Wizard lets user pick cross-venue account; silently becomes alert-only
BOT-49 | TODO | High | DCA account choice is implicit live-first, no demo picker
BOT-50 | TODO | High | Short DCA indicator triggers evaluate as bullish; TradingView blocks can never match
BOT-51 | TODO | Medium-High | Binance hedge-mode handling can silently degrade; positions netted
BOT-52 | TODO | Medium-High | Journal mirroring collisions and staleness (DCA/grid)
BOT-53 | TODO | Medium | Unsafe side/venue/order-type coercion in new code
BOT-54 | TODO | Medium | Binance fill reporting fallbacks invent fills; commission asset ignored
BOT-55 | TODO | Medium | Rounding/filter gaps; signed() treats success code as error
BOT-56 | TODO | Medium | OANDA order-state gaps
BOT-57 | TODO | Medium | Demo simulation integrity (botBroker paper brokers)
BOT-58 | TODO | Medium | Models validation is thin for DCA/Grid/bot schemas
BOT-59 | TODO | Medium | requireProAccess gate is nominal; raw errors returned
BOT-60 | TODO | Medium | Bots Hub hides other-mode bots, swallows failures, mislabels accounts
BOT-61 | TODO | Medium | Wizard validation/deploy gaps; dead grid wizard code defaults live
BOT-62 | TODO | Medium | Bots routing/detail fragility; dead/duplicate deploy UI
BOT-63 | TODO | Medium | Single-process boot/mount; register slug attribution bypasses click proof
BOT-64 | TODO | Low | Bot infra cleanups: missing closeMarket, cache-defeating broker recreation, BotPerformance stale selection, hub tag keys
BOT-65 | TODO | Likely | Binance hedge-mode STOP_MARKET with reduceOnly + positionSide rejected/ignored
BOT-66 | TODO | Likely | Binance signed() treats `{code:200}` success as error
BOT-67 | TODO | Likely | OANDA 5dp prices for XAU/XAG/JPY rejected, leaving positions unprotected
BOT-68 | TODO | Likely | Binance getOpenOrders may not surface botBroker algo stops
BOT-69 | TODO | Likely | Demo wallet document growth slows every poll
STRAT-01 | TODO | High | Warmup/sentinel indicator values trigger real conditions
STRAT-02 | TODO | High | NEAR_SUPPORT/NEAR_RESISTANCE anchor on current candle
STRAT-03 | TODO | High | Pine export materially diverges and may not compile
STRAT-04 | TODO | High | No meaningful strategy save validation in builder
STRAT-05 | TODO | High | Saving a strategy erases crypto exchangeAccount and drops risk settings
STRAT-06 | TODO | High | Legacy migration destroys risk configuration
STRAT-07 | TODO | Medium | EMA_CROSS / PRICE_EMA are state, not crossover events
STRAT-08 | TODO | Medium | MACD/RSI_CROSS parameter and sentinel issues
STRAT-09 | TODO | Medium | DONCHIAN / VOLUME_SPIKE / ATR block defects
STRAT-10 | TODO | Medium | ADX/DMI/SUPERTREND/ICHIMOKU/VWAP/OBV/PSAR snapshot defects
STRAT-11 | TODO | Medium | CANDLE_PATTERN / HIGHER_HIGH / LOWER_LOW semantics
STRAT-12 | TODO | Medium | TREND_1H/4H/MTF/ALIGN defects
STRAT-13 | TODO | Medium | TRADING_HOURS / DAY_OF_WEEK defects
STRAT-14 | TODO | Medium | ENTER_POSITION defects
STRAT-15 | TODO | Medium | CUSTOM indicator blocks silently never fire / stale references
STRAT-16 | TODO | Medium | SMC strategy path inherits shared detector defects
STRAT-17 | TODO | Likely | TREND_MTF `1D`/`1W` invalid Binance intervals → permanently neutral
STRAT-18 | TODO | High | AI Copilot block vocabulary drift: 37/51 blocks, BB mult missing, branch rules differ
STRAT-19 | TODO | Medium | Backend-only legacy aliases and permanently-false blocks
STRAT-20 | TODO | High | No single source of truth for block definitions
SYS-01 | TODO | Critical | Plaintext secrets at rest and returned raw by settings APIs
SYS-02 | TODO | Critical | Telegram linking by unsigned `/start user_<userId>`
SYS-03 | TODO | Critical | `/uploads` authenticated but not owner-authorized; payment screenshots in repo
SYS-04 | TODO | Critical | Frontend proxies API/payment/share/affiliate to hard-coded plain-HTTP backend IP
SYS-05 | TODO | High | No email verification, password reset, or MFA; password change without current password
SYS-06 | TODO | High | Licensing vestigial while pricing page sells access
SYS-07 | TODO | High | Single-session bypass; `/api/auth/me` returns full user document
SYS-08 | TODO | High | CSRF check passes with no Origin/Referer; cookie SameSite=None
SYS-09 | TODO | High | Credential encryption key derived from session secret; legacy plaintext accepted
SYS-10 | TODO | High | SSRF guard gaps: redirects and DNS rebinding
SYS-11 | TODO | High | Missing backend routes called by frontend; stub endpoints
SYS-12 | TODO | High | Admin endpoints unpaginated full-collection dumps; revenue currency mixing; token exposure
SYS-13 | TODO | High | Onboarding demo choice resets demo account; suspended users can onboard
SYS-14 | TODO | Medium | Chat defects: no moderation, in-memory limits, unverified PnL cards, retained images, media authorization
SYS-15 | TODO | Medium | Notifications: broadcast without safeguards; link validation unknown
SYS-16 | TODO | Medium | Referrals: inflatable clicks, alt-account farming, no payout, no audit
SYS-17 | TODO | Medium | Calendar/news/unlocks sync defects
SYS-18 | TODO | Medium | Discord/Telegram notifier defects
SYS-19 | TODO | Medium | Auth/session lifecycle defects
SYS-20 | TODO | Medium | Raw error messages; in-memory limits/caches/jobs everywhere
SYS-21 | TODO | Medium | Frontend shell: api client and AuthContext defects
SYS-22 | TODO | Medium | Deployment drift and undocumented kill switches
SYS-23 | TODO | Medium | Coming-soon Vercel/Neon backend defects
SYS-24 | TODO | Medium | Coming-soon legacy backend and split subscriber stores
SYS-25 | TODO | Low | Pricing endpoint validation
SYS-26 | TODO | Low | Contact form: no admin notification, weak spam defence, unpaginated admin list
SYS-27 | TODO | Low | Stale references, dead handlers, prototype assets in production
SYS-28 | TODO | Low | Admin seeding accepts weak env password, no forced rotation
SYS-29 | TODO | Likely | Chat media ID access across support threads
SYS-30 | TODO | Likely | Notification/announcement link open-redirect/XSS
SYS-31 | TODO | High | Blank SL/TP deletes the other protection leg (regression, unchanged)
SYS-32 | TODO | High | OANDA contractSize overwrite breaks metals lot sizing (regression, unchanged)
SYS-33 | TODO | Medium | Affiliate token plaintext; payout details handling unverified
SYS-34 | TODO | Medium | Demo no-liquidation extended to new demo leverage broker (regression)
DCA-01 | TODO | Critical | Partial TP/SL/manual-close fill completes the deal and orphans the remainder
DCA-02 | TODO | Critical | Safety + TP/SL filling in the same poll interval corrupts the deal
DCA-03 | TODO | Critical | Protection is symbol-scoped, not position-scoped — other bots/manual trades interfere
DCA-04 | TODO | Critical | OANDA exits are not reduce-only and can open/flip a position
DCA-05 | TODO | Critical | OANDA fill lookup expires after 30 minutes — filled orders treated as vanished and re-placed
DCA-06 | TODO | Critical | No order idempotency; ambiguous timeouts duplicate orders and deals
DCA-07 | TODO | Critical | Stopped bot with active deal can be edited into a different symbol/venue/direction/config
DCA-08 | TODO | Critical | Licence expiry locks user out of stopping/closing their own live bot
DCA-09 | TODO | High | Only one safety order rests at a time; gaps through multiple levels are not averaged as previewed
DCA-10 | TODO | High | Indicator-trigger edge consumed by cooldown, open deal, or failed open — entry missed indefinitely
DCA-11 | TODO | High | `TREND_ALIGN` always evaluates bullish; trigger params unvalidated; custom indicators mutable after deploy
DCA-12 | TODO | High | Safety level below exchange minimum blocks entire remaining ladder forever
DCA-13 | TODO | High | Extreme-but-accepted config produces negative/zero prices and silently unprotected deal
DCA-14 | TODO | High | Live venues have no ladder affordability preflight; leverage errors swallowed
DCA-15 | TODO | High | TP/SL percentages are gross; small TP can close at net loss; funding/financing invisible
DCA-16 | TODO | High | Partial safety fill loses remainder and misstates average
DCA-17 | TODO | High | Manual close failure leaves deal unprotected; vanished position recorded as cancelled with no PnL/cooldown
DCA-18 | TODO | High | Conflict and duplicate-deal races; in-process locks only; stale whole-document writes
DCA-19 | TODO | High | Silent live→demo fallback and silent account/venue/direction coercion
DCA-20 | TODO | High | Rounding can move TP/SL/safety across market or average
DCA-21 | TODO | High | Demo wallet shared, symbol-keyed, unlocked read-modify-write; no liquidation
DCA-22 | TODO | High | Poll loop sequential with no per-bot timeout; one slow bot stalls all DCA bots
DCA-23 | TODO | High | Trigger bucketing vs candle cache evaluates previous candle and caches it as current
DCA-24 | TODO | High | Journal mirroring insert-only, window-limited, mislabels after bot deletion
DCA-25 | TODO | High | Frontend quick-deploy modal Binance-centric; can deploy different bot than previewed
DCA-26 | TODO | High | Cooldown semantics inconsistent; `nextDealAt` decorative
DCA-27 | TODO | High | Binance hedge-mode handling inferred and fragile
DCA-28 | TODO | High | No notifications and weak observability for money events
DCA-29 | TODO | High | Symbol validation does not check tradability
DCA-30 | TODO | High | Start path leaves running bot with no deal and no retry distinction; failed create deletes bot/logs
DCA-31 | TODO | Medium | Ladder anchor documentation vs implementation
DCA-32 | TODO | Medium | `safetyOrdersFilled` derived from array length
DCA-33 | TODO | Medium | TP/SL re-arm cancels then replaces non-atomically; SL failure downgraded to warning
DCA-34 | TODO | Medium | Self-heal fights deliberate manual protection removal
DCA-35 | TODO | Medium | `exitPriceFallback` dead/confused logic
DCA-36 | TODO | Medium | Deal/bot counters stale read-modify-write; replayed close double-counts fees
DCA-37 | TODO | Medium | Preview ignores minimums, rounding, fees, funding, spread, slippage, liquidation, margin
DCA-38 | TODO | Medium | OANDA sizing off mid price; demo forex prices Yahoo-derived
DCA-39 | TODO | Medium | Binance price basis inconsistent across UI, engine, and fill
DCA-40 | TODO | Medium | Trigger evaluation fetches unnecessary candles; rate-limit vector
DCA-41 | TODO | Medium | `entryConditions` Mixed storage; client summaries authoritative; duplicate IDs accepted
DCA-42 | TODO | Medium | Logs/list endpoints unbounded; detail history silently truncated
DCA-43 | TODO | Medium | UI action state global; confirm dialogs capture stale snapshots
DCA-44 | TODO | Medium | Detail stats computed from truncated 200-deal fetch
DCA-45 | TODO | Medium | Demo fills optimistic; orders array truncation deletes resting order records
DCA-46 | TODO | Medium | `POLL_MS` can be 1s with no jitter/backoff — self-inflicted rate limits
DCA-47 | TODO | Low | Schema vs UI vs preview defaults disagree
DCA-48 | TODO | Low | `maxActiveDeals` field advertised but hard-coded to 1
DCA-49 | TODO | Low | Name/symbol edits do not update deal history labels; journal uses current bot name
DCA-50 | TODO | Low/Likely | Binance sibling TP may remain after SL triggers and fill against later position
DCA-51 | TODO | Low/Likely | OANDA stop trigger condition may fire earlier/later than configured SL%
DCA-52 | TODO | Low/Likely | Scientific-notation step/tick mis-rounding for very small-priced symbols
GRID-01 | TODO | Critical | Starting an already-running/paused classic grid orphans its ladder
GRID-02 | TODO | Critical | Create/start failure cleanup deletes records, not live orders
GRID-03 | TODO | Critical | No order idempotency anywhere; crash/timeout windows duplicate orders
GRID-04 | TODO | High | Cancel failures are swallowed and state cleared anyway
GRID-05 | TODO | High | Whole-grid TP/SL/auto-close evaluated before fills
GRID-06 | TODO | High | Occupied exit target leaves a lot with no exit indefinitely
GRID-07 | TODO | High | Partial fills strand remainders and dust (classic)
GRID-08 | TODO | High | Fill accounting is not idempotent or transactional
GRID-09 | TODO | High | Close-all-lots assumes full execution and erases residuals
GRID-10 | TODO | High | Trailing proceeds after failed inventory close; adverse lots retained
GRID-11 | TODO | High | Tick rounding can collapse levels; validation misses key filters
GRID-12 | TODO | High | No live margin/balance preflight; partial ladders start "running" and never heal
GRID-13 | TODO | High | Multiple classic grids / manual positions net against each other
GRID-14 | TODO | Medium | "Neutral" is long; `convert_base`/`cancel` keep leveraged positions unmanaged
GRID-15 | TODO | Medium | Resume does not revalidate or settle paused-period fills
GRID-16 | TODO | Medium | Edge-level lots get same-price exits; re-arm is unconditional
GRID-17 | TODO | Medium | Classic preview overstates short profit and ignores fees
GRID-18 | TODO | Low | Poll latency and redundant order queries
GRID-19 | TODO | High | OANDA broker ignores `reduceOnly`
GRID-20 | TODO | High | OANDA fill lookup only searches 30 minutes of transactions
GRID-21 | TODO | Medium | OANDA quantity rounding rounds to nearest whole unit, ignoring precision
GRID-22 | TODO | Medium | Binance hedge-mode handling fails open to one-way
GRID-23 | TODO | Medium | Commission accounting approximate and asset-blind
GRID-24 | TODO | High | Demo leverage wallet read-modify-write without locking; history truncation deletes resting orders
GRID-25 | TODO | Medium | Demo simulation divergences: crossed-order cancels, poll-only fills, no liquidation, global leverage
GRID-26 | TODO | Medium | Demo market reduce-only does not verify side
GRID-27 | TODO | Medium | Demo spot cancel of filled-but-unpolled order loses fill; wallets auto-create
GRID-28 | TODO | Medium | Spot symbol parsing assumes USDT economics for any pair
GRID-29 | TODO | Critical | No per-bot lock in spot engine: actions race polling and each other
GRID-30 | TODO | High | Poll re-initialises running spot grid if levels missing
GRID-31 | TODO | High | Funding assumptions spend/sell assets not reserved for the bot
GRID-32 | TODO | High | Edge-level fills lose inventory / never re-enter (spot)
GRID-33 | TODO | High | Merged-order cancellation can erase lot accounting
GRID-34 | TODO | High | Partial fills strand inventory and shrink spot grid
GRID-35 | TODO | High | Auto top-up counts purchase principal as fees and inflates cost basis
GRID-36 | TODO | Medium | Sell-fill profit/fees/cycle metrics inconsistent (spot)
GRID-37 | TODO | High | Rebuild/resume/trailing loses lot granularity, dust, sizing model (spot)
GRID-38 | TODO | Medium | Spot trailing step can be double intended grid step
GRID-39 | TODO | High | Spot liquidation assumes full sale of recorded inventory
GRID-40 | TODO | Medium | Displayed spot stats do not reconcile to wallet reality
GRID-41 | TODO | Medium | Spot validation gaps
GRID-42 | TODO | Medium | Stop on already-stopped spot bot is silent no-op; delete destroys fill history
GRID-43 | TODO | Medium | Initial buy can overspend budget; `both` funding fabricates cost basis
GRID-44 | TODO | Low | Spot history truncation and global settle set
GRID-45 | TODO | High | Classic account selection ignores requested account; silent demo fallback
GRID-46 | TODO | Critical | Pro-gating blocks stopping/deleting a running bot
GRID-47 | TODO | Medium | Inconsistent defaults between variants and layers
GRID-48 | TODO | Medium | Editing stopped bot with kept inventory orphans it on restart
GRID-49 | TODO | Medium | Silent clamping and user-controlled fee rate
GRID-50 | TODO | Medium | Symbol/venue validation mismatches
GRID-51 | TODO | Medium | Expensive picks/presets/backtest endpoints have no rate limiting
GRID-52 | TODO | Medium | No create idempotency; double-submit creates two bots
GRID-53 | TODO | Low | Logs limit parsing bug
GRID-54 | TODO | Low | List/detail data loading N+1 and unbounded
GRID-55 | TODO | High | Spot picks lookahead: today's range tested on history
GRID-56 | TODO | Medium | Spot presets same-window ranking bias and ~1h lookback leakage
GRID-57 | TODO | Medium | Spot simulator does not mirror live spot engine
GRID-58 | TODO | Medium | Spot fill model ignores wicks and intra-candle path
GRID-59 | TODO | High | Spot backtest cash can go negative; investment exceeded
GRID-60 | TODO | Medium | Backtest level construction distorts requested range
GRID-61 | TODO | Medium | Backtest metrics mislabel cycles, drawdown, end state
GRID-62 | TODO | Medium | Spot backtest input validation allows fabricated results
GRID-63 | TODO | High | Forex presets centre on live price and test on past
GRID-64 | TODO | Medium | Forex simulator fill/cost model optimistic
GRID-65 | TODO | Medium | Forex entry/exit timing lookahead and path assumptions
GRID-66 | TODO | Low | Candle continuity not validated; stale comments
GRID-67 | TODO | Medium | Setup validation ignores balances, funding base, account existence
GRID-68 | TODO | Medium | Legacy deploy modal: deploy enabled disconnected, demo undisclosed, no exits
GRID-69 | TODO | Medium | Wizard grid path half-dead and forex-blind
GRID-70 | TODO | Medium | List/detail pricing and labels wrong for OANDA and spot bots
GRID-71 | TODO | Medium | Classic detail delete silently does nothing while running; no start/edit
GRID-72 | TODO | Medium | Spot detail gaps: no pause/resume, settings blocked by price, backtest omits config
GRID-73 | TODO | Medium | Frontend/backend maths drift
GRID-74 | TODO | Low | Chart scaling/labels mislead on wicks and forex precision
GRID-75 | TODO | Low | Backtest/live config mismatch for preset exits and behaviours
TERM-01 | TODO | Critical | Binance limit-entry SL/TP placed before fill, against whole position
TERM-02 | TODO | Critical | Protection-failure rollback can flatten entire pre-existing position
TERM-03 | TODO | Critical | Partial protection creation leaves stray live stop orders
TERM-04 | TODO | Critical | Close/protection-replace deletes protection before success is assured
TERM-05 | TODO | Critical | Algo-order fetch failure masked as "no protection"
TERM-06 | TODO | High | Hedge-mode LONG+SHORT collapsed by symbol
TERM-07 | TODO | High | No order idempotency; no OANDA price bound
TERM-08 | TODO | High | Entry result ignores fill status/quantity
TERM-09 | TODO | High | Unsafe enum coercion can reverse side / convert limit to market
TERM-10 | TODO | High | Leverage/margin mutated before every entry, destructive defaults, no lock
TERM-11 | TODO | High | SL/TP side validation missing/skippable/not re-checked after rounding
TERM-12 | TODO | High | Invalid protection input deletes existing SL/TP
TERM-13 | TODO | High | "Leave blank to keep current" deletes the other leg (Binance/demo)
TERM-14 | TODO | High | OANDA protection update non-atomic across trades/sides
TERM-15 | TODO | High | OANDA amend drops order fields and skips formatting
TERM-16 | TODO | High | Spot SL/TP discarded; spot and algo orders invisible/uncancellable
TERM-17 | TODO | High | Market-order sizing uses stale price fetched once
TERM-18 | TODO | High | Account-switch race can trade live when demo selected (or vice versa)
TERM-19 | TODO | High | XAU/XAG lot size becomes 100,000 units after OANDA sync
TERM-20 | TODO | High | OANDA pricing normaliser reads non-existent bid/ask fields
TERM-21 | TODO | Critical | Demo broker has no liquidation/margin call
TERM-22 | TODO | High | Demo fills ignore spread/slippage/fees/funding/gap-through
TERM-23 | TODO | High | Demo triggers sampled, not continuous; ordering artefacts
TERM-24 | TODO | High | Pending demo limits don't reserve margin; failed fills silently deleted
TERM-25 | TODO | High | Demo spot sell opens short; positions never net; close-all closes bots
TERM-26 | TODO | High | Demo close at entry price on price outage; partial-close parsing flaws
TERM-27 | TODO | High | Demo forex conversion frozen at entry; failure defaults to 1; unknown margin 0
TERM-28 | TODO | High | Demo state changes non-transactional; in-process lock only
TERM-29 | TODO | Medium | Scientific-notation step/tick breaks rounding
TERM-30 | TODO | Medium | Exchange filters incomplete; invented fallbacks; ZILLUSDT typo
TERM-31 | TODO | Medium | Binance amend route unvalidated
TERM-32 | TODO | Medium | Forex preview maths: cross pairs, drifting pip stops, pip defaults, risk mismatch
TERM-33 | TODO | Medium | OrderForm sizing semantics and stale PnL-mode stops
TERM-34 | TODO | Medium | Close-50% can close 100%
TERM-35 | TODO | Medium | Terminal display/history maths errors
TERM-36 | TODO | Medium | Read caches never invalidated; credential-blind keys
TERM-37 | TODO | Medium | Polling races; error-emptying misread as position closed
TERM-38 | TODO | Medium | Chart drag SL/TP clamped to entry, stale leg re-sent
TERM-39 | TODO | Medium | AI apply-to-form stale/unvalidated levels; seeding artefacts
TERM-40 | TODO | Medium | Terminal journaling/notification misstates fills
TERM-41 | TODO | High | Price-alert checker duplicates notifications
TERM-42 | TODO | Medium | Price alerts level-triggered, unvalidated, consumed before delivery
TERM-43 | TODO | Medium | Alert symbol mapping invents symbols; basis switching; starvation; races
TERM-44 | TODO | Medium | Alert toast socket never connects from Terminal
TERM-45 | TODO | Low | OANDA practice/live defaulting and connection-test side effects
TERM-46 | TODO | Low | Demo account shape misleading; no quantity constraints
TERM-47 | TODO | Low | Error surfaces discard exchange codes; clock-offset rejections
TERM-48 | TODO | Likely/High | Binance margin-type success treated as error
TERM-49 | TODO | Likely/High | OANDA close result misparsed; protection rejection reported success
TERM-50 | TODO | Likely/High | OANDA close without side sends both sides
TERM-51 | TODO | Likely/Medium | Sibling SL/TP survives after other leg triggers
TERM-52 | TODO | Likely/Medium | OANDA amend replacement can lose original order
TERM-53 | TODO | Likely/Medium | Binance close rounds to zero / leaves dust after protection deleted
TERM-54 | TODO | Likely/Medium | OANDA dependent SL/TP orders listed as ordinary cancellable orders
DASH-01 | TODO | Critical | Demo-forex TP/SL edits sent to live OANDA
DASH-02 | TODO | Critical | Close-position has no side/qty/account identity
DASH-03 | TODO | Critical | Forex bot trades cannot be recorded (BotTrade enum)
DASH-04 | TODO | Critical | Mode switch writes previous mode snapshot into new mode cache
DASH-05 | TODO | Critical | Demo/live switch displays previous account's money as new account
DASH-06 | TODO | Critical | Editing only TP or only SL deletes other protection (dashboard path)
DASH-07 | TODO | Critical | Binance close/protection cancels before proving success (dashboard path)
DASH-08 | TODO | High | Equity curve and change % materially wrong
DASH-09 | TODO | High | PnL calendar mixes modes/accounts and three timezones
DASH-10 | TODO | High | Goal/Closed PnL truncated, mixed, currency-unsafe, fee-excluding
DASH-11 | TODO | High | History duplicates trades; opening fills shown as closed
DASH-12 | TODO | High | Crypto history includes forex bot trades
DASH-13 | TODO | High | Errors swallowed into false zero/empty; hero skeletons forever
DASH-14 | TODO | High | Overlapping polls overwrite newer data; no timeout
DASH-15 | TODO | High | Close-all unsafe with duplicates/partial failure
DASH-16 | TODO | High | Post-close refresh reads pre-close cache
DASH-17 | TODO | High | Allocation/total silently partial or renormalized
DASH-18 | TODO | High | Demo equity mixes crypto+forex, positions mode-filtered
DASH-19 | TODO | High | History truncation/silent partial data presented complete
DASH-20 | TODO | High | Hero false offline/zero before venue resolves; snapshot never expires
DASH-21 | TODO | Medium | Change % masks wipeouts, explodes near zero base
DASH-22 | TODO | Medium | Garage "Still Need" ignores negative PnL
DASH-23 | TODO | Medium | Winrate counts partial closes, excludes breakeven, merges sources
DASH-24 | TODO | Medium | Position % is price move, not ROE
DASH-25 | TODO | Medium | Binance liquidation price never mapped; SL/TP first-match
DASH-26 | TODO | Medium | OANDA grouped SL/TP first trade only; mark fallback hides move
DASH-27 | TODO | Medium | Demo dashboard simulation caveats unlabelled
DASH-28 | TODO | Medium | Read caches keyed by user, not credential; disconnect serves cache
DASH-29 | TODO | Medium | Single global active account prefers live over demo
DASH-30 | TODO | Medium | Strategy rows hard-code 1x/BTC/Live-Paper; stale list
DASH-31 | TODO | Medium | BTC benchmark misaligned and flickers
DASH-32 | TODO | Medium | Hidden-tab polling and duplicate signed requests
DASH-33 | TODO | Medium | Sticky misattributed summary error banner
DASH-34 | TODO | Medium | History sort sinks bot trades; row key collisions
DASH-35 | TODO | Medium | Modify modal double-submit and timer leaks (dashboard)
DASH-36 | TODO | Medium | Garage worker error loop, incomplete dispose, a11y
DASH-37 | TODO | Medium | Below-fold Details absent until scroll
DASH-38 | TODO | Low | Dashboard labels and formatting batch
DASH-39 | TODO | Low | Dead legacy dashboard stubs waste requests
DASH-40 | TODO | Low | PnL calendar unbounded load; bot-trades GET writes on poll
SCAN-01 | TODO | High | Failed settings/watchlist load overwrites saved board/watchlist
SCAN-02 | TODO | High | Forex calendar badges drop currency-specific events
SCAN-03 | TODO | High | "% change" is three definitions, unlabelled
SCAN-04 | TODO | High | No RSI/MACD/divergence filtering in live scanner; dead modal layer
SCAN-05 | TODO | Medium | Price sort stale and cross-currency meaningless
SCAN-06 | TODO | Medium | Drag reorder in sorted/filtered view; setState side effects
SCAN-07 | TODO | Medium | Saved-card load silently destroys data then persists it
SCAN-08 | TODO | Medium | Crypto quote failures invisible; request volume risk
SCAN-09 | TODO | Medium | Candle fetches unsequenced; state after unmount/mode switch
SCAN-10 | TODO | Medium | CoinChartModal bias, chart crash, precision
SCAN-11 | TODO | Medium | CoinDetail symbol, pct, AI staleness, fake-success save
SCAN-12 | TODO | Medium | AI analysis maths/timeframe mapping (scanner-adjacent)
SCAN-13 | TODO | Medium | Dead divergence code pivot misalignment
SCAN-14 | TODO | Medium | Flat-market RSI = 100 everywhere
SCAN-15 | TODO | Medium | Indicator warmup honesty in frontend utils
SCAN-16 | TODO | Medium | Forex data staleness, bucket alignment, truncation, fabricated spread
SCAN-17 | TODO | Medium | Instruments DST, fabricated metadata, ZILLUSDT
SCAN-18 | TODO | Medium | Drawings/watchlist/settings endpoint data-loss races
SCAN-19 | TODO | Medium | Position calculator margin/fees/direction/leverage default
SCAN-20 | TODO | Medium | Scanner canvas fake volume, NaN blanking, resize, formatting
SCAN-21 | TODO | Low | Forex search "gold" finds nothing; crypto search replace flaw
SCAN-22 | TODO | Low | Zoom store device-bound and lossy
SCAN-23 | TODO | Low | Zoom stepping from non-step values skips steps
SCAN-24 | TODO | Low | Calendar badge shows highest-impact, not soonest
SCAN-25 | TODO | Low | Market-data provider timeout/caps/timeframe fallback
IND-01 | TODO | High | NOT of warmup/null evaluates true
IND-02 | TODO | High | Logic/SMC booleans fabricate 0/1 from bar 0 during warmup
IND-03 | TODO | High | SMC_SWEEP direction parameter ignored
IND-04 | TODO | High | Bollinger Bands builtin silently returns upper band only
IND-05 | TODO | High | MACD builtin silently returns histogram only
IND-06 | TODO | High | Stochastic builtin returns %D-like series, %K mislabelled
IND-07 | TODO | High | Stoch RSI returns %D only with nonstandard k=14
IND-08 | TODO | High | Ichimoku senkou spans unshifted
IND-09 | TODO | High | Indicator cache-key collisions serve another series' values
IND-10 | TODO | Medium | SMC strategy cache has no TTL and sampled-close key
IND-11 | TODO | High | Supertrend period hidden in UI, unvalidated via API, defaults misstated
IND-12 | TODO | Medium | OBV period shown but ignored; summary fallbacks lie
IND-13 | TODO | High | Zone-output indicators silently always false in strategies
IND-14 | TODO | High | Band-output condition reads upper edge only
IND-15 | TODO | High | Boolean cross_above/cross_below thresholds can never fire
IND-16 | TODO | High | SHIFT_AHEAD indicators save, then break in live use
IND-17 | TODO | Medium | Three inconsistent ATR conventions
IND-18 | TODO | Medium | Flat-market conventions inconsistent across surfaces and Pine
IND-19 | TODO | Medium | structureLookback is a dead parameter; stale swings re-fire
IND-20 | TODO | Medium | Order Block definition over-generates duplicate zones
IND-21 | TODO | Medium | Zones cannot enter/mitigate on creation/confirmation bar
IND-22 | TODO | Medium | Zone rectangles drawn backdated (visual repaint)
IND-23 | TODO | Medium | One bad candle misaligns all SMC series
IND-24 | TODO | Medium | NaN candles permanently poison sliding sums and recursive state
IND-25 | TODO | Medium | Preview ≠ terminal ≠ live bot ≠ backtest values
IND-26 | TODO | Medium | Forex preview volume ~0 breaks volume indicators
IND-27 | TODO | Medium | Pine export pane routing lost
IND-28 | TODO | Medium | Pine export stub/version/mismatch returned as usable script
IND-29 | TODO | Medium | Frontend auto-wiring creates invalid pipelines
IND-30 | TODO | Medium | Stale Pine copied/exported; unsaved-work and delete hazards
IND-31 | TODO | Medium | Indicator validation gaps and unbounded storage
IND-32 | TODO | Medium | isActive flag honoured nowhere
IND-33 | TODO | Medium | Duplicate-name 500 and name-uniqueness race
IND-34 | TODO | Medium | indicators.js sentinel values masquerade as readings
IND-35 | TODO | Likely | Pine ATR/DMI/Supertrend seeding diverges from JS
IND-36 | TODO | Likely | Pine highest/lowest/sum expanding-window warmup divergence
IND-37 | TODO | Likely | Pine math.min/max ignore na vs JS null propagation
IND-38 | TODO | Likely | Pine flat-market na vs JS neutral values
IND-39 | TODO | Likely | Pine EMA/RMA na-gap handling vs JS skip-and-carry
IND-40 | TODO | Low | Indicator preview/rendering polish defects
BT-01 | TODO | High | Automated backtest has no liquidation/margin-call model
BT-02 | TODO | High | No funding fees in automated backtest
BT-03 | TODO | High | Execution costs incomplete: maker/taker, partial fills, depth, tick/step/min-notional, borrow/swap
BT-04 | TODO | High | Forex backtest conversion uses today's rate; fees unconverted
BT-05 | TODO | Medium | Stats silently truncate at 5,000 trades
BT-06 | TODO | Medium | Final forced close does not update drawdown/peak
BT-07 | TODO | Medium | Drawdown marking optimistic (close-only, missing exit costs)
BT-08 | TODO | Medium | Daily-limit day attribution broken at PKT midnight; timezone hard-coded
BT-09 | TODO | Medium | Exit-condition fills at signal bar close, entries at next open
BT-10 | TODO | Medium | Single position/symbol, no re-entry on close bar, signal TF cap diverges from live
BT-11 | TODO | Medium | Warmup can trade pre-range bars
BT-12 | TODO | Medium | Indicator seeding drift and custom-indicator rewriting history
BT-13 | TODO | Medium | Incomplete final candle treated as closed
BT-14 | TODO | Medium | Long ranges silently test only earliest chunk; gaps undetected
BT-15 | TODO | Medium | Queued run uses edited strategy, not snapshot
BT-16 | TODO | Medium | One-run-per-user race; in-memory job state stuck running
BT-17 | TODO | Low | Dead/misleading backtest config and defaults overriding live settings
BT-18 | TODO | Medium | Invalid SL/TP dropped, trade proceeds unprotected; R excludes fees
BT-19 | TODO | Medium | Cached indicator snapshots mutated across branches/timeframes
BT-20 | TODO | High | Manual replay has no fees/spread/slippage/funding
BT-21 | TODO | High | Replay SL/TP fill exactly at level even on gaps
BT-22 | TODO | High | Replay has no margin/equity/liquidation constraint
BT-23 | TODO | High | Replay timeframe switching dodges stops
BT-24 | TODO | Medium | Replay forex cross conversion wrong; drag labels ignore lots/FX
BT-25 | TODO | Medium | Replay checkpoint race corrupts equity; equity definitions disagree
BT-26 | TODO | Medium | Backend trusts client replay PnL/equity; no idempotency
BT-27 | TODO | Low | Replay state/UX defects
JRNL-01 | TODO | Critical | Same symbol/side entries double-count same position
JRNL-02 | TODO | Critical | Binance close attribution not linked to position
JRNL-03 | TODO | Critical | Bybit close uses first record quantity as total entry quantity
JRNL-04 | TODO | High | Truncated fill/income fetches finalise partial closes
JRNL-05 | TODO | High | Income fallback sums all symbol income since entry
JRNL-06 | TODO | High | Funding omitted from crypto journal PnL
JRNL-07 | TODO | High | Partial closes invisible until flat, then aggregated/backdated
JRNL-08 | TODO | High | orderId uniqueness collides across venues/sources
JRNL-09 | TODO | High | Exit screenshot attaches to newest same-symbol open trade
JRNL-10 | TODO | High | Screenshot references can point at/delete another user's file
JRNL-11 | TODO | High | Journal list truncates at 100, older entries unreachable
JRNL-12 | TODO | High | Bot mirroring misses old trades and starves; terminal sync window too small
JRNL-13 | TODO | High | Manual PnL and R wrong for non-account-currency forex
JRNL-14 | TODO | Medium | Inconsistent/forged journal trades accepted; source forgeable
JRNL-15 | TODO | Medium | Auto entries editable then overwritten; closed bot entries ignore corrections
JRNL-16 | TODO | Medium | R multiple corrupted by live SL and stale stored values
JRNL-17 | TODO | Medium | Journal stats misleading
JRNL-18 | TODO | Medium | Stats load unbounded; possible RangeError
JRNL-19 | TODO | Medium | Spot closes never reconcile
JRNL-20 | TODO | Medium | OANDA/demo journal sync gaps
JRNL-21 | TODO | Medium | Close-reason misclassification
JRNL-22 | TODO | Medium | Screenshot upload abuse, orphans, weak validation
JRNL-23 | TODO | Low | Journal UI/date/chart defects
CHAL-01 | TODO | Critical | Challenge SL/TP never execute
CHAL-02 | TODO | Critical | Pass/fail/drawdown ignore unrealised equity
CHAL-03 | TODO | Critical | No margin/balance/size/liquidation constraint
CHAL-04 | TODO | High | Pass beats earlier failure/expiry; post-deadline closing allowed
CHAL-05 | TODO | High | Rules retroactively editable after pass/fail
CHAL-06 | TODO | High | Pending limits fill after challenge ended
CHAL-07 | TODO | High | Limit fills poll-dependent; wicks missed, gaps fill at limit
CHAL-08 | TODO | High | Daily drawdown is net UTC realised PnL, evadable and misdated
CHAL-09 | TODO | High | Total drawdown trailing realised, not static as labelled; unrealised ignored
CHAL-10 | TODO | Medium | Pre-start/future trading allowed; daily series disagrees
CHAL-11 | TODO | Medium | No costs; last-price fills with stale cache
CHAL-12 | TODO | Medium | Recalc writes on every GET; races overwrite status
CHAL-13 | TODO | Medium | Placement not transactional/idempotent
CHAL-14 | TODO | Medium | Frontend/backend limit comparisons disagree at exactly-at-limit
CHAL-15 | TODO | Low | Challenge UI and model defects
AI-01 | TODO | High | /api/ai/analyze bypasses free-pool quota
AI-02 | TODO | High | Chat quota check-then-consume race; failures free; DB errors fail open
AI-03 | TODO | High | No AI input caps; cost amplification
AI-04 | TODO | High | Stored API key sent to arbitrary override base URL
AI-05 | TODO | Medium | Saved AI key cannot be cleared
AI-06 | TODO | High conditional | Localhost SSRF and misleading Ollama support
AI-07 | TODO | Medium | SSRF guard does not cover redirects; HTTP providers allowed
AI-08 | TODO | Medium | Legacy AI keys raw to browser, plaintext at rest
AI-09 | TODO | Medium | Provider error bodies leak/persist; invalid IDs raw 500
AI-10 | TODO | Medium | Verified badge and provider-selection defects
AI-11 | TODO | Medium | Unbounded provider responses and storage
AI-12 | TODO | High | Proposal sanitization client-only; crafted proposals build raw
AI-13 | TODO | High | Unsafe AI risk values allowed; summary misclaims stop
AI-14 | TODO | High | Edit-target heuristics cause accidental overwrites
AI-15 | TODO | High | Stale proposal cards buildable; silent rollback under running bot
AI-16 | TODO | Medium | Normalizer silently changes proposal semantics
AI-17 | TODO | Medium | Numeric coercion and cross-field validation gaps in proposals
AI-18 | TODO | Medium | Symbol cleaning invents pairs; summaries contradict blocks
AI-19 | TODO | Medium | No Build idempotency; mode mismatches save under wrong venue
AI-20 | TODO | High/Medium | Prompt-injection and undisclosed provider fallback
AI-21 | TODO | Medium | AI JSON parsing fragile/inconsistent; quota consumed on parse failure
AI-22 | TODO | High | AI trade levels unvalidated before order form
AI-23 | TODO | High | AI result not bound to symbol/timeframe/time; stale levels apply
AI-24 | TODO | Medium | Indicator maths/context fed to AI wrong
CHART-01 | TODO | High | Older-history/range race merges old-symbol candles into new chart
CHART-02 | TODO | High | Poll merges new symbol into old candles; overlapping polls overwrite newer data
CHART-03 | TODO | High | Prefs/drawings load failure overwrites server state (silent data loss)
CHART-04 | TODO | High | Multiple chart instances share prefs, keyboard handlers, polling, drawing saves
CHART-05 | TODO | High | Drawing backend unvalidated, race-prone, keyed without exchange/category
CHART-06 | TODO | High | Old-format drawings dropped, then permanently overwritten
CHART-07 | TODO | High | Spot chart silently shows futures data; Bybit category ignored
CHART-08 | TODO | High | Chart-type switch loses ENTRY/SL/TP lines; series recreation can strand dead refs
CHART-09 | TODO | High | Custom-indicator and built-in recompute cost per tick
CHART-10 | TODO | High | `forcedTimeframe` is not forced
CHART-11 | TODO | Medium | Candle-change signature misses OHLCV-only updates
CHART-12 | TODO | Medium | Weak candle validation; no fetch abort/timeout
CHART-13 | TODO | Medium | Indicator maths caveats and overstated "matches bot" claim
CHART-14 | TODO | Medium | Heikin Ashi / Baseline / Columns misleading semantics
CHART-15 | TODO | Medium | Screenshot excludes drawings/overlays; filename slash
CHART-16 | TODO | Medium | Drawing interaction: magnet, pan blocking, move distortion, gap time conversion, delete-all
CHART-17 | TODO | Medium | Drawing save reliability and arbitrary image URLs
CHART-18 | TODO | Medium | Forecast / anchored VWAP / regression / position / price-range tool logic
CHART-19 | TODO | Medium | Prefs quirks: dead field, whole-object replace, null coercion, colour regex, timezone, precision
CHART-20 | TODO | Medium | Range presets calendar-based; ALL loads 20k in 26 sequential pages, no cancel
CHART-21 | TODO | Medium | TradeShare creates public link without warning/revoke; blank popup and fallback flaws
CHART-22 | TODO | Medium | Dead/disabled controls and keyboard accessibility
CHART-23 | TODO | Low/Likely | Indicator pane lifecycle and stale custom indicators
CHART-24 | TODO | Low/Likely | Legend values and forex volume indicators
CHART-25 | TODO | Low/Likely | Drawing hit-test staleness and fixed-pixel annotations
CHART-26 | TODO | Low/Likely | TradeShare linkRef not reset when trade prop changes
CHART-27 | TODO | Low | Continuous rAF/clock/SVG rebuild cost per instance
CHART-28 | TODO | Medium | Strategy-block spec duplicated three ways (AI 37/51, backend third copy)
AFF-01 | TODO | High | Self-referral trivial; link attribution has no self-check
AFF-02 | TODO | High | Attribution stolen/reset indefinitely; stale localStorage promo hijacks
AFF-03 | TODO | High | `recordPayment` converts attribution before validating amounts
AFF-04 | TODO | High | Payout recording non-atomic, double-pays under concurrency/retry
AFF-05 | TODO | High | Refund/reversal after payout: no clawback, discount stays consumed
AFF-06 | TODO | High | Share cards unverified, permanent, indexable, no revoke
AFF-07 | TODO | High | Share storage abuse into primary Mongo
AFF-08 | TODO | High | Referral + affiliate double-dip, no shared first-purchase claim
AFF-09 | TODO | Medium | Commission/payment input trust, currency mixing, optional paymentId, webhook replay
AFF-10 | TODO | Medium | Suspended affiliates still accrue and get paid; discount still promised
AFF-11 | TODO | Medium | Expiry not enforced on read paths
AFF-12 | TODO | Medium | Cookie precedence, persistence, stuffing, click counting
AFF-13 | TODO | Medium | Slug/coupon edits break shared assets; predictable coupons, enumeration
AFF-14 | TODO | Medium | Application races, duplicates, reapply/captcha gaps
AFF-15 | TODO | Medium | Dashboard token permanent bearer credential in URL; excess identifiers
AFF-16 | TODO | Medium | Silent truncation and unbounded admin/dashboard lists
AFF-17 | TODO | Medium | Marketing promises vs implementation; no admin payment controls
AFF-18 | TODO | Medium | Pricing display maths and saved-code race
AFF-19 | TODO | Medium | Share origin/host-header trust; PNG polyglot validation
AFF-20 | TODO | Medium | Chat P&L-share removal silent regression
AFF-21 | TODO | Low | Rate cap mismatch and empty-string rate editing
AFF-22 | TODO | Low | Metrics semantics: owed includes pending, conversions after refund, currency formatting
AFF-23 | TODO | Low | Frontend slug check guard and slugify mismatch
AFF-24 | TODO | Low | Approve/payout subset and duplicate-id handling
AFF-25 | TODO | Low | Share id collision 500, heldSeconds snapshot drift, BOM files
AFF-26 | TODO | Low | Maintenance per-instance and env vars missing from render.yaml
AFF-27 | TODO | Likely | Attribution cookie Secure flag through proxy
AFF-28 | TODO | Likely | Coupon apply save-after-convert race
AFF-29 | TODO | Likely | Share host-header cache poisoning; plain-HTTP proxy carries affiliate/share traffic
