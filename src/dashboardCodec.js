// Pure zero-DOM codec for build-time splitting and runtime hydration of
// dashboard_data.json.
//
// Motivation: public/dashboard_data.json is ~14 MB raw (~2.5 MB gzip) because
// 2,966 stock objects repeat ~155 JSON keys and embed full quarterly/annual
// financial arrays (~3.4 MB) plus 29 fields unused by the frontend (~1.5 MB).
//
// At Vite build time (scripts/optimize-dashboard-data.mjs), we emit two static
// artifacts into dist/data/ without touching public/dashboard_data.json:
//   1. /data/dashboard_core.json  — columnar stocks table (unused keys +
//      quarters/annual stripped, EPS rating & latest-quarter scalars pre-baked)
//      ~4.3 MB raw / ~1.1 MB gzip (69% smaller parse, 55% smaller transfer).
//   2. /data/fundamentals.json    — per-ticker { q, a } arrays, streamed in
//      the background right after first paint and merged immutably.

import { withEpsRating } from "./lead/math.js";

/**
 * Stock keys present in pipeline output that are not referenced anywhere in
 * src/, api/, public/*.html, or scripts/*.mjs.
 */
export const UNUSED_STOCK_KEYS = new Set([
  "rs_line_pct_from_high",
  "sma_8w",
  "touches_8w_15w",
  "atr_to_50",
  "rsl_vs_hi",
  "dist_200sma_atrx",
  "trend_base",
  "ema8_pct",
  "ema_open",
  "cml_green",
  "cml_r2",
  "consol_days",
  "insider_trans_pct",
  "dvol_accel",
  "dvol_wow_chg",
  "revenue_estimated_fmt",
  "adv_pct_90d",
  "price_pct_90d",
  "insider_buy_count_90d",
  "insider_net_usd_90d",
  "last_earnings_actual_eps",
  "last_earnings_estimate_eps",
  "last_earnings_estimate_revenue",
  "inst_late_holders",
  "inst_total_shares_held",
  "short_ratio",
  "peg_pattern",
  "peg_gap_hold",
  "insider_last_buy_date",
]);

/**
 * Split a raw dashboard_data.json object into:
 *   - core: compact payload with columnar `stocks: { _cols, _rows }`
 *   - fundamentals: `{ last_run, tickers: { [SYM]: { q?, a? } } }`
 */
export function encodeDashboardSplit(raw, options = {}) {
  const { stripUnused = true, precomputeEps = true } = options;
  if (!raw || typeof raw !== "object") {
    throw new Error("encodeDashboardSplit expects a dashboard_data object");
  }

  const rawStocks = Array.isArray(raw.stocks) ? raw.stocks : [];

  // Pre-bake canonical EPS ratings before stripping quarters/annual so first
  // paint has identical ratings with zero flicker before fundamentals.json lands.
  let ratedByTicker = null;
  if (precomputeEps && rawStocks.length > 0) {
    const stockMap = {};
    for (const s of rawStocks) {
      if (s && s.ticker) stockMap[s.ticker] = s;
    }
    ratedByTicker = withEpsRating(stockMap);
  }

  const fundamentalsTickers = {};
  const colSet = new Set();
  const preparedStocks = new Array(rawStocks.length);

  for (let i = 0; i < rawStocks.length; i++) {
    const s = rawStocks[i];
    if (!s || typeof s !== "object") {
      preparedStocks[i] = {};
      continue;
    }

    const q = Array.isArray(s.quarters) && s.quarters.length > 0 ? s.quarters : null;
    const a = Array.isArray(s.annual) && s.annual.length > 0 ? s.annual : null;
    if (s.ticker && (q || a)) {
      const entry = {};
      if (q) entry.q = q;
      if (a) entry.a = a;
      fundamentalsTickers[s.ticker] = entry;
    }

    const out = {};
    for (const [k, v] of Object.entries(s)) {
      if (k === "quarters" || k === "annual") continue;
      if (stripUnused && UNUSED_STOCK_KEYS.has(k)) continue;
      if (v === undefined || v === null) continue;
      out[k] = v;
      colSet.add(k);
    }

    // Preserve lightweight scalars that math.js falls back to quarters[0] for
    // so revenue gates & recent-ER badges are exact on frame 1.
    if (q) {
      const q0 = q[0];
      if (out.last_earnings_actual_revenue == null && q0?.revenue != null) {
        out.last_earnings_actual_revenue = q0.revenue;
        colSet.add("last_earnings_actual_revenue");
      }
      if (q0?.report_date && q0.report_date !== out.last_earnings_surprise_date) {
        out._q0_report_date = q0.report_date;
        colSet.add("_q0_report_date");
      }
    }

    // Attach pre-baked EPS rating metadata when available.
    const rated = ratedByTicker && s.ticker ? ratedByTicker[s.ticker] : null;
    if (rated && rated.eps_rating != null) {
      out.eps_rating = rated.eps_rating;
      colSet.add("eps_rating");
      if (rated.eps_accel != null) {
        out.eps_accel = rated.eps_accel;
        colSet.add("eps_accel");
      }
      if (rated.eps_tip) {
        out.eps_tip = rated.eps_tip;
        colSet.add("eps_tip");
      }
    }

    preparedStocks[i] = out;
  }

  // Deterministic column order (ticker first for readability & compression).
  const cols = [...colSet].sort((a, b) => (a === "ticker" ? -1 : b === "ticker" ? 1 : a.localeCompare(b)));
  const rows = preparedStocks.map((s) => cols.map((c) => (s[c] === undefined ? null : s[c])));

  const core = {
    ...raw,
    _format: "tp-core-v1",
    stocks: { _cols: cols, _rows: rows },
  };

  const fundamentals = {
    _format: "tp-fundamentals-v1",
    last_run: raw.pipeline_meta?.last_run ?? null,
    tickers: fundamentalsTickers,
  };

  return {
    core,
    fundamentals,
    stats: {
      stockCount: rawStocks.length,
      columnCount: cols.length,
      fundamentalsTickerCount: Object.keys(fundamentalsTickers).length,
    },
  };
}

/**
 * Inflate a columnar `dashboard_core.json` payload back into standard
 * `dashboard_data.json` shape (`stocks: Array<object>`).
 * Passes plain-array payloads through untouched.
 */
export function decodeDashboardCore(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const st = payload.stocks;
  if (Array.isArray(st)) return payload;
  if (!st || !Array.isArray(st._cols) || !Array.isArray(st._rows)) return payload;

  const cols = st._cols;
  const rows = st._rows;
  const nCols = cols.length;
  const stocks = new Array(rows.length);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const obj = {};
    if (Array.isArray(row)) {
      for (let j = 0; j < nCols; j++) {
        const v = row[j];
        if (v !== null && v !== undefined) obj[cols[j]] = v;
      }
    }
    stocks[i] = obj;
  }

  return { ...payload, stocks };
}

/**
 * Immutably merge lazy-loaded fundamentals (`{ tickers: { [SYM]: { q, a } } }`)
 * into a decoded dashboard pipeline object.
 */
export function mergeFundamentals(pipeline, fundamentals) {
  if (!pipeline || !Array.isArray(pipeline.stocks)) return pipeline;
  const byTicker = fundamentals?.tickers;
  if (!byTicker || typeof byTicker !== "object") return pipeline;

  // Guard against merging fundamentals from a mismatched pipeline run.
  const coreRun = pipeline.pipeline_meta?.last_run ?? null;
  const fundRun = fundamentals.last_run ?? null;
  if (coreRun && fundRun && coreRun !== fundRun) return pipeline;

  let changed = false;
  const nextStocks = pipeline.stocks.map((s) => {
    if (!s || !s.ticker) return s;
    const f = byTicker[s.ticker];
    if (!f) return s;
    const hasQ = Array.isArray(f.q) && f.q.length > 0;
    const hasA = Array.isArray(f.a) && f.a.length > 0;
    if (!hasQ && !hasA) return s;
    changed = true;
    const next = { ...s };
    if (hasQ) next.quarters = f.q;
    if (hasA) next.annual = f.a;
    return next;
  });

  if (!changed) return pipeline;
  return { ...pipeline, stocks: nextStocks, _fundamentalsHydrated: true };
}
