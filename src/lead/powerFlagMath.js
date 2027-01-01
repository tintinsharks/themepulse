// Pure Power Flag detector ("Next-BB" high-velocity in-motion flag engine).
// DOM-free so Scanner.jsx, ZangerBriefSection.jsx (Intraday Movers), and
// scripts/intraday-playbook.mjs share the exact same rules and unit tests.
//
// Calibrated from the Dec 29 BB forensic audit:
//   BB sat at $12.95 (+11.7% vs 20d, -3.3% off 52wH, 2DT, ANTIC, RS-DOT,
//   DNA 90/100 A+, $7.6B cap, $190M ADV, ER > 10d) the night before its
//   +11.7% Day-0 BGU breakout — missed by Top Setups / TML (<$10B) and
//   Pullback/VCS (+11.7% above 20d).

import { pinReason, rsLeads } from "./math.js";
import { scoreWinnerDna } from "./winnerDnaMath.js";

export const POWER_FLAG_DEFAULTS = {
  minDnaScore: 75,
  minMcapUsd: 5e9,
  fullSizeMcapUsd: 10e9,
  minAdvUsd: 75e6,
  maxPriorSma20Pct: 15,
  maxTightDryUpSma20Pct: 18,
  dryUpAdrRatio: 0.70,
  dryUp2dtAdrRatio: 0.85,
  dryUpMinRs: 95,
  epMinBurstPct: 20,
  epMinAgo: 3,
  epMaxAgo: 15,
  epMaxPullbackPct: -6.5,
  epMinPp30d: 1,
  epMinUdv20: 1.35,
  minSma20Pct: -2,
  minOff52wPct: -8,
  minErDays: 10,
  excludeHealthcare: true,
};

function toNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function computeCr(s, q) {
  if (q && toNum(q.high) != null && toNum(q.low) != null && q.high > q.low) {
    const px = toNum(q.rthPrice) ?? toNum(q.price);
    if (px != null) return Math.max(0, Math.min(100, ((px - q.low) / (q.high - q.low)) * 100));
  }
  return toNum(s?.cr_pct);
}

/**
 * Evaluate whether a stock qualifies as a Power Flag (DNA A/A+ high-tight coil
 * or live breakout firing directly out of a non-vertical coil).
 */
export function evaluatePowerFlag(s, q = null, zvr = null, opts = {}) {
  const cfg = { ...POWER_FLAG_DEFAULTS, ...(opts || {}) };
  if (!s || !s.ticker) return { qualifies: false, blockedReason: "No stock data" };
  if (pinReason(s)) return { qualifies: false, blockedReason: "Buyout-pinned" };
  if (cfg.excludeHealthcare && s.sector === "Healthcare") {
    return { qualifies: false, blockedReason: "Healthcare excluded" };
  }

  const px = toNum(q?.rthPrice) ?? toNum(q?.price) ?? toNum(s.close) ?? toNum(s.price);
  if (!px || px < 10) return { qualifies: false, blockedReason: "Price < $10" };

  const mcap = toNum(s.market_cap_raw) ?? 0;
  const av = toNum(s.avg_volume_raw) ?? 0;
  const adv = toNum(s.avg_dollar_vol_raw) ?? av * px;
  if (mcap < cfg.minMcapUsd) return { qualifies: false, blockedReason: "Cap < $5B" };
  if (adv < cfg.minAdvUsd) return { qualifies: false, blockedReason: "ADV < $75M" };

  const erDays = toNum(s.earnings_days);
  if (erDays != null && erDays >= 0 && erDays <= cfg.minErDays) {
    return { qualifies: false, blockedReason: `ER in ${erDays}d` };
  }

  // Gate extension on PRIOR close so a stock breaking out LIVE from a <=15% coil
  // stays visible during its breakout session, then rotates off the next day once extended.
  // Tight Dry-Up Exception: allows +15%..+18% above 20d ONLY on RS >= 95 leaders
  // showing extreme 5d volatility dry-up (ADR5/ADR20 <= 0.70) OR a contracting 2DT coil
  // (2DT + ADR5/ADR20 <= 0.85) — catches early Cyber/Tech Power Flags (FTNT/NTSK/OKTA)
  // without admitting loose vertical chases.
  const priorSma20Pct = toNum(s.sma20_pct);
  const liveSma20Pct = s.sma20_lvl > 0 ? ((px / s.sma20_lvl) - 1) * 100 : priorSma20Pct;
  const refSma20Pct = priorSma20Pct ?? liveSma20Pct;
  const is2dt = s.two_day_tight === 1 || s.two_day_tight === true;
  const adr5 = toNum(s.adr5);
  const adr20 = toNum(s.adr20);
  const adrRatio = adr5 != null && adr20 != null && adr20 > 0 ? adr5 / adr20 : null;
  const rsVal = toNum(s.rs_rank) ?? 0;
  const isTightDryUpException = Boolean(
    refSma20Pct != null &&
    refSma20Pct > cfg.maxPriorSma20Pct &&
    refSma20Pct <= cfg.maxTightDryUpSma20Pct &&
    rsVal >= cfg.dryUpMinRs &&
    adrRatio != null &&
    (adrRatio <= cfg.dryUpAdrRatio || (is2dt && adrRatio <= cfg.dryUp2dtAdrRatio))
  );
  if (
    refSma20Pct == null ||
    (refSma20Pct > cfg.maxPriorSma20Pct && !isTightDryUpException) ||
    (liveSma20Pct != null && liveSma20Pct < cfg.minSma20Pct)
  ) {
    return { qualifies: false, blockedReason: "Extended or below 20d SMA" };
  }

  const hi52 = Math.max(toNum(s.hi52_lvl) ?? 0, toNum(q?.yearHigh) ?? 0) || null;
  const off52wPct = hi52 ? ((px / hi52) - 1) * 100 : (toNum(s.off_52w_high) ?? toNum(s.pct_from_high));
  if (off52wPct == null || off52wPct < cfg.minOff52wPct) {
    return { qualifies: false, blockedReason: ">8% off 52w high" };
  }

  const effZvr = toNum(zvr) ?? (toNum(s.rel_volume) > 0 ? s.rel_volume : null);
  const dna = opts.dna ?? scoreWinnerDna(s, q, effZvr);
  if (!dna?.qualifies || (dna.score ?? 0) < cfg.minDnaScore) {
    return { qualifies: false, blockedReason: `DNA < ${cfg.minDnaScore}` };
  }

  const chg = toNum(q?.change) ?? toNum(s.change_pct) ?? 0;
  const cr = computeCr(s, q);
  const pivotPx = toNum(s.guirao_resistance);
  const gapToPivotPct = pivotPx && px > 0 ? ((pivotPx / px) - 1) * 100 : toNum(s.gap_to_res_pct);

  const isAntic = Boolean(
    opts.isAntic ||
    (toNum(s.change_pct) != null && s.change_pct >= -1.2 && s.change_pct <= 1.2 && (toNum(s.ti65) ?? 0) >= 1.05)
  );
  const isRsDot = Boolean(s.rs_line_new_high || (toNum(s.rsl_hi_ago) != null && s.rsl_hi_ago <= 5) || rsLeads(s));
  const hasTight5d = Boolean(adrRatio != null && adrRatio <= 0.85);
  const tightNearPivot = gapToPivotPct != null && gapToPivotPct >= -1 && gapToPivotPct <= 4.5 && (isRsDot || Math.abs(chg) <= 2.2);

  const clearedPivotLive = Boolean(pivotPx && px >= pivotPx && chg >= 1.0 && (effZvr == null || effZvr >= 1.2));
  const strongLiveBo = Boolean(chg >= 2.5 && (effZvr ?? 0) >= 1.3 && (cr ?? 0) >= 70);
  const isBreakingOut = clearedPivotLive || strongLiveBo;
  const isWakingUp = !isBreakingOut && chg >= 1.0 && (cr ?? 0) >= 65 && (effZvr ?? 0) >= 1.2;

  const hasCoil = is2dt || isAntic || hasTight5d || tightNearPivot;
  if (!hasCoil && !isBreakingOut) {
    return { qualifies: false, blockedReason: "No tight flag / coil signal" };
  }

  // EP-FLAG (Episodic / High-Velocity Burst -> First Tight Pause):
  // Stock surged >= +20% within the last 3-15 trading days, is holding tightly
  // within -6.5% of the burst high, and shows real institutional volume (PP30 >= 1 & UDV20 >= 1.35).
  const burst20Pct = toNum(s.burst20_pct);
  const burst20Ago = toNum(s.burst20_ago);
  const burst20Pullback = toNum(s.burst20_pullback);
  const pp30d = toNum(s.pp_count_30d) ?? 0;
  const udv20 = toNum(s.udv20) ?? 0;
  const isEpFlag = Boolean(
    burst20Pct != null &&
    burst20Pct >= cfg.epMinBurstPct &&
    burst20Ago != null &&
    burst20Ago >= cfg.epMinAgo &&
    burst20Ago <= cfg.epMaxAgo &&
    burst20Pullback != null &&
    burst20Pullback >= cfg.epMaxPullbackPct &&
    pp30d >= cfg.epMinPp30d &&
    udv20 >= cfg.epMinUdv20
  );

  const flagTags = [];
  if (isEpFlag) flagTags.push("EP-FLAG");
  if (is2dt) flagTags.push("2DT");
  if (isAntic) flagTags.push("ANTIC");
  if (isRsDot) flagTags.push("RS-DOT");
  if (isTightDryUpException) flagTags.push("VDU-FLAG");
  else if (hasTight5d) flagTags.push("TIGHT-5D");
  if (!flagTags.length && tightNearPivot) flagTags.push("PIVOT");

  const isMidCap = mcap < cfg.fullSizeMcapUsd;
  const status = isBreakingOut ? "BREAKING_OUT" : isWakingUp ? "WAKING_UP" : "COILING";
  const statusLabel = isBreakingOut ? "🚀 BO" : isWakingUp ? "⚡ WAKE" : "🚩 COIL";
  const sizeBadge = isMidCap ? "⚠️ $5–10B · ½ Size" : "$10B+ Full";

  const tipParts = [
    `Power Flag (${statusLabel}) · DNA ${dna.score} (${dna.tier})`,
    flagTags.length ? flagTags.join("+") : null,
    `vs 20d ${refSma20Pct >= 0 ? "+" : ""}${refSma20Pct.toFixed(1)}%`,
    pivotPx ? `Pivot $${pivotPx.toFixed(2)} (${gapToPivotPct != null ? `${gapToPivotPct >= 0 ? "+" : ""}${gapToPivotPct.toFixed(1)}%` : "—"})` : null,
    sizeBadge,
    erDays != null ? `ER ${erDays}d` : null,
  ].filter(Boolean);

  return {
    qualifies: true,
    ticker: s.ticker,
    company: s.company || "",
    sector: s.sector || "",
    theme: s.themes?.[0]?.theme || s.sector || "",
    subtheme: s.themes?.[0]?.subtheme || "",
    px,
    chg,
    cr,
    zvr: effZvr,
    rs: toNum(s.rs_rank) ?? 0,
    adr: toNum(s.adr20) ?? toNum(s.adr_pct) ?? 0,
    mcapRaw: mcap,
    mcapB: +(mcap / 1e9).toFixed(1),
    mcapLabel: s.market_cap || `${(mcap / 1e9).toFixed(1)}B`,
    advLabel: s.avg_dollar_vol || `${Math.round(adv / 1e6)}M`,
    isMidCap,
    sizeBadge,
    dnaScore: dna.score,
    dnaTier: dna.tier,
    dnaTags: dna.tags || [],
    status,
    statusLabel,
    flagTags,
    isEpFlag,
    isVduFlag: isTightDryUpException,
    burst20Pct,
    burst20Ago,
    burst20Pullback,
    pivotPx,
    gapToPivotPct: gapToPivotPct != null ? +gapToPivotPct.toFixed(1) : null,
    priorSma20Pct: +refSma20Pct.toFixed(1),
    liveSma20Pct: liveSma20Pct != null ? +liveSma20Pct.toFixed(1) : null,
    off52wPct: +off52wPct.toFixed(1),
    erDays,
    erDisplay: s.earnings_display || null,
    tip: tipParts.join(" · "),
  };
}

const STATUS_PRI = { BREAKING_OUT: 3, WAKING_UP: 2, COILING: 1 };

/**
 * Build a sorted list of Power Flag candidates across a stock list or stockMap.
 */
export function buildPowerFlagsList(stocksOrMap, { quotes = null, zvrByTicker = null, spyChg = null, opts = {} } = {}) {
  const list = Array.isArray(stocksOrMap)
    ? stocksOrMap
    : Object.values(stocksOrMap || {});
  const out = [];
  for (const s of list) {
    if (!s?.ticker) continue;
    const q = quotes instanceof Map ? quotes.get(s.ticker) : quotes?.[s.ticker] ?? null;
    const zvr = zvrByTicker instanceof Map ? zvrByTicker.get(s.ticker) : zvrByTicker?.[s.ticker] ?? null;
    const res = evaluatePowerFlag(s, q, zvr, opts);
    if (!res.qualifies) continue;
    const vsSpy = spyChg != null && res.chg != null ? +(res.chg - spyChg).toFixed(1) : null;
    out.push({ ...res, vsSpy });
  }
  out.sort((a, b) =>
    (STATUS_PRI[b.status] - STATUS_PRI[a.status]) ||
    (b.dnaScore - a.dnaScore) ||
    (b.rs - a.rs) ||
    (b.chg - a.chg)
  );
  return out;
}
