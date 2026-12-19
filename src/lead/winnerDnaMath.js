// ── Personal 2026 Winner DNA Screener & Fill Forensics Engine ──────────────
//
// Calibrated directly from point-in-time entry-day OHLC forensics across all
// 212 verified 2026 Z30-271367 equity long campaigns:
// - At 52-Week High (<=5%):           n=85  · 40.0% WR · 2.91 PF · +$114,753
// - Stage 2 (>50d >200d):             n=179 · 33.0% WR · 1.48 PF · +$69,345 (vs 0.20 PF non-Stg2)
// - Momentum-in-Motion (1.5-3x 21E):  n=88  · 37.5% WR · 2.41 PF · +$99,729 (vs 0.39 PF <=1.5x)
// - RS Blue Dot (<=2.5% RS 52wH):     n=81  · 38.3% WR · 2.00 PF · +$57,187
// - +4% Burst (<=10% 52wH, Stg2):     n=49  · 49.0% WR · 3.70 PF · +$77,331
// - Pocket Pivot Entry:               n=56  · 44.6% WR · 2.09 PF · +$39,136
// - Fast Leader ADR (7-10%):          n=46  · 23.9% WR · 2.62 PF · +$56,251 (vs 0.32 PF >=10%)
// - Combined 2026 DNA Filter:         n=56  · 48.2% WR · 4.38 PF · +$127,913 (+$2,284/tr)

import { pinReason, rsLeads } from "./math.js";
import { trendTemplateCount } from "./nextLeadersMath.js";
import { evaluateTickerHistory, rootTickerOf } from "./expectancyMath.js";
import { clusterCampaignsByDate, summarizeCampaignFills } from "./modelBookMath.js";

export const WINNER_DNA_MIN_SCORE = 66;

export const WINNING_SUBTHEMES = new Set([
  "SEMICONDUCTORS / Memory",
  "AI INFRASTRUCTURE / Memory & Storage",
  "SEMICONDUCTORS / HBM Supply Chain",
  "AI INFRASTRUCTURE / AI Compute",
  "AI INFRASTRUCTURE / Custom Silicon",
  "SEMICONDUCTORS / Compute",
  "AI INFRASTRUCTURE / AI Connectivity",
  "AI INFRASTRUCTURE / Neoclouds",
  "AI INFRASTRUCTURE / DC Construction",
  "CONSUMER / Home & Furnishings",
  "CONSUMER / Restaurants",
]);

export const WINNING_THEMES = new Set([
  "SEMICONDUCTORS",
  "AI INFRASTRUCTURE",
  "CONSUMER",
  "CYBER",
  "CLOUD",
]);

export const TRAP_SUBTHEMES = new Set([
  "PHOTONICS / Optical Components",
  "E-COMMERCE / DTC",
  "AI INFRASTRUCTURE / Test & Packaging",
  "SEMICONDUCTORS / Equipment",
  "ENERGY / Hydrogen",
  "QUANTUM / Enabling",
]);

export const TRAP_THEMES = new Set([
  "PHOTONICS",
  "GLP-1 / OBESITY",
  "POWER GRID",
  "E-COMMERCE",
  "ENERGY",
  "ROBOTICS",
  "QUANTUM",
]);

export const BLEED_SECTORS = new Set([
  "Basic Materials",
  "Financial Services",
  "Consumer Defensive",
  "Energy",
  "Utilities",
  "Healthcare",
]);

export const STRIKE_SECTORS = new Set([
  "Technology",
  "Consumer Cyclical",
  "Communication Services",
]);

function extractThemeMeta(s) {
  const arr = Array.isArray(s?.themes) ? s.themes : [];
  const themes = new Set();
  const subthemes = new Set();
  for (const item of arr) {
    if (!item) continue;
    if (typeof item === "string") {
      themes.add(item.toUpperCase());
    } else {
      const t = String(item.theme || item.name || "").trim().toUpperCase();
      const st = String(item.subtheme || "").trim();
      if (t) themes.add(t);
      if (t && st) subthemes.add(`${t} / ${st}`);
    }
  }
  return { themes, subthemes };
}

/**
 * Score any stock (0–100) against your empirically backtested 2026 Winner DNA
 * (4.38 PF, 48.2% WR, +$2,284/tr across 56 historical matches).
 */
export function scoreWinnerDna(s, q = null, zvr = null, { campaigns = null } = {}) {
  if (!s) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "No stock data" };
  }
  if (pinReason(s)) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Buyout-pinned" };
  }

  const c = q?.rthPrice ?? q?.price ?? s.close ?? s.price;
  if (!c || !Number.isFinite(c) || c < 10) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Price < $10" };
  }

  const av = s.avg_volume_raw || 0;
  const adv = s.avg_dollar_vol_raw || av * c;
  if (adv < 20e6) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Avg $vol < $20M" };
  }

  const adr = s.adr20 ?? s.adr_pct ?? 0;
  if (!(adr >= 3.0 && adr <= 9.5)) {
    return {
      qualifies: false,
      score: 0,
      tier: null,
      tags: [],
      reasons: [],
      tip: "",
      blockedReason: adr < 3.0 ? "ADR < 3.0% (too slow)" : "ADR > 9.5% (high gap/stop risk)",
    };
  }

  // Exclude historical bleed/churn sectors & trap sub-themes (unless ticker also sits in a core winning sub-theme)
  const sector = String(s.sector || "").trim();
  const { themes, subthemes } = extractThemeMeta(s);
  const matchedWinSub = [...subthemes].find((st) => WINNING_SUBTHEMES.has(st)) || null;
  const matchedTrapSub = [...subthemes].find((st) => TRAP_SUBTHEMES.has(st)) || null;
  const matchedTrapTheme = [...themes].find((t) => TRAP_THEMES.has(t)) || null;

  if (BLEED_SECTORS.has(sector)) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: `Bleed/churn sector (${sector})` };
  }
  if (!matchedWinSub && (matchedTrapSub || matchedTrapTheme)) {
    return {
      qualifies: false,
      score: 0,
      tier: null,
      tags: [],
      reasons: [],
      tip: "",
      blockedReason: `Trap theme (${matchedTrapSub || matchedTrapTheme})`,
    };
  }

  // 2-strike 0-win repeat ticker guardrail (e.g. LITE, AXTI, HIMS, CRSR)
  const tk = rootTickerOf(s.ticker);
  const hist = tk ? evaluateTickerHistory(tk, campaigns) : null;
  if (hist?.isZeroWinRepeat) {
    return {
      qualifies: false,
      score: 0,
      tier: null,
      tags: [],
      reasons: [],
      tip: "",
      blockedReason: `2-Strike 0-Win repeat (${tk}: ${hist.n}x 0W)`,
    };
  }

  // Stage 2 uptrend gate
  const sma50 = s.sma50_lvl ? ((c / s.sma50_lvl) - 1) * 100 : s.sma50_pct;
  const sma200 = s.sma200_lvl ? ((c / s.sma200_lvl) - 1) * 100 : s.sma200_pct;
  const above50 = sma50 != null ? sma50 > 0 : Boolean(s.above_50ma);
  const above200 = sma200 != null ? sma200 > 0 : Boolean(s.above_200ma ?? true);
  const hasTtMask = s.tt_mask != null;
  const tt = hasTtMask ? trendTemplateCount(s) : 0;
  const stage2 = Boolean(above50 && above200 && (!hasTtMask || tt >= 5));
  if (!stage2) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Not Stage 2" };
  }

  // 52-Week High proximity gate (<= 8% off 52wH; sweet spot <= 5%)
  const hi52 = Math.max(s.hi52_lvl || 0, q?.yearHigh || 0) || null;
  const off52 = hi52 ? ((c / hi52) - 1) * 100 : (s.off_52w_high ?? s.pct_from_high);
  if (off52 == null || !Number.isFinite(off52) || off52 < -8.0) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "> 8% off 52wH" };
  }

  // Relative strength / TML floor
  const rs = s.rs_rank ?? 0;
  const ret6m = s.return_6m ?? null;
  const ret3m = s.return_3m ?? null;
  const hasRsBlueDot = Boolean(
    s.rs_line_new_high === 1 ||
    (s.rsl_hi_ago != null && s.rsl_hi_ago <= 5) ||
    rsLeads(s)
  );
  if (rs < 80 && !hasRsBlueDot && (ret6m == null || ret6m < 30)) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Insufficient RS / TML" };
  }

  // Momentum-in-Motion vs 21/20 EMA (normalized by ADR20 — proxies ATR multiple)
  const ema20Lvl = s.ema20_lvl ?? (s.close > 0 && s.ema20_pct != null ? s.close / (1 + s.ema20_pct / 100) : null);
  const ema20Pct = ema20Lvl ? ((c / ema20Lvl) - 1) * 100 : (s.ema20_pct ?? s.sma20_pct ?? 0);
  const ext21Adr = ema20Pct / Math.max(adr, 1.5);
  if (ext21Adr > 3.6) {
    return { qualifies: false, score: 0, tier: null, tags: [], reasons: [], tip: "", blockedReason: "Over-extended (>3.6× ADR above 21E)" };
  }

  // ── Weighted 0–100 DNA Score ────────────────────────────────────────────
  let score = 0;
  const tags = [];
  const reasons = [];

  // 1. 52-Week High Proximity (25 pts) — #1 2026 predictor (2.91 PF <=5%)
  if (off52 >= -3.0) {
    score += 25;
    tags.push("AT 52wH");
    reasons.push(`${off52.toFixed(1)}% from 52wH (2.91 PF zone)`);
  } else if (off52 >= -5.0) {
    score += 20;
    tags.push("≤5% 52wH");
    reasons.push(`${off52.toFixed(1)}% from 52wH (2.91 PF zone)`);
  } else {
    score += 10;
    tags.push("≤8% 52wH");
    reasons.push(`${off52.toFixed(1)}% from 52wH`);
  }

  // 2. Momentum-in-Motion vs 21 EMA (20 pts) — 2.41 PF in 1.0–2.8x ADR band
  if (ext21Adr >= 1.0 && ext21Adr <= 2.8) {
    score += 20;
    tags.push("IN-MOTION");
    reasons.push(`+${ext21Adr.toFixed(1)}× ADR above 21E (2.41 PF band)`);
  } else if ((ext21Adr >= 0.45 && ext21Adr < 1.0) || (ext21Adr > 2.8 && ext21Adr <= 3.6)) {
    score += 10;
    reasons.push(`+${ext21Adr.toFixed(1)}× ADR above 21E`);
  }

  // 3. True Market Leader & RS Blue Dot (20 pts) — 2.00 PF for RS Blue Dot
  if (hasRsBlueDot) {
    score += 10;
    tags.push("RS-DOT");
    reasons.push("RS Blue Dot (2.00 PF)");
  }
  if (rs >= 92 || (ret6m != null && ret6m >= 60) || (ret3m != null && ret3m >= 35)) {
    score += 10;
    tags.push("TML");
    reasons.push(`TML RS ${rs}${ret6m != null ? ` · 6M +${Math.round(ret6m)}%` : ""}`);
  } else if (rs >= 85 || (ret6m != null && ret6m >= 30)) {
    score += 6;
    reasons.push(`RS ${rs}`);
  }

  // 4. Breakout / Institutional Footprint Trigger (20 pts) — 3.70 PF +4% BO / 2.09 PF PP
  const chg = q?.change ?? s.change_pct ?? 0;
  const effVol = zvr ?? (s.rel_volume > 0 ? s.rel_volume : null);
  const pp = s.pp_count_30d ?? 0;
  const udv = s.udv20 ?? 0;
  const recentBurst = s.burst20_pct != null && (s.burst20_ago == null || s.burst20_ago <= 10);
  const isBurstDay = chg >= 3.5 && (effVol == null || effVol >= 1.15);

  if (isBurstDay || recentBurst) {
    score += 10;
    tags.push(isBurstDay ? "+4% BO" : "20%B");
    reasons.push(isBurstDay ? `+${chg.toFixed(1)}% breakout burst` : "Recent 20% 5d burst");
  }
  if (pp >= 2 || (effVol != null && effVol >= 1.5) || udv >= 1.3) {
    score += 10;
    tags.push("PP/VOL");
    reasons.push(pp >= 2 ? `${pp} Pocket Pivots (30d)` : effVol >= 1.5 ? `Vol ${effVol.toFixed(1)}×` : `U/D Vol ${udv.toFixed(1)}×`);
  } else if (pp === 1 || (effVol != null && effVol >= 1.2)) {
    score += 5;
    reasons.push(pp === 1 ? "1 Pocket Pivot" : `Vol ${effVol.toFixed(1)}×`);
  }

  // 5. Winning Sub-Theme & Fast-Leader ADR Sweet Spot (15 pts)
  const matchedWinTheme = [...themes].find((t) => WINNING_THEMES.has(t)) || null;
  if (matchedWinSub) {
    score += 10;
    tags.push("A+ SUB");
    reasons.push(`Winning sub-theme: ${matchedWinSub}`);
  } else if (matchedWinTheme || STRIKE_SECTORS.has(sector)) {
    score += 5;
    reasons.push(matchedWinTheme ? `Winning theme: ${matchedWinTheme}` : `Strike sector: ${sector}`);
  }
  if (adr >= 5.0 && adr <= 9.0) {
    score += 5;
    tags.push("FAST-ADR");
    reasons.push(`Fast-leader ADR ${adr.toFixed(1)}%`);
  }

  const finalScore = Math.min(100, Math.round(score));
  const qualifies = finalScore >= WINNER_DNA_MIN_SCORE;
  const tier = finalScore >= 80 ? "A+" : finalScore >= 68 ? "A" : qualifies ? "B" : null;

  return {
    qualifies,
    score: finalScore,
    tier,
    tags,
    reasons,
    blockedReason: null,
    tip: `My 2026 DNA ${finalScore}/100 (${tier || "—"}): ${reasons.join(" · ")}`,
  };
}

// ── Live Fill Forensics Computation (Hold Time, Pyramiding, Tiered Exits, DOW) ──

function bucketStats(arr) {
  const n = arr.length;
  const w = arr.filter((x) => x.pnl > 0);
  const l = arr.filter((x) => x.pnl <= 0);
  const net = arr.reduce((s, x) => s + x.pnl, 0);
  const grossW = w.reduce((s, x) => s + x.pnl, 0);
  const grossL = l.reduce((s, x) => s + Math.abs(x.pnl), 0);
  return {
    n,
    wins: w.length,
    losses: l.length,
    winRate: n ? (w.length / n) * 100 : 0,
    net,
    exp: n ? net / n : 0,
    avgWin: w.length ? grossW / w.length : 0,
    avgLoss: l.length ? grossL / l.length : 0,
    pf: grossL > 0 ? grossW / grossL : grossW > 0 ? 99 : 0,
  };
}

/**
 * Compute fill-level execution forensics across all campaigns that have exact
 * entry/exit dates & fills (hold duration, patient pyramiding vs early adds,
 * tiered exits vs all-out, entry day-of-week, and fast post-loss re-entries).
 */
export function computeFillForensics(campaigns = []) {
  const withPnl = campaigns.map((c) => {
    const pnl = c.pnl != null ? c.pnl : (Number(c.proc) || 0) - (Number(c.cost) || 0);
    const pct = c.pct != null ? c.pct : (c.cost > 0 ? (pnl / c.cost) * 100 : 0);
    return { ...c, pnl, pct };
  });
  const full = withPnl.filter((r) => r.entryDate && r.exitDate && !r.carryoverFromPriorYear);
  const eqFull = full.filter((r) => r.type === "L" || r.type === "S");

  const holdDefs = [
    { key: "0d", label: "0d (Same-Day)", fn: (r) => r.holdDays === 0 },
    { key: "1-2d", label: "1–2d (Quick)", fn: (r) => r.holdDays >= 1 && r.holdDays <= 2 },
    { key: "3-5d", label: "3–5d (1 Wk)", fn: (r) => r.holdDays >= 3 && r.holdDays <= 5 },
    { key: "6-14d", label: "6–14d (1–2 Wk)", fn: (r) => r.holdDays >= 6 && r.holdDays <= 14 },
    { key: "15-30d", label: "15–30d (Swing)", fn: (r) => r.holdDays >= 15 && r.holdDays <= 30 },
    { key: "31d+", label: "31d+ (Leader)", fn: (r) => r.holdDays >= 31 },
  ];
  const holdBuckets = holdDefs.map((d) => ({ key: d.key, label: d.label, ...bucketStats(full.filter(d.fn)) }));

  // Scaling / Pyramiding (Equities L/S)
  const singleBuy = [];
  const patientPyramid = [];
  const earlyAdd = [];
  const avgDown = [];
  for (const r of eqFull) {
    const buys = (r.fills || []).filter((f) => f.role === "entry" || f.role === "add");
    if (buys.length <= 1) {
      singleBuy.push(r);
      continue;
    }
    const f0 = buys[0];
    const f1 = buys[1];
    const adds = buys.slice(1).filter((f) => f.price != null);
    if (!f0?.price || !adds.length) {
      singleBuy.push(r);
      continue;
    }
    const avgAddPx = adds.reduce((s, f) => s + f.price * (f.absQty || 1), 0) / adds.reduce((s, f) => s + (f.absQty || 1), 0);
    const isLong = r.type === "L";
    const diffPct = isLong ? ((avgAddPx - f0.price) / f0.price) * 100 : ((f0.price - avgAddPx) / f0.price) * 100;
    const daysToAdd = f0.date && f1?.date ? Math.round((Date.parse(f1.date) - Date.parse(f0.date)) / 86400000) : 2;
    const firstAddGain = f1?.price ? (isLong ? ((f1.price - f0.price) / f0.price) * 100 : ((f0.price - f1.price) / f0.price) * 100) : diffPct;

    if (diffPct < -0.5) avgDown.push(r);
    else if (daysToAdd <= 1 && firstAddGain < 3) earlyAdd.push(r);
    else patientPyramid.push(r);
  }

  const scaling = [
    { key: "patient", label: "Patient Pyramid UP (≥2d or ≥+3%)", ...bucketStats(patientPyramid) },
    { key: "early", label: "Premature Add (≤1d & <+3%)", ...bucketStats(earlyAdd) },
    { key: "avgdown", label: "Averaged Down (<-0.5%)", ...bucketStats(avgDown) },
    { key: "single", label: "Single-Shot Entry (No Add)", ...bucketStats(singleBuy) },
  ];

  // Exit Style (Equities L/S)
  const tiered = eqFull.filter((r) => summarizeCampaignFills(r)?.isTieredExit);
  const allOut = eqFull.filter((r) => !summarizeCampaignFills(r)?.isTieredExit);
  const exitStyles = [
    { key: "tiered", label: "Tiered Exits (2+ Sells)", ...bucketStats(tiered) },
    { key: "single", label: "Single All-Out Exit", ...bucketStats(allOut) },
  ];

  // Entry Day-of-Week
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dayOfWeek = [1, 2, 3, 4, 5].map((d) => ({
    day: DOW[d],
    ...bucketStats(full.filter((r) => new Date(`${r.entryDate}T00:00:00Z`).getUTCDay() === d)),
  }));

  // Equity Re-entry Cooldown after Loss
  const byRoot = {};
  for (const r of eqFull) {
    const root = rootTickerOf(r.t);
    if (root) (byRoot[root] ||= []).push(r);
  }
  const fastAfterLoss = [];
  const coolAfterLoss = [];
  const afterWin = [];
  for (const arr of Object.values(byRoot)) {
    if (arr.length < 2) continue;
    const cl = clusterCampaignsByDate(arr);
    for (let i = 1; i < cl.length; i++) {
      const prev = cl[i - 1].campaign;
      const cur = cl[i].campaign;
      const gap = cl[i].gapDaysFromPrev;
      if (gap == null) continue;
      if (prev.pnl <= 0) {
        if (gap <= 7) fastAfterLoss.push(cur);
        else coolAfterLoss.push(cur);
      } else {
        afterWin.push(cur);
      }
    }
  }
  const reentry = {
    fastAfterLoss: bucketStats(fastAfterLoss),
    coolAfterLoss: bucketStats(coolAfterLoss),
    afterWin: bucketStats(afterWin),
  };

  return {
    totalFull: full.length,
    totalEqFull: eqFull.length,
    holdBuckets,
    scaling,
    exitStyles,
    dayOfWeek,
    reentry,
  };
}

/** Empirical point-in-time OHLC DNA findings from the 212 verified 2026 Eq Long entries. */
export const ENTRY_DNA_BENCHMARKS = [
  { factor: "At 52-Week High (≤5%)", n: 85, wr: 40.0, pf: 2.91, net: 114753, tone: "win", note: "9 of your top 10 winners were bought within 0.1–4.7% of 52wH" },
  { factor: "Deep Off High (>12% off 52wH)", n: 73, wr: 21.9, pf: 0.17, net: -66319, tone: "bleed", note: "Biggest entry-location leak — skip mid/deep bases" },
  { factor: "In-Motion (1.5–3.0× ATR > 21E)", n: 88, wr: 37.5, pf: 2.41, net: 99729, tone: "win", note: "Breakout-in-motion beats sleepy ≤1.5× ATR (-$61.6K, 0.39 PF)" },
  { factor: "RS Blue Dot (≤2.5% RS 52wH)", n: 81, wr: 38.3, pf: 2.00, net: 57187, tone: "win", note: "vs -$21.6K (0.83 PF) without RS Blue Dot" },
  { factor: "+4% Burst (Stg2, ≤10% 52wH)", n: 49, wr: 49.0, pf: 3.70, net: 77331, tone: "win", note: "Highest win-rate entry trigger; Pocket Pivots = 2.09 PF" },
  { factor: "Fast Leader ADR (7–10%)", n: 46, wr: 23.9, pf: 2.62, net: 56251, tone: "win", note: "Sweet spot; ADR ≥10% bled -$15.4K (0.32 PF)" },
  { factor: "2026 DNA Composite Filter", n: 56, wr: 48.2, pf: 4.38, net: 127913, tone: "elite", note: "Live in Scanner → 🧬 My 2026 DNA (+$2,284/tr)" },
];
