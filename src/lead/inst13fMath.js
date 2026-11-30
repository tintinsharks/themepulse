// Pure math & filtering helpers for SEC 13F institutional accumulation / distribution
// centered on quarterly 13F net % share change (up or down) + tape confirmation.

import { isOperatingEquity } from "./math.js";

/**
 * Classifies quarterly 13F net % share change into a visual tone bucket.
 */
export function classify13fTone(netPct) {
  if (typeof netPct !== "number" || !Number.isFinite(netPct)) return "none";
  if (netPct >= 5) return "strong_accum";
  if (netPct >= 1) return "accum";
  if (netPct <= -5) return "heavy_distrib";
  if (netPct <= -1) return "distrib";
  return "flat";
}

/**
 * Formats signed net share counts compactly (+383.7M, -12.4M, +450K).
 */
export function format13fShares(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(abs >= 100e6 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(abs >= 100e3 ? 0 : 1)}K`;
  return `${sign}${Math.round(abs)}`;
}

/**
 * Extracts normalized 13F sponsorship + tape footprint fields from a pipeline stock object.
 */
export function extract13fMetrics(stock) {
  if (!stock || typeof stock !== "object") return null;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const netPct = num(stock.inst_net_change_pct);
  const ownPct = num(stock.inst_own_pct);
  const transPct = num(stock.inst_trans_pct);
  const holders = num(stock.inst_holder_count);
  const newHolders = num(stock.inst_new_holders);
  const netShares = num(stock.inst_net_share_change);
  const top10Pct = num(stock.inst_top10_concentration);
  const udv20 = num(stock.udv20);
  const pp30 = num(stock.pp_count_30d);
  const insiderCluster = stock.insider_cluster_buy === true;

  if (netPct == null && ownPct == null && transPct == null && !insiderCluster) return null;

  return {
    netPct,
    netShares,
    ownPct,
    transPct,
    holders,
    newHolders,
    newFundPct: holders > 0 && newHolders != null ? +((newHolders / holders) * 100).toFixed(1) : null,
    top10Pct,
    quarter: typeof stock.inst_current_quarter === "string" && stock.inst_current_quarter ? stock.inst_current_quarter : null,
    filingDate: typeof stock.inst_latest_filing === "string" && stock.inst_latest_filing ? stock.inst_latest_filing : null,
    udv20,
    pp30,
    insiderCluster,
    insiderBuyers: num(stock.insider_unique_buyers_90d),
    insiderBuyUsd: num(stock.insider_buy_value_90d_usd),
    tone: classify13fTone(netPct),
  };
}

/**
 * Filters and ranks stocks by 13F quarterly net % share change.
 *
 * @param {Array<object>} stocks - array of pipeline stock objects
 * @param {object} opts
 * @param {"up"|"down"|"all"} [opts.direction="up"] - accumulating, distributing, or both
 * @param {boolean} [opts.leadersOnly=false] - require RS >= 80, price >= $5, ADV >= $10M
 * @param {number} [opts.minFunds=0] - optional minimum 13F holder count
 * @param {(s: object) => boolean} [opts.predicate] - optional extra filter (ADR, No Health, etc.)
 * @returns {{ rows: Array<object>, counts: { up: number, down: number, all: number }, quarter: string|null }}
 */
export function build13fRows(stocks, { direction = "up", leadersOnly = false, minFunds = 0, predicate = null } = {}) {
  const base = [];
  let quarter = null;

  for (const s of Array.isArray(stocks) ? stocks : []) {
    if (!s?.ticker) continue;
    if (!isOperatingEquity(s)) continue;
    const netPct = typeof s.inst_net_change_pct === "number" && Number.isFinite(s.inst_net_change_pct)
      ? s.inst_net_change_pct
      : null;
    if (netPct == null) continue;
    if (predicate && !predicate(s)) continue;
    if (minFunds > 0 && (s.inst_holder_count ?? 0) < minFunds) continue;
    if (leadersOnly) {
      const px = s.px_live ?? s.close ?? s.price ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      if ((s.rs_rank ?? 0) < 80 || px < 5 || adv < 10e6) continue;
    }
    const m = extract13fMetrics(s);
    if (!quarter && m?.quarter) quarter = m.quarter;
    base.push({ stock: s, ticker: s.ticker, netPct, ...m });
  }

  let up = 0;
  let down = 0;
  for (const r of base) {
    if (r.netPct > 0) up++;
    else if (r.netPct < 0) down++;
  }

  const filtered = base.filter((r) => {
    if (direction === "up") return r.netPct > 0;
    if (direction === "down") return r.netPct < 0;
    return true;
  });

  filtered.sort((a, b) => {
    if (direction === "down") {
      return a.netPct - b.netPct || (b.stock.rs_rank ?? 0) - (a.stock.rs_rank ?? 0) || a.ticker.localeCompare(b.ticker);
    }
    return b.netPct - a.netPct || (b.stock.rs_rank ?? 0) - (a.stock.rs_rank ?? 0) || a.ticker.localeCompare(b.ticker);
  });

  return {
    rows: filtered,
    counts: { up, down, all: base.length },
    quarter,
  };
}
