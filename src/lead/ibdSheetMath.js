// Pure data, fundamental, moving-average, and IBD-style technical caption helpers
// for the ThemePulse IBD Sheet view.

import { ema, getEarningsBadge, sma, stockThrust } from "./math.js";
import { scoreNextLeader } from "./nextLeadersMath.js";

/**
 * Derive an IBD-style Accumulation / Distribution grade (A+ .. E) from
 * 20-day Up/Down volume ratio (udv20), 30-day pocket pivots, and 5/20d $vol ratio.
 */
export function computeAccDisGrade(s) {
  if (!s) return "—";
  const udv = typeof s.udv20 === "number" && Number.isFinite(s.udv20) ? s.udv20 : null;
  const pp = Number(s.pp_count_30d) || 0;
  const r520 = typeof s.dvol_ratio_5_20 === "number" && Number.isFinite(s.dvol_ratio_5_20) ? s.dvol_ratio_5_20 : 1.0;

  if (udv == null && pp === 0) return "C";
  // Base score centered on udv20 (~1.0 neutral, >=1.5 strong accum, <=0.7 distrib)
  const base = udv != null ? udv : 1.0;
  const adj = base + Math.min(0.45, pp * 0.12) + (r520 >= 1.25 ? 0.1 : r520 <= 0.7 ? -0.1 : 0);

  if (adj >= 2.2) return "A+";
  if (adj >= 1.85) return "A";
  if (adj >= 1.55) return "A-";
  if (adj >= 1.35) return "B+";
  if (adj >= 1.15) return "B";
  if (adj >= 1.0) return "B-";
  if (adj >= 0.88) return "C+";
  if (adj >= 0.76) return "C";
  if (adj >= 0.65) return "C-";
  if (adj >= 0.52) return "D";
  return "E";
}

/**
 * Count how many of the most recent reported quarters had EPS YoY >= 15%.
 */
export function countQtrsEpsAbove15(s) {
  const qs = Array.isArray(s?.quarters) ? s.quarters : [];
  if (!qs.length) return null;
  let n = 0;
  for (const q of qs) {
    if (typeof q?.eps_yoy === "number" && Number.isFinite(q.eps_yoy) && q.eps_yoy >= 15) n += 1;
  }
  return n;
}

/**
 * IBD 50 marks IPOs within the past 5 years with a small triangle (▸).
 */
export function isRecentIpo(ipoDate, now = new Date()) {
  if (!ipoDate || typeof ipoDate !== "string") return false;
  const d = new Date(`${ipoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const ageYears = (now.getTime() - d.getTime()) / (365.25 * 86400 * 1000);
  return ageYears >= 0 && ageYears <= 5.0;
}

/**
 * Format earnings due date in compact IBD style ("Due 2/2" or "Due 12/1").
 */
export function formatIbdDueDate(s) {
  const days = typeof s?.earnings_days === "number" && Number.isFinite(s.earnings_days) ? s.earnings_days : null;
  const disp = typeof s?.earnings_display === "string" ? s.earnings_display.trim() : "";
  if (days != null && days >= 0 && days <= 5) {
    return days === 0 ? "Due TODAY" : `Due in ${days}d`;
  }
  if (disp) {
    const clean = disp.replace(/^~/, "").replace(/\/\d{4}$/, "");
    return `Due ${clean}`;
  }
  return null;
}

export function fmtSignedPct(v, cap = 999) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (v >= cap) return `+${cap}%`;
  if (v <= -cap) return `-${cap}%`;
  const r = Math.round(v);
  return `${r > 0 ? "+" : ""}${r}%`;
}

export function fmtShortNum(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${Math.round(v)}`;
}

/**
 * Generate a crisp, single-line IBD-style technical callout under each mini-chart.
 */
export function buildIbdTechnicalCaption(row = {}, s = {}) {
  const boTypes = Array.isArray(row.breakoutTypes) ? row.breakoutTypes : [];
  const off52 = typeof row.off52 === "number" ? row.off52 : (typeof s.off_52w_high === "number" ? s.off_52w_high : null);
  const adr = Math.max(row.adr ?? s.adr20 ?? s.adr_pct ?? 4, 1.5);
  const sma20Pct = typeof s.sma20_pct === "number" ? s.sma20_pct : null;
  const sma50Pct = typeof s.sma50_pct === "number" ? s.sma50_pct : null;
  const ext20x = sma20Pct != null ? sma20Pct / adr : null;
  const baseWks = typeof s.base_weeks === "number" && Number.isFinite(s.base_weeks) ? Math.round(s.base_weeks) : null;
  const zvr = typeof row.zvr === "number" ? row.zvr : null;
  const cr = typeof row.cr === "number" ? row.cr : null;
  const pp = row.ppCount ?? s.pp_count_30d ?? 0;
  const erDays = typeof s.earnings_days === "number" && Number.isFinite(s.earnings_days) && s.earnings_days >= 0 ? s.earnings_days : null;
  const emaStack = row.emaStack ?? Boolean(s.ema_stack);

  let lead = "";
  if (boTypes.length > 0) {
    const tag = boTypes[0] === "ZANGER" ? "Zanger breakout" : boTypes[0] === "QMAG" ? "QMAG breakout" : `${boTypes[0]} breakout`;
    const volPart = zvr != null && zvr >= 1.4 ? ` on ${zvr.toFixed(1)}x vol` : "";
    const zone = ext20x != null && ext20x > 2.2 ? "; extended" : "; in buy zone";
    lead = `${tag}${volPart}${zone}`;
  } else if (row.reclaim50) {
    lead = `Reclaims 50-day line${zvr != null && zvr >= 1.2 ? ` on ${zvr.toFixed(1)}x vol` : ""}; early pivot`;
  } else if (ext20x != null && ext20x > 2.2) {
    lead = `Extended ${ext20x.toFixed(1)}x ADR above 20d; wait for base`;
  } else if (off52 != null && off52 >= -3.5) {
    if (baseWks && baseWks >= 3) {
      lead = `${baseWks}-week base near 52w high (${off52.toFixed(1)}%)`;
    } else {
      lead = `Tight near 52w high (${off52.toFixed(1)}%)${pp >= 2 ? `; PP${pp} accumulation` : ""}`;
    }
  } else if (baseWks && baseWks >= 4 && sma50Pct != null && sma50Pct >= 0) {
    lead = `${baseWks}-week consolidation above 50d${emaStack ? "; EMA stack" : ""}`;
  } else if (sma20Pct != null && sma20Pct >= -1.5 && sma20Pct <= 4.5) {
    lead = `Tight near 20-day line (${sma20Pct >= 0 ? "+" : ""}${sma20Pct.toFixed(1)}%)${pp >= 2 ? `; PP${pp}` : ""}`;
  } else if (sma50Pct != null && sma50Pct >= -2 && sma50Pct <= 4) {
    lead = `Support test at 10-week / 50d line`;
  } else if (row.rsl) {
    lead = `RS line at new high while basing ${off52 != null ? `${Math.abs(off52).toFixed(0)}%` : ""} off highs`;
  } else if (cr != null && cr >= 75 && (row.chg ?? 0) >= 2) {
    lead = `Strong close (CR ${cr}%)${emaStack ? " in EMA uptrend" : ""}`;
  } else {
    lead = `${emaStack ? "Bullish EMA stack" : "Developing trend"}${off52 != null ? `; ${Math.abs(off52).toFixed(1)}% off 52w high` : ""}`;
  }

  const tail = [];
  if (pp >= 2 && !lead.includes(`PP${pp}`)) tail.push(`PP${pp}`);
  if (erDays != null && erDays <= 7) tail.push(erDays === 0 ? "ER today!" : `ER in ${erDays}d`);
  return tail.length ? `${lead} · ${tail.join(" · ")}.` : `${lead}.`;
}

/**
 * Assemble the complete IBD 50 metadata object for a single ranked stock.
 */
export function buildIbdCardMeta({ rank, row, s = {}, layer = null, now = new Date() }) {
  const qs = Array.isArray(s.quarters) ? s.quarters : [];
  const lastQ = qs[0] || null;
  const priorQ = qs[1] || null;

  const lastQtrEps = typeof lastQ?.eps_yoy === "number" ? lastQ.eps_yoy : (typeof s.eps_yoy === "number" ? s.eps_yoy : null);
  const priorQtrEps = typeof priorQ?.eps_yoy === "number" ? priorQ.eps_yoy : (typeof s.eps_yoy_prev === "number" ? s.eps_yoy_prev : null);
  const lastQtrSales = typeof lastQ?.sales_yoy === "number" ? lastQ.sales_yoy : (typeof s.sales_yoy === "number" ? s.sales_yoy : null);
  const annEps = typeof s.eps_this_y === "number" && Number.isFinite(s.eps_this_y)
    ? s.eps_this_y
    : (typeof s.annual?.[0]?.eps_yoy === "number" ? s.annual[0].eps_yoy : null);
  const roePct = typeof s.roe === "number" && Number.isFinite(s.roe)
    ? (Math.abs(s.roe) <= 2.5 ? Math.round(s.roe * 100) : Math.round(s.roe))
    : null;
  const marginPct = typeof s.oper_margin === "number" && Number.isFinite(s.oper_margin)
    ? (Math.abs(s.oper_margin) <= 2.5 ? Math.round(s.oper_margin * 100) : Math.round(s.oper_margin))
    : null;

  const grpRank = layer?.now != null && Number.isFinite(layer.now) ? Math.round(layer.now) : null;
  const theme = row.theme || layer?.theme || s.sector || "—";
  const layerName = row.layer || layer?.name || s.industry || "";
  const blurb = [theme, layerName && layerName !== theme ? layerName : null, s.industry && s.industry !== layerName ? s.industry : null]
    .filter((x) => x && x !== "—")
    .slice(0, 2)
    .join(" · ");

  const chg = row.chg ?? s.change_pct ?? null;
  const zvr = row.zvr ?? null;
  const adr = row.adr ?? s.adr20 ?? s.adr_pct ?? null;
  const fromOpen = typeof row.fromOpen === "number" && Number.isFinite(row.fromOpen) ? row.fromOpen : null;
  const thrust = typeof row.thrust === "number" && Number.isFinite(row.thrust)
    ? row.thrust
    : stockThrust(chg, zvr, adr);

  const nl = row.nlScore != null
    ? { score: row.nlScore, tags: row.nlTags || [], tip: row.nlTip || "" }
    : scoreNextLeader(row, s, layer, now);

  return {
    rank,
    ticker: row.ticker,
    company: row.company || s.company || row.ticker,
    price: row.price ?? s.close ?? null,
    chg,
    fromOpen,
    thrust,
    aPlusScore: row.aPlusScore ?? 0,
    grade: row.grade || "C",
    factorScore: row.factorScore ?? null,
    factorPct: row.factorPct ?? null,
    factorTip: row.factorTip || "",
    nlScore: nl.score ?? 0,
    nlTags: nl.tags || [],
    nlTip: nl.tip || "",
    epsRating: row.eps ?? s.eps_rating ?? null,
    epsAcc: Boolean(row.epsAcc ?? s.eps_accel),
    rsRank: row.rs ?? s.rs_rank ?? null,
    grpRank,
    theme,
    layerName,
    blurb: blurb || "US Equity Leader",
    sharesFloat: s.shares_float || null,
    marketCap: s.market_cap || null,
    avgVol: s.avg_volume || null,
    avgDollarVol: s.avg_dollar_vol || null,
    annEps,
    lastQtrEps,
    priorQtrEps,
    lastQtrSales,
    roePct,
    marginPct,
    qtrsAbove15: countQtrsEpsAbove15(s),
    dueLabel: formatIbdDueDate(s),
    earningsDays: typeof s.earnings_days === "number" ? s.earnings_days : null,
    erBadge: getEarningsBadge(s, now),
    accDis: computeAccDisGrade(s),
    ppCount: row.ppCount ?? s.pp_count_30d ?? 0,
    zvr,
    adr,
    off52: row.off52 ?? s.off_52w_high ?? null,
    cr: row.cr ?? null,
    isIpo5y: isRecentIpo(s.ipo_date, now),
    isBreakout: Boolean(row.isBreakout),
    breakoutTypes: row.breakoutTypes || [],
    caption: buildIbdTechnicalCaption(row, s),
  };
}

/**
 * Compute chart moving averages (Daily: 21e + 50d; Weekly: 10w + 40w) + avg volume
 * and slice to the visible window for crisp IBD mini-chart rendering.
 */
export function prepareIbdChartSeries(bars = [], isWeekly = false) {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  const clean = bars.filter((b) => b && b.high > 0 && b.low > 0 && b.close > 0);
  if (clean.length < 5) return null;

  const closes = clean.map((b) => b.close);
  const vols = clean.map((b) => Number(b.volume) || 0);

  const fastMa = isWeekly ? sma(closes, 10) : ema(closes, 21);
  const slowMa = isWeekly ? sma(closes, 40) : sma(closes, 50);
  const volMa = sma(vols, isWeekly ? 10 : 50);

  const windowN = isWeekly ? 44 : 72;
  const start = Math.max(0, clean.length - windowN);

  const slice = clean.slice(start);
  return {
    bars: slice,
    fastMa: fastMa.slice(start),
    slowMa: slowMa.slice(start),
    volMa: volMa.slice(start),
    fastLabel: isWeekly ? "10w" : "21e",
    slowLabel: isWeekly ? "40w" : "50d",
  };
}

/**
 * Reconcile today's IBD Sheet / Next Leaders ticker set against the prior session's snapshot.
 * Rolls `{ date, tickers }` -> `{ prevDate, prevTickers }` automatically when `sessionDate` advances.
 * Pure helper (storage-agnostic) so it can be unit-tested cleanly under Node.
 */
export function reconcileIbdSessionDiff(storeObj = {}, { mode = "goto", sessionDate = "", tickers = [] } = {}) {
  const nextStore = storeObj && typeof storeObj === "object" ? { ...storeObj } : {};
  const cleanTickers = [...new Set((tickers || []).map((t) => String(t || "").trim().toUpperCase()).filter(Boolean))];
  if (!sessionDate || cleanTickers.length === 0) {
    return { nextStore, newTickers: new Set(), hasBaseline: false, prevDate: null };
  }

  const prevRec = nextStore[mode] && typeof nextStore[mode] === "object" ? nextStore[mode] : null;
  let rec;
  if (!prevRec || !prevRec.date) {
    rec = { date: sessionDate, tickers: cleanTickers, prevDate: null, prevTickers: null };
  } else if (prevRec.date === sessionDate) {
    rec = {
      date: sessionDate,
      tickers: cleanTickers,
      prevDate: prevRec.prevDate || null,
      prevTickers: Array.isArray(prevRec.prevTickers) ? prevRec.prevTickers : null,
    };
  } else {
    // New session date: roll previous snapshot into baseline
    rec = {
      date: sessionDate,
      tickers: cleanTickers,
      prevDate: prevRec.date,
      prevTickers: Array.isArray(prevRec.tickers) ? prevRec.tickers : [],
    };
  }

  nextStore[mode] = rec;
  const hasBaseline = Array.isArray(rec.prevTickers) && rec.prevTickers.length > 0;
  const prevSet = hasBaseline ? new Set(rec.prevTickers) : null;
  const newTickers = new Set();
  if (prevSet) {
    for (const t of cleanTickers) {
      if (!prevSet.has(t)) newTickers.add(t);
    }
  }
  return { nextStore, newTickers, hasBaseline, prevDate: rec.prevDate };
}
