// ──────────────────────────────────────────────────────────────────────────
// ThemePulse — Confluence & Market Rotation Atlas (pure math engine)
// Powers the live ATLAS workspace view (?view=atlas) with zero React deps.
// ──────────────────────────────────────────────────────────────────────────
import {
  computeDruckenmillerRoc2,
  computeLiveLayerHeat,
  scoreZangerCandidate,
} from "./math.js";
import {
  buildGoToBriefingAnalysis,
  buildPresetScreensDigest,
  buildTier1ConfluenceSetups,
} from "./gotoAnalysis.js";

const HEALTH_RE = /\b(health|biotech|pharma|medtech|medical|oncology|genomics|glp-1|therapeutics|hospital|managed care|diagnostics|life sci)/i;

export function isHealthcareLayer(l) {
  return HEALTH_RE.test(`${l?.theme || ""} ${l?.name || ""}`);
}

export function buildBreadthWaveSeries(breadth, days = 15) {
  const hist = Array.isArray(breadth?.history) ? breadth.history : [];
  if (!hist.length) return [];
  const adMap = new Map();
  for (const r of Array.isArray(breadth?.ad_history) ? breadth.ad_history : []) {
    if (r?.date) adMap.set(r.date, r);
  }
  const slice = hist.slice(-Math.max(5, Math.min(60, days)));
  let peakP20 = -Infinity;
  return slice.map((r, i) => {
    const p20 = typeof r.p20 === "number" ? r.p20 : null;
    const p50 = typeof r.p50 === "number" ? r.p50 : null;
    const p200 = typeof r.p200 === "number" ? r.p200 : null;
    const p1020 = typeof r.p1020 === "number" ? r.p1020 : null;
    if (p20 != null && p20 > peakP20) peakP20 = p20;
    const prev = i > 0 ? slice[i - 1] : null;
    const d20 = p20 != null && prev?.p20 != null ? +(p20 - prev.p20).toFixed(1) : 0;
    const d1020 = p1020 != null && prev?.p1020 != null ? +(p1020 - prev.p1020).toFixed(1) : 0;
    const ad = adMap.get(r.date) || null;
    let phase = "NEUTRAL";
    if (p20 != null) {
      if (p20 < 25) phase = "WASHOUT";
      else if (d20 >= 4 && p20 < 58) phase = "THRUST";
      else if (p20 >= 58 && d20 >= -3) phase = "CLEAN";
      else if (p20 < peakP20 - 5 && d1020 >= 0) phase = "ROTATION";
      else if (d20 <= -5) phase = "CAUTION";
      else phase = p20 >= 50 ? "CONSTRUCTIVE" : "BUILDING";
    }
    return {
      date: r.date,
      shortDate: r.date ? r.date.slice(5) : "",
      p20,
      p50,
      p200,
      p1020,
      d20,
      d1020,
      adv: ad?.adv ?? null,
      dec: ad?.dec ?? null,
      nh: ad?.nh ?? null,
      nl: ad?.nl ?? null,
      phase,
    };
  });
}

export function buildQqqBreadthWaveSeries(qqqBreadth, days = 15) {
  const hist = Array.isArray(qqqBreadth?.history) ? qqqBreadth.history : [];
  if (!hist.length) return [];
  const slice = hist.slice(-Math.max(5, Math.min(60, days)));
  return slice.map((r) => {
    const adv = typeof r.adv === "number" ? r.adv : null;
    const dec = typeof r.dec === "number" ? r.dec : null;
    const total = adv != null && dec != null ? adv + dec : 0;
    return {
      date: r.date,
      shortDate: r.date ? r.date.slice(5) : "",
      qqq: typeof r.qqq === "number" ? r.qqq : null,
      p20: typeof r.p20 === "number" ? r.p20 : null,
      p50: typeof r.p50 === "number" ? r.p50 : null,
      p200: typeof r.p200 === "number" ? r.p200 : null,
      adv,
      dec,
      pctAdv: total > 0 ? Math.round((adv / total) * 100) : null,
    };
  });
}

export function diagnoseMarketPosture(series, damagedCount = 0) {
  if (!series?.length) {
    return {
      label: "WAITING FOR DATA",
      tone: "neutral",
      summary: "Loading breadth & rotation telemetry.",
    };
  }
  const last = series[series.length - 1];
  const prev = series.length >= 2 ? series[series.length - 2] : last;
  const p20Peak = Math.max(...series.map((x) => x.p20 ?? -999));
  const p20Cooling = last.p20 != null && p20Peak - last.p20 >= 6;
  const structRising = last.p1020 != null && prev.p1020 != null && last.p1020 >= prev.p1020;

  if (damagedCount >= 8 && p20Cooling && structRising) {
    return {
      label: `BIFURCATED ROTATION (${damagedCount} DMG)`,
      tone: "warn",
      summary: `Short-term breadth cooled (${last.p20}% >20d off ${p20Peak}% peak) while 10/20 EMA structure rose to ${last.p1020}%. Stay selective: Tier-1 5/5 setups in inflecting groups only.`,
    };
  }
  if (damagedCount >= 8 || (last.p20 != null && last.p20 < 35)) {
    return {
      label: `DEFENSIVE CAUTION (${damagedCount} DMG)`,
      tone: "bad",
      summary: `Elevated leader distribution (${damagedCount} RS 90+ leaders hit). Tighten stops and avoid chasing breakouts.`,
    };
  }
  if (last.p20 != null && last.p20 >= 55 && damagedCount <= 4) {
    return {
      label: `CLEAN UPTREND (${damagedCount} DMG)`,
      tone: "good",
      summary: `Broad participation (${last.p20}% >20d, ${last.p1020 ?? "—"}% 10/20 EMA) with minimal leader damage. Full aggression on Tier-1 & Early breakouts.`,
    };
  }
  return {
    label: `SELECTIVE ROTATION (${damagedCount} DMG)`,
    tone: "info",
    summary: `Mixed breadth (${last.p20 ?? "—"}% >20d, ${last.p1020 ?? "—"}% 10/20 EMA). Focus on highest-RS themes with positive ROC² inflections.`,
  };
}

export function buildRoc2QuadrantData(layers, { excludeHealth = true } = {}) {
  const out = [];
  for (const l of layers || []) {
    if (!l || l.now == null) continue;
    if (excludeHealth && isHealthcareLayer(l)) continue;
    const d2 = computeDruckenmillerRoc2(l);
    const now = Math.round(l.now);
    const w1 = Math.round(l.w1 ?? l.now);
    const w2 = Math.round(l.w2 ?? w1);
    const m1 = Math.round(l.m1 ?? w2);
    const roc2 = d2?.roc2 ?? 0;
    const v1 = d2?.v1 ?? (now - w1);
    let quad = "consolidating";
    if (now >= 70 && roc2 >= 0) quad = "crown";
    else if (roc2 >= 15) quad = "inflect";
    else if (roc2 <= -15) quad = "rollover";
    else if (now >= 70) quad = "consolidating";
    else quad = roc2 >= 0 ? "inflect" : "rollover";

    out.push({
      key: l.key || `${l.themeId}|${l.name}`,
      theme: l.theme,
      themeId: l.themeId,
      name: l.name,
      st: l.st || "lag",
      now,
      w1,
      w2,
      m1,
      v1,
      roc2,
      mark: d2?.mark || "",
      regime: d2?.regime || "",
      quad,
      topTickers: (l.holds || []).slice(0, 5).map((h) => h.t).filter(Boolean),
      layerObj: l,
    });
  }
  return out.sort((a, b) => b.roc2 - a.roc2 || b.now - a.now);
}

export function buildThemeTrajectoryFlow(layers) {
  const byTheme = new Map();
  for (const l of layers || []) {
    if (!l?.theme || l.now == null) continue;
    if (!byTheme.has(l.theme)) byTheme.set(l.theme, []);
    byTheme.get(l.theme).push(l);
  }
  const rows = [];
  for (const [theme, list] of byTheme.entries()) {
    const n = list.length;
    const avg = (fn) => Math.round(list.reduce((s, x) => s + fn(x), 0) / n);
    const now = avg((x) => x.now ?? 0);
    const w1 = avg((x) => x.w1 ?? x.now ?? 0);
    const w2 = avg((x) => x.w2 ?? x.w1 ?? x.now ?? 0);
    const m1 = avg((x) => x.m1 ?? x.w2 ?? x.now ?? 0);
    const roc2 = avg((x) => computeDruckenmillerRoc2(x)?.roc2 ?? 0);
    const topByNow = [...list].sort((a, b) => (b.now ?? 0) - (a.now ?? 0))[0];
    const topByRoc = [...list].sort(
      (a, b) => (computeDruckenmillerRoc2(b)?.roc2 ?? -999) - (computeDruckenmillerRoc2(a)?.roc2 ?? -999)
    )[0];
    const topRocVal = computeDruckenmillerRoc2(topByRoc)?.roc2 ?? 0;
    const leadNote = topRocVal >= 25
      ? `${topByRoc.name} (+${Math.round(topRocVal)}↗)`
      : `${topByNow.name} (${Math.round(topByNow.now ?? 0)})`;
    rows.push({
      theme,
      layerCount: n,
      m1,
      w2,
      w1,
      now,
      d1w: now - w1,
      d1m: now - m1,
      roc2,
      leadNote,
      leadLayer: topByNow,
    });
  }
  return rows.sort((a, b) => b.now - a.now || b.roc2 - a.roc2);
}

export function buildDayByDayLayerHeatmap(rankHistory, layers, {
  days = 8,
  excludeHealth = true,
  mode = "risers",
  limit = 14,
} = {}) {
  if (!rankHistory || typeof rankHistory !== "object" || !layers?.length) {
    return { dates: [], rows: [] };
  }
  const allDates = Object.keys(rankHistory)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && rankHistory[d]?.layers)
    .sort();
  if (!allDates.length) return { dates: [], rows: [] };

  const dates = allDates.slice(-Math.max(4, Math.min(15, days)));
  const rows = [];
  for (const l of layers) {
    if (!l) continue;
    if (excludeHealth && isHealthcareLayer(l)) continue;
    const key = l.key || `${l.themeId}|${l.name}`;
    const ranks = dates.map((d) => {
      const v = rankHistory[d]?.layers?.[key];
      return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
    });
    const valid = ranks.filter((v) => v != null);
    if (valid.length < 2) continue;
    const latest = ranks[ranks.length - 1] ?? Math.round(l.now ?? 0);
    const start = ranks.find((v) => v != null) ?? latest;
    const ref5Idx = Math.max(0, ranks.length - 6);
    const ref5 = ranks[ref5Idx] ?? start;
    const delta5d = latest - ref5;
    const deltaWin = latest - start;
    const d2 = computeDruckenmillerRoc2(l);
    rows.push({
      key,
      theme: l.theme,
      name: l.name,
      ranks,
      latest,
      delta5d,
      deltaWin,
      roc2: d2?.roc2 ?? 0,
      topTickers: (l.holds || []).slice(0, 3).map((h) => h.t).filter(Boolean),
      layerObj: l,
    });
  }

  if (mode === "risers") {
    rows.sort((a, b) => b.delta5d - a.delta5d || b.roc2 - a.roc2 || b.latest - a.latest);
  } else if (mode === "faders") {
    rows.sort((a, b) => a.delta5d - b.delta5d || a.roc2 - b.roc2);
  } else {
    rows.sort((a, b) => b.latest - a.latest || b.delta5d - a.delta5d);
  }

  return {
    dates,
    rows: rows.slice(0, limit),
  };
}

export function buildLiveAtlasConfluence({
  stockMap = {},
  layers = [],
  themes = [],
  tickerLayer = {},
  tiers = {},
  members = {},
  spyChg = null,
} = {}) {
  const allScored = [];
  const zvrByTicker = new Map();
  const breakoutSet = new Set();

  for (const [tk, s] of Object.entries(stockMap || {})) {
    if (!s || !tk) continue;
    const lyr = tickerLayer?.[tk] || null;
    const tier = tiers?.[tk] || lyr?.st || null;
    const q = typeof s.price === "number" && s.price > 0
      ? {
          price: s.price,
          change: s.change ?? s.chg_1d ?? null,
          high: s.day_high ?? s.high ?? null,
          low: s.day_low ?? s.low ?? null,
          open: s.open ?? null,
          volume: s.volume ?? null,
        }
      : null;
    const scored = scoreZangerCandidate({ s, q, layer: lyr, tier, unfiltered: true });
    if (!scored) continue;
    allScored.push(scored);
    if (scored.zvr != null) zvrByTicker.set(tk, scored.zvr);
    if (scored.isBreakout) breakoutSet.add(tk);
  }

  const goToAnalysis = buildGoToBriefingAnalysis({
    allScored,
    stockMap,
    tickerLayer,
    layers,
    themes,
  });
  const presetScreens = buildPresetScreensDigest({
    allScored,
    stockMap,
    tickerLayer,
    layers,
    themes,
  });
  const liveLayerHeat = computeLiveLayerHeat(layers, members, stockMap, {
    zvrByTicker,
    breakoutSet,
    spyChg,
  });
  const bestSetups = buildTier1ConfluenceSetups({
    goToAnalysis,
    presetScreens,
    liveLayerHeat,
    layers,
    tickerLayer,
    stockMap,
    spyChg,
  });

  // Live Leader Damage (RS >= 90 down >= 3%)
  const damagedLeaders = allScored
    .filter((r) => (r.rs ?? 0) >= 90 && (r.chg ?? 0) <= -3.0)
    .sort((a, b) => (a.chg ?? 0) - (b.chg ?? 0))
    .slice(0, 12);

  return {
    bestSetups,
    liveLayerHeat,
    goToAnalysis,
    presetScreens,
    damagedLeaders,
  };
}

export function selectDailyBriefIndexEntries(briefIndex, zangerIndex, maxDays = 7) {
  // Prefer latest PM or Intraday snapshot per distinct trading date
  const byDate = new Map();
  const zList = Array.isArray(zangerIndex?.briefs) ? zangerIndex.briefs : [];
  for (const z of zList) {
    if (!z?.date || !z?.file) continue;
    if (!byDate.has(z.date)) {
      byDate.set(z.date, { date: z.date, zangerFile: z.file, zangerLabel: z.label, briefFile: null, briefLabel: null, regime: null });
    }
  }
  const bList = Array.isArray(briefIndex?.briefs) ? briefIndex.briefs : (Array.isArray(briefIndex) ? briefIndex : []);
  for (const b of bList) {
    if (!b?.date || !b?.file) continue;
    const cur = byDate.get(b.date) || { date: b.date, zangerFile: null, zangerLabel: null, briefFile: null, briefLabel: null, regime: b.regime || null };
    // Prefer pm brief over intraday over am for a clean EOD record of that day
    const rank = (f) => (f?.includes("-pm.") ? 3 : f?.includes("-intraday-") ? 2 : 1);
    if (!cur.briefFile || rank(b.file) > rank(cur.briefFile)) {
      cur.briefFile = b.file;
      cur.briefLabel = b.label || b.date;
      if (b.regime) cur.regime = b.regime;
    }
    byDate.set(b.date, cur);
  }
  return [...byDate.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, maxDays);
}

function formatRegimeText(regime, fallback = "Active Session") {
  if (!regime) return fallback;
  if (typeof regime === "string") return regime;
  if (typeof regime === "object") {
    const main = regime.status || regime.posture || regime.stance || regime.label || "";
    const exp = regime.exposure || regime.exposurePosture || regime.grossExposure || (regime.exposurePct != null ? `${regime.exposurePct}%` : "");
    const parts = [
      typeof main === "string" ? main.trim() : "",
      typeof exp === "string" && exp.trim() ? `Exposure ${exp.trim()}` : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : fallback;
  }
  return String(regime);
}

export function normalizeHistoricalDaySetups({ date, zangerSnap, briefSnap, stockMap = {} } = {}) {
  const out = [];
  const seen = new Set();

  const livePxOf = (tk) => {
    const s = stockMap?.[tk];
    if (!s) return null;
    if (typeof s.price === "number" && s.price > 0) return s.price;
    if (typeof s.close === "number" && s.close > 0) return s.close;
    return null;
  };

  // 1. Prefer persisted 5-Point Tier-1 bestSetups from zangerSnap when available
  if (zangerSnap?.bestSetups?.tier1?.length) {
    for (const p of zangerSnap.bestSetups.tier1) {
      if (!p?.ticker || seen.has(p.ticker)) continue;
      seen.add(p.ticker);
      const refPx = p.price ?? null;
      const curPx = livePxOf(p.ticker);
      const retPct = refPx && curPx ? +(((curPx - refPx) / refPx) * 100).toFixed(2) : null;
      out.push({
        ticker: p.ticker,
        score: p.confluenceScore ?? 4,
        tier: p.confluenceScore >= 5 ? "T1 (5/5)" : p.confluenceScore === 4 ? "T1 (4/5)" : "T2 (3/5)",
        grade: p.grade || "A",
        theme: p.theme || "—",
        layer: p.layer || "—",
        screens: (p.screens || []).join("+"),
        tags: p.confluenceTags || [],
        refPx,
        stopPx: p.stopPx ?? (refPx ? +(refPx * 0.93).toFixed(2) : null),
        curPx,
        retPct,
        rMult: retPct != null ? +(retPct / 7).toFixed(2) : null,
        rs: p.rs ?? null,
        note: p.topHeadline || "",
      });
    }
  }

  // 2. Supplement with written daily brief focusSetups (rich historical daily record!)
  for (const f of Array.isArray(briefSnap?.focusSetups) ? briefSnap.focusSetups : []) {
    const tk = String(f?.ticker || "").toUpperCase();
    if (!tk || seen.has(tk)) continue;
    seen.add(tk);
    const refPx = typeof f.price === "number" ? f.price : null;
    const curPx = livePxOf(tk);
    const retPct = refPx && curPx ? +(((curPx - refPx) / refPx) * 100).toFixed(2) : null;
    const g = String(f.grade || "A");
    const estScore = g.startsWith("A+") ? 5 : g.startsWith("A") ? 4 : 3;
    out.push({
      ticker: tk,
      score: estScore,
      tier: estScore >= 5 ? "Focus (A+)" : estScore === 4 ? "Focus (A)" : "Focus (B)",
      grade: g,
      theme: f.theme || "—",
      layer: f.layer || "—",
      screens: f.stageTag ? String(f.stageTag).split("/")[0].trim() : "Daily Brief Focus",
      tags: [f.rvol ? `ZVR ${f.rvol}×` : null, f.cr != null ? `CR ${f.cr}%` : null, f.rs ? `RS ${f.rs}` : null].filter(Boolean),
      refPx,
      stopPx: typeof f.stop === "number" ? f.stop : (refPx ? +(refPx * 0.93).toFixed(2) : null),
      curPx,
      retPct,
      rMult: retPct != null ? +(retPct / 7).toFixed(2) : null,
      rs: f.rs ?? null,
      note: f.note || "",
    });
  }

  const fallbackRegime = zangerSnap?.leaderDamage?.damagedLeaders?.length >= 8 ? "Caution (8+ DMG)" : "Active Session";
  return {
    date,
    headline: typeof briefSnap?.headline === "string" ? briefSnap.headline : (typeof zangerSnap?.subject === "string" ? zangerSnap.subject : `${date} Session`),
    regime: formatRegimeText(briefSnap?.regime, fallbackRegime),
    damagedCount: zangerSnap?.leaderDamage?.damagedLeaders?.length ?? null,
    setups: out,
  };
}
