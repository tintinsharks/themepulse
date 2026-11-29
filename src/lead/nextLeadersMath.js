// Pure quantitative "Next Leaders" detection engine combining:
// - William O'Neil: CAN SLIM fundamentals, RS Line New High before price (Blue Dot),
//   institutional accumulation (PP / UDV / HVE), young IPOs, 3 Weeks Tight (3WT)
// - Mark Minervini: Stage 2 8/8 Trend Template, Code 33 (3-qtr EPS+Sales+Margin accel),
//   VCP volatility contraction & Volume Dry-Up (VDU)
// - David Ryan: Early-stage bases near highs, tight closes, Ants Indicator (MVP: 12/15 up days,
//   +20% price, +20% 15d vs 50d vol)

import { pinReason } from "./math.js";

export function trendTemplateCount(s) {
  if (!s) return 0;
  const mask = Number(s.tt_mask) || 0;
  let n = 0;
  for (let b = 0; b < 7; b++) {
    if (mask & (1 << b)) n += 1;
  }
  if ((s.rs_rank ?? 0) >= 70) n += 1;
  return n;
}

export function isMinerviniTrendTemplate(s) {
  return trendTemplateCount(s) === 8;
}

/**
 * Minervini "Code 33": 3 consecutive quarters of sequential acceleration in
 * quarterly YoY EPS, YoY Sales, AND Profit/Net Margins.
 */
export function detectCode33(s) {
  const qs = Array.isArray(s?.quarters) ? s.quarters : [];
  if (qs.length < 3) {
    return { isCode33: false, isDualAccel: false, epsAccel: false, salesAccel: false, marginAccel: false };
  }
  const [q0, q1, q2] = qs;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  const e0 = num(q0?.eps_yoy), e1 = num(q1?.eps_yoy), e2 = num(q2?.eps_yoy);
  const s0 = num(q0?.sales_yoy), s1 = num(q1?.sales_yoy), s2 = num(q2?.sales_yoy);
  const m0 = num(q0?.net_margin), m1 = num(q1?.net_margin), m2 = num(q2?.net_margin);

  const epsAccel = e0 != null && e1 != null && e2 != null && e0 > e1 && e1 > e2 && e0 >= 15;
  const salesAccel = s0 != null && s1 != null && s2 != null && s0 > s1 && s1 > s2 && s0 >= 10;
  const marginAccel = m0 != null && m1 != null && m2 != null && m0 > m1 && m1 > m2 && m0 > 0;

  return {
    isCode33: epsAccel && salesAccel && marginAccel,
    isDualAccel: epsAccel && salesAccel,
    epsAccel,
    salesAccel,
    marginAccel,
  };
}

/**
 * VCP Tightness & Volume Dry-Up (VDU) proxy from dashboard_data.json fields.
 * Explicitly excludes buyout-pinned names whose artificially low ADR inflates vcs_score.
 */
export function detectVcpTightness(s) {
  if (!s || pinReason(s)) {
    return { pass: false, vcp: false, vdu: false, tight: false, contrRatio: null };
  }
  const adr20 = typeof s.adr20 === "number" && s.adr20 > 0 ? s.adr20 : (typeof s.adr_pct === "number" ? s.adr_pct : null);
  const adr5 = typeof s.adr5 === "number" && s.adr5 > 0 ? s.adr5 : null;
  const contrRatio = adr5 != null && adr20 != null && adr20 >= 2.0 ? +(adr5 / adr20).toFixed(2) : null;

  const vcp = (contrRatio != null && contrRatio <= 0.80) || ((s.vcs_score ?? 0) >= 32 && (adr20 ?? 0) >= 2.5);
  const vdu = typeof s.pullback_vol_ratio === "number" && Number.isFinite(s.pullback_vol_ratio) && s.pullback_vol_ratio > 0 && s.pullback_vol_ratio <= 0.80;
  const baseWks = typeof s.base_weeks === "number" ? s.base_weeks : 0;
  const basePos = typeof s.base_pos_pct === "number" ? s.base_pos_pct : null;
  const tight = s.two_day_tight === 1 || (baseWks >= 3 && (basePos == null || basePos >= 60));

  return {
    pass: vcp && (vdu || tight),
    vcp,
    vdu,
    tight,
    contrRatio,
  };
}

function isWithinDays(isoDate, maxDays, now = new Date()) {
  if (typeof isoDate !== "string" || !isoDate) return false;
  const m = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const diff = Math.round((todayUtc - ms) / 86400000);
  return diff >= 0 && diff <= maxDays;
}

function isYoungIpo(ipoDate, maxYears = 8, now = new Date()) {
  if (typeof ipoDate !== "string" || !ipoDate) return false;
  const d = new Date(`${ipoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const yrs = (now.getTime() - d.getTime()) / (365.25 * 86400 * 1000);
  return yrs >= 0 && yrs <= maxYears;
}

/**
 * Compute OHLC-only early-leader footprints from daily or weekly bars:
 * 1. David Ryan's ANTS (MVP): >= 12 of last 15 up days, >= +20% 15d move, 15d avg vol >= 1.20x 50d avg vol
 * 2. William O'Neil's 3 Weeks Tight (3WT): 3 consecutive weekly closes within <= 1.5% while > 10w MA
 */
export function detectOhlcLeaderSignals(bars = [], isWeekly = false) {
  const minLen = isWeekly ? 10 : 15;
  if (!Array.isArray(bars) || bars.length < minLen) {
    return { ants: null, antsTip: "", threeWeeksTight: false, threeWeeksTightTip: "" };
  }
  const clean = bars.filter((b) => b && typeof b.close === "number" && b.close > 0);
  let ants = null;
  let antsTip = "";

  // 1. David Ryan Ants (Daily bars only — requires 50 bars for 50d avg vol baseline)
  if (!isWeekly && clean.length >= 50) {
    const n = clean.length;
    let upDays = 0;
    for (let i = n - 15; i < n; i++) {
      if (clean[i].close > clean[i - 1].close) upDays += 1;
    }
    const baseClose = clean[n - 16].close;
    const priceGain = baseClose > 0 ? (clean[n - 1].close / baseClose) - 1 : 0;
    let v15 = 0;
    for (let i = n - 15; i < n; i++) v15 += Number(clean[i].volume) || 0;
    v15 /= 15;
    let v50 = 0;
    for (let i = n - 50; i < n; i++) v50 += Number(clean[i].volume) || 0;
    v50 /= 50;
    const volRatio = v50 > 0 ? v15 / v50 : 0;

    const hasM = upDays >= 12;
    const hasP = priceGain >= 0.20;
    const hasV = volRatio >= 1.20;

    if (hasM && hasP && hasV) {
      ants = "MVP";
      antsTip = `David Ryan ANTS (MVP): ${upDays}/15 up days · +${(priceGain * 100).toFixed(0)}% in 15d · ${volRatio.toFixed(2)}x 50d vol`;
    } else if (hasM && hasP) {
      ants = "MP";
      antsTip = `David Ryan ANTS (M+P): ${upDays}/15 up days · +${(priceGain * 100).toFixed(0)}% in 15d`;
    } else if (hasM && hasV) {
      ants = "MV";
      antsTip = `David Ryan ANTS (M+V): ${upDays}/15 up days · ${volRatio.toFixed(2)}x 50d vol`;
    }
  }

  // 2. O'Neil 3 Weeks Tight (3WT): aggregate daily bars to weeks if needed
  let weeks = clean;
  if (!isWeekly) {
    const byWeek = [];
    let curKey = null;
    for (const b of clean) {
      const dt = b.date ? new Date(`${b.date}T00:00:00Z`) : (b.time ? new Date(b.time * 1000) : null);
      if (!dt || Number.isNaN(dt.getTime())) continue;
      const monMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()) - ((dt.getUTCDay() + 6) % 7) * 86400000;
      if (monMs !== curKey) {
        curKey = monMs;
        byWeek.push({ close: b.close });
      } else {
        byWeek[byWeek.length - 1].close = b.close;
      }
    }
    weeks = byWeek;
  }

  let threeWeeksTight = false;
  let threeWeeksTightTip = "";
  if (weeks.length >= 10) {
    const last3 = weeks.slice(-3).map((w) => w.close);
    const minC = Math.min(...last3);
    const maxC = Math.max(...last3);
    const spreadPct = minC > 0 ? ((maxC - minC) / minC) * 100 : 99;
    const sma10w = weeks.slice(-10).reduce((acc, w) => acc + w.close, 0) / 10;
    if (spreadPct <= 1.5 && last3[2] >= sma10w) {
      threeWeeksTight = true;
      threeWeeksTightTip = `O'Neil 3 Weeks Tight (3WT): last 3 weekly closes within ${spreadPct.toFixed(2)}% above 10w MA`;
    }
  }

  return { ants, antsTip, threeWeeksTight, threeWeeksTightTip };
}

/**
 * Evaluate and score a stock as an early "Next Leader" (O'Neil + Minervini + David Ryan).
 * Returns { qualifies, score (0..100), tags[], details, tip }.
 */
export function scoreNextLeader(row = {}, s = {}, layer = null, now = new Date()) {
  if (!s || !s.ticker || pinReason(s)) {
    return { qualifies: false, score: 0, tags: [], details: {}, tip: "" };
  }

  const px = row.price ?? s.close ?? 0;
  const avgDvol = row.avgDollarVol ?? s.avg_dollar_vol_raw ?? 0;
  const adr = row.adr ?? s.adr20 ?? s.adr_pct ?? 0;
  const off52 = row.off52 ?? s.off_52w_high ?? -99;
  const rs = row.rs ?? s.rs_rank ?? 0;
  const epsRating = row.eps ?? s.eps_rating ?? 0;
  const sma20Pct = typeof s.sma20_pct === "number" ? s.sma20_pct : null;
  const ext20Adr = sma20Pct != null ? sma20Pct / Math.max(adr, 1.5) : 0;

  const tt = trendTemplateCount(s);
  const tt8 = tt === 8;
  const stage2Ok = tt8 || (tt >= 6 && Boolean(s.above_50ma) && Boolean(s.ema_stack) && rs >= 85);

  // Liquidity, price, Stage 2, proximity to highs, and not wildly extended
  const baseEligible =
    px >= 10 &&
    avgDvol >= 15e6 &&
    adr >= 2.5 &&
    stage2Ok &&
    rs >= 75 &&
    off52 >= -20 &&
    ext20Adr <= 2.5;

  if (!baseEligible) {
    return { qualifies: false, score: 0, tags: [], details: { tt }, tip: "" };
  }

  const c33 = detectCode33(s);
  const vcp = detectVcpTightness(s);
  const rsBlueDot = (s.rs_line_new_high === 1 || (typeof s.rsl_hi_ago === "number" && s.rsl_hi_ago <= 5)) && off52 <= -1.5;
  const ppCount = row.ppCount ?? s.pp_count_30d ?? 0;
  const udv20 = typeof s.udv20 === "number" ? s.udv20 : 0;
  const recentHve = isWithinDays(s.hv52_date, 30, now) || isWithinDays(s.hvq_date, 30, now);
  const stealth = typeof s.stealth_score === "number" ? s.stealth_score : 0;
  const youngIpo = isYoungIpo(s.ipo_date, 8, now);
  const roe = typeof s.roe === "number" ? (Math.abs(s.roe) <= 2.5 ? s.roe * 100 : s.roe) : null;
  const q0 = Array.isArray(s.quarters) ? s.quarters[0] : null;
  const qEps = typeof q0?.eps_yoy === "number" ? q0.eps_yoy : (typeof s.eps_yoy === "number" ? s.eps_yoy : null);
  const qSales = typeof q0?.sales_yoy === "number" ? q0.sales_yoy : (typeof s.sales_yoy === "number" ? s.sales_yoy : null);
  const groupLeading = (layer?.now ?? 0) >= 75 || layer?.st === "lead" || layer?.st === "emerg";
  const surpStreak = Number(s.positive_surprise_streak) || 0;

  let score = 0;
  const tags = [];
  const reasons = [];

  // 1. Trend Template & RS Leadership (30 pts)
  if (tt8) { score += 10; tags.push("TT8"); reasons.push("8/8 Minervini Trend Template"); }
  else { score += 5; }
  if (rs >= 90) { score += 10; reasons.push(`RS ${rs}`); }
  else if (rs >= 80) { score += 6; reasons.push(`RS ${rs}`); }
  if (rsBlueDot) { score += 10; tags.push("RS-NH"); reasons.push("O'Neil RS Line New High in base"); }

  // 2. VCP Tightness & Volume Dry-Up (25 pts)
  if (vcp.vcp) { score += 10; tags.push("VCP"); reasons.push(vcp.contrRatio ? `VCP contraction (ADR5/20 ${vcp.contrRatio}x)` : `VCS ${s.vcs_score}`); }
  if (vcp.vdu) { score += 7; tags.push("VDU"); reasons.push(`Volume dry-up (${s.pullback_vol_ratio}x)`); }
  if (vcp.tight) { score += 8; if (s.two_day_tight === 1) tags.push("2DT"); reasons.push(s.base_weeks >= 3 ? `${Math.round(s.base_weeks)}w constructive base` : "Tight closes"); }

  // 3. Institutional Accumulation Footprints (20 pts)
  if (ppCount >= 2) { score += 8; tags.push(`PP${ppCount}`); reasons.push(`${ppCount} Pocket Pivots (30d)`); }
  else if (ppCount === 1) { score += 4; }
  if (udv20 >= 1.35) { score += 6; reasons.push(`U/D Vol ${udv20.toFixed(1)}x`); }
  else if (udv20 >= 1.15) { score += 3; }
  if (recentHve) { score += 6; tags.push("HVE"); reasons.push("Highest Vol in 52w/Qtr (30d)"); }
  else if (stealth >= 15) { score += 4; reasons.push("Stealth volume accumulation"); }

  // 4. CAN SLIM / Code 33 Fundamentals & Group (25 pts)
  if (c33.isCode33) { score += 14; tags.push("C33"); reasons.push("Minervini Code 33 (3-qtr EPS+Sales+Margin accel)"); }
  else if (c33.isDualAccel) { score += 9; tags.push("ACCEL"); reasons.push("3-qtr EPS + Sales acceleration"); }
  else if ((qEps ?? 0) >= 25 && (qSales ?? 0) >= 20) { score += 6; reasons.push(`Qtr EPS +${Math.round(qEps)}% / Sales +${Math.round(qSales)}%`); }
  else if ((qEps ?? 0) >= 25 || surpStreak >= 3) { score += 4; }

  if (roe != null && roe >= 17) { score += 4; reasons.push(`ROE ${Math.round(roe)}%`); }
  if (epsRating >= 80) { score += 4; }
  if (youngIpo) { score += 3; tags.push("IPO"); }
  if (groupLeading) { score += 3; }

  const finalScore = Math.min(100, Math.round(score));
  const qualifies = finalScore >= 46;

  return {
    qualifies,
    score: finalScore,
    tags,
    details: { tt, tt8, rsBlueDot, c33, vcp, ppCount, recentHve, youngIpo, groupLeading },
    tip: `Next Leader Score ${finalScore}/100: ${reasons.join(" · ")}`,
  };
}
