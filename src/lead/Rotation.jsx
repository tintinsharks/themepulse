import React, { useMemo, useState } from "react";
import {
  CopyTickersBtn,
  Delta,
  FlagButton,
  LAYER_SORT,
  LayerMembers,
  LayerTable,
  MONO,
  STATUS,
  TickerChip,
  isHealthcareItem,
  layerFlags,
  statusColor,
  td,
  th,
  useRvolProfiles,
  useScanQuotes,
} from "./core.jsx";
import {
  computeDruckenmillerRoc2,
  computeLiveLayerHeat,
  isOperatingEquity,
  pinReason,
  scoreAPlusSetup,
  scoreZangerCandidate,
  sessionElapsedFrac,
  smoothEmaSeries,
  stockThrust,
} from "./math.js";
import { resolveGroupScoreOpts } from "./oneilMath.js";
import { getQuad } from "../utils.js";

// ── Theme & Layer Rotation ───────────────────────────────────────────────
// Two complementary visual views sharing one clean header (No Health + Search):
//   1. Strongest Layers (All 161 ranked 100→0 by live Layer RS) with inline
//      visual RS bar, Druckenmiller ROC², click-to-expand member tickers, and
//      an optional Full Metrics toggle for all 16 institutional columns.
//   2. Rotating In / Out — side-by-side diverging panels (%>50d / %>20d /
//      %>200d / RS Rank / Druckenmiller ROC²), inline click-to-expand tickers,
//      and a collapsible 20-session history comparison chart.

const ROT_HUES_DARK = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#9085e9"];
const ROT_HUES_LIGHT = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6"];
const isLightBg = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) > 150;
};

const QUAD_ORDER = ["STRONG", "IMPROVING", "WEAKENING", "WEAK"];
const QUAD_META = {
  STRONG:    { label: "Leading",   short: "Lead", hint: "Weekly & monthly RS both positive (Leading quadrant)" },
  IMPROVING: { label: "Improving", short: "Impr", hint: "Weekly RS positive while monthly RS negative (Improving rotation)" },
  WEAKENING: { label: "Weakening", short: "Weak", hint: "Monthly RS positive while weekly RS negative (Weakening momentum)" },
  WEAK:      { label: "Lagging",   short: "Lag",  hint: "Weekly & monthly RS both negative (Lagging quadrant)" },
};

const LAYER_STATUS_TABS = [
  ["all", "All"],
  ["lead", "Leading"],
  ["emerg", "Emerging"],
  ["weak", "Weakening"],
  ["brk", "Breaking Down"],
];

const quadColor = (q, A) => ({
  STRONG: A.green,
  IMPROVING: A.cyan || A.blue,
  WEAKENING: A.yellow,
  WEAK: A.red,
}[q] || A.textMuted);

const roc2Color = (d2, A) => {
  if (!d2) return A.textMuted;
  if (d2.regime === "inflect") return A.cyan || "#38bdf8";
  if (d2.regime === "accel") return A.green;
  if (d2.regime === "rollover" || d2.regime === "falling") return A.red;
  if (d2.regime === "decel") return A.yellow;
  if (d2.regime === "bottoming") return A.textDim;
  return A.textMuted;
};

const fmtRoc2 = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${Number.isInteger(v) ? v : v.toFixed(1)}`;
};

const meanFinite = (vals) => {
  const v = vals.filter((x) => typeof x === "number" && Number.isFinite(x));
  return v.length ? +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) : null;
};

const fmtSigned = (v, digits = 1) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
};

function computeQuad(rsWk, rsMth, now, m1) {
  if (typeof rsWk === "number" && Number.isFinite(rsWk) && typeof rsMth === "number" && Number.isFinite(rsMth)) {
    return getQuad(50 + rsWk, 50 + rsMth);
  }
  return getQuad(now ?? 50, m1 ?? 50);
}

function RotationView({ A, layers, themes, dates, theme, onLayer, onTheme, lb, stockMap = {}, members = null, onTicker, chartTicker }) {
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-rot-view-mode");
      if (saved === "strongest" || saved === "stocks" || saved === "flow") return saved;
    } catch { /* ignore */ }
    return "strongest";
  });
  const setMode = (m) => {
    setViewMode(m);
    try { localStorage.setItem("tp-rot-view-mode", m); } catch { /* ignore */ }
  };

  // Shared filters across both views
  const [layerQuery, setLayerQuery] = useState("");
  const [noHealth, setNoHealth] = useState(() => {
    try { return localStorage.getItem("tp-no-health") === "1"; } catch { return false; }
  });
  const toggleNoHealth = () => {
    setNoHealth((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-no-health", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [expandedLayerKey, setExpandedLayerKey] = useState(null);
  const toggleInlineLayer = (l) => {
    if (!l?.key) return;
    setExpandedLayerKey((cur) => (cur === l.key ? null : l.key));
  };

  // Strongest Layers state
  const [statusFilter, setStatusFilter] = useState("all");
  const [themePick, setThemePick] = useState("");
  const [fullMetrics, setFullMetrics] = useState(false);
  const [layerSort, setLayerSort] = useState({ k: "rank", d: "desc" });

  // Top Stocks in Top Layers state
  const [stockPool, setStockPool] = useState("all"); // "all" | "rs80" | "lead" | "roc2" | "rs1d"
  const [perLayerCap, setPerLayerCap] = useState(3);  // 2 | 3 | 5
  const [onlyFreshStocks, setOnlyFreshStocks] = useState(false);
  const [stockSort, setStockSort] = useState({ k: "aplus", d: -1 });
  const profiles = useRvolProfiles();

  // Rotating In / Out state
  const [measure, setMeasure] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-rot-measure");
      if (saved === "rs" || saved === "roc2" || saved === "20" || saved === "50" || saved === "200") return saved;
    } catch { /* ignore */ }
    return "50";
  });
  const [period, setPeriod] = useState(() => {
    try { return localStorage.getItem("tp-rot-period") || "w1"; } catch { return "w1"; }
  });
  const [group, setGroup] = useState("layers");
  const [quadFilter, setQuadFilter] = useState("ALL");
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState(null);
  const [chartOpen, setChartOpen] = useState(false);
  const [hover, setHover] = useState(null);

  const setP = (p) => { setPeriod(p); try { localStorage.setItem("tp-rot-period", p); } catch { /* */ } };
  const setM = (m) => { setMeasure(m); setPicked(null); try { localStorage.setItem("tp-rot-measure", m); } catch { /* */ } };
  const isRoc2Measure = measure === "roc2";
  const breadthOn = !isRoc2Measure && measure !== "rs" && Boolean(lb?.layers || lb?.themes);
  const hues = isLightBg(A.bg) ? ROT_HUES_LIGHT : ROT_HUES_DARK;
  const normQuery = layerQuery.trim().toLowerCase();

  // ── Live 60s intraday layer heat (spots sector/layer rotations before EOD) ──
  const rotLiveTickers = useMemo(() => {
    const set = new Set(["SPY"]);
    for (const l of layers || []) {
      const rawTks = members?.[l.key] || (l.holds || []).map((h) => h.t);
      let added = 0;
      for (const t of rawTks) {
        const s = stockMap?.[t];
        if (!s || (s.avg_dollar_vol_raw ?? 0) < 10e6) continue;
        set.add(t);
        added++;
        if (added >= 12) break;
      }
    }
    return [...set];
  }, [layers, members, stockMap]);

  const needRotLive = viewMode === "strongest" || (viewMode === "stocks" && stockPool === "surging");
  const { quotes: rotQuotes, at: rotQuotesAt } = useScanQuotes(rotLiveTickers, needRotLive && rotLiveTickers.length > 0);
  const rotSpyChg = useMemo(() => {
    const q = rotQuotes.get("SPY");
    if (typeof q?.change === "number" && Number.isFinite(q.change)) return q.change;
    const eod = stockMap?.SPY?.change_pct;
    return typeof eod === "number" && Number.isFinite(eod) ? eod : null;
  }, [rotQuotes, stockMap]);

  const liveHeat = useMemo(() => {
    const isLiveNow = rotQuotes.size > 0;
    return computeLiveLayerHeat(layers, members, stockMap, {
      quotes: isLiveNow ? rotQuotes : null,
      spyChg: rotSpyChg,
      isLive: isLiveNow,
      volFrac: isLiveNow ? sessionElapsedFrac() : 1,
    });
  }, [layers, members, stockMap, rotQuotes, rotSpyChg]);

  // ── Strongest Layers rows (All 161 ranked 100→0 by live Layer RS) ──
  const baseLayers = useMemo(() => {
    const list = (layers || []).filter((l) => {
      if (theme && l.themeId !== theme) return false;
      if (themePick && l.theme !== themePick) return false;
      if (noHealth && isHealthcareItem({ theme: l.theme, themeId: l.themeId, layer: l.name })) return false;
      return true;
    });
    return [...list].sort(
      (a, b) => (b.now ?? -1) - (a.now ?? -1) || (b.stats?.rsMed ?? -1) - (a.stats?.rsMed ?? -1) || (a.name || "").localeCompare(b.name || "")
    );
  }, [layers, theme, themePick, noHealth]);

  const themeChoices = useMemo(() => {
    const counts = new Map();
    for (const l of layers || []) {
      if (!l?.theme) continue;
      counts.set(l.theme, (counts.get(l.theme) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [layers]);

  const statusCounts = useMemo(() => {
    const c = { all: baseLayers.length, surging: 0, lead: 0, emerg: 0, weak: 0, brk: 0 };
    for (const l of baseLayers) {
      if (c[l.st] != null) c[l.st]++;
      const h = liveHeat.byKey.get(l.key);
      if (h?.isSurging && h.surgeScore > 0) c.surging++;
    }
    return c;
  }, [baseLayers, liveHeat]);

  const strongestRows = useMemo(() => {
    const filtered = baseLayers.filter((l) => {
      if (statusFilter === "surging") {
        const h = liveHeat.byKey.get(l.key);
        if (!h || !h.isSurging || h.surgeScore <= 0) return false;
      } else if (statusFilter !== "all" && l.st !== statusFilter) {
        return false;
      }
      if (!normQuery) return true;
      const tks = members?.[l.key] || (l.holds || []).map((h) => h.t);
      const hay = `${l.name || ""} ${l.theme || ""} ${tks.join(" ")}`.toLowerCase();
      return hay.includes(normQuery);
    });
    const customSort = {
      surge: (l) => liveHeat.byKey.get(l.key)?.surgeScore ?? null,
      today: (l) => liveHeat.byKey.get(l.key)?.medChg ?? l.today ?? null,
      rvol: (l) => liveHeat.byKey.get(l.key)?.avgZvr ?? l.dayFlow?.rvol ?? null,
    };
    const f = customSort[layerSort?.k] || (layerSort && LAYER_SORT[layerSort.k]);
    if (!f) return filtered;
    const dir = layerSort.d === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * dir || (b.now ?? 0) - (a.now ?? 0);
    });
  }, [baseLayers, statusFilter, normQuery, members, layerSort, liveHeat]);

  const clickLayerSort = (k) => {
    const first = k === "name" ? "asc" : "desc";
    setLayerSort((cur) =>
      !cur || cur.k !== k ? { k, d: first } : cur.d === first ? { k, d: first === "asc" ? "desc" : "asc" } : { k: "rank", d: "desc" }
    );
  };

  // ── Top Stocks in Top Layers (flat deduped list from strongest / leading / ROC² / 1D RS layers) ──
  const layerDelta1d = (l) => {
    if (!l || typeof l.now !== "number" || !Number.isFinite(l.now)) return null;
    let base = typeof l.d1 === "number" && Number.isFinite(l.d1) ? l.d1 : null;
    if (base == null && Array.isArray(l.hist)) {
      const clean = l.hist.filter((v) => typeof v === "number" && Number.isFinite(v));
      if (clean.length >= 2) base = clean[clean.length - 2];
    }
    return base != null ? Math.round((l.now - base) * 10) / 10 : null;
  };

  const topLayerSources = useMemo(() => {
    const pool = (layers || []).filter((l) => {
      if (theme && l.themeId !== theme) return false;
      if (noHealth && isHealthcareItem({ theme: l.theme, themeId: l.themeId, layer: l.name })) return false;
      return true;
    });
    if (stockPool === "lead") {
      return [...pool]
        .filter((l) => l.st === "lead")
        .sort((a, b) => (b.now ?? 0) - (a.now ?? 0));
    }
    if (stockPool === "roc2") {
      return pool
        .map((l) => ({ l, d2: computeDruckenmillerRoc2(l) }))
        .filter(({ d2 }) => d2 && d2.roc2 > 0 && d2.v1 > 0)
        .sort((a, b) => b.d2.roc2 - a.d2.roc2 || (b.l.now ?? 0) - (a.l.now ?? 0))
        .slice(0, 18)
        .map(({ l }) => l);
    }
    if (stockPool === "surging") {
      return pool
        .map((l) => ({ l, h: liveHeat.byKey.get(l.key) }))
        .filter(({ h }) => h && h.isSurging && h.surgeScore > 0)
        .sort((a, b) => b.h.surgeScore - a.h.surgeScore || b.h.medChg - a.h.medChg)
        .slice(0, 18)
        .map(({ l }) => l);
    }
    if (stockPool === "rs1d") {
      return pool
        .map((l) => ({ l, d1: layerDelta1d(l) }))
        .filter(({ d1 }) => d1 != null && d1 > 0)
        .sort((a, b) => b.d1 - a.d1 || (b.l.now ?? 0) - (a.l.now ?? 0))
        .slice(0, 18)
        .map(({ l }) => l);
    }
    if (stockPool === "rs80") {
      return [...pool]
        .filter((l) => (l.now ?? 0) >= 80 || l.st === "lead")
        .sort((a, b) => (b.now ?? 0) - (a.now ?? 0));
    }
    // "all" — every ThemePulse layer ordered by live Layer RS 100→0
    return [...pool].sort((a, b) => (b.now ?? 0) - (a.now ?? 0));
  }, [layers, theme, noHealth, stockPool, liveHeat]);

  const topStockSeeds = useMemo(() => {
    const seen = new Set();
    const out = [];
    const rsFloor = stockPool === "surging" ? 55 : 75;
    for (const l of topLayerSources) {
      const rawTks = members?.[l.key] || (l.holds || []).map((h) => h.t);
      const eligible = rawTks
        .map((t) => stockMap?.[t])
        .filter((s) =>
          s &&
          s.ticker &&
          isOperatingEquity(s) &&
          !pinReason(s) &&
          (s.avg_dollar_vol_raw ?? 0) >= 20e6 &&
          (stockPool === "surging" || (s.above_50ma !== false && s.above_50ma !== 0)) &&
          (s.rs_rank ?? 0) >= rsFloor
        )
        .sort((a, b) => (b.rs_rank ?? 0) - (a.rs_rank ?? 0) || (b.eps_rating ?? 0) - (a.eps_rating ?? 0));

      let pickedCount = 0;
      const d2 = computeDruckenmillerRoc2(l);
      for (const s of eligible) {
        if (pickedCount >= perLayerCap) break;
        if (seen.has(s.ticker)) continue;
        seen.add(s.ticker);
        out.push({ ticker: s.ticker, s, layer: l, d2 });
        pickedCount++;
      }
    }
    return out;
  }, [topLayerSources, members, stockMap, perLayerCap, stockPool]);

  const topStockTickers = useMemo(() => topStockSeeds.map((x) => x.ticker), [topStockSeeds]);
  const { quotes: topQuotes, at: topQuotesAt } = useScanQuotes(topStockTickers, viewMode === "stocks");

  const topStockRows = useMemo(() => {
    if (viewMode !== "stocks") return [];
    const scored = [];
    const greenThemeCounts = new Map();
    for (const { ticker, s, layer, d2 } of topStockSeeds) {
      const q = topQuotes.get(ticker) || null;
      const cand = scoreZangerCandidate({ s, q, layer, tier: null, profiles, unfiltered: true });
      if (!cand) continue;
      if ((cand.chg ?? 0) > 0 && cand.theme && cand.theme !== "—") {
        greenThemeCounts.set(cand.theme, (greenThemeCounts.get(cand.theme) || 0) + 1);
      }
      scored.push({ cand, s, layer, d2 });
    }

    const rows = scored
      .map(({ cand, s, layer, d2 }) => {
        const clusterCount = cand.theme ? (greenThemeCounts.get(cand.theme) || 0) : 0;
        const grpOpts = resolveGroupScoreOpts(cand.ticker, { stockMap, layerObj: layer });
        const ap = scoreAPlusSetup(cand, { themeClusterCount: clusterCount, ...grpOpts });
        const thrust = stockThrust(cand.chg, cand.zvr, cand.adr);
        return {
          ...cand,
          grade: ap.grade,
          aPlusScore: ap.score,
          aPlusTip: ap.tip,
          thrust,
          layerRs: layer?.now ?? null,
          layer1d: layerDelta1d(layer),
          layerSt: layer?.st || "lag",
          roc2Obj: d2,
          roc2Val: d2?.roc2 ?? null,
          company: cand.company || s?.company || "",
        };
      })
      .filter((r) => {
        if (onlyFreshStocks && !r.isFresh) return false;
        if (!normQuery) return true;
        const hay = `${r.ticker} ${r.company} ${r.theme} ${r.layer}`.toLowerCase();
        return hay.includes(normQuery);
      });

    const { k, d } = stockSort;
    const getVal = (r) => {
      if (k === "ticker") return r.ticker;
      if (k === "layer") return `${r.theme} ${r.layer}`;
      if (k === "layerRs") return r.layerRs;
      if (k === "roc2") return r.roc2Val;
      if (k === "aplus") return r.aPlusScore;
      if (k === "thrust") return r.thrust;
      if (k === "adr") return r.adr;
      if (k === "chg") return r.chg;
      if (k === "fromOpen") return r.fromOpen;
      if (k === "zvr") return r.zvr;
      if (k === "cr") return r.cr;
      if (k === "rs") return r.rs;
      if (k === "eps") return r.eps;
      if (k === "off52") return r.off52;
      return r.aPlusScore;
    };
    rows.sort((a, b) => {
      const x = getVal(a), y = getVal(b);
      if (x == null && y == null) return a.ticker.localeCompare(b.ticker);
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === "string") return x.localeCompare(String(y)) * d;
      return (x - y) * d || (b.layerRs ?? 0) - (a.layerRs ?? 0) || (b.rs ?? 0) - (a.rs ?? 0);
    });
    return rows;
  }, [viewMode, topStockSeeds, topQuotes, profiles, stockMap, onlyFreshStocks, normQuery, stockSort]);

  const clickStockSort = (k) => {
    const firstDir = k === "ticker" || k === "layer" ? 1 : -1;
    setStockSort((cur) => (cur.k === k ? { k, d: -cur.d } : { k, d: firstDir }));
  };

  const shStock = (k, label, align = "right", title) => (
    <th
      title={title}
      onClick={() => clickStockSort(k)}
      style={{
        ...th(A, align),
        cursor: "pointer",
        userSelect: "none",
        color: stockSort.k === k ? A.text : th(A).color,
        whiteSpace: "nowrap",
      }}
    >
      {label}{stockSort.k === k ? (stockSort.d > 0 ? " ▲" : " ▼") : ""}
    </th>
  );

  // ── Rotating In / Out items ──
  const allItems = useMemo(() => {
    const back = { d1: 1, w1: 5, m1: 21 }[period] || 5;
    const fromSeries = (raw) => {
      if (!Array.isArray(raw) || !raw.length) return null;
      const h = smoothEmaSeries(raw, 5);
      let iNow = -1;
      for (let i = h.length - 1; i >= 0; i--) {
        if (h[i] != null) { iNow = i; break; }
      }
      if (iNow < 0) return null;
      const iB = iNow - back;
      let base = iB >= 0 ? h[iB] : null;
      if (base == null) {
        for (let i = 0; i < iNow; i++) {
          if (h[i] != null) { base = h[i]; break; }
        }
      }
      return { now: h[iNow], base, hist: h };
    };

    const src = group === "themes"
      ? (themes || [])
          .filter((t) => !noHealth || !isHealthcareItem({ theme: t.theme, themeId: t.themeId }))
          .map((t) => {
            const L = t.layers || [];
            const b = breadthOn ? fromSeries(lb?.themes?.[t.themeId]?.[`a${measure}`]) : null;
            const rsDay = t.rsDay ?? meanFinite(L.map((l) => l.rsDay));
            const rsWk = t.rsWk ?? meanFinite(L.map((l) => l.rsWk));
            const rsMth = t.rsMth ?? meanFinite(L.map((l) => l.rsMth));
            const quad = computeQuad(rsWk, rsMth, t.now, t.m1);
            const roc2Obj = computeDruckenmillerRoc2(t);
            const series = breadthOn
              ? (b || { now: null, base: null, hist: [] })
              : {
                  now: t.now,
                  hist: t.hist || [],
                  base: period === "d1" ? (t.hist || []).filter((x) => x != null).slice(-2)[0] : t[period],
                };
            return {
              key: `t:${t.themeId}`,
              name: t.theme,
              sub: `${L.length} layers`,
              st: t.st,
              ref: t,
              rsDay,
              rsWk,
              rsMth,
              quad,
              roc2Obj,
              searchHay: `${t.theme || ""} ${L.map((l) => l.name).join(" ")}`.toLowerCase(),
              ...series,
            };
          })
      : (layers || [])
          .filter((l) => (!theme || l.themeId === theme) && (!noHealth || !isHealthcareItem({ theme: l.theme, themeId: l.themeId, layer: l.name })))
          .map((l) => {
            const b = breadthOn ? fromSeries(lb?.layers?.[l.key]?.[`a${measure}`]) : null;
            const rsDay = typeof l.rsDay === "number" && Number.isFinite(l.rsDay) ? l.rsDay : null;
            const rsWk = typeof l.rsWk === "number" && Number.isFinite(l.rsWk) ? l.rsWk : null;
            const rsMth = typeof l.rsMth === "number" && Number.isFinite(l.rsMth) ? l.rsMth : null;
            const quad = computeQuad(rsWk, rsMth, l.now, l.m1);
            const roc2Obj = computeDruckenmillerRoc2(l);
            const tks = members?.[l.key] || (l.holds || []).map((h) => h.t);
            const series = breadthOn
              ? (b || { now: null, base: null, hist: [] })
              : { now: l.now, hist: l.hist || [], base: l[period] };
            return {
              key: l.key,
              name: l.name,
              sub: l.theme,
              st: l.st,
              ref: l,
              rsDay,
              rsWk,
              rsMth,
              quad,
              roc2Obj,
              searchHay: `${l.name || ""} ${l.theme || ""} ${tks.join(" ")}`.toLowerCase(),
              ...series,
            };
          });

    return src
      .filter((x) => (isRoc2Measure ? x.roc2Obj != null : (x.base != null && x.now != null)))
      .filter((x) => !normQuery || x.searchHay.includes(normQuery))
      .map((x) => ({
        ...x,
        d: isRoc2Measure ? x.roc2Obj.roc2 : +(x.now - x.base).toFixed(1),
      }))
      .sort((a, b) => b.d - a.d || (b.now ?? 0) - (a.now ?? 0));
  }, [group, themes, layers, theme, noHealth, period, breadthOn, isRoc2Measure, measure, lb, members, normQuery]);

  const quadCounts = useMemo(() => {
    const c = { STRONG: 0, IMPROVING: 0, WEAKENING: 0, WEAK: 0 };
    for (const x of allItems) {
      if (c[x.quad] != null) c[x.quad]++;
    }
    return c;
  }, [allItems]);

  const items = useMemo(
    () => (quadFilter === "ALL" ? allItems : allItems.filter((x) => x.quad === quadFilter)),
    [allItems, quadFilter]
  );

  const unit = breadthOn ? "%" : "";
  const what = isRoc2Measure
    ? "Druckenmiller ROC²"
    : breadthOn
      ? `% > ${measure}d (5d EMA)`
      : "RS rank";

  const N = showAll ? items.length : 12;
  const ins = items.filter((x) => x.d > 0).slice(0, N);
  const outs = items.filter((x) => x.d < 0).slice(-N).reverse();
  const maxIn = Math.max(10, ...ins.map((x) => Math.abs(x.d)));
  const maxOut = Math.max(10, ...outs.map((x) => Math.abs(x.d)));

  const autoPick = useMemo(
    () => [...items.slice(0, 3), ...items.slice(-3).reverse()].filter((x) => x.d !== 0).map((x) => x.key),
    [items]
  );
  const lineKeys = (picked ?? autoPick).filter((k) => items.some((x) => x.key === k)).slice(0, 6);
  const lineItems = lineKeys.map((k) => items.find((x) => x.key === k)).filter(Boolean);
  const open = (x) => (group === "themes" ? onTheme?.(x.ref.themeId, true) : onLayer?.(x.ref));
  const toggleLine = (k) => {
    const cur = picked ?? autoPick;
    setPicked(cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k].slice(-6));
    setChartOpen(true);
  };

  const periodLabel = { d1: "1D", w1: "1W", m1: "1M" }[period] || "1W";

  const Pill = ({ on, onClick, children, title, accent }) => (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        background: on ? (accent ? `${accent}1e` : A.bgHover) : "transparent",
        border: `1px solid ${on ? (accent || A.textDim) : A.border}`,
        color: on ? (accent || A.text) : A.textDim,
        borderRadius: 5,
        padding: "2px 8px",
        fontSize: 11,
        fontWeight: on ? 700 : 600,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </button>
  );

  // Side-by-side diverging bar row (clean: Name | Full-width Bar | ROC² | Δ → Now)
  const FlowBar = (x, side) => {
    const isUp = side === "in";
    const scale = isUp ? maxIn : maxOut;
    const pctW = Math.min(100, Math.max(4, (Math.abs(x.d) / scale) * 100));
    const onLine = lineKeys.includes(x.key);
    const isLayerRow = group === "layers" && Boolean(x.ref?.key);
    const isExpanded = isLayerRow && expandedLayerKey === x.ref.key;
    const qm = QUAD_META[x.quad] || QUAD_META.WEAK;
    const qc = quadColor(x.quad, A);
    const d2 = x.roc2Obj;
    const barClr = isUp ? A.green : A.red;

    const tipLines = [
      `${x.name} · ${x.sub} — ${qm.label} · ${STATUS[x.st]?.label || ""}`,
      isRoc2Measure && d2
        ? d2.tip
        : `${what}: ${Math.round(x.base)}${unit} → ${Math.round(x.now)}${unit} (${x.d > 0 ? "+" : ""}${Math.round(x.d)}) over ${periodLabel}`,
      !isRoc2Measure && d2 ? d2.tip : null,
      `RS Vel: 1D ${fmtSigned(x.rsDay)}% · 1W ${fmtSigned(x.rsWk)}% · 1M ${fmtSigned(x.rsMth)}%`,
      isLayerRow ? "Click name to expand tickers · click bar to plot on 20d chart" : "Click to toggle on 20d chart · double-click to open",
    ].filter(Boolean).join("\n");

    return (
      <div key={x.key}>
        <div
          title={tipLines}
          onClick={() => (isLayerRow ? toggleInlineLayer(x.ref) : toggleLine(x.key))}
          onDoubleClick={() => open(x)}
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(125px, 1.35fr) minmax(64px, 1fr) 48px 66px",
            alignItems: "center",
            gap: 8,
            padding: "4px 6px",
            cursor: "pointer",
            background: isExpanded ? A.bgHover : onLine ? `${A.bgHover}88` : "transparent",
            borderRadius: 5,
          }}
        >
          {/* Layer / Theme name */}
          <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11.5, color: A.text, display: "flex", alignItems: "center", gap: 5 }}>
            {isLayerRow && (
              <span style={{ color: isExpanded ? statusColor(x.st, A) : A.textMuted, fontSize: 9.5, fontFamily: MONO, flexShrink: 0 }}>
                {isExpanded ? "▾" : "▸"}
              </span>
            )}
            {onLine && (
              <span style={{ display: "inline-block", width: 6, height: 6, borderRadius: 2, flexShrink: 0, background: hues[lineKeys.indexOf(x.key)] }} />
            )}
            <span
              style={{
                fontSize: 8.5,
                fontWeight: 700,
                fontFamily: MONO,
                color: qc,
                border: `1px solid ${qc}55`,
                borderRadius: 3,
                padding: "0 3px",
                lineHeight: 1.35,
                flexShrink: 0,
              }}
            >
              {qm.short}
            </span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", fontWeight: 600 }}>
              {x.name}
              {group === "layers" && <span style={{ color: A.textMuted, fontSize: 10, fontWeight: 400 }}> · {x.sub}</span>}
            </span>
          </div>

          {/* Clean proportional bar */}
          <div
            onClick={isLayerRow ? (e) => { e.stopPropagation(); toggleLine(x.key); } : undefined}
            title="Click bar to compare on 20d history chart"
            style={{ position: "relative", height: 10, background: `${A.border}55`, borderRadius: 4, overflow: "hidden" }}
          >
            <div
              style={{
                height: "100%",
                width: `${pctW}%`,
                background: barClr,
                opacity: 0.88,
                borderRadius: 4,
              }}
            />
          </div>

          {/* Druckenmiller ROC² */}
          <div
            title={d2?.tip}
            style={{
              fontSize: 10.5,
              textAlign: "right",
              fontFamily: MONO,
              fontVariantNumeric: "tabular-nums",
              fontWeight: d2 && (Math.abs(d2.roc2) >= 12 || d2.regime === "inflect" || d2.regime === "rollover") ? 700 : 500,
              color: roc2Color(d2, A),
              whiteSpace: "nowrap",
            }}
          >
            {d2 ? `${fmtRoc2(d2.roc2)}${d2.mark ? d2.mark : ""}` : "—"}
          </div>

          {/* Delta → Now */}
          <div style={{ fontSize: 11, textAlign: "right", fontFamily: MONO, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
            {isRoc2Measure ? (
              <span style={{ color: A.textDim }}>
                RS <strong style={{ color: A.text }}>{x.now != null ? Math.round(x.now) : "—"}</strong>
              </span>
            ) : (
              <>
                <span style={{ color: barClr, fontWeight: 700 }}>{x.d > 0 ? "+" : ""}{Math.round(x.d)}</span>
                <span style={{ color: A.textMuted, fontSize: 10 }}> →{Math.round(x.now)}{unit}</span>
              </>
            )}
          </div>
        </div>

        {isExpanded && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              margin: "3px 4px 8px",
              padding: "8px 10px 10px 12px",
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderLeft: `3px solid ${statusColor(x.st, A)}`,
              borderRadius: 6,
            }}
          >
            <LayerMembers
              A={A}
              layer={x.ref}
              tickers={members?.[x.ref.key] || (x.ref.holds || []).map((h) => h.t)}
              stockMap={stockMap}
              onTicker={onTicker}
              chartTicker={chartTicker}
              maxHeight={300}
              onClose={() => setExpandedLayerKey(null)}
            />
          </div>
        )}
      </div>
    );
  };

  // ── Streamlined 8-column visual Strongest Layers table ──
  const shSimple = (k, label, align = "right", title) => (
    <th
      title={title}
      onClick={() => clickLayerSort(k)}
      style={{
        ...th(A, align),
        cursor: "pointer",
        userSelect: "none",
        color: layerSort?.k === k ? A.text : th(A).color,
        whiteSpace: "nowrap",
      }}
    >
      {label}{layerSort?.k === k ? (layerSort.d === "asc" ? " ▲" : " ▼") : ""}
    </th>
  );

  // ── 20d SVG Line chart (0–100 scale) ──
  const W = 640, H = 190, padL = 28, padR = 122, padT = 8, padB = 20;
  const n = Math.max(...lineItems.map((x) => (x.hist || []).length), 2);
  const X = (i) => padL + (i / (n - 1)) * (W - padL - padR);
  const Y = (v) => padT + (1 - v / 100) * (H - padT - padB);
  const path = (h) => (h || []).map((v, i) => (v == null ? null : `${X(i)},${Y(v)}`)).filter(Boolean).map((p, i) => (i ? "L" : "M") + p).join(" ");
  const rawDates = breadthOn && lb?.dates ? lb.dates : (dates || []);
  const sd = rawDates.slice(-n);
  const ends = lineItems.map((x, i) => ({ i, y: Y([...(x.hist || [])].reverse().find((v) => v != null) ?? 0) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 11) ends[k].y = ends[k - 1].y + 11;
  const endY = Object.fromEntries(ends.map((e) => [e.i, e.y]));

  return (
    <div>
      {/* Row 1: Unified Header Bar (Segmented Mode + Shared No Health + Shared Search) */}
      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          marginBottom: 8,
          paddingBottom: 8,
          borderBottom: `1px solid ${A.border}`,
        }}
      >
        <div
          style={{
            display: "inline-flex",
            padding: 2,
            borderRadius: 7,
            background: A.bg,
            border: `1px solid ${A.border}`,
            gap: 2,
          }}
        >
          <button
            type="button"
            onClick={() => setMode("strongest")}
            title={`All ${(layers || []).length} ThemePulse layers ranked 100→0 by live Layer RS`}
            style={{
              background: viewMode === "strongest" ? "rgba(251,191,36,0.16)" : "transparent",
              border: `1px solid ${viewMode === "strongest" ? "#fbbf24" : "transparent"}`,
              color: viewMode === "strongest" ? "#fbbf24" : A.textDim,
              borderRadius: 5,
              padding: "3px 10px",
              fontSize: 11.5,
              fontWeight: viewMode === "strongest" ? 800 : 600,
              cursor: "pointer",
            }}
          >
            Strongest Layers ({(layers || []).length})
          </button>
          <button
            type="button"
            onClick={() => setMode("stocks")}
            title="Top liquid leaders (>50d, $20M+, RS ≥ 75) pulled automatically from the strongest layers"
            style={{
              background: viewMode === "stocks" ? `${A.green}1e` : "transparent",
              border: `1px solid ${viewMode === "stocks" ? A.green : "transparent"}`,
              color: viewMode === "stocks" ? A.green : A.textDim,
              borderRadius: 5,
              padding: "3px 10px",
              fontSize: 11.5,
              fontWeight: viewMode === "stocks" ? 800 : 600,
              cursor: "pointer",
            }}
          >
            Top Stocks ({topStockSeeds.length})
          </button>
          <button
            type="button"
            onClick={() => setMode("flow")}
            title="Side-by-side Rotating In / Out bars + Druckenmiller ROC² inflections"
            style={{
              background: viewMode === "flow" ? `${A.cyan || A.blue}1e` : "transparent",
              border: `1px solid ${viewMode === "flow" ? (A.cyan || A.blue) : "transparent"}`,
              color: viewMode === "flow" ? (A.cyan || A.blue) : A.textDim,
              borderRadius: 5,
              padding: "3px 10px",
              fontSize: 11.5,
              fontWeight: viewMode === "flow" ? 800 : 600,
              cursor: "pointer",
            }}
          >
            Rotating In / Out
          </button>
        </div>

        <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginLeft: "auto" }}>
          <Pill
            on={noHealth}
            accent="#f472b6"
            onClick={toggleNoHealth}
            title="Hide Healthcare layers (Biotech, Pharma, MedTech, Providers)"
          >
            No Health
          </Pill>
          <input
            type="search"
            value={layerQuery}
            onChange={(e) => setLayerQuery(e.target.value)}
            placeholder="Search layer, theme, or ticker…"
            aria-label="Search layer, theme, or ticker"
            style={{
              width: 195,
              background: A.bg,
              color: A.text,
              border: `1px solid ${layerQuery ? (A.cyan || A.border) : A.border}`,
              borderRadius: 5,
              padding: "3px 8px",
              fontSize: 11,
              fontFamily: MONO,
              outline: "none",
            }}
          />
        </div>
      </div>

      {viewMode === "strongest" ? (
        <div>
          {/* Row 2 (Strongest): Status pills + Theme filter + Full Metrics toggle */}
          <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            {LAYER_STATUS_TABS.map(([k, lbl]) => {
              const acc = k === "all" ? A.text : statusColor(k, A);
              return (
                <Pill
                  key={k}
                  on={statusFilter === k}
                  accent={acc}
                  onClick={() => {
                    setStatusFilter(k);
                    if (layerSort?.k === "surge") setLayerSort({ k: "rank", d: "desc" });
                  }}
                  title={k === "all" ? "All ThemePulse layers ranked 100→0 by live Layer RS" : STATUS[k]?.hint}
                >
                  {lbl} {statusCounts[k] ?? 0}
                </Pill>
              );
            })}
            <Pill
              on={statusFilter === "surging"}
              accent="#fb923c"
              onClick={() => {
                if (statusFilter === "surging") {
                  setStatusFilter("all");
                  setLayerSort({ k: "rank", d: "desc" });
                } else {
                  setStatusFilter("surging");
                  setLayerSort({ k: "surge", d: "desc" });
                }
              }}
              title="Live intraday surging layers ranked by median Chg% vs SPY × % green × ZVR pace (spots rotations before EOD)"
            >
              🔥 Surging{rotQuotesAt ? " Live" : ""} {statusCounts.surging ?? 0}
            </Pill>
            {!theme && themeChoices.length > 0 && (
              <select
                aria-label="Filter by theme"
                value={themePick}
                onChange={(e) => setThemePick(e.target.value)}
                style={{
                  background: A.bg,
                  color: themePick ? A.text : A.textDim,
                  border: `1px solid ${themePick ? (A.cyan || A.border) : A.border}`,
                  borderRadius: 5,
                  padding: "2px 6px",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <option value="">All Themes ({themeChoices.length})</option>
                {themeChoices.map(([tName, cnt]) => (
                  <option key={tName} value={tName}>{tName} ({cnt})</option>
                ))}
              </select>
            )}
            <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
              {rotQuotesAt && (
                <span style={{ fontSize: 10, fontFamily: MONO, color: A.green }} title="Live 60s intraday quotes active for layer heat & volume pace">
                  ● live
                </span>
              )}
              <Pill
                on={fullMetrics}
                accent={A.cyan || A.blue}
                onClick={() => setFullMetrics((v) => !v)}
                title="Toggle full 16-column institutional metrics (1m, $Vol, 10d spark, Trend, Volume, RS 90+, 80+ of 20, Held)"
              >
                {fullMetrics ? "Clean View" : "Full Metrics"}
              </Pill>
            </div>
          </div>

          {fullMetrics ? (
            <LayerTable
              rows={strongestRows}
              A={A}
              onTicker={onTicker}
              chartTicker={chartTicker}
              stockMap={stockMap}
              showPeak={statusFilter === "weak" || statusFilter === "brk"}
              members={members}
              expanded={expandedLayerKey}
              onToggle={toggleInlineLayer}
              sort={layerSort}
              onSort={setLayerSort}
              inlineExpand
              maxHeight={expandedLayerKey ? 720 : 620}
            />
          ) : (
            <div style={{ overflowX: "auto", maxHeight: expandedLayerKey ? 720 : 620, overflowY: "auto" }}>
              {strongestRows.length === 0 ? (
                <div style={{ fontSize: 11.5, color: A.textMuted, padding: "12px 4px" }}>No layers match the active filters.</div>
              ) : (
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead style={{ position: "sticky", top: 0, background: A.bgCard || A.bg, zIndex: 2 }}>
                    <tr>
                      {shSimple("name", "Layer", "left")}
                      {shSimple("rank", "Layer RS", "right", "Live Layer RS rank (100→0) with visual strength bar")}
                      {shSimple("w1", "1W", "right", "1-week Layer RS rank change")}
                      {shSimple("roc2", "ROC²", "right", "Druckenmiller 2nd Derivative: (now − w1) − (w1 − w2). Spots layers inflecting upward (↗) or accelerating (▲) early, and rollovers (↘).")}
                      {shSimple("today", "Today", "right", "Live 60s median intraday move of layer members + green/total breadth")}
                      {shSimple("rvol", "Vol×", "right", "Live pace-adjusted average member relative volume (ZVR) — spots institutional money rotating in")}
                      {shSimple("thrust", "Day Thrust", "right", "Median % × pace-adjusted $Vol× × dollar-flow alignment")}
                      {shSimple("mbr", "Mbr RS", "right", "Median member stock RS")}
                      <th style={th(A, "left")}>Strongest Names</th>
                    </tr>
                  </thead>
                  <tbody>
                    {strongestRows.map((l) => {
                      const c = statusColor(l.st, A);
                      const all = (members?.[l.key] || (l.holds || []).map((h) => h.t))
                        .filter((t) => stockMap[t])
                        .sort((a, b) => (stockMap[b]?.rs_rank ?? 0) - (stockMap[a]?.rs_rank ?? 0));
                      const topNames = all.slice(0, 4);
                      const isOpen = expandedLayerKey === l.key;
                      const hasChartTicker = Boolean(chartTicker && all.includes(chartTicker));
                      const df = l.dayFlow;
                      const lh = liveHeat.byKey.get(l.key) || null;
                      const liveMed = lh?.medChg ?? l.today;
                      const liveGreen = lh ? lh.green : df?.green;
                      const liveN = lh ? lh.n : df?.n;
                      const liveVolX = lh?.avgZvr ?? df?.rvol ?? null;
                      const todayTip = lh
                        ? `${lh.hasLive ? "Live 60s" : "Session"} median ${lh.medChg >= 0 ? "+" : ""}${lh.medChg.toFixed(1)}%${lh.vsSpy != null ? ` (${lh.vsSpy >= 0 ? "+" : ""}${lh.vsSpy.toFixed(1)}% vsSPY)` : ""} · ${lh.green}/${lh.n} green (${lh.pctGreen}%)${lh.topMovers.length ? ` · Top: ${lh.topMovers.map((m) => `${m.t} ${m.chg >= 0 ? "+" : ""}${m.chg}%`).join(", ")}` : ""}`
                        : undefined;
                      const b = l.stats;
                      const flags = layerFlags(l);
                      const d2 = computeDruckenmillerRoc2(l);
                      const rsPct = Math.max(0, Math.min(100, l.now ?? 0));
                      return (
                        <React.Fragment key={l.key}>
                          <tr
                            className={hasChartTicker && !isOpen ? "tp-click-row tp-row-active" : "tp-click-row"}
                            onClick={() => toggleInlineLayer(l)}
                            title={isOpen ? "Click to collapse members" : "Click to expand all member tickers below"}
                            style={{
                              cursor: "pointer",
                              background: isOpen ? A.bgHover : "transparent",
                              boxShadow: isOpen ? `inset 3px 0 0 ${c}` : hasChartTicker ? `inset 2px 0 0 ${A.green}` : "none",
                            }}
                          >
                            <td style={{ ...td(A), minWidth: 160 }}>
                              <div style={{ color: A.text, fontWeight: 600, display: "flex", alignItems: "center", gap: 5 }}>
                                <span style={{ color: isOpen ? c : A.textMuted, fontSize: 10, fontFamily: MONO }}>{isOpen ? "▾" : "▸"}</span>
                                <span>{l.name}</span>
                              </div>
                              <div style={{ fontSize: 10, color: A.textMuted, paddingLeft: 13 }}>
                                {l.theme}
                                {flags.slice(0, 2).map(([k, why]) => {
                                  const fCol = k === "confirmed" || k === "steady" ? A.green : k === "unconfirmed" || k === "spiky" ? A.textMuted : k === "exiting" ? A.red : A.yellow;
                                  return (
                                    <span key={k} title={why} style={{ marginLeft: 5, padding: "0 4px", borderRadius: 3, fontSize: 9.5, fontWeight: 700, fontFamily: MONO, border: `1px solid ${fCol}88`, color: fCol }}>
                                      {k}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td
                              title={l.rankLive ? `Live — ${l.now_close} at close (${l.now - l.now_close >= 0 ? "+" : ""}${l.now - l.now_close} today)` : `Layer RS ${l.now}/100`}
                              style={{ ...td(A, "right"), whiteSpace: "nowrap" }}
                            >
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 7, justifyContent: "flex-end" }}>
                                <div style={{ width: 58, height: 6, background: `${A.border}66`, borderRadius: 3, overflow: "hidden" }}>
                                  <div style={{ width: `${rsPct}%`, height: "100%", background: c, borderRadius: 3 }} />
                                </div>
                                <span style={{ color: c, fontWeight: 800, fontFamily: MONO, minWidth: 26, textAlign: "right" }}>
                                  {l.now}
                                  {l.rankLive && l.now !== l.now_close ? (
                                    <span style={{ fontSize: 9, color: l.now > l.now_close ? A.green : A.red }}>{l.now > l.now_close ? "▲" : "▼"}</span>
                                  ) : null}
                                </span>
                              </div>
                            </td>
                            <td style={td(A, "right")}><Delta v={l.w1 != null ? l.now - l.w1 : null} A={A} /></td>
                            <td
                              title={d2?.tip}
                              style={{
                                ...td(A, "right"),
                                color: roc2Color(d2, A),
                                fontWeight: d2 && (Math.abs(d2.roc2) >= 12 || d2.regime === "inflect" || d2.regime === "rollover") ? 700 : 500,
                                fontFamily: MONO,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {d2 ? `${fmtRoc2(d2.roc2)}${d2.mark ? ` ${d2.mark}` : ""}` : "—"}
                            </td>
                            <td title={todayTip} style={{ ...td(A, "right"), whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                              <span style={{ color: liveMed == null ? A.textMuted : liveMed >= 0 ? A.green : A.red, fontWeight: 700 }}>
                                {liveMed == null ? "—" : `${liveMed > 0 ? "+" : ""}${liveMed.toFixed(1)}%`}
                              </span>
                              {liveN > 0 && <span style={{ color: A.textMuted, fontSize: 10, marginLeft: 4 }}>{liveGreen}/{liveN}</span>}
                            </td>
                            <td
                              title={liveVolX != null ? `Pace-adjusted average relative volume across liquid layer members (${liveVolX.toFixed(2)}×)` : undefined}
                              style={{
                                ...td(A, "right"),
                                color: liveVolX == null ? A.textMuted : liveVolX >= 1.8 ? "#fbbf24" : liveVolX >= 1.3 ? A.green : A.textDim,
                                fontWeight: liveVolX != null && liveVolX >= 1.3 ? 700 : 500,
                                fontFamily: MONO,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {liveVolX != null ? `${liveVolX.toFixed(1)}×` : "—"}
                            </td>
                            <td
                              style={{
                                ...td(A, "right"),
                                color: df?.thrust == null ? A.textMuted : df.thrust > 0 ? A.green : df.thrust < 0 ? A.red : A.textMuted,
                                fontWeight: df?.thrust != null && Math.abs(df.thrust) >= 5 ? 700 : 500,
                                fontFamily: MONO,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {df?.thrust != null ? `${df.thrust > 0 ? "+" : ""}${df.thrust.toFixed(1)}` : "—"}
                            </td>
                            <td style={{ ...td(A, "right"), color: b?.rsMed == null ? A.textMuted : b.rsMed >= 80 ? A.green : b.rsMed >= 60 ? A.yellow : A.red, fontFamily: MONO }}>
                              {b?.rsMed ?? "—"}
                            </td>
                            <td style={{ ...td(A), whiteSpace: "normal", minWidth: 150 }}>
                              {topNames.map((t) => (
                                <TickerChip
                                  key={t}
                                  t={t}
                                  onClick={(tk) => onTicker?.(tk)}
                                  active={chartTicker === t}
                                  A={A}
                                  dim={(stockMap[t]?.rs_rank ?? 0) < 80}
                                />
                              ))}
                              {all.length > 4 && <span style={{ fontSize: 10, color: A.textMuted }}>+{all.length - 4}</span>}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr onClick={(e) => e.stopPropagation()}>
                              <td
                                colSpan={9}
                                style={{
                                  padding: "8px 10px 10px 12px",
                                  background: A.bg,
                                  borderBottom: `1px solid ${A.border}`,
                                  boxShadow: `inset 3px 0 0 ${c}`,
                                }}
                              >
                                <LayerMembers
                                  A={A}
                                  layer={l}
                                  tickers={members?.[l.key] || (l.holds || []).map((h) => h.t)}
                                  stockMap={stockMap}
                                  onTicker={onTicker}
                                  chartTicker={chartTicker}
                                  maxHeight={340}
                                  onClose={() => setExpandedLayerKey(null)}
                                />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      ) : viewMode === "stocks" ? (
        <div>
          {/* Row 2 (Top Stocks): Layer pool + per-layer cap + Fresh + Copy Tickers */}
          <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            {[
              ["all", "All Layers", A.text, "No layer filter — top liquid leaders across all ThemePulse layers"],
              ["surging", `🔥 Surging${rotQuotesAt ? " Live" : ""}`, "#fb923c", "Top liquid stocks inside today's top 18 live surging layers (median Chg% vs SPY × % green × ZVR pace — spots intraday rotations before EOD)"],
              ["rs80", "Layer RS ≥ 80", A.green, "Top liquid stocks from every layer with Layer RS ≥ 80 or Leading status"],
              ["lead", "Leading Only", "#fbbf24", "Top liquid stocks strictly inside confirmed Leading layers"],
              ["roc2", "Top ROC² Inflecting", "#c084fc", "Top liquid stocks inside the fastest accelerating / inflecting layers (Druckenmiller ROC² > 0)"],
              ["rs1d", "RS Rank (1D)", "#38bdf8", "Top liquid stocks inside today's top 18 fastest-rising layers by 1-Day Layer RS gain (now − d1)"],
            ].map(([k, lbl, acc, tip]) => (
              <Pill
                key={k}
                on={stockPool === k}
                accent={acc}
                onClick={() => setStockPool(stockPool === k && k !== "all" ? "all" : k)}
                title={tip}
              >
                {lbl}
              </Pill>
            ))}

            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            {[2, 3, 5].map((cap) => (
              <Pill
                key={cap}
                on={perLayerCap === cap}
                onClick={() => setPerLayerCap(cap)}
                title={`Take up to top ${cap} highest-RS liquid stocks per layer`}
              >
                Top {cap}/layer
              </Pill>
            ))}

            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            <Pill
              on={onlyFreshStocks}
              accent={A.cyan || A.blue}
              onClick={() => setOnlyFreshStocks((v) => !v)}
              title="Only fresh setups near 20d SMA (not extended > 2× ADR)"
            >
              Fresh
            </Pill>

            <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 10.5, fontFamily: MONO, color: A.textMuted }}>
                {topStockRows.length} stocks · {topLayerSources.length} layers{topQuotesAt ? " · live" : ""}
              </span>
              <CopyTickersBtn
                tickers={topStockRows.map((r) => r.ticker)}
                A={A}
                label="Copy Tickers"
                title="Copy visible Top Stocks in Top Layers for TradingView"
              />
            </div>
          </div>

          <div style={{ overflowX: "auto", maxHeight: 620, overflowY: "auto" }}>
            {topStockRows.length === 0 ? (
              <div style={{ fontSize: 11.5, color: A.textMuted, padding: "12px 4px" }}>No liquid leaders match the current layer pool &amp; filters.</div>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead style={{ position: "sticky", top: 0, background: A.bgCard || A.bg, zIndex: 2 }}>
                  <tr>
                    {shStock("ticker", "Ticker", "left")}
                    {shStock("layer", "Theme · Layer", "left")}
                    {shStock("layerRs", "Lyr RS", "right", "Live Layer RS rank (0–100)")}
                    {shStock("roc2", "ROC²", "right", "Druckenmiller 2nd Derivative on the stock's layer")}
                    {shStock("aplus", "A+", "right", "Actionable-Now A+ Setup Grade (0–100)")}
                    {shStock("thrust", "Thr", "right", "ADR-adjusted Stock Thrust: (Chg% ÷ ADR%) × ZVR")}
                    {shStock("adr", "ADR")}
                    {shStock("chg", "Chg%")}
                    {shStock("fromOpen", "Opn%", "right", "Intraday gain/loss from today's open")}
                    {shStock("zvr", "ZVR", "right", "Zanger Volume Ratio vs 10d intraday volume profile")}
                    {shStock("cr", "CR", "right", "Closing Range")}
                    {shStock("rs", "RS")}
                    {shStock("eps", "EPS")}
                    {shStock("off52", "52wH")}
                  </tr>
                </thead>
                <tbody>
                  {topStockRows.map((m) => {
                    const isCharted = chartTicker === m.ticker;
                    const gc = m.grade === "A+" ? A.green : m.grade === "A" ? (A.cyan || A.blue) : m.grade === "B" ? "#f59e0b" : A.textMuted;
                    const lCol = statusColor(m.layerSt, A);
                    const d2 = m.roc2Obj;
                    const fmtP = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
                    const pCol = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);
                    return (
                      <tr
                        key={m.ticker}
                        data-nav={m.ticker}
                        className={isCharted ? "tp-click-row tp-row-active" : "tp-click-row"}
                        onClick={() => onTicker?.(m.ticker)}
                        style={{
                          cursor: "pointer",
                          background: isCharted ? A.bgHover : "transparent",
                          boxShadow: isCharted ? `inset 2px 0 0 ${A.green}` : "none",
                        }}
                      >
                        <td style={{ ...td(A), whiteSpace: "nowrap" }}>
                          <FlagButton t={m.ticker} A={A} />
                          <span style={{ fontFamily: MONO, fontWeight: 800, color: A.text, marginLeft: 3 }}>{m.ticker}</span>
                          {m.isBreakout && <span title={m.breakoutTypes?.join(" + ")} style={{ marginLeft: 3, fontSize: 10 }}>🔥</span>}
                        </td>
                        <td style={{ ...td(A), fontSize: 11, maxWidth: 210, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`${m.theme} · ${m.layer}`}>
                          <strong style={{ color: A.text }}>{m.layer}</strong>
                          <span style={{ color: A.textMuted }}> · {m.theme}</span>
                        </td>
                        <td
                          title={m.layer1d != null ? `Layer RS ${m.layerRs} (${m.layer1d > 0 ? "+" : ""}${m.layer1d} 1D)` : undefined}
                          style={{ ...td(A, "right"), fontFamily: MONO, fontWeight: 800, color: lCol, whiteSpace: "nowrap" }}
                        >
                          {m.layerRs ?? "—"}
                          {stockPool === "rs1d" && m.layer1d != null && (
                            <span style={{ fontSize: 9.5, fontWeight: 700, color: m.layer1d >= 0 ? A.green : A.red, marginLeft: 4 }}>
                              {m.layer1d > 0 ? "+" : ""}{Math.round(m.layer1d)}
                            </span>
                          )}
                        </td>
                        <td
                          title={d2?.tip}
                          style={{
                            ...td(A, "right"),
                            fontFamily: MONO,
                            color: roc2Color(d2, A),
                            fontWeight: d2 && (Math.abs(d2.roc2) >= 12 || d2.regime === "inflect" || d2.regime === "rollover") ? 700 : 500,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {d2 ? `${fmtRoc2(d2.roc2)}${d2.mark ? d2.mark : ""}` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), whiteSpace: "nowrap" }} title={m.aPlusTip}>
                          <span
                            style={{
                              fontFamily: MONO,
                              fontSize: 10,
                              fontWeight: 800,
                              padding: "1px 5px",
                              borderRadius: 4,
                              color: gc,
                              background: `${gc}1a`,
                              border: `1px solid ${gc}66`,
                            }}
                          >
                            {m.grade} {m.aPlusScore}
                          </span>
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, fontWeight: m.thrust != null && Math.abs(m.thrust) >= 1.5 ? 700 : 500, color: m.thrust == null ? A.textMuted : m.thrust > 0 ? A.green : A.red }}>
                          {m.thrust != null ? `${m.thrust > 0 ? "+" : ""}${m.thrust.toFixed(1)}` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: (m.adr ?? 0) >= 4 ? (A.cyan || A.blue) : A.textDim }}>
                          {m.adr != null ? `${m.adr.toFixed(1)}%` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, fontWeight: 700, color: pCol(m.chg) }}>
                          {fmtP(m.chg)}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: pCol(m.fromOpen) }}>
                          {fmtP(m.fromOpen)}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: (m.zvr ?? 0) >= 1.5 ? A.green : A.textDim, fontWeight: (m.zvr ?? 0) >= 1.8 ? 700 : 400 }}>
                          {m.zvr != null ? `${m.zvr.toFixed(1)}x` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: (m.cr ?? 0) >= 75 ? A.green : (m.cr ?? 100) <= 35 ? A.red : A.textDim }}>
                          {m.cr != null ? `${m.cr}%` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, fontWeight: 700, color: (m.rs ?? 0) >= 90 ? A.green : A.text }}>
                          {m.rs ?? "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: A.textDim }}>
                          {m.eps != null ? `${m.eps}${m.epsAccel ? "▲" : ""}` : "—"}
                        </td>
                        <td style={{ ...td(A, "right"), fontFamily: MONO, color: m.off52 != null && m.off52 >= -5 ? A.green : A.textMuted }}>
                          {fmtP(m.off52)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div>
          {/* Row 2 (Flow): Single compact contextual filter bar */}
          <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            {[
              ["50", ">50d", "5-session EMA smoothed % of members above 50-day SMA"],
              ["20", ">20d", "5-session EMA smoothed % of members above 20-day SMA"],
              ["200", ">200d", "5-session EMA smoothed % of members above 200-day SMA"],
              ["rs", "RS", "Raw 0–100 layer/theme RS rank change"],
              ["roc2", "ROC²", "Druckenmiller 2nd Derivative: (now − w1) − (w1 − w2) acceleration"],
            ].map(([k, l, tip]) => (
              <Pill key={k} on={measure === k} accent={k === "roc2" ? "#c084fc" : undefined} onClick={() => setM(k)} title={tip}>{l}</Pill>
            ))}

            {!isRoc2Measure && (
              <>
                <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
                {[["d1", "1D"], ["w1", "1W"], ["m1", "1M"]].map(([k, l]) => (
                  <Pill key={k} on={period === k} onClick={() => setP(k)}>{l}</Pill>
                ))}
              </>
            )}

            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            <Pill on={group === "layers"} onClick={() => { setGroup("layers"); setPicked(null); }}>Layers</Pill>
            <Pill on={group === "themes"} onClick={() => { setGroup("themes"); setPicked(null); }}>Themes</Pill>

            <select
              aria-label="Filter by quadrant"
              value={quadFilter}
              onChange={(e) => { setQuadFilter(e.target.value); setPicked(null); }}
              style={{
                background: A.bg,
                color: quadFilter !== "ALL" ? quadColor(quadFilter, A) : A.textDim,
                border: `1px solid ${quadFilter !== "ALL" ? quadColor(quadFilter, A) : A.border}`,
                borderRadius: 5,
                padding: "2px 6px",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <option value="ALL">All Quadrants ({allItems.length})</option>
              {QUAD_ORDER.map((q) => (
                <option key={q} value={q}>{QUAD_META[q].label} ({quadCounts[q]})</option>
              ))}
            </select>

            <div style={{ marginLeft: "auto", display: "inline-flex", gap: 5, alignItems: "center" }}>
              <Pill on={showAll} onClick={() => setShowAll((v) => !v)} title="Show every layer instead of top 12 each side">
                {showAll ? "Top 12" : "All"}
              </Pill>
              <Pill
                on={chartOpen}
                accent={A.cyan || A.blue}
                onClick={() => setChartOpen((v) => !v)}
                title="Toggle 20-session history comparison chart"
              >
                {chartOpen ? "▾" : "▸"} Chart ({lineItems.length})
              </Pill>
            </div>
          </div>

          {/* Side-by-Side ROTATING IN (left) | ROTATING OUT (right) */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14, alignItems: "start" }}>
            <div style={{ border: `1px solid ${A.border}`, borderTop: `2px solid ${A.green}`, borderRadius: 8, padding: "8px 8px 6px", background: A.bg }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "0 6px 6px", borderBottom: `1px solid ${A.border}88`, marginBottom: 4 }}>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: A.green, letterSpacing: 0.4 }}>
                  ROTATING IN · {isRoc2Measure ? "ROC² > 0" : `${what} (${periodLabel})`}
                </span>
                <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>ROC² · {isRoc2Measure ? "RS" : "Δ → Now"}</span>
              </div>
              {ins.length ? ins.map((x) => FlowBar(x, "in")) : <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 6px" }}>None.</div>}
            </div>

            <div style={{ border: `1px solid ${A.border}`, borderTop: `2px solid ${A.red}`, borderRadius: 8, padding: "8px 8px 6px", background: A.bg }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "0 6px 6px", borderBottom: `1px solid ${A.border}88`, marginBottom: 4 }}>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: A.red, letterSpacing: 0.4 }}>
                  ROTATING OUT · {isRoc2Measure ? "ROC² < 0" : `${what} (${periodLabel})`}
                </span>
                <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>ROC² · {isRoc2Measure ? "RS" : "Δ → Now"}</span>
              </div>
              {outs.length ? outs.map((x) => FlowBar(x, "out")) : <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 6px" }}>None.</div>}
            </div>
          </div>

          {/* Collapsible 20d History Line Chart */}
          {chartOpen && lineItems.length > 0 && (
            <div style={{ position: "relative", marginTop: 12, padding: "10px 12px", border: `1px solid ${A.border}`, borderRadius: 8, background: A.bg }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: A.text }}>
                  {breadthOn ? `${what} · ` : "Layer RS History · "}last {n} sessions
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {lineItems.map((x, i) => (
                    <span key={x.key} style={{ fontSize: 10, color: A.textDim }}>
                      <span style={{ display: "inline-block", width: 10, height: 2, verticalAlign: "middle", marginRight: 4, background: hues[i] }} />
                      <span onClick={() => open(x)} title={`Open ${x.name}`} style={{ cursor: "pointer", textDecoration: "underline dotted", textUnderlineOffset: 2 }}>{x.name}</span>
                      <span onClick={() => toggleLine(x.key)} title="Remove from chart" style={{ cursor: "pointer", marginLeft: 3, color: A.textMuted }}>✕</span>
                    </span>
                  ))}
                </div>
              </div>
              <svg
                viewBox={`0 0 ${W} ${H}`}
                style={{ width: "100%", height: "auto", display: "block" }}
                onMouseMove={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  const px = ((e.clientX - r.left) / r.width) * W;
                  const i = Math.round(((px - padL) / (W - padL - padR)) * (n - 1));
                  setHover(i >= 0 && i < n ? i : null);
                }}
                onMouseLeave={() => setHover(null)}
              >
                {(breadthOn ? [0, 25, 50, 75, 100] : [0, 25, 50, 75, 88, 100]).map((v) => (
                  <g key={v}>
                    <line
                      x1={padL}
                      x2={W - padR}
                      y1={Y(v)}
                      y2={Y(v)}
                      stroke={v === 88 ? A.green : A.border}
                      strokeOpacity={v === 88 ? 0.5 : 1}
                      strokeDasharray={v === 88 ? "3 3" : undefined}
                      strokeWidth={1}
                    />
                    <text x={padL - 4} y={Y(v) + 3} fontSize="9" textAnchor="end" fill={A.textMuted}>{v}</text>
                  </g>
                ))}
                {!breadthOn && <text x={W - padR + 2} y={Y(88) - 2} fontSize="8" fill={A.textMuted}>lead ≥ 88</text>}
                {sd[0] && <text x={padL} y={H - 4} fontSize="9" fill={A.textMuted}>{sd[0]}</text>}
                {sd[n - 1] && <text x={W - padR} y={H - 4} fontSize="9" textAnchor="end" fill={A.textMuted}>{sd[n - 1]}</text>}
                {lineItems.map((x, i) => (
                  <g key={x.key}>
                    <path d={path(x.hist)} fill="none" stroke={hues[i]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    <text
                      x={W - padR + 6}
                      y={endY[i] + 3}
                      fontSize="10"
                      fill={A.textDim}
                      onClick={() => open(x)}
                      style={{ cursor: "pointer", textDecoration: "underline dotted" }}
                    >
                      <title>{`Open ${x.name}`}</title>
                      <tspan fill={hues[i]}>●</tspan> {x.name.length > 16 ? `${x.name.slice(0, 15)}…` : x.name} {Math.round(x.now)}{unit}
                    </text>
                  </g>
                ))}
                {hover != null && (
                  <g>
                    <line x1={X(hover)} x2={X(hover)} y1={padT} y2={H - padB} stroke={A.textMuted} strokeWidth={1} />
                    {lineItems.map((x, i) => x.hist?.[hover] != null && (
                      <circle key={x.key} cx={X(hover)} cy={Y(x.hist[hover])} r={4} fill={hues[i]} stroke={A.bgCard} strokeWidth={2} />
                    ))}
                  </g>
                )}
              </svg>
              {hover != null && (
                <div
                  style={{
                    position: "absolute",
                    top: 40,
                    left: `${Math.min(70, (X(hover) / W) * 100 + 2)}%`,
                    background: A.bgCard,
                    border: `1px solid ${A.border}`,
                    borderRadius: 6,
                    padding: "5px 8px",
                    fontSize: 10,
                    color: A.text,
                    pointerEvents: "none",
                    whiteSpace: "nowrap",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
                  }}
                >
                  <div style={{ color: A.textMuted, marginBottom: 2 }}>{sd[hover]}</div>
                  {lineItems.map((x, i) => (
                    <div key={x.key}>
                      <span style={{ color: hues[i] }}>●</span> {x.name}{" "}
                      <b>{x.hist?.[hover] != null ? `${Math.round(x.hist[hover])}${unit}` : "—"}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default RotationView;
