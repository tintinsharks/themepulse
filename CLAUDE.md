# ThemePulse Frontend

## Overview
Vite + React 18 single-page dashboard for CAN SLIM / momentum growth stock research, deployed on Vercel at `themepulse.vercel.app`. Visualizations are pure CSS + inline SVG (no charting library dependency).

## Repos
- **Frontend**: `tintinsharks/themepulse` (this repo)
- **Pipeline**: `tintinsharks/stock-pipeline` (Python pipeline pushing `public/dashboard_data.json` and `public/data/*.json` via GitHub Actions)

## Architecture
- **Root app**: `src/App.jsx` (~750 lines) — theme context (ARIA dark/light + zoom), pipeline data loading (`useDashboardData`), URL + `localStorage` view/ticker sync, topbar navigation (5 tabs + `⚡ COCKPIT` + `⌘K`), `<CommandPalette />`, `<FocusCockpitDrawer />`, `<AlertsBell />`, and `<ChartPanelInline />`.
- **Primary views**: Five top-level tabs switched via topbar (`BRIEF`, `IBD SHEET`, `QQQ`, `SCANNER`, `OPTIONS`) orchestrated by `src/LeadershipView.jsx` alongside the sticky resizable chart pane (`src/components/ChartPanelInline.jsx` + `DailyChartSVG.jsx` + `EarningsBox.jsx`), plus the slide-over **`⚡ COCKPIT`** execution drawer and **`Cmd/Ctrl+K`** command palette:
  - `src/lead/Brief.jsx` (lazy-loaded) — Unified Daily Brief workspace (`Live Tape` with `MarketBreadthCard` + `ZangerBriefSection` + `BreakoutFollowThroughCard` + `SignalAttributionCard`, `Desk Brief`, and `Theme Rotation` + `ChangesPanel`).
  - `src/lead/IbdSheetView.jsx` (lazy-loaded) — ThemePulse 50 newspaper spread with `IbdMiniChartSVG`, persisted screen mode (`tp-ibd-mode`) / timeframe (`tp-ibd-tf`), paper mode, AI Desk Note (`AiDeskNotePanel`), and collapsible leaderboard when the side chart is open.
  - `src/lead/QqqPanel.jsx` (lazy-loaded) — Nasdaq-100 / QQQ internals, breadth trend, intraday predictor, options bias & price ladder.
  - `src/lead/Scanner.jsx` (lazy-loaded) — Live scanner (Elite RS, 30m Pivot, EP/BGU, Green-on-Red Tape, ADR 5%+ Liquid, ticker/theme filters & CSV/TV export).
  - `src/lead/OptionsPanel.jsx` (lazy-loaded) — Directional options playbook, persisted horizon (`tp-options-horizon`), budget optimizer, Equity-to-Options Risk Bridge (`tp-quick-risk-usd`), and unusual flow scanner.
  - `src/lead/FocusCockpitDrawer.jsx` (lazy-loaded) — Slide-over **`⚡ COCKPIT`** drawer closing the execution loop: `Focus ⚡` (live LOD stop/risk + order plan), `Lists` (Portfolio / Watchlist / Flagged), `Alerts` (custom Pivot / Stop / ORH + Web Audio chime), and `Journal` (Schwab Realized Gain/Loss CSV import + Minervini post-analysis).
  - `src/components/CommandPalette.jsx` — Keyboard-driven `Cmd/Ctrl+K` quick switcher across all ~2,943 tickers, top-level views, and cockpit/theme actions.
  - `src/lead/core.jsx` — Shared data hooks (`useJson` with in-memory/in-flight cache), market gate, index panel, themes/layers boards, stock tables, intraday scan, extended-hours movers, ticker flags.
- **Pure math & data modules (Phase 1–3, zero React/DOM deps)**:
  - `src/lead/math.js` — Equity universe purification (`isOperatingEquity`, `isStaleBar`), null-EPS scoring, rebalanced RS weighting (`3m/6m/1m/1y`), ZVR/RVol curve, Weinstein stages, EMA ATR extensions, risk position sizing, `computeLayerDayFlow`, tiers, and Zanger / A+ setup scoring.
  - `src/lead/epBguMath.js` — Day-0 EP/BGU classification, fresh ER catalyst detection, and PEG / Delayed-Entry consolidation gating.
  - `src/lead/followThrough.js` — Intraday breakout follow-through & squat detection.
  - `src/lead/signalLedgerMath.js` — Daily signal ledger, T+1/5/10/20 forward-return & SPY-excess attribution, regime gating, and Apex evidence summaries.
  - `src/lead/patternMath.js` — Geometric chart pattern & exact pivot-price detection (`VCP`, `HTF`, `FLAT TOP`/`BULL FLAG`, `CUP & HANDLE`) and `computeIntradayRsImpulse`.
  - `src/lead/scannerMath.js` & `src/lead/pivot30mMath.js` — Elite RS / ADR 5%+ classifiers and 30m opening range / floor pivot / CPR analytics.
  - `src/lead/ibdSheetMath.js`, `src/lead/nextLeadersMath.js`, `src/lead/gotoAnalysis.js`, `src/lead/briefLive.js` — IBD 50 metadata, O'Neil/Minervini/Ryan Next Leaders + ANTS/3WT OHLC signals, Go-To analysis, live portfolio pulse, and headline freshness filtering.
  - `src/lead/optionsMath.js` & `src/lead/qqqMath.js` — Option chain analytics / budget optimizer / unusual flow, and NDX/QQQ internals / price ladder.
  - `src/components/breadthChartMath.js` — Cumulative A/D, McClellan oscillator/summation, MA breadth, and Stockbee 4% thrust series.
  - `src/components/commandPaletteMath.js` — `rankPaletteItems` ticker/action ranking and Equity-to-Options Risk Bridge helpers.
  - `src/wheelTrades.js` — Schwab Realized Gain/Loss CSV parsers (`parseSchwabRealized`, `parseSchwabAllRealized`), Minervini post-analysis KPIs, custom alert evaluation (`above`/`below`/`orh`), and order-plan formatting.
  - `src/liveQuotes.js`, `src/indicators.js`, `src/utils.js`, `src/styles.js`, `src/hooks/useUserData.js`, `src/hooks/useLiveQuotes.js` — Freshness-aware live quote store (`quoteStore`), Wilder RSI/EMA/MACD indicators, ET clock / U-shaped RVol curve, ARIA theme palettes, and userdata sync.
- **Styling**: 100% inline styles with `ARIA_DARK` / `ARIA_LIGHT` React context (`useAriaTheme()`).

## Data & Caching Flow
```
stock-pipeline (GitHub Actions)
  → public/dashboard_data.json + public/data/*.json
  → Vite build (scripts/optimize-dashboard-data.mjs via vite.config.js) emits:
      dist/data/dashboard_core.json  (columnar stocks, unused fields stripped, EPS pre-baked)
      dist/data/fundamentals.json    (per-ticker quarters/annual, lazy-hydrated after first paint)
  → Vercel serves static JSON with Cache-Control: public, max-age=60, stale-while-revalidate=300
  → Frontend fetches /data/dashboard_core.json first (fallback: /dashboard_data.json) with { cache: "no-cache" }

Vercel Serverless Functions (api/) — 8 functions (4 free slots under Vercel Hobby's 12-function cap):
  - api/auth.js           — GET status check + POST PIN → 30-day HMAC Bearer token (requires TP_PIN + TP_SESSION_SECRET)
  - api/live.js           — Real-time quotes + news/fundamentals (Finviz Elite / FMP, Bearer-gated)
  - api/ohlc.js           — Historical 30m/daily/weekly OHLC bars (single & batch tickers=, FMP, Bearer-gated)
  - api/earnings.js       — Per-ticker earnings history/estimates (Bearer-gated)
  - api/userdata.js       — Upstash Redis persistence for lists, flags, customAlerts, journal & signal ledger (Bearer-gated; RVOL_SCANNER_TOKEN for pm/ah-movers POST)
  - api/market-quality.js — Market Quality Terminal scoring (used by MarketBreadthCard & public/terminal.html, Bearer-gated)
  - api/options.js        — Live Cboe/Yahoo options chains, 25–65 DTE swing OPEX & multi-ticker unusual flow scan (Bearer-gated)
  - api/brief-why.js      — On-demand Gemini Flash + Google Search synthesis for AI Desk Note & 50-mover explanations (Bearer-gated)
```

## Commands
```bash
# Dev server (proxies /api/* to https://themepulse.vercel.app)
npm run dev

# Lint (no-undef, react-hooks/rules-of-hooks, exhaustive-deps, no-unused-vars)
npm run lint

# Unit tests (Node built-in test runner, zero extra deps — test/*.test.js)
npm test

# Production build (runs lint + Vite build + dist/data/{dashboard_core,fundamentals}.json split)
npm run build

# Audit chain_taxonomy.json for dead curated tickers / overlaps / thin layers (--prune-dead to clean)
npm run audit:taxonomy

# Dual-Engine Confluence Scan CLI (Theme Tail-Wind × Breakout & Setup Engine; --offline, --mode apex|dual|breakout|coiled, --json)
npm run scan:confluence

# ATR Alpha Studio CLI (ATR multiples above 1M/3M/6M/12M low — Group Alphas vs Tight Power vs Weak Peers)
npm run scan:atr
```

## Test Suite
Node's built-in test runner (`node --test`) covers all pure math, API, and workflow modules in `test/*.test.js` with zero extra test dependencies:
- **Core / Phase 1**: `leadMath.test.js`, `universeFilter.test.js`, `epBguMath.test.js`, `liveQuotes.test.js`, `liveApi.test.js`, `utils.test.js`, `zangerScan.test.js`, `dashboardCodec.test.js`, `confluenceMath.test.js`, `atrStrengthMath.test.js`
- **Cockpit, Attribution & Alpha / Phase 2**: `focusCockpit.test.js`, `wheelTrades.test.js`, `signalLedgerMath.test.js`, `followThrough.test.js`, `pipelineAlpha.test.js`, `marketQuality.test.js`
- **Views, Patterns & UX Power / Phase 3**: `commandPalette.test.js`, `patternMath.test.js`, `rsRotation.test.js`, `breadthChartMath.test.js`, `briefLive.test.js`, `briefWhy.test.js`, `gotoAnalysis.test.js`, `ibdSheetMath.test.js`, `nextLeadersMath.test.js`, `optionsMath.test.js`, `pivot30mMath.test.js`, `qqqMath.test.js`, `scannerMath.test.js`, `indicators.test.js`

## Key Patterns
- **State & Persistence**: Pipeline data loads once via `useDashboardData()` and refreshes every 30 min during pipeline windows. User lists, custom alerts, and journal trades sync via `/api/userdata` with localStorage offline cache; ticker flags sync via `/api/userdata?scope=flags`.
- **Hooks Ordering**: Keep ALL React hooks strictly above conditional early returns (`if (data.loading)`, `if (!open)`, etc.) to avoid React error #310.
- **Error Boundaries**: `ErrorBoundary` wraps both `AppMain` and `LeadershipView` and surfaces the failing component name (preserved in prod via `esbuild.keepNames: true` in `vite.config.js`).
- **Lint Guardrails**: `eslint.config.js` enforces `no-undef` and `react-hooks/rules-of-hooks` as errors, plus `react-hooks/exhaustive-deps` and `no-unused-vars` as warnings.
