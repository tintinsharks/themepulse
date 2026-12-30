// CalmOptionsSurface.jsx — Ultra-clean 1-Row Strike & Profit Visualizer
// Keeps the calm dark obsidian aesthetic & stacked green/red equalizer payoff bars
// with zero 10-row IV heatmap clutter and zero options-Greeks jargon.

import { useMemo, useState } from "react";
import { quantizeEqualizer } from "./calmSurfaceMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

function fmtExpShort(iso) {
  if (!iso || iso.length < 10) return "—";
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function fmtUsd(v, signed = false) {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.round(Math.abs(v)).toLocaleString();
  if (signed) return `${v >= 0 ? "+" : "−"}$${abs}`;
  return v < 0 ? `−$${abs}` : `$${abs}`;
}

function fmtStrike(k) {
  if (k == null) return "—";
  return Number.isInteger(k) ? `$${k}` : `$${k.toFixed(1)}`;
}

/**
 * Sample ~15–17 evenly spaced strikes around spot while always keeping
 * the active campaign strikes (floor, short put, ATM, short call, call wing).
 */
function buildCalmStrikeTrack({
  spot,
  activeChain,
  shortPutStrike,
  longPutStrike,
  shortCallStrike,
  longCallStrike,
  maxCols = 17,
}) {
  if (!(spot > 0)) return [];

  const rawSet = new Set();
  for (const c of [...(activeChain?.puts || []), ...(activeChain?.calls || [])]) {
    if (typeof c?.strike === "number" && Number.isFinite(c.strike) && c.strike > 0) {
      const ratio = c.strike / spot;
      if (ratio >= 0.72 && ratio <= 1.34) rawSet.add(c.strike);
    }
  }
  const mustKeep = [longPutStrike, shortPutStrike, shortCallStrike, longCallStrike].filter(
    (k) => typeof k === "number" && Number.isFinite(k) && k > 0
  );
  mustKeep.forEach((k) => rawSet.add(k));

  const sorted = [...rawSet].sort((a, b) => a - b);
  if (!sorted.length) return [];

  const atmStrike = sorted.reduce(
    (best, k) => (Math.abs(k - spot) < Math.abs(best - spot) ? k : best),
    sorted[0]
  );
  const pinned = new Set([...mustKeep, atmStrike, sorted[0], sorted[sorted.length - 1]]);

  if (sorted.length <= maxCols) return sorted;

  // Evenly pick remaining slots across the range
  const chosen = new Set(pinned);
  const step = (sorted.length - 1) / (maxCols - 1);
  for (let i = 0; i < maxCols && chosen.size < maxCols; i++) {
    const idx = Math.min(sorted.length - 1, Math.round(i * step));
    chosen.add(sorted[idx]);
  }
  return [...chosen].sort((a, b) => a - b);
}

export function CalmOptionsSurface({
  ticker,
  spot,
  changePct = null,
  expirations = [],
  activeChain = null,
  sma50 = null,
  ejectPx = null,
  eject2k = null,
  selectedExpUnix = null,
  onSelectExp = null,
  shares = 150,
  entryPx = null,
  putQty = 1,
  callQty = 1,
  activePut = null,
  activePutWing = null,
  activeCall = null,
  activeCallWing = null,
  campaign = null,
  onPickPutStrike = null,
  onPickPutWingStrike = null,
  onPickCallStrike = null,
  onHoverStrike = null,
  loading = false,
  A = {},
}) {
  // Which handle the user wants to move when clicking a strike on the Put side
  const [editHandle, setEditHandle] = useState("shortPut"); // "floor" | "shortPut" | "shortCall"
  const [hoverIdx, setHoverIdx] = useState(null);

  const bgSurface = "#0b111e";
  const bgTile = "rgba(15, 23, 42, 0.72)";
  const border = A.border || "rgba(148,163,184,0.18)";
  const text = A.text || "#f1f5f9";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#64748b";
  const teal = "#2dd4bf";
  const green = "#34d399";
  const red = "#f43f5e";
  const amber = "#f59e0b";
  const cyan = "#38bdf8";

  const spK = putQty > 0 ? activePut?.strike ?? null : null;
  const lpK = putQty > 0 ? activePutWing?.strike ?? null : null;
  const scK = callQty > 0 ? activeCall?.strike ?? null : null;
  const lcK = callQty > 0 ? activeCallWing?.strike ?? null : null;
  const effEntry = entryPx > 0 ? entryPx : spot;

  const strikes = useMemo(
    () =>
      buildCalmStrikeTrack({
        spot,
        activeChain,
        shortPutStrike: spK,
        longPutStrike: lpK,
        shortCallStrike: scK,
        longCallStrike: lcK,
        maxCols: 17,
      }),
    [spot, activeChain, spK, lpK, scK, lcK]
  );

  // Exact dollar P&L at expiration for each strike on the 1-row bar
  const trackData = useMemo(() => {
    if (!strikes.length || !(spot > 0) || !(effEntry > 0)) return [];
    const spMid = activePut?.mid ?? 0;
    const lpMid = activePutWing?.mid ?? 0;
    const scMid = activeCall?.mid ?? 0;
    const lcMid = activeCallWing?.mid ?? 0;

    return strikes.map((px) => {
      const stockPnl = (px - effEntry) * shares;
      const spPnl = spK != null ? (spMid - Math.max(0, spK - px)) * 100 * putQty : 0;
      const lpPnl = lpK != null ? (Math.max(0, lpK - px) - lpMid) * 100 * putQty : 0;
      const scPnl = scK != null ? (scMid - Math.max(0, px - scK)) * 100 * callQty : 0;
      const lcPnl = lcK != null ? (Math.max(0, px - lcK) - lcMid) * 100 * callQty : 0;
      const totalPnl = Math.round(stockPnl + spPnl + lpPnl + scPnl + lcPnl);
      const plainStockPnl = Math.round(stockPnl);
      const vsStock = totalPnl - plainStockPnl;
      const movePct = ((px - spot) / spot) * 100;
      return {
        px,
        totalPnl,
        plainStockPnl,
        vsStock,
        movePct,
      };
    });
  }, [strikes, spot, effEntry, shares, putQty, callQty, spK, lpK, scK, lcK, activePut, activePutWing, activeCall, activeCallWing]);

  const payoffBars = useMemo(
    () => quantizeEqualizer(trackData.map((d) => d.totalPnl), { maxBars: 7, signed: true }),
    [trackData]
  );

  // Closest index to spot & 50d SMA
  const atmIdx = useMemo(() => {
    if (!strikes.length || !(spot > 0)) return -1;
    return strikes.reduce(
      (best, k, i) => (Math.abs(k - spot) < Math.abs(strikes[best] - spot) ? i : best),
      0
    );
  }, [strikes, spot]);

  const sma50Idx = useMemo(() => {
    if (!strikes.length || !(sma50 > 0)) return -1;
    const idx = strikes.reduce(
      (best, k, i) => (Math.abs(k - sma50) < Math.abs(strikes[best] - sma50) ? i : best),
      0
    );
    return Math.abs(strikes[idx] - sma50) / sma50 <= 0.04 ? idx : -1;
  }, [strikes, sma50]);

  const effEjectPx = eject2k?.ejectPx ?? ejectPx ?? null;
  const ejectIdx = useMemo(() => {
    if (!strikes.length || !(effEjectPx > 0)) return -1;
    return strikes.reduce(
      (best, k, i) => (Math.abs(k - effEjectPx) < Math.abs(strikes[best] - effEjectPx) ? i : best),
      0
    );
  }, [strikes, effEjectPx]);

  const lpIdx = lpK != null ? strikes.indexOf(lpK) : -1;
  const spIdx = spK != null ? strikes.indexOf(spK) : -1;
  const scIdx = scK != null ? strikes.indexOf(scK) : -1;

  // Compact list of 5 cleanest expirations for top pill switcher
  const expPills = useMemo(() => {
    if (!Array.isArray(expirations) || !expirations.length) return [];
    return expirations.slice(0, 6);
  }, [expirations]);

  // Exact dollar P&L at key plain-English scenarios (Drops to Short Put / Flat / Rallies to Short Call)
  const dropAtShortPutPnl = useMemo(() => {
    if (spK == null) return null;
    const hit = trackData.find((d) => d.px === spK);
    return hit ? hit.totalPnl : null;
  }, [trackData, spK]);

  const handleStrikeClick = (px) => {
    if (!(spot > 0)) return;
    if (px >= spot) {
      onPickCallStrike?.(px);
      setEditHandle("shortCall");
      return;
    }
    if (editHandle === "floor" && spK != null && px < spK) {
      onPickPutWingStrike?.(px);
      return;
    }
    onPickPutStrike?.(px);
  };

  if (loading && !strikes.length) {
    return (
      <div
        style={{
          background: bgSurface,
          border: `1px solid ${border}`,
          borderRadius: 14,
          padding: "24px 18px",
          textAlign: "center",
          fontFamily: MONO,
          fontSize: 11.5,
          color: textMuted,
        }}
      >
        Loading interactive strike &amp; profit map for {ticker}…
      </div>
    );
  }

  if (!strikes.length || !(spot > 0)) return null;

  const hovered = hoverIdx != null ? trackData[hoverIdx] : null;
  const totalCredit = campaign?.totalCredit ?? 0;
  const netBasis = campaign?.netBasis ?? effEntry;
  const uncappedSh = campaign?.uncappedShares ?? Math.max(0, shares - callQty * 100);
  const upsideLocked = campaign?.upsideTotalAtCallStrikePnl ?? null;
  const maxPutRisk = campaign?.maxPutSpreadLoss ?? null;
  const showDropAtPut = dropAtShortPutPnl;

  return (
    <div
      style={{
        background: bgSurface,
        border: `1px solid ${border}`,
        borderRadius: 14,
        padding: "16px 18px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 14,
        userSelect: "none",
        boxShadow: "0 10px 30px rgba(2, 6, 23, 0.45)",
      }}
    >
      {/* 1. Calm Header: Ticker + Spot + Clean 1-Row Expiration Pills */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 14.5,
              fontWeight: 800,
              color: text,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: green,
                boxShadow: `0 0 8px ${green}`,
              }}
            />
            {ticker}
          </span>
          <span style={{ fontFamily: MONO, fontSize: 13.5, fontWeight: 700, color: textDim }}>
            ${spot.toFixed(2)}
          </span>
          {changePct != null && (
            <span
              style={{
                fontFamily: MONO,
                fontSize: 12,
                fontWeight: 700,
                color: changePct >= 0 ? green : red,
              }}
            >
              {changePct >= 0 ? "+" : ""}
              {changePct.toFixed(2)}%
            </span>
          )}
          <span
            style={{
              fontFamily: MONO,
              fontSize: 10.5,
              color: textMuted,
              padding: "2px 8px",
              borderRadius: 999,
              background: "rgba(148,163,184,0.08)",
              border: `1px solid ${border}`,
            }}
          >
            {shares} shares · <strong style={{ color: uncappedSh > 0 ? green : amber }}>{uncappedSh} uncapped</strong>
          </span>
        </div>

        {/* Clean Expiration Switcher Pills */}
        {expPills.length > 0 && (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              background: "rgba(15, 23, 42, 0.9)",
              border: `1px solid ${border}`,
              borderRadius: 999,
              padding: 3,
              flexWrap: "wrap",
            }}
          >
            {expPills.map((ex) => {
              const active = ex.unix === selectedExpUnix;
              return (
                <button
                  key={ex.unix}
                  type="button"
                  onClick={() => onSelectExp?.(ex.unix)}
                  title={
                    ex.erBeforeExpiry
                      ? `⚠ Earnings falls before ${ex.date}`
                      : `✓ Earnings-safe (${ex.dte} days)`
                  }
                  style={{
                    background: active ? "rgba(56, 189, 248, 0.20)" : "transparent",
                    color: active ? "#e0f2fe" : ex.erBeforeExpiry ? amber : textMuted,
                    border: "none",
                    borderRadius: 999,
                    padding: "4px 10px",
                    fontFamily: MONO,
                    fontSize: 10.5,
                    fontWeight: active ? 800 : 500,
                    cursor: "pointer",
                  }}
                >
                  {fmtExpShort(ex.date)} · {ex.dte}d{ex.erBeforeExpiry ? " ⚠ER" : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Simple 3-Button Handle Selector (Tells you exactly what clicking a price moves) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, color: textMuted, marginRight: 2 }}>Click a price below to move:</span>
          {[
            {
              id: "floor",
              label: `🛡️ Floor ${lpK ? `+${fmtStrike(lpK)}P` : "(Off)"}`,
              color: teal,
              hint: "Click any price left of your Short Put to move your safety floor",
            },
            {
              id: "shortPut",
              label: `🟢 Short Put ${spK ? `−${fmtStrike(spK)}P` : "(Off)"}`,
              color: green,
              hint: "Click any price left of Today to move your Short Put",
            },
            {
              id: "shortCall",
              label: `🟠 Short Call ${scK ? `−${fmtStrike(scK)}C` : "(Off)"}`,
              color: amber,
              hint: "Click any price right of Today to move your Covered Call",
            },
          ].map((btn) => {
            const active = editHandle === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setEditHandle(btn.id)}
                title={btn.hint}
                style={{
                  background: active ? `${btn.color}22` : "transparent",
                  border: `1px solid ${active ? btn.color : border}`,
                  color: active ? btn.color : textDim,
                  borderRadius: 999,
                  padding: "4px 10px",
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: active ? 800 : 600,
                  cursor: "pointer",
                  transition: "all 110ms ease",
                }}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        {/* Live Plain-English Hover / Resting Readout */}
        <div
          style={{
            fontFamily: MONO,
            fontSize: 11.5,
            color: textDim,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          {hovered ? (
            <>
              <span style={{ color: textMuted }}>
                If {ticker} ends at <strong style={{ color: text }}>{fmtStrike(hovered.px)}</strong> (
                {hovered.movePct >= 0 ? "+" : ""}
                {hovered.movePct.toFixed(1)}%):
              </span>
              <strong style={{ fontSize: 13, color: hovered.totalPnl >= 0 ? green : red }}>
                {fmtUsd(hovered.totalPnl, true)}
              </strong>
              <span
                style={{
                  fontSize: 10,
                  color: hovered.vsStock >= 0 ? teal : amber,
                  background: hovered.vsStock >= 0 ? "rgba(45,212,191,0.12)" : "rgba(245,158,11,0.12)",
                  borderRadius: 4,
                  padding: "1px 6px",
                }}
              >
                {hovered.vsStock >= 0
                  ? `${fmtUsd(hovered.vsStock, true)} vs shares only`
                  : `${fmtUsd(hovered.vsStock, true)} vs shares only`}
              </span>
            </>
          ) : (
            <>
              <span>
                Breakeven <strong style={{ color: text }}>${netBasis.toFixed(2)}</strong>
              </span>
              {spK && scK && (
                <span style={{ color: teal }}>
                  Sweet Spot {fmtStrike(spK)}–{fmtStrike(scK)} ({campaign?.probProfitZonePct ?? 65}% odds)
                </span>
              )}
              <span style={{ color: textMuted, fontSize: 10.5 }}>· Hover any bar to see exact $</span>
            </>
          )}
        </div>
      </div>

      {/* 3. ONE Calm Strike Bar + Aligned Green/Red Equalizer Profit Chart */}
      <div
        onMouseLeave={() => {
          setHoverIdx(null);
          onHoverStrike?.({ strike: null, side: null });
        }}
        style={{
          background: "rgba(15, 23, 42, 0.55)",
          border: `1px solid ${border}`,
          borderRadius: 12,
          padding: "14px 12px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {/* Top Row: Plain-English Pin Badges directly above the active strikes */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${strikes.length}, minmax(0, 1fr))`,
            gap: 4,
            alignItems: "end",
            minHeight: 18,
          }}
        >
          {strikes.map((px, idx) => {
            const isFloor = idx === lpIdx;
            const isPut = idx === spIdx;
            const isCall = idx === scIdx;
            const isSpot = idx === atmIdx;
            let badge = null;
            let badgeColor = textMuted;
            if (isFloor) {
              badge = "+FLOOR";
              badgeColor = teal;
            } else if (isPut) {
              badge = "−PUT";
              badgeColor = green;
            } else if (isCall) {
              badge = "−CALL";
              badgeColor = amber;
            } else if (isSpot) {
              badge = "TODAY";
              badgeColor = text;
            }
            return (
              <div
                key={px}
                style={{
                  textAlign: "center",
                  fontFamily: MONO,
                  fontSize: 8.5,
                  fontWeight: 800,
                  color: badgeColor,
                  letterSpacing: "0.02em",
                  whiteSpace: "nowrap",
                }}
              >
                {badge || ""}
              </div>
            );
          })}
        </div>

        {/* Middle Row: 1-Row Clickable Strike Pills */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${strikes.length}, minmax(0, 1fr))`,
            gap: 4,
            alignItems: "center",
          }}
        >
          {strikes.map((px, idx) => {
            const isFloor = idx === lpIdx;
            const isPut = idx === spIdx;
            const isCall = idx === scIdx;
            const isSpot = idx === atmIdx;
            const isSma50 = idx === sma50Idx;
            const isEjectCol = idx === ejectIdx;
            const isHover = idx === hoverIdx;
            const inSpreadBridge = lpIdx >= 0 && spIdx >= 0 && idx > lpIdx && idx < spIdx;
            const inSweetSpot = spIdx >= 0 && scIdx >= 0 && idx > spIdx && idx < scIdx;

            let bg = "rgba(30, 41, 59, 0.65)";
            let fg = textDim;
            let bdr = "rgba(148,163,184,0.16)";

            if (isFloor) {
              bg = teal;
              fg = "#042f2e";
              bdr = teal;
            } else if (isPut) {
              bg = green;
              fg = "#052e16";
              bdr = green;
            } else if (isCall) {
              bg = amber;
              fg = "#451a03";
              bdr = amber;
            } else if (isSpot) {
              bg = "rgba(241, 245, 249, 0.16)";
              fg = "#ffffff";
              bdr = "rgba(241, 245, 249, 0.55)";
            } else if (inSpreadBridge) {
              bg = "rgba(45, 212, 191, 0.16)";
              fg = teal;
              bdr = "rgba(45, 212, 191, 0.35)";
            } else if (inSweetSpot) {
              bg = "rgba(52, 211, 153, 0.09)";
              fg = textDim;
              bdr = "rgba(52, 211, 153, 0.22)";
            }

            return (
              <button
                key={px}
                type="button"
                onClick={() => handleStrikeClick(px)}
                onMouseEnter={() => {
                  setHoverIdx(idx);
                  onHoverStrike?.({ strike: px, side: px < spot ? "put" : "call" });
                }}
                style={{
                  position: "relative",
                  height: 30,
                  borderRadius: 7,
                  background: bg,
                  color: fg,
                  border: `1px solid ${isHover ? "#ffffff" : bdr}`,
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: isFloor || isPut || isCall || isSpot || isHover ? 800 : 600,
                  cursor: "pointer",
                  padding: 0,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  transform: isHover ? "translateY(-1px)" : "none",
                  transition: "all 100ms ease",
                }}
              >
                <span>{Number.isInteger(px) ? px : px.toFixed(1)}</span>
                {(isEjectCol || isSma50) && (
                  <span
                    title={
                      isEjectCol
                        ? `🚨 -$2,000 Hard Full Eject at $${effEjectPx.toFixed(2)}`
                        : `50-day moving average ($${sma50.toFixed(2)})`
                    }
                    style={{
                      position: "absolute",
                      bottom: -11,
                      fontSize: 7.5,
                      fontWeight: 800,
                      color: isEjectCol ? red : cyan,
                      lineHeight: 1,
                    }}
                  >
                    {isEjectCol ? "EJT" : "50d"}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Bottom Row: Calm Stacked Green/Red Equalizer Profit Bars */}
        <div
          style={{
            position: "relative",
            display: "grid",
            gridTemplateColumns: `repeat(${strikes.length}, minmax(0, 1fr))`,
            gap: 4,
            height: 78,
            marginTop: 6,
            alignItems: "center",
          }}
        >
          {/* Crisp $0 breakeven line */}
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "50%",
              height: 1,
              background: "rgba(148,163,184,0.22)",
              pointerEvents: "none",
            }}
          />

          {payoffBars.map((pb, idx) => {
            const isHover = idx === hoverIdx;
            const d = trackData[idx];
            return (
              <div
                key={d.px}
                onMouseEnter={() => {
                  setHoverIdx(idx);
                  onHoverStrike?.({ strike: d.px, side: d.px < spot ? "put" : "call" });
                }}
                onClick={() => handleStrikeClick(d.px)}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  height: "100%",
                  cursor: "pointer",
                  borderRadius: 4,
                  background: isHover ? "rgba(255,255,255,0.05)" : "transparent",
                  padding: "0 2px",
                }}
              >
                {/* Green Profit Half (stacks upward from $0) */}
                <div
                  style={{
                    height: "50%",
                    display: "flex",
                    flexDirection: "column-reverse",
                    gap: 2.5,
                    paddingBottom: 3,
                  }}
                >
                  {pb.sign > 0 &&
                    Array.from({ length: pb.bars }).map((_, segIdx) => {
                      const isCap = segIdx === pb.bars - 1;
                      return (
                        <div
                          key={segIdx}
                          style={{
                            height: 3.5,
                            borderRadius: 2,
                            background: isHover
                              ? green
                              : isCap
                                ? green
                                : "rgba(52, 211, 153, 0.45)",
                          }}
                        />
                      );
                    })}
                </div>

                {/* Red Loss Half (stacks downward from $0) */}
                <div
                  style={{
                    height: "50%",
                    display: "flex",
                    flexDirection: "column",
                    gap: 2.5,
                    paddingTop: 3,
                  }}
                >
                  {pb.sign < 0 &&
                    Array.from({ length: pb.bars }).map((_, segIdx) => {
                      const isCap = segIdx === pb.bars - 1;
                      return (
                        <div
                          key={segIdx}
                          style={{
                            height: 3.5,
                            borderRadius: 2,
                            background: isHover
                              ? red
                              : isCap
                                ? red
                                : "rgba(244, 63, 94, 0.45)",
                          }}
                        />
                      );
                    })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Tiny Profit / Loss axis labels */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontFamily: MONO,
            fontSize: 9.5,
            color: textMuted,
            marginTop: -4,
          }}
        >
          <span style={{ color: red }}>▼ Red bars = Loss at expiration</span>
          <span>Zero line = Breakeven (${netBasis.toFixed(2)})</span>
          <span style={{ color: green }}>▲ Green bars = Profit at expiration</span>
        </div>
      </div>

      {/* 4. Three Plain-English Outcome Cards (Zero Jargon!) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 10,
        }}
      >
        {/* Outcome 1: Mandatory -$2,000 Hard Full Eject */}
        <div
          style={{
            background: bgTile,
            border: `1px solid rgba(244, 63, 94, 0.42)`,
            borderRadius: 10,
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 800, color: red }}>
            1. 🚨 -$2K Max-Loss Eject {effEjectPx ? `@ $${effEjectPx.toFixed(2)}` : ""}
          </div>
          <div style={{ fontFamily: MONO, fontSize: 15, fontWeight: 800, color: red }}>
            {eject2k ? `${fmtUsd(eject2k.totalNet, true)} MAX` : showDropAtPut != null ? fmtUsd(showDropAtPut, true) : "−$2,000 MAX"}
            {eject2k && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: eject2k.tightWarning ? amber : textDim,
                  marginLeft: 6,
                }}
              >
                ({eject2k.distPct.toFixed(1)}%{eject2k.tightWarning ? " ⚠ tight" : ""})
              </span>
            )}
          </div>
          <div style={{ fontSize: 10.5, color: textDim, lineHeight: 1.4 }}>
            {eject2k ? (
              <>
                <span style={{ fontFamily: MONO, fontSize: 10 }}>
                  Sh {fmtUsd(eject2k.stockPnl, true)} · Put {fmtUsd(eject2k.putPnl, true)} · Call{" "}
                  <strong style={{ color: green }}>{fmtUsd(eject2k.callPnl, true)}</strong>
                </span>
                <br />
                <strong style={{ color: amber }}>Alert @ ${(eject2k.ejectPx * 1.015).toFixed(2)}</strong>: cancel GTCs &amp; stage tickets. At{" "}
                <strong style={{ color: text }}>${eject2k.ejectPx.toFixed(2)}</strong>: ① BTC Call → ② Sell sh → ③ Close Put Spread together.
                {lpK != null && maxPutRisk != null ? ` (+$${lpK}P caps put risk @ ${fmtUsd(maxPutRisk)})` : ""}
              </>
            ) : (
              <>Options credit cushions your stock by ${(campaign?.creditPerShare ?? 0).toFixed(2)}/sh.</>
            )}
          </div>
        </div>

        {/* Outcome 2: If Stock Stays Flat */}
        <div
          style={{
            background: bgTile,
            border: `1px solid rgba(52, 211, 153, 0.32)`,
            borderRadius: 10,
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: green }}>
            2. If {ticker} stays flat (~${spot.toFixed(0)})
          </div>
          <div style={{ fontFamily: MONO, fontSize: 15, fontWeight: 800, color: green }}>
            {fmtUsd(totalCredit, true)}
            <span style={{ fontSize: 10.5, fontWeight: 600, color: textDim, marginLeft: 6 }}>
              ({(campaign?.annYieldMaxCapPct ?? 0).toFixed(1)}%/yr)
            </span>
          </div>
          <div style={{ fontSize: 11, color: textDim, lineHeight: 1.4 }}>
            Both options expire worthless — you keep all{" "}
            <strong style={{ color: text }}>{fmtUsd(totalCredit)}</strong> and keep all{" "}
            <strong style={{ color: text }}>{shares} shares</strong>.
          </div>
        </div>

        {/* Outcome 3: If Stock Rallies */}
        <div
          style={{
            background: bgTile,
            border: `1px solid rgba(245, 158, 11, 0.32)`,
            borderRadius: 10,
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: amber }}>
            3. If {ticker} rallies {scK ? `to ${fmtStrike(scK)}+` : ""}
          </div>
          <div style={{ fontFamily: MONO, fontSize: 15, fontWeight: 800, color: green }}>
            {upsideLocked != null ? fmtUsd(upsideLocked, true) : fmtUsd(totalCredit, true)}
            <span style={{ fontSize: 10.5, fontWeight: 500, color: textMuted, marginLeft: 6 }}>
              at {fmtStrike(scK)}
            </span>
          </div>
          <div style={{ fontSize: 11, color: textDim, lineHeight: 1.4 }}>
            {uncappedSh > 0 ? (
              <>
                {callQty * 100} sh lock max gain at {fmtStrike(scK)}, and your{" "}
                <strong style={{ color: green }}>{uncappedSh} uncapped shares</strong> keep climbing above{" "}
                {fmtStrike(scK)}!
              </>
            ) : (
              <>All {shares} shares are called away for max gain at {fmtStrike(scK)}.</>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default CalmOptionsSurface;
