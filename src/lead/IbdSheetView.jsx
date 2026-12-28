import { useEffect, useMemo, useState } from "react";
import {
  CopyTickersBtn,
  EarningsBadge,
  FlagButton,
  MONO,
  pinReason,
  scoreAPlusSetup,
  scoreZangerCandidate,
  useJson,
  useRvolProfiles,
  useScanQuotes,
} from "./core.jsx";
import { resolveGroupScoreOpts } from "./oneilMath.js";
import { ohlcStore } from "../ohlcStore.js";
import { useMarketQuality } from "../marketQualityStore.js";
import { DEFAULT_GOTO_PRESET, GOTO_STORAGE_KEY, buildGoToBriefingAnalysis, filterGoToCandidates } from "./gotoAnalysis.js";
import { buildBriefWhyPayload, useBriefWhy } from "./briefWhyClient.js";
import AiDeskNotePanel from "./AiDeskNotePanel.jsx";
import { evalScanHits } from "./scannerMath.js";
import { buildIbdCardMeta, fmtSignedPct, reconcileIbdSessionDiff } from "./ibdSheetMath.js";
import { detectOhlcLeaderSignals, scoreNextLeader } from "./nextLeadersMath.js";
import { evaluateStockFactorScore, factorScorePercentileColor } from "./liquidLeaderMath.js";
import IbdMiniChartSVG from "./IbdMiniChartSVG.jsx";

const MAX_SHEET_SIZE = 50;
const OHLC_BATCH_SIZE = 20;
const PAPER_STORAGE_KEY = "tp-ibd-paper-mode";
const MODE_STORAGE_KEY = "tp-ibd-mode";
const TF_STORAGE_KEY = "tp-ibd-tf";
const SESSION_DIFF_STORAGE_KEY = "tp-ibd-session-diff-v1";

function getEtIsoDate(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch { /* ignore */ }
  return now.toISOString().slice(0, 10);
}
const PASSTHROUGH_WHY_PRESET = {
  catTab: "all",
  baseFilter: "all",
  boFilter: null,
  only9M: false,
  onlyOrh: false,
  only30m: false,
  onlyNear52w: false,
  onlyFresh: false,
  onlyEmaStack: false,
  onlyPp: false,
  minDollarVol: 0,
  noHealth: false,
  themeFilter: null,
  excludedThemes: [],
  minAdr: null,
  minZvr: 1.0,
  minRs: 0,
  epsOnly: false,
  cleanOnly: false,
};

const SCREEN_MODES = [
  { id: "goto", label: "★ Go-To Leaders", tip: "Your saved ★ Go-To screen ranked descending by A+ Setup Score" },
  { id: "next", label: "🌱 Next Leaders", tip: "O'Neil + Minervini + David Ryan: 8/8 Trend Template, RS Blue Dot, VCP/VDU, Code 33 & Pocket Pivots" },
  { id: "bo", label: "🔥 Breakouts", tip: "Active Zanger, Stockbee 4%, Stockbee $, or Qullamaggie breakouts" },
  { id: "movers", label: "⚡ Volume Movers", tip: "Breakouts + ZVR ≥ 1.5x strong-close volume surges" },
  { id: "all", label: "📋 All Liquid (A+)", tip: "All liquid stocks ($20M+, ADR ≥ 3.5%) ranked by A+ Setup Score" },
];
const VALID_SCREEN_MODES = new Set(SCREEN_MODES.map((m) => m.id));

function readSavedGoToPreset() {
  try {
    const raw = JSON.parse(localStorage.getItem(GOTO_STORAGE_KEY) || "null");
    if (raw && typeof raw === "object") return { ...DEFAULT_GOTO_PRESET, ...raw };
  } catch { /* ignore */ }
  return DEFAULT_GOTO_PRESET;
}

function fmtPrice(v) {
  return typeof v === "number" && Number.isFinite(v) ? `$${v.toFixed(2)}` : "—";
}

function fmtChg(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(1)}%` : "";
}

function formatWeekBanner() {
  try {
    const d = new Date();
    return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }).toUpperCase();
  } catch {
    return "";
  }
}

export default function IbdSheetView({
  A,
  stockMap = {},
  tickerLayer = {},
  layers = [],
  themes = [],
  tiers,
  indexQuotes = {},
  onTicker,
  chartTicker,
  chartOpen = false,
  onToggleChart,
}) {
  const [screenMode, setScreenMode] = useState(() => {
    try {
      const saved = localStorage.getItem(MODE_STORAGE_KEY);
      if (saved && VALID_SCREEN_MODES.has(saved)) return saved;
    } catch { /* ignore */ }
    return "goto";
  });
  const [timeframe, setTimeframe] = useState(() => {
    try {
      const saved = localStorage.getItem(TF_STORAGE_KEY);
      if (saved === "1d" || saved === "1wk") return saved;
    } catch { /* ignore */ }
    return "1d";
  }); // "1d" (default per preference) | "1wk"
  const [themeFilter, setThemeFilter] = useState("");
  const [onlyNewToday, setOnlyNewToday] = useState(false);
  const [sort, setSort] = useState(() => ({
    k: screenMode === "next" ? "nlScore" : "aPlusScore",
    d: -1,
  }));
  const [listOpenWithChart, setListOpenWithChart] = useState(false);

  const selectScreenMode = (id) => {
    if (!VALID_SCREEN_MODES.has(id)) return;
    setScreenMode(id);
    setSort({ k: id === "next" ? "nlScore" : "aPlusScore", d: -1 });
    try { localStorage.setItem(MODE_STORAGE_KEY, id); } catch { /* ignore */ }
  };

  const selectTimeframe = (id) => {
    if (id !== "1d" && id !== "1wk") return;
    setTimeframe(id);
    try { localStorage.setItem(TF_STORAGE_KEY, id); } catch { /* ignore */ }
  };

  // Allow Cmd+K Command Palette to open the side chart when jumping to a ticker from IBD SHEET
  useEffect(() => {
    const onOpen = () => {
      if (!chartOpen && onToggleChart) onToggleChart(true);
    };
    window.addEventListener("tp-ibd-open-chart", onOpen);
    return () => window.removeEventListener("tp-ibd-open-chart", onOpen);
  }, [chartOpen, onToggleChart]);
  const { data: whyData, usage: whyUsage, locked: whyLocked, loading: whyLoading, error: whyError, updatedAt: whyUpdatedAt, run: runBriefWhy } = useBriefWhy();
  const [whyOpen, setWhyOpen] = useState(true);
  const { data: mq } = useMarketQuality(true);
  const [paperMode, setPaperMode] = useState(() => {
    try {
      const v = localStorage.getItem(PAPER_STORAGE_KEY);
      return v === "1" || v === "true";
    } catch {
      return false;
    }
  });
  const [barsMap, setBarsMap] = useState({});
  const [loadingBars, setLoadingBars] = useState(false);

  const togglePaper = () => {
    setPaperMode((prev) => {
      const next = !prev;
      try { localStorage.setItem(PAPER_STORAGE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const profiles = useRvolProfiles();
  const rsRot = useJson("/data/rs_rotation.json");
  const goToPreset = useMemo(() => readSavedGoToPreset(), []);

  // Pre-filter candidate universe (liquid, non-pinned) before live quote overlay
  const poolTickers = useMemo(() => {
    const out = [];
    for (const [t, s] of Object.entries(stockMap || {})) {
      if (!s?.ticker || !(s.close > 0) || pinReason(s)) continue;
      if ((s.avg_dollar_vol_raw ?? 0) < 15e6) continue;
      if ((s.adr20 ?? s.adr_pct ?? 0) < 2.5) continue;
      out.push(t);
    }
    return out;
  }, [stockMap]);

  const { quotes, at } = useScanQuotes(poolTickers, poolTickers.length > 0);

  // Score universe and apply selected screen mode
  const allRanked = useMemo(() => {
    const now = new Date();
    const hasLive = Boolean(quotes && quotes.size > 0);
    const scored = [];
    for (const t of poolTickers) {
      const s = stockMap?.[t];
      if (!s) continue;
      const q = hasLive ? (quotes.get(t) || null) : null;
      const layer = tickerLayer?.[t] || null;
      const tier = tiers?.leaders?.has(t) ? "lead" : tiers?.emerging?.has(t) ? "emerg" : null;
      const res = scoreZangerCandidate({ s, q, layer, tier, profiles, now, unfiltered: true });
      if (res) {
        res.inAdr5Liq = Boolean(evalScanHits(s, q, res.zvr)?.adr5liq);
        scored.push(res);
      }
    }

    let matched;
    if (screenMode === "goto") {
      matched = filterGoToCandidates(scored, { preset: goToPreset, stockMap, tickerLayer });
    } else if (screenMode === "next") {
      matched = [];
      for (const r of scored) {
        const s = stockMap?.[r.ticker];
        const nl = scoreNextLeader(r, s, tickerLayer?.[r.ticker] || null, now);
        if (nl.qualifies) {
          matched.push({ ...r, nlScore: nl.score, nlTags: nl.tags, nlTip: nl.tip });
        }
      }
    } else if (screenMode === "bo") {
      matched = scored.filter((r) => r.isBreakout && (r.avgDollarVol ?? 0) >= 20e6);
    } else if (screenMode === "movers") {
      matched = scored.filter((r) => (r.isBreakout || r.qualifiesZanger) && (r.avgDollarVol ?? 0) >= 20e6);
    } else {
      matched = scored.filter((r) => (r.avgDollarVol ?? 0) >= 20e6 && (r.adr ?? 0) >= 3.5);
    }

    const themeClusterCounts = new Map();
    for (const r of matched) {
      if ((r.chg ?? 0) > 0 && r.theme && r.theme !== "—") {
        themeClusterCounts.set(r.theme, (themeClusterCounts.get(r.theme) || 0) + 1);
      }
    }

    const enriched = matched.map((r) => {
      const clusterN = r.theme ? (themeClusterCounts.get(r.theme) || 0) : 0;
      const grpOpts = resolveGroupScoreOpts(r.ticker, { stockMap, rsLayers: rsRot?.layers, layerObj: tickerLayer?.[r.ticker] });
      const ap = scoreAPlusSetup(r, { themeClusterCount: clusterN, ...grpOpts });
      const fsEval = evaluateStockFactorScore({
        s: stockMap?.[r.ticker],
        q: quotes?.[r.ticker] || null,
        layer: tickerLayer?.[r.ticker] || null,
        stockMap,
        tickerLayer,
        bars: ohlcStore.getCached(r.ticker, "1d"),
        zvr: r.zvr ?? null,
      });
      return {
        ...r,
        aPlusScore: fsEval?.score ?? ap.score,
        grade: ap.grade,
        aPlusTip: fsEval?.tip || ap.tip,
        factorScore: fsEval?.score ?? null,
        factorPct: fsEval?.pct ?? null,
        factorTip: fsEval?.tip || "",
      };
    });

    enriched.sort((a, b) =>
      (screenMode === "next" ? ((b.nlScore ?? 0) - (a.nlScore ?? 0)) : 0)
      || (b.aPlusScore - a.aPlusScore)
      || ((b.rs ?? 0) - (a.rs ?? 0))
      || ((b.chg ?? -999) - (a.chg ?? -999))
      || a.ticker.localeCompare(b.ticker)
    );

    return enriched;
  }, [poolTickers, stockMap, tickerLayer, tiers, profiles, rsRot, quotes, screenMode, goToPreset]);

  // Theme dropdown options from current ranked list
  const themeCounts = useMemo(() => {
    const map = new Map();
    for (const r of allRanked) {
      if (r.theme && r.theme !== "—") map.set(r.theme, (map.get(r.theme) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [allRanked]);

  // Track brand-new entrants vs prior session snapshot per screen mode
  const top50TickersKey = useMemo(
    () => allRanked.slice(0, MAX_SHEET_SIZE).map((r) => r.ticker).join(","),
    [allRanked]
  );

  const sessionDiff = useMemo(() => {
    const tickers = top50TickersKey ? top50TickersKey.split(",") : [];
    const sessionDate = getEtIsoDate();
    let stored = {};
    try {
      stored = JSON.parse(localStorage.getItem(SESSION_DIFF_STORAGE_KEY) || "{}") || {};
    } catch { stored = {}; }
    return reconcileIbdSessionDiff(stored, { mode: screenMode, sessionDate, tickers });
  }, [screenMode, top50TickersKey]);

  useEffect(() => {
    if (!top50TickersKey) return;
    try {
      localStorage.setItem(SESSION_DIFF_STORAGE_KEY, JSON.stringify(sessionDiff.nextStore));
    } catch { /* ignore */ }
  }, [sessionDiff, top50TickersKey]);

  // Reset onlyNewToday if switching to a mode without a prior baseline
  useEffect(() => {
    if (!sessionDiff.hasBaseline && onlyNewToday) setOnlyNewToday(false);
  }, [sessionDiff.hasBaseline, onlyNewToday]);

  const filteredRanked = useMemo(() => {
    let base = themeFilter ? allRanked.filter((r) => r.theme === themeFilter) : allRanked;
    if (onlyNewToday && sessionDiff.hasBaseline) {
      base = base.filter((r) => sessionDiff.newTickers.has(r.ticker));
    }
    return base;
  }, [allRanked, themeFilter, onlyNewToday, sessionDiff]);

  const sortedCards = useMemo(() => {
    const now = new Date();
    const cards = filteredRanked.map((row, idx) =>
      buildIbdCardMeta({
        rank: idx + 1,
        row,
        s: stockMap?.[row.ticker] || {},
        layer: tickerLayer?.[row.ticker] || null,
        now,
      })
    );
    const { k, d } = sort;
    const defaultKey = screenMode === "next" ? "nlScore" : "aPlusScore";
    if (k && (k !== defaultKey || d !== -1)) {
      cards.sort((a, b) => {
        const va = a[k];
        const vb = b[k];
        if (va == null && vb == null) return a.rank - b.rank;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (typeof va === "string" || typeof vb === "string") {
          return String(va).localeCompare(String(vb)) * d || a.ticker.localeCompare(b.ticker);
        }
        return (va - vb) * d || (b.aPlusScore - a.aPlusScore) || a.ticker.localeCompare(b.ticker);
      });
    }
    return cards.map((c, idx) => ({ ...c, rank: idx + 1 }));
  }, [filteredRanked, stockMap, tickerLayer, sort, screenMode]);

  const pageCards = useMemo(
    () => sortedCards.slice(0, MAX_SHEET_SIZE),
    [sortedCards]
  );

  const ibdWhyAnalysis = useMemo(() => {
    if (!filteredRanked.length) return null;
    return buildGoToBriefingAnalysis({
      allScored: filteredRanked,
      preset: PASSTHROUGH_WHY_PRESET,
      stockMap,
      tickerLayer,
      layers,
      themes,
      maxLeaders: 12,
      maxClusters: 6,
    });
  }, [filteredRanked, stockMap, tickerLayer, layers, themes]);

  const analyzedMoverCount = useMemo(() => {
    const map = whyData?.movers || {};
    return pageCards.filter((c) => Boolean(map[c.ticker])).length;
  }, [whyData, pageCards]);
  const needsAll50Upgrade = Boolean(whyData) && pageCards.length > 20 && analyzedMoverCount < Math.floor(pageCards.length * 0.7);

  const triggerIbdWhy = (force = false) => {
    if (whyLocked && (force || !whyData)) return;
    setWhyOpen(true);
    const idxChg = (sym) => {
      const q = indexQuotes?.[sym];
      const v = q?.change ?? q?.changePercent ?? null;
      return typeof v === "number" && Number.isFinite(v) ? +v.toFixed(2) : null;
    };
    const parseMqNum = (val) => {
      if (typeof val === "number" && Number.isFinite(val)) return val;
      if (typeof val === "string") {
        const n = parseFloat(val);
        if (Number.isFinite(n)) return n;
      }
      return null;
    };
    const tape = Array.isArray(mq?.tape) ? mq.tape : [];
    const tapePx = (sym) => parseMqNum(tape.find((t) => t?.ticker === sym)?.price);
    const vixPx = tapePx("VIX")
      ?? parseMqNum(mq?.scores?.volatility?.details?.vix_level?.value)
      ?? parseMqNum(mq?.macro?.vix?.price)
      ?? parseMqNum(mq?.quotes?.VIX?.price);
    const tnxPx = tapePx("TNX")
      ?? parseMqNum(mq?.scores?.macro?.details?.yield_10y?.value)
      ?? parseMqNum(mq?.macro?.tnx?.price)
      ?? parseMqNum(mq?.quotes?.TNX?.price);
    const mqScore = parseMqNum(mq?.total) ?? parseMqNum(mq?.score);
    const macro = {
      spy: idxChg("SPY"),
      qqq: idxChg("QQQ"),
      iwm: idxChg("IWM"),
      vix: vixPx !== null ? +vixPx.toFixed(2) : null,
      us10y: tnxPx !== null ? +tnxPx.toFixed(2) : null,
      decision: mq?.decision || null,
      score: mqScore !== null ? Math.round(mqScore) : null,
    };
    const pageMovers = pageCards.map((c) => ({
      ...c,
      topHeadline: stockMap?.[c.ticker]?._newsPipe?.[0]?.title || stockMap?.[c.ticker]?._newsPipe?.[0]?.headline || null,
    }));
    runBriefWhy(buildBriefWhyPayload({
      date: new Date().toISOString().slice(0, 10),
      session: "intraday",
      macro,
      analysis: ibdWhyAnalysis,
      pageMovers,
      force,
    }));
  };

  const visibleTickersKey = useMemo(
    () => pageCards.map((c) => c.ticker).join(","),
    [pageCards]
  );

  // Stream OHLC bars for all visible cards (up to 50) via shared bounded LRU ohlcStore (concurrency 2)
  useEffect(() => {
    if (!visibleTickersKey) return undefined;
    let alive = true;
    const tks = visibleTickersKey.split(",").filter(Boolean);
    const initial = {};
    const missing = [];
    for (const tk of tks) {
      const hit = ohlcStore.getCached(tk, timeframe);
      if (hit) {
        initial[`${timeframe}:${tk}`] = hit;
      } else {
        missing.push(tk);
      }
    }
    if (Object.keys(initial).length) {
      setBarsMap((prev) => ({ ...prev, ...initial }));
    }
    if (!missing.length) {
      setLoadingBars(false);
      return () => { alive = false; };
    }
    const ac = new AbortController();
    setLoadingBars(true);
    ohlcStore
      .fetchBatch(missing, timeframe, {
        chunkSize: OHLC_BATCH_SIZE,
        concurrency: 2,
        signal: ac.signal,
        onChunk: (chunkBars) => {
          if (!alive || ac.signal.aborted) return;
          const patch = {};
          for (const [tk, bars] of Object.entries(chunkBars)) {
            patch[`${timeframe}:${tk}`] = bars;
          }
          setBarsMap((prev) => ({ ...prev, ...patch }));
        },
      })
      .catch(() => { /* ignore aborted or transient network errors */ })
      .finally(() => {
        if (alive) setLoadingBars(false);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [visibleTickersKey, timeframe]);

  // Classic IBD Newspaper Print vs Active ThemePulse palette
  const P = paperMode
    ? {
        sheetBg: "#f9f8f4",
        cardBg: "#ffffff",
        mastheadBg: "#0a3970",
        mastheadText: "#ffffff",
        mastheadSub: "#cbd5e1",
        ink: "#0f172a",
        inkDim: "#334155",
        inkMuted: "#64748b",
        rule: "#cbd5e1",
        ruleStrong: "#0f172a",
        accent: "#0a3970",
        green: "#15803d",
        red: "#b91c1c",
        cyan: "#0369a1",
        amber: "#b45309",
        selectedBg: "#eff6ff",
        selectedBorder: "#1d4ed8",
        serif: "'Georgia', 'Times New Roman', serif",
      }
    : {
        sheetBg: A.bgCard,
        cardBg: A.bg,
        mastheadBg: "linear-gradient(135deg, #0b3366 0%, #102a4c 100%)",
        mastheadText: "#f8fafc",
        mastheadSub: "#94a3b8",
        ink: A.text,
        inkDim: A.textDim,
        inkMuted: A.textMuted,
        rule: A.border,
        ruleStrong: A.borderLight || A.border,
        accent: A.cyan,
        green: A.green,
        red: A.red,
        cyan: A.cyan,
        amber: "#f59e0b",
        selectedBg: A.bgHover,
        selectedBorder: A.green,
        serif: "'Georgia', 'Times New Roman', serif",
      };

  const scoreTone = (c) => factorScorePercentileColor(c.factorScore, c.factorPct, { green: P.green, cyan: P.cyan, red: P.red, textDim: P.inkDim, textMuted: P.inkMuted });
  const pctColor = (v) => (typeof v !== "number" ? P.inkMuted : v >= 0 ? P.green : P.red);

  const toggleSort = (k, textDefault = false) => {
    setSort((prev) => ({
      k,
      d: prev.k === k ? -prev.d : (textDefault ? 1 : -1),
    }));
  };
  const sortTh = (k, label, align = "right", tip = "", textDefault = false) => {
    const active = sort.k === k;
    return (
      <th
        key={k}
        title={tip ? `${tip} · click to sort` : `Sort by ${label}`}
        onClick={() => toggleSort(k, textDefault)}
        style={{
          textAlign: align,
          padding: align === "left" ? "3px 3px" : "3px 2px",
          cursor: "pointer",
          userSelect: "none",
          whiteSpace: "nowrap",
          color: active ? P.ink : P.inkMuted,
          fontWeight: active ? 900 : 700,
        }}
      >
        {label}{active ? (sort.d < 0 ? "▾" : "▴") : ""}
      </th>
    );
  };

  const selectTicker = (tk) => {
    if (!tk) return;
    onTicker && onTicker(tk);
    if (!chartOpen && onToggleChart) onToggleChart(true);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Top Toolbar */}
      <div
        className="tp-ibd-toolbar"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          padding: "8px 12px",
          background: A.bgCard,
          border: `1px solid ${A.border}`,
          borderRadius: 10,
        }}
      >
        {/* Screen source */}
        <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
          {SCREEN_MODES.map((m) => {
            const on = screenMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                title={m.tip}
                onClick={() => selectScreenMode(m.id)}
                style={{
                  background: on ? (m.id === "goto" ? "rgba(251,191,36,0.16)" : A.glowGreen) : "transparent",
                  border: `1px solid ${on ? (m.id === "goto" ? "#fbbf24" : A.green) : A.border}`,
                  color: on ? (m.id === "goto" ? "#fbbf24" : A.green) : A.textDim,
                  borderRadius: 6,
                  padding: "3px 9px",
                  fontSize: 11,
                  fontWeight: on ? 700 : 600,
                  cursor: "pointer",
                }}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {/* Theme filter */}
        <select
          value={themeFilter}
          onChange={(e) => setThemeFilter(e.target.value)}
          style={{
            background: A.bg,
            color: A.text,
            border: `1px solid ${themeFilter ? A.cyan : A.border}`,
            borderRadius: 6,
            padding: "3px 7px",
            fontSize: 11,
            fontFamily: MONO,
          }}
        >
          <option value="">All Themes ({allRanked.length})</option>
          {themeCounts.map(([th, cnt]) => (
            <option key={th} value={th}>{th} ({cnt})</option>
          ))}
        </select>

        {/* New Today session diff toggle */}
        <button
          type="button"
          disabled={!sessionDiff.hasBaseline}
          onClick={() => setOnlyNewToday((v) => !v)}
          title={sessionDiff.hasBaseline
            ? `Show only brand-new entrants vs ${sessionDiff.prevDate} (${sessionDiff.newTickers.size} new in top ${MAX_SHEET_SIZE})`
            : "Today's top-50 baseline saved — highlights brand-new entrants automatically on next session"}
          style={{
            background: onlyNewToday ? "rgba(52,211,153,0.18)" : "transparent",
            border: `1px solid ${onlyNewToday ? "#34d399" : A.border}`,
            color: onlyNewToday ? "#34d399" : sessionDiff.hasBaseline ? A.textDim : A.textMuted,
            borderRadius: 6,
            padding: "3px 8px",
            fontSize: 11,
            fontWeight: onlyNewToday ? 700 : 600,
            fontFamily: MONO,
            cursor: sessionDiff.hasBaseline ? "pointer" : "default",
            opacity: sessionDiff.hasBaseline ? 1 : 0.7,
            whiteSpace: "nowrap",
          }}
        >
          {sessionDiff.hasBaseline ? `New Today (${sessionDiff.newTickers.size})` : "New Today · saved"}
        </button>

        {/* Daily | Weekly toggle */}
        <div
          style={{
            display: "inline-flex",
            borderRadius: 6,
            overflow: "hidden",
            border: `1px solid ${A.border}`,
          }}
        >
          {[
            ["1d", "Daily (21e/50d)"],
            ["1wk", "Weekly (10w)"],
          ].map(([id, lbl]) => {
            const on = timeframe === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectTimeframe(id)}
                style={{
                  background: on ? "rgba(56,189,248,0.18)" : "transparent",
                  border: "none",
                  color: on ? A.cyan : A.textDim,
                  padding: "3px 9px",
                  fontSize: 11,
                  fontWeight: on ? 700 : 600,
                  cursor: "pointer",
                }}
              >
                {lbl}
              </button>
            );
          })}
        </div>

        {/* Right controls: Analyze Why, Paper Mode, Chart Drawer toggle, Copy, Print */}
        <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            disabled={whyLoading || pageCards.length === 0 || ((!whyData || needsAll50Upgrade) && whyLocked && !whyData)}
            onClick={() => {
              if (!whyData) {
                triggerIbdWhy(false);
              } else if (needsAll50Upgrade && !whyLocked) {
                triggerIbdWhy(true);
              } else {
                setWhyOpen((v) => !v);
              }
            }}
            title={whyData
              ? (needsAll50Upgrade && !whyLocked
                ? `Only ${analyzedMoverCount}/${pageCards.length} movers analyzed — click to analyze all ${pageCards.length} (${whyUsage?.remaining ?? 3}/${whyUsage?.limit ?? 3} runs left today)`
                : (whyOpen
                  ? "Hide saved AI Desk Note (stays saved until next refresh)"
                  : "Show saved AI Desk Note (stays saved until next refresh)"))
              : (whyLocked
                ? `Daily lockout active (${whyUsage?.used ?? 3}/${whyUsage?.limit ?? 3} runs used today) — resets at midnight ET`
                : `Run on-demand Gemini + Google Search synthesis for all ${pageCards.length} movers (${whyUsage?.remaining ?? 3}/${whyUsage?.limit ?? 3} runs left today)`)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              background: !whyData && whyLocked
                ? "rgba(245,158,11,0.12)"
                : whyData && whyOpen
                  ? "rgba(168,85,247,0.22)"
                  : "rgba(168,85,247,0.12)",
              border: `1px solid ${!whyData && whyLocked ? "rgba(245,158,11,0.45)" : whyData && whyOpen ? "#c084fc" : "rgba(168,85,247,0.5)"}`,
              color: !whyData && whyLocked ? "#f59e0b" : "#c084fc",
              borderRadius: 6,
              padding: "3px 9px",
              fontSize: 11,
              fontWeight: 700,
              cursor: whyLoading ? "wait" : (pageCards.length === 0 || (!whyData && whyLocked)) ? "not-allowed" : "pointer",
              opacity: pageCards.length === 0 ? 0.5 : 1,
              whiteSpace: "nowrap",
            }}
          >
            {whyLoading
              ? `✨ Analyzing ${pageCards.length}…`
              : !whyData
                ? (whyLocked ? `🔒 Limit ${whyUsage?.used ?? 3}/${whyUsage?.limit ?? 3}` : `✨ Analyze All ${pageCards.length} (${whyUsage?.remaining ?? 3}/${whyUsage?.limit ?? 3})`)
                : needsAll50Upgrade && !whyLocked
                  ? `✨ Analyze All ${pageCards.length} (${whyUsage?.remaining ?? 3} left)`
                  : (whyOpen ? "✨ AI Note ▴" : "✨ AI Note ▾")}
          </button>
          <button
            type="button"
            onClick={togglePaper}
            title="Switch between ThemePulse theme and classic IBD print newspaper styling"
            style={{
              background: paperMode ? "#0a3970" : "transparent",
              border: `1px solid ${paperMode ? "#0a3970" : A.border}`,
              color: paperMode ? "#ffffff" : A.textDim,
              borderRadius: 6,
              padding: "3px 9px",
              fontSize: 11,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            📰 {paperMode ? "Paper Mode ON" : "Paper Mode"}
          </button>
          {chartOpen && (
            <button
              type="button"
              onClick={() => setListOpenWithChart((v) => !v)}
              title={listOpenWithChart ? "Collapse ranked list table while chart is open" : "Expand ranked 1–50 list table above cards"}
              style={{
                background: listOpenWithChart ? "rgba(56,189,248,0.16)" : "transparent",
                border: `1px solid ${listOpenWithChart ? A.cyan : A.border}`,
                color: listOpenWithChart ? A.cyan : A.textDim,
                borderRadius: 6,
                padding: "3px 9px",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {listOpenWithChart ? "Hide List" : "Show List"}
            </button>
          )}
          {onToggleChart && (
            <button
              type="button"
              onClick={() => onToggleChart(!chartOpen)}
              title={chartOpen ? "Hide side chart for full-width IBD spread" : "Open side chart drawer"}
              style={{
                background: chartOpen ? "rgba(34,197,94,0.14)" : "transparent",
                border: `1px solid ${chartOpen ? A.green : A.border}`,
                color: chartOpen ? A.green : A.textDim,
                borderRadius: 6,
                padding: "3px 9px",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {chartOpen ? `Chart: ${chartTicker} ✕` : "Show Chart"}
            </button>
          )}
          <CopyTickersBtn A={A} tickers={pageCards.map((c) => c.ticker)} label={`Copy ${pageCards.length}`} />
          <button
            type="button"
            onClick={() => { try { window.print(); } catch { /* ignore */ } }}
            title="Print this IBD Sheet page"
            style={{
              background: "transparent",
              border: `1px solid ${A.border}`,
              color: A.textDim,
              borderRadius: 6,
              padding: "3px 8px",
              fontSize: 11,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            🖨 Print
          </button>
        </div>
      </div>

      {/* AI Desk Note (Macro Takeaway + Theme Clusters + Standouts + Sources) */}
      {(whyOpen || whyLoading || whyError) && (
        <AiDeskNotePanel
          A={A}
          data={whyData}
          usage={whyUsage}
          locked={whyLocked}
          loading={whyLoading}
          error={whyError}
          updatedAt={whyUpdatedAt}
          compact={false}
          paper={paperMode}
          clustersMeta={ibdWhyAnalysis?.themeClusters || null}
          onTicker={selectTicker}
          onThemeClick={(t) => setThemeFilter((prev) => (prev === t ? "" : t))}
          activeTheme={themeFilter}
          onRefresh={() => triggerIbdWhy(true)}
          onClose={() => setWhyOpen(false)}
        />
      )}

      {/* Main IBD 50 Newspaper Spread */}
      {pageCards.length === 0 ? (
        <div
          style={{
            padding: 24,
            background: A.bgCard,
            border: `1px solid ${A.border}`,
            borderRadius: 10,
            color: A.textMuted,
            fontSize: 12,
          }}
        >
          No stocks match this screen/theme filter. Try switching to <strong>All Liquid (A+)</strong> or clearing the theme filter.
        </div>
      ) : (
        <div
          style={{
            background: P.sheetBg,
            color: P.ink,
            border: `1px solid ${P.rule}`,
            borderRadius: paperMode ? 4 : 10,
            padding: 14,
            boxShadow: paperMode ? "0 4px 24px rgba(0,0,0,0.22)" : "none",
          }}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: chartOpen ? "1fr" : "minmax(390px, 460px) 1fr",
              gap: 16,
              alignItems: "start",
            }}
          >
            {/* ── LEFT COLUMN: IBD 50 MASTHEAD + STICKY SCROLLABLE 1–50 LEADERBOARD ── */}
            {(!chartOpen || listOpenWithChart) && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 10,
                minWidth: 0,
                ...(chartOpen
                  ? { maxHeight: 360, overflowY: "auto", paddingRight: 4, borderBottom: `1px solid ${P.rule}`, paddingBottom: 10 }
                  : { position: "sticky", top: 56, maxHeight: "calc(100vh - 72px)", overflowY: "auto", paddingRight: 4 }),
              }}
            >
              {/* Deep Navy Masthead Block (compact mode hides giant masthead when side chart is open) */}
              {!chartOpen && (
              <div
                style={{
                  background: P.mastheadBg,
                  color: P.mastheadText,
                  padding: "16px 14px",
                  borderRadius: paperMode ? 2 : 8,
                  textAlign: "center",
                }}
              >
                <div
                  style={{
                    fontFamily: P.serif,
                    fontSize: 34,
                    fontWeight: 900,
                    letterSpacing: 1.5,
                    lineHeight: 1.0,
                  }}
                >
                  THEMEPULSE
                </div>
                <div
                  style={{
                    fontFamily: P.serif,
                    fontSize: 44,
                    fontWeight: 900,
                    lineHeight: 0.98,
                    marginTop: 2,
                  }}
                >
                  50
                </div>
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 10,
                    letterSpacing: 1.1,
                    textTransform: "uppercase",
                    color: P.mastheadSub,
                    fontFamily: MONO,
                  }}
                >
                  {SCREEN_MODES.find((m) => m.id === screenMode)?.label.replace(/^[^\w★]+/, "")}
                  {themeFilter ? ` · ${themeFilter}` : ""}
                  {at ? " · LIVE" : ""}
                </div>
              </div>
              )}

              {/* Ranked Companies Table (1–15 / 16–30) */}
              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    borderBottom: `2px solid ${P.ruleStrong}`,
                    paddingBottom: 3,
                    marginBottom: 2,
                  }}
                >
                  <span style={{ fontSize: 10, fontWeight: 900, letterSpacing: 0.8, textTransform: "uppercase", color: P.ink }}>
                    COMPANIES 1–{pageCards.length}
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 9.5, fontFamily: MONO, color: P.inkMuted }}>
                      {filteredRanked.length} matched
                    </span>
                    {chartOpen && (
                      <button
                        type="button"
                        onClick={() => setListOpenWithChart(false)}
                        style={{
                          background: "transparent",
                          border: `1px solid ${P.rule}`,
                          color: P.inkDim,
                          borderRadius: 5,
                          padding: "1px 7px",
                          fontSize: 9.5,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        Hide List
                      </button>
                    )}
                  </span>
                </div>

                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10 }}>
                    <thead style={{ position: "sticky", top: 0, background: P.sheetBg, zIndex: 1 }}>
                      <tr style={{ borderBottom: `1px solid ${P.ruleStrong}`, color: P.inkMuted, fontSize: 8.2, textTransform: "uppercase" }}>
                        <th
                          title="Reset sort to default ranking"
                          onClick={() => setSort({ k: screenMode === "next" ? "nlScore" : "aPlusScore", d: -1 })}
                          style={{ textAlign: "left", padding: "3px 2px", cursor: "pointer", userSelect: "none" }}
                        >
                          Rk
                        </th>
                        {sortTh("company", "Company", "left", "Sort alphabetically by company", true)}
                        {sortTh("chg", "Day%", "right", "Daily % change")}
                        {sortTh("fromOpen", "Opn%", "right", "Intraday gain/loss from today's open")}
                        {sortTh("thrust", "Thr", "right", "ADR-adjusted Stock Thrust: (Chg% ÷ ADR%) × ZVR")}
                        {sortTh("zvr", "ZVR", "right", "Zanger Volume Ratio vs 10d intraday volume profile")}
                        {screenMode === "next"
                          ? sortTh("nlScore", "NL", "right", "Next Leader Score (0–100): Trend Template + RS Blue Dot + VCP/VDU + Code 33 + Pocket Pivots")
                          : sortTh("aPlusScore", "Score", "right", "ThemePulse Factor Score & Percentile (P1–P99)")}
                        {sortTh("epsRating", "EPS", "right", "EPS Rating")}
                        {sortTh("rsRank", "RS", "right", "Relative Strength Rank")}
                        {sortTh("lastQtrEps", "Qtr", "right", "Last Quarter EPS YoY %")}
                        {sortTh("lastQtrSales", "Sls", "right", "Last Quarter Sales YoY %")}
                      </tr>
                    </thead>
                    <tbody>
                      {pageCards.map((c) => {
                        const selected = chartTicker === c.ticker;
                        return (
                          <tr
                            key={c.ticker}
                            data-nav={c.ticker}
                            onClick={() => selectTicker(c.ticker)}
                            style={{
                              cursor: "pointer",
                              borderBottom: `1px solid ${P.rule}`,
                              background: selected ? P.selectedBg : "transparent",
                            }}
                          >
                            <td
                              style={{
                                padding: "4px 2px",
                                fontFamily: P.serif,
                                fontSize: 14,
                                fontWeight: 700,
                                color: P.inkDim,
                                verticalAlign: "top",
                                width: 20,
                              }}
                            >
                              {c.rank}
                            </td>
                            <td style={{ padding: "4px 3px", verticalAlign: "top", minWidth: 108 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 3, lineHeight: 1.2 }}>
                                {c.isIpo5y && (
                                  <span title="IPO within past 5 years" style={{ fontSize: 9, color: P.accent }}>▸</span>
                                )}
                                <strong style={{ color: P.ink, fontSize: 10.2 }}>
                                  {c.company.length > 16 ? `${c.company.slice(0, 15)}…` : c.company}
                                </strong>
                                <span style={{ fontFamily: MONO, fontSize: 9.2, color: P.inkMuted, fontWeight: 700 }}>
                                  {c.ticker}
                                </span>
                                <EarningsBadge badge={c.erBadge} paper={paperMode} />
                              </div>
                              <div
                                style={{
                                  fontSize: 8.8,
                                  color: whyData?.movers?.[c.ticker] ? P.inkDim : P.inkMuted,
                                  lineHeight: 1.25,
                                  marginTop: 1,
                                }}
                                title={whyData?.movers?.[c.ticker] || c.blurb}
                              >
                                {whyData?.movers?.[c.ticker] || c.blurb}
                              </div>
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, fontWeight: 700, color: pctColor(c.chg), verticalAlign: "top", whiteSpace: "nowrap" }}>
                              {c.chg != null ? fmtChg(c.chg) : "—"}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, color: pctColor(c.fromOpen), verticalAlign: "top", whiteSpace: "nowrap" }}>
                              {c.fromOpen != null ? fmtChg(c.fromOpen) : "—"}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, fontWeight: c.thrust != null && Math.abs(c.thrust) >= 1.5 ? 800 : 600, color: pctColor(c.thrust), verticalAlign: "top", whiteSpace: "nowrap" }}>
                              {c.thrust != null ? `${c.thrust > 0 ? "+" : ""}${c.thrust.toFixed(1)}` : "—"}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, fontWeight: (c.zvr ?? 0) >= 1.5 ? 800 : 500, color: (c.zvr ?? 0) >= 2.0 ? P.amber : (c.zvr ?? 0) >= 1.5 ? P.green : P.inkDim, verticalAlign: "top", whiteSpace: "nowrap" }}>
                              {c.zvr != null ? `${c.zvr.toFixed(1)}x` : "—"}
                            </td>
                            <td
                              title={screenMode === "next" ? c.nlTip : (c.factorTip || undefined)}
                              style={{
                                padding: "4px 2px",
                                textAlign: "right",
                                fontFamily: MONO,
                                fontWeight: 800,
                                color: screenMode === "next"
                                  ? (c.nlScore >= 70 ? P.green : c.nlScore >= 58 ? P.cyan : P.amber)
                                  : scoreTone(c),
                                verticalAlign: "top",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {screenMode === "next"
                                ? c.nlScore
                                : (c.factorScore != null
                                    ? `${c.factorScore.toFixed(1)}${c.factorPct != null ? ` P${c.factorPct}` : ""}`
                                    : "—")}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, color: P.ink, verticalAlign: "top" }}>
                              {c.epsRating ?? "—"}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, fontWeight: 700, color: (c.rsRank ?? 0) >= 90 ? P.green : P.ink, verticalAlign: "top" }}>
                              {c.rsRank ?? "—"}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, color: pctColor(c.lastQtrEps), verticalAlign: "top" }}>
                              {fmtSignedPct(c.lastQtrEps)}
                            </td>
                            <td style={{ padding: "4px 2px", textAlign: "right", fontFamily: MONO, color: pctColor(c.lastQtrSales), verticalAlign: "top" }}>
                              {fmtSignedPct(c.lastQtrSales)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Compact IBD Legend Box */}
              <div
                style={{
                  borderTop: `2px solid ${P.ruleStrong}`,
                  paddingTop: 7,
                  fontSize: 10,
                  color: P.inkDim,
                  lineHeight: 1.45,
                }}
              >
                <div style={{ fontFamily: P.serif, fontWeight: 800, fontSize: 12, color: P.ink, marginBottom: 3 }}>
                  How To Scan ThemePulse 50
                </div>
                Ranked descending by <strong>A+ Setup Score</strong> (live ADR-Thrust, CR%, RS, EMA Stack, Freshness, Pocket Pivots &amp; Theme Cluster).{" "}
                <strong>▸</strong> marks IPOs within 5 years.{" "}
                <strong style={{ color: P.red }}>Red ER</strong> = earnings in next 14d ·{" "}
                <strong style={{ color: paperMode ? "#1d4ed8" : "#60a5fa" }}>Blue ER</strong> = reported in last 14d.{" "}
                {timeframe === "1wk"
                  ? "Weekly bars show 10-week (red) & 40-week (dashed) MAs."
                  : "Daily bars show 21-day EMA (blue) & 50-day SMA (red)."}{" "}
                Click any card or row to open interactive ATR stop lines &amp; Risk/Shares sizing.
              </div>
            </div>
            )}

            {/* ── RIGHT COLUMN: 3×5 MINI-CHART GRID ── */}
            <div style={{ minWidth: 0 }}>
              {/* Classic Newspaper Banner */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  flexWrap: "wrap",
                  gap: 8,
                  borderBottom: `2.5px solid ${P.ruleStrong}`,
                  paddingBottom: 5,
                  marginBottom: 10,
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                  <div
                    style={{
                      fontFamily: P.serif,
                      fontSize: 24,
                      fontWeight: 900,
                      letterSpacing: 1.2,
                      color: P.ink,
                      lineHeight: 1.0,
                    }}
                  >
                    THEMEPULSE {timeframe === "1wk" ? "WEEKLY" : "DAILY"}
                  </div>
                  {chartOpen && !listOpenWithChart && (
                    <button
                      type="button"
                      onClick={() => setListOpenWithChart(true)}
                      title="Expand ranked 1–50 leaderboard table"
                      style={{
                        background: "transparent",
                        border: `1px solid ${P.rule}`,
                        color: P.inkDim,
                        borderRadius: 5,
                        padding: "2px 8px",
                        fontSize: 10,
                        fontFamily: MONO,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      Show List ({pageCards.length})
                    </button>
                  )}
                </div>
                <div style={{ fontFamily: MONO, fontSize: 10, color: P.inkMuted, letterSpacing: 0.4 }}>
                  {formatWeekBanner()} · {timeframe === "1wk" ? "10w Red · 40w Dashed" : "21e Blue · 50d Red"}
                </div>
              </div>

              {/* 3-Column Mini-Chart Grid */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: chartOpen
                    ? "repeat(auto-fill, minmax(235px, 1fr))"
                    : "repeat(auto-fill, minmax(240px, 1fr))",
                  gap: 10,
                }}
              >
                {pageCards.map((c) => {
                  const ck = `${timeframe}:${c.ticker}`;
                  const bars = barsMap[ck] || null;
                  const ohlcSig = bars ? detectOhlcLeaderSignals(bars, timeframe === "1wk") : null;
                  const selected = chartTicker === c.ticker;
                  const erSoon = c.earningsDays != null && c.earningsDays >= 0 && c.earningsDays <= 7;
                  const nlPills = screenMode === "next"
                    ? (c.nlTags || []).slice(0, 6)
                    : (c.nlTags || []).filter((t) => t === "C33" || t === "RS-NH" || t === "VCP").slice(0, 3);
                  return (
                    <div
                      key={c.ticker}
                      onClick={() => selectTicker(c.ticker)}
                      style={{
                        background: selected ? P.selectedBg : P.cardBg,
                        border: `1px solid ${selected ? P.selectedBorder : P.rule}`,
                        borderTop: `2px solid ${selected ? P.selectedBorder : P.ruleStrong}`,
                        borderRadius: paperMode ? 2 : 6,
                        padding: "7px 8px 6px",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                        transition: "border-color 120ms ease",
                      }}
                    >
                      {/* Row 1: Rank # + Company + Ticker + Grp Rank + Price */}
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
                        <span
                          style={{
                            fontFamily: P.serif,
                            fontSize: 22,
                            fontWeight: 900,
                            lineHeight: 0.92,
                            color: P.ink,
                            minWidth: 16,
                          }}
                        >
                          {c.rank}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 4 }}>
                            <div style={{ display: "flex", alignItems: "baseline", gap: 4, minWidth: 0, overflow: "hidden" }}>
                              <FlagButton t={c.ticker} A={A} />
                              <span
                                style={{
                                  fontWeight: 800,
                                  fontSize: 11.5,
                                  color: P.ink,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                                title={c.company}
                              >
                                {c.company}
                              </span>
                              <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: P.inkMuted, flexShrink: 0 }}>
                                {c.ticker}
                              </span>
                              <EarningsBadge badge={c.erBadge} paper={paperMode} />
                            </div>
                            <div style={{ fontFamily: MONO, fontSize: 11, fontWeight: 800, color: P.ink, whiteSpace: "nowrap", flexShrink: 0 }}>
                              {fmtPrice(c.price)}
                            </div>
                          </div>

                          {/* Row 2: Shares · A+ Grade · EPS · RS · Grp · Chg% */}
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "baseline",
                              gap: 4,
                              fontFamily: MONO,
                              fontSize: 9,
                              color: P.inkDim,
                              marginTop: 1,
                              flexWrap: "wrap",
                            }}
                          >
                            <span>
                              {c.sharesFloat ? `${c.sharesFloat} Shs · ` : ""}
                              <strong title={c.factorTip || undefined} style={{ color: scoreTone(c) }}>
                                {c.factorScore != null
                                  ? `${c.factorScore.toFixed(1)}${c.factorPct != null ? ` · P${c.factorPct}` : ""}`
                                  : "—"}
                              </strong>
                              {" · "}EPS <strong>{c.epsRating ?? "—"}</strong>
                              {" · "}RS <strong>{c.rsRank ?? "—"}</strong>
                              {c.roePct != null ? ` · ROE ${c.roePct}` : ""}
                            </span>
                            <span style={{ display: "inline-flex", gap: 4, fontWeight: 700 }}>
                              {c.grpRank != null && <span style={{ color: P.inkMuted }}>Grp{c.grpRank}</span>}
                              <span style={{ color: pctColor(c.chg) }}>{fmtChg(c.chg)}</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 1-line IBD-style company/catalyst blurb (AI 1-liner when analyzed, Theme · Layer fallback) */}
                      <div
                        style={{
                          fontSize: 9.5,
                          color: whyData?.movers?.[c.ticker] ? P.inkDim : P.inkMuted,
                          lineHeight: 1.3,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                          borderBottom: `1px solid ${P.rule}`,
                          paddingBottom: 3,
                        }}
                        title={whyData?.movers?.[c.ticker] || c.blurb}
                      >
                        {whyData?.movers?.[c.ticker] ? (
                          <>
                            <span style={{ color: paperMode ? "#0a3970" : "#c084fc", fontWeight: 700, marginRight: 3 }}>✨</span>
                            {whyData.movers[c.ticker]}
                          </>
                        ) : (
                          c.blurb
                        )}
                      </div>

                      {/* Compact 3-Row IBD Fundamentals Band */}
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr 1fr 1fr",
                          gap: "1px 4px",
                          fontSize: 8.8,
                          fontFamily: MONO,
                          color: P.inkDim,
                          lineHeight: 1.3,
                        }}
                      >
                        <span>Ann EPS <strong style={{ color: pctColor(c.annEps) }}>{fmtSignedPct(c.annEps)}</strong></span>
                        <span>Avg Vol <strong style={{ color: P.ink }}>{c.avgVol || "—"}</strong></span>
                        <span style={{ textAlign: "right" }}>$Vol <strong style={{ color: P.ink }}>{c.avgDollarVol || "—"}</strong></span>

                        <span>Last Q <strong style={{ color: pctColor(c.lastQtrEps) }}>{fmtSignedPct(c.lastQtrEps)}</strong></span>
                        <span>Prior Q <strong style={{ color: pctColor(c.priorQtrEps) }}>{fmtSignedPct(c.priorQtrEps)}</strong></span>
                        <span style={{ textAlign: "right" }}>Sales <strong style={{ color: pctColor(c.lastQtrSales) }}>{fmtSignedPct(c.lastQtrSales)}</strong></span>

                        <span style={{ gridColumn: "1 / 3" }}>
                          {c.qtrsAbove15 != null ? `${c.qtrsAbove15} Qtrs EPS ≥15%` : `ADR ${c.adr != null ? `${c.adr.toFixed(1)}%` : "—"}`}
                          {c.adr != null && c.qtrsAbove15 != null ? ` · ADR ${c.adr.toFixed(1)}%` : ""}
                        </span>
                        <span
                          style={{
                            textAlign: "right",
                            fontWeight: erSoon ? 800 : 600,
                            color: erSoon ? P.amber : P.inkMuted,
                          }}
                        >
                          {c.dueLabel || ""}
                        </span>
                      </div>

                      {/* Mini OHLC + MA + Volume SVG */}
                      <IbdMiniChartSVG
                        bars={bars}
                        loading={loadingBars && !bars}
                        isWeekly={timeframe === "1wk"}
                        paper={paperMode}
                        A={A}
                        accDis={c.accDis}
                        ppCount={c.ppCount}
                        zvr={c.zvr}
                      />

                      {/* O'Neil / Minervini / Ryan Signal Tags (C33, RS-NH, VCP, VDU, ANTS, 3WT) */}
                      {(nlPills.length > 0 || ohlcSig?.ants || ohlcSig?.threeWeeksTight) && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 3, alignItems: "center" }}>
                          {nlPills.map((tag) => {
                            const col = tag === "C33" ? P.amber : tag === "RS-NH" ? P.cyan : tag === "TT8" || tag === "VCP" ? P.green : P.inkDim;
                            return (
                              <span
                                key={tag}
                                title={c.nlTip}
                                style={{
                                  fontFamily: MONO,
                                  fontSize: 8.2,
                                  fontWeight: 800,
                                  padding: "0px 4px",
                                  borderRadius: 3,
                                  color: col,
                                  border: `1px solid ${col}66`,
                                  background: paperMode ? "rgba(15,23,42,0.04)" : "rgba(255,255,255,0.03)",
                                }}
                              >
                                {tag === "RS-NH" ? "🔵 RS-NH" : tag}
                              </span>
                            );
                          })}
                          {ohlcSig?.ants && (
                            <span
                              title={ohlcSig.antsTip}
                              style={{
                                fontFamily: MONO,
                                fontSize: 8.2,
                                fontWeight: 800,
                                padding: "0px 4px",
                                borderRadius: 3,
                                color: ohlcSig.ants === "MVP" ? P.green : P.cyan,
                                border: `1px solid ${ohlcSig.ants === "MVP" ? P.green : P.cyan}88`,
                                background: ohlcSig.ants === "MVP" ? "rgba(34,197,94,0.14)" : "rgba(56,189,248,0.12)",
                              }}
                            >
                              🐜 {ohlcSig.ants}
                            </span>
                          )}
                          {ohlcSig?.threeWeeksTight && (
                            <span
                              title={ohlcSig.threeWeeksTightTip}
                              style={{
                                fontFamily: MONO,
                                fontSize: 8.2,
                                fontWeight: 800,
                                padding: "0px 4px",
                                borderRadius: 3,
                                color: P.cyan,
                                border: `1px solid ${P.cyan}88`,
                                background: "rgba(56,189,248,0.12)",
                              }}
                            >
                              3WT
                            </span>
                          )}
                        </div>
                      )}

                      {/* Actionable 1-line IBD Technical Caption */}
                      <div
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          color: P.ink,
                          lineHeight: 1.3,
                          borderTop: `1px solid ${P.rule}`,
                          paddingTop: 3,
                        }}
                      >
                        {c.caption}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
