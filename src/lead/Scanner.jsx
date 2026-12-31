import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { authFetch } from "../utils.js";
import { quoteStore } from "../liveQuotes.js";
import { useLocalStorageList } from "../hooks/useUserData.js";
import {
  AdrFilter,
  Card,
  CopyTickersBtn,
  EarningsBadge,
  EPS_TIP,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  SetupGradePill,
  TierCtx,
  TierMark,
  closingRange,
  computeDruckenmillerRoc2,
  evalSetupGrade,
  fmtDollarVol,
  isHealthcareItem,
  isOperatingEquity,
  pinReason,
  rsLeads,
  stockThrust,
  td,
  th,
  useFlags,
  useJson,
  useRvolProfiles,
  useScanQuotes,
  zvrFor,
} from "./core.jsx";
import WhyScoredPopover from "./WhyScoredPopover.jsx";
import PowerFlagSwimlane from "./PowerFlagSwimlane.jsx";
import { evaluateExecutionFlags } from "./executionGuardrails.js";
import {
  ConfirmedOnlyBtn,
  ExecFlagBadge,
  MarketGuardrailBanner,
} from "./ExecutionGuardrailUI.jsx";
import {
  ALL_SCANS,
  ELITE_RS_SCANS,
  SCAN_NOTES,
  evalScanHits,
} from "./scannerMath.js";
import { analyze30mPivot, score30mSetup } from "./pivot30mMath.js";
import {
  collectEpLiveCandidates,
  evaluateDay0EpBgu,
  evaluatePegDeFlags,
} from "./epBguMath.js";
import { computeIntradayRsImpulse } from "./patternMath.js";
import { build13fRows, format13fShares } from "./inst13fMath.js";
import {
  ONEIL_MODES,
  buildBaseQualityRows,
  buildCanslimRows,
  buildGroupLeadersRows,
  buildNewIpoRows,
  buildOneilUniverseIndex,
  buildSupplyDemandRows,
  buildVolRiseRows,
} from "./oneilMath.js";
import OneilScannerView from "./OneilScannerView.jsx";
import {
  CONFLUENCE_MODES,
  DEFAULT_CONFLUENCE_OPTS,
  buildConfluenceScan,
  filterConfluenceMode,
} from "./confluenceMath.js";
import ConfluenceScannerView from "./ConfluenceScannerView.jsx";
import {
  ATR_SCAN_MODES,
  buildAtrAlphaUniverse,
} from "./atrStrengthMath.js";
import AtrAlphaScannerView from "./AtrAlphaScannerView.jsx";
import {
  ADX_MODES,
  buildAdxcellenceUniverse,
} from "./adxcellenceMath.js";
import AdxcellenceScannerView from "./AdxcellenceScannerView.jsx";
import { ohlcStore } from "../ohlcStore.js";
import { analyzeVcsLatest, scoreVcsCandidate } from "./vcsMath.js";
import VcsScannerView from "./VcsScannerView.jsx";
import {
  buildEarningsGuardrails,
  buildTrueMarketLeadersPulse,
  detectIntradayBuyoutPin,
  formatEarningsTag,
} from "./playbookLeadersMath.js";
import {
  buildEmaBreadthSeries,
  rankLiquidLeaders,
} from "./liquidLeaderMath.js";
import { buildTopSetups } from "./topSetupsMath.js";
import TopSetupsView from "./TopSetupsView.jsx";
import TmlScannerView from "./TmlScannerView.jsx";

// ── Scanner: Elite RS + 30m Pivot + EP/BGU + preset momentum & Stockbee scans
const PIVOT30_SCAN = "pivot30";
const PIVOT30_ACCENT = "#fb923c";
const PIVOT30_MAX = 72;
const PIVOT30_BATCH_SIZE = 24;
const PIVOT30_CONCURRENCY = 2;
const PIVOT30_REFRESH_MS = 120_000;
const PIVOT30_NOTE =
  "30m Pivot (DKS red-bar sequence + Opening Range + Floor Pivots) · top 72 liquid leaders · click any row to open its 30m chart";
const PIVOT30_UNIVERSES = [
  ["both", "Both"],
  ["elite", "Elite RS"],
  ["adr5liq", "ADR 5%+ Liquid"],
  ["topdv", "Top $Vol"],
  ["user", "Port · Watch · Flg"],
];
const VALID_PIVOT_UNIVERSES = new Set(PIVOT30_UNIVERSES.map(([k]) => k));

const EP_SCAN = "epbgu";
const EP_ACCENT = "#f59e0b";
const EP_NOTE =
  "Episodic Pivot (EP) / Buyable Gap-Up (BGU) & Post-Earnings Gap (PEG / DE) Flags · O'Neil / Morales-Kacher / Qullamaggie · click any Day-0 row to plot its LOD hard stop";

const INST13F_SCAN = "inst13f";
const INST13F_ACCENT = "#a78bfa";
const INST13F_NOTE =
  "SEC 13F Institutional Accumulation & Distribution — ranked by QoQ 13F Net % share change (up or down) with UDV20 & Pocket Pivot tape confirmation";

const ONEIL_SCAN = "oneil";
const ONEIL_ACCENT = "#f59e0b";
const VALID_ONEIL_MODES = new Set(ONEIL_MODES.map(([k]) => k));
const ONEIL_MODE_NOTES = Object.fromEntries(ONEIL_MODES.map(([k, , tip]) => [k, tip]));

const CONFLUENCE_SCAN = "confluence";
const CONFLUENCE_ACCENT = "#10b981";
const VALID_CONFLUENCE_MODES = new Set(CONFLUENCE_MODES.map(([k]) => k));
const CONFLUENCE_MODE_NOTES = Object.fromEntries(CONFLUENCE_MODES.map(([k, , tip]) => [k, tip]));

const ATR_SCAN = "atralpha";
const ATR_ACCENT = "#14b8a6";
const VALID_ATR_MODES = new Set(ATR_SCAN_MODES.map(([k]) => k));
const ATR_MODE_NOTES = Object.fromEntries(ATR_SCAN_MODES.map(([k, , tip]) => [k, tip]));

const ADX_SCAN = "adxcellence";
const ADX_ACCENT = "#f59e0b";
const VALID_ADX_MODES = new Set(ADX_MODES.map(([k]) => k));
const ADX_MODE_NOTES = Object.fromEntries(ADX_MODES.map(([k, , tip]) => [k, tip]));

const VCS_SCAN = "vcs";
const VCS_MAX = 72;
const VCS_BATCH_SIZE = 24;
const VCS_CONCURRENCY = 2;
const VCS_NOTE =
  "Volatility Contraction Score (VCS 80+ Critical · 60–80 Developing) — 13d vs 63d ATR/StDev/Volume compression, efficiency & higher-low structure · click any row to open Daily chart + VCS pane";
const VALID_VCS_UNIVERSES = new Set(["both", "tml", "elite", "user"]);
const VALID_VCS_MODES = new Set(["all60", "crit80", "boready"]);

const TOP_SETUPS_SCAN = "topsetups";
const TOP_SETUPS_ACCENT = "#4ade80";
const TOP_SETUPS_NOTE =
  "Unified Cross-Scanner Top Setups — synthesizes all 16 scans into 1 calm ranking filtered by your $10B+ · ADR ≥ 3.5% · A+ Strike Zone · Leading EMA · ER > 10d edge";

const TML_SCAN = "tml";
const TML_ACCENT = "#fbbf24";
const TML_NOTE =
  "True Market Leaders (👑 Institutional $10B+ · $100M+ ADV · RS 90+ & 🚀 High-Beta $1B–$10B · $25M+ ADV · RS 95+) — live breadth verdict, Druckenmiller ROC², earnings guardrails & 30m/VCS overlays · click any row for Daily chart";
const VALID_TML_SCOPES = new Set(["inst", "mid", "all"]);

// Consolidated 3-Mode Scanner Architecture (26 pills → 3 focused modes, 4–6 pills visible at a time)
const SCAN_GROUPS = [
  {
    id: "leaders",
    label: "👑 Leaders",
    accent: "#fbbf24",
    tip: "Core leader discovery: Unified Top Setups, True Market Leaders, My 2026 DNA, Theme Confluence, ATR Alpha / RS Blue Dot, Next Leaders & O'Neil CAN SLIM",
    scans: [TOP_SETUPS_SCAN, TML_SCAN, "mydna", CONFLUENCE_SCAN, ATR_SCAN, "nextlead", ONEIL_SCAN],
  },
  {
    id: "setups",
    label: "🎯 Entry Setups",
    accent: "#fb923c",
    tip: "Actionable breakout, pullback & gap triggers: Power Flags (Next-BB), ADXcellence (ADXpress/ADXtender), 30m Pivot, EP/BGU & Stockbee 20% Study",
    scans: ["powerflag", ADX_SCAN, PIVOT30_SCAN, EP_SCAN, "s20"],
  },
  {
    id: "momentum",
    label: "⚡ Classic Momentum",
    accent: "#4ade80",
    tip: "Pure momentum & liquidity screens plus Red-Tape RS divergence and 13F institutional accumulation",
    scans: ["m1m", "m3m", "m6m", "adr5liq", "grnred", INST13F_SCAN],
  },
];

const ACTIVE_GROUP_SCANS = new Set(SCAN_GROUPS.flatMap((g) => g.scans));
const SCAN_TO_GROUP = Object.fromEntries(
  SCAN_GROUPS.flatMap((g) => g.scans.map((k) => [k, g.id]))
);
const RETIRED_SCAN_MAP = {
  bluedot: ATR_SCAN,
  rs95: "mydna",
  resil: "mydna",
  rsvol: "mydna",
  vcs: ADX_SCAN,
  antic: ADX_SCAN,
  m1w: "m1m",
  hot: "m1m",
  strong: "adr5liq",
  liquid: "adr5liq",
};

function resolveInitialScan(raw) {
  if (ACTIVE_GROUP_SCANS.has(raw)) return raw;
  const mapped = RETIRED_SCAN_MAP[raw];
  if (mapped && ACTIVE_GROUP_SCANS.has(mapped)) return mapped;
  return TOP_SETUPS_SCAN;
}

const ELITE_IDS = new Set(ELITE_RS_SCANS.map(([k]) => k));

function normTicker(x) {
  const raw = typeof x === "string" ? x : x?.ticker ?? x?.t ?? "";
  return String(raw).trim().toUpperCase();
}

function defaultSortFor(k) {
  if (k === TOP_SETUPS_SCAN) return { k: "rankScore", d: -1 };
  if (k === "mydna" || k === "powerflag") return { k: "dnaScore", d: -1 };
  if (k === TML_SCAN) return { k: "finalScore", d: -1 };
  if (k === VCS_SCAN) return { k: "vcsScore", d: -1 };
  if (k === PIVOT30_SCAN || k === EP_SCAN || k === ONEIL_SCAN || k === CONFLUENCE_SCAN || k === ADX_SCAN) return { k: "score", d: -1 };
  if (k === ATR_SCAN) return { k: "rs", d: -1 };
  if (k === INST13F_SCAN) return { k: "netPct", d: -1 };
  if (k === "s20") return { k: "ago", d: 1 };
  return { k: "gradeScore", d: -1 };
}

const TML_LAYER_ST_PRI = { lead: 3, emerg: 2, weak: 1, lag: 0, brk: -1 };

function buildTmlLayerFallback(layers = []) {
  const map = new Map();
  for (const l of Array.isArray(layers) ? layers : []) {
    if (!l || typeof l !== "object") continue;
    const tks = Array.isArray(l.tks)
      ? l.tks
      : Array.isArray(l.holds)
        ? l.holds.map((h) => h?.t).filter(Boolean)
        : [];
    const pri = TML_LAYER_ST_PRI[l.st] ?? 0;
    for (const t of tks) {
      const prev = map.get(t);
      const prevPri = prev ? (TML_LAYER_ST_PRI[prev.st] ?? 0) : -99;
      if (!prev || pri > prevPri || (pri === prevPri && (l.now ?? 0) > (prev.now ?? 0))) {
        map.set(t, l);
      }
    }
  }
  return map;
}

function computeTmlBreadthStats(rows) {
  const total = rows.length;
  let green = 0;
  let cr65Count = 0;
  const vsSpys = [];
  for (const r of rows) {
    if (r.chg != null && Number.isFinite(r.chg) && r.chg > 0) green++;
    if (r.cr != null && Number.isFinite(r.cr) && r.cr >= 65) cr65Count++;
    if (r.vsSpy != null && Number.isFinite(r.vsSpy)) vsSpys.push(r.vsSpy);
  }
  vsSpys.sort((a, b) => a - b);
  let medianVsSpy = null;
  if (vsSpys.length) {
    const mid = vsSpys.length >> 1;
    const med = vsSpys.length % 2 ? vsSpys[mid] : (vsSpys[mid - 1] + vsSpys[mid]) / 2;
    medianVsSpy = Math.round(med * 100) / 100;
  }
  const pctGreen = total > 0 ? Math.round((green / total) * 100) : 0;
  const pctCr65 = total > 0 ? Math.round((cr65Count / total) * 100) : 0;
  let verdict = "LEADER DISTRIBUTION";
  if (pctGreen >= 65 && pctCr65 >= 50) verdict = "BROAD LEADER STRENGTH";
  else if (pctGreen >= 45) verdict = "MIXED / SELECTIVE";
  return { total, green, pctGreen, cr65Count, pctCr65, medianVsSpy, verdict };
}

function buildTmlFlagsText({ erTag, roc2, pivot, vcs }) {
  const parts = [];
  if (erTag) parts.push(erTag.replace(/^⚠️\s*/, ""));
  if (roc2 != null && roc2 <= -15) parts.push("ROC2↘");
  if (
    pivot &&
    (pivot.actionable ||
      pivot.state === "TRIGGERED" ||
      pivot.state === "ARMED" ||
      pivot.orStatus === "ORH_BO")
  ) {
    parts.push(`30m ${pivot.badge || pivot.state}`);
  }
  if (vcs && (vcs.score >= 60 || vcs.breakingOut)) {
    parts.push(`VCS ${Math.round(vcs.score)}${vcs.breakingOut ? " BO" : ""}`);
  }
  return parts.join(" | ");
}

function toneHex(tone, A) {
  if (tone === "green" || tone === "bull" || tone === "positive") return A.green;
  if (tone === "amber" || tone === "yellow" || tone === "warn") return "#fbbf24";
  if (tone === "cyan" || tone === "blue" || tone === "info") return A.cyan || "#38bdf8";
  if (tone === "red" || tone === "bear" || tone === "negative") return A.red;
  return A.textMuted;
}

function orMeta(openingRange, A) {
  if (!openingRange) return null;
  const st = String(openingRange.status || "").toUpperCase();
  if (st === "ORH_BO") return { label: "ORH BO", color: A.green, rank: 5 };
  if (st === "FAILED_LOW") return { label: "FAILED LO", color: A.cyan || "#38bdf8", rank: 4 };
  if (st === "INSIDE") return { label: "INSIDE", color: A.textDim, rank: 3 };
  if (st === "FAILED_HIGH") return { label: "FAILED HI", color: "#fbbf24", rank: 2 };
  if (st === "ORL_BD") return { label: "ORL BD", color: A.red, rank: 1 };
  return openingRange.label ? { label: openingRange.label, color: A.textDim, rank: 3 } : null;
}

function fmtPx(v) {
  return v == null || !Number.isFinite(v) ? "—" : `$${v.toFixed(2)}`;
}

function fmtRisk(v) {
  return v == null || !Number.isFinite(v) ? "—" : `-${Math.abs(v).toFixed(1)}%`;
}

function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function WatchMiniBtn({ t, active, onToggle, A }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle(t);
      }}
      title={active ? `In Watchlist — click to remove ${t}` : `Add ${t} to Watchlist`}
      aria-label={active ? `Remove ${t} from watchlist` : `Add ${t} to watchlist`}
      style={{
        background: active ? `${A.cyan || "#38bdf8"}1c` : "transparent",
        border: `1px solid ${active ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
        color: active ? (A.cyan || "#38bdf8") : A.textMuted,
        borderRadius: 3,
        padding: "0 3px",
        fontSize: 9,
        fontWeight: active ? 800 : 600,
        fontFamily: MONO,
        lineHeight: "13px",
        cursor: "pointer",
        opacity: active ? 1 : 0.45,
        marginRight: 2,
      }}
    >
      {active ? "✓W" : "+W"}
    </button>
  );
}

function VsSpyCell({ spread, impulse, spyChg, A }) {
  if (spread == null || impulse == null) {
    return <span style={{ color: A.textMuted }}>—</span>;
  }
  const color = impulse >= 0.75 ? A.green : spread >= 0 ? (A.green || "#22c55e") : A.red;
  const spyTip = spyChg != null ? ` (SPY ${spyChg >= 0 ? "+" : ""}${spyChg.toFixed(2)}%)` : "";
  return (
    <span
      title={`Intraday RS vs SPY: ${spread >= 0 ? "+" : ""}${spread.toFixed(2)}% spread · ${impulse >= 0 ? "+" : ""}${impulse.toFixed(2)}× ADR impulse${spyTip}`}
      style={{ display: "inline-flex", alignItems: "baseline", gap: 3, whiteSpace: "nowrap" }}
    >
      <span style={{ color, fontWeight: Math.abs(impulse) >= 0.5 ? 700 : 500 }}>
        {spread > 0 ? "+" : ""}{spread.toFixed(1)}%
      </span>
      <span style={{ fontSize: 9.5, color: impulse >= 0.75 ? "#fbbf24" : A.textMuted, fontWeight: impulse >= 0.75 ? 700 : 400 }}>
        {impulse > 0 ? "+" : ""}{impulse.toFixed(1)}×
      </span>
    </span>
  );
}

function ScannerPanel({
  A,
  stockMap,
  pipeline = null,
  onTicker,
  chartTicker,
  tickerLayer,
  layers = null,
  tiers = null,
  onLayer,
  indexQuotes,
  portfolio = [],
  watchlist = [],
  forcedScan = null,
}) {
  const ctxTiers = useContext(TierCtx);
  const effectiveTiers = tiers || ctxTiers;
  const normForcedScan = forcedScan === "top_setups" ? TOP_SETUPS_SCAN : forcedScan;
  const [whyEval, setWhyEval] = useState(null);
  const [scanState, setScan] = useState(() => {
    if (normForcedScan) return normForcedScan;
    try {
      return resolveInitialScan(localStorage.getItem("tp-scan-tab"));
    } catch { /* ignore */ }
    return "mydna";
  });
  const scan = normForcedScan || scanState;
  const isEmbeddedTopSetups = normForcedScan === TOP_SETUPS_SCAN;
  const [sort, setSort] = useState(() => {
    try {
      return defaultSortFor(resolveInitialScan(localStorage.getItem("tp-scan-tab")));
    } catch { /* ignore */ }
    return defaultSortFor("mydna");
  });
  const lastByGroupRef = useRef({
    leaders: "mydna",
    setups: ADX_SCAN,
    momentum: "m1m",
  });
  const [minAdr, setMinAdr] = useState(null);
  const [noHealth, setNoHealth] = useState(() => {
    try { return (localStorage.getItem("tp-no-health") ?? localStorage.getItem("tp-no-bio")) === "1"; } catch { return false; }
  });
  const [hideFlagged, setHideFlagged] = useState(() => {
    try { return localStorage.getItem("tp-scan-hide-flagged") === "1"; } catch { return false; }
  });
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const latestBrief = useJson("/data/briefs/zanger-latest.json");
  const breadth = useJson("/data/breadth.json");

  // 30m Pivot tab state
  const [pivotUniverse, setPivotUniverse] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-pivot30-univ");
      if (VALID_PIVOT_UNIVERSES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "both";
  });
  const pickPivotUniverse = (k) => {
    setPivotUniverse(k);
    try { localStorage.setItem("tp-pivot30-univ", k); } catch { /* ignore */ }
  };
  const [actionableOnly, setActionableOnly] = useState(true);
  const [pivotBars, setPivotBars] = useState({});
  const [pivotLoading, setPivotLoading] = useState(false);
  const [pivotErr, setPivotErr] = useState(null);
  const [pivotUpdatedAt, setPivotUpdatedAt] = useState(null);
  const [pivotNonce, setPivotNonce] = useState(0);

  // EP / BGU tab state ("live" | "peg" | null = auto-pick live if active else peg)
  const [epModeChoice, setEpModeChoice] = useState(null);
  const [epDeOnly, setEpDeOnly] = useState(false);

  // 13F Net % tab state ("up" | "down" | "all", plus RS 80+ leaders filter)
  const [instDir, setInstDir] = useState("up");
  const [instLeadersOnly, setInstLeadersOnly] = useState(true);
  const switchInstDir = (nextDir) => {
    setInstDir(nextDir);
    setSort({ k: "netPct", d: nextDir === "down" ? 1 : -1 });
  };

  // O'Neil CAN SLIM 6-mode tab state
  const [oneilMode, setOneilMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-oneil-mode");
      if (VALID_ONEIL_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "canslim";
  });
  const [oneilOpts, setOneilOpts] = useState({
    hideDecel: true,
    requireAccel: false,
    requireRoe17: false,
    excludeOverowned: true,
    baseOnBaseOnly: false,
    newHighOnly: false,
  });
  const switchOneilMode = (nextMode) => {
    setOneilMode(nextMode);
    try { localStorage.setItem("tp-oneil-mode", nextMode); } catch { /* ignore */ }
    if (nextMode === "groups") setSort({ k: "groupRank", d: -1 });
    else if (nextMode === "volrise") setSort({ k: "volPctRise", d: -1 });
    else setSort({ k: "score", d: -1 });
  };

  // Dual-Engine Confluence Scan state (Theme/Layer Tail-Wind + Breakout/Setup Engine)
  const [confluenceMode, setConfluenceMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-confluence-mode");
      if (VALID_CONFLUENCE_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "dual";
  });
  const [confluenceOpts, setConfluenceOpts] = useState(() => ({
    excludeRollover: DEFAULT_CONFLUENCE_OPTS.excludeRollover,
    noHealth: DEFAULT_CONFLUENCE_OPTS.noHealth,
  }));
  const [confluenceCluster, setConfluenceCluster] = useState(null);
  const switchConfluenceMode = (nextMode) => {
    setConfluenceMode(nextMode);
    setConfluenceCluster(null);
    try { localStorage.setItem("tp-confluence-mode", nextMode); } catch { /* ignore */ }
    setSort({ k: "score", d: -1 });
  };

  // ATR Alpha (Volatility-Normalized Group Leader vs Weak) tab state
  const [atrMode, setAtrMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-atr-mode");
      if (VALID_ATR_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "bluedot";
  });
  const [atrLb, setAtrLb] = useState("12m");
  const switchAtrMode = (nextMode) => {
    setAtrMode(nextMode);
    try { localStorage.setItem("tp-atr-mode", nextMode); } catch { /* ignore */ }
    setSort(
      nextMode === "weak"
        ? { k: "deltaVsMed", d: 1 }
        : nextMode === "bluedot"
          ? { k: "rs", d: -1 }
          : { k: "atrAboveLow", d: -1 }
    );
  };

  // ADXcellence (Dr. Charles Schaap ADXpress + ADXtender + W->D Fractal) tab state
  const [adxMode, setAdxMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-adx-mode");
      if (VALID_ADX_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "all";
  });
  const switchAdxMode = (nextMode) => {
    setAdxMode(nextMode);
    try { localStorage.setItem("tp-adx-mode", nextMode); } catch { /* ignore */ }
    setSort({ k: "score", d: -1 });
  };
  const [adxOhlcMap, setAdxOhlcMap] = useState(() => new Map());
  const [adxHydrating, setAdxHydrating] = useState(false);

  // VCS 80+ Volatility Contraction Scanner state
  const [vcsUniverse, setVcsUniverse] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-vcs-univ");
      if (VALID_VCS_UNIVERSES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "both";
  });
  const pickVcsUniverse = (k) => {
    setVcsUniverse(k);
    try { localStorage.setItem("tp-vcs-univ", k); } catch { /* ignore */ }
  };
  const [vcsMode, setVcsMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-vcs-mode");
      if (VALID_VCS_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "all60";
  });
  const pickVcsMode = (k) => {
    setVcsMode(k);
    try { localStorage.setItem("tp-vcs-mode", k); } catch { /* ignore */ }
  };
  const [vcsHlOnly, setVcsHlOnly] = useState(() => {
    try { return localStorage.getItem("tp-vcs-hl") === "1"; } catch { return false; }
  });
  const toggleVcsHlOnly = () => {
    setVcsHlOnly((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-vcs-hl", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [vcsBars, setVcsBars] = useState({});
  const [vcsLoading, setVcsLoading] = useState(false);
  const [vcsErr, setVcsErr] = useState(null);
  const [vcsUpdatedAt, setVcsUpdatedAt] = useState(null);
  const [vcsNonce, setVcsNonce] = useState(0);

  // True Market Leaders (👑 TML) tab state
  const [tmlScope, setTmlScope] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-tml-scope");
      if (VALID_TML_SCOPES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "inst";
  });
  const [tmlGreenOnly, setTmlGreenOnly] = useState(false);
  const [tmlCr65Only, setTmlCr65Only] = useState(false);
  const [tmlHideEr3d, setTmlHideEr3d] = useState(false);
  const [tmlLeadingEmaOnly, setTmlLeadingEmaOnly] = useState(false);
  const [tmlTheme, setTmlTheme] = useState(null);
  const [tmlOhlcMap, setTmlOhlcMap] = useState(() => new Map());
  const [tmlOhlcLoading, setTmlOhlcLoading] = useState(false);
  const pickTmlScope = (k) => {
    setTmlScope(k);
    setTmlTheme(null);
    try { localStorage.setItem("tp-tml-scope", k); } catch { /* ignore */ }
  };

  // Power filters (inside existing filter strip — zero extra rows)
  const [searchQuery, setSearchQuery] = useState("");
  const [layerFilter, setLayerFilter] = useState("");
  const [csvCopied, setCsvCopied] = useState(false);
  const csvTimerRef = useRef(null);
  useEffect(() => () => {
    if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
  }, []);

  // Reactive Watchlist toggle (shared with ChartPanelInline & FocusCockpitDrawer)
  const [wlStore, setWlStore] = useLocalStorageList("themepulse-watchlist");
  const toggleWatchlist = useCallback((t) => {
    const sym = normTicker(t);
    if (!sym) return;
    setWlStore((prev) =>
      prev.includes(sym) ? prev.filter((x) => x !== sym) : [...prev, sym]
    );
  }, [setWlStore]);

  const toggleNoHealth = () => {
    setNoHealth((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-no-health", next ? "1" : "0"); } catch { /* ignore */ }
      try { window.dispatchEvent(new CustomEvent("tp-no-health", { detail: next })); } catch { /* ignore */ }
      return next;
    });
  };
  useEffect(() => {
    const onSync = (e) => setNoHealth(Boolean(e?.detail));
    window.addEventListener("tp-no-health", onSync);
    return () => window.removeEventListener("tp-no-health", onSync);
  }, []);

  const toggleHideFlagged = () => {
    setHideFlagged((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-scan-hide-flagged", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const pick = (k) => {
    const grp = SCAN_TO_GROUP[k];
    if (grp) lastByGroupRef.current[grp] = k;
    setScan(k);
    setSort(defaultSortFor(k));
    try { localStorage.setItem("tp-scan-tab", k); } catch { /* ignore */ }
  };

  const pickGroup = (groupId) => {
    const grp = SCAN_GROUPS.find((g) => g.id === groupId);
    if (!grp) return;
    const target = lastByGroupRef.current[groupId] || grp.scans[0];
    pick(ACTIVE_GROUP_SCANS.has(target) ? target : grp.scans[0]);
  };

  const profiles = useRvolProfiles();
  const flags = useFlags();
  const flaggedSet = useMemo(() => {
    const set = new Set();
    for (const [t, v] of Object.entries(flags || {})) {
      if (v?.c) {
        const sym = normTicker(t);
        if (sym) set.add(sym);
      }
    }
    return set;
  }, [flags]);

  const passesFilters = useCallback((s) => {
    if (!s?.ticker) return false;
    if (hideFlagged && flaggedSet.has(normTicker(s.ticker))) return false;
    const L = tickerLayer?.[s.ticker];
    if (noHealth && isHealthcareItem({
      theme: L?.theme,
      themeId: L?.themeId,
      layer: L?.name,
      sector: s.sector,
      industry: s.industry,
    })) return false;
    if (minAdr != null) {
      const adr = s.adr20 ?? s.adr_pct ?? -1;
      if (adr < minAdr) return false;
    }
    return true;
  }, [tickerLayer, noHealth, minAdr, hideFlagged, flaggedSet]);

  // User universe (Portfolio + Watchlist + Flagged)
  const { userTickers, pfSet, wlSet } = useMemo(() => {
    const pf = new Set();
    const wl = new Set();
    const seen = new Set();
    const out = [];
    const push = (t, bucket) => {
      const sym = normTicker(t);
      if (!sym) return;
      if (bucket) bucket.add(sym);
      if (!seen.has(sym)) {
        seen.add(sym);
        out.push(sym);
      }
    };
    (portfolio || []).forEach((t) => push(t, pf));
    (watchlist || []).forEach((t) => push(t, wl));
    (wlStore || []).forEach((t) => push(t, wl));
    Object.entries(flags || {})
      .filter(([, v]) => v?.c)
      .map(([t]) => normTicker(t))
      .filter(Boolean)
      .sort()
      .forEach((t) => push(t, null));
    return { userTickers: out, pfSet: pf, wlSet: wl };
  }, [portfolio, watchlist, wlStore, flags]);

  // Available Themes & Layers for the compact filter dropdown
  const { themeOptions, layerOptions } = useMemo(() => {
    const themes = new Set();
    const layers = new Set();
    Object.values(tickerLayer || {}).forEach((L) => {
      if (L?.theme) themes.add(L.theme);
      if (L?.name) layers.add(L.name);
    });
    return {
      themeOptions: [...themes].sort((a, b) => String(a).localeCompare(String(b))),
      layerOptions: [...layers].sort((a, b) => String(a).localeCompare(String(b))),
    };
  }, [tickerLayer]);

  const normQuery = searchQuery.trim().toLowerCase();
  const matchesSearchAndLayer = useCallback((t, rowLayer = "") => {
    if (hideFlagged && flaggedSet.has(normTicker(t))) return false;
    const L = tickerLayer?.[t];
    const s = stockMap?.[t];
    if (layerFilter) {
      if (layerFilter.startsWith("theme:")) {
        if ((L?.theme || "") !== layerFilter.slice(6)) return false;
      } else if (layerFilter.startsWith("layer:")) {
        const effLayer = L?.name || s?.industry || rowLayer || "";
        if (effLayer !== layerFilter.slice(6)) return false;
      }
    }
    if (normQuery) {
      const hay = `${t} ${s?.company || ""} ${L?.theme || ""} ${L?.name || ""} ${rowLayer || ""}`.toLowerCase();
      if (!hay.includes(normQuery)) return false;
    }
    return true;
  }, [tickerLayer, stockMap, layerFilter, normQuery, hideFlagged, flaggedSet]);

  const spyChg = indexQuotes?.SPY?.change ?? stockMap?.SPY?.change_pct ?? null;
  const qqqChg = indexQuotes?.QQQ?.change ?? stockMap?.QQQ?.change_pct ?? null;
  const spyOff = stockMap?.SPY?.off_52w_high ?? null;
  const qqqOff = stockMap?.QQQ?.off_52w_high ?? null;
  const redTape = (spyChg != null && spyChg < 0) || (qqqChg != null && qqqChg < 0);

  // Top liquid Elite RS leaders (RS >= 90, avg $vol >= $20M, passes No Health & ADR filters)
  const elitePivotCandidates = useMemo(() => {
    const arr = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s)) return;
      const rs = s.rs_rank ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      if (rs < 90 || adv < 20e6) return;
      const rvol = s.rel_volume > 0 ? s.rel_volume : null;
      const thr = stockThrust(s.change_pct, rvol, s.adr20 ?? s.adr_pct);
      arr.push({ t: s.ticker, thr, rs });
    });
    arr.sort((a, b) => (b.thr ?? -999) - (a.thr ?? -999) || b.rs - a.rs || a.t.localeCompare(b.t));
    return arr.slice(0, PIVOT30_MAX).map((x) => x.t);
  }, [stockMap, passesFilters]);

  // Top ADR 5%+ Liquid screen hits (Mkt cap > $100M, ADR > 5%, 10D vol > 500K, > 200d SMA, 1W $vol > $300M)
  const adr5LiqPivotCandidates = useMemo(() => {
    const arr = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s)) return;
      if (!evalScanHits(s, null, null)?.adr5liq) return;
      const rs = s.rs_rank ?? 0;
      const rvol = s.rel_volume > 0 ? s.rel_volume : null;
      const thr = stockThrust(s.change_pct, rvol, s.adr20 ?? s.adr_pct);
      arr.push({ t: s.ticker, thr, rs });
    });
    arr.sort((a, b) => (b.thr ?? -999) - (a.thr ?? -999) || b.rs - a.rs || a.t.localeCompare(b.t));
    return arr.slice(0, PIVOT30_MAX).map((x) => x.t);
  }, [stockMap, passesFilters]);

  // Top 72 highest daily $ volume stocks (mega-cap & institutional liquid bounce/reclaim plays like NVDA, TSLA, META)
  const topDvPivotCandidates = useMemo(() => {
    const arr = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s)) return;
      const adv = s.avg_dollar_vol_raw ?? 0;
      if (adv < 100e6) return;
      arr.push({ t: s.ticker, adv });
    });
    arr.sort((a, b) => b.adv - a.adv || a.t.localeCompare(b.t));
    return arr.slice(0, PIVOT30_MAX).map((x) => x.t);
  }, [stockMap, passesFilters]);

  // Capped 72-ticker candidate list for chunked 30m Pivot batch scan
  const pivotCandidates = useMemo(() => {
    if (pivotUniverse === "user") return userTickers.slice(0, PIVOT30_MAX);
    if (pivotUniverse === "elite") return elitePivotCandidates.slice(0, PIVOT30_MAX);
    if (pivotUniverse === "adr5liq") return adr5LiqPivotCandidates.slice(0, PIVOT30_MAX);
    if (pivotUniverse === "topdv") return topDvPivotCandidates.slice(0, PIVOT30_MAX);
    const seen = new Set();
    const out = [];
    for (const t of userTickers) {
      if (out.length >= PIVOT30_MAX) break;
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    for (const t of elitePivotCandidates) {
      if (out.length >= PIVOT30_MAX) break;
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }, [pivotUniverse, userTickers, elitePivotCandidates, adr5LiqPivotCandidates, topDvPivotCandidates]);

  const pivotCandidatesKey = pivotCandidates.join(",");

  // Fetch 30m OHLC bars in chunked 24-ticker batches (concurrency 2) while 30m Pivot tab is active
  useEffect(() => {
    if (scan !== PIVOT30_SCAN) return undefined;
    if (!pivotCandidatesKey) {
      setPivotBars({});
      setPivotErr(null);
      setPivotLoading(false);
      return undefined;
    }
    const ac = new AbortController();
    const tickers = pivotCandidatesKey.split(",").filter(Boolean);
    const chunks = [];
    for (let i = 0; i < tickers.length; i += PIVOT30_BATCH_SIZE) {
      chunks.push(tickers.slice(i, i + PIVOT30_BATCH_SIZE));
    }

    setPivotLoading(true);
    setPivotErr(null);

    let alive = true;
    const merged = {};
    let okBatches = 0;
    let lastErr = null;
    let nextIdx = 0;

    const runWorker = async () => {
      while (alive && !ac.signal.aborted && nextIdx < chunks.length) {
        const chunk = chunks[nextIdx++];
        try {
          const r = await authFetch(
            `/api/ohlc?tickers=${encodeURIComponent(chunk.join(","))}&interval=30m`,
            { cache: "no-store", signal: ac.signal },
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const d = await r.json();
          if (ac.signal.aborted || !alive) return;
          if (!d?.ok || !d?.items) {
            lastErr = d?.error || "30m data unavailable";
            continue;
          }
          Object.assign(merged, d.items);
          okBatches += 1;
        } catch (err) {
          if (ac.signal.aborted || !alive) return;
          lastErr = err?.message || "Failed to load 30m bars";
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(PIVOT30_CONCURRENCY, chunks.length) },
      () => runWorker(),
    );

    Promise.all(workers).then(() => {
      if (ac.signal.aborted || !alive) return;
      if (okBatches > 0) {
        setPivotBars(merged);
        setPivotUpdatedAt(new Date());
        if (lastErr) setPivotErr(`Partial 30m load: ${lastErr}`);
      } else {
        setPivotErr(lastErr || "30m data unavailable");
      }
      setPivotLoading(false);
    });

    return () => {
      alive = false;
      ac.abort();
    };
  }, [scan, pivotCandidatesKey, pivotNonce]);

  // Auto-refresh every 2 minutes while 30m Pivot tab is active
  useEffect(() => {
    if (scan !== PIVOT30_SCAN) return undefined;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setPivotNonce((n) => n + 1);
    }, PIVOT30_REFRESH_MS);
    return () => clearInterval(id);
  }, [scan]);

  // VCS 80+ candidate universes (capped at 72, excluding buyout pins, respecting No Health & ADR filters)
  const vcsTmlCandidates = useMemo(() => {
    const arr = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s) || pinReason(s)) return;
      const mcap = s.market_cap_raw ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      const rs = s.rs_rank ?? 0;
      if (mcap < 10e9 || adv < 100e6 || rs < 88) return;
      arr.push({ t: s.ticker, rs, adv });
    });
    arr.sort((a, b) => b.rs - a.rs || b.adv - a.adv || a.t.localeCompare(b.t));
    return arr.slice(0, VCS_MAX).map((x) => x.t);
  }, [stockMap, passesFilters]);

  const vcsEliteCandidates = useMemo(() => {
    const arr = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s) || pinReason(s)) return;
      const rs = s.rs_rank ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      if (rs < 90 || adv < 20e6) return;
      arr.push({ t: s.ticker, rs, adv });
    });
    arr.sort((a, b) => b.rs - a.rs || b.adv - a.adv || a.t.localeCompare(b.t));
    return arr.slice(0, VCS_MAX).map((x) => x.t);
  }, [stockMap, passesFilters]);

  const vcsUserCandidates = useMemo(() => {
    const out = [];
    for (const t of userTickers) {
      if (out.length >= VCS_MAX) break;
      if (hideFlagged && flaggedSet.has(normTicker(t))) continue;
      const s = stockMap?.[t];
      if (s && (!passesFilters(s) || pinReason(s))) continue;
      out.push(t);
    }
    return out;
  }, [userTickers, stockMap, passesFilters, hideFlagged, flaggedSet]);

  const vcsCandidates = useMemo(() => {
    if (vcsUniverse === "user") return vcsUserCandidates.slice(0, VCS_MAX);
    if (vcsUniverse === "tml") return vcsTmlCandidates.slice(0, VCS_MAX);
    if (vcsUniverse === "elite") return vcsEliteCandidates.slice(0, VCS_MAX);
    const seen = new Set();
    const out = [];
    for (const t of vcsUserCandidates) {
      if (out.length >= VCS_MAX) break;
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    for (const t of vcsEliteCandidates) {
      if (out.length >= VCS_MAX) break;
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }, [vcsUniverse, vcsUserCandidates, vcsTmlCandidates, vcsEliteCandidates]);

  const vcsCandidatesKey = vcsCandidates.join(",");

  // Fetch daily OHLC bars in chunked 24-ticker batches (concurrency 2) while VCS 80+ tab is active
  useEffect(() => {
    if (scan !== VCS_SCAN) return undefined;
    if (!vcsCandidatesKey) {
      setVcsBars({});
      setVcsErr(null);
      setVcsLoading(false);
      return undefined;
    }
    const ac = new AbortController();
    const tickers = vcsCandidatesKey.split(",").filter(Boolean);
    const chunks = [];
    for (let i = 0; i < tickers.length; i += VCS_BATCH_SIZE) {
      chunks.push(tickers.slice(i, i + VCS_BATCH_SIZE));
    }

    setVcsLoading(true);
    setVcsErr(null);

    let alive = true;
    let okBatches = 0;
    let lastErr = null;
    let nextIdx = 0;

    const runWorker = async () => {
      while (alive && !ac.signal.aborted && nextIdx < chunks.length) {
        const chunk = chunks[nextIdx++];
        try {
          const r = await authFetch(
            `/api/ohlc?tickers=${encodeURIComponent(chunk.join(","))}&interval=1d`,
            { cache: "no-store", signal: ac.signal },
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const d = await r.json();
          if (ac.signal.aborted || !alive) return;
          if (!d?.ok || !d?.items) {
            lastErr = d?.error || "Daily OHLC data unavailable";
            continue;
          }
          okBatches += 1;
          setVcsBars((prev) => ({ ...prev, ...d.items }));
        } catch (err) {
          if (ac.signal.aborted || !alive) return;
          lastErr = err?.message || "Failed to load daily bars";
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(VCS_CONCURRENCY, chunks.length) },
      () => runWorker(),
    );

    Promise.all(workers).then(() => {
      if (ac.signal.aborted || !alive) return;
      if (okBatches > 0) {
        setVcsUpdatedAt(new Date());
        if (lastErr) setVcsErr(`Partial daily load: ${lastErr}`);
      } else {
        setVcsErr(lastErr || "Daily OHLC data unavailable");
      }
      setVcsLoading(false);
    });

    return () => {
      alive = false;
      ac.abort();
    };
  }, [scan, vcsCandidatesKey, vcsNonce]);

  // Pass 1 on pipeline data (cheap) to know which names to quote live
  const pre = useMemo(() => {
    const m = {};
    Object.values(stockMap || {}).forEach((s) => {
      if (s?.ticker) {
        const h = evalScanHits(s, null, null);
        if (h) m[s.ticker] = h;
      }
    });
    return m;
  }, [stockMap]);

  // Candidate net for live EP/BGU & PEG/DE quote polling
  const epCandidates = useMemo(
    () =>
      collectEpLiveCandidates({
        stockMap,
        pegSetups: pipeline?.peg_setups,
        epSignals: pipeline?.ep_signals,
        historicalEarningsMovers: pipeline?.historical_earnings_movers,
        passesFilters,
      }),
    [stockMap, pipeline?.peg_setups, pipeline?.ep_signals, pipeline?.historical_earnings_movers, passesFilters]
  );

  // Quote all hits for active scan + widened live candidate nets for all 5 Elite RS scans
  // (plus antic/hot) so names crossing 50d/8w/20EMA or rallying into 52wH bands enter live every 60s.
  const inst13f = useMemo(
    () => build13fRows(Object.values(stockMap || {}), {
      direction: instDir,
      leadersOnly: instLeadersOnly,
      predicate: passesFilters,
    }),
    [stockMap, instDir, instLeadersOnly, passesFilters]
  );

  // Cross-sectional O'Neil universe index (EPS Rank, 5Y Stability Rank, Leading Industries)
  const oneilIndex = useMemo(
    () => buildOneilUniverseIndex(Object.values(stockMap || {})),
    [stockMap]
  );

  // Pre-pass across all 6 O'Neil screens (powers live pill counts & live-quote candidate net)
  const oneilPre = useMemo(() => {
    const stocks = Object.values(stockMap || {});
    const common = { index: oneilIndex, predicate: passesFilters };
    const canslim = buildCanslimRows(stocks, {
      ...common,
      hideDecel: oneilOpts.hideDecel,
      requireAccel: oneilOpts.requireAccel,
      requireRoe17: oneilOpts.requireRoe17,
    });
    const ipo = buildNewIpoRows(stocks, common);
    const supply = buildSupplyDemandRows(stocks, {
      ...common,
      excludeOverowned: oneilOpts.excludeOverowned,
    });
    const groups = buildGroupLeadersRows(stocks, common);
    const bases = buildBaseQualityRows(stocks, {
      ...common,
      baseOnBaseOnly: oneilOpts.baseOnBaseOnly,
    });
    const volrise = buildVolRiseRows(stocks, {
      ...common,
      newHighOnly: oneilOpts.newHighOnly,
    });
    return {
      canslim,
      ipo,
      supply,
      groups,
      bases,
      volrise,
      counts: {
        canslim: canslim.rows.length,
        ipo: ipo.rows.length,
        supply: supply.rows.length,
        groups: groups.rows.length,
        bases: bases.rows.length,
        volrise: volrise.rows.length,
      },
    };
  }, [stockMap, oneilIndex, passesFilters, oneilOpts]);

  const confluencePre = useMemo(
    () =>
      buildConfluenceScan({
        stockMap,
        layers,
        tickerLayer,
        tiers,
        profiles,
        themes: pipeline?.themes || [],
        opts: confluenceOpts,
      }),
    [stockMap, layers, tickerLayer, tiers, profiles, pipeline?.themes, confluenceOpts]
  );

  const atrPre = useMemo(
    () =>
      buildAtrAlphaUniverse({
        stockMap,
        layers,
        tickerLayer,
        lookback: atrLb,
      }),
    [stockMap, layers, tickerLayer, atrLb]
  );

  const adxPre = useMemo(
    () =>
      buildAdxcellenceUniverse({
        stockMap,
        layers,
        tickerLayer,
        ohlcMap: adxOhlcMap,
      }),
    [stockMap, layers, tickerLayer, adxOhlcMap]
  );

  const adxHydrateKey = useMemo(() => (adxPre.hydrateTickers || []).join(","), [adxPre.hydrateTickers]);

  // Stream exact daily OHLC bars for ADXcellence candidates ONLY when the tab is active
  // (cached via ohlcStore LRU — zero overhead on other Scanner tabs).
  useEffect(() => {
    if (scan !== ADX_SCAN || !adxHydrateKey) return undefined;
    const list = adxHydrateKey.split(",").filter(Boolean);
    if (!list.length) return undefined;
    let alive = true;
    const ctrl = new AbortController();
    const cachedSeed = new Map();
    for (const tk of list) {
      const hit = ohlcStore.getCached(tk, "1d");
      if (Array.isArray(hit) && hit.length) cachedSeed.set(tk, hit);
    }
    if (cachedSeed.size) {
      setAdxOhlcMap((prev) => {
        const next = new Map(prev);
        for (const [k, v] of cachedSeed.entries()) next.set(k, v);
        return next;
      });
    }
    setAdxHydrating(true);
    ohlcStore
      .fetchBatch(list, "1d", {
        chunkSize: 24,
        concurrency: 2,
        signal: ctrl.signal,
        onChunk: (patch) => {
          if (!alive || !patch) return;
          const entries = patch instanceof Map ? [...patch.entries()] : Object.entries(patch);
          if (!entries.length) return;
          setAdxOhlcMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of entries) {
              if (Array.isArray(v) && v.length) next.set(k, v);
            }
            return next;
          });
        },
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setAdxHydrating(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [scan, adxHydrateKey]);

  // Pre-pass candidate net for TML live quote polling (all Institutional TML + High-Beta Leaders)
  const tmlLiveCandidates = useMemo(() => {
    const out = [];
    for (const s of Object.values(stockMap || {})) {
      if (!s || !isOperatingEquity(s) || !passesFilters(s) || pinReason(s)) continue;
      const mcap = s.market_cap_raw ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      const rs = s.rs_rank ?? 0;
      const off = s.off_52w_high ?? s.pct_from_high ?? -99;
      const s50 = s.sma50_pct ?? (s.above_50ma ? 1 : -99);
      const isInst = mcap >= 10e9 && adv >= 100e6 && rs >= 90 && s50 >= -2 && off >= -18;
      const isMid = mcap >= 1e9 && mcap < 10e9 && adv >= 25e6 && rs >= 95 && s50 >= -2 && off >= -15;
      if (isInst || isMid) out.push(s.ticker);
    }
    return out;
  }, [stockMap, passesFilters]);

  const tmlHydrateKey = useMemo(
    () => (tmlLiveCandidates.length ? ["QQQ", ...tmlLiveCandidates.slice(0, 72)].join(",") : ""),
    [tmlLiveCandidates]
  );

  // Stream daily OHLC bars for TML leaders + QQQ when TML or Top Setups tab is active
  // (powers exact Kaufman Trend Efficiency, 24-state EMA stack & EMA Breadth vs QQQ chart).
  useEffect(() => {
    if ((scan !== TML_SCAN && scan !== TOP_SETUPS_SCAN) || !tmlHydrateKey) return undefined;
    const list = tmlHydrateKey.split(",").filter(Boolean);
    if (!list.length) return undefined;
    let alive = true;
    const ctrl = new AbortController();
    const cachedSeed = new Map();
    for (const tk of list) {
      const hit = ohlcStore.getCached(tk, "1d");
      if (Array.isArray(hit) && hit.length) cachedSeed.set(tk, hit);
    }
    if (cachedSeed.size) {
      setTmlOhlcMap((prev) => {
        const next = new Map(prev);
        for (const [k, v] of cachedSeed.entries()) next.set(k, v);
        return next;
      });
    }
    setTmlOhlcLoading(true);
    ohlcStore
      .fetchBatch(list, "1d", {
        chunkSize: 24,
        concurrency: 2,
        signal: ctrl.signal,
        onChunk: (patch) => {
          if (!alive || !patch) return;
          const entries = patch instanceof Map ? [...patch.entries()] : Object.entries(patch);
          if (!entries.length) return;
          setTmlOhlcMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of entries) {
              if (Array.isArray(v) && v.length) next.set(k, v);
            }
            return next;
          });
        },
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setTmlOhlcLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [scan, tmlHydrateKey]);

  const live = useMemo(() => {
    if (scan === TML_SCAN || scan === TOP_SETUPS_SCAN) return tmlLiveCandidates;
    if (scan === PIVOT30_SCAN) return pivotCandidates;
    if (scan === VCS_SCAN) return vcsCandidates;
    if (scan === EP_SCAN) return epCandidates;
    if (scan === INST13F_SCAN) return inst13f.rows.slice(0, 80).map((r) => r.ticker);
    if (scan === ONEIL_SCAN) return (oneilPre[oneilMode]?.rows || []).slice(0, 80).map((r) => r.t);
    if (scan === CONFLUENCE_SCAN) return confluencePre.rows.slice(0, 80).map((r) => r.t);
    if (scan === ATR_SCAN) return (atrPre[atrMode] || atrPre.bluedot || []).slice(0, 80).map((r) => r.t);
    if (scan === ADX_SCAN) return (adxPre[adxMode] || adxPre.all || []).slice(0, 80).map((r) => r.t);
    const set = new Set();
    for (const [t, h] of Object.entries(pre)) {
      if (h[scan]) { set.add(t); continue; }
      const s = stockMap?.[t];
      if (!s) continue;
      const adv = s.avg_dollar_vol_raw ?? 0;
      const rs = s.rs_rank ?? 0;
      const s50 = s.sma50_pct ?? -99;
      const off = s.off_52w_high ?? s.pct_from_high ?? -99;
      if (scan === "rs95" && rs >= 95 && adv >= 20e6 && s50 >= -5) set.add(t);
      else if (scan === "bluedot" && rs >= 90 && adv >= 20e6 && (s.rs_line_new_high || (s.rsl_hi_ago != null && s.rsl_hi_ago <= 5) || rsLeads(s)) && s50 >= -5 && off >= -22) set.add(t);
      else if (scan === "resil" && rs >= 90 && adv >= 20e6 && s.ma8w_rising && off >= -16 && (s.pct_from_8w ?? -99) >= -5) set.add(t);
      else if (scan === "rsvol" && rs >= 90 && adv >= 20e6 && s50 >= -4 && off >= -18) set.add(t);
      else if (scan === "grnred" && rs >= 85 && adv >= 20e6 && s50 >= -4 && off >= -20) set.add(t);
      else if (scan === "antic" && (s.ti65 ?? 0) >= 1.05) set.add(t);
      else if (scan === "hot" && (s.return_1m ?? 0) > 30) set.add(t);
      else if (
        scan === "adr5liq" &&
        (s.market_cap_raw ?? 0) > 100e6 &&
        (s.adr20 ?? s.adr_pct ?? 0) > 5 &&
        (s.avg_vol_10d ?? s.avg_volume_raw ?? 0) > 500e3 &&
        (s.sma200_pct ?? -99) >= -4
      ) set.add(t);
    }
    return [...set];
  }, [pre, scan, stockMap, tmlLiveCandidates, pivotCandidates, vcsCandidates, epCandidates, inst13f.rows, oneilPre, oneilMode, confluencePre.rows, atrPre, atrMode, adxPre, adxMode]);

  const { quotes, at } = useScanQuotes(live, true);

  const counts = useMemo(() => {
    const n = {};
    ALL_SCANS.forEach(([k]) => { n[k] = 0; });
    Object.entries(pre).forEach(([t, h]) => {
      const s = stockMap?.[t];
      if (!passesFilters(s)) return;
      const q = quotes.get(t);
      const zvr = q ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null)) : null;
      const hh = q ? (evalScanHits(s, q, zvr) || h) : h;
      ALL_SCANS.forEach(([k]) => { if (hh[k]) n[k]++; });
    });
    return n;
  }, [pre, quotes, stockMap, profiles, passesFilters]);

  const rawRows = useMemo(() => {
    if (scan === TOP_SETUPS_SCAN || scan === TML_SCAN || scan === PIVOT30_SCAN || scan === VCS_SCAN || scan === EP_SCAN || scan === INST13F_SCAN || scan === ONEIL_SCAN || scan === CONFLUENCE_SCAN || scan === ATR_SCAN || scan === ADX_SCAN) return [];
    const out = [];
    Object.values(stockMap || {}).forEach((s) => {
      if (!passesFilters(s)) return;
      const q = quotes.get(s.ticker);
      const zvr = zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null);
      const h = evalScanHits(s, q, zvr);
      if (!h?.[scan]) return;
      const L = tickerLayer?.[s.ticker];
      const px = q?.rthPrice ?? q?.price ?? s.close;
      const chg = q?.change ?? s.change_pct ?? null;
      const fromOpen = q?.open && px ? ((px / q.open) - 1) * 100 : null;
      const cr = closingRange(q, s);
      const thrust = stockThrust(chg, zvr, s.adr20 ?? s.adr_pct);
      const hi52 = Math.max(s.hi52_lvl || 0, q?.yearHigh || 0) || null;
      const off = hi52 && px ? ((px / hi52) - 1) * 100 : (s.off_52w_high ?? s.pct_from_high);
      const liveVol = q?.volume > 0 ? q.volume : null;
      const avgDv = s.avg_dollar_vol_raw || (s.avg_volume_raw && px ? s.avg_volume_raw * px : null);
      const dv = liveVol && px ? liveVol * px : avgDv;
      const ma8wLvl = s.ma8w_lvl ?? (s.close > 0 && s.pct_from_8w != null ? s.close / (1 + s.pct_from_8w / 100) : null);
      const p8w = ma8wLvl && px ? ((px / ma8wLvl) - 1) * 100 : (s.pct_from_8w ?? null);
      const adrVal = s.adr20 ?? s.adr_pct;
      const rsImp = computeIntradayRsImpulse(chg, spyChg, adrVal);
      const rowLayer = L?.name || s.industry || "";
      if (!matchesSearchAndLayer(s.ticker, rowLayer)) return;
      const gradeEval = evalSetupGrade({
        s,
        q,
        layer: L,
        tiers: effectiveTiers,
        profiles,
        stockMap,
        tickerLayer,
        rsLayers: layers,
      });
      const exec = evaluateExecutionFlags(
        { chg, zvr, cr, fromOpen, open: q?.open, price: px, prevClose: q?.previousClose ?? s.close },
        s
      );
      out.push({
        t: s.ticker,
        company: s.company || "",
        tag: typeof h[scan] === "string" ? h[scan] : null,
        px,
        dv,
        avgDv,
        er: s.earnings_days ?? null,
        erTip: s.earnings_display || "",
        chg,
        zvr,
        cr,
        fromOpen,
        exec,
        execRank: exec.sortRank,
        thrust,
        gradeEval,
        gradeScore: gradeEval?.score ?? null,
        vsSpySpread: rsImp.spreadPct,
        vsSpyImpulse: rsImp.impulseAdr,
        r1w: s.return_1w,
        r1m: s.return_1m,
        r3m: s.return_3m,
        r6m: s.return_6m,
        adr: adrVal,
        adr5: s.adr5,
        off,
        rs: s.rs_rank,
        eps: s.eps_rating ?? null,
        epsTip: s.eps_tip,
        epsAcc: s.eps_accel,
        burst: s.burst20_pct,
        ago: s.burst20_ago,
        pb: s.burst20_pullback,
        ti65: s.ti65,
        rsl: rsLeads(s),
        rslAgo: s.rsl_hi_ago ?? null,
        p8w,
        pp30: s.pp_count_30d ?? null,
        udv: s.udv20 ?? null,
        dnaScore: h.mydnaScore ?? null,
        dnaTier: h.mydnaTier ?? null,
        dnaTags: h.mydnaTags ?? [],
        dnaTagCount: Array.isArray(h.mydnaTags) ? h.mydnaTags.length : 0,
        dnaTip: h.mydnaTip ?? "",
        pfStatus: h.pfStatus ?? null,
        pfStatusLabel: h.pfStatusLabel ?? "",
        pfFlags: h.pfFlags ?? [],
        pfIsMidCap: Boolean(h.pfIsMidCap),
        pfSizeBadge: h.pfSizeBadge ?? "",
        pfPivotPx: h.pfPivotPx ?? null,
        pfGapPct: h.pfGapPct ?? null,
        pfTip: h.pfTip ?? "",
        layer: rowLayer,
        layerSt: L?.st,
      });
    });
    const { k, d } = sort;
    out.sort((x, y) => {
      const a = x[k], b = y[k];
      if (a == null && b == null) return x.t.localeCompare(y.t);
      if (a == null) return 1;
      if (b == null) return -1;
      return (a - b) * d || x.t.localeCompare(y.t);
    });
    return out;
  }, [stockMap, quotes, profiles, scan, sort, tickerLayer, effectiveTiers, layers, passesFilters, spyChg, matchesSearchAndLayer]);

  const confirmedCount = useMemo(
    () => rawRows.filter((r) => r.exec?.isCleanConfirmed).length,
    [rawRows]
  );

  const rows = useMemo(
    () => (confirmedOnly ? rawRows.filter((r) => r.exec?.isCleanConfirmed) : rawRows),
    [rawRows, confirmedOnly]
  );

  // Evaluated 30m Pivot rows
  const pivotAllRows = useMemo(() => {
    if (scan !== PIVOT30_SCAN) return [];
    const out = pivotCandidates.map((t) => {
      const s = stockMap?.[t] || null;
      const L = tickerLayer?.[t];
      const q = quotes.get(t);
      const bars = pivotBars?.[t];
      const px = q?.rthPrice ?? q?.price ?? s?.close ?? null;
      const chg = q?.change ?? s?.change_pct ?? null;
      const zvr = s
        ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null))
        : null;
      const adrVal = s?.adr20 ?? s?.adr_pct;
      const thrust = stockThrust(chg, zvr, adrVal);
      const rsImp = computeIntradayRsImpulse(chg, spyChg, adrVal);
      const liveVol = q?.volume > 0 ? q.volume : null;
      const avgDv = s?.avg_dollar_vol_raw || (s?.avg_volume_raw && px ? s.avg_volume_raw * px : null);
      const dv = liveVol && px ? liveVol * px : avgDv;

      const analysis = Array.isArray(bars) && bars.length
        ? analyze30mPivot(bars, { livePrice: px, adr20: s?.adr20 ?? s?.adr_pct })
        : null;
      const scored = analysis?.ok
        ? score30mSetup(analysis, s || { ticker: t })
        : { score: -1, badge: "NO DATA", tone: "muted", actionable: false };
      const pv = analysis?.pivot || null;
      const or = analysis?.openingRange || null;
      const orInfo = orMeta(or, A);
      const fp = analysis?.floorPivots || null;

      const tipParts = [];
      if (analysis?.summary) tipParts.push(analysis.summary);
      if (analysis?.sessionVwap != null) {
        const vwapTag =
          analysis.aboveVwap === true
            ? "Above"
            : analysis.aboveVwap === false
              ? "Below"
              : "";
        tipParts.push(
          `VWAP ${fmtPx(analysis.sessionVwap)}${vwapTag ? ` (${vwapTag})` : ""}`,
        );
      }
      if (pv?.pullbackVolDry === true) tipParts.push("VolDry: Yes");
      else if (pv?.pullbackVolDry === false) tipParts.push("VolDry: No");
      if (pv?.triggerRvol != null) tipParts.push(`Trig RVol ${pv.triggerRvol.toFixed(1)}×`);
      const setupTip = tipParts.join(" · ");

      return {
        t,
        srcTag: pfSet.has(t) ? "P" : wlSet.has(t) ? "W" : null,
        score: scored?.score ?? -1,
        actionable: Boolean(scored?.actionable),
        badge: scored?.badge || pv?.shortLabel || "WATCH",
        tone: scored?.tone || pv?.tone || "muted",
        state: pv?.state || null,
        redCount: pv?.redCount ?? 0,
        entry: pv?.entry ?? null,
        stop: pv?.stop ?? null,
        riskPct: pv?.riskPct ?? null,
        target2R: pv?.target2R ?? null,
        rMultipleNow: pv?.rMultipleNow ?? null,
        distToEntryPct: pv?.distToEntryPct ?? null,
        orInfo,
        orRank: orInfo?.rank ?? null,
        orh: or?.orh ?? null,
        orl: or?.orl ?? null,
        fp,
        summary: analysis?.summary || "",
        setupTip,
        px: px ?? analysis?.lastPrice ?? null,
        chg,
        vsSpySpread: rsImp.spreadPct,
        vsSpyImpulse: rsImp.impulseAdr,
        zvr,
        thrust,
        rs: s?.rs_rank ?? null,
        dv,
        avgDv,
        er: s?.earnings_days ?? null,
        erTip: s?.earnings_display || "",
        rsl: s ? rsLeads(s) : null,
        layer: L?.name || s?.industry || "",
        layerSt: L?.st,
      };
    });

    const { k, d } = sort;
    out.sort((x, y) => {
      const a = x[k], b = y[k];
      if (a == null && b == null) return (y.score - x.score) || x.t.localeCompare(y.t);
      if (a == null) return 1;
      if (b == null) return -1;
      if (typeof a === "string" || typeof b === "string") {
        const cmp = String(a).localeCompare(String(b)) * d;
        return cmp || (y.score - x.score) || x.t.localeCompare(y.t);
      }
      return (a - b) * d || (y.score - x.score) || ((y.thrust ?? -999) - (x.thrust ?? -999)) || x.t.localeCompare(y.t);
    });
    return out;
  }, [scan, pivotCandidates, stockMap, tickerLayer, quotes, pivotBars, profiles, A, pfSet, wlSet, sort, spyChg]);

  const pivotActionableRows = useMemo(
    () => pivotAllRows.filter((r) => r.actionable),
    [pivotAllRows]
  );

  const pivotShowingFallback =
    scan === PIVOT30_SCAN &&
    actionableOnly &&
    pivotActionableRows.length === 0 &&
    pivotAllRows.length > 0;

  const pivotDisplayRows = useMemo(() => {
    if (scan !== PIVOT30_SCAN) return [];
    const base = actionableOnly && pivotActionableRows.length > 0 ? pivotActionableRows : pivotAllRows;
    if (!normQuery && !layerFilter) return base;
    return base.filter((r) => matchesSearchAndLayer(r.t, r.layer));
  }, [scan, actionableOnly, pivotActionableRows, pivotAllRows, normQuery, layerFilter, matchesSearchAndLayer]);

  // Evaluated EP / BGU (Day-0 Live + Days 1-30 PEG / DE Flags)
  const { epLiveRows, epPegRows, epDeCount } = useMemo(() => {
    const mergedQuotes = new Map(quoteStore.getMap(Object.keys(stockMap || {})));
    if (quotes instanceof Map) {
      for (const [k, v] of quotes.entries()) mergedQuotes.set(k, v);
    }
    const zvrOf = (s, q) => zvrFor(s, q, profiles);
    const enrich = (arr) =>
      arr.map((r) => {
        const s = stockMap?.[r.t];
        const L = tickerLayer?.[r.t];
        return {
          ...r,
          rsl: s ? rsLeads(s) : null,
          layer: L?.name || s?.industry || "",
          layerSt: L?.st,
        };
      });

    const liveArr = enrich(
      evaluateDay0EpBgu({
        stockMap,
        quotes: mergedQuotes,
        epSignals: pipeline?.ep_signals,
        historicalEarningsMovers: pipeline?.historical_earnings_movers,
        zvrOf,
        passesFilters,
      })
    );
    const pegArr = enrich(
      evaluatePegDeFlags({
        stockMap,
        quotes: mergedQuotes,
        pegSetups: pipeline?.peg_setups,
        epSignals: pipeline?.ep_signals,
        historicalEarningsMovers: pipeline?.historical_earnings_movers,
        zvrOf,
        passesFilters,
      })
    );

    const sortRows = (arr) => {
      const { k, d } = sort;
      return [...arr].sort((x, y) => {
        const a = x[k];
        const b = y[k];
        if (a == null && b == null) return (y.score - x.score) || x.t.localeCompare(y.t);
        if (a == null) return 1;
        if (b == null) return -1;
        if (typeof a === "string" || typeof b === "string") {
          const cmp = String(a).localeCompare(String(b)) * d;
          return cmp || (y.score - x.score) || x.t.localeCompare(y.t);
        }
        return (a - b) * d || (y.score - x.score) || x.t.localeCompare(y.t);
      });
    };

    return {
      epLiveRows: scan === EP_SCAN ? sortRows(liveArr) : liveArr,
      epPegRows: scan === EP_SCAN ? sortRows(pegArr) : pegArr,
      epDeCount: pegArr.filter((r) => r.deReady).length,
    };
  }, [
    scan,
    stockMap,
    tickerLayer,
    quotes,
    profiles,
    pipeline?.peg_setups,
    pipeline?.ep_signals,
    pipeline?.historical_earnings_movers,
    passesFilters,
    sort,
  ]);

  const epMode = epModeChoice ?? (epLiveRows.length > 0 ? "live" : "peg");
  const epDisplayRows = useMemo(() => {
    if (scan !== EP_SCAN) return [];
    const base = epMode === "live"
      ? epLiveRows
      : (epDeOnly ? epPegRows.filter((r) => r.deReady) : epPegRows);
    if (!normQuery && !layerFilter) return base;
    return base.filter((r) => matchesSearchAndLayer(r.t, r.layer));
  }, [scan, epMode, epLiveRows, epPegRows, epDeOnly, normQuery, layerFilter, matchesSearchAndLayer]);

  const instDisplayRows = useMemo(() => {
    if (scan !== INST13F_SCAN) return [];
    const out = [];
    for (const r of inst13f.rows) {
      const s = r.stock;
      const q = quotes.get(r.ticker);
      const L = tickerLayer?.[r.ticker];
      const rowLayer = L?.name || s.industry || "";
      if (!matchesSearchAndLayer(r.ticker, rowLayer)) continue;
      const chg = q?.change ?? s.change_pct ?? null;
      const px = q?.rthPrice ?? q?.price ?? s.close ?? s.price ?? null;
      out.push({
        t: r.ticker,
        s,
        px,
        chg,
        netPct: r.netPct,
        netShares: r.netShares,
        holders: r.holders,
        newHolders: r.newHolders,
        ownPct: r.ownPct,
        transPct: r.transPct,
        top10Pct: r.top10Pct,
        quarter: r.quarter,
        filingDate: r.filingDate,
        udv20: r.udv20,
        pp30: r.pp30,
        insiderCluster: r.insiderCluster,
        tone: r.tone,
        rs: s.rs_rank ?? null,
        eps: s.eps_rating ?? null,
        layer: rowLayer,
        layerSt: L?.st || null,
      });
    }
    const { k, d } = sort;
    out.sort((a, b) => {
      if (k === "t" || k === "layer") {
        const av = a[k] || "";
        const bv = b[k] || "";
        return av.localeCompare(bv) * d || a.t.localeCompare(b.t);
      }
      const x = a[k];
      const y = b[k];
      if (x == null && y == null) return a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * d || (b.rs ?? 0) - (a.rs ?? 0) || a.t.localeCompare(b.t);
    });
    return out;
  }, [scan, inst13f.rows, quotes, tickerLayer, matchesSearchAndLayer, sort]);

  const oneilDisplayRows = useMemo(() => {
    if (scan !== ONEIL_SCAN) return [];
    const baseRows = oneilMode === "volrise"
      ? buildVolRiseRows(Object.values(stockMap || {}), {
          index: oneilIndex,
          quotes,
          rvolFn: (s, q) => zvrFor(s, q, profiles),
          predicate: passesFilters,
          newHighOnly: oneilOpts.newHighOnly,
        }).rows
      : (oneilPre[oneilMode]?.rows || []);

    const out = [];
    for (const r of baseRows) {
      const s = r.stock;
      const q = quotes.get(r.t);
      const L = tickerLayer?.[r.t];
      const rowLayer = L?.name || s?.industry || r.group || "";
      if (!matchesSearchAndLayer(r.t, rowLayer)) continue;
      const px = q?.rthPrice ?? q?.price ?? r.px;
      const chg = q?.change ?? (q?.previousClose && px ? (px / q.previousClose - 1) * 100 : r.chg);
      out.push({
        ...r,
        px,
        chg,
        rsl: s ? rsLeads(s) : null,
        layer: rowLayer,
        layerSt: L?.st || null,
      });
    }

    const { k, d } = sort;
    out.sort((a, b) => {
      if (k === "t" || k === "layer" || k === "group" || k === "stage") {
        const av = String(a[k] || "");
        const bv = String(b[k] || "");
        return av.localeCompare(bv) * d || (b.score ?? 0) - (a.score ?? 0) || a.t.localeCompare(b.t);
      }
      const x = a[k];
      const y = b[k];
      if (x == null && y == null) return (b.score ?? 0) - (a.score ?? 0) || a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * d || (b.score ?? 0) - (a.score ?? 0) || a.t.localeCompare(b.t);
    });
    return out;
  }, [scan, oneilMode, oneilPre, oneilIndex, oneilOpts.newHighOnly, stockMap, quotes, profiles, passesFilters, tickerLayer, matchesSearchAndLayer, sort]);

  const confluenceLive = useMemo(() => {
    if (scan !== CONFLUENCE_SCAN) return confluencePre;
    if (!quotes || quotes.size === 0) return confluencePre;
    return buildConfluenceScan({
      stockMap,
      layers,
      tickerLayer,
      tiers,
      quotes,
      profiles,
      themes: pipeline?.themes || [],
      opts: confluenceOpts,
    });
  }, [scan, confluencePre, quotes, stockMap, layers, tickerLayer, tiers, profiles, pipeline?.themes, confluenceOpts]);

  const confluenceDisplayRows = useMemo(() => {
    if (scan !== CONFLUENCE_SCAN) return [];
    const base = filterConfluenceMode(confluenceLive.rows, confluenceMode);
    const out = [];
    for (const r of base) {
      const s = r.stock || stockMap?.[r.t];
      if (!passesFilters(s)) continue;
      if (!matchesSearchAndLayer(r.t, `${r.theme} ${r.layer}`)) continue;
      if (confluenceCluster && `${r.theme} · ${r.layer}` !== confluenceCluster) continue;
      out.push(r);
    }
    const { k, d } = sort;
    out.sort((a, b) => {
      if (k === "t" || k === "layer" || k === "theme") {
        return String(a[k] || "").localeCompare(String(b[k] || "")) * d || b.score - a.score || a.t.localeCompare(b.t);
      }
      const x = a[k];
      const y = b[k];
      if (x == null && y == null) return b.score - a.score || a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * d || b.score - a.score || (b.rs ?? 0) - (a.rs ?? 0) || a.t.localeCompare(b.t);
    });
    return out;
  }, [scan, confluenceLive.rows, confluenceMode, confluenceCluster, stockMap, passesFilters, matchesSearchAndLayer, sort]);

  const atrLive = useMemo(() => {
    if (scan !== ATR_SCAN) return atrPre;
    if (!quotes || quotes.size === 0) return atrPre;
    return buildAtrAlphaUniverse({
      stockMap,
      layers,
      tickerLayer,
      quotes,
      lookback: atrLb,
    });
  }, [scan, atrPre, quotes, stockMap, layers, tickerLayer, atrLb]);

  const atrDisplayRows = useMemo(() => {
    if (scan !== ATR_SCAN) return [];
    const base = atrLive[atrMode] || atrLive.bluedot || [];
    const out = [];
    for (const r of base) {
      const s = r.stock || stockMap?.[r.t];
      if (!passesFilters(s)) continue;
      if (!matchesSearchAndLayer(r.t, `${r.theme} ${r.layer}`)) continue;
      out.push(r);
    }
    const { k, d } = sort;
    out.sort((a, b) => {
      if (k === "t" || k === "layer" || k === "theme") {
        return String(a[k] || "").localeCompare(String(b[k] || "")) * d || b.atrAboveLow - a.atrAboveLow || a.t.localeCompare(b.t);
      }
      const x = a[k];
      const y = b[k];
      if (x == null && y == null) return b.atrAboveLow - a.atrAboveLow || a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * d || b.atrAboveLow - a.atrAboveLow || a.t.localeCompare(b.t);
    });
    return out;
  }, [scan, atrLive, atrMode, stockMap, passesFilters, matchesSearchAndLayer, sort]);

  const confluenceCounts = useMemo(() => {
    const keep = (r) => passesFilters(r.stock || stockMap?.[r.t]);
    const rowsF = (confluenceLive.rows || []).filter(keep);
    return {
      ...confluenceLive.counts,
      apex: rowsF.filter((r) => r.conviction === "APEX").length,
      dual: rowsF.filter((r) => r.isDualConfluence).length,
      high: rowsF.filter((r) => r.conviction === "APEX" || r.conviction === "HIGH").length,
      breakout: rowsF.filter((r) => r.hasActiveBreakout).length,
      coiled: rowsF.filter((r) => r.isCoiled).length,
      all: rowsF.length,
    };
  }, [confluenceLive.rows, confluenceLive.counts, stockMap, passesFilters]);

  const atrCounts = useMemo(() => {
    const cnt = (arr) => (arr || []).filter((r) => passesFilters(r.stock || stockMap?.[r.t])).length;
    return {
      bluedot: cnt(atrLive.bluedot),
      alphas: cnt(atrLive.alphas),
      power: cnt(atrLive.power),
      weak: cnt(atrLive.weak),
      all: cnt(atrLive.all),
    };
  }, [atrLive, stockMap, passesFilters]);

  const adxLive = useMemo(() => {
    if (scan !== ADX_SCAN) return adxPre;
    if (!quotes || quotes.size === 0) return adxPre;
    return buildAdxcellenceUniverse({
      stockMap,
      layers,
      tickerLayer,
      quotes,
      ohlcMap: adxOhlcMap,
    });
  }, [scan, adxPre, quotes, stockMap, layers, tickerLayer, adxOhlcMap]);

  const adxDisplayRows = useMemo(() => {
    if (scan !== ADX_SCAN) return [];
    const base = adxLive[adxMode] || adxLive.all || [];
    const out = [];
    for (const r of base) {
      const s = r.stock || stockMap?.[r.t];
      if (!passesFilters(s)) continue;
      if (!matchesSearchAndLayer(r.t, `${r.theme} ${r.layer}`)) continue;
      out.push(r);
    }
    const { k, d } = sort;
    out.sort((a, b) => {
      if (k === "t" || k === "layer" || k === "theme") {
        return String(a[k] || "").localeCompare(String(b[k] || "")) * d || b.score - a.score || a.t.localeCompare(b.t);
      }
      const x = a[k];
      const y = b[k];
      if (x == null && y == null) return b.score - a.score || a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * d || b.score - a.score || (b.rs ?? 0) - (a.rs ?? 0) || a.t.localeCompare(b.t);
    });
    return out;
  }, [scan, adxLive, adxMode, stockMap, passesFilters, matchesSearchAndLayer, sort]);

  const adxCounts = useMemo(() => {
    const cnt = (arr) => (arr || []).filter((r) => passesFilters(r.stock || stockMap?.[r.t])).length;
    const allF = (adxLive.all || []).filter((r) => passesFilters(r.stock || stockMap?.[r.t]));
    return {
      all: allF.length,
      adxpress: cnt(adxLive.adxpress),
      adxtender: cnt(adxLive.adxtender),
      fractal: cnt(adxLive.fractal),
      verified: allF.filter((r) => r.source === "ohlc").length,
    };
  }, [adxLive, stockMap, passesFilters]);

  // Evaluated VCS 80+ rows across daily OHLC bars
  const { vcsAllRows, vcsLoadedCount, vcsCounts } = useMemo(() => {
    let loaded = 0;
    let critical = 0;
    let developing = 0;
    let all60 = 0;
    let crit80 = 0;
    let boready = 0;
    const out = [];

    for (const t of vcsCandidates) {
      const bars = vcsBars?.[t];
      if (!Array.isArray(bars) || !bars.length) continue;
      loaded += 1;
      if (scan !== VCS_SCAN) {
        const s = stockMap?.[t] || null;
        const q = quotes.get(t);
        const px = q?.rthPrice ?? q?.price ?? s?.close ?? null;
        const zvr = s
          ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null))
          : null;
        const vcs = analyzeVcsLatest(bars, { livePrice: px, liveZvr: zvr });
        if (vcs?.ok) {
          if (vcs.score >= 80) critical += 1;
          else if (vcs.score >= 60) developing += 1;
          const scored = scoreVcsCandidate(vcs, s || { ticker: t }, q, zvr);
          if (vcs.score >= 60 || scored.actionable) all60 += 1;
        }
        continue;
      }

      const s = stockMap?.[t] || null;
      const L = tickerLayer?.[t];
      const q = quotes.get(t);
      const px = q?.rthPrice ?? q?.price ?? s?.close ?? null;
      const chg = q?.change ?? s?.change_pct ?? null;
      const zvr = s
        ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null))
        : null;
      const vcs = analyzeVcsLatest(bars, { livePrice: px, liveZvr: zvr });
      if (!vcs?.ok) continue;

      const scored = scoreVcsCandidate(vcs, s || { ticker: t }, q, zvr);
      const gradeEval = s
        ? evalSetupGrade({
            s,
            q,
            layer: L,
            tiers: effectiveTiers,
            profiles,
            stockMap,
            tickerLayer,
            rsLayers: layers,
          })
        : null;

      const vcsScore = vcs.score;
      const breakingOut = Boolean(vcs.range?.breakingOut);
      const breakoutConfirmed = Boolean(vcs.range?.breakoutConfirmed);
      const distToBo = vcs.range?.distToBreakoutPct ?? null;
      const isCrit = vcsScore >= 80;
      const isDev = vcsScore >= 60 && vcsScore < 80;
      const passesAll60 = vcsScore >= 60 || scored.actionable;
      const passesCrit80 = vcsScore >= 80 || (breakingOut && (vcs.prevScore ?? 0) >= 80);
      const passesBoReady = passesAll60 && (breakingOut || (distToBo != null && distToBo <= 3));

      if (isCrit) critical += 1;
      else if (isDev) developing += 1;
      if (passesAll60) all60 += 1;
      if (passesCrit80) crit80 += 1;
      if (passesBoReady) boready += 1;

      out.push({
        t,
        s,
        srcTag: pfSet.has(t) ? "P" : wlSet.has(t) ? "W" : null,
        vcs,
        scored,
        vcsScore,
        prevScore: vcs.prevScore ?? null,
        delta: vcs.delta ?? null,
        zone: vcs.zone,
        zoneLabel: vcs.label,
        rankScore: scored.rankScore ?? 0,
        badge: scored.badge,
        tone: scored.tone,
        actionable: Boolean(scored.actionable),
        daysTight: vcs.daysTight ?? 0,
        isHigherLow: Boolean(vcs.isHigherLow),
        hlSort: vcs.isHigherLow ? 1 : 0,
        ratioATR: vcs.components?.ratioATR ?? null,
        ratioStd: vcs.components?.ratioStd ?? null,
        volRatio: vcs.components?.volRatio ?? null,
        efficiency: vcs.components?.efficiency ?? null,
        smoothPhysics: vcs.components?.smoothPhysics ?? null,
        consistencyScore: vcs.components?.consistencyScore ?? 0,
        rangeHigh: vcs.range?.high ?? null,
        rangeLow: vcs.range?.low ?? null,
        rangePct: vcs.range?.pct ?? null,
        distToBo,
        breakingOut,
        breakoutConfirmed,
        passesAll60,
        passesCrit80,
        passesBoReady,
        px,
        chg,
        zvr,
        rs: s?.rs_rank ?? null,
        gradeEval,
        gradeScore: gradeEval?.score ?? null,
        rsl: s ? rsLeads(s) : null,
        layer: L?.name || s?.industry || "",
        layerSt: L?.st || null,
      });
    }

    return {
      vcsAllRows: out,
      vcsLoadedCount: loaded,
      vcsCounts: { critical, developing, all60, crit80, boready },
    };
  }, [scan, vcsCandidates, vcsBars, stockMap, tickerLayer, quotes, profiles, effectiveTiers, layers, pfSet, wlSet]);

  const vcsDisplayRows = useMemo(() => {
    if (scan !== VCS_SCAN) return [];
    const out = vcsAllRows.filter((r) => {
      if (vcsMode === "crit80" && !r.passesCrit80) return false;
      else if (vcsMode === "boready" && !r.passesBoReady) return false;
      else if (vcsMode === "all60" && !r.passesAll60) return false;
      if (vcsHlOnly && !r.isHigherLow) return false;
      if (!matchesSearchAndLayer(r.t, r.layer)) return false;
      return true;
    });

    const { k, d } = sort;
    out.sort((x, y) => {
      const a = x[k];
      const b = y[k];
      if (a == null && b == null) return (y.vcsScore - x.vcsScore) || (y.rankScore - x.rankScore) || x.t.localeCompare(y.t);
      if (a == null) return 1;
      if (b == null) return -1;
      if (typeof a === "string" || typeof b === "string") {
        return String(a).localeCompare(String(b)) * d || (y.vcsScore - x.vcsScore) || x.t.localeCompare(y.t);
      }
      return (a - b) * d || (y.vcsScore - x.vcsScore) || (y.rankScore - x.rankScore) || x.t.localeCompare(y.t);
    });
    return out;
  }, [scan, vcsAllRows, vcsMode, vcsHlOnly, matchesSearchAndLayer, sort]);

  // True Market Leaders (👑 TML): Institutional ($10B+ · $100M+ ADV · RS 90+) & High-Beta ($1B–$10B · $25M+ ADV · RS 95+)
  const tmlData = useMemo(() => {
    const earningsGuardrails = buildEarningsGuardrails({ stockMap, tickerLayer });
    const layerFallback = buildTmlLayerFallback(layers || []);
    const isTmlActive = scan === TML_SCAN;
    const spyValid = typeof spyChg === "number" && Number.isFinite(spyChg) ? spyChg : null;

    // Build optional 30m Pivot & VCS overlay maps from already-fetched bars (zero extra API calls)
    const pivotByTicker = new Map();
    const vcsByTicker = new Map();
    if (isTmlActive) {
      for (const [t, bars] of Object.entries(pivotBars || {})) {
        if (!Array.isArray(bars) || !bars.length) continue;
        const s = stockMap?.[t];
        const q = quotes.get(t);
        const px = q?.rthPrice ?? q?.price ?? s?.close ?? null;
        const analysis = analyze30mPivot(bars, { livePrice: px, adr20: s?.adr20 ?? s?.adr_pct });
        if (analysis?.ok) pivotByTicker.set(t, analysis);
      }
      for (const [t, bars] of Object.entries(vcsBars || {})) {
        if (!Array.isArray(bars) || !bars.length) continue;
        const s = stockMap?.[t];
        const q = quotes.get(t);
        const px = q?.rthPrice ?? q?.price ?? s?.close ?? null;
        const zvr = s
          ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? +s.rel_volume.toFixed(2) : null))
          : null;
        const vcs = analyzeVcsLatest(bars, { livePrice: px, liveZvr: zvr });
        if (vcs?.ok) vcsByTicker.set(t, vcs);
      }
    }

    const pulse = buildTrueMarketLeadersPulse({
      stockMap,
      liveQuotes: quotes,
      tickerLayer,
      layers: layers || [],
      profiles,
      pivotByTicker,
      vcsByTicker,
      spyChg: spyValid,
      earningsGuardrails,
    });

    const instRows = [];
    const seenInst = new Set();
    for (const r of pulse.all || []) {
      const t = r.ticker;
      const s = stockMap?.[t];
      if (!s || !passesFilters(s)) continue;
      seenInst.add(t);
      const q = quotes.get(t);
      const L = tickerLayer?.[t] || layerFallback.get(t) || null;
      const ownEr = earningsGuardrails.byTicker.get(t);
      const gradeEval = isTmlActive
        ? evalSetupGrade({
            s,
            q,
            layer: L,
            tiers: effectiveTiers,
            profiles,
            stockMap,
            tickerLayer,
            rsLayers: layers,
          })
        : null;
      const flagsText = buildTmlFlagsText({
        erTag: r.erTag,
        roc2: r.roc2,
        pivot: r.pivot,
        vcs: r.vcs,
      });
      instRows.push({
        t,
        tier: "inst",
        s,
        company: r.company || s.company || "",
        srcTag: pfSet.has(t) ? "P" : wlSet.has(t) ? "W" : null,
        mcapB: r.mcapB,
        advM: r.advM,
        px: r.px,
        chg: r.chg,
        vsSpy: r.vsSpy,
        zvr: r.zvr,
        cr: r.cr,
        rs: r.rs,
        eps: r.eps,
        epsTip: s.eps_tip || "",
        epsAcc: Boolean(s.eps_accel),
        r3m: typeof s.return_3m === "number" && Number.isFinite(s.return_3m) ? s.return_3m : null,
        off52: r.off52,
        theme: r.theme,
        layer: r.layer,
        layerKey: r.layerKey,
        layerSt: r.layerSt,
        layerRs: r.layerRs ?? (L?.now != null ? Math.round(L.now) : null),
        roc2: r.roc2,
        isHealth: r.isHealth,
        pivot: r.pivot,
        vcs: r.vcs,
        erTag: r.erTag,
        ownErDays: ownEr ? ownEr.days : (s.earnings_days ?? null),
        gradeEval,
        gradeScore: gradeEval?.score ?? null,
        rsl: rsLeads(s),
        flagsText,
      });
    }

    // High-Beta Leaders: $1B–$10B MCap, ADV >= $25M, RS >= 95, >50d SMA, off52 >= -12%, operating non-pinned
    const midRows = [];
    for (const [key, s] of Object.entries(stockMap || {})) {
      if (!s || !isOperatingEquity(s) || !passesFilters(s)) continue;
      const t = s.ticker || key;
      if (seenInst.has(t)) continue;

      const mcap = typeof s.market_cap_raw === "number" && Number.isFinite(s.market_cap_raw) ? s.market_cap_raw : 0;
      const adv = typeof s.avg_dollar_vol_raw === "number" && Number.isFinite(s.avg_dollar_vol_raw) ? s.avg_dollar_vol_raw : 0;
      const rs = typeof s.rs_rank === "number" && Number.isFinite(s.rs_rank) ? s.rs_rank : 0;
      if (mcap < 1e9 || mcap >= 10e9 || adv < 25e6 || rs < 95) continue;

      const q = quotes.get(t);
      const px = q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? s.price ?? null;
      if (px == null || !Number.isFinite(px) || px <= 0) continue;

      const sma50Lvl =
        (typeof s.sma50_lvl === "number" && Number.isFinite(s.sma50_lvl) ? s.sma50_lvl : null) ??
        (s.close > 0 && typeof s.sma50_pct === "number" ? s.close / (1 + s.sma50_pct / 100) : null);
      const sma50Pct = sma50Lvl ? ((px / sma50Lvl) - 1) * 100 : (typeof s.sma50_pct === "number" ? s.sma50_pct : null);
      const above50 = sma50Pct != null ? sma50Pct > 0 : Boolean(s.above_50ma);
      if (!above50) continue;

      const hi52 = Math.max(s.hi52_lvl || 0, q?.yearHigh || 0) || null;
      const off52Raw = hi52 && px > 0 ? ((px / hi52) - 1) * 100 : (s.off_52w_high ?? s.pct_from_high ?? null);
      if (off52Raw == null || !Number.isFinite(off52Raw) || off52Raw < -12) continue;

      const zvrRaw = q && q.volume > 0 ? zvrFor(s, q, profiles) : null;
      const zvr = zvrRaw != null
        ? Math.round(zvrRaw * 100) / 100
        : (s.rel_volume > 0 ? Math.round(s.rel_volume * 100) / 100 : null);
      if (detectIntradayBuyoutPin({ stock: s, quote: q, zvr }).isPin) continue;

      const chgRaw =
        q?.change != null && Number.isFinite(q.change)
          ? q.change
          : q?.previousClose > 0 && px > 0
            ? ((px / q.previousClose) - 1) * 100
            : (s.chg_live ?? s.change_pct ?? null);
      const chg = chgRaw != null && Number.isFinite(chgRaw) ? Math.round(chgRaw * 100) / 100 : null;
      const vsSpy = chg != null && spyValid != null ? Math.round((chg - spyValid) * 100) / 100 : null;
      const cr = closingRange(q, s);

      const L = tickerLayer?.[t] || layerFallback.get(t) || null;
      const theme = L?.theme || s.sector || "—";
      const layer = L?.name || s.industry || "—";
      const layerKey = L?.key?.trim()
        ? L.key.trim()
        : L?.theme && L?.name
          ? `${L.theme}|${L.name}`
          : theme !== "—" && layer !== "—"
            ? `${theme}|${layer}`
            : null;
      const layerSt = L?.st || null;
      const roc2 = computeDruckenmillerRoc2(L)?.roc2 ?? null;
      const isHealth = isHealthcareItem({
        theme,
        themeId: L?.themeId,
        layer,
        sector: s.sector,
        industry: s.industry,
      });
      const erTag = formatEarningsTag(t, layerKey, earningsGuardrails);
      const ownEr = earningsGuardrails.byTicker.get(t);

      let pivot = null;
      const rawPivot = pivotByTicker.get(t);
      if (rawPivot?.ok) {
        const scored = score30mSetup(rawPivot, s);
        const pv = rawPivot.pivot || {};
        pivot = {
          state: pv.state ?? null,
          badge: scored.badge || pv.state || (rawPivot.openingRange?.status === "ORH_BO" ? "ORH BO" : null),
          orStatus: rawPivot.openingRange?.status ?? null,
          entry: pv.entry ?? null,
          stop: pv.stop ?? null,
          riskPct: pv.riskPct ?? null,
          actionable: Boolean(scored.actionable),
        };
      }

      let vcs = null;
      const rawVcs = vcsByTicker.get(t);
      if (rawVcs?.ok && typeof rawVcs.score === "number") {
        vcs = {
          score: Math.round(rawVcs.score * 100) / 100,
          zone: rawVcs.zone,
          shortLabel: rawVcs.shortLabel,
          daysTight: rawVcs.daysTight ?? 0,
          breakingOut: Boolean(rawVcs.range?.breakingOut),
        };
      }

      const gradeEval = isTmlActive
        ? evalSetupGrade({
            s,
            q,
            layer: L,
            tiers: effectiveTiers,
            profiles,
            stockMap,
            tickerLayer,
            rsLayers: layers,
          })
        : null;
      const flagsText = buildTmlFlagsText({ erTag, roc2, pivot, vcs });

      midRows.push({
        t,
        tier: "mid",
        s,
        company: s.company || "",
        srcTag: pfSet.has(t) ? "P" : wlSet.has(t) ? "W" : null,
        mcapB: Math.round((mcap / 1e9) * 10) / 10,
        advM: Math.round(adv / 1e6),
        px: Math.round(px * 100) / 100,
        chg,
        vsSpy,
        zvr,
        cr,
        rs,
        eps: typeof s.eps_rating === "number" && Number.isFinite(s.eps_rating) ? s.eps_rating : null,
        epsTip: s.eps_tip || "",
        epsAcc: Boolean(s.eps_accel),
        r3m: typeof s.return_3m === "number" && Number.isFinite(s.return_3m) ? s.return_3m : null,
        off52: Math.round(off52Raw * 10) / 10,
        theme,
        layer,
        layerKey,
        layerSt,
        layerRs: L?.now != null ? Math.round(L.now) : null,
        roc2,
        isHealth,
        pivot,
        vcs,
        erTag,
        ownErDays: ownEr ? ownEr.days : (s.earnings_days ?? null),
        gradeEval,
        gradeScore: gradeEval?.score ?? null,
        rsl: rsLeads(s),
        flagsText,
      });
    }

    const enrichWithFactors = (list) => {
      if (!list.length) return list;
      const ranked = rankLiquidLeaders(list, { ohlcByTicker: tmlOhlcMap });
      return ranked.rows.map((r) => ({
        ...r,
        finalScore: r.factorScore?.finalScore ?? null,
        effScore: r.efficiency?.score ?? null,
        emaRank24: r.emaStack?.emaRank24 ?? null,
      }));
    };

    const rankedInst = enrichWithFactors(instRows);
    const rankedMid = enrichWithFactors(midRows);
    const rankedAll = enrichWithFactors([...instRows, ...midRows]);
    return {
      instRows: rankedInst,
      midRows: rankedMid,
      allRows: rankedAll,
      counts: {
        inst: rankedInst.length,
        mid: rankedMid.length,
        all: rankedAll.length,
      },
    };
  }, [
    scan,
    stockMap,
    quotes,
    tickerLayer,
    layers,
    profiles,
    pivotBars,
    vcsBars,
    tmlOhlcMap,
    spyChg,
    passesFilters,
    effectiveTiers,
    pfSet,
    wlSet,
  ]);

  const tmlBreadthSeries = useMemo(() => {
    if (scan !== TML_SCAN || !tmlOhlcMap.size) return null;
    const leadersMap = new Map();
    for (const [tk, bars] of tmlOhlcMap.entries()) {
      if (tk !== "QQQ") leadersMap.set(tk, bars);
    }
    return buildEmaBreadthSeries(leadersMap, tmlOhlcMap.get("QQQ") || [], { maxDays: 250 });
  }, [scan, tmlOhlcMap]);

  const {
    tmlDisplayRows,
    tmlBreadth,
    tmlNonHealthBreadth,
    tmlThemeClusters,
    tmlPreThemeCount,
  } = useMemo(() => {
    if (scan !== TML_SCAN) {
      return {
        tmlDisplayRows: [],
        tmlBreadth: null,
        tmlNonHealthBreadth: null,
        tmlThemeClusters: [],
        tmlPreThemeCount: 0,
      };
    }
    const base =
      tmlScope === "inst"
        ? tmlData.instRows
        : tmlScope === "mid"
          ? tmlData.midRows
          : tmlData.allRows;

    const scoped = base.filter((r) => matchesSearchAndLayer(r.t, `${r.theme} ${r.layer}`));
    const breadthStats = computeTmlBreadthStats(scoped);
    const nonHealthStats = computeTmlBreadthStats(scoped.filter((r) => !r.isHealth));

    const preTheme = scoped.filter((r) => {
      if (tmlGreenOnly && !(r.chg != null && r.chg > 0)) return false;
      if (tmlCr65Only && !(r.cr != null && r.cr >= 65)) return false;
      if (tmlHideEr3d && r.ownErDays != null && r.ownErDays >= 0 && r.ownErDays <= 3) return false;
      if (tmlLeadingEmaOnly && r.emaStack?.tier !== "Leading") return false;
      return true;
    });

    const themeMap = new Map();
    for (const r of preTheme) {
      if (!r.theme || r.theme === "—") continue;
      let entry = themeMap.get(r.theme);
      if (!entry) {
        entry = { theme: r.theme, count: 0, greenCount: 0 };
        themeMap.set(r.theme, entry);
      }
      entry.count += 1;
      if (r.chg != null && r.chg > 0) entry.greenCount += 1;
    }
    const clusters = [...themeMap.values()].sort(
      (a, b) => b.count - a.count || b.greenCount - a.greenCount || a.theme.localeCompare(b.theme)
    );

    const filtered = tmlTheme ? preTheme.filter((r) => r.theme === tmlTheme) : [...preTheme];
    const { k, d } = sort;
    filtered.sort((x, y) => {
      const a = x[k];
      const b = y[k];
      if (k === "t" || k === "layer" || k === "flagsText") {
        const av = String(a || "");
        const bv = String(b || "");
        if (!av && !bv) return (y.rs - x.rs) || x.t.localeCompare(y.t);
        if (!av) return 1;
        if (!bv) return -1;
        return av.localeCompare(bv) * d || (y.rs - x.rs) || x.t.localeCompare(y.t);
      }
      if (a == null && b == null) return (y.rs - x.rs) || ((y.vsSpy ?? y.chg ?? -999) - (x.vsSpy ?? x.chg ?? -999)) || x.t.localeCompare(y.t);
      if (a == null) return 1;
      if (b == null) return -1;
      return (a - b) * d || (y.rs - x.rs) || ((y.vsSpy ?? y.chg ?? -999) - (x.vsSpy ?? x.chg ?? -999)) || x.t.localeCompare(y.t);
    });

    return {
      tmlDisplayRows: filtered,
      tmlBreadth: breadthStats,
      tmlNonHealthBreadth: nonHealthStats,
      tmlThemeClusters: clusters,
      tmlPreThemeCount: preTheme.length,
    };
  }, [
    scan,
    tmlScope,
    tmlData,
    matchesSearchAndLayer,
    tmlGreenOnly,
    tmlCr65Only,
    tmlHideEr3d,
    tmlLeadingEmaOnly,
    tmlTheme,
    sort,
  ]);

  const topSetupsData = useMemo(() => {
    const tmlSet = new Set(tmlData.allRows.map((r) => r.t));
    const atrSet = new Set([
      ...(atrPre.bluedot || []).map((r) => r.t),
      ...(atrPre.alphas || []).map((r) => r.t),
      ...(atrPre.power || []).map((r) => r.t),
    ]);
    const oneilSets = {
      canslim: new Set((oneilPre.canslim?.rows || []).map((r) => r.t)),
      groups: new Set((oneilPre.groups?.rows || []).map((r) => r.t)),
      bases: new Set((oneilPre.bases?.rows || []).map((r) => r.t)),
      supply: new Set((oneilPre.supply?.rows || []).map((r) => r.t)),
      volrise: new Set((oneilPre.volrise?.rows || []).map((r) => r.t)),
      ipo: new Set((oneilPre.ipo?.rows || []).map((r) => r.t)),
    };
    const adxMap = new Map();
    for (const r of adxPre.all || []) {
      if (r?.t && (r.score >= 50 || r.mode === "adxpress" || r.mode === "adxtender")) {
        adxMap.set(r.t, r);
      }
    }
    const pivotMap = new Map();
    for (const [tk, bars] of Object.entries(pivotBars || {})) {
      if (!Array.isArray(bars) || bars.length < 4) continue;
      const s = stockMap?.[tk];
      const q = quotes.get(tk);
      const pv = analyze30mPivot(bars, { livePrice: q?.rthPrice ?? q?.price ?? s?.close });
      if (pv?.ok) {
        pivotMap.set(tk, {
          state: pv.pivot?.state ?? null,
          orStatus: pv.openingRange?.status ?? null,
          entry: pv.pivot?.entry ?? null,
          stop: pv.pivot?.stop ?? null,
          riskPct: pv.pivot?.riskPct ?? null,
        });
      }
    }
    const epSet = new Set([
      ...(epLiveRows || []).map((r) => r.t),
      ...(epPegRows || []).map((r) => r.t),
    ]);
    const vcsMap = new Map();
    for (const [tk, bars] of Object.entries(vcsBars || {})) {
      if (!Array.isArray(bars) || bars.length < 15) continue;
      const s = stockMap?.[tk];
      const q = quotes.get(tk);
      const v = analyzeVcsLatest(bars, {
        livePrice: q?.rthPrice ?? q?.price ?? s?.close,
        liveZvr: s ? (zvrFor(s, q, profiles) ?? (s.rel_volume > 0 ? s.rel_volume : null)) : null,
      });
      if (v?.ok && (v.score >= 60 || v.range?.breakingOut)) vcsMap.set(tk, v);
    }

    const raw = buildTopSetups({
      stockMap,
      quotes,
      tickerLayer,
      layers: layers || [],
      profiles,
      pre,
      tmlSet,
      confluenceRows: confluencePre.rows || [],
      atrSet,
      oneilSets,
      adxMap,
      pivotMap,
      epSet,
      vcsMap,
      ohlcByTicker: tmlOhlcMap,
      spyChg: typeof spyChg === "number" && Number.isFinite(spyChg) ? spyChg : null,
    });

    if (!normQuery && !layerFilter) return raw;
    const filterFn = (r) => matchesSearchAndLayer(r.t, `${r.theme} ${r.layer}`);
    const allRows = raw.allRows.filter(filterFn);
    const dnaRows = raw.dnaRows.filter(filterFn);
    return {
      ...raw,
      allRows,
      dnaRows,
      counts: {
        ...raw.counts,
        total: allRows.length,
        dna: dnaRows.length,
      },
    };
  }, [
    tmlData.allRows,
    atrPre,
    oneilPre,
    adxPre.all,
    pivotBars,
    epLiveRows,
    epPegRows,
    vcsBars,
    stockMap,
    quotes,
    tickerLayer,
    layers,
    profiles,
    pre,
    confluencePre.rows,
    tmlOhlcMap,
    spyChg,
    normQuery,
    layerFilter,
    matchesSearchAndLayer,
  ]);

  const copyTickers = useMemo(
    () => (
      scan === TOP_SETUPS_SCAN
        ? (topSetupsData?.dnaRows?.length ? topSetupsData.dnaRows : topSetupsData?.allRows || [])
        : scan === TML_SCAN
          ? tmlDisplayRows
        : scan === PIVOT30_SCAN
          ? pivotDisplayRows
          : scan === VCS_SCAN
            ? vcsDisplayRows
            : scan === EP_SCAN
              ? epDisplayRows
              : scan === INST13F_SCAN
                ? instDisplayRows
                : scan === ONEIL_SCAN
                  ? oneilDisplayRows
                  : scan === CONFLUENCE_SCAN
                    ? confluenceDisplayRows
                    : scan === ATR_SCAN
                      ? atrDisplayRows
                      : scan === ADX_SCAN
                        ? adxDisplayRows
                        : rows
    ).map((r) => r.t),
    [scan, topSetupsData, tmlDisplayRows, pivotDisplayRows, vcsDisplayRows, epDisplayRows, instDisplayRows, oneilDisplayRows, confluenceDisplayRows, atrDisplayRows, adxDisplayRows, rows]
  );

  const exportCsv = useCallback(() => {
    let lines = null;
    if (scan === TML_SCAN) {
      if (!tmlDisplayRows.length) return;
      lines = ["Ticker,Tier,MCapB,ADVM,Px,Chg%,vsSPY,ZVR,CR%,RS,EPS,Off52%,Layer,ROC2,Flags"];
      for (const r of tmlDisplayRows) {
        lines.push([
          csvCell(r.t),
          csvCell(r.tier === "inst" ? "Institutional TML" : "High-Beta Leader"),
          csvCell(r.mcapB != null && Number.isFinite(r.mcapB) ? r.mcapB.toFixed(1) : ""),
          csvCell(r.advM != null && Number.isFinite(r.advM) ? Math.round(r.advM) : ""),
          csvCell(r.px != null && Number.isFinite(r.px) ? r.px.toFixed(2) : ""),
          csvCell(r.chg != null && Number.isFinite(r.chg) ? `${r.chg > 0 ? "+" : ""}${r.chg.toFixed(2)}%` : ""),
          csvCell(r.vsSpy != null && Number.isFinite(r.vsSpy) ? `${r.vsSpy > 0 ? "+" : ""}${r.vsSpy.toFixed(2)}%` : ""),
          csvCell(r.zvr != null && Number.isFinite(r.zvr) ? `${r.zvr.toFixed(2)}x` : ""),
          csvCell(r.cr != null && Number.isFinite(r.cr) ? `${r.cr}%` : ""),
          csvCell(r.rs ?? ""),
          csvCell(r.eps ?? ""),
          csvCell(r.off52 != null && Number.isFinite(r.off52) ? `${r.off52.toFixed(1)}%` : ""),
          csvCell(r.layer || ""),
          csvCell(r.roc2 != null && Number.isFinite(r.roc2) ? Math.round(r.roc2) : ""),
          csvCell(r.flagsText || ""),
        ].join(","));
      }
    } else if (scan === VCS_SCAN) {
      if (!vcsDisplayRows.length) return;
      lines = ["Ticker,VCS,Zone,DaysTight,HL,RangeHigh,RangeLow,Range%,DistToBO%"];
      for (const r of vcsDisplayRows) {
        lines.push([
          csvCell(r.t),
          csvCell(r.vcsScore != null && Number.isFinite(r.vcsScore) ? r.vcsScore.toFixed(1) : ""),
          csvCell(r.zoneLabel || ""),
          csvCell(r.daysTight != null ? r.daysTight : ""),
          csvCell(r.isHigherLow == null ? "" : (r.isHigherLow ? "HL" : "LL")),
          csvCell(r.rangeHigh != null && Number.isFinite(r.rangeHigh) ? r.rangeHigh.toFixed(2) : ""),
          csvCell(r.rangeLow != null && Number.isFinite(r.rangeLow) ? r.rangeLow.toFixed(2) : ""),
          csvCell(r.rangePct != null && Number.isFinite(r.rangePct) ? `${r.rangePct.toFixed(1)}%` : ""),
          csvCell(r.distToBo != null && Number.isFinite(r.distToBo) ? `${r.distToBo.toFixed(1)}%` : ""),
        ].join(","));
      }
    } else {
      const src = scan === PIVOT30_SCAN ? pivotDisplayRows : scan === EP_SCAN ? epDisplayRows : scan === ADX_SCAN ? adxDisplayRows : [];
      if (!src.length) return;
      lines = ["Ticker,Setup,Entry/Trigger,Stop,Risk%"];
      for (const r of src) {
        let setup = "";
        let entryVal = null;
        let stopVal = r.stop ?? null;
        let riskVal = r.riskPct ?? null;
        if (scan === PIVOT30_SCAN) {
          setup = r.badge || r.state || "";
          entryVal = r.entry ?? null;
        } else if (scan === ADX_SCAN) {
          setup = `${r.type} ${r.status}${r.fractalTag ? ` (${r.fractalTag})` : ""}`;
          entryVal = r.trigger ?? null;
        } else if (epMode === "live") {
          setup = [r.kind, r.status].filter(Boolean).join(" ");
          entryVal = r.px ?? null;
        } else {
          setup = r.pattern || "PEG";
          entryVal = r.deTrigger ?? r.px ?? null;
        }
        lines.push([
          csvCell(r.t),
          csvCell(setup),
          csvCell(entryVal != null && Number.isFinite(entryVal) ? entryVal.toFixed(2) : ""),
          csvCell(stopVal != null && Number.isFinite(stopVal) ? stopVal.toFixed(2) : ""),
          csvCell(riskVal != null && Number.isFinite(riskVal) ? `-${Math.abs(riskVal).toFixed(1)}%` : ""),
        ].join(","));
      }
    }
    const csvText = lines.join("\n");
    try {
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `themepulse-${scan}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { /* ignore */ }
    try {
      if (navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(csvText).catch(() => {});
      }
    } catch { /* ignore */ }
    setCsvCopied(true);
    if (csvTimerRef.current) clearTimeout(csvTimerRef.current);
    csvTimerRef.current = setTimeout(() => setCsvCopied(false), 1800);
  }, [scan, epMode, tmlDisplayRows, pivotDisplayRows, epDisplayRows, adxDisplayRows, vcsDisplayRows]);

  const col = (k, label, title, align = "right") => (
    <th
      key={k}
      style={{
        ...th(A, align),
        padding: "5px 5px",
        fontSize: 10,
        cursor: "pointer",
        userSelect: "none",
        color: sort.k === k ? A.text : A.textMuted,
      }}
      title={title}
      onClick={() =>
        setSort((p) => ({
          k,
          d: p.k === k ? -p.d : (k === "ago" || k === "rslAgo" || k === "er" || k === "t" || k === "layer" || k === "riskPct" || k === "daysSince" || k === "retracement" || k === "volContraction" ? 1 : -1),
        }))
      }
    >
      {label}{sort.k === k ? (sort.d < 0 ? "▼" : "▲") : ""}
    </th>
  );
  const std = (align = "left", extra) => ({ ...td(A, align), padding: "5px 5px", fontSize: 11, ...extra });
  const pct = (v, dg = 1) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(dg)}%`);
  const pc = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);

  const extra = scan === "powerflag"
    ? [
        [
          "dnaScore",
          "Power Flag",
          "Next-BB Power Flag status (🚀 BO / ⚡ WAKE / 🚩 COIL), DNA score & $5–10B half-size guardrail",
          (r) => {
            const stCol = r.pfStatus === "BREAKING_OUT" ? A.green : r.pfStatus === "WAKING_UP" ? "#fbbf24" : "#fb923c";
            return (
              <span
                title={r.pfTip || r.dnaTip}
                style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}
              >
                <span
                  style={{
                    padding: "1px 5px",
                    borderRadius: 4,
                    fontFamily: MONO,
                    fontSize: 10,
                    fontWeight: 800,
                    color: stCol,
                    background: `${stCol}1f`,
                    border: `1px solid ${stCol}66`,
                  }}
                >
                  {r.pfStatusLabel || "🚩 COIL"} {r.dnaScore ?? ""}
                </span>
                {r.pfIsMidCap && (
                  <span
                    title="$5B–$10B mid-cap Power Flag — cap at half-size pilot per AGENTS.md"
                    style={{
                      padding: "1px 4px",
                      borderRadius: 4,
                      fontFamily: MONO,
                      fontSize: 9.5,
                      fontWeight: 700,
                      color: "#fbbf24",
                      background: "rgba(251,191,36,0.14)",
                      border: "1px solid rgba(251,191,36,0.45)",
                    }}
                  >
                    ½ Size
                  </span>
                )}
              </span>
            );
          },
        ],
        [
          "pfGapPct",
          "Flag · Pivot",
          "Tight flag signals (2DT, ANTIC, RS-DOT, consol days) and distance to breakout resistance pivot",
          (r) => (
            <span
              title={r.pfTip || r.dnaTip}
              style={{ fontFamily: MONO, fontSize: 10.5, color: A.textDim, whiteSpace: "nowrap" }}
            >
              {(r.pfFlags || []).join("+") || "FLAG"}
              {r.pfPivotPx != null && (
                <span style={{ color: A.cyan, marginLeft: 5 }}>
                  ${r.pfPivotPx.toFixed(2)}{r.pfGapPct != null ? ` (${r.pfGapPct >= 0 ? "+" : ""}${r.pfGapPct.toFixed(1)}%)` : ""}
                </span>
              )}
            </span>
          ),
        ],
      ]
    : scan === "mydna"
    ? [
        [
          "dnaScore",
          "DNA",
          "2026 Winning DNA Score (0–100) calibrated to your 4.38 PF / 48.2% WR backtest — hover for breakdown",
          (r) => {
            if (r.dnaScore == null) return "—";
            const col = r.dnaTier === "A+" ? "#f59e0b" : r.dnaTier === "A" ? A.green : A.cyan;
            return (
              <span
                title={r.dnaTip}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  padding: "1px 6px",
                  borderRadius: 4,
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: col,
                  background: `${col}1c`,
                  border: `1px solid ${col}66`,
                  whiteSpace: "nowrap",
                }}
              >
                {r.dnaScore} {r.dnaTier}
              </span>
            );
          },
        ],
        [
          "dnaTagCount",
          "DNA Signals",
          "Matched 2026 Winner DNA signals (52wH, In-Motion 21E, RS Blue Dot, TML, +4% BO, PP/Vol, Winning Sub-Theme)",
          (r) => (
            <span
              title={r.dnaTip}
              style={{
                display: "inline-flex",
                flexWrap: "nowrap",
                gap: 3,
                fontFamily: MONO,
                fontSize: 9.5,
                color: A.textDim,
                whiteSpace: "nowrap",
              }}
            >
              {(r.dnaTags || []).slice(0, 4).map((tg) => (
                <span
                  key={tg}
                  style={{
                    padding: "1px 4px",
                    borderRadius: 3,
                    background: tg === "A+ SUB" || tg === "+4% BO" || tg === "AT 52wH" ? "rgba(245,158,11,0.16)" : A.bg,
                    border: `1px solid ${tg === "A+ SUB" || tg === "+4% BO" || tg === "AT 52wH" ? "rgba(245,158,11,0.45)" : A.border}`,
                    color: tg === "A+ SUB" || tg === "+4% BO" || tg === "AT 52wH" ? "#f59e0b" : A.textDim,
                    fontWeight: 600,
                  }}
                >
                  {tg}
                </span>
              ))}
            </span>
          ),
        ],
      ]
    : scan === "s20"
      ? [["burst", "Burst", "5d burst %", (r) => pct(r.burst)], ["ago", "Ago", "Sessions since burst", (r) => r.ago ?? "—"], ["pb", "PB", "Pullback from burst high", (r) => pct(r.pb)]]
      : scan === "antic"
        ? [["ti65", "TI65", "7d ÷ 65d close ratio", (r) => (r.ti65 == null ? "—" : r.ti65.toFixed(2))]]
        : scan === "hot"
          ? [["adr5", "Vol 1W", "5d average daily range", (r) => (r.adr5 == null ? "—" : `${r.adr5.toFixed(1)}%`)]]
          : scan === "bluedot"
            ? [["rslAgo", "RSL", "Sessions since RS line 52w high", (r) => (r.rslAgo != null ? `${r.rslAgo}d` : "NH")], ["pp30", "PP30", "Pocket pivots in last 30 sessions", (r) => r.pp30 ?? "—"]]
            : scan === "resil"
              ? [["p8w", "vs 8w", "% above rising 8-week MA", (r) => pct(r.p8w)], ["pp30", "PP30", "Pocket pivots in last 30 sessions", (r) => r.pp30 ?? "—"]]
              : scan === "grnred"
                ? [
                    ["vsSpyImpulse", "vs SPY", "Live Intraday RS Impulse vs SPY: spread% & ADR-normalized (Chg% − SPY%) ÷ max(ADR, 2)", (r) => <VsSpyCell spread={r.vsSpySpread} impulse={r.vsSpyImpulse} spyChg={spyChg} A={A} />],
                    ["pp30", "PP30", "Pocket pivots in last 30 sessions", (r) => r.pp30 ?? "—"],
                    ["udv", "U/D", "20-day up/down volume ratio", (r) => (r.udv != null ? `${r.udv.toFixed(1)}×` : "—")],
                  ]
                : ELITE_IDS.has(scan)
                  ? [["pp30", "PP30", "Pocket pivots in last 30 sessions", (r) => r.pp30 ?? "—"], ["udv", "U/D", "20-day up/down volume ratio", (r) => (r.udv != null ? `${r.udv.toFixed(1)}×` : "—")]]
                  : [];

  const onPivotRowClick = (ticker) => {
    onTicker(ticker);
    try {
      window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "30m" }));
    } catch { /* ignore */ }
  };

  const onEpRowClick = (r) => {
    onTicker(r.t);
    try {
      if (r.mode === "live") {
        window.dispatchEvent(new CustomEvent("tp-chart-stop", { detail: { mode: "lod", plot: true, tf: "D" } }));
      } else {
        window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "D" }));
      }
    } catch { /* ignore */ }
  };

  const onVcsRowClick = (r) => {
    const ticker = typeof r === "string" ? r : r?.t;
    if (!ticker) return;
    onTicker(ticker);
    try {
      window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "D" }));
      window.dispatchEvent(new CustomEvent("tp-chart-subtab", { detail: "vcs" }));
    } catch { /* ignore */ }
  };

  const onTmlRowClick = (r) => {
    const ticker = typeof r === "string" ? r : r?.t;
    if (!ticker) return;
    onTicker(ticker);
    try {
      window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "D" }));
    } catch { /* ignore */ }
  };

  const tmlPillCount = tmlData.counts.mid > 0
    ? `${tmlData.counts.inst}·${tmlData.counts.mid}`
    : tmlData.counts.inst;
  const pivotPillCount = pivotUpdatedAt
    ? pivotActionableRows.length
    : pivotCandidates.length;
  const epPillCount = epLiveRows.length > 0
    ? `${epLiveRows.length}·${epPegRows.length}`
    : epPegRows.length;

  const activeGroupId = SCAN_TO_GROUP[scan] || "leaders";
  const activeGroup = SCAN_GROUPS.find((g) => g.id === activeGroupId) || SCAN_GROUPS[0];

  const scanMeta = {
    [TOP_SETUPS_SCAN]: {
      label: "🏆 Top Setups",
      accent: TOP_SETUPS_ACCENT,
      count: topSetupsData?.counts?.dna ?? 0,
      tip: TOP_SETUPS_NOTE,
    },
    mydna: { label: "🧬 My 2026 DNA", accent: "#f59e0b", count: counts.mydna, tip: SCAN_NOTES.mydna },
    powerflag: { label: "🚩 Power Flags", accent: "#f97316", count: counts.powerflag, tip: SCAN_NOTES.powerflag },
    [TML_SCAN]: { label: "👑 TML", accent: TML_ACCENT, count: tmlPillCount, tip: TML_NOTE },
    [CONFLUENCE_SCAN]: {
      label: "⚡ Confluence",
      accent: CONFLUENCE_ACCENT,
      count: confluenceCounts.apex ? `${confluenceCounts.apex}★·${confluenceCounts.dual}` : confluenceCounts.dual,
      tip: "Dual-Engine Confluence Scan: Theme & Layer Tail-Wind × Breakout & Setup Engine (★ Go-To/Zanger/2DT/Early/Pullback)",
    },
    [ATR_SCAN]: {
      label: "👑 ATR Alpha · 🔵",
      accent: ATR_ACCENT,
      count: atrCounts.bluedot,
      tip: "ATR Alpha Focus: RS 🔵 Leaders inside broadly participating strong groups + Group Leaders with 1-click Multi-Chart Wall",
    },
    nextlead: { label: "🌱 Next Leaders", accent: "#34d399", count: counts.nextlead, tip: SCAN_NOTES.nextlead },
    [ONEIL_SCAN]: {
      label: "O'Neil CAN SLIM",
      accent: ONEIL_ACCENT,
      count: oneilPre.counts[oneilMode] ?? oneilPre.counts.canslim,
      tip: "O'Neil CAN SLIM Suite: C+A Leaders, New IPOs, S·Supply, Top-3 Groups, 1B/2B Bases & Vol % Rise",
    },
    [ADX_SCAN]: {
      label: "📈 ADXcellence",
      accent: ADX_ACCENT,
      count: adxCounts.all,
      tip: "Dr. Charles Schaap ADXcellence Studio: ADXpress (early momentum emergence) & ADXtender (20 EMA continuation) with Wilder DMI(13,8)",
    },
    [PIVOT30_SCAN]: { label: "30m Pivot", accent: PIVOT30_ACCENT, count: pivotPillCount, tip: PIVOT30_NOTE },
    [EP_SCAN]: { label: "⚡ EP / BGU", accent: EP_ACCENT, count: epPillCount, tip: EP_NOTE },
    s20: { label: "20% Study", accent: "#34d399", count: counts.s20, tip: SCAN_NOTES.s20 },
    m1m: { label: "Momentum 1M", accent: A.green, count: counts.m1m, tip: SCAN_NOTES.m1m },
    m3m: { label: "Momentum 3M", accent: A.green, count: counts.m3m, tip: SCAN_NOTES.m3m },
    m6m: { label: "Momentum 6M", accent: A.green, count: counts.m6m, tip: SCAN_NOTES.m6m },
    adr5liq: { label: "ADR 5%+ Liquid", accent: "#38bdf8", count: counts.adr5liq, tip: SCAN_NOTES.adr5liq },
    grnred: { label: "Green on Red", accent: "#f472b6", count: counts.grnred, tip: SCAN_NOTES.grnred, hotDot: redTape },
    [INST13F_SCAN]: {
      label: "13F Net %",
      accent: INST13F_ACCENT,
      count: `${inst13f.counts.up}↑·${inst13f.counts.down}↓`,
      tip: INST13F_NOTE,
    },
  };

  return (
    <Card
      A={A}
      title={isEmbeddedTopSetups ? "🏆 Top Setups" : "Scanner"}
      sub={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontFamily: MONO, fontSize: 10.5 }}>
          <span>
            SPY <strong style={{ color: pc(spyChg) }}>{pct(spyChg, 2)}</strong>
            {spyOff != null && <span style={{ color: A.textMuted }}> ({pct(spyOff, 1)} H)</span>}
          </span>
          <span>
            QQQ <strong style={{ color: pc(qqqChg) }}>{pct(qqqChg, 2)}</strong>
            {qqqOff != null && <span style={{ color: A.textMuted }}> ({pct(qqqOff, 1)} H)</span>}
          </span>
          {at && <span style={{ color: A.textMuted }}>· Live {at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
        </span>
      }
      right={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {(scan === TML_SCAN || scan === PIVOT30_SCAN || scan === EP_SCAN || scan === ADX_SCAN || scan === VCS_SCAN) && (
            <button
              type="button"
              onClick={exportCsv}
              disabled={!copyTickers.length}
              title={
                scan === TML_SCAN
                  ? "Download & copy Ticker,Tier,MCapB,ADVM,Px,Chg%,vsSPY,ZVR,CR%,RS,EPS,Off52%,Layer,ROC2,Flags as CSV"
                  : scan === VCS_SCAN
                    ? "Download & copy Ticker,VCS,Zone,DaysTight,HL,RangeHigh,RangeLow,Range%,DistToBO% as CSV"
                    : "Download & copy Ticker,Setup,Entry/Trigger,Stop,Risk% as CSV"
              }
              style={{
                background: csvCopied ? `${A.green}1f` : "transparent",
                border: `1px solid ${csvCopied ? A.green : A.border}`,
                color: csvCopied ? A.green : A.textDim,
                borderRadius: 6,
                padding: "3px 8px",
                fontSize: 10.5,
                fontWeight: 600,
                fontFamily: MONO,
                cursor: copyTickers.length ? "pointer" : "default",
                opacity: copyTickers.length ? 1 : 0.45,
                whiteSpace: "nowrap",
              }}
            >
              {csvCopied ? "CSV ✓" : "CSV"}
            </button>
          )}
          <CopyTickersBtn A={A} tickers={copyTickers} label="Copy TV" />
        </div>
      }
    >
      <MarketGuardrailBanner A={A} brief={latestBrief} breadth={breadth} />

      {/* Row 1 & Row 2: Scanner mode/sub-pill bars (hidden when embedded directly as 🏆 Top Setups on Today) */}
      {!isEmbeddedTopSetups && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 7 }}>
        <div
          style={{
            display: "inline-flex",
            flexWrap: "wrap",
            gap: 3,
            padding: 3,
            borderRadius: 10,
            border: `1px solid ${A.border}`,
            background: A.bg,
          }}
        >
          {SCAN_GROUPS.map((g) => {
            const isActive = g.id === activeGroupId;
            const showRedDot = g.id === "momentum" && redTape && !isActive;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => pickGroup(g.id)}
                title={g.tip}
                style={{
                  background: isActive ? `${g.accent}22` : "transparent",
                  border: `1px solid ${isActive ? `${g.accent}88` : "transparent"}`,
                  color: isActive ? g.accent : A.textDim,
                  borderRadius: 7,
                  padding: "4px 11px",
                  fontSize: 11.5,
                  fontWeight: isActive ? 700 : 600,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  whiteSpace: "nowrap",
                }}
              >
                <span>{g.label}</span>
                <span style={{ fontFamily: MONO, fontSize: 10, color: isActive ? g.accent : A.textMuted, opacity: 0.85 }}>
                  {g.scans.length}
                </span>
                {showRedDot && (
                  <span
                    title="SPY or QQQ is red today — Green on Red scan is active inside Classic Momentum"
                    style={{ width: 6, height: 6, borderRadius: 3, background: "#f472b6", display: "inline-block" }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Row 2: Active Mode Sub-Pills (only 4–6 crisp scans visible at once) */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, marginBottom: 8 }}>
        {activeGroup.scans.map((k) => {
          const m = scanMeta[k];
          if (!m) return null;
          const active = scan === k;
          return (
            <button
              key={k}
              type="button"
              onClick={() => pick(k)}
              title={m.tip}
              style={{
                background: active ? `${m.accent}20` : "transparent",
                border: `1px solid ${active ? m.accent : A.border}`,
                color: active ? m.accent : A.textDim,
                borderRadius: 14,
                padding: "3px 10px",
                fontSize: 11,
                fontWeight: active ? 700 : 600,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <span>{m.label}</span>
              <span style={{ color: active ? m.accent : A.textMuted, fontFamily: MONO, fontSize: 10.5, fontWeight: 500 }}>
                {m.count}
              </span>
              {m.hotDot && (
                <span
                  title="SPY or QQQ is red today — prime Green-on-Red Tape conditions"
                  style={{ width: 6, height: 6, borderRadius: 3, background: "#f472b6", display: "inline-block" }}
                />
              )}
            </button>
          );
        })}
      </div>
        </>
      )}

      {/* Filter & Description Strip */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8, paddingBottom: 7, borderBottom: `1px solid ${A.border}` }}>
        <div style={{ fontSize: 10.5, color: A.textMuted, flex: "1 1 260px" }}>
          {scan === PIVOT30_SCAN
            ? PIVOT30_NOTE
            : scan === EP_SCAN
              ? EP_NOTE
              : scan === INST13F_SCAN
                ? `${INST13F_NOTE}${inst13f.quarter ? ` · ${inst13f.quarter}` : ""}`
                : scan === ONEIL_SCAN
                  ? `O'Neil · ${ONEIL_MODE_NOTES[oneilMode] || "CAN SLIM Stock Surfacing"}`
                  : scan === CONFLUENCE_SCAN
                    ? `Confluence · ${CONFLUENCE_MODE_NOTES[confluenceMode] || "Theme Tail-Wind × Breakout & Setup Engine"}`
                    : scan === ATR_SCAN
                      ? `ATR Alpha (${atrLb.toUpperCase()} Low) · ${ATR_MODE_NOTES[atrMode] || "Volatility-Normalized Group Leadership"}`
                      : scan === ADX_SCAN
                        ? `ADXcellence DMI(13,8) · ${ADX_MODE_NOTES[adxMode] || "Dr. Charles Schaap ADXpress & ADXtender"}`
                        : scan === VCS_SCAN
                          ? VCS_NOTE
                          : scan === TML_SCAN
                            ? TML_NOTE
                            : scan === TOP_SETUPS_SCAN
                              ? TOP_SETUPS_NOTE
                              : SCAN_NOTES[scan]}
          {" "}· <span style={{ color: "#fbbf24" }}>●</span> Elite RS (≥95)
          {" "}· <span style={{ color: A.blue || "#3b82f6" }}>●</span> RS line new 52w high before price
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 6, flexShrink: 0 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              border: `1px solid ${normQuery ? (A.cyan || "#38bdf8") : A.border}`,
              borderRadius: 6,
              background: normQuery ? A.bgHover : "transparent",
              padding: "1px 6px",
            }}
          >
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search…"
              aria-label="Search ticker, company, or layer"
              style={{
                width: 82,
                background: "transparent",
                border: "none",
                color: A.text,
                fontSize: 11,
                fontFamily: MONO,
                padding: "1px 0",
                outline: "none",
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                title="Clear search"
                style={{
                  background: "none",
                  border: "none",
                  color: A.textMuted,
                  fontSize: 11,
                  lineHeight: 1,
                  cursor: "pointer",
                  padding: "0 0 0 3px",
                }}
              >
                ×
              </button>
            )}
          </span>
          {(themeOptions.length > 0 || layerOptions.length > 0) && (
            <select
              value={layerFilter}
              onChange={(e) => setLayerFilter(e.target.value)}
              aria-label="Filter by theme or layer"
              title="Filter scanner rows by ThemePulse theme or layer"
              style={{
                maxWidth: 146,
                background: layerFilter ? A.bgHover : A.bgCard,
                border: `1px solid ${layerFilter ? (A.cyan || "#38bdf8") : A.border}`,
                color: layerFilter ? (A.cyan || "#38bdf8") : A.textDim,
                borderRadius: 6,
                padding: "2px 6px",
                fontSize: 11,
                fontWeight: layerFilter ? 700 : 500,
                cursor: "pointer",
                outline: "none",
              }}
            >
              <option value="">All Layers</option>
              {themeOptions.length > 0 && (
                <optgroup label="Themes">
                  {themeOptions.map((thName) => (
                    <option key={`t:${thName}`} value={`theme:${thName}`}>
                      {thName}
                    </option>
                  ))}
                </optgroup>
              )}
              {layerOptions.length > 0 && (
                <optgroup label="Layers">
                  {layerOptions.map((lName) => (
                    <option key={`l:${lName}`} value={`layer:${lName}`}>
                      {lName}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
          <button
            type="button"
            onClick={toggleNoHealth}
            title="Exclude all Healthcare stocks (Biotech, Pharma, MedTech, Providers, etc.)"
            style={{
              background: noHealth ? "rgba(244,114,182,0.18)" : "transparent",
              border: `1px solid ${noHealth ? "#f472b6" : A.border}`,
              color: noHealth ? "#f472b6" : A.textDim,
              borderRadius: 6,
              padding: "2px 8px",
              fontSize: 11,
              fontWeight: noHealth ? 700 : 600,
              cursor: "pointer",
            }}
          >
            No Health
          </button>
          <button
            type="button"
            onClick={toggleHideFlagged}
            title={`Hide all flagged tickers (${flaggedSet.size} currently flagged) across every Scanner tab so you only review unflagged names`}
            style={{
              background: hideFlagged ? "rgba(245,158,11,0.18)" : "transparent",
              border: `1px solid ${hideFlagged ? "#f59e0b" : A.border}`,
              color: hideFlagged ? "#f59e0b" : A.textDim,
              borderRadius: 6,
              padding: "2px 8px",
              fontSize: 11,
              fontWeight: hideFlagged ? 700 : 600,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            ⚑ Hide Flagged{flaggedSet.size > 0 ? ` (${flaggedSet.size})` : ""}
          </button>
          {scan !== TOP_SETUPS_SCAN && scan !== TML_SCAN && scan !== PIVOT30_SCAN && scan !== VCS_SCAN && scan !== EP_SCAN && scan !== INST13F_SCAN && scan !== ONEIL_SCAN && scan !== CONFLUENCE_SCAN && scan !== ATR_SCAN && scan !== ADX_SCAN && (
            <ConfirmedOnlyBtn
              A={A}
              active={confirmedOnly}
              count={confirmedCount}
              total={rawRows.length}
              onToggle={() => setConfirmedOnly((v) => !v)}
            />
          )}
          <AdrFilter A={A} value={minAdr} onChange={setMinAdr} />
        </div>
      </div>

      {/* 30m Pivot Universe & Refresh Controls */}
      {scan === PIVOT30_SCAN && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.45, marginRight: 2 }}>UNIVERSE</span>
            {PIVOT30_UNIVERSES.map(([k, label]) => {
              const active = pivotUniverse === k;
              const tip = k === "adr5liq"
                ? SCAN_NOTES.adr5liq
                : k === "topdv"
                ? "Top 72 highest daily $ volume names (NVDA, TSLA, AMD, META, etc.) — catches liquid mega-cap bounces even below 200d SMA"
                : undefined;
              return (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => pickPivotUniverse(k)}
                  style={{
                    background: active ? `${PIVOT30_ACCENT}1f` : "transparent",
                    border: `1px solid ${active ? PIVOT30_ACCENT : A.border}`,
                    color: active ? PIVOT30_ACCENT : A.textDim,
                    borderRadius: 12,
                    padding: "2px 8px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                  }}
                >
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setActionableOnly((v) => !v)}
              title="Show only TRIGGERED, ARMED, ORH BO, or PULLBACK setups"
              style={{
                marginLeft: 4,
                background: actionableOnly ? `${A.green}1f` : "transparent",
                border: `1px solid ${actionableOnly ? A.green : A.border}`,
                color: actionableOnly ? A.green : A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: actionableOnly ? 700 : 600,
                cursor: "pointer",
                fontFamily: MONO,
              }}
            >
              Actionable only{pivotUpdatedAt ? ` (${pivotActionableRows.length}/${pivotAllRows.length})` : ""}
            </button>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontFamily: MONO, fontSize: 10.5 }}>
            {pivotErr && (
              <span style={{ color: A.red }} title={pivotErr}>
                {pivotErr}
              </span>
            )}
            {pivotLoading ? (
              <span style={{ color: PIVOT30_ACCENT }}>Loading 30m…</span>
            ) : pivotUpdatedAt ? (
              <span style={{ color: A.textMuted }}>
                Updated {pivotUpdatedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            ) : null}
            <button
              type="button"
              disabled={pivotLoading || !pivotCandidates.length}
              onClick={() => setPivotNonce((n) => n + 1)}
              title="Refresh 30m OHLC bars now (auto-refreshes every 2 min)"
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: pivotLoading ? A.textMuted : A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: 600,
                cursor: pivotLoading || !pivotCandidates.length ? "default" : "pointer",
                opacity: pivotLoading || !pivotCandidates.length ? 0.55 : 1,
              }}
            >
              ↻ Refresh
            </button>
          </div>
        </div>
      )}

      {/* EP / BGU Mode Toggle: Day-0 Live | PEG / DE Flags */}
      {scan === EP_SCAN && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.45, marginRight: 2 }}>MODE</span>
            {[
              ["live", "Day-0 Live", epLiveRows.length, "Live open gaps ≥ max(4%, 0.75× ADR) on ZVR ≥ 1.5× holding above LOD (CR ≥ 50%) — click any row to plot its LOD hard stop"],
              ["peg", "PEG / DE Flags", epPegRows.length, "Days 1–30 Post-Earnings Gap & Delayed-Entry consolidations holding their gap on drying volume (DE READY pinned at top)"],
            ].map(([k, label, count, tip]) => {
              const active = epMode === k;
              return (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => {
                    setEpModeChoice(k);
                    setSort({ k: "score", d: -1 });
                  }}
                  style={{
                    background: active ? `${EP_ACCENT}1f` : "transparent",
                    border: `1px solid ${active ? EP_ACCENT : A.border}`,
                    color: active ? EP_ACCENT : A.textDim,
                    borderRadius: 12,
                    padding: "2px 9px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <span>{label}</span>
                  <span style={{ fontFamily: MONO, fontSize: 10, opacity: 0.85 }}>{count}</span>
                </button>
              );
            })}
            {epMode === "peg" && epDeCount > 0 && (
              <button
                type="button"
                onClick={() => setEpDeOnly((v) => !v)}
                title="Show only Wiedmaier Delayed-Entry (DE READY) trigger setups"
                style={{
                  marginLeft: 4,
                  background: epDeOnly ? `${A.green}1f` : "transparent",
                  border: `1px solid ${epDeOnly ? A.green : A.border}`,
                  color: epDeOnly ? A.green : A.textDim,
                  borderRadius: 6,
                  padding: "2px 8px",
                  fontSize: 10.5,
                  fontWeight: epDeOnly ? 700 : 600,
                  cursor: "pointer",
                  fontFamily: MONO,
                }}
              >
                DE Ready ({epDeCount})
              </button>
            )}
          </div>
          <div style={{ fontSize: 10, fontFamily: MONO, color: A.textMuted }}>
            {epMode === "live"
              ? "Stop = Day Low · Actionable ≤ max(8%, 1.25× ADR)"
              : "Held gap · Retracement ≤ 50% · Vol contraction ≤ 0.75×"}
          </div>
        </div>
      )}

      {scan === PIVOT30_SCAN ? (
        !pivotCandidates.length ? (
          <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>
              {pivotUniverse === "user"
                ? "No Portfolio, Watchlist, or Flagged tickers yet."
                : "No liquid RS ≥ 90 leaders match the current filters."}
            </span>
            {pivotUniverse === "user" && (
              <button
                type="button"
                onClick={() => setPivotUniverse("both")}
                style={{
                  background: "transparent",
                  border: `1px solid ${A.border}`,
                  color: A.textDim,
                  borderRadius: 6,
                  padding: "2px 8px",
                  fontSize: 10.5,
                  cursor: "pointer",
                }}
              >
                Switch to Both
              </button>
            )}
          </div>
        ) : pivotLoading && !pivotUpdatedAt ? (
          <div style={{ fontSize: 11, color: A.textMuted, padding: "10px 2px", fontFamily: MONO }}>
            Scanning 30m pivots across {pivotCandidates.length} leaders…
          </div>
        ) : (
          <>
            {pivotShowingFallback && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "5px 9px",
                  marginBottom: 6,
                  borderRadius: 6,
                  background: A.bgRow || "rgba(148,163,184,0.08)",
                  border: `1px solid ${A.border}`,
                  fontSize: 10.5,
                  color: A.textDim,
                }}
              >
                <span>
                  No actionable 30m setups right now — showing all {pivotAllRows.length} scanned names.
                </span>
                <button
                  type="button"
                  onClick={() => setActionableOnly(false)}
                  style={{
                    background: "transparent",
                    border: `1px solid ${A.border}`,
                    color: A.text,
                    borderRadius: 5,
                    padding: "1px 7px",
                    fontSize: 10,
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  Show all
                </button>
              </div>
            )}
            <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 290px)", overflowY: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                  <tr>
                    {col("t", "Ticker", "Sort by ticker", "left")}
                    {col("score", "Setup", "30m Pivot setup state & score", "left")}
                    {col("entry", "Entry", "30m Pivot trigger price (and % distance if ARMED)")}
                    {col("stop", "Stop", "Protective stop level (swing / red-bar low)")}
                    {col("riskPct", "Risk%", "Stop risk % from entry")}
                    {col("target2R", "+2R", "2R profit target from entry & stop")}
                    {col("orRank", "OR", "Opening Range (first 30m) status", "left")}
                    {col("chg", "Live", "Live price & day % change (sort by Chg%)")}
                    {col("vsSpyImpulse", "vs SPY", "Live Intraday RS Impulse vs SPY: (Chg% − SPY%) ÷ max(ADR, 2)")}
                    {col("zvr", "ZVR", "Zanger Volume Ratio vs 10d intraday profile (falls back to EOD RVol)")}
                    {col("rs", "RS", "Relative Strength rank")}
                    {col("dv", "$Vol", "Today's dollar volume (Price × Live Volume; falls back to avg daily $vol)")}
                    {col("er", "ER", "Calendar days until next earnings report")}
                    {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                  </tr>
                </thead>
                <tbody>
                  {pivotDisplayRows.map((r) => {
                    const on = chartTicker === r.t;
                    const badgeColor = toneHex(r.tone, A);
                    const isArmed = String(r.state || "").toLowerCase().includes("arm") || r.badge === "ARMED";
                    const rMultStr = r.rMultipleNow != null && Number.isFinite(r.rMultipleNow)
                      ? `${r.rMultipleNow >= 0 ? "+" : ""}${r.rMultipleNow.toFixed(1)}R`
                      : null;
                    const orTipParts = [];
                    if (r.orh != null && r.orl != null) {
                      orTipParts.push(`ORH ${fmtPx(r.orh)} · ORL ${fmtPx(r.orl)}`);
                    }
                    if (r.fp && r.fp.p != null) {
                      orTipParts.push(`P ${fmtPx(r.fp.p)} · BC ${fmtPx(r.fp.bc)} · TC ${fmtPx(r.fp.tc)}${r.fp.bias ? ` (${r.fp.bias})` : ""}`);
                    }
                    const orTip = orTipParts.join(" | ");

                    return (
                      <tr
                        key={r.t}
                        data-nav={r.t}
                        data-nav-tf="30m"
                        className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                        onClick={() => onPivotRowClick(r.t)}
                        style={{
                          cursor: "pointer",
                          background: on ? A.bgHover : "transparent",
                          boxShadow: on ? `inset 2px 0 0 ${A.green}` : "none",
                        }}
                      >
                        <td style={std()}>
                          <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                            <FlagButton t={r.t} A={A} />
                            <WatchMiniBtn t={r.t} active={wlSet.has(r.t)} onToggle={toggleWatchlist} A={A} />
                            <span style={{ color: on ? A.green : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                            <TierMark t={r.t} />
                            <EarningsBadge s={stockMap?.[r.t]} />
                            {r.srcTag ? (
                              <span
                                title={r.srcTag === "P" ? "In Portfolio" : "In Watchlist"}
                                style={{ marginLeft: 3, fontSize: 9.5, color: A.textMuted, fontFamily: MONO }}
                              >
                                {r.srcTag}
                              </span>
                            ) : null}
                            <RslDot tip={r.rsl} A={A} />
                          </div>
                        </td>
                        <td style={std("left", { whiteSpace: "nowrap" })} title={r.setupTip || r.summary || undefined}>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <span
                              style={{
                                display: "inline-block",
                                padding: "1px 6px",
                                borderRadius: 4,
                                fontSize: 10,
                                fontWeight: 700,
                                letterSpacing: 0.25,
                                fontFamily: MONO,
                                color: badgeColor,
                                background: `${badgeColor}1f`,
                                border: `1px solid ${badgeColor}55`,
                              }}
                            >
                              {r.badge}
                            </span>
                            {rMultStr ? (
                              <span
                                style={{
                                  fontFamily: MONO,
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: r.rMultipleNow >= 0 ? A.green : A.red,
                                }}
                              >
                                {rMultStr}
                              </span>
                            ) : r.redCount > 0 ? (
                              <span
                                title={`${r.redCount} consecutive 30m red bar${r.redCount === 1 ? "" : "s"}`}
                                style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted }}
                              >
                                {r.redCount}r
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: r.entry != null ? A.text : A.textMuted, fontWeight: r.entry != null ? 600 : 400, whiteSpace: "nowrap" })}>
                          <span>{fmtPx(r.entry)}</span>
                          {isArmed && r.distToEntryPct != null && Number.isFinite(r.distToEntryPct) && (
                            <span style={{ marginLeft: 4, fontSize: 9.5, color: "#fbbf24" }}>
                              {r.distToEntryPct > 0 ? "+" : ""}{r.distToEntryPct.toFixed(1)}%
                            </span>
                          )}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                          {fmtPx(r.stop)}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: r.riskPct == null ? A.textMuted : Math.abs(r.riskPct) <= 2.5 ? A.green : Math.abs(r.riskPct) <= 4.5 ? "#fbbf24" : A.red, whiteSpace: "nowrap" })}>
                          {fmtRisk(r.riskPct)}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: r.target2R != null ? A.green : A.textMuted, whiteSpace: "nowrap" })}>
                          {fmtPx(r.target2R)}
                        </td>
                        <td style={std("left", { whiteSpace: "nowrap" })} title={orTip || undefined}>
                          {r.orInfo ? (
                            <span
                              style={{
                                display: "inline-block",
                                padding: "1px 5px",
                                borderRadius: 4,
                                fontSize: 9.5,
                                fontWeight: 700,
                                fontFamily: MONO,
                                color: r.orInfo.color,
                                background: `${r.orInfo.color}18`,
                                border: `1px solid ${r.orInfo.color}44`,
                              }}
                            >
                              {r.orInfo.label}
                            </span>
                          ) : (
                            <span style={{ color: A.textMuted, fontFamily: MONO }}>—</span>
                          )}
                        </td>
                        <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                          <span style={{ color: A.text }}>{fmtPx(r.px)}</span>{" "}
                          <span style={{ color: pc(r.chg), fontWeight: 700 }}>{pct(r.chg, 1)}</span>
                        </td>
                        <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                          <VsSpyCell spread={r.vsSpySpread} impulse={r.vsSpyImpulse} spyChg={spyChg} A={A} />
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: r.zvr == null ? A.textMuted : r.zvr >= 2 ? "#fbbf24" : r.zvr >= 1.5 ? A.green : A.textDim, fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400, whiteSpace: "nowrap" })}>
                          {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                        </td>
                        <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>
                          {r.rs ?? "—"}
                        </td>
                        <td title={r.avgDv ? `Avg daily $Vol: ${fmtDollarVol(r.avgDv)}` : undefined} style={std("right", { fontFamily: MONO, color: (r.dv ?? 0) >= 100e6 ? A.text : A.textDim, whiteSpace: "nowrap" })}>
                          {fmtDollarVol(r.dv)}
                        </td>
                        <td title={r.erTip || ""} style={std("right", { fontFamily: MONO, fontWeight: r.er != null && r.er <= 14 ? 700 : 400, color: r.er == null ? A.textMuted : r.er <= 5 ? A.red : r.er <= 14 ? "#fbbf24" : A.textMuted, whiteSpace: "nowrap" })}>
                          {r.er == null ? "—" : `${r.er}d`}
                        </td>
                        <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                          <LayerLink r={r} A={A} onLayer={onLayer} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )
      ) : scan === EP_SCAN ? (
        !epDisplayRows.length ? (
          <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>
              {epMode === "live"
                ? "No liquid Day-0 Buyable Gap-Ups or Episodic Pivots right now (gap ≥ max(4%, 0.75× ADR), ZVR ≥ 1.5×, CR ≥ 50%)."
                : "No liquid PEG / DE Flag setups match the current filters."}
            </span>
            {epMode === "live" && epPegRows.length > 0 && (
              <button
                type="button"
                onClick={() => setEpModeChoice("peg")}
                style={{
                  background: "transparent",
                  border: `1px solid ${EP_ACCENT}`,
                  color: EP_ACCENT,
                  borderRadius: 6,
                  padding: "2px 8px",
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                View {epPegRows.length} PEG / DE Flags
              </button>
            )}
          </div>
        ) : epMode === "live" ? (
          <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 290px)", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("score", "Type", "EP (≥8% gap + ≥2.5× vol or catalyst) vs BGU (Buyable Gap-Up)", "left")}
                  {col("status", "Status", "ACTIONABLE (risk to LOD ≤ max(8%, 1.25× ADR)) vs WAIT 30m", "left")}
                  {col("gapPct", "Gap%", "Open gap % vs prior close")}
                  {col("chg", "Chg%", "Live % change")}
                  {col("zvr", "ZVR", "Zanger Volume Ratio vs intraday profile")}
                  {col("cr", "CR%", "Closing / intraday range position (0–100%)")}
                  {col("stop", "LOD Stop", "Intraday Low of Day hard stop (click row to plot on chart)")}
                  {col("riskPct", "Risk%", "Distance from live price to LOD stop")}
                  {col("rs", "RS", "Relative Strength rank")}
                  {col("dv", "$Vol", "Today's dollar volume")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              </thead>
              <tbody>
                {epDisplayRows.map((r) => {
                  const on = chartTicker === r.t;
                  const typeColor = r.kind === "EP" ? EP_ACCENT : (A.cyan || "#38bdf8");
                  const statusColor = r.actionable ? A.green : "#fbbf24";
                  return (
                    <tr
                      key={r.t}
                      data-nav={r.t}
                      data-nav-tf="D"
                      className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                      onClick={() => onEpRowClick(r)}
                      title={r.catalystTip || undefined}
                      style={{
                        cursor: "pointer",
                        background: on ? A.bgHover : "transparent",
                        boxShadow: on ? `inset 2px 0 0 ${A.green}` : "none",
                      }}
                    >
                      <td style={std()}>
                        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                          <FlagButton t={r.t} A={A} />
                          <WatchMiniBtn t={r.t} active={wlSet.has(r.t)} onToggle={toggleWatchlist} A={A} />
                          <span style={{ color: on ? A.green : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                          <TierMark t={r.t} />
                          <EarningsBadge s={stockMap?.[r.t]} />
                          <RslDot tip={r.rsl} A={A} />
                        </div>
                      </td>
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "1px 6px",
                            borderRadius: 4,
                            fontSize: 10,
                            fontWeight: 700,
                            fontFamily: MONO,
                            color: typeColor,
                            background: `${typeColor}1f`,
                            border: `1px solid ${typeColor}55`,
                          }}
                        >
                          {r.kind}
                        </span>
                      </td>
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: statusColor }}>
                          {r.status}
                        </span>
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: A.green, whiteSpace: "nowrap" })}>
                        {pct(r.gapPct, 1)}
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>
                        {pct(r.chg, 1)}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: r.zvr >= 2.5 ? "#fbbf24" : A.green, fontWeight: 700, whiteSpace: "nowrap" })}>
                        {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: (r.cr ?? 0) >= 75 ? A.green : A.textDim, whiteSpace: "nowrap" })}>
                        {r.cr != null ? `${r.cr}%` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                        {fmtPx(r.stop)}
                      </td>
                      <td
                        title={r.riskAdr != null ? `${r.riskAdr.toFixed(2)}× ADR` : undefined}
                        style={std("right", { fontFamily: MONO, color: r.riskPct == null ? A.textMuted : r.actionable ? A.green : "#fbbf24", fontWeight: 600, whiteSpace: "nowrap" })}
                      >
                        {fmtRisk(r.riskPct)}
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>
                        {r.rs ?? "—"}
                      </td>
                      <td title={r.avgDv ? `Avg daily $Vol: ${fmtDollarVol(r.avgDv)}` : undefined} style={std("right", { fontFamily: MONO, color: (r.dv ?? 0) >= 100e6 ? A.text : A.textDim, whiteSpace: "nowrap" })}>
                        {fmtDollarVol(r.dv)}
                      </td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                        <LayerLink r={r} A={A} onLayer={onLayer} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 290px)", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("score", "Pattern", "DE READY (delayed-entry trigger) · Flat Top · PEG Base · EP Flag", "left")}
                  {col("gapPct", "Gap%", "Original earnings / catalyst gap %")}
                  {col("daysSince", "Days", "Trading sessions since gap day")}
                  {col("retracement", "Ret%", "% of gap retraced (lower = tighter hold)")}
                  {col("volContraction", "VolDry", "Post-gap volume ratio vs gap day (lower = tighter dry-up)")}
                  {col("deTrigger", "Trigger / Px", "Delayed-entry breakout trigger (or live price)")}
                  {col("chg", "Chg%", "Live % change")}
                  {col("zvr", "ZVR", "Zanger Volume Ratio vs intraday profile")}
                  {col("rs", "RS", "Relative Strength rank")}
                  {col("dv", "$Vol", "Today's dollar volume (falls back to avg daily $vol)")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              </thead>
              <tbody>
                {epDisplayRows.map((r) => {
                  const on = chartTicker === r.t;
                  const patColor = r.deReady ? A.green : r.pattern === "Flat Top" ? EP_ACCENT : (A.cyan || "#38bdf8");
                  return (
                    <tr
                      key={r.t}
                      data-nav={r.t}
                      data-nav-tf="D"
                      className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                      onClick={() => onEpRowClick(r)}
                      title={r.catalystTip || undefined}
                      style={{
                        cursor: "pointer",
                        background: on ? A.bgHover : "transparent",
                        boxShadow: on ? `inset 2px 0 0 ${A.green}` : "none",
                      }}
                    >
                      <td style={std()}>
                        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                          <FlagButton t={r.t} A={A} />
                          <WatchMiniBtn t={r.t} active={wlSet.has(r.t)} onToggle={toggleWatchlist} A={A} />
                          <span style={{ color: on ? A.green : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                          <TierMark t={r.t} />
                          <EarningsBadge s={stockMap?.[r.t]} />
                          <RslDot tip={r.rsl} A={A} />
                        </div>
                      </td>
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "1px 6px",
                            borderRadius: 4,
                            fontSize: 10,
                            fontWeight: 700,
                            fontFamily: MONO,
                            color: patColor,
                            background: `${patColor}1f`,
                            border: `1px solid ${patColor}55`,
                          }}
                        >
                          {r.pattern}
                        </span>
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: A.green, whiteSpace: "nowrap" })}>
                        {pct(r.gapPct, 1)}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                        {r.daysSince != null ? `${r.daysSince}d` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: r.retracement == null ? A.textMuted : r.retracement <= 10 ? A.green : r.retracement <= 25 ? A.textDim : "#fbbf24", whiteSpace: "nowrap" })}>
                        {r.retracement != null ? `${r.retracement.toFixed(1)}%` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: r.volContraction == null ? A.textMuted : r.volContraction <= 0.3 ? A.green : A.textDim, whiteSpace: "nowrap" })}>
                        {r.volContraction != null ? `${r.volContraction.toFixed(2)}×` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                        {r.deTrigger != null ? (
                          <>
                            <span style={{ color: A.text, fontWeight: 700 }}>{fmtPx(r.deTrigger)}</span>
                            {r.distToTriggerPct != null && (
                              <span style={{ marginLeft: 4, fontSize: 9.5, color: r.distToTriggerPct >= 0 ? A.green : "#fbbf24" }}>
                                {r.distToTriggerPct > 0 ? "+" : ""}{r.distToTriggerPct.toFixed(1)}%
                              </span>
                            )}
                          </>
                        ) : (
                          <span style={{ color: A.textDim }}>{fmtPx(r.px)}</span>
                        )}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: pc(r.chg), fontWeight: 700, whiteSpace: "nowrap" })}>
                        {pct(r.chg, 1)}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: r.zvr == null ? A.textMuted : r.zvr >= 2 ? "#fbbf24" : r.zvr >= 1.5 ? A.green : A.textDim, fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400, whiteSpace: "nowrap" })}>
                        {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>
                        {r.rs ?? "—"}
                      </td>
                      <td title={r.avgDv ? `Avg daily $Vol: ${fmtDollarVol(r.avgDv)}` : undefined} style={std("right", { fontFamily: MONO, color: (r.dv ?? 0) >= 100e6 ? A.text : A.textDim, whiteSpace: "nowrap" })}>
                        {fmtDollarVol(r.dv)}
                      </td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                        <LayerLink r={r} A={A} onLayer={onLayer} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : scan === INST13F_SCAN ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            {[
              ["up", "▲ Accumulating (Up)", inst13f.counts.up, A.green],
              ["down", "▼ Distributing (Down)", inst13f.counts.down, A.red],
              ["all", "All 13F", inst13f.counts.all, INST13F_ACCENT],
            ].map(([k, label, cnt, accent]) => {
              const active = instDir === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => switchInstDir(k)}
                  style={{
                    background: active ? `${accent}1f` : "transparent",
                    border: `1px solid ${active ? accent : A.border}`,
                    color: active ? accent : A.textDim,
                    borderRadius: 6,
                    padding: "3px 9px",
                    fontSize: 11,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <span>{label}</span>
                  <span style={{ fontFamily: MONO, fontSize: 10, opacity: 0.85 }}>{cnt}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setInstLeadersOnly((v) => !v)}
              title="Filter to liquid leaders (RS ≥ 80, price ≥ $5, ADV ≥ $10M)"
              style={{
                background: instLeadersOnly ? `${A.cyan || "#38bdf8"}1f` : "transparent",
                border: `1px solid ${instLeadersOnly ? (A.cyan || "#38bdf8") : A.border}`,
                color: instLeadersOnly ? (A.cyan || "#38bdf8") : A.textMuted,
                borderRadius: 6,
                padding: "3px 9px",
                fontSize: 10.5,
                fontFamily: MONO,
                fontWeight: instLeadersOnly ? 700 : 600,
                cursor: "pointer",
              }}
            >
              {instLeadersOnly ? "✓ RS 80+ Leaders" : "RS 80+ Leaders"}
            </button>
            {inst13f.quarter && (
              <span style={{ marginLeft: "auto", fontSize: 10, fontFamily: MONO, color: A.textMuted }}>
                13F Quarter: {inst13f.quarter}
              </span>
            )}
          </div>
          {!instDisplayRows.length ? (
            <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px" }}>
              No 13F tickers match these filters{instLeadersOnly ? " — try turning off RS 80+ Leaders to see all 761 filings." : "."}
            </div>
          ) : (
            <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 290px)", overflowY: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                  <tr>
                    {col("t", "Ticker", "Sort by ticker", "left")}
                    {col("netPct", "13F Net %", "QoQ net % change in total institutional shares held (13F filings)")}
                    {col("netShares", "Net Sh", "QoQ net institutional shares added or sold")}
                    {col("holders", "Funds (+New)", "Total 13F funds holding (+ new funds initiating this quarter)")}
                    {col("ownPct", "Inst%", "Total institutional ownership %")}
                    {col("udv20", "UDV 20d", "20-day Up/Down volume ratio (≥1.4 confirms live tape accumulation)")}
                    {col("pp30", "PP30", "Pocket Pivots in last 30 sessions")}
                    {col("rs", "RS")}
                    {col("chg", "Chg%")}
                    {col("layer", "Layer", "Sort by layer", "left")}
                  </tr>
                </thead>
                <tbody>
                  {instDisplayRows.map((r) => {
                    const on = chartTicker === r.t;
                    const isStrongUp = r.netPct >= 5;
                    const isStrongDn = r.netPct <= -5;
                    const netColor = r.netPct > 0 ? A.green : r.netPct < 0 ? A.red : A.textMuted;
                    const netTip = [
                      `13F ${r.quarter || ""}: ${r.netPct > 0 ? "+" : ""}${r.netPct.toFixed(2)}% net share change`,
                      r.netShares != null ? `Net shares: ${format13fShares(r.netShares)}` : null,
                      r.top10Pct != null ? `Top-10 concentration: ${r.top10Pct.toFixed(1)}%` : null,
                      r.transPct != null ? `Inst Trans: ${r.transPct > 0 ? "+" : ""}${r.transPct.toFixed(1)}%` : null,
                      r.filingDate ? `Latest filing: ${r.filingDate}` : null,
                    ].filter(Boolean).join(" · ");
                    return (
                      <tr
                        key={r.t}
                        data-nav={r.t}
                        className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                        onClick={() => onTicker(r.t)}
                        style={{
                          cursor: "pointer",
                          background: on ? A.bgHover : "transparent",
                          boxShadow: on ? `inset 2px 0 0 ${INST13F_ACCENT}` : "none",
                        }}
                      >
                        <td style={std()}>
                          <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                            <FlagButton t={r.t} A={A} />
                            <WatchMiniBtn t={r.t} active={wlSet.has(r.t)} onToggle={toggleWatchlist} A={A} />
                            <span style={{ color: on ? INST13F_ACCENT : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                            <TierMark t={r.t} />
                            <EarningsBadge s={stockMap?.[r.t]} />
                            {r.insiderCluster && (
                              <span
                                title="Form 4 Insider Cluster Buy in last 90 days"
                                style={{ marginLeft: 3, fontSize: 9, fontWeight: 800, fontFamily: MONO, color: A.cyan || "#22d3ee", border: `1px solid ${A.cyan || "#22d3ee"}66`, borderRadius: 3, padding: "0 3px" }}
                              >
                                INS
                              </span>
                            )}
                          </div>
                        </td>
                        <td title={netTip} style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                          <span
                            style={{
                              color: netColor,
                              fontWeight: isStrongUp || isStrongDn ? 800 : 700,
                              padding: isStrongUp || isStrongDn ? "1px 5px" : 0,
                              borderRadius: 4,
                              background: isStrongUp ? `${A.green}1c` : isStrongDn ? `${A.red}1c` : "transparent",
                              border: isStrongUp ? `1px solid ${A.green}55` : isStrongDn ? `1px solid ${A.red}55` : "none",
                            }}
                          >
                            {r.netPct > 0 ? "+" : ""}{r.netPct.toFixed(1)}%
                          </span>
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: netColor, whiteSpace: "nowrap" })}>
                          {format13fShares(r.netShares)}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                          {r.holders != null ? r.holders.toLocaleString() : "—"}
                          {r.newHolders > 0 && (
                            <span style={{ color: A.green, fontSize: 10, marginLeft: 3 }} title={`${r.newHolders} brand-new institutional funds initiated`}>
                              (+{r.newHolders})
                            </span>
                          )}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                          {r.ownPct != null ? `${r.ownPct.toFixed(1)}%` : "—"}
                        </td>
                        <td style={std("right", { fontFamily: MONO, fontWeight: (r.udv20 ?? 0) >= 1.4 || (r.udv20 ?? 9) <= 0.7 ? 700 : 400, color: r.udv20 == null ? A.textMuted : r.udv20 >= 1.4 ? A.green : r.udv20 <= 0.7 ? A.red : A.textDim, whiteSpace: "nowrap" })}>
                          {r.udv20 != null ? `${r.udv20.toFixed(2)}×` : "—"}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: (r.pp30 ?? 0) >= 2 ? A.green : A.textMuted, fontWeight: (r.pp30 ?? 0) >= 2 ? 700 : 400 })}>
                          {r.pp30 > 0 ? r.pp30 : "—"}
                        </td>
                        <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>
                          {r.rs ?? "—"}
                        </td>
                        <td style={std("right", { fontFamily: MONO, color: pc(r.chg), fontWeight: 700, whiteSpace: "nowrap" })}>
                          {pct(r.chg, 1)}
                        </td>
                        <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                          <LayerLink r={r} A={A} onLayer={onLayer} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : scan === ONEIL_SCAN ? (
        <OneilScannerView
          A={A}
          mode={oneilMode}
          onMode={switchOneilMode}
          modeCounts={oneilPre.counts}
          rows={oneilDisplayRows}
          decelExcluded={oneilPre.canslim.decelExcluded}
          washOverGroups={oneilPre.groups.washOverGroups}
          opts={oneilOpts}
          setOpts={setOneilOpts}
          sort={sort}
          onSort={(k) => setSort((p) => ({ k, d: p.k === k ? -p.d : (k === "t" || k === "layer" || k === "group" || k === "rankInGroup" || k === "stabRank" || k === "ageYears" ? 1 : -1) }))}
          chartTicker={chartTicker}
          onTicker={onTicker}
          onLayer={onLayer}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === CONFLUENCE_SCAN ? (
        <ConfluenceScannerView
          A={A}
          mode={confluenceMode}
          onMode={switchConfluenceMode}
          counts={confluenceCounts}
          rows={confluenceDisplayRows}
          clusters={confluenceLive.clusters}
          activeCluster={confluenceCluster}
          onSelectCluster={setConfluenceCluster}
          opts={confluenceOpts}
          setOpts={setConfluenceOpts}
          sort={sort}
          onSort={(k) => setSort((p) => ({ k, d: p.k === k ? -p.d : (k === "t" || k === "layer" || k === "theme" ? 1 : -1) }))}
          chartTicker={chartTicker}
          onTicker={onTicker}
          onLayer={onLayer}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === ATR_SCAN ? (
        <AtrAlphaScannerView
          A={A}
          mode={atrMode}
          onMode={switchAtrMode}
          lookback={atrLb}
          onLookback={setAtrLb}
          counts={atrCounts}
          rows={atrDisplayRows}
          sort={sort}
          onSort={(k) => setSort((p) => ({ k, d: p.k === k ? -p.d : (k === "t" || k === "layer" || k === "theme" || k === "groupRank" || k === "atrBelowHigh" ? 1 : -1) }))}
          chartTicker={chartTicker}
          onTicker={onTicker}
          onLayer={onLayer}
          stockMap={stockMap}
          quotes={quotes}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === ADX_SCAN ? (
        <AdxcellenceScannerView
          A={A}
          mode={adxMode}
          onMode={switchAdxMode}
          counts={adxCounts}
          rows={adxDisplayRows}
          sort={sort}
          onSort={(k) => setSort((p) => ({ k, d: p.k === k ? -p.d : (k === "t" || k === "layer" || k === "theme" || k === "riskPct" ? 1 : -1) }))}
          hydrating={adxHydrating}
          hydratedCount={adxOhlcMap.size}
          hydrateTotal={adxOhlcMap.size + (adxPre.hydrateTickers?.length || 0)}
          chartTicker={chartTicker}
          onTicker={onTicker}
          onLayer={onLayer}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === VCS_SCAN ? (
        <VcsScannerView
          A={A}
          universe={vcsUniverse}
          onUniverse={pickVcsUniverse}
          mode={vcsMode}
          onMode={pickVcsMode}
          hlOnly={vcsHlOnly}
          onToggleHlOnly={toggleVcsHlOnly}
          counts={vcsCounts}
          rows={vcsDisplayRows}
          totalCandidates={vcsCandidates.length}
          loadedCount={vcsLoadedCount}
          loading={vcsLoading}
          error={vcsErr}
          updatedAt={vcsUpdatedAt}
          onRefresh={() => setVcsNonce((n) => n + 1)}
          sort={sort}
          setSort={setSort}
          chartTicker={chartTicker}
          onRowClick={onVcsRowClick}
          onLayer={onLayer}
          onInspectGrade={setWhyEval}
          stockMap={stockMap}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === TOP_SETUPS_SCAN ? (
        <TopSetupsView
          A={A}
          data={topSetupsData}
          loading={tmlOhlcLoading}
          hydratedCount={Math.max(0, tmlOhlcMap.size - (tmlOhlcMap.has("QQQ") ? 1 : 0))}
          totalCount={Math.min(72, tmlLiveCandidates.length)}
          chartTicker={chartTicker}
          onRowClick={onTmlRowClick}
          onLayer={onLayer}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : scan === TML_SCAN ? (
        <TmlScannerView
          A={A}
          scope={tmlScope}
          onScope={pickTmlScope}
          counts={tmlData.counts}
          breadth={tmlBreadth}
          nonHealthBreadth={tmlNonHealthBreadth}
          greenOnly={tmlGreenOnly}
          onToggleGreenOnly={() => setTmlGreenOnly((v) => !v)}
          cr65Only={tmlCr65Only}
          onToggleCr65Only={() => setTmlCr65Only((v) => !v)}
          hideEr3d={tmlHideEr3d}
          onToggleHideEr3d={() => setTmlHideEr3d((v) => !v)}
          leadingEmaOnly={tmlLeadingEmaOnly}
          onToggleLeadingEmaOnly={() => setTmlLeadingEmaOnly((v) => !v)}
          emaBreadthSeries={tmlBreadthSeries}
          emaHydrating={tmlOhlcLoading}
          emaHydratedCount={Math.max(0, tmlOhlcMap.size - (tmlOhlcMap.has("QQQ") ? 1 : 0))}
          emaTotalCount={Math.min(72, tmlLiveCandidates.length)}
          themeClusters={tmlThemeClusters}
          totalClusterRows={tmlPreThemeCount}
          activeTheme={tmlTheme}
          onSelectTheme={setTmlTheme}
          rows={tmlDisplayRows}
          sort={sort}
          setSort={setSort}
          chartTicker={chartTicker}
          onRowClick={onTmlRowClick}
          onLayer={onLayer}
          onInspectGrade={setWhyEval}
          stockMap={stockMap}
          wlSet={wlSet}
          onToggleWatch={toggleWatchlist}
        />
      ) : !rows.length && scan !== "powerflag" ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "6px 2px" }}>
          {confirmedOnly && rawRows.length > 0
            ? `No names pass Confirmed Only (ZVR ≥ 1.3×, CR ≥ 75%, no squat/gap-fade flags) out of ${rawRows.length} scan hits.`
            : "No names pass right now."}
        </div>
      ) : (
        <>
          {scan === "powerflag" && (
            <PowerFlagSwimlane
              A={A}
              stockMap={stockMap}
              quotes={quotes}
              isLive={Boolean(quotes && quotes.size > 0)}
              onSelectTicker={onTicker}
            />
          )}
          {!rows.length ? (
            <div style={{ fontSize: 11, color: A.textMuted, padding: "6px 2px" }}>
              {confirmedOnly && rawRows.length > 0
                ? `No names pass Confirmed Only (ZVR ≥ 1.3×, CR ≥ 75%, no squat/gap-fade flags) out of ${rawRows.length} scan hits.`
                : "No active Power Flags pass the current filters right now — inspect recent rotations in the Swimlane above."}
            </div>
          ) : (
            <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 260px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                <th style={{ ...th(A), padding: "5px 5px", fontSize: 10 }}>Ticker</th>
                {col("gradeScore", "Score", "ThemePulse Factor Score & Percentile (P1–P99) — click any badge for full breakdown", "left")}
                {col("chg", "Chg%")}
                {col("zvr", "ZVR", "Zanger Volume Ratio vs 10d intraday profile (falls back to EOD RVol)")}
                {col("execRank", "Exec", "Intraday Execution Guardrail (VOL OK vs GAP FADE / THIN VOL / CHASE / WEAK CR) — click to sort cleanest first", "left")}
                {extra.map(([k, l, tip]) => col(k, l, tip))}
                {col("r1w", "1W")}
                {col("r1m", "1M")}
                {col("r3m", "3M")}
                {col("adr", "ADR")}
                {col("dv", "$Vol", "Today's dollar volume (Price × Live Volume; falls back to avg daily $vol)")}
                {col("off", "52wH", "% off 52-week high")}
                {col("rs", "RS")}
                {col("eps", "EPS", EPS_TIP)}
                {col("er", "ER", "Calendar days until next earnings report")}
                <th style={{ ...th(A), padding: "5px 5px", fontSize: 10 }}>Layer</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = chartTicker === r.t;
                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker(r.t)}
                    style={{
                      cursor: "pointer",
                      background: on ? A.bgHover : "transparent",
                      boxShadow: on ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={std()}>
                      <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                        <FlagButton t={r.t} A={A} />
                        <WatchMiniBtn t={r.t} active={wlSet.has(r.t)} onToggle={toggleWatchlist} A={A} />
                        <span style={{ color: on ? A.green : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                        <TierMark t={r.t} />
                        <EarningsBadge s={stockMap?.[r.t]} />
                        {r.tag ? <span title={r.tag === "L" ? "$10B+ scan" : "under-$10B scan"} style={{ marginLeft: 3, fontSize: 10, color: A.textMuted, fontFamily: MONO }}>{r.tag}</span> : null}
                        <RslDot tip={r.rsl} A={A} />
                      </div>
                    </td>
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={setWhyEval} />
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: pc(r.chg), fontWeight: 700, whiteSpace: "nowrap" })}>{pct(r.chg, 1)}</td>
                    <td style={std("right", { fontFamily: MONO, color: r.zvr == null ? A.textMuted : r.zvr >= 2 ? "#fbbf24" : r.zvr >= 1.5 ? A.green : A.textDim, fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400, whiteSpace: "nowrap" })}>
                      {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                    </td>
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <ExecFlagBadge A={A} exec={r.exec} />
                    </td>
                    {extra.map(([k, , , f]) => (
                      <td key={k} style={std("right", { fontFamily: MONO, color: A.text, whiteSpace: "nowrap" })}>{f(r)}</td>
                    ))}
                    <td style={std("right", { fontFamily: MONO, color: pc(r.r1w), whiteSpace: "nowrap" })}>{pct(r.r1w)}</td>
                    <td style={std("right", { fontFamily: MONO, color: pc(r.r1m), whiteSpace: "nowrap" })}>{pct(r.r1m)}</td>
                    <td style={std("right", { fontFamily: MONO, color: pc(r.r3m), whiteSpace: "nowrap" })}>{pct(r.r3m)}</td>
                    <td style={std("right", { fontFamily: MONO, color: (r.adr ?? 0) >= 4 ? A.cyan : A.textDim, whiteSpace: "nowrap" })}>{r.adr == null ? "—" : `${r.adr.toFixed(1)}%`}</td>
                    <td title={r.avgDv ? `Avg daily $Vol: ${fmtDollarVol(r.avgDv)}` : undefined} style={std("right", { fontFamily: MONO, color: (r.dv ?? 0) >= 100e6 ? A.text : A.textDim, whiteSpace: "nowrap" })}>{fmtDollarVol(r.dv)}</td>
                    <td style={std("right", { fontFamily: MONO, color: (r.off ?? -99) >= -5 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{pct(r.off)}</td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>{r.rs ?? "—"}</td>
                    <td title={r.epsTip || ""} style={std("right", { fontFamily: MONO, color: r.eps >= 80 ? A.green : r.eps >= 50 ? A.yellow : r.eps != null ? A.red : A.textMuted, whiteSpace: "nowrap" })}>
                      {r.eps ?? "—"}{r.epsAcc ? <span style={{ color: A.green, fontSize: 10 }}>▲</span> : null}
                    </td>
                    <td title={r.erTip || ""} style={std("right", { fontFamily: MONO, fontWeight: r.er != null && r.er <= 14 ? 700 : 400, color: r.er == null ? A.textMuted : r.er <= 5 ? A.red : r.er <= 14 ? "#fbbf24" : A.textMuted, whiteSpace: "nowrap" })}>
                      {r.er == null ? "—" : `${r.er}d`}
                    </td>
                    <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                      <LayerLink r={r} A={A} onLayer={onLayer} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
          )}
        </>
      )}
      {whyEval?.scored && (
        <WhyScoredPopover
          A={A}
          row={whyEval.scored}
          stock={whyEval.stock}
          ap={whyEval.ap}
          factorScore={whyEval.factorScore}
          factorPct={whyEval.factorPct}
          factorTip={whyEval.factorTip}
          themeClusterCount={whyEval.themeClusterCount}
          liveOn
          onClose={() => setWhyEval(null)}
          onTicker={(t) => {
            setWhyEval(null);
            onTicker?.(t);
          }}
        />
      )}
    </Card>
  );
}

export default ScannerPanel;
