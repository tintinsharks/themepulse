// Pure ThemePulse Confluence Scan engine (zero React / DOM dependencies).
// Intersects two high-conviction engines into one ranked setup board:
//   1. Theme & Layer Tail-Wind  — Leading/Emerging layer, Druckenmiller ROC²
//      inflection/acceleration (with rollover guardrail), Layer Day-Flow /
//      Surging Live breadth, and multi-stock Theme/Layer clustering.
//   2. Breakout & Setup Engine  — ★ Go-To leaders, Zanger/Stockbee/Qullamaggie
//      breakouts, Tight Bases (2DT), Early Wake-Up, Pullback (50d/20d), and
//      canonical A+ setup grade & thrust.

import {
  computeDruckenmillerRoc2,
  isHealthcareItem,
  pinReason,
  scoreAPlusSetup,
  scoreZangerCandidate,
  stockThrust,
} from "./math.js";
import {
  DEFAULT_GOTO_PRESET,
  EARLY_PRESET,
  PULLBACK_PRESET,
  TIGHT_BASES_PRESET,
  filterGoToCandidates,
  isLayerRoc2Rollover,
  isRow2dt,
  isRowEarlyWakeup,
  isRowPullback50,
} from "./gotoAnalysis.js";
import { resolveGroupScoreOpts } from "./oneilMath.js";
import { buildAtrAlphaUniverse } from "./atrStrengthMath.js";
import { evaluateAdxcellenceProxy } from "./adxcellenceMath.js";
import { classifyVcsZone } from "./vcsMath.js";

export const CONFLUENCE_MODES = [
  ["dual", "Dual Engine", "Both Theme/Layer Tail-Wind AND Breakout/Setup Engine firing simultaneously"],
  ["apex", "Apex Only", "Highest-conviction setups (Score ≥ 70 · Dual Engine · 4+ independent signals)"],
  ["breakout", "Breakouts", "Active Zanger / Stockbee / Qullamaggie breakouts backed by theme tailwind"],
  ["coiled", "Pre-Breakout", "Tight Bases (2DT), Early Wake-Up, 50d Pullbacks, or VCS 80+ coils in accelerating themes"],
  ["all", "All Signals", "Every qualifying leader scoring ≥ 35 across either engine"],
];

export const DEFAULT_CONFLUENCE_OPTS = {
  excludeRollover: true, // filter out rolling-over ROC² layers (<= -15)
  noHealth: false,       // optional biotech/healthcare filter (matches Brief toggle)
  minDollarVol: 20e6,    // liquid institutional threshold
  minAdr: 3.0,           // minimum 20d ADR%
  minScore: 35,          // floor to keep noise out
};

function getLayerFlowMetrics(layer) {
  if (!layer) return { today: null, pctUp: null, surging: false, surgeScore: null };
  const df = layer.dayFlow || null;
  const today = typeof df?.today === "number" && Number.isFinite(df.today)
    ? df.today
    : (typeof layer.today === "number" && Number.isFinite(layer.today) ? layer.today : null);
  const pctUp = typeof df?.pctUp === "number" && Number.isFinite(df.pctUp)
    ? df.pctUp
    : (typeof df?.greenPct === "number" && Number.isFinite(df.greenPct) ? df.greenPct : null);
  const surgeScore = typeof df?.surgeScore === "number" && Number.isFinite(df.surgeScore) ? df.surgeScore : null;
  const surging = Boolean(
    df?.surging ||
    (surgeScore != null && surgeScore >= 60) ||
    (today != null && today >= 1.2 && (pctUp == null || pctUp >= 60))
  );
  return { today, pctUp, surging, surgeScore };
}

function tierOfRow(row, tiers) {
  if (!row?.ticker || !tiers) return null;
  if (tiers.leaders?.has?.(row.ticker)) return "L";
  if (tiers.emerging?.has?.(row.ticker)) return "E";
  return null;
}

function toFiniteNum(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getVcsEntry(vcsByTicker, ticker) {
  if (!vcsByTicker || !ticker) return null;
  if (vcsByTicker instanceof Map) return vcsByTicker.get(ticker) ?? null;
  if (typeof vcsByTicker === "object" && Object.prototype.hasOwnProperty.call(vcsByTicker, ticker)) {
    return vcsByTicker[ticker] ?? null;
  }
  return null;
}

function resolveVcsForRow(ticker, s, r, vcsByTicker) {
  // Exclude buyout-pinned names whose collapsed ADR artificially inflates VCS.
  if (s && pinReason(s)) {
    return { score: null, zone: null, isHigherLow: true, breakoutConfirmed: false, daysTight: 0 };
  }

  const raw = getVcsEntry(vcsByTicker, ticker);
  if (raw && typeof raw === "object" && raw.ok !== false) {
    const liveScore = toFiniteNum(raw.score);
    const breakoutConfirmed = Boolean(raw.breakoutConfirmed ?? raw.range?.breakoutConfirmed);
    if (liveScore != null || breakoutConfirmed) {
      const score = liveScore ?? toFiniteNum(s?.vcs_score ?? r?.vcs_score);
      return {
        score,
        zone: score != null ? classifyVcsZone(score).zone : null,
        isHigherLow: raw.isHigherLow !== false,
        breakoutConfirmed,
        daysTight: toFiniteNum(raw.daysTight) ?? 0,
      };
    }
  }

  const eodScore = toFiniteNum(s?.vcs_score ?? r?.vcs_score);
  if (eodScore != null) {
    return {
      score: eodScore,
      zone: classifyVcsZone(eodScore).zone,
      isHigherLow: s?.vcs_higher_low !== false,
      breakoutConfirmed: false,
      daysTight: toFiniteNum(s?.vcs_days_tight) ?? 0,
    };
  }

  return { score: null, zone: null, isHigherLow: true, breakoutConfirmed: false, daysTight: 0 };
}

/**
 * Run the dual-engine ThemePulse Confluence Scan.
 *
 * Accepts either pre-scored `allScored` rows (from zanger-scan / Brief) OR
 * raw `stockMap` + optional `quotes` / `profiles` (from Scanner UI / CLI).
 */
export function buildConfluenceScan({
  stockMap = {},
  layers = [],
  tickerLayer = {},
  tiers = null,
  quotes = null,
  profiles = null,
  themes = [],
  allScored = null,
  vcsByTicker = null,
  opts = {},
  now = new Date(),
} = {}) {
  const cfg = { ...DEFAULT_CONFLUENCE_OPTS, ...opts };
  let latestBarDate = null;
  for (const s of Object.values(stockMap || {})) {
    const d = s?.last_bar_date;
    if (typeof d === "string" && (!latestBarDate || d > latestBarDate)) latestBarDate = d;
  }

  // 1. Build canonical candidate pool via scoreZangerCandidate if not pre-scored.
  let scoredPool = Array.isArray(allScored) ? allScored : null;
  if (!scoredPool) {
    scoredPool = [];
    for (const [ticker, s] of Object.entries(stockMap || {})) {
      if (!s) continue;
      const q = quotes instanceof Map ? quotes.get(ticker) : (quotes?.[ticker] || null);
      const layer = tickerLayer?.[ticker] || null;
      const tier = tierOfRow(s, tiers);
      const cand = scoreZangerCandidate({
        s,
        q,
        layer,
        tier,
        profiles,
        now,
        unfiltered: false,
        latestBarDate,
      });
      if (!cand) continue;
      if ((cand.avgDollarVol ?? s.avg_dollar_vol_raw ?? 0) < cfg.minDollarVol) continue;
      if ((cand.adr ?? 0) < cfg.minAdr) continue;
      scoredPool.push(cand);
    }
  }

  // 2. Evaluate canonical preset screen memberships once across the pool.
  const presetArgs = { stockMap, tickerLayer, layers, themes };
  const goToSet = new Set(
    filterGoToCandidates(scoredPool, { ...presetArgs, preset: DEFAULT_GOTO_PRESET }).map((r) => r.ticker)
  );
  const earlySet = new Set(
    filterGoToCandidates(scoredPool, { ...presetArgs, preset: EARLY_PRESET }).map((r) => r.ticker)
  );
  const pullbackSet = new Set(
    filterGoToCandidates(scoredPool, { ...presetArgs, preset: PULLBACK_PRESET }).map((r) => r.ticker)
  );
  const tightBaseSet = new Set(
    filterGoToCandidates(scoredPool, { ...presetArgs, preset: TIGHT_BASES_PRESET }).map((r) => r.ticker)
  );

  // 3. Measure live/EOD theme & layer clustering across active setup/breakout names.
  const layerFireCount = new Map();
  const themeFireCount = new Map();
  const greenThemeCounts = new Map();

  for (const r of scoredPool) {
    const firingSetup =
      Boolean(r.isBreakout) ||
      goToSet.has(r.ticker) ||
      tightBaseSet.has(r.ticker) ||
      earlySet.has(r.ticker) ||
      pullbackSet.has(r.ticker);

    if ((r.chg ?? 0) > 0 && r.theme && r.theme !== "—") {
      greenThemeCounts.set(r.theme, (greenThemeCounts.get(r.theme) || 0) + 1);
    }
    if (!firingSetup) continue;

    const L = tickerLayer?.[r.ticker];
    const layerKey = L?.key || (r.theme && r.layer ? `${r.theme}|${r.layer}` : null);
    if (layerKey) layerFireCount.set(layerKey, (layerFireCount.get(layerKey) || 0) + 1);
    if (r.theme && r.theme !== "—") {
      themeFireCount.set(r.theme, (themeFireCount.get(r.theme) || 0) + 1);
    }
  }

  // 3b. Compute within-group volatility-normalized ATR Alpha vs Weak rankings (12M exact from lo52_lvl + adr20)
  const atrByTicker = new Map();
  const atrUniv = buildAtrAlphaUniverse({ stockMap, layers, tickerLayer, quotes, lookback: "12m", opts: { minDollarVol: 0, minPrice: 0 } });
  for (const ar of atrUniv.all) atrByTicker.set(ar.t, ar);

  // 4. Score every candidate across Pillar A (Theme & Layer Tail-Wind) and Pillar B (Breakout & Setup Engine).
  const rows = [];
  let rolloverExcluded = 0;

  for (const r of scoredPool) {
    const s = stockMap?.[r.ticker] || null;
    const L = tickerLayer?.[r.ticker] || null;
    if (cfg.noHealth && isHealthcareItem(r, s)) continue;

    const roc2Info = computeDruckenmillerRoc2(L);
    const rollover = Boolean(L && isLayerRoc2Rollover(L));
    if (cfg.excludeRollover && rollover) {
      rolloverExcluded++;
      continue;
    }

    const signals = [];
    let tailwindPts = 0;
    let setupPts = 0;

    // ── Pillar A: Theme & Layer Tail-Wind (0–45 pts) ───────────────────────
    if (L?.st === "lead") {
      tailwindPts += 16;
      signals.push({
        id: "LEAD_LAYER",
        group: "tailwind",
        label: `LEAD ${Math.round(L.now ?? 0)}`,
        pts: 16,
        tone: "green",
        tip: `Leading chain layer (${L.theme} · ${L.name}, Rank ${Math.round(L.now ?? 0)})`,
      });
    } else if (L?.st === "emerg") {
      tailwindPts += 10;
      signals.push({
        id: "EMERG_LAYER",
        group: "tailwind",
        label: `EMERG ${Math.round(L.now ?? 0)}`,
        pts: 10,
        tone: "cyan",
        tip: `Emerging chain layer (${L.theme} · ${L.name}, Rank ${Math.round(L.now ?? 0)})`,
      });
    }

    if (roc2Info) {
      if (roc2Info.regime === "inflect") {
        tailwindPts += 12;
        signals.push({
          id: "ROC2_INFLECT",
          group: "tailwind",
          label: `ROC²↗ +${Math.round(roc2Info.roc2)}`,
          pts: 12,
          tone: "green",
          tip: `Druckenmiller ROC² inflection up (v1 ${roc2Info.v1 > 0 ? "+" : ""}${roc2Info.v1}, ROC² +${roc2Info.roc2})`,
        });
      } else if (roc2Info.regime === "accel" && roc2Info.roc2 > 0) {
        tailwindPts += 9;
        signals.push({
          id: "ROC2_ACCEL",
          group: "tailwind",
          label: `ROC²+ ${Math.round(roc2Info.roc2)}`,
          pts: 9,
          tone: "cyan",
          tip: `Druckenmiller ROC² accelerating higher (v1 +${roc2Info.v1}, ROC² +${roc2Info.roc2})`,
        });
      } else if (rollover) {
        tailwindPts -= 15;
        signals.push({
          id: "ROC2_ROLLOVER",
          group: "tailwind",
          label: `ROC²↘ ${Math.round(roc2Info.roc2)}`,
          pts: -15,
          tone: "red",
          tip: `Warning: Layer ROC² rolling over (${roc2Info.roc2})`,
        });
      }
    }

    const flow = getLayerFlowMetrics(L);
    if (flow.surging) {
      tailwindPts += 9;
      const pctTxt = flow.today != null ? ` ${flow.today >= 0 ? "+" : ""}${flow.today.toFixed(1)}%` : "";
      signals.push({
        id: "LAYER_FLOW",
        group: "tailwind",
        label: `FLOW🔥${pctTxt}`,
        pts: 9,
        tone: "amber",
        tip: `Surging layer day-flow${pctTxt}${flow.pctUp != null ? ` · ${Math.round(flow.pctUp)}% green` : ""}`,
      });
    }

    const layerKey = L?.key || (r.theme && r.layer ? `${r.theme}|${r.layer}` : null);
    const layerClusterN = layerKey ? (layerFireCount.get(layerKey) || 0) : 0;
    const themeClusterN = r.theme && r.theme !== "—" ? (themeFireCount.get(r.theme) || 0) : 0;
    if (layerClusterN >= 2 || themeClusterN >= 3) {
      tailwindPts += 8;
      const countLbl = layerClusterN >= 2 ? `${layerClusterN} in layer` : `${themeClusterN} in theme`;
      signals.push({
        id: "CLUSTER",
        group: "tailwind",
        label: `CLUST×${layerClusterN >= 2 ? layerClusterN : themeClusterN}`,
        pts: 8,
        tone: "cyan",
        tip: `Group clustering: ${countLbl} firing active setups/breakouts`,
      });
    }

    const atrInfo = atrByTicker.get(r.ticker) || null;
    if (atrInfo && atrInfo.doubleTailwind) {
      tailwindPts += 4;
      signals.push({
        id: "RS_GROUP_STACK",
        group: "tailwind",
        label: `🔵×GRP`,
        pts: 4,
        tone: "cyan",
        tip: `Double Tailwind: RS 🔵 inside a strong broadly participating group (${atrInfo.groupPctAbove50d}% >50d, ${atrInfo.groupBlueDotCount} 🔵 peers, #${atrInfo.groupRank}/${atrInfo.groupSize} ATR)`,
      });
    }
    if (atrInfo && atrInfo.role === "ALPHA" && atrInfo.groupRank <= 2 && atrInfo.groupSize >= 3) {
      tailwindPts += 4;
      signals.push({
        id: "ATR_ALPHA",
        group: "tailwind",
        label: `👑 #${atrInfo.groupRank} ATR`,
        pts: 4,
        tone: "green",
        tip: `Group ATR Alpha: #${atrInfo.groupRank}/${atrInfo.groupSize} in group (${atrInfo.atrAboveLow.toFixed(1)} ATR above low, ${atrInfo.deltaVsMed >= 0 ? "+" : ""}${atrInfo.deltaVsMed?.toFixed(1)} vs med)`,
      });
    } else if (atrInfo && atrInfo.role === "WEAK" && atrInfo.groupSize >= 4) {
      tailwindPts -= 6;
      signals.push({
        id: "ATR_WEAK",
        group: "tailwind",
        label: `↓ WEAK`,
        pts: -6,
        tone: "red",
        tip: `Group ATR Weak Peer: #${atrInfo.groupRank}/${atrInfo.groupSize} in group (${atrInfo.atrAboveLow.toFixed(1)} ATR above low, ${atrInfo.deltaVsMed?.toFixed(1)} vs med)`,
      });
    }

    tailwindPts = Math.max(0, Math.min(45, tailwindPts));

    // ── Pillar B: Breakout & Setup Engine (0–55 pts) ───────────────────────
    const isGoTo = goToSet.has(r.ticker);
    if (isGoTo) {
      setupPts += 14;
      signals.push({
        id: "GOTO",
        group: "setup",
        label: "★GoTo",
        pts: 14,
        tone: "amber",
        tip: "Matches ThemePulse ★ Go-To Leaders screen (dynamic rotation + near 52wH + fresh)",
      });
    }

    const boTypes = Array.isArray(r.breakoutTypes) ? r.breakoutTypes : [];
    const isBreakout = Boolean(r.isBreakout && boTypes.length > 0);
    if (isBreakout) {
      const baseBoPts = boTypes.length >= 3 ? 25 : boTypes.length === 2 ? 20 : 14;
      const tapeBonus = (r.cr ?? 0) >= 75 && (r.zvr ?? 0) >= 1.8 ? 4 : 0;
      const boPts = baseBoPts + tapeBonus;
      setupPts += boPts;
      signals.push({
        id: "BREAKOUT",
        group: "setup",
        label: boTypes.join("+"),
        pts: boPts,
        tone: "green",
        tip: `Active breakout trigger: ${boTypes.join(" + ")} (Chg ${r.chg != null ? `${r.chg >= 0 ? "+" : ""}${r.chg.toFixed(1)}%` : "—"}, ZVR ${r.zvr != null ? `${r.zvr.toFixed(1)}x` : "—"}, CR ${r.cr != null ? `${r.cr}%` : "—"})`,
      });
    }

    const is2dt = tightBaseSet.has(r.ticker) || isRow2dt(r, stockMap);
    const isEarly = earlySet.has(r.ticker) || (isGoTo && isRowEarlyWakeup(r));
    const isPullback = pullbackSet.has(r.ticker) || isRowPullback50(r, stockMap, tickerLayer);

    const presetHits = [];
    if (tightBaseSet.has(r.ticker)) presetHits.push({ id: "2DT", label: "2DT", pts: 10, tone: "cyan", tip: "Tight Base (2-Day Tight coil) preset match" });
    if (earlySet.has(r.ticker)) presetHits.push({ id: "EARLY", label: "EARLY", pts: 9, tone: "green", tip: "Early Wake-Up preset match (green / above open, not extended)" });
    if (pullbackSet.has(r.ticker)) presetHits.push({ id: "PB50", label: "PB50", pts: 9, tone: "cyan", tip: "Pullback 50d/20d dry-volume leader preset match" });

    if (presetHits.length > 0) {
      const basePresetPts = Math.max(...presetHits.map((p) => p.pts));
      const stackBonus = presetHits.length >= 2 ? 4 : 0;
      const totalPresetPts = Math.min(15, basePresetPts + stackBonus);
      setupPts += totalPresetPts;
      for (let i = 0; i < presetHits.length; i++) {
        const p = presetHits[i];
        signals.push({
          id: p.id,
          group: "setup",
          label: p.label,
          pts: i === 0 ? totalPresetPts : 0,
          tone: p.tone,
          tip: p.tip,
        });
      }
    }

    const greenCount = r.theme ? (greenThemeCounts.get(r.theme) || 0) : 0;
    const grpOpts = resolveGroupScoreOpts(r.ticker, { stockMap, layerObj: L });
    const ap = scoreAPlusSetup(r, { themeClusterCount: greenCount, ...grpOpts });
    if (ap.grade === "A+" || ap.grade === "A" || ap.grade === "B") {
      const gradePts = ap.grade === "A+" ? 10 : ap.grade === "A" ? 7 : 3;
      setupPts += gradePts;
      signals.push({
        id: "APLUS",
        group: "setup",
        label: `${ap.grade} ${ap.score}`,
        pts: gradePts,
        tone: ap.grade === "A+" ? "green" : ap.grade === "A" ? "amber" : "cyan",
        tip: ap.tip || `A+ Setup Grade ${ap.grade} (${ap.score}/100)`,
      });
    }

    const adxSetup = s ? evaluateAdxcellenceProxy(s) : null;
    if (adxSetup) {
      setupPts += 4;
      signals.push({
        id: adxSetup.type === "ADXpress" ? "ADXPRESS" : "ADXTENDER",
        group: "setup",
        label: adxSetup.type === "ADXpress" ? "🚀 ADXpress" : "🎯 ADXtender",
        pts: 4,
        tone: adxSetup.type === "ADXpress" ? "green" : "cyan",
        tip: adxSetup.type === "ADXpress"
          ? `Dr. Schaap ADXpress emergence: 20d high + tight pause near 5/10d SMA (est stop $${adxSetup.stop}, -${adxSetup.riskPct}%)`
          : `Dr. Schaap ADXtender continuation: established trend pulling back near 20 EMA on light vol (est stop $${adxSetup.stop}, -${adxSetup.riskPct}%)`,
      });
    }

    const vcs = resolveVcsForRow(r.ticker, s, r, vcsByTicker);
    const vcsScore = vcs.score;
    const vcsZone = vcs.zone;
    let isVcsCoiled = false;
    if (vcs.breakoutConfirmed) {
      setupPts += 8;
      signals.push({
        id: "vcs_bo",
        group: "setup",
        label: "🗜 VCS BO",
        pts: 8,
        tone: "green",
        tip: `VCS Compression Breakout confirmed${vcsScore != null ? ` (VCS ${Math.round(vcsScore)}` : ""}${vcs.daysTight > 0 ? `${vcsScore != null ? " · " : " ("}${vcs.daysTight}d tight` : ""}${vcsScore != null || vcs.daysTight > 0 ? ")" : ""}`,
      });
    } else if (vcsScore != null && vcsScore >= 80 && vcs.isHigherLow !== false) {
      setupPts += 6;
      isVcsCoiled = true;
      signals.push({
        id: "vcs80",
        group: "setup",
        label: "🗜 VCS 80+",
        pts: 6,
        tone: "green",
        tip: `VCS Critical Compression (${Math.round(vcsScore)}/100${vcs.daysTight > 0 ? ` · ${vcs.daysTight}d tight` : ""} · higher-low coil)`,
      });
    } else if (vcsScore != null && vcsScore >= 60 && vcs.isHigherLow !== false) {
      setupPts += 3;
      signals.push({
        id: "vcs60",
        group: "setup",
        label: `🗜 VCS ${Math.round(vcsScore)}`,
        pts: 3,
        tone: "cyan",
        tip: `VCS Developing Compression (${Math.round(vcsScore)}/100${vcs.daysTight > 0 ? ` · ${vcs.daysTight}d tight` : ""})`,
      });
    }

    setupPts = Math.max(0, Math.min(55, setupPts));

    const score = Math.max(0, Math.min(100, tailwindPts + setupPts));
    if (score < cfg.minScore) continue;

    const posSignals = signals.filter((sig) => sig.pts >= 0);
    const tailwindCount = posSignals.filter((sig) => sig.group === "tailwind").length;
    const setupCount = posSignals.filter((sig) => sig.group === "setup").length;
    const signalCount = posSignals.length;
    const isDualConfluence = tailwindCount >= 1 && setupCount >= 1;

    let conviction = "WATCH";
    if (score >= 70 && isDualConfluence && signalCount >= 4) conviction = "APEX";
    else if (score >= 52 && isDualConfluence && signalCount >= 3) conviction = "HIGH";

    const thrust = stockThrust(r.chg, r.zvr, r.adr);
    const isCoiled = Boolean(
      tightBaseSet.has(r.ticker) ||
      earlySet.has(r.ticker) ||
      pullbackSet.has(r.ticker) ||
      isVcsCoiled
    );

    rows.push({
      t: r.ticker,
      ticker: r.ticker,
      company: r.company || s?.company || "",
      theme: r.theme || L?.theme || "—",
      layer: r.layer || L?.name || "—",
      layerKey,
      layerSt: L?.st || null,
      layerRank: L?.now != null ? Math.round(L.now) : null,
      roc2: roc2Info?.roc2 ?? null,
      roc2Regime: roc2Info?.regime ?? null,
      layerFlowPct: flow.today,
      clusterCount: layerClusterN >= 2 ? layerClusterN : themeClusterN,
      score,
      tailwindPts,
      setupPts,
      tailwindCount,
      setupCount,
      signalCount,
      isDualConfluence,
      conviction,
      signals,
      isGoTo,
      isBreakout,
      breakoutTypes: boTypes,
      isCoiled,
      is2dt,
      isEarly,
      isPullback,
      vcsScore,
      vcsZone,
      grade: ap.grade,
      aPlusScore: ap.score,
      thrust,
      px: r.price ?? s?.close ?? null,
      chg: r.chg ?? null,
      fromOpen: r.fromOpen ?? null,
      zvr: r.zvr ?? null,
      cr: r.cr ?? null,
      rs: r.rs ?? s?.rs_rank ?? null,
      eps: r.eps ?? s?.eps_rating ?? null,
      epsAccel: Boolean(r.epsAccel ?? s?.eps_accel),
      adr: r.adr ?? s?.adr20 ?? s?.adr_pct ?? null,
      off52: r.off52 ?? s?.off_52w_high ?? null,
      dv: r.dollarVol ?? r.avgDollarVol ?? s?.avg_dollar_vol_raw ?? null,
      stock: s,
    });
  }

  // Primary ranking: Confluence score desc -> Dual Engine -> Signal count -> A+ score -> RS -> ticker
  rows.sort((a, b) =>
    b.score - a.score ||
    (b.isDualConfluence ? 1 : 0) - (a.isDualConfluence ? 1 : 0) ||
    b.signalCount - a.signalCount ||
    (b.aPlusScore ?? 0) - (a.aPlusScore ?? 0) ||
    (b.rs ?? 0) - (a.rs ?? 0) ||
    a.t.localeCompare(b.t)
  );

  // 5. Build top Confluence Theme/Layer clusters from dual-engine hits.
  const clusterMap = new Map();
  for (const r of rows) {
    if (!r.isDualConfluence || r.layer === "—") continue;
    const k = `${r.theme} · ${r.layer}`;
    let cur = clusterMap.get(k);
    if (!cur) {
      cur = {
        key: k,
        theme: r.theme,
        layer: r.layer,
        layerSt: r.layerSt,
        layerRank: r.layerRank,
        roc2: r.roc2,
        roc2Regime: r.roc2Regime,
        layerFlowPct: r.layerFlowPct,
        tickers: [],
        apexCount: 0,
        boCount: 0,
        scoreSum: 0,
      };
      clusterMap.set(k, cur);
    }
    cur.tickers.push(r.t);
    if (r.conviction === "APEX") cur.apexCount++;
    if (r.isBreakout) cur.boCount++;
    cur.scoreSum += r.score;
  }

  const clusters = [...clusterMap.values()]
    .map((c) => ({
      ...c,
      count: c.tickers.length,
      avgScore: Math.round(c.scoreSum / c.tickers.length),
    }))
    .sort((a, b) =>
      b.apexCount - a.apexCount ||
      b.count - a.count ||
      b.avgScore - a.avgScore ||
      a.key.localeCompare(b.key)
    );

  const counts = {
    dual: rows.filter((r) => r.isDualConfluence).length,
    apex: rows.filter((r) => r.conviction === "APEX").length,
    high: rows.filter((r) => r.conviction === "HIGH").length,
    breakout: rows.filter((r) => r.isBreakout && r.tailwindCount >= 1).length,
    coiled: rows.filter((r) => r.isCoiled && r.tailwindCount >= 1).length,
    all: rows.length,
    vcsCritical: rows.filter((r) => r.vcsScore != null && r.vcsScore >= 80).length,
    rolloverExcluded,
  };

  return { rows, clusters, counts };
}

/**
 * Filter confluence rows by sub-mode (`dual`, `apex`, `breakout`, `coiled`, `all`).
 */
export function filterConfluenceMode(rows = [], mode = "dual") {
  if (!Array.isArray(rows)) return [];
  if (mode === "apex") return rows.filter((r) => r.conviction === "APEX");
  if (mode === "breakout") return rows.filter((r) => r.isBreakout && r.tailwindCount >= 1);
  if (mode === "coiled") return rows.filter((r) => r.isCoiled && r.tailwindCount >= 1);
  if (mode === "all") return rows;
  return rows.filter((r) => r.isDualConfluence);
}
