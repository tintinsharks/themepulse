// Pure IronmanSec-inspired Theme Heat math engine for ThemePulse.
// Computes 3-pillar /100 Theme Heat scores (Turnover /45 · Breadth /25 · Momentum /30),
// 1D/5D/20D returns, Advancing 5D & Green 1D breadth, live ZVR, Druckenmiller ROC²
// inflection/rollover badges, and ranked constituent leader lists.
// DOM-free so it can be unit-tested directly under Node.

import {
  computeDruckenmillerRoc2,
  closingRange,
  isHealthcareItem,
  isOperatingEquity,
  pinReason,
  zvrFor,
} from "./math.js";
import { computeStopExtMetrics, rankLiquidLeaders } from "./liquidLeaderMath.js";

export const THEME_HEAT_COLORS = {
  turnover: "#38bdf8", // Cyan (/45)
  breadth: "#a78bfa",  // Purple (/25)
  momentum: "#fbbf24", // Gold (/30)
};

function toFinite(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toFinitePos(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function median(arr) {
  const clean = arr.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

function mean(arr) {
  const clean = arr.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!clean.length) return null;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

function getQuote(quotes, ticker) {
  if (!quotes || !ticker) return null;
  if (quotes instanceof Map) return quotes.get(ticker) || null;
  if (typeof quotes === "object") return quotes[ticker] || null;
  return null;
}

function extractLayerTickers(layer, members) {
  const seen = new Set();
  const out = [];
  const push = (t) => {
    if (typeof t !== "string") return;
    const sym = t.trim().toUpperCase();
    if (!sym || seen.has(sym)) return;
    seen.add(sym);
    out.push(sym);
  };
  const key = layer?.key || (layer?.themeId && layer?.name ? `${layer.themeId}|${layer.name}` : null);
  const mem = (key && members?.[key]) || (layer?.name && members?.[layer.name]) || null;
  if (Array.isArray(mem)) {
    for (const t of mem) push(typeof t === "string" ? t : t?.t ?? t?.ticker);
  }
  if (Array.isArray(layer?.holds)) {
    for (const h of layer.holds) push(typeof h === "string" ? h : h?.t ?? h?.ticker);
  }
  if (Array.isArray(layer?.tickers)) {
    for (const t of layer.tickers) push(t);
  }
  if (Array.isArray(layer?.tks)) {
    for (const t of layer.tks) push(t);
  }
  return out;
}

/**
 * Score a single group (either a Layer or rolled-up Theme) into a Theme Heat card.
 */
function scoreHeatGroup({
  id,
  name,
  themeName,
  layerName,
  themeId,
  layerObj,
  tickers,
  stockMap,
  quotes,
  profiles,
  ohlcByTicker,
  now,
}) {
  const rawConstituents = [];
  for (const t of tickers) {
    const s = stockMap?.[t];
    if (!s || !isOperatingEquity(s) || pinReason(s)) continue;
    const q = getQuote(quotes, t);
    const px = toFinitePos(q?.rthPrice) ?? toFinitePos(q?.price) ?? toFinitePos(s.close) ?? toFinitePos(s.price);
    const chg1d = toFinite(q?.change) ?? toFinite(s.chg_live) ?? toFinite(s.change_pct);
    const ret5d = toFinite(s.return_1w);
    const ret20d = toFinite(s.return_1m);
    const advRaw = toFinitePos(s.avg_dollar_vol_raw) ?? 0;
    const mcapRaw = toFinitePos(s.market_cap_raw) ?? 0;
    const dvolRatio = toFinitePos(s.dvol_ratio_5_20);
    const zvr = zvrFor(s, q, profiles, now) ?? toFinitePos(s.rel_volume);
    const cr = closingRange(q, s);
    const adr = toFinitePos(s.adr20) ?? toFinitePos(s.adr_pct);
    const rs = toFinite(s.rs_rank);
    const above50 = s.above_50ma === true || (toFinite(s.sma50_pct) != null && s.sma50_pct > 0);
    const lod = toFinitePos(q?.low) ?? toFinitePos(q?.dayLow) ?? toFinitePos(s.low);
    const off52 = toFinite(s.off_52w_high) ?? toFinite(s.pct_from_high);

    rawConstituents.push({
      t,
      ticker: t,
      stock: s,
      company: s.company || "",
      px,
      lod,
      chg: chg1d,
      ret1d: chg1d,
      ret5d,
      ret20d,
      zvr,
      cr,
      adr,
      rs,
      r3m: toFinite(s.return_3m),
      off52,
      advRaw,
      advM: advRaw > 0 ? round1(advRaw / 1e6) : null,
      mcapB: mcapRaw > 0 ? round1(mcapRaw / 1e9) : null,
      dvolRatio,
      above50,
      erDays: toFinite(s.earnings_days),
      ppCount: toFinite(s.pp_count_30d) ?? 0,
      layerObj,
      layerRs: toFinite(layerObj?.now),
    });
  }

  if (rawConstituents.length === 0) return null;

  const n = rawConstituents.length;
  const isSingleton = n === 1;

  // Rank constituents with unified 4-pillar Factor Score (same engine as Movers & Chart Dossier)
  const ranked = rankLiquidLeaders(rawConstituents, { ohlcByTicker });
  const stocks = ranked.rows.map((r) => {
    const bars = ohlcByTicker instanceof Map ? ohlcByTicker.get(r.t) : ohlcByTicker?.[r.t];
    const stopExt = computeStopExtMetrics({
      px: r.px,
      lod: r.lod,
      sma20Pct: r.stock?.sma20_pct,
      ema20: r.emaStack?.ema20,
      adr: r.adr,
      bars,
    });
    return {
      t: r.t,
      company: r.company,
      px: r.px,
      ret1d: r.ret1d,
      ret5d: r.ret5d,
      ret20d: r.ret20d,
      zvr: r.zvr,
      cr: r.cr,
      rs: r.rs,
      adr: r.adr,
      advM: r.advM,
      mcapB: r.mcapB,
      erDays: r.erDays,
      above50: r.above50,
      factorScore: r.factorScore,
      emaStack: r.emaStack,
      efficiency: r.efficiency,
      stopExt,
    };
  });

  // ── Aggregate Metrics ────────────────────────────────────────────────────
  const totalAdvM = rawConstituents.reduce((acc, r) => acc + r.advRaw, 0) / 1e6;
  const medAdvM = median(rawConstituents.map((r) => (r.advRaw > 0 ? r.advRaw / 1e6 : null))) ?? 0;
  const medDvol520 = median(rawConstituents.map((r) => r.dvolRatio)) ?? 1.0;
  const medZvr = median(rawConstituents.map((r) => r.zvr));

  const ret1dList = rawConstituents.map((r) => r.ret1d).filter((x) => x != null);
  const ret5dList = rawConstituents.map((r) => r.ret5d).filter((x) => x != null);
  const ret20dList = rawConstituents.map((r) => r.ret20d).filter((x) => x != null);

  const avg1d = mean(ret1dList);
  const avg5d = mean(ret5dList);
  const avg20d = mean(ret20dList);

  const green1d = rawConstituents.filter((r) => r.ret1d != null && r.ret1d > 0).length;
  const adv5d = rawConstituents.filter((r) => r.ret5d != null && r.ret5d > 0).length;
  const above50Count = rawConstituents.filter((r) => r.above50).length;
  const leadingEmaCount = stocks.filter((r) => r.emaStack?.tier === "Leading").length;
  const volMoversToday = rawConstituents.filter(
    (r) => r.ret1d != null && r.ret1d >= 1.0 && r.zvr != null && r.zvr >= 1.3 && (r.cr == null || r.cr >= 70)
  ).length;

  const pctGreen1d = Math.round((green1d / n) * 100);
  const pctAdv5d = Math.round((adv5d / n) * 100);
  const pctAbove50 = Math.round((above50Count / n) * 100);

  // Live Intraday Flow Score (powers the "⚡ Moving Today" sort):
  // Combines 1D return × live ZVR × intraday breadth (% Green 1D) + vol-confirmed pack bonus.
  const zvrMult = medZvr != null ? clamp(medZvr, 0.5, 3.0) : 1.0;
  const breadthMult = 0.4 + 0.6 * (green1d / n);
  const base1d = avg1d ?? 0;
  const todayScore = round2(
    (base1d >= 0 ? base1d * zvrMult * breadthMult : base1d * (1.2 - 0.4 * (green1d / n))) * 10 +
    volMoversToday * 6 +
    (green1d / n - 0.5) * 8
  );
  const medRs = median(rawConstituents.map((r) => r.rs));
  const layerRs = toFinite(layerObj?.now) ?? medRs ?? 50;
  const roc2Info = layerObj ? computeDruckenmillerRoc2(layerObj) : null;
  const roc2 = roc2Info?.roc2 ?? null;
  const roc2Regime = roc2Info?.regime ?? null;
  const roc2Tip = roc2Info?.tip ?? null;
  const layerSt = layerObj?.st ?? null;

  // ── 1. Turnover Pillar (/45, Cyan) ───────────────────────────────────────
  // Log-scaled institutional dollar volume (0..28) + volume expansion (dvol_5_20 & ZVR, 0..17)
  const totalAdvPts = totalAdvM > 1
    ? clamp(((Math.log10(totalAdvM) - 1.5) / (4.3 - 1.5)) * 18, 0, 18) // ~$30M -> 0, ~$20B -> 18
    : 0;
  const medAdvPts = medAdvM > 1
    ? clamp(((Math.log10(medAdvM) - 1.0) / (3.0 - 1.0)) * 10, 0, 10)   // $10M -> 0, $1B -> 10
    : 0;
  const dvolExpansionPts = clamp(((medDvol520 - 0.7) / 0.8) * 10, 0, 10); // 0.7x -> 0, 1.5x -> 10
  const zvrPts = medZvr != null ? clamp(((medZvr - 0.7) / 1.1) * 7, 0, 7) : 3.5;
  const turnoverPts = round2(clamp(totalAdvPts + medAdvPts + dvolExpansionPts + zvrPts, 0, 45));

  // ── 2. Breadth Pillar (/25, Purple) ──────────────────────────────────────
  // Advancing 5D (0..11) + Above 50d (0..8) + Green 1D (0..6)
  const adv5dPts = (adv5d / n) * 11;
  const above50Pts = (above50Count / n) * 8;
  const green1dPts = (green1d / n) * 6;
  const breadthPts = round2(clamp(adv5dPts + above50Pts + green1dPts, 0, 25));

  // ── 3. Momentum Pillar (/30, Gold) ───────────────────────────────────────
  // 5D return (0..9) + 20D return (0..9) + 1D return (0..3) + Layer RS (0..6) + ROC² (-6..+3)
  const m5Pts = avg5d != null ? clamp(((avg5d + 4) / 14) * 9, 0, 9) : 3.5;
  const m20Pts = avg20d != null ? clamp(((avg20d + 5) / 30) * 9, 0, 9) : 3.5;
  const m1Pts = avg1d != null ? clamp(((avg1d + 1.5) / 4.5) * 3, 0, 3) : 1.5;
  const rsPts = clamp(((layerRs - 40) / 60) * 6, 0, 6);
  let rocAdj = 0;
  if (roc2 != null) {
    if (roc2 >= 10) rocAdj = 3;
    else if (roc2 > 0) rocAdj = 1.5;
    else if (roc2 <= -15) rocAdj = -6;
    else if (roc2 <= -8) rocAdj = -2.5;
  }
  const momentumPts = round2(clamp(m5Pts + m20Pts + m1Pts + rsPts + rocAdj, 0, 30));

  const score = round2(clamp(turnoverPts + breadthPts + momentumPts, 0, 100));

  const isHealth = isHealthcareItem({
    theme: themeName,
    themeId,
    layer: layerName,
    sector: rawConstituents[0]?.stock?.sector,
    industry: rawConstituents[0]?.stock?.industry,
  });

  const isInflecting = Boolean(
    !isSingleton &&
    ((roc2 != null && roc2 >= 10 && pctAdv5d >= 50) ||
      (layerSt === "emerg" && pctAdv5d >= 60))
  );
  const isRollover = Boolean(roc2 != null && roc2 <= -15);

  return {
    id,
    name,
    theme: themeName,
    layer: layerName,
    themeId: themeId || null,
    layerSt,
    layerRs: Math.round(layerRs),
    roc2,
    roc2Regime,
    roc2Tip,
    isInflecting,
    isRollover,
    isHealth,
    isSingleton,
    score,
    todayScore,
    volMoversToday,
    turnoverPts,
    breadthPts,
    momentumPts,
    stockCount: n,
    totalAdvM: round1(totalAdvM),
    medAdvM: round1(medAdvM),
    medZvr: medZvr != null ? round2(medZvr) : null,
    avg1d: avg1d != null ? round2(avg1d) : null,
    avg5d: avg5d != null ? round2(avg5d) : null,
    avg20d: avg20d != null ? round2(avg20d) : null,
    green1d,
    pctGreen1d,
    adv5d,
    pctAdv5d,
    above50Count,
    pctAbove50,
    leadingEmaCount,
    stocks,
    tickers: stocks.map((s) => s.t),
  };
}

/**
 * Build ranked Theme Heat cards across either granular Layers (default — closest
 * to IronmanSec's 37+ thematic buckets) or rolled-up macro Themes.
 *
 * @param {{
 *   layers?: Array<object>,
 *   themes?: Array<object>,
 *   members?: Record<string, Array<string>>,
 *   stockMap?: Record<string, object>,
 *   quotes?: Map<string, object>|Record<string, object>,
 *   profiles?: object|null,
 *   ohlcByTicker?: Map<string, Array<object>>|Record<string, Array<object>>|null,
 *   granularity?: "layers"|"themes",
 *   now?: Date,
 * }} params
 */
export function buildThemeHeatBoard({
  layers = [],
  themes = [],
  members = {},
  stockMap = {},
  quotes = null,
  profiles = null,
  ohlcByTicker = null,
  granularity = "layers",
  now = new Date(),
} = {}) {
  const cards = [];

  if (granularity === "themes") {
    const byTheme = new Map();
    for (const l of Array.isArray(layers) ? layers : []) {
      if (!l) continue;
      const tName = l.theme || l.name;
      if (!tName) continue;
      let bucket = byTheme.get(tName);
      if (!bucket) {
        bucket = {
          id: l.themeId || tName,
          themeName: tName,
          themeId: l.themeId || null,
          tickers: new Set(),
          bestLayer: l,
        };
        byTheme.set(tName, bucket);
      }
      if ((l.now ?? -1) > (bucket.bestLayer?.now ?? -1)) bucket.bestLayer = l;
      for (const tk of extractLayerTickers(l, members)) bucket.tickers.add(tk);
    }
    // Also pick up any themes[] entries without layers
    for (const t of Array.isArray(themes) ? themes : []) {
      if (!t?.theme || byTheme.has(t.theme)) continue;
      const tks = new Set();
      for (const l of t.layers || []) {
        for (const tk of extractLayerTickers(l, members)) tks.add(tk);
      }
      if (tks.size > 0) {
        byTheme.set(t.theme, {
          id: t.themeId || t.theme,
          themeName: t.theme,
          themeId: t.themeId || null,
          tickers: tks,
          bestLayer: t.layers?.[0] || t,
        });
      }
    }

    for (const bucket of byTheme.values()) {
      const card = scoreHeatGroup({
        id: bucket.id,
        name: bucket.themeName,
        themeName: bucket.themeName,
        layerName: null,
        themeId: bucket.themeId,
        layerObj: bucket.bestLayer,
        tickers: [...bucket.tickers],
        stockMap,
        quotes,
        profiles,
        ohlcByTicker,
        now,
      });
      if (card) cards.push(card);
    }
  } else {
    const seenIds = new Set();
    for (const l of Array.isArray(layers) ? layers : []) {
      if (!l) continue;
      const tName = l.theme || "";
      const lName = l.name || tName;
      if (!lName) continue;
      const id = l.key || `${l.themeId || tName}|${lName}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const tks = extractLayerTickers(l, members);
      if (!tks.length) continue;

      const displayName = tName && lName && tName.toLowerCase() !== lName.toLowerCase()
        ? `${tName} · ${lName}`
        : lName;

      const card = scoreHeatGroup({
        id,
        name: displayName,
        themeName: tName || lName,
        layerName: lName,
        themeId: l.themeId || null,
        layerObj: l,
        tickers: tks,
        stockMap,
        quotes,
        profiles,
        ohlcByTicker,
        now,
      });
      if (card) cards.push(card);
    }
  }

  // Sort multi-stock themes cleanly above 1-stock references; tie-break by score -> adv5d -> totalAdvM
  cards.sort(
    (a, b) =>
      Number(a.isSingleton) - Number(b.isSingleton) ||
      b.score - a.score ||
      b.pctAdv5d - a.pctAdv5d ||
      b.totalAdvM - a.totalAdvM ||
      a.name.localeCompare(b.name)
  );

  cards.forEach((c, idx) => {
    c.rank = idx + 1;
  });

  // Top inflecting / emerging themes for the top banner (highest ROC² inflection with broad 5D participation)
  const emerging = cards
    .filter((c) => c.isInflecting)
    .sort((a, b) => (b.roc2 ?? 0) - (a.roc2 ?? 0) || b.score - a.score)
    .slice(0, 3);

  return {
    cards,
    emerging,
    counts: {
      total: cards.length,
      multiStock: cards.filter((c) => !c.isSingleton).length,
      inflecting: cards.filter((c) => c.isInflecting).length,
      rollover: cards.filter((c) => c.isRollover).length,
      broad: cards.filter((c) => !c.isSingleton && c.pctAdv5d >= 60).length,
    },
  };
}
