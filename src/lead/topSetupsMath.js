// ──────────────────────────────────────────────────────────────────────────
// ThemePulse Unified "🏆 Top Setups" Cross-Scanner Engine
// Pure React/DOM-free ESM — aggregates candidates across all 3 scanner modes
// (Leaders, Entry Setups, Momentum), ranks them via `rankLiquidLeaders`,
// enforces strict AGENTS.md Institutional DNA rules, and emits one crisp
// primary trigger per ticker.
// ──────────────────────────────────────────────────────────────────────────

import {
  closingRange,
  computeDruckenmillerRoc2,
  isOperatingEquity,
  pinReason,
  scoreZangerCandidate,
  zvrFor,
} from "./math.js";
import { computeStopExtMetrics, rankLiquidLeaders } from "./liquidLeaderMath.js";

export const TWO_STRIKE_BAN = new Set(["AXTI", "LITE", "CRSR", "MU", "HIMS"]);

export const STRIKE_SECTORS = new Set([
  "Technology",
  "Consumer Cyclical",
  "Communication Services",
]);

const LAYER_ST_PRI = Object.freeze({ lead: 3, emerg: 2, weak: 1, lag: 0, brk: -1 });

const PIVOT_ACTIVE_STATES = new Set(["TRIGGERED", "ORH_BO", "ARMED"]);

function toFinite(v) {
  if (v == null || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toFinitePos(v) {
  const n = toFinite(v);
  return n != null && n > 0 ? n : null;
}

function getMapOrObj(col, key) {
  if (!col || !key) return null;
  if (col instanceof Map) return col.has(key) ? col.get(key) : null;
  if (typeof col === "object" && Object.prototype.hasOwnProperty.call(col, key)) {
    return col[key];
  }
  return null;
}

function hasInMapOrObj(col, key) {
  if (!col || !key) return false;
  if (col instanceof Map) return col.has(key) && col.get(key) !== false && col.get(key) != null;
  if (col instanceof Set) return col.has(key);
  if (typeof col === "object" && Object.prototype.hasOwnProperty.call(col, key)) {
    const val = col[key];
    return val !== false && val != null;
  }
  return false;
}

function toTickerSet(col) {
  const out = new Set();
  if (!col) return out;
  if (col instanceof Set) {
    for (const item of col) {
      const t = typeof item === "string" ? item : item?.t ?? item?.ticker;
      if (t) out.add(String(t));
    }
    return out;
  }
  if (Array.isArray(col)) {
    for (const item of col) {
      const t = typeof item === "string" ? item : item?.t ?? item?.ticker;
      if (t) out.add(String(t));
    }
    return out;
  }
  if (col instanceof Map) {
    for (const [k, v] of col.entries()) {
      if (k && v !== false && v != null) out.add(String(k));
    }
    return out;
  }
  if (typeof col === "object") {
    if (Array.isArray(col.rows)) {
      for (const item of col.rows) {
        const t = typeof item === "string" ? item : item?.t ?? item?.ticker;
        if (t) out.add(String(t));
      }
      return out;
    }
    for (const [k, v] of Object.entries(col)) {
      if (k && v !== false && v != null) out.add(String(k));
    }
  }
  return out;
}

function extractPivotState(entry) {
  if (!entry) return null;
  if (typeof entry === "string") {
    const up = entry.trim().toUpperCase();
    return PIVOT_ACTIVE_STATES.has(up) ? up : null;
  }
  if (typeof entry !== "object") return null;

  const candidates = [
    entry.state,
    entry.pivot?.state,
    entry.badge,
    entry.status,
    entry.openingRange?.status,
  ]
    .filter((v) => typeof v === "string")
    .map((v) => v.trim().toUpperCase());

  if (candidates.includes("TRIGGERED")) return "TRIGGERED";
  if (candidates.includes("ORH_BO")) return "ORH_BO";
  if (candidates.includes("ARMED")) return "ARMED";
  return null;
}

function extractVcsScore(entry) {
  if (entry == null) return null;
  if (typeof entry === "number") return Number.isFinite(entry) ? entry : null;
  if (typeof entry === "object") {
    return toFinite(entry.score ?? entry.vcsScore ?? entry.vcs?.score);
  }
  return null;
}

function buildLayerLookup(layers = []) {
  const byName = new Map();
  const byTicker = new Map();

  for (const l of Array.isArray(layers) ? layers : []) {
    if (!l || typeof l !== "object") continue;
    const nameKey = l.name || l.subtheme || l.theme;
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, l);
    }

    const tks = Array.isArray(l.tks)
      ? l.tks
      : Array.isArray(l.holds)
        ? l.holds.map((h) => h?.t ?? h?.ticker).filter(Boolean)
        : [];
    const pri = LAYER_ST_PRI[l.st] ?? 0;

    for (const t of tks) {
      const prev = byTicker.get(t);
      const prevPri = prev ? (LAYER_ST_PRI[prev.st] ?? 0) : -99;
      if (!prev || pri > prevPri || (pri === prevPri && (l.now ?? 0) > (prev.now ?? 0))) {
        byTicker.set(t, l);
      }
    }
  }

  return { byName, byTicker };
}

function resolveFullLayer(ticker, tickerLayer, layerLookup) {
  const direct = getMapOrObj(tickerLayer, ticker);
  const fallback = layerLookup.byTicker.get(ticker) || null;
  if (direct && typeof direct === "object") {
    const key = direct.name || direct.subtheme || direct.theme;
    const matched = (key && layerLookup.byName.get(key)) || fallback;
    const fullLayer = matched ? { ...matched, ...direct } : direct;
    // Preserve time-series fields from layers[] when tickerLayer omits them
    if (matched) {
      if (fullLayer.now == null && matched.now != null) fullLayer.now = matched.now;
      if (fullLayer.w1 == null && matched.w1 != null) fullLayer.w1 = matched.w1;
      if (fullLayer.w2 == null && matched.w2 != null) fullLayer.w2 = matched.w2;
      if (!Array.isArray(fullLayer.hist) && Array.isArray(matched.hist)) fullLayer.hist = matched.hist;
      if (!fullLayer.st && matched.st) fullLayer.st = matched.st;
    }
    return fullLayer;
  }
  return fallback;
}

function toLabelStr(val) {
  if (typeof val === "string") {
    const s = val.trim();
    return s || null;
  }
  if (val && typeof val === "object") {
    const cand = val.theme ?? val.name ?? val.label ?? val.subtheme ?? val.id ?? null;
    if (typeof cand === "string") {
      const s = cand.trim();
      return s || null;
    }
  }
  return null;
}

function resolveLayerContext(ticker, stock, tickerLayer, layerLookup, preResolvedLayer = undefined) {
  const fullLayer = preResolvedLayer !== undefined
    ? preResolvedLayer
    : resolveFullLayer(ticker, tickerLayer, layerLookup);

  const firstTheme = Array.isArray(stock?.themes) && stock.themes.length > 0 ? toLabelStr(stock.themes[0]) : null;
  const layerName = toLabelStr(fullLayer?.name) || toLabelStr(fullLayer?.subtheme) || firstTheme || null;
  const themeName = toLabelStr(fullLayer?.theme) || toLabelStr(fullLayer?.name) || firstTheme || null;
  const layerSt = typeof fullLayer?.st === "string" ? fullLayer.st : null;
  const layerRs = toFinite(fullLayer?.now);
  const roc2Obj = fullLayer ? computeDruckenmillerRoc2(fullLayer) : null;
  const roc2 = roc2Obj?.roc2 ?? toFinite(fullLayer?.roc2) ?? null;

  return {
    layer: layerName,
    theme: themeName,
    layerSt,
    layerRs,
    roc2,
    roc2Regime: roc2Obj?.regime ?? null,
    roc2Tip: roc2Obj?.tip ?? null,
  };
}

function pickPrimaryTrigger({
  erDays,
  pivotState,
  isBreakout,
  breakoutTypes,
  hasEp,
  vcsScore,
  roc2,
  roc2Tip,
  volConfirmed,
  zvr,
  cr,
}) {
  if (erDays != null && erDays >= 0 && erDays <= 5) {
    const d = Math.round(erDays);
    return {
      label: `⚠️ ER ${d}d`,
      tone: "red",
      tip: `Own earnings in ${d}d — binary event risk`,
    };
  }
  if (pivotState === "TRIGGERED" || pivotState === "ORH_BO") {
    return {
      label: "30m TRIG",
      tone: "green",
      tip: pivotState === "ORH_BO"
        ? "30m Opening Range High breakout active"
        : "30m intraday pivot triggered",
    };
  }
  if (isBreakout) {
    const types = Array.isArray(breakoutTypes) ? breakoutTypes : [];
    const shortLabel = types.slice(0, 2).join("+") || "BO";
    const fullLabel = types.join(" + ") || "Breakout";
    const zTxt = zvr != null ? ` · ZVR ${zvr.toFixed(1)}×` : "";
    const crTxt = cr != null ? ` · CR ${Math.round(cr)}%` : "";
    return {
      label: `🔥 ${shortLabel}`,
      tone: "green",
      tip: `Live breakout: ${fullLabel}${zTxt}${crTxt}`,
    };
  }
  if (pivotState === "ARMED") {
    return {
      label: "30m ARMED",
      tone: "amber",
      tip: "30m intraday pivot armed near trigger",
    };
  }
  if (hasEp) {
    return {
      label: "DE-PEG / EP",
      tone: "cyan",
      tip: "Delayed-Entry PEG / Episodic Pivot setup",
    };
  }
  if (vcsScore != null && vcsScore >= 80) {
    return {
      label: "VCS 80+",
      tone: "green",
      tip: `Volatility Contraction Score ${Math.round(vcsScore)} (critical tightness)`,
    };
  }
  if (roc2 != null && roc2 <= -15) {
    return {
      label: "⚠️ ROC²↘",
      tone: "red",
      tip: roc2Tip || `Layer ROC² rolling over (${roc2.toFixed(1)})`,
    };
  }
  if (volConfirmed) {
    const zTxt = zvr != null ? `${zvr.toFixed(1)}×` : "—";
    const crTxt = cr != null ? `${Math.round(cr)}%` : "—";
    return {
      label: "✅ VOL OK",
      tone: "green",
      tip: `Volume confirmed: ZVR ${zTxt} · CR ${crTxt}`,
    };
  }
  return null;
}

/**
 * Build the unified "🏆 Top Setups" cross-scanner ranked board.
 *
 * @param {object} [params]
 * @returns {{
 *   allRows: Array<object>,
 *   dnaRows: Array<object>,
 *   counts: {
 *     total: number,
 *     dna: number,
 *     volConfirmed: number,
 *     leadingEma: number,
 *     movingToday: number,
 *     dnaMovingToday: number,
 *   },
 *   themes: Array<string>,
 * }}
 */
export function buildTopSetups({
  stockMap = {},
  quotes = null,
  tickerLayer = {},
  layers = [],
  profiles = null,
  pre = {},
  tmlSet = new Set(),
  confluenceRows = [],
  atrSet = new Set(),
  oneilSets = {},
  adxMap = new Map(),
  pivotMap = new Map(),
  epSet = new Set(),
  vcsMap = new Map(),
  ohlcByTicker = null,
  spyChg = null,
  twoStrikeBan = TWO_STRIKE_BAN,
} = {}) {
  const banSet = twoStrikeBan instanceof Set ? twoStrikeBan : toTickerSet(twoStrikeBan);
  const tmlTickers = toTickerSet(tmlSet);
  const atrTickers = toTickerSet(atrSet);
  const epTickers = toTickerSet(epSet);

  // Index qualifying Confluence rows by ticker (keep highest conviction/score)
  const confluenceByTicker = new Map();
  for (const row of Array.isArray(confluenceRows) ? confluenceRows : []) {
    if (!row || typeof row !== "object") continue;
    const t = row.t ?? row.ticker;
    if (!t) continue;
    const score = toFinite(row.score) ?? 0;
    const conv = typeof row.conviction === "string" ? row.conviction.toUpperCase() : "";
    const qualifies = conv === "APEX" || conv === "HIGH" || score >= 55;
    if (!qualifies) continue;
    const prev = confluenceByTicker.get(t);
    const rankConv = (c) => (c === "APEX" ? 3 : c === "HIGH" ? 2 : 1);
    if (!prev || rankConv(conv) > rankConv(prev.conviction) || score > prev.score) {
      confluenceByTicker.set(t, { conviction: conv, score, row });
    }
  }

  // Index O'Neil hits across any sub-set provided in `oneilSets`
  const oneilHitsByTicker = new Map();
  if (oneilSets instanceof Set || Array.isArray(oneilSets)) {
    for (const t of toTickerSet(oneilSets)) {
      oneilHitsByTicker.set(t, ["oneil"]);
    }
  } else if (oneilSets && typeof oneilSets === "object") {
    for (const [screenName, rawSet] of Object.entries(oneilSets)) {
      if (screenName === "counts") continue;
      for (const t of toTickerSet(rawSet)) {
        const list = oneilHitsByTicker.get(t);
        if (list) list.push(screenName);
        else oneilHitsByTicker.set(t, [screenName]);
      }
    }
  }

  // Gather union of candidate tickers appearing in at least 1 scan
  const candidateSet = new Set();
  if (pre && typeof pre === "object") {
    for (const [t, h] of Object.entries(pre)) {
      if (!h || typeof h !== "object") continue;
      if (h.mydna || h.nextlead || h.s20 || h.m1m || h.m3m || h.m6m || h.adr5liq || h.grnred) {
        candidateSet.add(t);
      }
    }
  }
  for (const t of tmlTickers) candidateSet.add(t);
  for (const t of confluenceByTicker.keys()) candidateSet.add(t);
  for (const t of atrTickers) candidateSet.add(t);
  for (const t of oneilHitsByTicker.keys()) candidateSet.add(t);
  for (const t of toTickerSet(adxMap)) candidateSet.add(t);
  for (const t of toTickerSet(pivotMap)) candidateSet.add(t);
  for (const t of epTickers) candidateSet.add(t);
  for (const t of toTickerSet(vcsMap)) candidateSet.add(t);

  const layerLookup = buildLayerLookup(layers);
  const spyChgNum = toFinite(spyChg);
  const preCandidates = [];

  for (const [t, rawS] of Object.entries(stockMap || {})) {
    if (!rawS || typeof rawS !== "object") continue;
    const s = rawS.ticker ? rawS : { ...rawS, ticker: t };
    if (!isOperatingEquity(s)) continue;
    if (pinReason(s)) continue;

    // Evaluate live Zanger / Stockbee / Qullamaggie breakouts & volume surges
    const q = getMapOrObj(quotes, t);
    const fullLayer = resolveFullLayer(t, tickerLayer, layerLookup);
    const zScore = scoreZangerCandidate({
      s,
      q,
      layer: fullLayer,
      tier: tmlTickers.has(t) ? "lead" : null,
      profiles,
    });
    const isBreakout = Boolean(zScore?.isBreakout);
    const breakoutTypes = Array.isArray(zScore?.breakoutTypes) ? zScore.breakoutTypes : [];

    const chg = toFinite(q?.change) ?? toFinite(s.change_pct);
    const rawZvr =
      zScore?.zvr ??
      zvrFor(s, q, profiles) ??
      toFinitePos(q?.zvr) ??
      toFinitePos(s.rel_volume);
    const zvr = rawZvr != null ? +rawZvr.toFixed(2) : null;
    const cr = zScore?.cr ?? closingRange(q, s);

    const isLiveMover =
      isBreakout ||
      (zvr != null &&
        zvr >= 1.3 &&
        chg != null &&
        chg >= 1.5 &&
        (cr == null || cr >= 60) &&
        (s.rs_rank ?? 0) >= 80);

    if (!candidateSet.has(t) && !isLiveMover) continue;

    const h = pre?.[t] || {};
    const scans = [];
    const scanKeys = [];
    const modes = new Set();

    // ── Mode 1: Leaders ───────────────────────────────────────────────────
    const hasMyDna = Boolean(h.mydna);
    const isMyDnaAPlus =
      hasMyDna &&
      (h.mydnaTier === "A+" || h.mydnaGrade === "A+" || h.mydna === "A+");
    if (hasMyDna) {
      scans.push(isMyDnaAPlus ? "My 2026 DNA (A+)" : "My 2026 DNA");
      scanKeys.push("mydna");
      modes.add("leaders");
    }

    if (tmlTickers.has(t)) {
      scans.push("TML Leader");
      scanKeys.push("tml");
      modes.add("leaders");
    }

    const conf = confluenceByTicker.get(t) || null;
    const isConfluenceApex = conf?.conviction === "APEX";
    if (conf) {
      scans.push(conf.conviction ? `Confluence ${conf.conviction}` : "Confluence");
      scanKeys.push("confluence");
      modes.add("leaders");
    }

    if (atrTickers.has(t)) {
      scans.push("ATR Alpha");
      scanKeys.push("atralpha");
      modes.add("leaders");
    }

    if (h.nextlead) {
      scans.push("Next Leaders");
      scanKeys.push("nextlead");
      modes.add("leaders");
    }

    const oneilScreens = oneilHitsByTicker.get(t);
    if (oneilScreens && oneilScreens.length > 0) {
      scans.push(
        oneilScreens.length === 1 && oneilScreens[0] === "oneil"
          ? "O'Neil"
          : `O'Neil (${oneilScreens.join("/")})`,
      );
      scanKeys.push("oneil");
      modes.add("leaders");
    }

    // ── Mode 2: Entry Setups ──────────────────────────────────────────────
    if (hasInMapOrObj(adxMap, t)) {
      scans.push("ADXcellence");
      scanKeys.push("adxcellence");
      modes.add("entry");
    }

    const pivotEntry = getMapOrObj(pivotMap, t);
    const pivotState = extractPivotState(pivotEntry);
    if (pivotState) {
      scans.push(`30m Pivot (${pivotState})`);
      scanKeys.push("pivot30");
      modes.add("entry");
    }

    const hasEp = epTickers.has(t);
    if (hasEp) {
      scans.push("EP / BGU");
      scanKeys.push("epbgu");
      modes.add("entry");
    }

    if (h.s20) {
      scans.push("20% Study");
      scanKeys.push("s20");
      modes.add("entry");
    }

    const vcsEntry = getMapOrObj(vcsMap, t);
    const vcsScore = extractVcsScore(vcsEntry);
    if (vcsScore != null && vcsScore >= 60) {
      scans.push(vcsScore >= 80 ? `VCS ${Math.round(vcsScore)} (80+)` : `VCS ${Math.round(vcsScore)}`);
      scanKeys.push("vcs");
      modes.add("entry");
    }

    // ── Mode 3: Momentum & Live Intraday Movers ───────────────────────────
    const momTags = [];
    if (h.m1m) momTags.push("1M");
    if (h.m3m) momTags.push("3M");
    if (h.m6m) momTags.push("6M");
    if (momTags.length > 0) {
      scans.push(`Momentum ${momTags.join("/")}`);
      scanKeys.push("momentum");
      modes.add("momentum");
    }

    if (h.adr5liq) {
      scans.push("ADR 5%+ Liq");
      scanKeys.push("adr5liq");
      modes.add("momentum");
    }

    if (h.grnred) {
      scans.push("Green on Red");
      scanKeys.push("grnred");
      modes.add("momentum");
    }

    if (isLiveMover) {
      scans.push(`🔥 ${breakoutTypes.join("+") || "MOVER"}`);
      scanKeys.push("mover");
      modes.add("momentum");
    }

    const scanCount = scanKeys.length;
    const modesHit = modes.size;

    // Qualification gate: >= 2 scans, APEX Confluence, A+ My 2026 DNA, or Live Intraday Mover
    if (scanCount < 2 && !isConfluenceApex && !isMyDnaAPlus && !isLiveMover) continue;

    // Live quote + core stock metrics (strictly avoiding UNUSED_STOCK_KEYS)
    const px =
      toFinitePos(q?.rthPrice) ??
      toFinitePos(q?.price) ??
      toFinitePos(s.close) ??
      toFinitePos(s.price);
    const lod = toFinitePos(q?.low) ?? toFinitePos(q?.dayLow) ?? toFinitePos(s.low);
    const vsSpy = chg != null && spyChgNum != null ? +(chg - spyChgNum).toFixed(2) : null;
    const volConfirmed = zvr != null && zvr >= 1.3 && cr != null && cr >= 75;

    const mcapRaw = toFinite(s.market_cap_raw);
    const advRaw = toFinite(s.avg_dollar_vol_raw);
    const mcapB = mcapRaw != null ? +(mcapRaw / 1e9).toFixed(2) : null;
    const advM = advRaw != null ? +(advRaw / 1e6).toFixed(2) : null;
    const adr = toFinite(s.adr20) ?? toFinite(s.adr_pct);
    const rs = toFinite(s.rs_rank);
    const r3m = toFinite(s.return_3m);
    const off52 = toFinite(s.off_52w_high);
    const erDays = toFinite(s.earnings_days);
    const sector = typeof s.sector === "string" ? s.sector.trim() : "";
    const company = typeof s.company === "string" ? s.company : "";
    const themes = Array.isArray(s.themes) ? s.themes.filter(Boolean) : [];

    const layerCtx = resolveLayerContext(t, s, tickerLayer, layerLookup, fullLayer);

    preCandidates.push({
      t,
      ticker: t,
      stock: s,
      company,
      sector,
      themes,
      px,
      lod,
      chg,
      vsSpy,
      zvr,
      cr,
      volConfirmed,
      isLiveMover,
      isBreakout,
      breakoutTypes,
      mcapB,
      advM,
      adr,
      rs,
      r3m,
      off52,
      erDays,
      layer: layerCtx.layer,
      theme: layerCtx.theme,
      layerSt: layerCtx.layerSt,
      layerRs: layerCtx.layerRs,
      roc2: layerCtx.roc2,
      roc2Regime: layerCtx.roc2Regime,
      roc2Tip: layerCtx.roc2Tip,
      scans,
      scanKeys,
      scanCount,
      modes: [...modes],
      modesHit,
      pivotState,
      hasEp,
      vcsScore,
      confluenceConviction: conf?.conviction ?? null,
      isMyDnaAPlus,
    });
  }

  // Enrich with Trend Efficiency, 24-state EMA Stack, and 4-Factor Score
  const ranked = rankLiquidLeaders(preCandidates, { ohlcByTicker });

  const allRows = ranked.rows.map((r) => {
    const dnaBlockers = [];
    if (r.mcapB == null || r.mcapB < 10) dnaBlockers.push("<$10B");
    if (r.adr == null || r.adr < 3.5) dnaBlockers.push("ADR <3.5%");
    if (!STRIKE_SECTORS.has(r.sector)) dnaBlockers.push(r.sector || "Non-Strike");
    if (r.erDays != null && r.erDays >= 0 && r.erDays <= 10) dnaBlockers.push("ER ≤10d");
    if (banSet.has(r.t)) dnaBlockers.push("2-Strike Ban");
    if (r.roc2 != null && r.roc2 <= -15) dnaBlockers.push("ROC²↘");
    if (r.emaStack?.tier === "Lagging") dnaBlockers.push("Lagging EMA");

    const dnaPass = dnaBlockers.length === 0;
    const stopExt = computeStopExtMetrics({
      px: r.px,
      lod: r.lod,
      sma20Pct: r.stock?.sma20_pct,
      ema20: r.emaStack?.ema20,
      adr: r.adr,
      bars: getMapOrObj(ohlcByTicker, r.t),
    });

    const primaryTrigger = pickPrimaryTrigger({
      erDays: r.erDays,
      pivotState: r.pivotState,
      isBreakout: r.isBreakout,
      breakoutTypes: r.breakoutTypes,
      hasEp: r.hasEp,
      vcsScore: r.vcsScore,
      roc2: r.roc2,
      roc2Tip: r.roc2Tip,
      volConfirmed: r.volConfirmed,
      zvr: r.zvr,
      cr: r.cr,
    });

    const finalScore = r.factorScore?.finalScore ?? 0;
    const rankScore = +(
      r.scanCount * 8 +
      r.modesHit * 6 +
      finalScore * 0.65 +
      (r.volConfirmed ? 8 : 0) +
      (dnaPass ? 10 : 0)
    ).toFixed(2);

    const boCount = Array.isArray(r.breakoutTypes) ? r.breakoutTypes.length : 0;
    const zvrPts = r.zvr != null && r.zvr > 0 ? Math.min(r.zvr, 5) * 6 : 0;
    const chgPts = r.chg != null ? Math.max(-10, Math.min(r.chg, 15)) * 1.5 : 0;
    const moverScore = +(
      (r.isBreakout ? 35 + Math.min(boCount, 4) * 5 : 0) +
      (r.isLiveMover ? 15 : 0) +
      (r.volConfirmed ? 14 : 0) +
      zvrPts +
      chgPts +
      finalScore * 0.35 +
      (dnaPass ? 10 : 0)
    ).toFixed(2);

    return {
      ...r,
      dnaPass,
      dnaBlockers,
      stopExt,
      primaryTrigger,
      rankScore,
      moverScore,
    };
  });

  // Sort descending by rankScore (tiebreak: scanCount, finalScore, rs, ticker)
  allRows.sort(
    (a, b) =>
      b.rankScore - a.rankScore ||
      b.scanCount - a.scanCount ||
      (b.factorScore?.finalScore ?? 0) - (a.factorScore?.finalScore ?? 0) ||
      (b.rs ?? -1) - (a.rs ?? -1) ||
      a.t.localeCompare(b.t),
  );

  for (let i = 0; i < allRows.length; i++) {
    allRows[i].rank = i + 1;
  }

  const dnaRows = allRows.filter((r) => r.dnaPass);

  let volConfirmedCount = 0;
  let leadingEmaCount = 0;
  let movingTodayCount = 0;
  let dnaMovingTodayCount = 0;
  const themeCounts = new Map();

  for (const r of allRows) {
    if (r.volConfirmed) volConfirmedCount++;
    if (r.emaStack?.tier === "Leading") leadingEmaCount++;
    if (r.isLiveMover) {
      movingTodayCount++;
      if (r.dnaPass) dnaMovingTodayCount++;
    }
    if (typeof r.theme === "string" && r.theme) {
      themeCounts.set(r.theme, (themeCounts.get(r.theme) || 0) + 1);
    }
  }

  const themes = [...themeCounts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .map(([theme]) => theme);

  return {
    allRows,
    dnaRows,
    counts: {
      total: allRows.length,
      dna: dnaRows.length,
      volConfirmed: volConfirmedCount,
      leadingEma: leadingEmaCount,
      movingToday: movingTodayCount,
      dnaMovingToday: dnaMovingTodayCount,
    },
    themes,
  };
}
