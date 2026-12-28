// IndustryRankPopover — Portal modal launched from ChartPanelInline's
// "#1 of 47 · Ind RS 66 · Layer RS 94" top-bar buttons:
//   Tab 1 ("peers"):      All peer stocks in the selected Industry (or Layer) ranked #1..#N
//   Tab 2 ("industries"): All industry groups ranked 99..1 by Industry RS with Top-3 leaders
//   Tab 3 ("layers"):     All ThemePulse layers ranked 100..0 by Layer RS with 1W Δ & Top-3 leaders

import { useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  CopyTickersBtn,
  FlagButton,
  MONO,
  RslDot,
  SetupGradePill,
  TierCtx,
  TierMark,
  evalSetupGrade,
  useRvolProfiles,
  useScanQuotes,
  zvrFor,
} from "./core.jsx";
import { getBlueDotInfo } from "./atrStrengthMath.js";
import { classifyBaseStructure } from "./oneilMath.js";
import WhyScoredPopover from "./WhyScoredPopover.jsx";

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

export function IndustryRankPopover({
  A,
  oneilIndex,
  stockMap = null,
  tickerLayer = null,
  rsLayers = null,
  activeTicker,
  initialGroup,
  initialLayerKey = null, // `${themeId}::${name}` or layer name
  initialTab = "peers", // "peers" | "industries" | "layers"
  initialPeerScope = null, // optional override: "layer" | "industry"
  onClose,
  onTicker,
}) {
  const tiers = useContext(TierCtx);
  const profiles = useRvolProfiles();
  const [tab, setTab] = useState(initialTab);
  const [peerScope, setPeerScope] = useState(initialPeerScope || (initialTab === "layers" ? "layer" : "industry")); // "industry" | "layer"
  const [selectedGroup, setSelectedGroup] = useState(initialGroup || null);
  const [selectedLayerKey, setSelectedLayerKey] = useState(initialLayerKey || null);
  const [peerSortBy, setPeerSortBy] = useState("rank"); // "rank" | "grade" | "zvr" | "chg" | "fromOpen"
  const [whyEval, setWhyEval] = useState(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (whyEval) setWhyEval(null);
        else onClose?.();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, whyEval]);

  const allIndustries = useMemo(() => {
    if (!oneilIndex?.groupStatsByName) return [];
    return [...oneilIndex.groupStatsByName.values()].sort(
      (a, b) => (b.groupRank - a.groupRank) || (b.medianRs - a.medianRs) || a.group.localeCompare(b.group)
    );
  }, [oneilIndex]);

  const allLayers = useMemo(() => {
    if (!Array.isArray(rsLayers)) return [];
    return rsLayers
      .filter((l) => l && l.name && typeof l.now === "number")
      .map((l) => {
        const key = `${l.themeId || l.theme || ""}::${l.name}`;
        const delta1w = typeof l.w1 === "number" ? Math.round(l.now - l.w1) : null;
        const holds = Array.isArray(l.holds) ? l.holds : [];
        return {
          ...l,
          key,
          delta1w,
          holds,
          top3Tickers: holds.slice(0, 3).map((h) => h.t).filter(Boolean),
        };
      })
      .sort((a, b) => (b.now - a.now) || ((b.rsWk ?? -99) - (a.rsWk ?? -99)) || a.name.localeCompare(b.name));
  }, [rsLayers]);

  const activeGroupName = selectedGroup || initialGroup || allIndustries[0]?.group || null;
  const groupStats = activeGroupName ? oneilIndex?.groupStatsByName?.get(activeGroupName) || null : null;

  const activeLayerObj = useMemo(() => {
    if (!allLayers.length) return null;
    if (selectedLayerKey) {
      const hit = allLayers.find((l) => l.key === selectedLayerKey || l.name === selectedLayerKey);
      if (hit) return hit;
    }
    if (initialLayerKey) {
      const hit = allLayers.find((l) => l.key === initialLayerKey || l.name === initialLayerKey);
      if (hit) return hit;
    }
    return allLayers[0];
  }, [allLayers, selectedLayerKey, initialLayerKey]);

  const normQ = query.trim().toLowerCase();

  const layerPeerTickers = useMemo(() => {
    if (peerScope !== "layer" || !activeLayerObj) return [];
    return (activeLayerObj.holds || []).map((h) => h.t).filter(Boolean);
  }, [peerScope, activeLayerObj]);
  const { quotes: peerQuotes, at: peerQuotesAt } = useScanQuotes(
    layerPeerTickers,
    tab === "peers" && peerScope === "layer" && layerPeerTickers.length > 0
  );

  const peerRows = useMemo(() => {
    let base = [];
    if (peerScope === "layer" && activeLayerObj) {
      base = (activeLayerObj.holds || [])
        .map((h) => {
          const t = h.t;
          const s = stockMap?.[t] || {};
          const q = peerQuotes.get(t) || null;
          const epsRank = oneilIndex?.epsRankByTicker?.get(t) ?? s.eps_rating ?? 50;
          const rs = s.rs_rank ?? h.s ?? 0;
          const px = q?.rthPrice ?? q?.price ?? s.close ?? null;
          const chg = typeof q?.change === "number" && Number.isFinite(q.change)
            ? q.change
            : (q?.previousClose > 0 && px > 0 ? ((px / q.previousClose) - 1) * 100 : (s.chg_live ?? s.change_pct ?? null));
          const openPx = q?.open > 0 ? q.open : (s.open > 0 ? s.open : null);
          const fromOpen = openPx > 0 && px > 0 ? ((px / openPx) - 1) * 100 : null;
          let zvr = q && s.ticker ? zvrFor(s, q, profiles) : null;
          if (zvr == null && s.rel_volume > 0) zvr = s.rel_volume;
          const off52 = s.hi52_lvl > 0 && px > 0 ? ((px / s.hi52_lvl) - 1) * 100 : (s.off_52w_high ?? null);
          const stage = s.ticker ? classifyBaseStructure(s).stage : "—";
          const gradeEval = s.ticker
            ? evalSetupGrade({ s, q, layer: tickerLayer?.[t], tiers, profiles, stockMap, tickerLayer, rsLayers })
            : null;
          return {
            t,
            company: s.company || "",
            epsRank: Math.round(epsRank),
            rs: Math.round(rs),
            combined: Math.round(epsRank + rs),
            chg,
            fromOpen,
            zvr: zvr != null ? Math.round(zvr * 100) / 100 : null,
            off52,
            stage,
            blueDotTip: getBlueDotInfo(s).tip,
            gradeEval,
            gradeScore: gradeEval?.score ?? -1,
          };
        })
        .sort((a, b) => (b.rs - a.rs) || (b.epsRank - a.epsRank) || a.t.localeCompare(b.t))
        .map((r, idx) => ({ ...r, rank: idx + 1 }));
    } else if (groupStats?.ranked) {
      base = groupStats.ranked.map((r, idx) => {
        const s = stockMap?.[r.ticker] || r.stock || {};
        const chg = s.chg_live ?? s.change_pct ?? null;
        const off52 = s.off_52w_high ?? null;
        const stage = classifyBaseStructure(s).stage;
        const gradeEval = s.ticker
          ? evalSetupGrade({ s, q: null, layer: tickerLayer?.[r.ticker], tiers, profiles, stockMap, tickerLayer, rsLayers })
          : null;
        return {
          rank: idx + 1,
          t: r.ticker,
          company: s.company || "",
          epsRank: r.epsRank,
          rs: r.rs,
          combined: r.combined,
          chg,
          fromOpen: null,
          zvr: s.rel_volume > 0 ? Math.round(s.rel_volume * 100) / 100 : null,
          off52,
          stage,
          blueDotTip: getBlueDotInfo(s).tip,
          gradeEval,
          gradeScore: gradeEval?.score ?? -1,
        };
      });
    }

    const filtered = base.filter((r) => !normQ || `${r.t} ${r.company}`.toLowerCase().includes(normQ));
    if (peerSortBy === "grade") {
      return [...filtered].sort((a, b) => (b.gradeScore - a.gradeScore) || (a.rank - b.rank));
    }
    if (peerSortBy === "zvr") {
      return [...filtered].sort((a, b) => ((b.zvr ?? -1) - (a.zvr ?? -1)) || (a.rank - b.rank));
    }
    if (peerSortBy === "chg") {
      return [...filtered].sort((a, b) => ((b.chg ?? -999) - (a.chg ?? -999)) || (a.rank - b.rank));
    }
    if (peerSortBy === "fromOpen") {
      return [...filtered].sort((a, b) => ((b.fromOpen ?? -999) - (a.fromOpen ?? -999)) || (a.rank - b.rank));
    }
    if (peerSortBy === "off52") {
      return [...filtered].sort((a, b) => ((b.off52 ?? -999) - (a.off52 ?? -999)) || (a.rank - b.rank));
    }
    return filtered;
  }, [peerScope, activeLayerObj, groupStats, stockMap, tickerLayer, tiers, profiles, rsLayers, oneilIndex, normQ, peerSortBy, peerQuotes]);

  const industryRows = useMemo(() => {
    return allIndustries.filter((g) => {
      if (!normQ) return true;
      const hay = `${g.group} ${(g.top3Tickers || []).join(" ")}`.toLowerCase();
      return hay.includes(normQ);
    });
  }, [allIndustries, normQ]);

  const layerRows = useMemo(() => {
    return allLayers.filter((l) => {
      if (!normQ) return true;
      const hay = `${l.theme || ""} ${l.name} ${(l.top3Tickers || []).join(" ")}`.toLowerCase();
      return hay.includes(normQ);
    });
  }, [allLayers, normQ]);

  if (!oneilIndex && !allLayers.length) return null;

  const copyTickers = tab === "peers"
    ? peerRows.map((r) => r.t)
    : tab === "industries"
      ? industryRows.flatMap((g) => g.top3Tickers || [])
      : layerRows.flatMap((l) => l.top3Tickers || []);

  const stageClr = (st) =>
    st === "1B" ? A.green : st === "2B" ? (A.cyan || "#38bdf8") : st === "3B" ? "#fbbf24" : st === "4B+" ? A.red : A.textMuted;

  const thStyle = (align = "left") => ({
    textAlign: align,
    padding: "6px 7px",
    fontSize: 10,
    fontFamily: MONO,
    fontWeight: 700,
    color: A.textMuted,
    borderBottom: `1px solid ${A.border}`,
    background: A.bgCard,
    position: "sticky",
    top: 0,
    zIndex: 1,
    whiteSpace: "nowrap",
  });

  const tdStyle = (align = "left", extra = {}) => ({
    textAlign: align,
    padding: "5px 7px",
    fontSize: 11,
    fontFamily: MONO,
    borderBottom: `1px solid ${A.border}`,
    whiteSpace: "nowrap",
    ...extra,
  });

  const peerTabCount = peerScope === "layer"
    ? (activeLayerObj?.holds?.length ?? activeLayerObj?.n ?? 0)
    : (groupStats?.memberCount ?? 0);

  const node = (
    <div
      role="dialog"
      aria-label="Industry, Layer & Peer Ranking"
      onClick={() => onClose?.()}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 260,
        background: "rgba(0, 0, 0, 0.56)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(820px, 95vw)",
          maxHeight: "84vh",
          background: A.bgCard,
          color: A.text,
          border: `1px solid ${A.borderLight || A.border}`,
          borderRadius: 10,
          boxShadow: A.shadow || "0 16px 48px rgba(0, 0, 0, 0.5)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderBottom: `1px solid ${A.border}`,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => { setTab("peers"); setQuery(""); }}
              style={{
                background: tab === "peers" ? `${A.green}1f` : "transparent",
                border: `1px solid ${tab === "peers" ? A.green : A.border}`,
                color: tab === "peers" ? A.green : A.textDim,
                borderRadius: 6,
                padding: "4px 9px",
                fontSize: 11,
                fontWeight: tab === "peers" ? 800 : 600,
                cursor: "pointer",
                fontFamily: MONO,
              }}
            >
              {peerScope === "layer" ? "Layer Peers" : "Ind Peers"} ({peerTabCount})
            </button>
            <button
              type="button"
              onClick={() => { setTab("industries"); setQuery(""); }}
              style={{
                background: tab === "industries" ? `${A.cyan || "#38bdf8"}1f` : "transparent",
                border: `1px solid ${tab === "industries" ? (A.cyan || "#38bdf8") : A.border}`,
                color: tab === "industries" ? (A.cyan || "#38bdf8") : A.textDim,
                borderRadius: 6,
                padding: "4px 9px",
                fontSize: 11,
                fontWeight: tab === "industries" ? 800 : 600,
                cursor: "pointer",
                fontFamily: MONO,
              }}
            >
              Industries ({allIndustries.length})
            </button>
            {allLayers.length > 0 && (
              <button
                type="button"
                onClick={() => { setTab("layers"); setQuery(""); }}
                style={{
                  background: tab === "layers" ? "#fbbf241f" : "transparent",
                  border: `1px solid ${tab === "layers" ? "#fbbf24" : A.border}`,
                  color: tab === "layers" ? "#fbbf24" : A.textDim,
                  borderRadius: 6,
                  padding: "4px 9px",
                  fontSize: 11,
                  fontWeight: tab === "layers" ? 800 : 600,
                  cursor: "pointer",
                  fontFamily: MONO,
                }}
              >
                Layers ({allLayers.length})
              </button>
            )}
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              tab === "peers"
                ? "Filter peers…"
                : tab === "industries"
                  ? "Filter industries or tickers…"
                  : "Filter layers, themes, or tickers…"
            }
            style={{
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 6,
              color: A.text,
              fontFamily: MONO,
              fontSize: 11,
              padding: "3px 8px",
              width: 175,
              outline: "none",
            }}
          />

          <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <CopyTickersBtn A={A} tickers={copyTickers} label="Copy TV" />
            <button
              type="button"
              onClick={() => onClose?.()}
              aria-label="Close"
              title="Close (Esc)"
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textMuted,
                borderRadius: 6,
                padding: "3px 8px",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Sub-header context */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "6px 14px",
            borderBottom: `1px solid ${A.border}`,
            background: A.bgRow,
            fontSize: 10.5,
            fontFamily: MONO,
            color: A.textDim,
            flexWrap: "wrap",
          }}
        >
          {tab === "peers" && peerScope === "layer" && activeLayerObj ? (
            <>
              <strong style={{ color: "#fbbf24" }}>{activeLayerObj.theme} • {activeLayerObj.name}</strong>
              <span>
                Layer RS{" "}
                <strong style={{ color: activeLayerObj.now >= 75 ? A.green : activeLayerObj.now >= 50 ? "#fbbf24" : A.textMuted }}>
                  {activeLayerObj.now}/100
                </strong>
              </span>
              {activeLayerObj.b20 != null && <span>&gt;20d <strong style={{ color: A.text }}>{activeLayerObj.b20}%</strong></span>}
              <span>Ranked by <strong>RS</strong> · click headers to sort · click any peer to load chart</span>
              {peerQuotesAt && (
                <span style={{ color: A.green, fontWeight: 700, marginLeft: "auto" }}>● LIVE</span>
              )}
            </>
          ) : tab === "peers" && groupStats ? (
            <>
              <strong style={{ color: A.text }}>{groupStats.group}</strong>
              <span>
                Ind RS{" "}
                <strong style={{ color: groupStats.groupRank >= 75 ? A.green : groupStats.groupRank >= 50 ? "#fbbf24" : A.textMuted }}>
                  {groupStats.groupRank}/99
                </strong>
              </span>
              <span>Median RS <strong style={{ color: A.text }}>{groupStats.medianRs}</strong></span>
              <span>Ranked by <strong>EPS + RS</strong> · click any peer to load chart</span>
              {groupStats.washOverWarning && (
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: "1px 5px",
                    borderRadius: 3,
                    color: "#fbbf24",
                    background: "#fbbf241f",
                    border: "1px solid #fbbf2466",
                  }}
                >
                  ⚠ WASH-OVER ({groupStats.crackingLeaders.join(", ")})
                </span>
              )}
            </>
          ) : tab === "industries" ? (
            <>
              <span>All {allIndustries.length} operating-equity industry groups (≥3 peers) ranked 99→1 by group RS</span>
              <span style={{ color: A.textMuted }}>· click any row to inspect its peers</span>
            </>
          ) : (
            <>
              <span>All {allLayers.length} ThemePulse layers ranked 100→0 by live Layer RS</span>
              <span style={{ color: A.textMuted }}>· click any row to inspect its layer members</span>
            </>
          )}
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, overflowY: "auto", overflowX: "auto" }}>
          {tab === "peers" ? (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                {peerScope === "layer" ? (
                  <tr>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "rank" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy("rank")}
                      title="Sort by peer RS rank"
                    >
                      #{peerSortBy === "rank" ? " ↑" : ""}
                    </th>
                    <th style={thStyle("left")}>Ticker</th>
                    <th style={thStyle("left")}>Company</th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "rank" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy("rank")}
                      title="Sort by Relative Strength rank"
                    >
                      RS{peerSortBy === "rank" ? " ↓" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("left"), cursor: "pointer", color: peerSortBy === "grade" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "grade" ? "rank" : "grade"))}
                      title="Sort by ThemePulse Factor Score & Percentile (P1–P99) — click any badge for breakdown"
                    >
                      Score{peerSortBy === "grade" ? " ↓" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "zvr" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "zvr" ? "rank" : "zvr"))}
                      title="Sort by pace-adjusted Zanger Volume Ratio (ZVR)"
                    >
                      ZVR{peerSortBy === "zvr" ? " ↓" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "chg" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "chg" ? "rank" : "chg"))}
                      title="Sort by session % change"
                    >
                      Chg%{peerSortBy === "chg" ? " ↓" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "fromOpen" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "fromOpen" ? "rank" : "fromOpen"))}
                      title="Sort by intraday % move from today's open"
                    >
                      Opn%{peerSortBy === "fromOpen" ? " ↓" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "off52" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "off52" ? "rank" : "off52"))}
                      title="Sort by % from 52-week high (closest to / above highs first)"
                    >
                      52wH{peerSortBy === "off52" ? " ↓" : ""}
                    </th>
                  </tr>
                ) : (
                  <tr>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "rank" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy("rank")}
                      title="Sort by peer rank"
                    >
                      #{peerSortBy === "rank" ? " ↑" : ""}
                    </th>
                    <th
                      style={{ ...thStyle("left"), cursor: "pointer", color: peerSortBy === "grade" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "grade" ? "rank" : "grade"))}
                      title="Sort by ThemePulse Factor Score & Percentile (P1–P99) — click any badge for breakdown"
                    >
                      Score{peerSortBy === "grade" ? " ↓" : ""}
                    </th>
                    <th style={thStyle("left")}>Ticker</th>
                    <th style={thStyle("left")}>Company</th>
                    <th style={thStyle("right")} title="Combined EPS Rating + RS Rank">EPS+RS</th>
                    <th style={thStyle("right")}>EPS</th>
                    <th style={thStyle("right")}>RS</th>
                    <th style={thStyle("right")}>Stage</th>
                    <th
                      style={{ ...thStyle("right"), cursor: "pointer", color: peerSortBy === "off52" ? A.text : A.textMuted }}
                      onClick={() => setPeerSortBy((p) => (p === "off52" ? "rank" : "off52"))}
                      title="Sort by % from 52-week high"
                    >
                      52wH{peerSortBy === "off52" ? " ↓" : ""}
                    </th>
                    <th style={thStyle("right")}>Chg%</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {peerRows.map((r) => {
                  const isCurrent = r.t === activeTicker;
                  const isTop3 = r.rank <= 3;
                  return (
                    <tr
                      key={r.t}
                      className="tp-click-row"
                      onClick={() => {
                        onTicker?.(r.t);
                        onClose?.();
                      }}
                      style={{
                        cursor: "pointer",
                        background: isCurrent ? `${A.cyan || "#38bdf8"}1a` : "transparent",
                        boxShadow: isCurrent ? `inset 3px 0 0 ${A.cyan || "#38bdf8"}` : "none",
                      }}
                    >
                      <td style={tdStyle("right", { color: isTop3 ? A.green : A.textMuted, fontWeight: isTop3 ? 800 : 500 })}>
                        #{r.rank}
                      </td>
                      {peerScope === "layer" ? (
                        <>
                          <td style={tdStyle("left")}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <FlagButton t={r.t} A={A} />
                              <strong style={{ color: isCurrent ? (A.cyan || "#38bdf8") : A.text }}>{r.t}</strong>
                              <TierMark t={r.t} />
                              <RslDot tip={r.blueDotTip} A={A} />
                            </span>
                          </td>
                          <td style={tdStyle("left", { color: A.textDim, fontFamily: "inherit", fontSize: 11, maxWidth: 210, overflow: "hidden", textOverflow: "ellipsis" })}>
                            {r.company || "—"}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? "#fbbf24" : A.red })}>
                            {r.rs}
                          </td>
                          <td style={tdStyle("left")}>
                            <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={setWhyEval} />
                          </td>
                          <td
                            style={tdStyle("right", {
                              fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 500,
                              color: r.zvr == null ? A.textMuted : r.zvr >= 2.0 ? "#fbbf24" : r.zvr >= 1.5 ? A.green : A.textDim,
                            })}
                          >
                            {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 700, color: r.chg == null ? A.textMuted : r.chg >= 0 ? A.green : A.red })}>
                            {fmtPct(r.chg, 1)}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 600, color: r.fromOpen == null ? A.textMuted : r.fromOpen >= 0 ? A.green : A.red })}>
                            {fmtPct(r.fromOpen, 1)}
                          </td>
                          <td style={tdStyle("right", { fontWeight: (r.off52 ?? -99) >= -5 ? 700 : 500, color: (r.off52 ?? -99) >= -10 ? A.green : A.textDim })}>
                            {fmtPct(r.off52, 1)}
                          </td>
                        </>
                      ) : (
                        <>
                          <td style={tdStyle("left")}>
                            <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={setWhyEval} />
                          </td>
                          <td style={tdStyle("left")}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <FlagButton t={r.t} A={A} />
                              <strong style={{ color: isCurrent ? (A.cyan || "#38bdf8") : A.text }}>{r.t}</strong>
                              <TierMark t={r.t} />
                              <RslDot tip={r.blueDotTip} A={A} />
                            </span>
                          </td>
                          <td style={tdStyle("left", { color: A.textDim, fontFamily: "inherit", fontSize: 11, maxWidth: 210, overflow: "hidden", textOverflow: "ellipsis" })}>
                            {r.company || "—"}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 800, color: r.combined >= 170 ? A.green : A.text })}>
                            {r.combined}
                          </td>
                          <td style={tdStyle("right", { color: r.epsRank >= 80 ? A.green : A.textDim, fontWeight: r.epsRank >= 80 ? 700 : 400 })}>
                            {r.epsRank}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? "#fbbf24" : A.red })}>
                            {r.rs}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 700, color: stageClr(r.stage) })}>
                            {r.stage}
                          </td>
                          <td style={tdStyle("right", { color: (r.off52 ?? -99) >= -10 ? A.green : A.textDim })}>
                            {fmtPct(r.off52, 1)}
                          </td>
                          <td style={tdStyle("right", { fontWeight: 700, color: r.chg == null ? A.textMuted : r.chg >= 0 ? A.green : A.red })}>
                            {fmtPct(r.chg, 1)}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : tab === "industries" ? (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle("right")}>Ind RS</th>
                  <th style={thStyle("left")}>Industry Group</th>
                  <th style={thStyle("right")}>Peers</th>
                  <th style={thStyle("right")}>Med RS</th>
                  <th style={thStyle("left")}>Top 3 Leaders (EPS+RS)</th>
                </tr>
              </thead>
              <tbody>
                {industryRows.map((g) => {
                  const isCurrent = g.group === initialGroup;
                  const indClr = g.groupRank >= 75 ? A.green : g.groupRank >= 50 ? "#fbbf24" : A.textMuted;
                  return (
                    <tr
                      key={g.group}
                      className="tp-click-row"
                      onClick={() => {
                        setSelectedGroup(g.group);
                        setPeerScope("industry");
                        setTab("peers");
                        setQuery("");
                      }}
                      style={{
                        cursor: "pointer",
                        background: isCurrent ? `${A.cyan || "#38bdf8"}1a` : "transparent",
                        boxShadow: isCurrent ? `inset 3px 0 0 ${A.cyan || "#38bdf8"}` : "none",
                      }}
                    >
                      <td style={tdStyle("right", { fontWeight: 800, color: indClr })}>
                        {g.groupRank}
                      </td>
                      <td style={tdStyle("left", { color: isCurrent ? (A.cyan || "#38bdf8") : A.text, fontWeight: isCurrent ? 700 : 600, fontFamily: "inherit", fontSize: 11.5 })}>
                        <span>{g.group}</span>
                        {g.washOverWarning && (
                          <span
                            title={`Top leader cracking: ${g.crackingLeaders.join(", ")}`}
                            style={{ marginLeft: 6, fontSize: 9, fontFamily: MONO, fontWeight: 800, padding: "0.5px 4px", borderRadius: 3, color: "#fbbf24", background: "#fbbf241f", border: "1px solid #fbbf2466" }}
                          >
                            ⚠ WASH-OVER
                          </span>
                        )}
                      </td>
                      <td style={tdStyle("right", { color: A.textDim })}>{g.memberCount}</td>
                      <td style={tdStyle("right", { color: g.medianRs >= 70 ? A.green : A.textDim, fontWeight: g.medianRs >= 70 ? 700 : 400 })}>
                        {g.medianRs}
                      </td>
                      <td style={tdStyle("left")}>
                        <span style={{ display: "inline-flex", gap: 5, flexWrap: "wrap" }}>
                          {(g.top3Tickers || []).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTicker?.(t);
                                onClose?.();
                              }}
                              title={`Open ${t} chart`}
                              style={{
                                background: t === activeTicker ? `${A.cyan || "#38bdf8"}28` : A.bgRow,
                                border: `1px solid ${t === activeTicker ? (A.cyan || "#38bdf8") : A.border}`,
                                color: t === activeTicker ? (A.cyan || "#38bdf8") : A.text,
                                borderRadius: 4,
                                padding: "1px 5px",
                                fontSize: 10,
                                fontFamily: MONO,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {t}
                            </button>
                          ))}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle("right")}>Layer RS</th>
                  <th style={thStyle("right")} title="1-week Layer RS rank change">1W Δ</th>
                  <th style={thStyle("left")}>Theme • Layer</th>
                  <th style={thStyle("right")}>Peers</th>
                  <th style={thStyle("right")} title="% of layer members above 20d SMA">&gt;20d</th>
                  <th style={thStyle("left")}>Top 3 Leaders</th>
                </tr>
              </thead>
              <tbody>
                {layerRows.map((l) => {
                  const isCurrent = l.key === initialLayerKey || l.name === initialLayerKey;
                  const lClr = l.now >= 75 ? A.green : l.now >= 50 ? "#fbbf24" : A.textMuted;
                  const dClr = l.delta1w == null ? A.textMuted : l.delta1w > 0 ? A.green : l.delta1w < 0 ? A.red : A.textDim;
                  return (
                    <tr
                      key={l.key}
                      className="tp-click-row"
                      onClick={() => {
                        setSelectedLayerKey(l.key);
                        setPeerScope("layer");
                        setTab("peers");
                        setQuery("");
                      }}
                      style={{
                        cursor: "pointer",
                        background: isCurrent ? "#fbbf241a" : "transparent",
                        boxShadow: isCurrent ? "inset 3px 0 0 #fbbf24" : "none",
                      }}
                    >
                      <td style={tdStyle("right", { fontWeight: 800, color: lClr })}>
                        {l.now}
                      </td>
                      <td style={tdStyle("right", { fontWeight: 700, color: dClr })}>
                        {l.delta1w == null ? "—" : `${l.delta1w > 0 ? "+" : ""}${l.delta1w}`}
                      </td>
                      <td style={tdStyle("left", { color: isCurrent ? "#fbbf24" : A.text, fontWeight: isCurrent ? 700 : 600, fontFamily: "inherit", fontSize: 11.5 })}>
                        {l.theme && <span style={{ color: A.textMuted, fontWeight: 500 }}>{l.theme} · </span>}
                        <span>{l.name}</span>
                      </td>
                      <td style={tdStyle("right", { color: A.textDim })}>{l.n ?? l.holds.length}</td>
                      <td style={tdStyle("right", { color: (l.b20 ?? 0) >= 70 ? A.green : (l.b20 ?? 100) <= 35 ? A.red : A.textDim, fontWeight: (l.b20 ?? 0) >= 70 ? 700 : 400 })}>
                        {l.b20 != null ? `${l.b20}%` : "—"}
                      </td>
                      <td style={tdStyle("left")}>
                        <span style={{ display: "inline-flex", gap: 5, flexWrap: "wrap" }}>
                          {(l.top3Tickers || []).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTicker?.(t);
                                onClose?.();
                              }}
                              title={`Open ${t} chart`}
                              style={{
                                background: t === activeTicker ? `${A.cyan || "#38bdf8"}28` : A.bgRow,
                                border: `1px solid ${t === activeTicker ? (A.cyan || "#38bdf8") : A.border}`,
                                color: t === activeTicker ? (A.cyan || "#38bdf8") : A.text,
                                borderRadius: 4,
                                padding: "1px 5px",
                                fontSize: 10,
                                fontFamily: MONO,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {t}
                            </button>
                          ))}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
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
            onClose?.();
          }}
        />
      )}
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(node, document.body);
  }
  return node;
}

export default IndustryRankPopover;
