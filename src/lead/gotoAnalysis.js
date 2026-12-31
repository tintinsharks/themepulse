// Pure Go-To Screen Leading Tickers (by Grade) & Theme Cluster Analysis engine.
// Shared by both Node briefing scripts (scripts/zanger-scan.mjs & zanger-briefing.mjs)
// and the React Brief UI (src/lead/Brief.jsx & ZangerBriefSection.jsx).

import {
  computeDruckenmillerRoc2,
  isHealthcareItem,
  scoreAPlusSetup,
  stockThrust,
} from "./math.js";
import { filterRecentHeadlines } from "./briefLive.js";
import { resolveGroupScoreOpts } from "./oneilMath.js";

export const GOTO_STORAGE_KEY = "tp-brief-goto-preset-v2";

export const DEFAULT_GOTO_EXCLUDED = [
  "Financial Services",
  "Utilities",
  "Shipping",
  "Financials",
  "Basic Materials",
  "Communication Services",
  "Industrials",
  "Agriculture",
  "Energy",
  "Materials",
];

export const DEFAULT_GOTO_PRESET = {
  catTab: "all",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: true,
  onlyFresh: true,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: DEFAULT_GOTO_EXCLUDED,
  dynamicRotation: true,
  minAdr: 3.5,
  minZvr: 1.0,
  minRs: 0,
  epsOnly: false,
  cleanOnly: false,
};

export const ALL_PRESET = {
  catTab: "all",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.0,
  minZvr: 1.0,
  minRs: 0,
  epsOnly: false,
  cleanOnly: false,
};

export const EARLY_PRESET = {
  catTab: "all",
  baseFilter: "core",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: true,
  onlyFresh: true,
  onlyEmaStack: true,
  onlyEarly: true,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.5,
  minZvr: 1.0,
  minRs: 85,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "rs", d: -1 },
};

export const PULLBACK_PRESET = {
  catTab: "all",
  baseFilter: "core",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: true,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.5,
  minZvr: 1.0,
  minRs: 85,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "rs", d: -1 },
};

export const BREAKOUTS_PRESET = {
  catTab: "bo",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: true,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.5,
  minZvr: 1.5,
  minRs: 75,
  epsOnly: false,
  cleanOnly: false,
};

export const TIGHT_BASES_PRESET = {
  catTab: "all",
  baseFilter: "core",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: true,
  onlyFresh: true,
  onlyEmaStack: true,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: true,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  minDollarVol: 20e6,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.5,
  minZvr: 1.0,
  minRs: 80,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "rs", d: -1 },
};

// Dual-Engine Confluence preset: Theme & Layer Tail-Wind × Breakout & Setup Engine
// (excludes rolling-over ROC² layers <= -15, sorted by Confluence score descending).
export const CONFLUENCE_PRESET = {
  catTab: "all",
  baseFilter: "core",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  onlyConfluence: true,
  minDollarVol: 20e6,
  noHealth: false,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.0,
  minZvr: 1.0,
  minRs: 0,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "confluence", d: -1 },
};

// Single-click "Today's Best" preset: 5-rule mechanical Lock-In breakouts across the full universe
// (CR >= 75%, ZVR 1.3x–8.0x, Chg >= +3%, 2+ breakout tags or ZANGER/QMAG, RS >= 50, ADR >= 3%, $20M+)
// sorted by Actionable A+ Score descending. Works in both uptrends and rotation/reversal days.
export const TODAYS_BEST_PRESET = {
  catTab: "bo",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyRvolBull: false,
  onlyRvolBear: false,
  onlyLockIn: true,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  onlyConfluence: false,
  minDollarVol: 20e6,
  noHealth: false,
  themeFilter: null,
  excludedThemes: [],
  minAdr: 3.0,
  minZvr: 1.3,
  minRs: 50,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "aplus", d: -1 },
};

// Single-click "Power Flags" preset ("Next-BB" high-velocity in-motion flags):
// My 2026 DNA >= 75 (A/A+), $5B+ cap & $75M+ ADV ($10B+ full size, $5-10B half-size badge),
// <= +15% prior 20d SMA, within 8% of 52wH, ER > 10d, 2DT / Anticipation / tight flag or live BO.
export const POWER_FLAGS_PRESET = {
  catTab: "all",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyRvolBull: false,
  onlyRvolBear: false,
  onlyLockIn: false,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyEarly: false,
  onlyPullback: false,
  only2dt: false,
  only8w: false,
  onlyVsSpy: false,
  onlyPp: false,
  onlyConfluence: false,
  onlyPowerFlag: true,
  minDollarVol: 0,
  noHealth: true,
  themeFilter: null,
  excludedThemes: [],
  minAdr: null,
  minZvr: 1.0,
  minRs: 0,
  epsOnly: false,
  cleanOnly: false,
  defaultSort: { k: "chg", d: -1 },
};

// 5-rule mechanical Lock-In breakout filter:
// CR >= 75% (no squats), ZVR 1.3x–8.0x (no weak drifts or opening climax blowoffs),
// Chg >= +3.0% (real expansion), and multi-tag breakout confirmation (2+ tags or ZANGER/QMAG).
export function isRowMechanicalLockIn(r, {
  minCr = 75,
  minZvr = 1.3,
  maxZvr = 8.0,
  minChg = 3.0,
} = {}) {
  if (!r || !r.isBreakout) return false;
  const cr = r.cr;
  const zvr = r.zvr;
  const chg = r.chg;
  if (typeof cr !== "number" || !Number.isFinite(cr) || cr < minCr) return false;
  if (typeof zvr !== "number" || !Number.isFinite(zvr) || zvr < minZvr || zvr > maxZvr) return false;
  if (typeof chg !== "number" || !Number.isFinite(chg) || chg < minChg) return false;
  const tags = Array.isArray(r.breakoutTypes) ? r.breakoutTypes : [];
  return tags.length >= 2 || tags.includes("ZANGER") || tags.includes("QMAG");
}

// Early wake-up: green / above open, not yet extended (> 1.15x ADR or > +4.5%)
export function isRowEarlyWakeup(r) {
  if (!r) return false;
  const adr = typeof r.adr === "number" && Number.isFinite(r.adr) && r.adr > 0 ? r.adr : 4.0;
  const maxChg = Math.max(4.5, adr * 1.15);
  const chg = typeof r.chg === "number" && Number.isFinite(r.chg) ? r.chg : null;
  const fo = typeof r.fromOpen === "number" && Number.isFinite(r.fromOpen) ? r.fromOpen : null;
  if (chg != null && chg > maxChg) return false;
  const movingUp = fo != null ? fo >= 0 : (chg != null && chg >= 0);
  return movingUp && (chg == null || chg >= -1.0);
}

// Druckenmiller ROC² rollover guardrail: flags layers accelerating down / rolling over (<= -15)
// so pullback buyers avoid catching falling knives in deteriorating groups.
export function isLayerRoc2Rollover(layer) {
  const d2 = computeDruckenmillerRoc2(layer);
  return Boolean(d2 && d2.roc2 <= -15 && (d2.regime === "rollover" || d2.regime === "falling"));
}

// Elite 50d/8w pullback leader: above 50d SMA, price >= $5, resting near/below 20d SMA
// going into the session (-12%..+1.0%), within 22% of 52wH, dry pullback volume (<= 1.05x),
// and NOT inside a rolling-over / accelerating-down ROC² layer (<= -15).
export function isRowPullback50(r, stockMap, tickerLayer = null) {
  if (!r) return false;
  const s = stockMap?.[r.ticker] || null;
  const px = r.price ?? s?.close ?? 0;
  if (!(px >= 5)) return false;
  if (r.below50 === true || s?.above_50ma === false || s?.above_50ma === 0) return false;
  const eodSma20 = typeof s?.sma20_pct === "number" && Number.isFinite(s.sma20_pct)
    ? s.sma20_pct
    : (typeof r.sma20Pct === "number" && Number.isFinite(r.sma20Pct) ? r.sma20Pct : null);
  if (eodSma20 == null || eodSma20 > 1.0 || eodSma20 < -12) return false;
  const off52 = typeof s?.off_52w_high === "number" && Number.isFinite(s.off_52w_high)
    ? s.off_52w_high
    : (typeof r.off52 === "number" && Number.isFinite(r.off52) ? r.off52 : null);
  if (off52 != null && off52 < -22) return false;
  const pbVol = s?.pullback_vol_ratio;
  if (typeof pbVol === "number" && Number.isFinite(pbVol) && pbVol > 1.05) return false;
  const layerObj = tickerLayer?.[r.ticker] || null;
  if (layerObj && isLayerRoc2Rollover(layerObj)) return false;
  return true;
}

// 2-Day Tight coil (O'Neil / Minervini tight closes signaling supply exhaustion)
export function isRow2dt(r, stockMap) {
  if (!r) return false;
  if (r.twoDayTight === true) return true;
  const s = stockMap?.[r.ticker];
  return Boolean(s?.two_day_tight === 1 || s?.two_day_tight === true);
}

// 8-Week MA support touch / bounce (touch_8w / bounce_8w, or within -2.5%..+3.5% of rising 8w MA)
export function isRow8w(r, stockMap) {
  if (!r) return false;
  if (r.near8w === true) return true;
  const s = stockMap?.[r.ticker];
  if (!s) return false;
  if (s.touch_8w === 1 || s.bounce_8w === 1) return true;
  return typeof s.pct_from_8w === "number" && Number.isFinite(s.pct_from_8w) && s.pct_from_8w >= -2.5 && s.pct_from_8w <= 3.5;
}

const CATALYST_PATTERNS = [
  { re: /\b(beats?\s+by|earnings?\s+beat|eps\s+beat|top(?:s|ped)\s+estimates?|blowout|strong\s+q[1-4]|q[1-4]\s+results?)\b/i, label: "earnings beats" },
  { re: /\b(raises?\s+guidance|ups?\s+outlook|guidance\s+above|outlook\s+raised|lifts?\s+forecast)\b/i, label: "raised guidance" },
  { re: /\b(upgrade[ds]?|price\s+target\s+raised|pt\s+raised|outperform|overweight|initiates?\s+(?:at\s+)?buy|bullish)\b/i, label: "analyst upgrades" },
  { re: /\b(acquir|buyout|takeover|merger|strategic\s+alternatives|deal\s+to\s+buy)\b/i, label: "M&A / deal activity" },
  { re: /\b(ai\b|artificial\s+intelligence|cloud|cyber|zero\s+trust|endpoint|ransomware|security|data\s+center)\b/i, label: "AI / cloud / security demand" },
  { re: /\b(contract|partnership|awarded|wins?\s+deal|launches?|expansion|record\s+backlog)\b/i, label: "contract / product catalysts" },
  { re: /\b(buyback|repurchase|dividend|special\s+dividend)\b/i, label: "capital return / buybacks" },
];

export function detectCatalystDrivers(titles = []) {
  const hits = [];
  const joined = titles.filter(Boolean).join(" | ");
  if (!joined) return hits;
  for (const p of CATALYST_PATTERNS) {
    if (p.re.test(joined)) hits.push(p.label);
  }
  return hits.slice(0, 3);
}

const THEME_ROTATION_ALIASES = {
  "financial services": "financials",
  "basic materials": "materials",
};

function normThemeKey(name) {
  const k = String(name || "").trim().toLowerCase();
  return THEME_ROTATION_ALIASES[k] || k;
}

// Dynamically resolve excluded themes: cyclical/defensive themes in
// DEFAULT_GOTO_EXCLUDED (Energy, Industrials, Materials, Defense, Financials, etc.)
// are un-excluded when they achieve confirmed `lead` status or median RS >= 85
// (opt-in via `preset.dynamicRotation !== false`).
export function resolveExcludedThemes(preset = DEFAULT_GOTO_PRESET, { layers = [], themes = [] } = {}) {
  const p = { ...DEFAULT_GOTO_PRESET, ...(preset || {}) };
  const base = Array.isArray(p.excludedThemes) ? p.excludedThemes : DEFAULT_GOTO_EXCLUDED;
  const layerList = Array.isArray(layers) ? layers : [];
  const themeList = Array.isArray(themes) ? themes : [];

  if (p.dynamicRotation === false || (!layerList.length && !themeList.length)) {
    return { excluded: new Set(base), unexcluded: [] };
  }

  const promotedKeys = new Set();

  // 1. Theme-level leadership or median RS >= 85
  for (const t of themeList) {
    const key = normThemeKey(t?.theme);
    if (!key) continue;
    const medRs = t?.stats?.rsMed ?? t?.rsMed ?? t?.medianRs ?? null;
    if (t?.st === "lead" || (typeof medRs === "number" && Number.isFinite(medRs) && medRs >= 85)) {
      promotedKeys.add(key);
    }
  }

  // 2. Layer-level leadership or median RS >= 85 grouped by canonical theme
  const layersByKey = new Map();
  for (const l of layerList) {
    const key = normThemeKey(l?.theme);
    if (!key) continue;
    if (!layersByKey.has(key)) layersByKey.set(key, []);
    layersByKey.get(key).push(l);
  }
  for (const [key, list] of layersByKey.entries()) {
    if (promotedKeys.has(key)) continue;
    const rsVals = list
      .map((l) => l?.stats?.rsMed ?? l?.rsMed ?? l?.medianRs ?? null)
      .filter((v) => typeof v === "number" && Number.isFinite(v))
      .sort((a, b) => a - b);
    const mid = rsVals.length >> 1;
    const medRs = rsVals.length
      ? (rsVals.length % 2 ? rsVals[mid] : (rsVals[mid - 1] + rsVals[mid]) / 2)
      : null;
    if (medRs != null && medRs >= 85) {
      promotedKeys.add(key);
      continue;
    }
    const leadCount = list.filter((l) => l?.st === "lead").length;
    const brkCount = list.filter((l) => l?.st === "brk").length;
    const nowVals = list.map((l) => l?.now).filter((v) => typeof v === "number" && Number.isFinite(v));
    const avgNow = nowVals.length ? nowVals.reduce((s, v) => s + v, 0) / nowVals.length : 0;
    if (leadCount > 0 && (leadCount / list.length >= 0.5 || (avgNow >= 75 && brkCount === 0))) {
      promotedKeys.add(key);
    }
  }

  const excluded = new Set();
  const unexcluded = [];
  for (const name of base) {
    if (promotedKeys.has(normThemeKey(name))) {
      unexcluded.push(name);
    } else {
      excluded.add(name);
    }
  }
  return { excluded, unexcluded };
}

// Apply Go-To preset criteria to an array of scoreZangerCandidate rows.
export function filterGoToCandidates(allScored = [], { preset = DEFAULT_GOTO_PRESET, stockMap = {}, tickerLayer = {}, layers = [], themes = [] } = {}) {
  const p = { ...DEFAULT_GOTO_PRESET, ...(preset || {}) };
  const { excluded: excl } = resolveExcludedThemes(p, { layers, themes });

  return (Array.isArray(allScored) ? allScored : []).filter((r) => {
    if (!r?.ticker) return false;
    const s = stockMap?.[r.ticker];
    const tl = tickerLayer?.[r.ticker];
    if (p.baseFilter === "core" && !(r.inCoreBase ?? true)) return false;
    if (p.baseFilter === "adr5liq" && !r.inAdr5Liq) return false;
    if (p.catTab === "bo" && !r.isBreakout) return false;
    if (p.catTab === "zanger" && !r.qualifiesZanger) return false;
    if (p.catTab === "rsl" && !r.rsl) return false;
    if (p.catTab === "leaders" && !(r.tier === "lead" && r.layerStatus === "lead")) return false;
    if (p.boFilter && !(r.breakoutTypes || []).includes(p.boFilter)) return false;
    if (p.only9M) {
      const v = r.volume ?? s?.volume ?? 0;
      if (!r.is9M && v < 8_900_000) return false;
    }
    if (p.onlyNear52w && !(typeof r.off52 === "number" && Number.isFinite(r.off52) && r.off52 >= -15)) return false;
    if (p.onlyFresh) {
      const fresh = r.isFresh != null
        ? Boolean(r.isFresh)
        : Boolean(s?.sma20_pct != null && s.sma20_pct >= -1.0 && (s.sma20_pct / Math.max(s.adr20 ?? s.adr_pct ?? 4, 1.5)) <= 2.0);
      if (!fresh) return false;
    }
    if (p.onlyEmaStack && !(r.emaStack ?? Boolean(s?.ema_stack))) return false;
    if (p.onlyEarly && !isRowEarlyWakeup(r)) return false;
    if (p.onlyPullback && !isRowPullback50(r, stockMap, tickerLayer)) return false;
    if (p.only2dt && !isRow2dt(r, stockMap)) return false;
    if (p.only8w && !isRow8w(r, stockMap)) return false;
    if (p.onlyLockIn && !isRowMechanicalLockIn(r)) return false;
    if (p.onlyPp && (r.ppCount ?? s?.pp_count_30d ?? 0) < 2) return false;
    if (p.minDollarVol > 0 && (r.avgDollarVol ?? s?.avg_dollar_vol_raw ?? 0) < p.minDollarVol) return false;
    if (p.minZvr > 1.0 && (r.zvr ?? 0) < p.minZvr) return false;
    if (p.minRs > 0 && (r.rs ?? 0) < p.minRs) return false;
    if (p.minAdr != null && (r.adr ?? -1) < p.minAdr) return false;
    if (p.noHealth && isHealthcareItem({
      theme: r.theme || tl?.theme,
      themeId: r.themeId || tl?.themeId,
      layer: r.layer || tl?.name,
      sector: s?.sector,
      industry: s?.industry,
    })) return false;
    if (p.epsOnly && (r.eps ?? 0) < 50) return false;
    if (p.cleanOnly && ((r.layerFlags?.length ? r.layerFlags : tl?.flags) || []).some(([k]) => k === "distrib" || k === "exiting")) return false;
    if (excl.size > 0 && r.theme && excl.has(r.theme)) return false;
    if (p.themeFilter && r.theme !== p.themeFilter) return false;
    return true;
  });
}

function getFreshHeadlinesFor(ticker, row, headlines, now) {
  const rawLive = headlines instanceof Map ? headlines.get(ticker) : headlines?.[ticker];
  const normalizedLive = Array.isArray(rawLive)
    ? rawLive
        .map((h) => (typeof h === "string" ? { title: h } : h))
        .filter((h) => h && h.title)
    : [];
  if (normalizedLive.length) return filterRecentHeadlines(normalizedLive, now, 14).slice(0, 2);
  const rawPipe = Array.isArray(row?.pipelineNews) ? row.pipelineNews : [];
  if (!rawPipe.length) return [];
  const normalizedPipe = rawPipe
    .map((h) => (typeof h === "string" ? { title: h } : h))
    .filter((h) => h && h.title);
  return filterRecentHeadlines(normalizedPipe, now, 14).slice(0, 2);
}

// Build Go-To Leading Tickers (descending A+ -> A -> B -> C grade) & Theme Cluster "Why?" analysis.
export function buildGoToBriefingAnalysis({
  allScored = [],
  preset = DEFAULT_GOTO_PRESET,
  stockMap = {},
  tickerLayer = {},
  layers = [],
  themes = [],
  headlines = null,
  externalWhyByTheme = null,
  maxLeaders = 20,
  maxClusters = 8,
  now = new Date(),
} = {}) {
  const { unexcluded: unexcludedThemes } = resolveExcludedThemes(preset, { layers, themes });
  const matched = filterGoToCandidates(allScored, { preset, stockMap, tickerLayer, layers, themes });

  // Count green movers per theme inside the Go-To pool for hot-theme cluster scoring
  const greenThemeCounts = new Map();
  for (const r of matched) {
    if ((r.chg ?? 0) > 0 && r.theme && r.theme !== "—") {
      greenThemeCounts.set(r.theme, (greenThemeCounts.get(r.theme) || 0) + 1);
    }
  }

  // Score every matched candidate with A+ Setup Score & ADR-adjusted Thrust
  const graded = matched
    .map((r) => {
      const clusterCount = r.theme ? (greenThemeCounts.get(r.theme) || 0) : 0;
      const grpOpts = resolveGroupScoreOpts(r.ticker, { stockMap, layerObj: tickerLayer?.[r.ticker] });
      const ap = scoreAPlusSetup(r, { themeClusterCount: clusterCount, ...grpOpts });
      const thrust = stockThrust(r.chg, r.zvr, r.adr);
      const freshNews = getFreshHeadlinesFor(r.ticker, r, headlines, now);
      return {
        ticker: r.ticker,
        company: r.company || stockMap?.[r.ticker]?.company || "",
        theme: r.theme || "—",
        layer: r.layer || "—",
        layerStatus: r.layerStatus || "lag",
        tier: r.tier || null,
        grade: ap.grade,
        aPlusScore: ap.score,
        gradeTone: ap.tone,
        aPlusTip: ap.tip,
        price: r.price ?? null,
        chg: r.chg ?? null,
        fromOpen: r.fromOpen ?? null,
        thrust,
        zvr: r.zvr ?? null,
        cr: r.cr ?? null,
        rs: r.rs ?? null,
        eps: r.eps ?? null,
        adr: r.adr ?? null,
        off52: r.off52 ?? null,
        sma20Pct: r.sma20Pct ?? null,
        isFresh: Boolean(r.isFresh),
        emaStack: Boolean(r.emaStack),
        ppCount: r.ppCount ?? 0,
        avgDollarVol: r.avgDollarVol ?? null,
        breakoutTypes: r.breakoutTypes || [],
        isBreakout: Boolean(r.isBreakout),
        qualifiesZanger: Boolean(r.qualifiesZanger),
        inAdr5Liq: Boolean(r.inAdr5Liq),
        rsl: Boolean(r.rsl),
        earningsDays: r.earningsDays ?? null,
        earningsDisplay: r.earningsDisplay || "",
        topHeadline: freshNews[0]?.title || null,
        topHeadlineSource: freshNews[0]?.source || null,
        topHeadlineUrl: freshNews[0]?.url || null,
        headlines: freshNews,
      };
    })
    .sort(
      (a, b) =>
        b.aPlusScore - a.aPlusScore ||
        (b.thrust ?? -999) - (a.thrust ?? -999) ||
        (b.rs ?? 0) - (a.rs ?? 0) ||
        a.ticker.localeCompare(b.ticker)
    );

  const gradeCounts = { "A+": 0, A: 0, B: 0, C: 0 };
  for (const r of graded) {
    if (gradeCounts[r.grade] != null) gradeCounts[r.grade]++;
  }

  // Build theme rotation lookup from themes & layers metadata
  const themeMeta = new Map();
  for (const t of Array.isArray(themes) ? themes : []) {
    if (t?.theme) themeMeta.set(t.theme, t);
  }
  const layersByTheme = new Map();
  for (const l of Array.isArray(layers) ? layers : []) {
    if (!l?.theme) continue;
    if (!layersByTheme.has(l.theme)) layersByTheme.set(l.theme, []);
    layersByTheme.get(l.theme).push(l);
  }

  // Group graded Go-To rows into Theme Clusters
  const byTheme = new Map();
  for (const r of graded) {
    const th = r.theme;
    if (!th || th === "—") continue;
    if (!byTheme.has(th)) byTheme.set(th, []);
    byTheme.get(th).push(r);
  }

  const themeClusters = [];
  for (const [theme, list] of byTheme.entries()) {
    const count = list.length;
    const aPlusCount = list.filter((x) => x.grade === "A+").length;
    const aCount = list.filter((x) => x.grade === "A").length;
    const aPlusACount = aPlusCount + aCount;
    const greenCount = list.filter((x) => (x.chg ?? 0) > 0).length;
    const pctGreen = Math.round((greenCount / count) * 100);
    const chgVals = list.map((x) => x.chg).filter((v) => typeof v === "number" && Number.isFinite(v));
    const avgChg = chgVals.length ? +(chgVals.reduce((s, v) => s + v, 0) / chgVals.length).toFixed(2) : null;
    const zvrVals = list.map((x) => x.zvr).filter((v) => typeof v === "number" && Number.isFinite(v));
    const avgZvr = zvrVals.length ? +(zvrVals.reduce((s, v) => s + v, 0) / zvrVals.length).toFixed(2) : null;
    const rsVals = list.map((x) => x.rs).filter((v) => typeof v === "number" && Number.isFinite(v));
    const avgRs = rsVals.length ? Math.round(rsVals.reduce((s, v) => s + v, 0) / rsVals.length) : null;
    const avgScore = Math.round(list.reduce((s, x) => s + x.aPlusScore, 0) / count);
    const breakoutCount = list.filter((x) => x.isBreakout).length;
    const pp2Count = list.filter((x) => x.ppCount >= 2).length;
    const emaStackCount = list.filter((x) => x.emaStack).length;

    // Sub-layer breakdown
    const layerBuckets = new Map();
    for (const x of list) {
      const lName = x.layer && x.layer !== "—" ? x.layer : "General";
      layerBuckets.set(lName, (layerBuckets.get(lName) || 0) + 1);
    }
    const subLayers = [...layerBuckets.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([name, n]) => ({ name, count: n }));

    // RS Rotation context (Leading / Emerging + 1W delta)
    const tm = themeMeta.get(theme);
    const themeLayers = layersByTheme.get(theme) || [];
    const leadLayersN = themeLayers.filter((l) => l.st === "lead").length;
    const emergLayersN = themeLayers.filter((l) => l.st === "emerg").length;
    const rankNow = tm?.now ?? (themeLayers.length ? Math.round(Math.max(...themeLayers.map((l) => l.now ?? 0))) : null);
    const rankW1 = tm?.w1 ?? null;
    const rankDelta1w = rankNow != null && rankW1 != null ? Math.round(rankNow - rankW1) : null;
    const rotationStatus = tm?.st || (leadLayersN > 0 ? "lead" : emergLayersN > 0 ? "emerg" : "lag");

    // Collect fresh catalyst headlines from top cluster leaders
    const catalysts = [];
    const seenTitle = new Set();
    for (const x of list.slice(0, 8)) {
      for (const h of x.headlines || []) {
        if (!h?.title || seenTitle.has(h.title)) continue;
        seenTitle.add(h.title);
        catalysts.push({
          ticker: x.ticker,
          title: h.title,
          source: h.source || "",
          date: h.date || "",
          url: h.url || "",
        });
        if (catalysts.length >= 3) break;
      }
      if (catalysts.length >= 3) break;
    }
    const driverTags = detectCatalystDrivers(catalysts.map((c) => c.title));

    // Synthesize crisp factual "Why?" explanation
    const whyParts = [];
    if (subLayers.length) {
      const subStr = subLayers.slice(0, 2).map((sl) => `${sl.name} (${sl.count})`).join(" & ");
      whyParts.push(`Concentrated in ${subStr}`);
    }
    const rotTag = rotationStatus === "lead"
      ? `Leading rotation${rankNow != null ? ` (rank ${Math.round(rankNow)}${rankDelta1w != null ? `, ${rankDelta1w >= 0 ? "+" : ""}${rankDelta1w} 1W` : ""})` : ""}`
      : rotationStatus === "emerg"
        ? `Emerging rotation${rankNow != null ? ` (rank ${Math.round(rankNow)}${rankDelta1w != null ? `, ${rankDelta1w >= 0 ? "+" : ""}${rankDelta1w} 1W` : ""})` : ""}`
        : null;
    if (rotTag) whyParts.push(rotTag);

    const tapeStats = [];
    if (breakoutCount > 0) tapeStats.push(`${breakoutCount} breakout${breakoutCount > 1 ? "s" : ""}`);
    if (avgChg != null) tapeStats.push(`avg ${avgChg >= 0 ? "+" : ""}${avgChg.toFixed(1)}%`);
    if (avgZvr != null && avgZvr >= 1.2) tapeStats.push(`${avgZvr.toFixed(1)}× vol`);
    if (pp2Count >= 2) tapeStats.push(`${pp2Count} w/ multi-day PP accumulation`);
    else if (emaStackCount >= Math.ceil(count * 0.6)) tapeStats.push(`${emaStackCount}/${count} EMA-stacked`);
    if (tapeStats.length) whyParts.push(tapeStats.join(", "));

    if (driverTags.length) {
      whyParts.push(`News drivers: ${driverTags.join(", ")}`);
    }

    const aiWhy = externalWhyByTheme?.[theme] || externalWhyByTheme?.[theme.toLowerCase()] || null;
    const why = whyParts.join(" · ") + (whyParts.length ? "." : "");

    themeClusters.push({
      theme,
      count,
      aPlusCount,
      aCount,
      aPlusACount,
      pctGreen,
      avgChg,
      avgZvr,
      avgRs,
      avgScore,
      breakoutCount,
      pp2Count,
      emaStackCount,
      rotationStatus,
      rankNow: rankNow != null ? Math.round(rankNow) : null,
      rankDelta1w,
      subLayers,
      driverTags,
      catalysts,
      why,
      aiWhy,
      topTickers: list.slice(0, 5).map((x) => ({
        ticker: x.ticker,
        grade: x.grade,
        aPlusScore: x.aPlusScore,
        chg: x.chg,
        zvr: x.zvr,
        rs: x.rs,
        isBreakout: x.isBreakout,
      })),
    });
  }

  // Sort clusters by A+/A leadership concentration, then breakout breadth, then avg score & total count
  themeClusters.sort(
    (a, b) =>
      b.aPlusACount - a.aPlusACount ||
      b.breakoutCount - a.breakoutCount ||
      b.avgScore - a.avgScore ||
      b.count - a.count ||
      a.theme.localeCompare(b.theme)
  );

  // Prefer multi-stock clusters (>= 2 names) so "Why?" highlights real theme clustering; fall back to all if pool is tiny
  const multiClusters = themeClusters.filter((c) => c.count >= 2);
  const finalClusters = (multiClusters.length >= 2 ? multiClusters : themeClusters).slice(0, maxClusters);

  // Pick top 1–2 leaders from each of the top 6 clusters for on-demand fresh news enrichment
  const newsTargetSet = new Set();
  for (const r of graded.slice(0, 6)) newsTargetSet.add(r.ticker);
  for (const cl of finalClusters.slice(0, 6)) {
    for (const tk of cl.topTickers.slice(0, 2)) newsTargetSet.add(tk.ticker);
  }
  const newsTargets = [...newsTargetSet].slice(0, 14);

  return {
    totalMatched: graded.length,
    gradeCounts,
    leaders: graded.slice(0, maxLeaders),
    allGradedCount: graded.length,
    themeClusters: finalClusters,
    unexcludedThemes,
    newsTargets,
  };
}

// Build compact hourly / pre-market digest for the 3 actionable pre-breakout & early-entry
// screen presets (Pullback, Early, Tight Bases) using the exact same filter criteria as the UI.
export function buildPresetScreensDigest({
  allScored = [],
  stockMap = {},
  tickerLayer = {},
  layers = [],
  themes = [],
  headlines = null,
  maxPicks = 8,
  now = new Date(),
} = {}) {
  const greenThemeCounts = new Map();
  for (const r of Array.isArray(allScored) ? allScored : []) {
    if ((r?.chg ?? 0) > 0 && r.theme && r.theme !== "—") {
      greenThemeCounts.set(r.theme, (greenThemeCounts.get(r.theme) || 0) + 1);
    }
  }

  const runPreset = ({ id, key, presetParam, title, subtitle, accent, preset, sortBy }) => {
    const matched = filterGoToCandidates(allScored, {
      preset,
      stockMap,
      tickerLayer,
      layers,
      themes,
    });

    const scored = matched.map((r) => {
      const s = stockMap?.[r.ticker] || null;
      const clusterCount = r.theme ? (greenThemeCounts.get(r.theme) || 0) : 0;
      const grpOpts = resolveGroupScoreOpts(r.ticker, { stockMap, layerObj: tickerLayer?.[r.ticker] });
      const ap = scoreAPlusSetup(r, { themeClusterCount: clusterCount, ...grpOpts });
      const thrust = stockThrust(r.chg, r.zvr, r.adr);
      const freshNews = getFreshHeadlinesFor(r.ticker, r, headlines, now);
      const eodSma20 = typeof s?.sma20_pct === "number" && Number.isFinite(s.sma20_pct)
        ? s.sma20_pct
        : (typeof r.sma20Pct === "number" && Number.isFinite(r.sma20Pct) ? r.sma20Pct : null);
      const is2dt = isRow2dt(r, stockMap);
      const is8w = isRow8w(r, stockMap);
      const tags = [];
      if (is2dt) tags.push("2DT");
      if (is8w) tags.push("8W");
      if ((r.ppCount ?? s?.pp_count_30d ?? 0) >= 2) tags.push(`PP${r.ppCount ?? s.pp_count_30d}`);
      if (r.isBreakout) tags.push("BO");

      return {
        ticker: r.ticker,
        company: r.company || s?.company || "",
        theme: r.theme || "—",
        layer: r.layer || "—",
        tier: r.tier || null,
        grade: ap.grade,
        aPlusScore: ap.score,
        thrust,
        price: r.price ?? s?.close ?? null,
        chg: r.chg ?? null,
        fromOpen: r.fromOpen ?? null,
        zvr: r.zvr ?? null,
        cr: r.cr ?? null,
        rs: r.rs ?? null,
        eps: r.eps ?? null,
        epsAccel: Boolean(r.epsAccel),
        adr: r.adr ?? null,
        off52: r.off52 ?? null,
        sma20Pct: eodSma20,
        breakoutTypes: r.breakoutTypes || [],
        isBreakout: Boolean(r.isBreakout),
        qualifiesZanger: Boolean(r.qualifiesZanger),
        inAdr5Liq: Boolean(r.inAdr5Liq),
        earningsDays: r.earningsDays ?? null,
        is2dt,
        is8w,
        tags,
        topHeadline: freshNews[0]?.title || null,
      };
    });

    scored.sort(sortBy);

    return {
      id,
      key,
      presetParam,
      title,
      subtitle,
      accent,
      totalMatched: scored.length,
      picks: scored.slice(0, maxPicks),
    };
  };

  const byRsThenGrade = (a, b) =>
    (b.rs ?? 0) - (a.rs ?? 0) ||
    b.aPlusScore - a.aPlusScore ||
    (b.adr ?? 0) - (a.adr ?? 0) ||
    a.ticker.localeCompare(b.ticker);

  const byGradeThenRs = (a, b) =>
    b.aPlusScore - a.aPlusScore ||
    (b.rs ?? 0) - (a.rs ?? 0) ||
    (b.zvr ?? 0) - (a.zvr ?? 0) ||
    a.ticker.localeCompare(b.ticker);

  const pullback = runPreset({
    id: "pullback",
    key: "pullback",
    presetParam: "pullback",
    title: "Pullback (50d/8w Leaders)",
    subtitle: ">50d · RS ≥ 85 · ADR ≥ 3.5% · 20d −12%..+1% · dry vol · non-rollover ROC²",
    accent: "#ea580c",
    preset: PULLBACK_PRESET,
    sortBy: byRsThenGrade,
  });

  const early = runPreset({
    id: "early",
    key: "early",
    presetParam: "early",
    title: "Early (Coiled Wake-Ups)",
    subtitle: ">50d · RS ≥ 85 · ADR ≥ 3.5% · Fresh + EMA + ≤15% 52wH · no chases",
    accent: "#059669",
    preset: EARLY_PRESET,
    sortBy: byGradeThenRs,
  });

  const tightBases = runPreset({
    id: "tight",
    key: "tightBases",
    presetParam: "tight",
    title: "Tight Bases (2-Day Tight Coils)",
    subtitle: ">50d · 2DT · RS ≥ 80 · ADR ≥ 3.5% · Fresh + EMA + ≤15% 52wH",
    accent: "#0891b2",
    preset: TIGHT_BASES_PRESET,
    sortBy: byRsThenGrade,
  });

  const newsTargets = [
    ...new Set([
      ...pullback.picks.slice(0, 3).map((p) => p.ticker),
      ...tightBases.picks.slice(0, 3).map((p) => p.ticker),
      ...early.picks.slice(0, 4).map((p) => p.ticker),
    ]),
  ];

  return {
    pullback,
    early,
    tightBases,
    totalCount: pullback.totalMatched + early.totalMatched + tightBases.totalMatched,
    newsTargets,
  };
}

// 5-Point Tier-1 Confluence Engine — surfaces the Top 3–5 multi-screen best setups
// across ★ Go-To, Early, Tight Bases (2DT), Pullback (ROC²), and 🔥 Surging Live layers
// so the trader sees the exact highest-conviction calls at the top of the Gmail brief.
export function buildTier1ConfluenceSetups({
  goToAnalysis = null,
  presetScreens = null,
  liveLayerHeat = null,
  layers = null,
  tickerLayer = null,
  stockMap = null,
  spyChg = null,
  orhSet = null,
  limit = 5,
  coiledLimit = 4,
} = {}) {
  const spyValid = typeof spyChg === "number" && Number.isFinite(spyChg) ? spyChg : null;
  const layerByKey = new Map();
  const layerByThemeName = new Map();
  for (const l of layers || []) {
    if (!l) continue;
    const k = l.key || `${l.themeId}|${l.name}`;
    layerByKey.set(k, l);
    if (l.theme && l.name) layerByThemeName.set(`${l.theme}|${l.name}`, l);
  }
  const surgingByKey = new Map();
  for (const r of liveLayerHeat?.surging || []) {
    if (r?.key) surgingByKey.set(r.key, r);
  }

  // Theme cluster counts from Go-To (how many green leaders share this theme)
  const themeClusterMap = new Map();
  for (const c of goToAnalysis?.themeClusters || []) {
    if (c?.theme) themeClusterMap.set(c.theme, c.count || 0);
  }

  // Merge all unique setups across screens while tracking exact screen membership
  const byTicker = new Map();
  const addFrom = (list, label) => {
    for (const p of list || []) {
      if (!p?.ticker) continue;
      let rec = byTicker.get(p.ticker);
      if (!rec) {
        rec = { row: p, screens: new Set() };
        byTicker.set(p.ticker, rec);
      } else {
        // Prefer richer row (with headline / higher aPlusScore)
        if ((p.aPlusScore ?? 0) > (rec.row.aPlusScore ?? 0) || (!rec.row.topHeadline && p.topHeadline)) {
          rec.row = { ...rec.row, ...p, topHeadline: p.topHeadline || rec.row.topHeadline };
        }
      }
      rec.screens.add(label);
    }
  };

  addFrom(goToAnalysis?.leaders, "Go-To");
  addFrom(presetScreens?.early?.picks, "Early");
  addFrom(presetScreens?.tightBases?.picks, "Tight Bases");
  addFrom(presetScreens?.pullback?.picks, "Pullback");

  const scored = [];
  for (const { row: p, screens } of byTicker.values()) {
    const tk = p.ticker;
    const s = stockMap?.[tk] || null;
    const layer =
      tickerLayer?.[tk] ||
      (p.theme && p.layer ? layerByThemeName.get(`${p.theme}|${p.layer}`) : null) ||
      null;

    // Hard guardrail: never promote a stock inside a rolling-over ROC² layer
    if (layer && isLayerRoc2Rollover(layer)) continue;

    const screenList = [...screens];
    if (p.isBreakout || (p.breakoutTypes && p.breakoutTypes.length > 0)) {
      screenList.push("BO");
    }

    const chg = typeof p.chg === "number" && Number.isFinite(p.chg) ? p.chg : null;
    const vsSpy = chg != null && spyValid != null ? +(chg - spyValid).toFixed(1) : null;
    const cr = typeof p.cr === "number" && Number.isFinite(p.cr) ? p.cr : null;
    const zvr = typeof p.zvr === "number" && Number.isFinite(p.zvr) ? p.zvr : null;
    const rs = typeof p.rs === "number" && Number.isFinite(p.rs) ? p.rs : (s?.rs_rank ?? 0);
    const eps = typeof p.eps === "number" && Number.isFinite(p.eps) ? p.eps : (s?.eps_rating ?? null);
    const off52 = typeof p.off52 === "number" && Number.isFinite(p.off52) ? p.off52 : (s?.off_52w_high ?? null);
    const px = typeof p.price === "number" && Number.isFinite(p.price) && p.price > 0
      ? p.price
      : (typeof s?.close === "number" && Number.isFinite(s.close) && s.close > 0 ? s.close : null);
    // Institutional price floor: exclude sub-$10 meme/low-priced names from Tier-1 Best Setups
    if (px != null && px < 10) continue;
    const stopPx = px != null ? +(px * 0.93).toFixed(2) : null;

    const layerKey = layer ? (layer.key || `${layer.themeId}|${layer.name}`) : null;
    const layerRs = layer?.now ?? null;
    const d2 = layer ? computeDruckenmillerRoc2(layer) : null;
    const surgingRow = layerKey ? surgingByKey.get(layerKey) || null : null;
    const isSurgingLayer = Boolean(surgingRow);
    const isOrh = Boolean(orhSet?.has?.(tk));

    // Check freshness (not >2.0x ADR extended above 20d SMA)
    const adrEff = Math.max(p.adr ?? s?.adr20 ?? 4.0, 1.5);
    const sma20 = p.sma20Pct ?? s?.sma20_pct ?? null;
    const isFresh = p.isFresh != null
      ? Boolean(p.isFresh)
      : (sma20 == null || (sma20 >= -1.5 && sma20 / adrEff <= 2.0));

    // Earnings safety (no scheduled ER in 0..14 days; recent post-ER in -10..-1d is a clean PEAD tailwind)
    const rawErDays = p.earningsDays ?? s?.earnings_days;
    const erDays = typeof rawErDays === "number" && Number.isFinite(rawErDays) ? rawErDays : null;
    const hasUpcomingEr = erDays != null && erDays >= 0 && erDays <= 14;
    const isPostEr = erDays != null && erDays < 0 && erDays >= -10;
    const clusterCount = p.theme ? (themeClusterMap.get(p.theme) || 0) : 0;
    const surgingGreen = surgingRow ? (surgingRow.green ?? surgingRow.greenCount ?? 0) : 0;
    const hasBroadLiveGroup = Boolean(surgingRow && surgingGreen >= 3 && (surgingRow.pctGreen ?? 0) >= 75);

    // 5-Point Confluence Scoring
    const pts = [];
    const ptGroup = isSurgingLayer || (layerRs != null && layerRs >= 85) || Boolean(d2 && d2.roc2 >= 20 && d2.v1 > 0);
    if (ptGroup) pts.push(isSurgingLayer ? "SURGING" : (d2 && d2.roc2 >= 20 && d2.v1 > 0) ? "ROC²↗" : "LYR 85+");

    const ptMulti = screenList.length >= 2;
    if (ptMulti) pts.push(`${screenList.length}× SCR`);

    const ptTape =
      chg != null &&
      chg > 0 &&
      (vsSpy != null ? vsSpy >= 1.5 : chg >= 1.5) &&
      cr != null &&
      cr >= 70 &&
      ((zvr != null && zvr >= 1.5) || Boolean(p.isBreakout));
    if (ptTape) pts.push("TAPE");

    const ptFresh = isOrh || (rs >= 85 && (off52 == null || off52 >= -15) && isFresh);
    if (ptFresh) pts.push(isOrh ? "30m ORH" : "FRESH");

    const ptClean = !hasUpcomingEr && (Boolean(p.topHeadline) || isPostEr || (eps != null && eps >= 75) || clusterCount >= 2 || hasBroadLiveGroup);
    if (ptClean) {
      pts.push(
        p.topHeadline ? "CATALYST"
          : isPostEr ? "POST-ER"
            : clusterCount >= 2 ? "CLUSTER"
              : hasBroadLiveGroup ? "GROUP"
                : "EPS 75+"
      );
    }

    const confluenceScore = pts.length;

    scored.push({
      ...p,
      price: px,
      stopPx,
      vsSpy,
      rs,
      eps,
      off52,
      layerRs,
      roc2: d2?.roc2 ?? null,
      roc2Mark: d2?.mark || "",
      isSurgingLayer,
      isOrh,
      hasUpcomingEr,
      screens: screenList,
      confluenceScore,
      confluenceTags: pts,
      isCoil: screens.has("Tight Bases") || screens.has("Pullback"),
    });
  }

  // Tier-1 Best Setups: green on the day, confluence >= 3 (prefers 5/5 & 4/5)
  const tier1 = scored
    .filter((r) => (r.chg ?? -1) > 0 && r.confluenceScore >= 3)
    .sort(
      (a, b) =>
        b.confluenceScore - a.confluenceScore ||
        (b.aPlusScore ?? 0) - (a.aPlusScore ?? 0) ||
        (b.vsSpy ?? b.chg ?? -99) - (a.vsSpy ?? a.chg ?? -99) ||
        (b.zvr ?? 0) - (a.zvr ?? 0)
    )
    .slice(0, limit);

  const tier1Set = new Set(tier1.map((r) => r.ticker));

  // Coiled On Deck: Tight Bases (2DT) & Pullback (ROC²) not already in Tier-1, non-red-crash
  const coiledWatch = scored
    .filter((r) => !tier1Set.has(r.ticker) && r.isCoil && (r.chg ?? 0) >= -1.5 && r.rs >= 85)
    .sort(
      (a, b) =>
        b.confluenceScore - a.confluenceScore ||
        (b.cr ?? 0) - (a.cr ?? 0) ||
        (b.rs ?? 0) - (a.rs ?? 0)
    )
    .slice(0, coiledLimit);

  const quickCopyList = [...tier1.map((r) => r.ticker), ...coiledWatch.map((r) => r.ticker)];

  return {
    tier1,
    coiledWatch,
    quickCopy: quickCopyList.join(","),
    tier1Count: tier1.length,
    fiveOfFiveCount: tier1.filter((r) => r.confluenceScore === 5).length,
    fourOfFiveCount: tier1.filter((r) => r.confluenceScore === 4).length,
  };
}
