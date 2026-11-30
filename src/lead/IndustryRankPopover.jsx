// IndustryRankPopover — Portal modal launched from ChartPanelInline's
// "#1 of 47 · Ind RS 66" top-bar buttons:
//   Tab 1 ("peers"):      All peer stocks in the selected industry ranked #1..#N by EPS + RS
//   Tab 2 ("industries"): All industry groups ranked 99..1 by Industry RS with Top-3 leaders

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CopyTickersBtn, FlagButton, MONO, TierMark } from "./core.jsx";
import { classifyBaseStructure } from "./oneilMath.js";

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

export function IndustryRankPopover({
  A,
  oneilIndex,
  activeTicker,
  initialGroup,
  initialTab = "peers", // "peers" | "industries"
  onClose,
  onTicker,
}) {
  const [tab, setTab] = useState(initialTab);
  const [selectedGroup, setSelectedGroup] = useState(initialGroup || null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const allIndustries = useMemo(() => {
    if (!oneilIndex?.groupStatsByName) return [];
    return [...oneilIndex.groupStatsByName.values()].sort(
      (a, b) => (b.groupRank - a.groupRank) || (b.medianRs - a.medianRs) || a.group.localeCompare(b.group)
    );
  }, [oneilIndex]);

  const activeGroupName = selectedGroup || initialGroup || allIndustries[0]?.group || null;
  const groupStats = activeGroupName ? oneilIndex?.groupStatsByName?.get(activeGroupName) || null : null;

  const normQ = query.trim().toLowerCase();

  const peerRows = useMemo(() => {
    if (!groupStats?.ranked) return [];
    return groupStats.ranked
      .map((r, idx) => {
        const s = r.stock || {};
        const chg = s.chg_live ?? s.change_pct ?? null;
        const off52 = s.off_52w_high ?? null;
        const stage = classifyBaseStructure(s).stage;
        return {
          rank: idx + 1,
          t: r.ticker,
          company: s.company || "",
          epsRank: r.epsRank,
          rs: r.rs,
          combined: r.combined,
          epsYoy: r.epsYoy,
          chg,
          off52,
          stage,
        };
      })
      .filter((r) => !normQ || `${r.t} ${r.company}`.toLowerCase().includes(normQ));
  }, [groupStats, normQ]);

  const industryRows = useMemo(() => {
    return allIndustries.filter((g) => {
      if (!normQ) return true;
      const hay = `${g.group} ${(g.top3Tickers || []).join(" ")}`.toLowerCase();
      return hay.includes(normQ);
    });
  }, [allIndustries, normQ]);

  if (!oneilIndex) return null;

  const copyTickers = tab === "peers"
    ? peerRows.map((r) => r.t)
    : industryRows.flatMap((g) => g.top3Tickers || []);

  const stageClr = (st) =>
    st === "1B" ? A.green : st === "2B" ? (A.cyan || "#38bdf8") : st === "3B" ? "#fbbf24" : A.red;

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

  const node = (
    <div
      role="dialog"
      aria-label="Industry & Peer Ranking"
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
          width: "min(760px, 95vw)",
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
          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <button
              type="button"
              onClick={() => { setTab("peers"); setQuery(""); }}
              style={{
                background: tab === "peers" ? `${A.green}1f` : "transparent",
                border: `1px solid ${tab === "peers" ? A.green : A.border}`,
                color: tab === "peers" ? A.green : A.textDim,
                borderRadius: 6,
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: tab === "peers" ? 800 : 600,
                cursor: "pointer",
                fontFamily: MONO,
              }}
            >
              Peers ({groupStats?.memberCount ?? 0})
            </button>
            <button
              type="button"
              onClick={() => { setTab("industries"); setQuery(""); }}
              style={{
                background: tab === "industries" ? `${A.cyan || "#38bdf8"}1f` : "transparent",
                border: `1px solid ${tab === "industries" ? (A.cyan || "#38bdf8") : A.border}`,
                color: tab === "industries" ? (A.cyan || "#38bdf8") : A.textDim,
                borderRadius: 6,
                padding: "4px 10px",
                fontSize: 11,
                fontWeight: tab === "industries" ? 800 : 600,
                cursor: "pointer",
                fontFamily: MONO,
              }}
            >
              All Industries ({allIndustries.length})
            </button>
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === "peers" ? "Filter peers…" : "Filter industries or tickers…"}
            style={{
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 6,
              color: A.text,
              fontFamily: MONO,
              fontSize: 11,
              padding: "3px 8px",
              width: 170,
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
          {tab === "peers" && groupStats ? (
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
          ) : (
            <>
              <span>All {allIndustries.length} operating-equity industry groups (≥3 peers) ranked 99→1 by group RS</span>
              <span style={{ color: A.textMuted }}>· click any row to inspect its peers</span>
            </>
          )}
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, overflowY: "auto", overflowX: "auto" }}>
          {tab === "peers" ? (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle("right")}>#</th>
                  <th style={thStyle("left")}>Ticker</th>
                  <th style={thStyle("left")}>Company</th>
                  <th style={thStyle("right")} title="Combined EPS Rating + RS Rank">EPS+RS</th>
                  <th style={thStyle("right")}>EPS</th>
                  <th style={thStyle("right")}>RS</th>
                  <th style={thStyle("right")}>Stage</th>
                  <th style={thStyle("right")}>52W</th>
                  <th style={thStyle("right")}>Chg%</th>
                </tr>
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
                      <td style={tdStyle("left")}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                          <FlagButton t={r.t} A={A} />
                          <strong style={{ color: isCurrent ? (A.cyan || "#38bdf8") : A.text }}>{r.t}</strong>
                          <TierMark t={r.t} />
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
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
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(node, document.body);
  }
  return node;
}

export default IndustryRankPopover;
