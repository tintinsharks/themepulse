// Covered Strangle Campaign Studio — visually stunning technical strike-targeting
// workbench pairing 110-day real OHLC charts (10/20 EMA, 50/200 SMA, 52wH, 60d Sup,
// forward ±1σ expected-move cone & shaded profit zone) with live Cboe/Yahoo option
// chains, interactive Put/Call strike ladders, expiration payoff curves, and AGENTS.md
// capital & earnings guardrails.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authFetch } from "../utils.js";
import { createLruCache, ohlcStore } from "../ohlcStore.js";
import { useLiveQuotes } from "../hooks/useLiveQuotes.js";
import { MONO } from "./core.jsx";
import {
  SEEDED_ACTIVE_STRANGLES,
  buildStrangleScreenerBoard,
  buildStrangleStrikeLadders,
  computeActiveCampaignLivePnl,
  computeCampaignEjectEstimate,
  computeRiskBasedStrangleSize,
  evaluateCoveredStrangleCampaign,
  evaluateLayerAndPeerGuardrails,
  extractTechnicalZones,
  listProtectionWings,
  listStrangleExpirations,
  pickDefaultStrangleExpiration,
} from "./coveredStrangleMath.js";
import CalmOptionsSurface from "./CalmOptionsSurface.jsx";

const ACTIVE_STRANGLES_KEY = "tp-active-strangles-v2";

function loadActiveStrangles() {
  try {
    const raw = localStorage.getItem(ACTIVE_STRANGLES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch { /* ignore */ }
  return SEEDED_ACTIVE_STRANGLES;
}

const _chainCache = createLruCache(120);
const CHAIN_TTL_MS = 2 * 60 * 1000;
const SHARE_BUDGET_PRESETS = [25, 40, 60, 80];

function fmtPx(v) {
  return typeof v === "number" && Number.isFinite(v) ? `$${v.toFixed(2)}` : "—";
}

function fmtUsd(v, signed = false) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const abs = Math.round(Math.abs(v)).toLocaleString();
  if (signed) return v >= 0 ? `+$${abs}` : `-$${abs}`;
  return v < 0 ? `-$${abs}` : `$${abs}`;
}

function fmtExpShort(iso) {
  if (!iso || iso.length < 10) return "—";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const parts = iso.slice(0, 10).split("-");
  const m = months[Number(parts[1]) - 1];
  const d = Number(parts[2]);
  return m && Number.isFinite(d) ? `${m} ${d}` : iso;
}

const TAG_TONES = {
  green: "#4ade80",
  cyan: "#38bdf8",
  amber: "#fbbf24",
  red: "#f87171",
  muted: "#94a3b8",
};

/**
 * Hero Technical Candlestick + Moving Averages + Forward ±1σ Probability Cone
 * + Interactive Shaded Covered Strangle Profit Zone SVG.
 */
function StrangleTechnicalChartSVG({
  ticker,
  techZones,
  putStrike,
  callStrike,
  putWingStrike,
  callWingStrike,
  entryPx,
  stopPx,
  stopShares,
  ejectPx,
  hoverStrike,
  hoverSide,
  expectedMove,
  dte,
  expDate,
  netBasis,
  assignedAvgBasis,
  probProfitZonePct,
  A,
}) {
  const allBars = techZones?.bars || [];
  const viewCount = Math.min(110, allBars.length);
  const startIdx = Math.max(0, allBars.length - viewCount);
  const bars = allBars.slice(startIdx);
  const ema10 = (techZones?.ema10Series || []).slice(startIdx);
  const ema20 = (techZones?.ema20Series || []).slice(startIdx);
  const sma50 = (techZones?.sma50Series || []).slice(startIdx);
  const sma200 = (techZones?.sma200Series || []).slice(startIdx);

  const spot = techZones?.spot;
  const W = 1120;
  const H = 430;
  const pad = { l: 14, r: 78, t: 30, b: 30 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const histW = plotW * 0.74;
  const todayX = pad.l + histW;
  const expX = pad.l + plotW - 6;

  // Determine vertical price scale covering candles, MAs, strikes, and ±1σ cone
  const yCandidates = [];
  for (const b of bars) {
    yCandidates.push(b.high, b.low);
  }
  for (const v of [
    spot,
    entryPx,
    stopPx,
    ejectPx,
    putStrike,
    callStrike,
    putWingStrike,
    callWingStrike,
    hoverStrike,
    techZones?.sma50,
    techZones?.high52w,
    techZones?.low60d,
    netBasis,
    assignedAvgBasis,
    spot != null && expectedMove != null ? spot + expectedMove * 1.15 : null,
    spot != null && expectedMove != null ? spot - expectedMove * 1.15 : null,
  ]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) yCandidates.push(v);
  }

  let minP = yCandidates.length ? Math.min(...yCandidates) : (spot || 100) * 0.8;
  let maxP = yCandidates.length ? Math.max(...yCandidates) : (spot || 100) * 1.2;
  const padP = Math.max(1, (maxP - minP) * 0.08);
  minP = Math.max(0.01, minP - padP);
  maxP += padP;
  const spanP = Math.max(0.01, maxP - minP);

  const sy = (p) => pad.t + (1 - (p - minP) / spanP) * (plotH - 36); // bottom 36px reserved for volume
  const stepX = bars.length > 1 ? histW / bars.length : 8;
  const sx = (i) => pad.l + (i + 0.5) * stepX;

  const maxVol = bars.reduce((m, b) => Math.max(m, b.volume || 0), 1);
  const volBaseY = H - pad.b;
  const volMaxH = 32;

  const buildPath = (series) => {
    let d = "";
    for (let i = 0; i < series.length; i++) {
      const v = series[i];
      if (v == null || !Number.isFinite(v)) continue;
      const x = sx(i).toFixed(1);
      const y = sy(v).toFixed(1);
      d += d === "" || series[i - 1] == null ? `M${x},${y}` : ` L${x},${y}`;
    }
    return d;
  };

  // Price gridlines (6 ticks)
  const ticks = [];
  for (let i = 0; i <= 5; i++) {
    ticks.push(minP + (spanP * i) / 5);
  }

  const bg = A.bg || "#090e1a";
  const border = A.border || "rgba(148,163,184,0.18)";
  const textMuted = A.textMuted || "#94a3b8";
  const text = A.text || "#f8fafc";

  const putY = putStrike != null ? sy(putStrike) : null;
  const callY = callStrike != null ? sy(callStrike) : null;
  const putWingY = putWingStrike != null ? sy(putWingStrike) : null;
  const callWingY = callWingStrike != null ? sy(callWingStrike) : null;
  const spotY = spot != null ? sy(spot) : null;
  const hoverY = hoverStrike != null ? sy(hoverStrike) : null;
  const emUpperY = spot != null && expectedMove != null ? sy(spot + expectedMove) : null;
  const emLowerY = spot != null && expectedMove != null ? sy(spot - expectedMove) : null;

  // Build smooth parabolic ±1σ expected move cone (scales with √t)
  const conePath = (() => {
    if (spotY == null || emUpperY == null || emLowerY == null) return "";
    const topPts = [];
    const botPts = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const x = todayX + (expX - todayX) * frac;
      const emAt = expectedMove * Math.sqrt(frac);
      topPts.push(`${x.toFixed(1)},${sy(spot + emAt).toFixed(1)}`);
      botPts.unshift(`${x.toFixed(1)},${sy(spot - emAt).toFixed(1)}`);
    }
    return `M${topPts.join(" L")} L${botPts.join(" L")} Z`;
  })();

  const bandTopY = callY != null ? callY : pad.t;
  const bandBotY = putY != null ? putY : H - pad.b - 36;
  const bandH = Math.max(0, bandBotY - bandTopY);

  return (
    <div
      style={{
        position: "relative",
        borderRadius: 12,
        overflow: "hidden",
        border: `1px solid ${border}`,
        background: `radial-gradient(120% 90% at 82% 20%, rgba(56,189,248,0.08), transparent 55%), ${bg}`,
      }}
    >
      {/* Top-Left Overlay Legend */}
      <div
        style={{
          position: "absolute",
          top: 8,
          left: 14,
          zIndex: 2,
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "4px 12px",
          fontFamily: MONO,
          fontSize: 10,
          pointerEvents: "none",
        }}
      >
        <span style={{ color: text, fontWeight: 800, fontSize: 11.5 }}>{ticker} Daily · Strike Targeting Map</span>
        <span style={{ color: "#a78bfa" }}>EMA10 {fmtPx(techZones?.ema10)}</span>
        <span style={{ color: "#38bdf8" }}>EMA20 {fmtPx(techZones?.ema20)}</span>
        <span style={{ color: "#fbbf24", fontWeight: 700 }}>SMA50 {fmtPx(techZones?.sma50)}</span>
        {techZones?.sma200 != null && <span style={{ color: "#c084fc" }}>SMA200 {fmtPx(techZones?.sma200)}</span>}
        {techZones?.high52w != null && <span style={{ color: "#7dd3fc" }}>52wH {fmtPx(techZones?.high52w)}</span>}
        {techZones?.low60d != null && <span style={{ color: "#34d399" }}>60d Sup {fmtPx(techZones?.low60d)}</span>}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
        <defs>
          <linearGradient id="csProfitZoneGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fb923c" stopOpacity="0.14" />
            <stop offset="45%" stopColor="#38bdf8" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#4ade80" stopOpacity="0.16" />
          </linearGradient>
          <linearGradient id="csConeGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0.07" />
          </linearGradient>
        </defs>

        {/* Horizontal Price Gridlines */}
        {ticks.map((tv) => {
          const y = sy(tv);
          return (
            <g key={tv.toFixed(2)}>
              <line x1={pad.l} x2={W - pad.r} y1={y} y2={y} stroke="rgba(148,163,184,0.10)" />
              <text x={W - pad.r + 7} y={y + 3.5} fontSize={9.5} fontFamily={MONO} fill={textMuted}>
                ${tv >= 100 ? tv.toFixed(0) : tv.toFixed(1)}
              </text>
            </g>
          );
        })}

        {/* Today Divider Line */}
        <line
          x1={todayX}
          x2={todayX}
          y1={pad.t}
          y2={H - pad.b}
          stroke="rgba(148,163,184,0.32)"
          strokeDasharray="4,4"
        />
        <text x={todayX - 4} y={H - 10} textAnchor="end" fontSize={9} fontFamily={MONO} fill={textMuted}>
          TODAY
        </text>
        <text x={expX} y={H - 10} textAnchor="end" fontSize={9.5} fontFamily={MONO} fontWeight={700} fill="#38bdf8">
          EXP {fmtExpShort(expDate)} ({dte}d)
        </text>

        {/* Shaded Covered Strangle Profit Zone (across forward cone + subtle wash over history) */}
        {(putY != null || callY != null) && bandH > 0 && (
          <>
            <rect
              x={pad.l}
              y={bandTopY}
              width={histW}
              height={bandH}
              fill="url(#csProfitZoneGrad)"
              opacity="0.35"
            />
            <rect
              x={todayX}
              y={bandTopY}
              width={expX - todayX}
              height={bandH}
              fill="url(#csProfitZoneGrad)"
              opacity="0.95"
            />
          </>
        )}

        {/* Forward ±1σ Expected Move Cone */}
        {conePath && (
          <path
            d={conePath}
            fill="url(#csConeGrad)"
            stroke="rgba(167,139,250,0.45)"
            strokeWidth="1.2"
            strokeDasharray="3,3"
          />
        )}

        {/* Structural Support / Resistance Reference Lines */}
        {techZones?.high52w != null && (
          <g>
            <line
              x1={pad.l}
              x2={expX}
              y1={sy(techZones.high52w)}
              y2={sy(techZones.high52w)}
              stroke="#38bdf8"
              strokeWidth="1"
              strokeOpacity="0.45"
              strokeDasharray="5,5"
            />
            <text
              x={todayX + 6}
              y={sy(techZones.high52w) - 4}
              fontSize={9}
              fontFamily={MONO}
              fill="#7dd3fc"
              opacity="0.85"
            >
              52wH {fmtPx(techZones.high52w)}
            </text>
          </g>
        )}
        {techZones?.low60d != null && (
          <g>
            <line
              x1={pad.l}
              x2={expX}
              y1={sy(techZones.low60d)}
              y2={sy(techZones.low60d)}
              stroke="#10b981"
              strokeWidth="1"
              strokeOpacity="0.45"
              strokeDasharray="5,5"
            />
            <text
              x={todayX + 6}
              y={sy(techZones.low60d) + 11}
              fontSize={9}
              fontFamily={MONO}
              fill="#34d399"
              opacity="0.85"
            >
              60d Sup {fmtPx(techZones.low60d)}
            </text>
          </g>
        )}

        {/* 50d SMA Horizontal Projection across Forward Zone */}
        {techZones?.sma50 != null && (
          <g>
            <line
              x1={todayX}
              x2={expX}
              y1={sy(techZones.sma50)}
              y2={sy(techZones.sma50)}
              stroke="#fbbf24"
              strokeWidth="1.2"
              strokeOpacity="0.6"
              strokeDasharray="3,3"
            />
            <text
              x={todayX + 6}
              y={sy(techZones.sma50) - 4}
              fontSize={9}
              fontFamily={MONO}
              fontWeight={700}
              fill="#fbbf24"
            >
              50d SMA {fmtPx(techZones.sma50)}
            </text>
          </g>
        )}

        {/* Volume Histogram */}
        {bars.map((b, i) => {
          const x = sx(i);
          const up = b.close >= (b.open ?? b.close);
          const vh = Math.max(1, ((b.volume || 0) / maxVol) * volMaxH);
          const bw = Math.max(1.5, stepX * 0.56);
          return (
            <rect
              key={`v-${i}`}
              x={x - bw / 2}
              y={volBaseY - vh}
              width={bw}
              height={vh}
              fill={up ? "rgba(74,222,128,0.22)" : "rgba(248,113,113,0.22)"}
            />
          );
        })}

        {/* Moving Average Curves */}
        {sma200.some((v) => v != null) && (
          <path d={buildPath(sma200)} fill="none" stroke="#c084fc" strokeWidth="1.2" strokeDasharray="4,3" opacity="0.7" />
        )}
        {sma50.some((v) => v != null) && (
          <path d={buildPath(sma50)} fill="none" stroke="#fbbf24" strokeWidth="2.0" opacity="0.92" />
        )}
        {ema20.some((v) => v != null) && (
          <path d={buildPath(ema20)} fill="none" stroke="#38bdf8" strokeWidth="1.4" opacity="0.85" />
        )}
        {ema10.some((v) => v != null) && (
          <path d={buildPath(ema10)} fill="none" stroke="#a78bfa" strokeWidth="1.15" opacity="0.8" />
        )}

        {/* Daily Candlesticks */}
        {bars.map((b, i) => {
          const x = sx(i);
          const o = b.open ?? b.close;
          const up = b.close >= o;
          const col = up ? "#4ade80" : "#f87171";
          const yH = sy(b.high);
          const yL = sy(b.low);
          const yTop = sy(Math.max(o, b.close));
          const yBot = sy(Math.min(o, b.close));
          const bw = Math.max(2, stepX * 0.62);
          return (
            <g key={`c-${i}`}>
              <line x1={x} x2={x} y1={yH} y2={yL} stroke={col} strokeWidth="1" opacity="0.85" />
              <rect
                x={x - bw / 2}
                y={yTop}
                width={bw}
                height={Math.max(1.5, yBot - yTop)}
                fill={col}
                rx="0.8"
              />
            </g>
          );
        })}

        {/* Net Basis & Assigned Avg Basis Markers in Forward Zone */}
        {netBasis != null && (
          <g>
            <line
              x1={todayX}
              x2={expX}
              y1={sy(netBasis)}
              y2={sy(netBasis)}
              stroke="#38bdf8"
              strokeWidth="1.2"
              strokeDasharray="2,3"
            />
            <text x={expX - 4} y={sy(netBasis) - 4} textAnchor="end" fontSize={9} fontFamily={MONO} fill="#7dd3fc">
              Net Basis {fmtPx(netBasis)}
            </text>
          </g>
        )}
        {assignedAvgBasis != null && putStrike != null && (
          <g>
            <line
              x1={todayX}
              x2={expX}
              y1={sy(assignedAvgBasis)}
              y2={sy(assignedAvgBasis)}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="2,4"
            />
            <text x={expX - 4} y={sy(assignedAvgBasis) + 10} textAnchor="end" fontSize={8.5} fontFamily={MONO} fill="#cbd5e1">
              Assign Avg {fmtPx(assignedAvgBasis)}
            </text>
          </g>
        )}

        {/* Active Position Entry & Partial Stop Markers */}
        {entryPx != null && spot != null && Math.abs(entryPx - spot) / spot <= 0.25 && (
          <g>
            <line
              x1={pad.l}
              x2={todayX}
              y1={sy(entryPx)}
              y2={sy(entryPx)}
              stroke="#e2e8f0"
              strokeWidth="1.2"
              strokeDasharray="3,3"
              opacity="0.7"
            />
            <text x={pad.l + 6} y={sy(entryPx) - 4} fontSize={9} fontFamily={MONO} fontWeight={700} fill="#e2e8f0">
              MY ENTRY {fmtPx(entryPx)}
            </text>
          </g>
        )}
        {stopPx != null && (
          <g>
            <line
              x1={pad.l}
              x2={expX}
              y1={sy(stopPx)}
              y2={sy(stopPx)}
              stroke="#fbbf24"
              strokeWidth="1.2"
              strokeDasharray="4,4"
              opacity="0.8"
            />
            <text x={pad.l + 6} y={sy(stopPx) - 4} fontSize={9} fontFamily={MONO} fontWeight={700} fill="#fbbf24">
              STOP {fmtPx(stopPx)}{stopShares ? ` (${stopShares} sh)` : ""}
            </text>
          </g>
        )}
        {ejectPx != null && (
          <g>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={sy(ejectPx)}
              y2={sy(ejectPx)}
              stroke="#f87171"
              strokeWidth="1.8"
              strokeDasharray="6,3"
            />
            <rect x={W - pad.r + 3} y={sy(ejectPx) - 9} width={71} height={18} rx="4" fill="rgba(248,113,113,0.22)" stroke="#f87171" />
            <text x={W - pad.r + 38.5} y={sy(ejectPx) + 3.5} textAnchor="middle" fontSize={9} fontFamily={MONO} fontWeight={800} fill="#f87171">
              EJT ${Math.round(ejectPx)}
            </text>
            <text x={pad.l + 6} y={sy(ejectPx) + 12} fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#f87171">
              🚨 -$2K FULL EJECT {fmtPx(ejectPx)} (CLOSE CALL + ALL SH + PUT SPREAD)
            </text>
          </g>
        )}

        {/* Current Spot Marker */}
        {spotY != null && (
          <g>
            <circle cx={todayX} cy={spotY} r="4" fill="#38bdf8" stroke="#090e1a" strokeWidth="1.5" />
            <rect x={W - pad.r + 3} y={spotY - 9} width={70} height={18} rx="4" fill="#1e293b" stroke="#38bdf8" />
            <text x={W - pad.r + 38} y={spotY + 3.5} textAnchor="middle" fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#f8fafc">
              {fmtPx(spot)}
            </text>
          </g>
        )}

        {/* Hover Preview Ghost Strike Line */}
        {hoverY != null && (
          <g>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={hoverY}
              y2={hoverY}
              stroke={hoverSide === "put" ? "#4ade80" : "#fb923c"}
              strokeWidth="1.5"
              strokeDasharray="6,4"
              opacity="0.75"
            />
          </g>
        )}

        {/* Active Short Call Strike Line + Pill */}
        {callY != null && (
          <g>
            <line x1={pad.l} x2={W - pad.r} y1={callY} y2={callY} stroke="#fb923c" strokeWidth="2" />
            <rect x={W - pad.r + 3} y={callY - 10} width={71} height={20} rx="5" fill="#fb923c" />
            <text x={W - pad.r + 38.5} y={callY + 3.5} textAnchor="middle" fontSize={10} fontFamily={MONO} fontWeight={800} fill="#090e1a">
              ${callStrike}C
            </text>
            <text x={todayX + 6} y={callY - 5} fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#fb923c">
              SHORT CALL ${callStrike} (+{(((callStrike - spot) / spot) * 100).toFixed(1)}%)
            </text>
          </g>
        )}

        {/* Active Short Put Strike Line + Pill */}
        {putY != null && (
          <g>
            <line x1={pad.l} x2={W - pad.r} y1={putY} y2={putY} stroke="#4ade80" strokeWidth="2" />
            <rect x={W - pad.r + 3} y={putY - 10} width={71} height={20} rx="5" fill="#4ade80" />
            <text x={W - pad.r + 38.5} y={putY + 3.5} textAnchor="middle" fontSize={10} fontFamily={MONO} fontWeight={800} fill="#090e1a">
              ${putStrike}P
            </text>
            <text x={todayX + 6} y={putY + 13} fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#4ade80">
              SHORT PUT ${putStrike} (-{(((spot - putStrike) / spot) * 100).toFixed(1)}%)
            </text>
          </g>
        )}

        {/* Protective Long Put Wing Line + Pill */}
        {putWingY != null && (
          <g>
            <line
              x1={todayX}
              x2={W - pad.r}
              y1={putWingY}
              y2={putWingY}
              stroke="#2dd4bf"
              strokeWidth="1.6"
              strokeDasharray="6,4"
            />
            <rect x={W - pad.r + 3} y={putWingY - 9} width={71} height={18} rx="4" fill="rgba(45,212,191,0.18)" stroke="#2dd4bf" />
            <text x={W - pad.r + 38.5} y={putWingY + 3.5} textAnchor="middle" fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#2dd4bf">
              +${putWingStrike}P
            </text>
            <text x={todayX + 6} y={putWingY + 12} fontSize={9} fontFamily={MONO} fontWeight={700} fill="#2dd4bf">
              PUT WING +${putWingStrike}P (CAPS PUT RISK)
            </text>
          </g>
        )}

        {/* Protective Long Call Wing Line + Pill */}
        {callWingY != null && (
          <g>
            <line
              x1={todayX}
              x2={W - pad.r}
              y1={callWingY}
              y2={callWingY}
              stroke="#38bdf8"
              strokeWidth="1.6"
              strokeDasharray="6,4"
            />
            <rect x={W - pad.r + 3} y={callWingY - 9} width={71} height={18} rx="4" fill="rgba(56,189,248,0.18)" stroke="#38bdf8" />
            <text x={W - pad.r + 38.5} y={callWingY + 3.5} textAnchor="middle" fontSize={9.5} fontFamily={MONO} fontWeight={800} fill="#38bdf8">
              +${callWingStrike}C
            </text>
            <text x={todayX + 6} y={callWingY - 5} fontSize={9} fontFamily={MONO} fontWeight={700} fill="#38bdf8">
              CALL WING +${callWingStrike}C (RE-UNCAPS UPSIDE)
            </text>
          </g>
        )}

        {/* Profit Zone Probability Center Callout */}
        {putY != null && callY != null && bandH >= 48 && (
          <g>
            <rect
              x={todayX + (expX - todayX) * 0.5 - 66}
              y={bandTopY + bandH * 0.5 - 12}
              width={132}
              height={24}
              rx="12"
              fill="rgba(9,14,26,0.82)"
              stroke="rgba(74,222,128,0.45)"
            />
            <text
              x={todayX + (expX - todayX) * 0.5}
              y={bandTopY + bandH * 0.5 + 3.5}
              textAnchor="middle"
              fontSize={9.5}
              fontFamily={MONO}
              fontWeight={800}
              fill="#4ade80"
            >
              SWEET SPOT · {probProfitZonePct}% ODDS
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

/**
 * Interactive Expiration Payoff Curve SVG (Covered Strangle vs Plain Shares)
 * with live mouse crosshair showing exact P&L at any expiration price.
 */
function PayoffCurveSVG({ campaign, ejectPx = null, A }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const pts = campaign?.payoffPoints || [];
  if (!pts.length) return null;

  const W = 520;
  const H = 195;
  const pad = { l: 54, r: 16, t: 18, b: 24 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const minPx = pts[0].px;
  const maxPx = pts[pts.length - 1].px;
  const spanPx = Math.max(0.01, maxPx - minPx);

  let minY = 0;
  let maxY = 0;
  for (const p of pts) {
    minY = Math.min(minY, p.stranglePnl, p.stockPnl);
    maxY = Math.max(maxY, p.stranglePnl, p.stockPnl);
  }
  const padY = Math.max(500, (maxY - minY) * 0.1);
  minY -= padY;
  maxY += padY;
  const spanY = Math.max(1, maxY - minY);

  const sx = (px) => pad.l + ((px - minPx) / spanPx) * plotW;
  const sy = (v) => pad.t + (1 - (v - minY) / spanY) * plotH;
  const zeroY = sy(0);

  const stranglePath = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.px).toFixed(1)},${sy(p.stranglePnl).toFixed(1)}`)
    .join(" ");
  const stockPath = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.px).toFixed(1)},${sy(p.stockPnl).toFixed(1)}`)
    .join(" ");

  const activePt = hoverIdx != null && pts[hoverIdx] ? pts[hoverIdx] : null;
  const border = A.border || "rgba(148,163,184,0.2)";
  const textMuted = A.textMuted || "#94a3b8";

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const frac = Math.max(0, Math.min(1, (relX - pad.l) / plotW));
    setHoverIdx(Math.round(frac * (pts.length - 1)));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 800, color: textMuted, textTransform: "uppercase" }}>
          Expiration P&amp;L Curve · Strangle vs. Stock Only
        </span>
        {activePt ? (
          <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: A.text }}>
            At {fmtPx(activePt.px)}: <span style={{ color: activePt.stranglePnl >= 0 ? "#4ade80" : "#f87171" }}>Strangle {fmtUsd(activePt.stranglePnl, true)}</span>
            <span style={{ color: textMuted }}> vs Stock {fmtUsd(activePt.stockPnl, true)}</span>
          </span>
        ) : (
          <span style={{ fontFamily: MONO, fontSize: 9.5, color: textMuted }}>
            Hover curve to inspect P&amp;L at any price
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHoverIdx(null)}
        style={{
          width: "100%",
          height: "auto",
          display: "block",
          borderRadius: 8,
          background: A.bg || "#090e1a",
          border: `1px solid ${border}`,
          cursor: "crosshair",
        }}
      >
        {/* Zero line */}
        <line x1={pad.l} x2={W - pad.r} y1={zeroY} y2={zeroY} stroke="rgba(148,163,184,0.4)" strokeDasharray="3,3" />
        <text x={pad.l - 6} y={zeroY + 3} textAnchor="end" fontSize={9} fontFamily={MONO} fill={textMuted}>
          $0
        </text>
        <text x={pad.l - 6} y={pad.t + 6} textAnchor="end" fontSize={9} fontFamily={MONO} fill="#4ade80">
          {fmtUsd(maxY, true)}
        </text>
        <text x={pad.l - 6} y={H - pad.b} textAnchor="end" fontSize={9} fontFamily={MONO} fill="#f87171">
          {fmtUsd(minY, true)}
        </text>

        {/* Strike Vertical Reference Ticks */}
        {campaign.putStrike != null && (
          <g>
            <line
              x1={sx(campaign.putStrike)}
              x2={sx(campaign.putStrike)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="#4ade80"
              strokeOpacity="0.45"
              strokeDasharray="3,3"
            />
            <text x={sx(campaign.putStrike)} y={H - 7} textAnchor="middle" fontSize={9} fontFamily={MONO} fontWeight={700} fill="#4ade80">
              ${campaign.putStrike}P
            </text>
          </g>
        )}
        {campaign.callStrike != null && (
          <g>
            <line
              x1={sx(campaign.callStrike)}
              x2={sx(campaign.callStrike)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="#fb923c"
              strokeOpacity="0.45"
              strokeDasharray="3,3"
            />
            <text x={sx(campaign.callStrike)} y={H - 7} textAnchor="middle" fontSize={9} fontFamily={MONO} fontWeight={700} fill="#fb923c">
              ${campaign.callStrike}C
            </text>
          </g>
        )}
        {campaign.putWingStrike != null && campaign.putWingStrike >= minPx && (
          <g>
            <line
              x1={sx(campaign.putWingStrike)}
              x2={sx(campaign.putWingStrike)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="#2dd4bf"
              strokeOpacity="0.55"
              strokeDasharray="2,3"
            />
            <text x={sx(campaign.putWingStrike)} y={pad.t + 9} textAnchor="middle" fontSize={8.5} fontFamily={MONO} fontWeight={700} fill="#2dd4bf">
              +${campaign.putWingStrike}P
            </text>
          </g>
        )}
        {campaign.callWingStrike != null && campaign.callWingStrike <= maxPx && (
          <g>
            <line
              x1={sx(campaign.callWingStrike)}
              x2={sx(campaign.callWingStrike)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="#38bdf8"
              strokeOpacity="0.55"
              strokeDasharray="2,3"
            />
            <text x={sx(campaign.callWingStrike)} y={pad.t + 9} textAnchor="middle" fontSize={8.5} fontFamily={MONO} fontWeight={700} fill="#38bdf8">
              +${campaign.callWingStrike}C
            </text>
          </g>
        )}
        {ejectPx != null && ejectPx >= minPx && ejectPx <= maxPx && (() => {
          const ex = sx(ejectPx);
          const y2k = sy(-2000);
          const showY2k = -2000 > minY && -2000 < maxY && Math.abs(y2k - zeroY) > 12 && Math.abs(y2k - (H - pad.b)) > 12;
          const ejectLabel = `🚨 -$2K EJECT $${ejectPx.toFixed(2)}`;
          const pillW = Math.max(106, ejectLabel.length * 5.8 + 10);
          const pillX = Math.max(pad.l + 2, Math.min(W - pad.r - pillW - 2, ex - pillW / 2));
          return (
            <g>
              {/* Soft red "Out / Do Not Hold" zone left of eject */}
              <rect
                x={pad.l}
                y={pad.t}
                width={Math.max(0, ex - pad.l)}
                height={H - pad.t - pad.b}
                fill="rgba(248,113,113,0.08)"
              />
              {/* Horizontal -$2,000 hard max-loss cap reference line */}
              {showY2k && (
                <>
                  <line
                    x1={pad.l}
                    x2={ex}
                    y1={y2k}
                    y2={y2k}
                    stroke="#f87171"
                    strokeWidth="1.2"
                    strokeOpacity="0.65"
                    strokeDasharray="3,3"
                  />
                  <text x={pad.l - 6} y={y2k + 3} textAnchor="end" fontSize={8.5} fontFamily={MONO} fontWeight={800} fill="#f87171">
                    -$2K
                  </text>
                </>
              )}
              {/* Vertical crimson Full Eject line */}
              <line
                x1={ex}
                x2={ex}
                y1={pad.t + 16}
                y2={H - pad.b}
                stroke="#f87171"
                strokeWidth="2"
                strokeDasharray="5,3"
              />
              <circle cx={ex} cy={showY2k ? y2k : zeroY} r="3.5" fill="#f87171" stroke="#090e1a" strokeWidth="1.4" />
              <rect
                x={pillX}
                y={pad.t}
                width={pillW}
                height={15}
                rx="4"
                fill="rgba(248,113,113,0.22)"
                stroke="#f87171"
                strokeWidth="1"
              />
              <text
                x={pillX + pillW / 2}
                y={pad.t + 10.5}
                textAnchor="middle"
                fontSize={8.5}
                fontFamily={MONO}
                fontWeight={800}
                fill="#fecaca"
              >
                {ejectLabel}
              </text>
            </g>
          );
        })()}
        <line
          x1={sx(campaign.spot)}
          x2={sx(campaign.spot)}
          y1={pad.t}
          y2={H - pad.b}
          stroke="#38bdf8"
          strokeOpacity="0.35"
          strokeDasharray="2,3"
        />
        <text x={sx(campaign.spot)} y={H - 7} textAnchor="middle" fontSize={8.5} fontFamily={MONO} fill="#38bdf8">
          Spot
        </text>

        {/* Plain Stock dashed line vs Covered Strangle solid glowing line */}
        <path d={stockPath} fill="none" stroke="#64748b" strokeWidth="1.4" strokeDasharray="4,3" />
        <path d={stranglePath} fill="none" stroke="#38bdf8" strokeWidth="2.4" />

        {/* Hover Crosshair */}
        {activePt && (
          <g>
            <line
              x1={sx(activePt.px)}
              x2={sx(activePt.px)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="rgba(248,250,252,0.4)"
            />
            <circle cx={sx(activePt.px)} cy={sy(activePt.stranglePnl)} r="4" fill="#38bdf8" stroke="#090e1a" strokeWidth="1.5" />
            <circle cx={sx(activePt.px)} cy={sy(activePt.stockPnl)} r="3" fill="#94a3b8" />
          </g>
        )}
      </svg>
    </div>
  );
}

export function CoveredStranglePanel({
  A = {},
  stockMap = {},
  tickerLayer = {},
  watchlist = [],
  chartTicker = null,
  stranglePreset = null,
  onTicker = null,
  chartOpen = false,
  onToggleChart = null,
}) {
  const [activeStrangles, setActiveStrangles] = useState(loadActiveStrangles);

  const initialPreset = stranglePreset?.ticker ? stranglePreset : null;

  const initialCampaign = useMemo(() => {
    if (initialPreset) return null;
    if (chartTicker) {
      return activeStrangles.find((c) => c.ticker === chartTicker) || null;
    }
    return activeStrangles[0] || null;
  }, [activeStrangles, chartTicker, initialPreset]);

  const initialTicker = useMemo(() => {
    if (initialPreset?.ticker) return initialPreset.ticker;
    if (initialCampaign?.ticker) return initialCampaign.ticker;
    if (chartTicker && /^[A-Z0-9.-]{1,10}$/.test(chartTicker)) return chartTicker;
    if (Array.isArray(watchlist) && watchlist.length && stockMap?.[watchlist[0]]) return watchlist[0];
    return stockMap?.CRWD ? "CRWD" : "QQQ";
  }, [initialPreset, initialCampaign, chartTicker, watchlist, stockMap]);

  const [ticker, setTicker] = useState(initialTicker);
  const [searchInput, setSearchInput] = useState("");
  const [bundle, setBundle] = useState(null);
  const [selectedExpUnix, setSelectedExpUnix] = useState(null);
  const [pendingExpDate, setPendingExpDate] = useState(
    initialPreset?.expDate || initialCampaign?.expDate || null
  );
  const [chainLoading, setChainLoading] = useState(false);
  const [chainError, setChainError] = useState(null);
  const [chainRefreshNonce, setChainRefreshNonce] = useState(0);
  const [schwabStatus, setSchwabStatus] = useState(null); // { configured, connected, expiresInHours, needsReconnect }
  const [schwabBusy, setSchwabBusy] = useState(false);
  const [bars, setBars] = useState(() => ohlcStore.getCached(initialTicker, "1d") || []);
  const [barsLoading, setBarsLoading] = useState(false);

  // Campaign sizing state (auto-hydrated from chart preset or matching active position)
  const [budgetK, setBudgetK] = useState(initialPreset?.budgetK ?? 40);
  const [riskSizeMode, setRiskSizeMode] = useState(null); // null | 1500 | 2000
  const [sizingNote, setSizingNote] = useState(null);
  const [shares, setShares] = useState(initialPreset?.shares ?? initialCampaign?.shares ?? 150);
  const [customEntry, setCustomEntry] = useState(
    initialCampaign?.entryPx != null ? String(initialCampaign.entryPx) : ""
  );
  const [putQty, setPutQty] = useState(initialPreset?.putQty ?? initialCampaign?.putQty ?? 1);
  const [callQty, setCallQty] = useState(initialPreset?.callQty ?? initialCampaign?.callQty ?? 1);
  const [selectedPutStrike, setSelectedPutStrike] = useState(
    initialPreset?.shortPutStrike ?? initialCampaign?.shortPutStrike ?? null
  );
  const [selectedCallStrike, setSelectedCallStrike] = useState(
    initialPreset?.shortCallStrike ?? initialCampaign?.shortCallStrike ?? null
  );
  const [usePutWing, setUsePutWing] = useState(
    initialPreset
      ? initialPreset.longPutStrike != null || initialPreset.shortPutStrike == null
      : initialCampaign
        ? Boolean(initialCampaign.longPutStrike)
        : true
  );
  const [useCallWing, setUseCallWing] = useState(Boolean(initialCampaign?.longCallStrike));
  const [selectedPutWingStrike, setSelectedPutWingStrike] = useState(
    initialPreset?.longPutStrike ?? initialCampaign?.longPutStrike ?? null
  );
  const [selectedCallWingStrike, setSelectedCallWingStrike] = useState(
    initialCampaign?.longCallStrike ?? null
  );
  const [hoverInfo, setHoverInfo] = useState({ strike: null, side: null });
  const [copiedPlan, setCopiedPlan] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  // Built-in "Best Strangles" screener drawer right inside the STRANGLE tab
  const [showScreener, setShowScreener] = useState(false);
  const [scrPool, setScrPool] = useState("watchlist"); // "watchlist" | "leaders"
  const [scrWin, setScrWin] = useState("25-30"); // "25-30" | "30-45"
  const [scrErSafeOnly, setScrErSafeOnly] = useState(false);
  const [scrUncorrOnly, setScrUncorrOnly] = useState(false);
  const [scrLoading, setScrLoading] = useState(false);
  const [scrError, setScrError] = useState(null);
  const [scrBundles, setScrBundles] = useState([]);
  const [scrNonce, setScrNonce] = useState(0);
  const scrCacheRef = useRef(new Map());
  const autoSizedTickerRef = useRef(
    initialPreset?.shares != null
      ? initialPreset.ticker
      : initialCampaign
        ? initialCampaign.ticker
        : null
  );
  const lastPresetTsRef = useRef(initialPreset?.ts ?? null);

  const stock = stockMap?.[ticker] || null;
  const activePosition = useMemo(
    () => activeStrangles.find((p) => p.ticker === ticker) || null,
    [activeStrangles, ticker]
  );

  const persistStrangles = useCallback((next) => {
    setActiveStrangles(next);
    try { localStorage.setItem(ACTIVE_STRANGLES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }, []);

  const loadPositionIntoStudio = useCallback(
    (pos) => {
      if (!pos?.ticker) return;
      setTicker(pos.ticker);
      setSelectedExpUnix(null);
      setPendingExpDate(pos.expDate || null);
      setShares(pos.shares ?? 150);
      setCustomEntry(pos.entryPx != null ? String(pos.entryPx) : "");
      setPutQty(pos.putQty ?? 1);
      setCallQty(pos.callQty ?? 1);
      setSelectedPutStrike(pos.shortPutStrike ?? null);
      setSelectedCallStrike(pos.shortCallStrike ?? null);
      setUsePutWing(Boolean(pos.longPutStrike));
      setUseCallWing(Boolean(pos.longCallStrike));
      setSelectedPutWingStrike(pos.longPutStrike ?? null);
      setSelectedCallWingStrike(pos.longCallStrike ?? null);
      setHoverInfo({ strike: null, side: null });
      setRiskSizeMode(null);
      setSizingNote(null);
      autoSizedTickerRef.current = pos.ticker;
      onTicker?.(pos.ticker);
    },
    [onTicker]
  );

  // Quick-select high-conviction rails: Watchlist + Top $10B+ RS Leaders
  const quickWatchlist = useMemo(() => {
    const wl = Array.isArray(watchlist) ? watchlist.filter((t) => stockMap?.[t]) : [];
    return wl.slice(0, 12);
  }, [watchlist, stockMap]);

  const topLeaders = useMemo(() => {
    const wlSet = new Set(quickWatchlist);
    return Object.values(stockMap || {})
      .filter(
        (s) =>
          s?.ticker &&
          !wlSet.has(s.ticker) &&
          (s.market_cap_raw || 0) >= 15e9 &&
          (s.rs_rank || 0) >= 88 &&
          (s.adr20 ?? s.adr_pct ?? 0) >= 3.2 &&
          (s.sma50_pct ?? -1) > 0
      )
      .sort((a, b) => (b.rs_rank || 0) - (a.rs_rank || 0) || (b.market_cap_raw || 0) - (a.market_cap_raw || 0))
      .slice(0, 8)
      .map((s) => s.ticker);
  }, [stockMap, quickWatchlist]);

  const scrLeadersPool = useMemo(() => {
    return Object.values(stockMap || {})
      .filter(
        (s) =>
          s?.ticker &&
          (s.market_cap_raw || 0) >= 15e9 &&
          (s.rs_rank || 0) >= 88 &&
          (s.adr20 ?? s.adr_pct ?? 0) >= 3.2 &&
          (s.sma50_pct ?? -1) > 0
      )
      .sort((a, b) => (b.rs_rank || 0) - (a.rs_rank || 0) || (b.market_cap_raw || 0) - (a.market_cap_raw || 0))
      .slice(0, 15)
      .map((s) => s.ticker);
  }, [stockMap]);

  const effScrPool = scrPool === "watchlist" && quickWatchlist.length === 0 ? "leaders" : scrPool;
  const scrTickers = effScrPool === "watchlist" ? quickWatchlist : scrLeadersPool;
  const scrTickersKey = scrTickers.join(",");

  useEffect(() => {
    if (!showScreener || !scrTickers.length) return undefined;
    const minDte = scrWin === "30-45" ? 30 : 25;
    const maxDte = scrWin === "30-45" ? 45 : 30;
    const key = `${scrTickersKey}|${minDte}-${maxDte}`;
    const hit = scrNonce === 0 ? scrCacheRef.current.get(key) : null;
    if (hit && Date.now() - hit.ts < CHAIN_TTL_MS) {
      setScrBundles(hit.items);
      setScrLoading(false);
      setScrError(null);
      return undefined;
    }
    const ac = new AbortController();
    setScrLoading(true);
    setScrError(null);
    authFetch(
      `/api/options?mode=scan&tickers=${encodeURIComponent(scrTickersKey)}&swing=0&shortPut=1&strangle=1&putDteMin=${minDte}&putDteMax=${maxDte}`,
      { signal: ac.signal }
    )
      .then((r) => {
        if (!r.ok) throw new Error(`Options scan HTTP ${r.status}`);
        return r.json();
      })
      .then((json) => {
        if (ac.signal.aborted) return;
        const items = Array.isArray(json?.items) ? json.items : [];
        scrCacheRef.current.set(key, { items, ts: Date.now() });
        setScrBundles(items);
        setScrLoading(false);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        setScrError(e?.message || "Failed to scan strangles");
        setScrLoading(false);
      });
    return () => ac.abort();
  }, [showScreener, scrTickersKey, scrTickers.length, scrWin, scrNonce]);

  const scrBoard = useMemo(() => {
    const minDte = scrWin === "30-45" ? 30 : 25;
    const maxDte = scrWin === "30-45" ? 45 : 30;
    return buildStrangleScreenerBoard(scrBundles, {
      stockMap,
      tickerLayer,
      activeTickers: activeStrangles.map((p) => p.ticker),
      minDte,
      maxDte,
      budgetUsd: (budgetK || 40) * 1000,
    });
  }, [scrBundles, stockMap, tickerLayer, activeStrangles, scrWin, budgetK]);

  const filteredScrRows = useMemo(
    () =>
      scrBoard.rows.filter((r) => {
        if (scrErSafeOnly && (r.erBeforeExpiry || r.guard.hasPeerErRisk)) return false;
        if (scrUncorrOnly && r.guard.isCorrelated) return false;
        return true;
      }),
    [scrBoard.rows, scrErSafeOnly, scrUncorrOnly]
  );

  const loadScreenerRow = (r) => {
    if (!r?.ticker) return;
    setTicker(r.ticker);
    setSelectedExpUnix(null);
    setPendingExpDate(r.expDate || null);
    setShares(r.shares);
    setPutQty(r.lots);
    setCallQty(r.lots);
    setSelectedPutStrike(r.putContract?.strike ?? null);
    setSelectedPutWingStrike(r.putWing?.strike ?? null);
    setUsePutWing(Boolean(r.putWing));
    setSelectedCallStrike(r.callContract?.strike ?? null);
    setUseCallWing(false);
    setSelectedCallWingStrike(null);
    setCustomEntry("");
    setRiskSizeMode(null);
    setSizingNote(null);
    autoSizedTickerRef.current = r.ticker;
    setShowScreener(false);
    onTicker?.(r.ticker);
  };

  const selectTicker = useCallback(
    (raw) => {
      const clean = String(raw || "").trim().toUpperCase();
      if (!clean || !/^[A-Z0-9.-]{1,10}$/.test(clean)) return;
      const savedPos = activeStrangles.find((p) => p.ticker === clean);
      if (savedPos) {
        loadPositionIntoStudio(savedPos);
        return;
      }
      setTicker(clean);
      setSelectedExpUnix(null);
      setPendingExpDate(null);
      setSelectedPutStrike(null);
      setSelectedCallStrike(null);
      setUsePutWing(true);
      setUseCallWing(false);
      setSelectedPutWingStrike(null);
      setSelectedCallWingStrike(null);
      setCustomEntry("");
      setPutQty(1);
      setCallQty(1);
      setHoverInfo({ strike: null, side: null });
      setRiskSizeMode(null);
      setSizingNote(null);
      setBudgetK(40);
      autoSizedTickerRef.current = null;
      onTicker?.(clean);
    },
    [activeStrangles, loadPositionIntoStudio, onTicker]
  );

  // Sync exact chart strangle presets ("Load in Studio →" below any chart)
  useEffect(() => {
    if (!stranglePreset?.ticker) return;
    if (stranglePreset.ts != null && stranglePreset.ts === lastPresetTsRef.current) return;
    lastPresetTsRef.current = stranglePreset.ts ?? Date.now();
    const tk = String(stranglePreset.ticker).trim().toUpperCase();
    if (!tk) return;
    setTicker(tk);
    setSelectedExpUnix(null);
    setPendingExpDate(stranglePreset.expDate || null);
    setBudgetK(stranglePreset.budgetK ?? 40);
    setRiskSizeMode(null);
    setSizingNote(null);
    if (stranglePreset.shares != null) {
      setShares(stranglePreset.shares);
      autoSizedTickerRef.current = tk;
    } else {
      autoSizedTickerRef.current = null;
    }
    setCustomEntry("");
    setPutQty(stranglePreset.putQty ?? 1);
    setCallQty(stranglePreset.callQty ?? 1);
    setSelectedPutStrike(stranglePreset.shortPutStrike ?? null);
    setSelectedPutWingStrike(stranglePreset.longPutStrike ?? null);
    setUsePutWing(stranglePreset.longPutStrike != null || stranglePreset.shortPutStrike == null);
    setSelectedCallStrike(stranglePreset.shortCallStrike ?? null);
    setUseCallWing(false);
    setSelectedCallWingStrike(null);
    setHoverInfo({ strike: null, side: null });
  }, [stranglePreset]);

  // Sync external chartTicker changes when no newer strangle preset was dispatched
  const prevChartTickerRef = useRef(chartTicker);
  useEffect(() => {
    if (chartTicker && chartTicker !== prevChartTickerRef.current) {
      prevChartTickerRef.current = chartTicker;
      if (stranglePreset?.ticker === chartTicker && stranglePreset?.ts === lastPresetTsRef.current) {
        return;
      }
      if (chartTicker !== ticker) selectTicker(chartTicker);
    }
  }, [chartTicker, ticker, selectTicker, stranglePreset]);

  // Fetch 1d OHLC bars for Hero Candlestick Chart + exact MAs/support
  useEffect(() => {
    if (!ticker) return undefined;
    const cached = ohlcStore.getCached(ticker, "1d");
    if (Array.isArray(cached) && cached.length >= 20) {
      setBars(cached);
      setBarsLoading(false);
      return undefined;
    }
    let alive = true;
    const ac = new AbortController();
    setBarsLoading(true);
    ohlcStore
      .fetchBatch([ticker], "1d", { chunkSize: 1, concurrency: 1, signal: ac.signal })
      .then((res) => {
        if (!alive) return;
        const got = res?.[ticker] || ohlcStore.getCached(ticker, "1d") || [];
        setBars(Array.isArray(got) ? got : []);
        setBarsLoading(false);
      })
      .catch(() => {
        if (alive) setBarsLoading(false);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [ticker]);

  // Fetch live Cboe/Yahoo option chain + multi-expiry volatility surface
  useEffect(() => {
    if (!ticker) return undefined;
    const cacheKey = `surf:${ticker}:${selectedExpUnix || "default"}`;
    const forceFresh = chainRefreshNonce > 0;
    const hit = !forceFresh ? _chainCache.get(cacheKey) : null;
    if (hit && Date.now() - hit.ts < CHAIN_TTL_MS) {
      setBundle(hit.data);
      setChainLoading(false);
      setChainError(null);
      return undefined;
    }
    const ac = new AbortController();
    setChainLoading(true);
    setChainError(null);
    const qs = new URLSearchParams({ ticker, swing: selectedExpUnix ? "0" : "1", surface: "1" });
    if (forceFresh) qs.set("nocache", "1");
    if (selectedExpUnix) qs.set("date", String(selectedExpUnix));
    else {
      qs.set("shortPut", "1");
      qs.set("putDteMin", "22");
      qs.set("putDteMax", "35");
    }
    authFetch(`/api/options?${qs.toString()}`, { signal: ac.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`Options HTTP ${r.status}`);
        return r.json();
      })
      .then((json) => {
        if (ac.signal.aborted) return;
        _chainCache.set(cacheKey, { data: json, ts: Date.now() });
        setBundle(json);
        setChainLoading(false);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        setChainError(e?.message || `No options chain available for ${ticker}`);
        setBundle(null);
        setChainLoading(false);
      });
    return () => ac.abort();
  }, [ticker, selectedExpUnix, chainRefreshNonce]);

  // Check Charles Schwab Market Data API connection status once on mount
  useEffect(() => {
    let alive = true;
    authFetch("/api/schwab-callback?action=status")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (alive && json?.ok) setSchwabStatus(json);
      })
      .catch(() => {});
    // If just returned from Schwab OAuth redirect, force-refresh chain & clean URL param
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("schwab") === "connected") {
        url.searchParams.delete("schwab");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
        setChainRefreshNonce((n) => n + 1);
      }
    } catch { /* ignore */ }
    return () => {
      alive = false;
    };
  }, []);

  const handleConnectSchwab = async () => {
    setSchwabBusy(true);
    try {
      const r = await authFetch("/api/schwab-callback?action=login");
      const json = await r.json().catch(() => ({}));
      if (r.ok && json?.authUrl) {
        window.location.href = json.authUrl;
        return;
      }
      setChainError(json?.error || "Unable to start Schwab login — verify SCHWAB_CLIENT_ID / SECRET in Vercel.");
    } catch (e) {
      setChainError(e?.message || "Schwab login failed");
    } finally {
      setSchwabBusy(false);
    }
  };

  // Subscribe to real-time 30s live stock quote so spot never lags 15m/days behind delayed option feeds
  const { quotes: liveQuotes } = useLiveQuotes(ticker ? [ticker] : []);
  const liveQuote = liveQuotes?.get?.(ticker) || null;
  const livePx =
    typeof liveQuote?.price === "number" && liveQuote.price > 0
      ? liveQuote.price
      : typeof liveQuote?.px === "number" && liveQuote.px > 0
        ? liveQuote.px
        : null;
  const liveChgPct =
    typeof liveQuote?.change === "number" && Number.isFinite(liveQuote.change)
      ? liveQuote.change
      : typeof liveQuote?.chg === "number" && Number.isFinite(liveQuote.chg)
        ? liveQuote.chg
        : null;

  const erDays = stock?.earnings_days ?? null;

  const annotatedExps = useMemo(
    () => listStrangleExpirations(bundle?.expirations || [], { erDays }),
    [bundle?.expirations, erDays]
  );

  // Pick exact preset/active-position expiration (or optimal default) once expirations arrive
  useEffect(() => {
    if (!bundle || bundle.ticker !== ticker || selectedExpUnix != null) return;
    if (pendingExpDate) {
      const exact = (bundle.expirations || []).find((e) => e.date === pendingExpDate);
      if (exact) {
        setSelectedExpUnix(exact.unix);
        return;
      }
    }
    const best = pickDefaultStrangleExpiration(annotatedExps);
    if (best && best.unix !== bundle.selected?.unix && best.unix !== bundle.shortPutChain?.unix) {
      setSelectedExpUnix(best.unix);
    }
  }, [bundle, ticker, selectedExpUnix, pendingExpDate, annotatedExps]);

  // Active chain object for the chosen expiration
  const activeChain = useMemo(() => {
    if (!bundle || bundle.ticker !== ticker) return null;
    if (selectedExpUnix) {
      if (bundle.selected?.unix === selectedExpUnix) return bundle.selected;
      if (bundle.swingChain?.unix === selectedExpUnix) return bundle.swingChain;
      if (bundle.shortPutChain?.unix === selectedExpUnix) return bundle.shortPutChain;
    }
    // Prefer 21-45 DTE chain if already present
    const pool = [bundle.shortPutChain, bundle.swingChain, bundle.selected].filter(Boolean);
    const inSweet = pool.find((c) => c.dte >= 21 && c.dte <= 45);
    return inSweet || bundle.selected || bundle.swingChain || bundle.shortPutChain || null;
  }, [bundle, ticker, selectedExpUnix]);

  const activeExpUnix = activeChain?.unix ?? selectedExpUnix;

  const spot =
    livePx ??
    (bundle?.ticker === ticker && bundle?.spot > 0 ? bundle.spot : null) ??
    (stock?.px_live ?? stock?.close ?? null);

  const chainSpot = bundle?.ticker === ticker && bundle?.spot > 0 ? bundle.spot : null;
  const chainDriftPct =
    livePx != null && chainSpot != null
      ? Math.round(((livePx - chainSpot) / chainSpot) * 1000) / 10
      : null;
  const isStaleChain = Boolean(
    (bundle?.ticker === ticker && bundle?.stale) ||
      (chainDriftPct != null && Math.abs(chainDriftPct) >= 2.5)
  );

  const techZones = useMemo(() => extractTechnicalZones(bars, stock, spot), [bars, stock, spot]);

  // Auto-size shares + option lots cleanly from $budgetK when switching tickers
  useEffect(() => {
    if (!spot || !ticker || autoSizedTickerRef.current === ticker) return;
    autoSizedTickerRef.current = ticker;
    const rawSh = Math.max(100, Math.round((budgetK * 1000) / spot / 10) * 10);
    setShares(rawSh);
    const lots = Math.max(1, Math.min(6, Math.floor((rawSh * 0.7) / 100)));
    setPutQty(lots);
    setCallQty(lots);
  }, [ticker, spot, budgetK]);

  const applyBudgetPreset = (k) => {
    setBudgetK(k);
    setRiskSizeMode(null);
    setSizingNote(null);
    if (spot > 0) {
      const rawSh = Math.max(100, Math.round((k * 1000) / spot / 10) * 10);
      setShares(rawSh);
      const lotsByRunner = Math.max(1, Math.floor((rawSh * 0.7) / 100));
      const spreadW =
        activePut?.strike && activePutWing?.strike && activePut.strike > activePutWing.strike
          ? activePut.strike - activePutWing.strike
          : null;
      const maxByPutRisk = spreadW ? Math.max(1, Math.floor(2500 / (spreadW * 100))) : lotsByRunner;
      const nextLots = Math.min(lotsByRunner, maxByPutRisk);
      setPutQty(nextLots);
      setCallQty(nextLots);
    }
  };

  const applyRiskSizer = (targetRiskUsd) => {
    const px = effEntryPx ?? spot;
    if (!(px > 0)) return;
    const spreadW =
      activePut?.strike && activePutWing?.strike && activePut.strike > activePutWing.strike
        ? activePut.strike - activePutWing.strike
        : null;
    const res = computeRiskBasedStrangleSize({
      entryPx: px,
      stopPct: 5.0,
      riskUsd: targetRiskUsd,
      putSpreadWidth: spreadW,
    });
    if (!res) return;
    setRiskSizeMode(targetRiskUsd);
    setBudgetK(null);
    setShares(res.shares);
    setPutQty(res.lots);
    setCallQty(res.lots);
    if (res.lots > 0) setUsePutWing(true);
    setSizingNote({ eligible: res.eligible, tight: res.tightStopRequired, text: res.note });
  };

  const ladders = useMemo(
    () =>
      buildStrangleStrikeLadders(activeChain, {
        spot,
        fallbackIv: bundle?.iv30,
        techZones,
        targetPutDelta: 0.20,
        targetCallDelta: 0.18,
      }),
    [activeChain, spot, bundle?.iv30, techZones]
  );

  const activePut = useMemo(() => {
    if (!ladders.puts.length) return null;
    if (selectedPutStrike != null) {
      const hit = ladders.puts.find((p) => p.strike === selectedPutStrike);
      if (hit) return hit;
    }
    return ladders.defaultPut;
  }, [ladders.puts, ladders.defaultPut, selectedPutStrike]);

  const activeCall = useMemo(() => {
    if (!ladders.calls.length) return null;
    if (selectedCallStrike != null) {
      const hit = ladders.calls.find((c) => c.strike === selectedCallStrike);
      if (hit) return hit;
    }
    return ladders.defaultCall;
  }, [ladders.calls, ladders.defaultCall, selectedCallStrike]);

  const putWingOptions = useMemo(
    () =>
      listProtectionWings(activeChain, {
        side: "put",
        shortStrike: activePut?.strike ?? null,
        spot,
        fallbackIv: bundle?.iv30,
      }),
    [activeChain, activePut?.strike, spot, bundle?.iv30]
  );

  const callWingOptions = useMemo(
    () =>
      listProtectionWings(activeChain, {
        side: "call",
        shortStrike: activeCall?.strike ?? null,
        spot,
        fallbackIv: bundle?.iv30,
      }),
    [activeChain, activeCall?.strike, spot, bundle?.iv30]
  );

  const activePutWing = useMemo(() => {
    if (!usePutWing || !putWingOptions.wings.length) return null;
    if (selectedPutWingStrike != null) {
      const hit = putWingOptions.wings.find((w) => w.strike === selectedPutWingStrike);
      if (hit) return hit;
    }
    return putWingOptions.defaultWing;
  }, [usePutWing, putWingOptions, selectedPutWingStrike]);

  const activeCallWing = useMemo(() => {
    if (!useCallWing || !callWingOptions.wings.length) return null;
    if (selectedCallWingStrike != null) {
      const hit = callWingOptions.wings.find((w) => w.strike === selectedCallWingStrike);
      if (hit) return hit;
    }
    return callWingOptions.defaultWing;
  }, [useCallWing, callWingOptions, selectedCallWingStrike]);

  const parsedEntry = Number(customEntry);
  const effEntryPx = Number.isFinite(parsedEntry) && parsedEntry > 0 ? parsedEntry : spot;

  const campaign = useMemo(
    () =>
      evaluateCoveredStrangleCampaign({
        ticker,
        spot,
        entryPx: effEntryPx,
        shares,
        putContract: activePut,
        callContract: activeCall,
        putWingContract: activePutWing,
        callWingContract: activeCallWing,
        putQty,
        callQty,
        dte: activeChain?.dte ?? 28,
        erDays,
        maxCapUsd: 100000,
        techZones,
      }),
    [
      ticker,
      spot,
      effEntryPx,
      shares,
      activePut,
      activeCall,
      activePutWing,
      activeCallWing,
      putQty,
      callQty,
      activeChain?.dte,
      erDays,
      techZones,
    ]
  );

  const orderPlanText = useMemo(() => {
    if (!campaign) return "";
    const expLbl = fmtExpShort(activeChain?.date);
    const parts = [`[${campaign.structureLabel}] Buy ${campaign.shares} ${ticker} @ ${fmtPx(campaign.entryPx)}`];
    if (putQty > 0 && activePut) {
      parts.push(
        `STO ${putQty}x ${expLbl} $${activePut.strike}P @ ${fmtPx(activePut.mid)}${
          activePutWing ? ` + BTO ${putQty}x $${activePutWing.strike}P @ ${fmtPx(activePutWing.mid)}` : ""
        }`
      );
    }
    if (callQty > 0 && activeCall) {
      parts.push(
        `STO ${callQty}x ${expLbl} $${activeCall.strike}C @ ${fmtPx(activeCall.mid)}${
          activeCallWing ? ` + BTO ${callQty}x $${activeCallWing.strike}C @ ${fmtPx(activeCallWing.mid)}` : ""
        }`
      );
    }
    parts.push(
      `Net Credit ${fmtUsd(campaign.totalCredit, true)} | Net Basis ${fmtPx(campaign.netBasis)} | Max Cap ${fmtUsd(campaign.totalMaxCapital)}${
        campaign.eject2k ? ` | -$2K Eject ${fmtPx(campaign.eject2k.ejectPx)} (${campaign.eject2k.distPct.toFixed(1)}%)` : ""
      }`
    );
    return parts.join(" · ");
  }, [campaign, activeChain?.date, ticker, putQty, activePut, activePutWing, callQty, activeCall, activeCallWing]);

  const activePosMatchesChain = Boolean(
    activePosition && activeChain && activeChain.date === activePosition.expDate
  );

  const peerGuard = useMemo(
    () =>
      evaluateLayerAndPeerGuardrails({
        ticker,
        dte: activeChain?.dte ?? 28,
        stockMap,
        tickerLayer,
        activeTickers: activeStrangles.map((p) => p.ticker),
      }),
    [ticker, activeChain?.dte, stockMap, tickerLayer, activeStrangles]
  );

  const liveActivePnl = useMemo(() => {
    if (!activePosition) return null;
    return computeActiveCampaignLivePnl(activePosition, {
      spot,
      chain: activePosMatchesChain ? activeChain : null,
    });
  }, [activePosition, spot, activePosMatchesChain, activeChain]);

  const activeEjectPlan = useMemo(() => {
    if (!activePosition || !activePosition.defensePx) return null;
    return computeCampaignEjectEstimate(activePosition, {
      ejectPx: activePosition.defensePx,
      currentDte: activeChain?.dte ?? 24,
      ivPut: activePut?.iv ?? 0.56,
      ivCall: activeCall?.iv ?? 0.54,
    });
  }, [activePosition, activeChain?.dte, activePut?.iv, activeCall?.iv]);

  const updateActiveEjectPx = (val) => {
    if (!activePosition) return;
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return;
    persistStrangles(
      activeStrangles.map((p) => (p.ticker === activePosition.ticker ? { ...p, defensePx: num } : p))
    );
  };

  const saveCurrentAsActive = () => {
    if (!campaign || !activeChain?.date) return;
    const nextPos = {
      id: `${ticker}-${activeChain.date}`,
      ticker,
      entryDate: new Date().toISOString().slice(0, 10),
      shares: campaign.shares,
      entryPx: campaign.entryPx,
      stopPx: activePosition?.stopPx ?? null,
      stopShares: activePosition?.stopShares ?? (campaign.uncappedShares > 0 ? campaign.uncappedShares : null),
      defensePx: techZones?.sma50 ?? null,
      expDate: activeChain.date,
      putQty: campaign.putQty,
      callQty: campaign.callQty,
      shortPutStrike: activePut?.strike ?? null,
      shortPutFill: activePut?.mid ?? null,
      longPutStrike: activePutWing?.strike ?? null,
      longPutFill: activePutWing?.mid ?? null,
      shortCallStrike: activeCall?.strike ?? null,
      shortCallFill: activeCall?.mid ?? null,
      longCallStrike: activeCallWing?.strike ?? null,
      longCallFill: activeCallWing?.mid ?? null,
      putBtcTarget:
        activePut && campaign.putQty > 0
          ? Math.round(((activePut.mid - (activePutWing?.mid ?? 0)) * 0.5) * 100) / 100
          : null,
      callBtcTarget:
        activeCall && campaign.callQty > 0
          ? Math.round(((activeCall.mid - (activeCallWing?.mid ?? 0)) * 0.5) * 100) / 100
          : null,
    };
    const next = [nextPos, ...activeStrangles.filter((p) => p.ticker !== ticker)];
    persistStrangles(next);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const removeActivePosition = (tk) => {
    const next = activeStrangles.filter((p) => p.ticker !== tk);
    persistStrangles(next);
  };

  const copyPlan = () => {
    if (!orderPlanText) return;
    try {
      navigator.clipboard?.writeText(orderPlanText);
      setCopiedPlan(true);
      setTimeout(() => setCopiedPlan(false), 1800);
    } catch { /* ignore */ }
  };

  const bgCard = A.bgCard || "#0f172a";
  const bgHover = A.bgHover || "rgba(148,163,184,0.08)";
  const border = A.border || "rgba(148,163,184,0.2)";
  const text = A.text || "#f8fafc";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#94a3b8";
  const green = A.green || "#4ade80";
  const red = A.red || "#f87171";
  const cyan = A.cyan || "#38bdf8";
  const orange = "#fb923c";
  const gold = "#fbbf24";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* 1. Studio Header + Watchlist / Top Leader Quick Rail */}
      <div
        style={{
          background: `linear-gradient(135deg, ${bgCard} 0%, rgba(15,23,42,0.92) 100%)`,
          border: `1px solid ${border}`,
          borderRadius: 12,
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 15, fontWeight: 800, color: text, letterSpacing: "-0.02em" }}>
              🎯 Covered Strangle Studio
            </span>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (searchInput.trim()) {
                  selectTicker(searchInput);
                  setSearchInput("");
                }
              }}
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value.toUpperCase())}
                placeholder={`Ticker (${ticker})…`}
                style={{
                  width: 118,
                  padding: "4px 9px",
                  borderRadius: 6,
                  border: `1px solid ${border}`,
                  background: A.bg || "#090e1a",
                  color: text,
                  fontFamily: MONO,
                  fontSize: 11.5,
                  fontWeight: 700,
                  outline: "none",
                }}
              />
              <button
                type="submit"
                style={{
                  background: `${cyan}20`,
                  border: `1px solid ${cyan}66`,
                  color: cyan,
                  borderRadius: 6,
                  padding: "4px 9px",
                  fontFamily: MONO,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Load
              </button>
            </form>

            {/* Live Stock Pill */}
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontFamily: MONO, fontSize: 11.5 }}>
              <span style={{ fontWeight: 900, fontSize: 14, color: text }}>{ticker}</span>
              <span style={{ fontWeight: 800, color: cyan }}>{fmtPx(spot)}</span>
              {ladders.atmIv != null && (
                <span style={{ fontSize: 10.5, color: "#c4b5fd" }}>IV {ladders.atmIv}%</span>
              )}
              {ladders.expectedMove != null && (
                <span style={{ fontSize: 10.5, color: textDim }}>
                  ±1σ {fmtPx(ladders.expectedMove)} (±{ladders.expectedMovePct}%)
                </span>
              )}
              {techZones.atrPct != null && (
                <span style={{ fontSize: 10.5, color: textMuted }}>ADR {techZones.atrPct}%</span>
              )}
              {stock?.rs_rank != null && (
                <span style={{ fontSize: 10.5, color: stock.rs_rank >= 90 ? green : textDim, fontWeight: 700 }}>
                  RS {stock.rs_rank}
                </span>
              )}
              {erDays != null && (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: "1px 6px",
                    borderRadius: 4,
                    color: erDays <= (activeChain?.dte ?? 28) ? red : green,
                    background: erDays <= (activeChain?.dte ?? 28) ? `${red}1a` : `${green}1a`,
                    border: `1px solid ${erDays <= (activeChain?.dte ?? 28) ? `${red}55` : `${green}55`}`,
                  }}
                >
                  ER {erDays}d ({stock?.earnings_display || "—"})
                </span>
              )}
              {bundle?.ticker === ticker && bundle?.source && (
                <span
                  title={`Live option chain source: ${String(bundle.source).toUpperCase()}`}
                  style={{
                    fontSize: 9,
                    fontWeight: 800,
                    padding: "1px 5px",
                    borderRadius: 4,
                    color: bundle.source === "schwab" ? green : bundle.source === "nasdaq" ? cyan : textMuted,
                    background:
                      bundle.source === "schwab"
                        ? `${green}1a`
                        : bundle.source === "nasdaq"
                          ? `${cyan}18`
                          : "transparent",
                    border: `1px solid ${
                      bundle.source === "schwab"
                        ? `${green}55`
                        : bundle.source === "nasdaq"
                          ? `${cyan}44`
                          : border
                    }`,
                  }}
                >
                  {String(bundle.source).toUpperCase()}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {schwabStatus?.configured && (
              <button
                type="button"
                onClick={handleConnectSchwab}
                disabled={schwabBusy}
                title={
                  schwabStatus.connected
                    ? `Schwab Market Data API connected (${Math.round(schwabStatus.expiresInHours || 0)}h remaining on 7-day token — click to renew)`
                    : "Connect Charles Schwab Market Data Production for real-time OPRA options & thinkorswim Greeks"
                }
                style={{
                  background:
                    schwabStatus.connected && !schwabStatus.needsReconnect
                      ? "rgba(74,222,128,0.12)"
                      : "rgba(251,191,36,0.14)",
                  border: `1px solid ${
                    schwabStatus.connected && !schwabStatus.needsReconnect
                      ? "rgba(74,222,128,0.48)"
                      : "rgba(251,191,36,0.55)"
                  }`,
                  color:
                    schwabStatus.connected && !schwabStatus.needsReconnect
                      ? green
                      : gold,
                  borderRadius: 6,
                  padding: "4px 9px",
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: 800,
                  cursor: schwabBusy ? "wait" : "pointer",
                }}
              >
                {schwabBusy
                  ? "Connecting…"
                  : schwabStatus.connected && !schwabStatus.needsReconnect
                    ? `● Schwab Live (${Math.max(1, Math.round((schwabStatus.expiresInHours || 24) / 24))}d)`
                    : schwabStatus.connected
                      ? `↻ Renew Schwab (${Math.max(1, Math.round(schwabStatus.expiresInHours || 0))}h)`
                      : "⚡ Connect Schwab"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setChainRefreshNonce((n) => n + 1)}
              disabled={chainLoading}
              title="Force-refresh live option chain from Cboe/Yahoo (bypasses cache)"
              style={{
                background: "transparent",
                border: `1px solid ${border}`,
                color: textDim,
                borderRadius: 6,
                padding: "4px 8px",
                fontFamily: MONO,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: chainLoading ? "wait" : "pointer",
              }}
            >
              {chainLoading ? "…" : "↻ Refresh"}
            </button>
            <button
              type="button"
              onClick={() => setShowScreener((v) => !v)}
              title="Scan Watchlist or Top $15B+ Leaders for the highest-yield, ER-safe, uncorrelated Put-Protected Strangles"
              style={{
                background: showScreener ? "rgba(56,189,248,0.22)" : "rgba(56,189,248,0.10)",
                border: `1px solid ${showScreener ? cyan : "rgba(56,189,248,0.45)"}`,
                color: cyan,
                borderRadius: 6,
                padding: "4px 10px",
                fontFamily: MONO,
                fontSize: 10.5,
                fontWeight: 800,
                cursor: "pointer",
              }}
            >
              {showScreener ? "✕ Close Screener" : "🔍 Best Strangles"}
            </button>
            {onToggleChart && (
              <button
                type="button"
                onClick={() => onToggleChart(!chartOpen)}
                style={{
                  background: chartOpen ? `${green}18` : "transparent",
                  border: `1px solid ${chartOpen ? green : border}`,
                  color: chartOpen ? green : textDim,
                  borderRadius: 6,
                  padding: "4px 9px",
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {chartOpen ? "📈 Hide Side Dossier" : "📈 Side Dossier"}
              </button>
            )}
          </div>
        </div>

        {/* Active Positions + Watchlist + High-Conviction Leader Quick-Switch Chips */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          {activeStrangles.length > 0 && (
            <>
              <span style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: 800, color: green, marginRight: 2 }}>
                ● MY ACTIVE
              </span>
              {activeStrangles.map((pos) => {
                const active = pos.ticker === ticker;
                return (
                  <button
                    key={pos.id || pos.ticker}
                    type="button"
                    onClick={() => loadPositionIntoStudio(pos)}
                    title={`Load active ${pos.ticker} campaign (${pos.shares} sh @ $${pos.entryPx} · ${fmtExpShort(pos.expDate)} ${pos.longPutStrike ? `$${pos.longPutStrike}/` : ""}$${pos.shortPutStrike}P + $${pos.shortCallStrike}C)`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      background: active ? "rgba(74,222,128,0.20)" : "rgba(74,222,128,0.09)",
                      border: `1px solid ${active ? green : "rgba(74,222,128,0.45)"}`,
                      color: green,
                      borderRadius: 5,
                      padding: "2px 8px",
                      fontFamily: MONO,
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: "pointer",
                    }}
                  >
                    <span>● {pos.ticker}</span>
                    <span style={{ fontSize: 9.5, opacity: 0.88 }}>
                      {pos.shares}sh · {fmtExpShort(pos.expDate)} {pos.longPutStrike ? `$${pos.longPutStrike}/` : ""}${pos.shortPutStrike}P + ${pos.shortCallStrike}C
                    </span>
                  </button>
                );
              })}
            </>
          )}
          {quickWatchlist.length > 0 && (
            <>
              <span style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: 800, color: gold, marginLeft: activeStrangles.length ? 8 : 0, marginRight: 2 }}>
                ★ WATCHLIST
              </span>
              {quickWatchlist.map((tk) => {
                const active = tk === ticker;
                return (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => selectTicker(tk)}
                    style={{
                      background: active ? "rgba(251,191,36,0.20)" : bgHover,
                      border: `1px solid ${active ? gold : border}`,
                      color: active ? gold : text,
                      borderRadius: 5,
                      padding: "2px 7px",
                      fontFamily: MONO,
                      fontSize: 10.5,
                      fontWeight: active ? 800 : 600,
                      cursor: "pointer",
                    }}
                  >
                    {tk}
                  </button>
                );
              })}
            </>
          )}
          {topLeaders.length > 0 && (
            <>
              <span style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: 800, color: cyan, marginLeft: quickWatchlist.length ? 8 : 0, marginRight: 2 }}>
                $15B+ LEADERS
              </span>
              {topLeaders.map((tk) => {
                const active = tk === ticker;
                return (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => selectTicker(tk)}
                    style={{
                      background: active ? `${cyan}20` : "transparent",
                      border: `1px solid ${active ? cyan : border}`,
                      color: active ? cyan : textDim,
                      borderRadius: 5,
                      padding: "2px 7px",
                      fontFamily: MONO,
                      fontSize: 10.5,
                      fontWeight: active ? 800 : 600,
                      cursor: "pointer",
                    }}
                  >
                    {tk}
                  </button>
                );
              })}
            </>
          )}
        </div>
      </div>

      {/* 1A-0. Stale / Delayed Option Feed Warning Banner */}
      {isStaleChain && (
        <div
          style={{
            background: "rgba(251,191,36,0.10)",
            border: "1px solid rgba(251,191,36,0.52)",
            borderRadius: 10,
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            fontFamily: MONO,
            fontSize: 10.5,
            color: gold,
          }}
        >
          <div>
            <strong>⚠ STALE / DELAYED OPTION CHAIN ({String(bundle?.source || "cboe").toUpperCase()}):</strong>{" "}
            {bundle?.stale && bundle?.staleAsOf
              ? `Upstream options file frozen since ${bundle.staleAsOf} `
              : "Options feed spot is "}
            {chainSpot != null ? `at ${fmtPx(chainSpot)}` : ""}
            {livePx != null && chainDriftPct != null
              ? ` while live ${ticker} is ${fmtPx(livePx)} (${chainDriftPct >= 0 ? "+" : ""}${chainDriftPct.toFixed(1)}%). `
              : ". "}
            Option bid/ask credits shown may be outdated — verify live option quotes in Fidelity before placing orders.
          </div>
          <button
            type="button"
            onClick={() => setChainRefreshNonce((n) => n + 1)}
            disabled={chainLoading}
            style={{
              background: "rgba(251,191,36,0.18)",
              border: "1px solid rgba(251,191,36,0.6)",
              color: gold,
              borderRadius: 5,
              padding: "2px 8px",
              fontFamily: MONO,
              fontSize: 10,
              fontWeight: 800,
              cursor: chainLoading ? "wait" : "pointer",
            }}
          >
            ↻ Retry Live Chain
          </button>
        </div>
      )}

      {/* 1A. Inline Best Put-Protected Strangles Screener (toggled via 🔍 Best Strangles) */}
      {showScreener && (
        <div
          style={{
            background: bgCard,
            border: `1px solid rgba(56,189,248,0.42)`,
            borderRadius: 12,
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            fontFamily: MONO,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11.5, fontWeight: 900, color: cyan }}>
                🛡️ BEST PUT-PROTECTED STRANGLES
              </span>
              {[
                { id: "watchlist", label: `★ Watchlist (${quickWatchlist.length})`, disabled: quickWatchlist.length === 0 },
                { id: "leaders", label: `🎯 Top $15B+ (${scrLeadersPool.length})`, disabled: false },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={p.disabled}
                  onClick={() => setScrPool(p.id)}
                  style={{
                    background: effScrPool === p.id ? `${gold}20` : "transparent",
                    border: `1px solid ${effScrPool === p.id ? gold : border}`,
                    color: effScrPool === p.id ? gold : textDim,
                    borderRadius: 5,
                    padding: "2px 7px",
                    fontFamily: MONO,
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: p.disabled ? "not-allowed" : "pointer",
                    opacity: p.disabled ? 0.45 : 1,
                  }}
                >
                  {p.label}
                </button>
              ))}
              {["25-30", "30-45"].map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setScrWin(w)}
                  style={{
                    background: scrWin === w ? `${cyan}20` : "transparent",
                    border: `1px solid ${scrWin === w ? cyan : border}`,
                    color: scrWin === w ? cyan : textDim,
                    borderRadius: 5,
                    padding: "2px 7px",
                    fontFamily: MONO,
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {w}d
                </button>
              ))}
              <button
                type="button"
                onClick={() => setScrErSafeOnly((v) => !v)}
                style={{
                  background: scrErSafeOnly ? `${green}20` : "transparent",
                  border: `1px solid ${scrErSafeOnly ? green : border}`,
                  color: scrErSafeOnly ? green : textDim,
                  borderRadius: 5,
                  padding: "2px 7px",
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {scrErSafeOnly ? "✓ " : ""}ER+Peer Safe ({scrBoard.counts.erSafe})
              </button>
              <button
                type="button"
                onClick={() => setScrUncorrOnly((v) => !v)}
                style={{
                  background: scrUncorrOnly ? "rgba(45,212,191,0.20)" : "transparent",
                  border: `1px solid ${scrUncorrOnly ? "#2dd4bf" : border}`,
                  color: scrUncorrOnly ? "#2dd4bf" : textDim,
                  borderRadius: 5,
                  padding: "2px 7px",
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {scrUncorrOnly ? "✓ " : ""}Uncorrelated ({scrBoard.counts.uncorrelated})
              </button>
            </div>
            <button
              type="button"
              onClick={() => setScrNonce((n) => n + 1)}
              disabled={scrLoading}
              style={{
                background: "transparent",
                border: `1px solid ${border}`,
                color: textDim,
                borderRadius: 5,
                padding: "2px 8px",
                fontFamily: MONO,
                fontSize: 10,
                fontWeight: 700,
                cursor: scrLoading ? "wait" : "pointer",
              }}
            >
              {scrLoading ? "Scanning…" : "↻ Refresh"}
            </button>
          </div>

          {scrLoading && filteredScrRows.length === 0 ? (
            <div style={{ padding: "18px 10px", textAlign: "center", fontSize: 11, color: textMuted }}>
              Scanning live {scrWin}d Put-Protected Strangles across {scrTickers.length} leaders…
            </div>
          ) : scrError ? (
            <div style={{ padding: "14px 10px", textAlign: "center", fontSize: 11, color: red }}>{scrError}</div>
          ) : filteredScrRows.length === 0 ? (
            <div style={{ padding: "16px 10px", textAlign: "center", fontSize: 11, color: textMuted }}>
              No strangles match the current filters.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10.5 }}>
                <thead>
                  <tr style={{ color: textMuted, borderBottom: `1px solid ${border}`, textAlign: "left" }}>
                    <th style={{ padding: "5px 6px" }}>Ticker · Layer</th>
                    <th style={{ padding: "5px 6px" }}>Exp</th>
                    <th style={{ padding: "5px 6px" }}>Shares</th>
                    <th style={{ padding: "5px 6px" }}>Put Spread</th>
                    <th style={{ padding: "5px 6px" }}>Short Call</th>
                    <th style={{ padding: "5px 6px" }}>Net · Ann%</th>
                    <th style={{ padding: "5px 6px" }}>🚨 -$2K Eject · ER</th>
                    <th style={{ padding: "5px 6px", textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredScrRows.map((r) => {
                    const peerWarn = r.guard.hasPeerErRisk ? r.guard.peerErBeforeExpiry[0] : null;
                    const corrTk = r.guard.isCorrelated ? r.guard.sameLayerConflicts[0]?.ticker : null;
                    return (
                      <tr key={r.ticker} style={{ borderBottom: `1px solid ${border}` }}>
                        <td style={{ padding: "6px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                            <strong style={{ color: text, fontSize: 11.5 }}>{r.ticker}</strong>
                            <span style={{ color: textMuted, fontSize: 10 }}>{fmtPx(r.spot)}</span>
                            {corrTk && (
                              <span style={{ fontSize: 8.5, fontWeight: 800, color: gold, background: `${gold}1a`, border: `1px solid ${gold}55`, borderRadius: 3, padding: "0 4px" }}>
                                ⚠ ={corrTk}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 9.5, color: textMuted }}>{r.theme}</div>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          <strong style={{ color: text }}>{fmtExpShort(r.expDate)}</strong>{" "}
                          <span style={{ color: textDim }}>{r.dte}d</span>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          <strong style={{ color: text }}>{r.shares}</strong>{" "}
                          <span style={{ color: r.uncappedShares > 0 ? green : gold }}>({r.uncappedShares} unc)</span>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          <span style={{ color: "#2dd4bf", fontWeight: 800 }}>
                            {r.lots}× {r.hasPutWing ? `+$${r.putWing.strike}/-$${r.putContract.strike}P` : `-$${r.putContract.strike}P`}
                          </span>{" "}
                          <span style={{ color: green }}>+${Math.round(r.putCredit)}</span>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          <span style={{ color: gold, fontWeight: 800 }}>
                            {r.lots}× -${r.callContract.strike}C
                          </span>{" "}
                          <span style={{ color: gold }}>+${Math.round(r.callCredit)}</span>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          <strong style={{ color: green }}>+${Math.round(r.totalCredit).toLocaleString()}</strong>{" "}
                          <span style={{ color: cyan, fontWeight: 800 }}>({r.annYieldMaxCapPct.toFixed(1)}%)</span>
                        </td>
                        <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                          {r.eject2k && (
                            <span style={{ color: r.eject2k.tightWarning ? gold : red, fontWeight: 800 }}>
                              {fmtPx(r.eject2k.ejectPx)} ({r.eject2k.distPct.toFixed(1)}%)
                            </span>
                          )}{" "}
                          <span style={{ color: r.erBeforeExpiry ? red : green, fontSize: 9.5 }}>
                            {r.erBeforeExpiry ? `⚠ER ${r.erDays}d` : r.erDays != null ? `✓+${r.erBufferDays}d` : ""}
                          </span>
                          {peerWarn && (
                            <span style={{ color: red, fontSize: 9.5, marginLeft: 4 }}>
                              ⚠{peerWarn.ticker} {peerWarn.erDays}d
                            </span>
                          )}
                        </td>
                        <td style={{ padding: "6px", textAlign: "right" }}>
                          <button
                            type="button"
                            onClick={() => loadScreenerRow(r)}
                            style={{
                              background: "rgba(56,189,248,0.18)",
                              border: "1px solid rgba(56,189,248,0.55)",
                              color: cyan,
                              borderRadius: 5,
                              padding: "3px 8px",
                              fontFamily: MONO,
                              fontSize: 10,
                              fontWeight: 800,
                              cursor: "pointer",
                            }}
                          >
                            Load →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 1A. Automatic Same-Layer Correlation & Peer-Bellwether Earnings Radar Banner */}
      {(peerGuard.isCorrelated || peerGuard.sameThemeConflicts.length > 0 || peerGuard.hasPeerErRisk) && (
        <div
          style={{
            background: peerGuard.isCorrelated || peerGuard.hasPeerErRisk
              ? "rgba(248,113,113,0.09)"
              : "rgba(251,191,36,0.08)",
            border: `1px solid ${
              peerGuard.isCorrelated || peerGuard.hasPeerErRisk
                ? "rgba(248,113,113,0.48)"
                : "rgba(251,191,36,0.45)"
            }`,
            borderRadius: 10,
            padding: "8px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            fontFamily: MONO,
            fontSize: 10.5,
          }}
        >
          {peerGuard.isCorrelated && (
            <div style={{ color: red, fontWeight: 800 }}>
              ⚠ SAME-LAYER CORRELATION: {ticker} shares{" "}
              <span style={{ color: text }}>
                {peerGuard.themeName ? `${peerGuard.themeName} · ` : ""}
                {peerGuard.layerName}
              </span>{" "}
              with active{" "}
              <strong>{peerGuard.sameLayerConflicts.map((c) => c.ticker).join(", ")}</strong> — avoid stacking correlated strangles (AGENTS.md Rule #1).
            </div>
          )}
          {!peerGuard.isCorrelated && peerGuard.sameThemeConflicts.length > 0 && (
            <div style={{ color: gold, fontWeight: 700 }}>
              ⚠ SAME THEME EXPOSURE: {ticker} shares parent theme{" "}
              <span style={{ color: text }}>{peerGuard.themeName}</span> with active{" "}
              <strong>{peerGuard.sameThemeConflicts.map((c) => c.ticker).join(", ")}</strong> — watch sector gap correlation.
            </div>
          )}
          {peerGuard.hasPeerErRisk && (
            <div style={{ color: red, fontWeight: 800 }}>
              ⚠ PEER BELLWETHER EARNINGS BEFORE {fmtExpShort(activeChain?.date)} EXP:{" "}
              {peerGuard.peerErBeforeExpiry
                .slice(0, 3)
                .map((p) => `${p.ticker}${p.mcapB ? ` ($${p.mcapB}B)` : ""} in ${p.erDays}d`)
                .join(" · ")}{" "}
              — pick an earlier expiry or pass.
            </div>
          )}
        </div>
      )}

      {/* 1B. Live Active Campaign Card (when viewing a broker-tracked campaign like CRWD) */}
      {activePosition && liveActivePnl && (
        <div
          style={{
            background: "linear-gradient(135deg, rgba(74,222,128,0.09) 0%, rgba(15,23,42,0.92) 60%)",
            border: `1px solid rgba(74,222,128,0.45)`,
            borderRadius: 12,
            padding: "10px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            fontFamily: MONO,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  color: "#090e1a",
                  background: green,
                  borderRadius: 4,
                  padding: "1.5px 6px",
                }}
              >
                LIVE POSITION
              </span>
              <span style={{ fontSize: 12.5, fontWeight: 900, color: text }}>
                {activePosition.ticker} · {activePosition.shares} sh @ {fmtPx(activePosition.entryPx)}
              </span>
              <span style={{ fontSize: 11, color: textDim }}>
                {fmtExpShort(activePosition.expDate)} ·{" "}
                <strong style={{ color: "#2dd4bf" }}>
                  {activePosition.longPutStrike ? `+$${activePosition.longPutStrike}P / ` : ""}
                  -${activePosition.shortPutStrike}P
                </strong>{" "}
                (+${(liveActivePnl.putNetCreditPerSh * 100 * (activePosition.putQty || 1)).toFixed(0)}) ·{" "}
                <strong style={{ color: orange }}>-${activePosition.shortCallStrike}C</strong> (+$
                {(liveActivePnl.callNetCreditPerSh * 100 * (activePosition.callQty || 1)).toFixed(0)})
              </span>
            </div>

            <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 12.5, fontWeight: 900, color: (liveActivePnl.totalPnl ?? 0) >= 0 ? green : red }}>
                Total Live P&amp;L: {fmtUsd(liveActivePnl.totalPnl, true)}
              </span>
              <button
                type="button"
                onClick={() => removeActivePosition(activePosition.ticker)}
                title="Remove from My Active Strangles list"
                style={{
                  background: "transparent",
                  border: `1px solid ${border}`,
                  color: textMuted,
                  borderRadius: 5,
                  padding: "1.5px 6px",
                  fontSize: 9.5,
                  cursor: "pointer",
                }}
              >
                Close / Remove
              </button>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 8, fontSize: 10.5 }}>
            <div style={{ background: A.bg || "#090e1a", border: `1px solid ${border}`, borderRadius: 7, padding: "6px 9px" }}>
              <div style={{ fontSize: 9, color: textMuted }}>EQUITY ({activePosition.shares} SH)</div>
              <div style={{ fontWeight: 800, color: (liveActivePnl.stockPnl ?? 0) >= 0 ? green : red, marginTop: 2 }}>
                {fmtUsd(liveActivePnl.stockPnl, true)}{" "}
                <span style={{ fontSize: 9.5, opacity: 0.85 }}>
                  ({liveActivePnl.stockPnlPct != null ? `${liveActivePnl.stockPnlPct >= 0 ? "+" : ""}${liveActivePnl.stockPnlPct.toFixed(2)}%` : "—"})
                </span>
              </div>
              <div style={{ fontSize: 9, color: textDim, marginTop: 1 }}>
                Net Basis {fmtPx(liveActivePnl.netBasis)} · Credit {fmtUsd(liveActivePnl.totalCreditCollected, true)}
              </div>
            </div>

            <div style={{ background: A.bg || "#090e1a", border: `1px solid ${border}`, borderRadius: 7, padding: "6px 9px" }}>
              <div style={{ fontSize: 9, color: "#2dd4bf" }}>
                PUT SPREAD ({activePosition.longPutStrike ? `$${activePosition.longPutStrike}/` : ""}${activePosition.shortPutStrike}P)
              </div>
              <div style={{ fontWeight: 800, color: (liveActivePnl.putLegPnl ?? 0) >= 0 ? green : red, marginTop: 2 }}>
                {liveActivePnl.putLegPnl != null ? fmtUsd(liveActivePnl.putLegPnl, true) : "Loading mark…"}
                {liveActivePnl.putPctCaptured != null && (
                  <span style={{ fontSize: 9.5, color: liveActivePnl.putTargetHit ? green : textDim }}>
                    {" "}· {liveActivePnl.putPctCaptured.toFixed(0)}% captured
                  </span>
                )}
              </div>
              <div style={{ fontSize: 9, color: textDim, marginTop: 1 }}>
                Mark {fmtPx(liveActivePnl.livePutSpreadMid)} · 50% GTC Target {fmtPx(activePosition.putBtcTarget)}
                {liveActivePnl.putTargetHit ? " ✓ HIT!" : ""}
              </div>
            </div>

            <div style={{ background: A.bg || "#090e1a", border: `1px solid ${border}`, borderRadius: 7, padding: "6px 9px" }}>
              <div style={{ fontSize: 9, color: orange }}>SHORT CALL (-${activePosition.shortCallStrike}C)</div>
              <div style={{ fontWeight: 800, color: (liveActivePnl.callLegPnl ?? 0) >= 0 ? green : red, marginTop: 2 }}>
                {liveActivePnl.callLegPnl != null ? fmtUsd(liveActivePnl.callLegPnl, true) : "Loading mark…"}
                {liveActivePnl.callPctCaptured != null && (
                  <span style={{ fontSize: 9.5, color: liveActivePnl.callTargetHit ? green : textDim }}>
                    {" "}· {liveActivePnl.callPctCaptured.toFixed(0)}% captured
                  </span>
                )}
              </div>
              <div style={{ fontSize: 9, color: textDim, marginTop: 1 }}>
                Mark {fmtPx(liveActivePnl.liveCallSpreadMid)} · 50% GTC Target {fmtPx(activePosition.callBtcTarget)}
                {liveActivePnl.callTargetHit ? " ✓ HIT!" : ""}
              </div>
            </div>

            <div style={{ background: A.bg || "#090e1a", border: `1px solid ${border}`, borderRadius: 7, padding: "6px 9px" }}>
              <div style={{ fontSize: 9, color: gold }}>RISK &amp; DEFENSE</div>
              <div style={{ fontWeight: 800, color: text, marginTop: 2 }}>
                Max Cap ${(liveActivePnl.maxCapital / 1000).toFixed(1)}K{" "}
                <span style={{ fontSize: 9.5, color: green }}>(Put ${Math.round(liveActivePnl.putCollateral / 1000)}K)</span>
              </div>
              <div style={{ fontSize: 9, color: textDim, marginTop: 1 }}>
                Stop {fmtPx(activePosition.stopPx)} ({activePosition.stopShares || 50} sh) · Full Eject{" "}
                <strong style={{ color: red }}>{fmtPx(activePosition.defensePx)}</strong>
              </div>
            </div>
          </div>

          {/* Interactive Full-Eject Plan Strip ($247.00) with Live BS Checkpoints & Fidelity Exit Sequence */}
          {activeEjectPlan && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "6px 12px",
                padding: "6px 10px",
                borderRadius: 7,
                background: "rgba(248,113,113,0.08)",
                border: "1px solid rgba(248,113,113,0.40)",
                fontSize: 10,
              }}
            >
              <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span style={{ fontWeight: 800, color: red }}>🚨 FULL EJECT RULE</span>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: textDim }}>
                  <span>Trigger $</span>
                  <input
                    type="number"
                    step="0.5"
                    value={activePosition.defensePx ?? ""}
                    onChange={(e) => updateActiveEjectPx(e.target.value)}
                    style={{
                      width: 64,
                      padding: "1px 5px",
                      borderRadius: 4,
                      border: `1px solid ${red}77`,
                      background: A.bg || "#090e1a",
                      color: red,
                      fontFamily: MONO,
                      fontSize: 10.5,
                      fontWeight: 800,
                    }}
                  />
                </label>
                {activeEjectPlan.checkpoints.map((cp) => (
                  <span
                    key={cp.dte}
                    title={`At ${cp.dte} DTE if ${activePosition.ticker} hits ${fmtPx(activeEjectPlan.ejectPx)}: Stock ${fmtUsd(activeEjectPlan.stockPnl, true)} · Put Spread ${fmtUsd(cp.putSpreadPnl, true)} (mark ${fmtPx(cp.putSpreadMark)}) · Short Call ${fmtUsd(cp.callPnl, true)} (mark ${fmtPx(cp.callMark)})`}
                    style={{
                      background: A.bg || "#090e1a",
                      border: `1px solid ${border}`,
                      borderRadius: 4,
                      padding: "1.5px 6px",
                      color: text,
                    }}
                  >
                    <span style={{ color: textMuted }}>{cp.dte}d:</span>{" "}
                    <strong style={{ color: red }}>{fmtUsd(cp.totalNet, true)}</strong>{" "}
                    <span style={{ fontSize: 9, color: green }}>(Call {fmtUsd(cp.callPnl, true)})</span>
                  </span>
                ))}
              </div>
              <div style={{ fontSize: 9.5, color: textDim }}>
                <strong style={{ color: text }}>Exit Order:</strong> ① BTC ${activePosition.shortCallStrike}C → ② Sell{" "}
                {activeEjectPlan.remainingShares} sh @ {fmtPx(activeEjectPlan.ejectPx)} → ③ Close{" "}
                {activePosition.longPutStrike ? `$${activePosition.longPutStrike}/` : ""}${activePosition.shortPutStrike}P
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2. Expiration Ribbon + Share/Contract Sizing Bar */}
      <div
        style={{
          background: bgCard,
          border: `1px solid ${border}`,
          borderRadius: 10,
          padding: "8px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "8px 14px",
        }}
      >
        {/* Expiration Selector Pills */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          <span style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: 800, color: textMuted, textTransform: "uppercase" }}>
            Expiry
          </span>
          {annotatedExps.length === 0 ? (
            <span style={{ fontFamily: MONO, fontSize: 10.5, color: textMuted }}>
              {chainLoading ? "Loading expirations…" : "No 14–65 DTE chains"}
            </span>
          ) : (
            annotatedExps.slice(0, 7).map((ex) => {
              const active = activeExpUnix === ex.unix;
              const accent = ex.erBeforeExpiry ? red : ex.inSweetSpot ? green : cyan;
              return (
                <button
                  key={ex.unix}
                  type="button"
                  onClick={() => {
                    setSelectedExpUnix(ex.unix);
                    setSelectedPutStrike(null);
                    setSelectedCallStrike(null);
                    setSelectedPutWingStrike(null);
                    setSelectedCallWingStrike(null);
                  }}
                  title={
                    ex.erBeforeExpiry
                      ? `⚠ Crosses earnings (${ex.erBufferDays}d past ER)`
                      : ex.erBufferDays != null
                        ? `✓ ER Safe (+${ex.erBufferDays}d before ER)`
                        : `${ex.date} (${ex.dte} DTE)`
                  }
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    background: active ? `${accent}20` : "transparent",
                    border: `1px solid ${active ? accent : border}`,
                    color: active ? accent : textDim,
                    borderRadius: 6,
                    padding: "3px 8px",
                    fontFamily: MONO,
                    fontSize: 10.5,
                    fontWeight: active ? 800 : 600,
                    cursor: "pointer",
                  }}
                >
                  <span>{fmtExpShort(ex.date)}</span>
                  <span style={{ opacity: 0.8 }}>{ex.dte}d</span>
                  {ex.isMonthly && <span style={{ fontSize: 8.5, opacity: 0.75 }}>OPEX</span>}
                  <span style={{ fontSize: 9 }}>{ex.erBeforeExpiry ? "⚠" : "✓"}</span>
                </button>
              );
            })
          )}
        </div>

        {/* Campaign Sizing Controls */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontFamily: MONO, fontSize: 10.5 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexWrap: "wrap" }}>
            <span style={{ color: textMuted, fontSize: 9.5 }}>SIZE</span>
            {[1500, 2000].map((rUsd) => {
              const active = riskSizeMode === rUsd;
              return (
                <button
                  key={rUsd}
                  type="button"
                  onClick={() => applyRiskSizer(rUsd)}
                  title={`Auto-size shares & option lots to $${rUsd.toLocaleString()} max risk at -5.0% eject (keeps ~30%+ uncapped runners & ≤$2.5K put-spread risk)`}
                  style={{
                    background: active ? "rgba(74,222,128,0.20)" : "rgba(74,222,128,0.07)",
                    border: `1px solid ${active ? green : "rgba(74,222,128,0.38)"}`,
                    color: green,
                    borderRadius: 5,
                    padding: "2px 7px",
                    fontFamily: MONO,
                    fontSize: 10,
                    fontWeight: 800,
                    cursor: "pointer",
                  }}
                >
                  🎯 ${rUsd === 1500 ? "1.5K" : "2K"} Risk
                </button>
              );
            })}
            <span style={{ color: border, margin: "0 2px" }}>|</span>
            {SHARE_BUDGET_PRESETS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => applyBudgetPreset(k)}
                style={{
                  background: budgetK === k ? `${cyan}20` : "transparent",
                  border: `1px solid ${budgetK === k ? cyan : border}`,
                  color: budgetK === k ? cyan : textMuted,
                  borderRadius: 5,
                  padding: "2px 6px",
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ${k}K
              </button>
            ))}
          </div>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: textMuted }}>
            <span>Sh</span>
            <input
              type="number"
              min={0}
              step={10}
              value={shares}
              onChange={(e) => setShares(Math.max(0, Number(e.target.value) || 0))}
              style={{
                width: 60,
                padding: "2px 6px",
                borderRadius: 5,
                border: `1px solid ${border}`,
                background: A.bg || "#090e1a",
                color: text,
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 700,
              }}
            />
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: textMuted }}>
            <span>Entry</span>
            <input
              type="number"
              step="0.01"
              value={customEntry}
              placeholder={spot ? spot.toFixed(2) : ""}
              onChange={(e) => setCustomEntry(e.target.value)}
              style={{
                width: 72,
                padding: "2px 6px",
                borderRadius: 5,
                border: `1px solid ${border}`,
                background: A.bg || "#090e1a",
                color: text,
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 700,
              }}
            />
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: green }}>
            <span>Put×</span>
            <select
              value={putQty}
              onChange={(e) => setPutQty(Number(e.target.value))}
              style={{
                padding: "2px 5px",
                borderRadius: 5,
                border: `1px solid ${green}55`,
                background: A.bg || "#090e1a",
                color: green,
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {[...new Set([0, 1, 2, 3, 4, 5, 6, putQty])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: orange }}>
            <span>Call×</span>
            <select
              value={callQty}
              onChange={(e) => setCallQty(Number(e.target.value))}
              style={{
                padding: "2px 5px",
                borderRadius: 5,
                border: `1px solid ${orange}55`,
                background: A.bg || "#090e1a",
                color: orange,
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {[...new Set([0, 1, 2, 3, 4, 5, 6, callQty])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>

          {/* Independent Protection Wing Toggles (Put Wing only, Call Wing only, Both, or Neither) */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setUsePutWing((v) => !v)}
              disabled={putQty === 0 || !putWingOptions.wings.length}
              title="Buy a protective Long Put below your Short Put to cap downside put risk & slash collateral (independent of Call Wing)"
              style={{
                background: usePutWing ? "rgba(45,212,191,0.18)" : "transparent",
                border: `1px solid ${usePutWing ? "#2dd4bf" : border}`,
                color: usePutWing ? "#2dd4bf" : textDim,
                borderRadius: 5,
                padding: "2.5px 7px",
                fontFamily: MONO,
                fontSize: 10,
                fontWeight: usePutWing ? 800 : 600,
                cursor: putQty === 0 || !putWingOptions.wings.length ? "not-allowed" : "pointer",
                opacity: putQty === 0 || !putWingOptions.wings.length ? 0.45 : 1,
              }}
            >
              {usePutWing ? "✓ 🛡️ Put Wing" : "🛡️ Put Wing"}
            </button>
            {usePutWing && putWingOptions.wings.length > 0 && (
              <select
                aria-label="Long put wing strike"
                value={activePutWing?.strike ?? ""}
                onChange={(e) => setSelectedPutWingStrike(Number(e.target.value))}
                style={{
                  padding: "2px 6px",
                  borderRadius: 5,
                  border: "1px solid #2dd4bf88",
                  background: A.bg || "#090e1a",
                  color: "#2dd4bf",
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                {putWingOptions.wings.map((w) => (
                  <option key={w.strike} value={w.strike}>
                    +${w.strike}P (-${w.mid.toFixed(2)} · {w.delta.toFixed(2)}Δ)
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setUseCallWing((v) => !v)}
              disabled={callQty === 0 || !callWingOptions.wings.length}
              title="Buy a protective Long Call above your Short Call to re-uncap explosive upside (independent of Put Wing)"
              style={{
                background: useCallWing ? `${cyan}20` : "transparent",
                border: `1px solid ${useCallWing ? cyan : border}`,
                color: useCallWing ? cyan : textDim,
                borderRadius: 5,
                padding: "2.5px 7px",
                fontFamily: MONO,
                fontSize: 10,
                fontWeight: useCallWing ? 800 : 600,
                cursor: callQty === 0 || !callWingOptions.wings.length ? "not-allowed" : "pointer",
                opacity: callQty === 0 || !callWingOptions.wings.length ? 0.45 : 1,
              }}
            >
              {useCallWing ? "✓ 🚀 Call Wing" : "🚀 Call Wing"}
            </button>
            {useCallWing && callWingOptions.wings.length > 0 && (
              <select
                aria-label="Long call wing strike"
                value={activeCallWing?.strike ?? ""}
                onChange={(e) => setSelectedCallWingStrike(Number(e.target.value))}
                style={{
                  padding: "2px 6px",
                  borderRadius: 5,
                  border: `1px solid ${cyan}88`,
                  background: A.bg || "#090e1a",
                  color: cyan,
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                {callWingOptions.wings.map((w) => (
                  <option key={w.strike} value={w.strike}>
                    +${w.strike}C (-${w.mid.toFixed(2)} · +{w.delta.toFixed(2)}Δ)
                  </option>
                ))}
              </select>
            )}
          </div>
          {sizingNote && (
            <div
              style={{
                width: "100%",
                padding: "4px 8px",
                borderRadius: 6,
                background: !sizingNote.eligible
                  ? "rgba(248,113,113,0.12)"
                  : sizingNote.tight
                    ? "rgba(251,191,36,0.12)"
                    : "rgba(74,222,128,0.10)",
                border: `1px solid ${
                  !sizingNote.eligible
                    ? "rgba(248,113,113,0.45)"
                    : sizingNote.tight
                      ? "rgba(251,191,36,0.45)"
                      : "rgba(74,222,128,0.38)"
                }`,
                color: !sizingNote.eligible ? red : sizingNote.tight ? gold : green,
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              {!sizingNote.eligible ? "⚠ " : sizingNote.tight ? "⚠ " : "✓ "}
              {sizingNote.text}
            </div>
          )}
        </div>
      </div>

      {/* 3. Hero Technical Candlestick + Expected Move Cone + Interactive Profit Zone */}
      {barsLoading && !bars.length ? (
        <div
          style={{
            height: 360,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 12,
            border: `1px dashed ${border}`,
            fontFamily: MONO,
            fontSize: 12,
            color: textMuted,
          }}
        >
          Loading 110-day OHLC technical map for {ticker}…
        </div>
      ) : (
        <StrangleTechnicalChartSVG
          ticker={ticker}
          techZones={techZones}
          putStrike={putQty > 0 ? activePut?.strike ?? null : null}
          callStrike={callQty > 0 ? activeCall?.strike ?? null : null}
          putWingStrike={campaign?.putWingStrike ?? null}
          callWingStrike={campaign?.callWingStrike ?? null}
          entryPx={activePosition ? activePosition.entryPx : null}
          stopPx={activePosition ? activePosition.stopPx : campaign?.eject2k?.uncappedStopPx ?? null}
          stopShares={activePosition ? activePosition.stopShares : (campaign?.uncappedShares || null)}
          ejectPx={campaign?.eject2k?.ejectPx ?? activePosition?.defensePx ?? null}
          hoverStrike={hoverInfo.strike}
          hoverSide={hoverInfo.side}
          expectedMove={ladders.expectedMove}
          dte={activeChain?.dte ?? 28}
          expDate={activeChain?.date}
          netBasis={campaign?.netBasis ?? null}
          assignedAvgBasis={putQty > 0 ? campaign?.assignedAvgBasis ?? null : null}
          probProfitZonePct={campaign?.probProfitZonePct ?? 60}
          A={A}
        />
      )}

      {chainError && (
        <div
          style={{
            padding: "12px 14px",
            borderRadius: 8,
            border: `1px solid ${red}55`,
            background: `${red}14`,
            color: red,
            fontFamily: MONO,
            fontSize: 11.5,
          }}
        >
          {chainError}
        </div>
      )}

      {/* 3B. Calm 1-Row Strike & Profit Equalizer Visualizer */}
      <CalmOptionsSurface
        ticker={ticker}
        spot={spot}
        changePct={liveChgPct ?? (bundle?.ticker === ticker ? bundle.changePct : (stock?.chg_1d ?? null))}
        expirations={annotatedExps}
        activeChain={activeChain}
        sma50={techZones?.sma50 ?? null}
        ejectPx={campaign?.eject2k?.ejectPx ?? activePosition?.defensePx ?? null}
        eject2k={campaign?.eject2k ?? null}
        selectedExpUnix={activeExpUnix}
        onSelectExp={(unix) => {
          setSelectedExpUnix(unix);
          setPendingExpDate(null);
          setSelectedPutStrike(null);
          setSelectedCallStrike(null);
          setSelectedPutWingStrike(null);
          setSelectedCallWingStrike(null);
        }}
        shares={shares}
        entryPx={effEntryPx}
        putQty={putQty}
        callQty={callQty}
        activePut={putQty > 0 ? activePut : null}
        activePutWing={putQty > 0 ? activePutWing : null}
        activeCall={callQty > 0 ? activeCall : null}
        activeCallWing={callQty > 0 ? activeCallWing : null}
        campaign={campaign}
        onPickPutStrike={(k) => {
          setSelectedPutStrike(k);
          if (putQty === 0) setPutQty(1);
        }}
        onPickPutWingStrike={(k) => {
          setSelectedPutWingStrike(k);
          setUsePutWing(true);
          if (putQty === 0) setPutQty(1);
        }}
        onPickCallStrike={(k) => {
          setSelectedCallStrike(k);
          if (callQty === 0) setCallQty(1);
        }}
        onHoverStrike={setHoverInfo}
        loading={chainLoading}
        A={A}
      />

      {/* 4. Interactive Strike Ladders (Left) + Campaign Payoff Studio (Right) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(460px, 1fr))",
          gap: 12,
          alignItems: "start",
        }}
      >
        {/* Left Column: Side-by-Side Interactive Put & Call Strike Ladders */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 10,
          }}
        >
          {[
            {
              side: "put",
              title: "🟢 Short Put Strikes (Support)",
              accent: green,
              rows: ladders.puts.slice(0, 10),
              activeStrike: activePut?.strike,
              onSelect: (k) => setSelectedPutStrike(k),
            },
            {
              side: "call",
              title: "🟠 Short Call Strikes (Resistance)",
              accent: orange,
              rows: ladders.calls.slice(0, 10),
              activeStrike: activeCall?.strike,
              onSelect: (k) => setSelectedCallStrike(k),
            },
          ].map((col) => (
            <div
              key={col.side}
              style={{
                background: bgCard,
                border: `1px solid ${border}`,
                borderRadius: 10,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  padding: "8px 10px",
                  borderBottom: `1px solid ${border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontWeight: 800,
                  color: col.accent,
                }}
              >
                <span>{col.title}</span>
                <span style={{ fontSize: 9.5, color: textMuted }}>Click to snap</span>
              </div>
              {chainLoading && !col.rows.length ? (
                <div style={{ padding: 18, textAlign: "center", fontFamily: MONO, fontSize: 11, color: textMuted }}>
                  Fetching live chain…
                </div>
              ) : col.rows.length === 0 ? (
                <div style={{ padding: 18, textAlign: "center", fontFamily: MONO, fontSize: 11, color: textMuted }}>
                  No OTM {col.side}s in 0.06–0.42Δ band
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {col.rows.map((r) => {
                    const isSel = col.activeStrike === r.strike;
                    const tagCol = TAG_TONES[r.techTone] || textMuted;
                    return (
                      <button
                        key={r.strike}
                        type="button"
                        onClick={() => col.onSelect(r.strike)}
                        onMouseEnter={() => setHoverInfo({ strike: r.strike, side: col.side })}
                        onMouseLeave={() => setHoverInfo({ strike: null, side: null })}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "56px 46px 1fr auto",
                          alignItems: "center",
                          gap: 6,
                          padding: "7px 9px",
                          border: "none",
                          borderBottom: `1px solid ${border}`,
                          background: isSel ? `${col.accent}18` : "transparent",
                          boxShadow: isSel ? `inset 3px 0 0 ${col.accent}` : "none",
                          cursor: "pointer",
                          textAlign: "left",
                          fontFamily: MONO,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 800, color: isSel ? col.accent : text }}>
                            ${r.strike}{col.side === "put" ? "P" : "C"}
                          </div>
                          <div style={{ fontSize: 9, color: textMuted }}>
                            {col.side === "put" ? `-${r.otmPct}%` : `+${r.otmPct}%`}
                          </div>
                        </div>

                        <div style={{ fontSize: 10.5, fontWeight: 700, color: "#c4b5fd" }}>
                          {r.delta.toFixed(2)}Δ
                        </div>

                        <div>
                          <div style={{ fontSize: 11, fontWeight: 800, color: gold }}>
                            ${r.mid.toFixed(2)}{" "}
                            <span style={{ fontSize: 9.5, color: textMuted, fontWeight: 500 }}>
                              ({r.annYieldPct.toFixed(0)}%)
                            </span>
                          </div>
                          <div style={{ fontSize: 9, color: textMuted }}>
                            OI {r.oi >= 1000 ? `${(r.oi / 1000).toFixed(1)}k` : r.oi}
                            {r.spreadPct != null ? ` · ${r.spreadPct.toFixed(0)}% spr` : ""}
                          </div>
                        </div>

                        {r.techTag && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              color: tagCol,
                              background: `${tagCol}18`,
                              border: `1px solid ${tagCol}48`,
                              borderRadius: 4,
                              padding: "1px 5px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {r.techTag}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Right Column: Hero KPIs, 3 Scenarios, Payoff Curve, Order Plan & Guardrails */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {campaign ? (
            <>
              {/* 4 Hero KPI Tiles */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                {[
                  {
                    label: "Net Credit",
                    value: fmtUsd(campaign.totalCredit, true),
                    sub: `$${campaign.creditPerShare.toFixed(2)}/sh · Basis ${fmtPx(campaign.netBasis)}`,
                    col: green,
                  },
                  {
                    label: "Ann. Yield",
                    value: `${campaign.annYieldStockPct.toFixed(1)}%`,
                    sub: `${campaign.annYieldMaxCapPct.toFixed(1)}% on max cap`,
                    col: cyan,
                  },
                  {
                    label: "Profit Zone",
                    value: `${campaign.probProfitZonePct}%`,
                    sub: `${campaign.putStrike ? `$${campaign.putStrike}` : "—"} to ${campaign.callStrike ? `$${campaign.callStrike}` : "—"}`,
                    col: gold,
                  },
                  {
                    label: "Max Capital",
                    value: `$${(campaign.totalMaxCapital / 1000).toFixed(1)}K`,
                    sub: `${campaign.uncappedShares} sh uncapped · ${campaign.withinCap ? "≤$100K ✓" : ">$100K ⚠"}`,
                    col: campaign.withinCap ? text : red,
                  },
                ].map((k) => (
                  <div
                    key={k.label}
                    style={{
                      background: bgCard,
                      border: `1px solid ${border}`,
                      borderRadius: 10,
                      padding: "9px 10px",
                      fontFamily: MONO,
                    }}
                  >
                    <div style={{ fontSize: 9.5, color: textMuted, textTransform: "uppercase", fontWeight: 700 }}>
                      {k.label}
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 900, color: k.col, marginTop: 2 }}>{k.value}</div>
                    <div style={{ fontSize: 9.5, color: textDim, marginTop: 2, lineHeight: 1.3 }}>{k.sub}</div>
                  </div>
                ))}
              </div>

              {/* 3 Scenario Outcome Cards */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                <div
                  style={{
                    background: "rgba(74,222,128,0.06)",
                    border: "1px solid rgba(74,222,128,0.35)",
                    borderRadius: 10,
                    padding: "9px 10px",
                    fontFamily: MONO,
                  }}
                >
                  <div style={{ fontSize: 9.5, fontWeight: 800, color: green }}>🟢 SIDEWAYS SWEET SPOT</div>
                  <div style={{ fontSize: 14, fontWeight: 900, color: text, marginTop: 3 }}>
                    {fmtUsd(campaign.sidewaysCredit, true)}
                  </div>
                  <div style={{ fontSize: 9.5, color: textDim, marginTop: 3, lineHeight: 1.35 }}>
                    Both expire worthless. Keep all <strong>{campaign.shares} sh</strong> @{" "}
                    <strong>{fmtPx(campaign.netBasis)}</strong> net basis.
                  </div>
                </div>

                <div
                  style={{
                    background: "rgba(56,189,248,0.06)",
                    border: "1px solid rgba(56,189,248,0.35)",
                    borderRadius: 10,
                    padding: "9px 10px",
                    fontFamily: MONO,
                  }}
                >
                  <div style={{ fontSize: 9.5, fontWeight: 800, color: cyan }}>🚀 UPSIDE RIP (&gt; ${campaign.callStrike || "—"})</div>
                  <div style={{ fontSize: 14, fontWeight: 900, color: text, marginTop: 3 }}>
                    {fmtUsd(campaign.upsideLockedPnl, true)} locked
                  </div>
                  <div style={{ fontSize: 9.5, color: textDim, marginTop: 3, lineHeight: 1.35 }}>
                    {campaign.coveredShares} sh called away +{" "}
                    <strong style={{ color: green }}>{campaign.uncappedShares} sh uncapped</strong>
                    {campaign.hasCallWing ? ` + re-uncapped > $${campaign.callWingStrike}` : " riding above!"}
                  </div>
                </div>

                <div
                  style={{
                    background: "rgba(251,191,36,0.06)",
                    border: "1px solid rgba(251,191,36,0.35)",
                    borderRadius: 10,
                    padding: "9px 10px",
                    fontFamily: MONO,
                  }}
                >
                  <div style={{ fontSize: 9.5, fontWeight: 800, color: gold }}>
                    {campaign.hasPutWing ? "🛡️ DEFINED-RISK PUT SPREAD" : "🛡️ DIP / 50D EJECT"}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: text, marginTop: 3 }}>
                    {campaign.hasPutWing
                      ? `Put Cap -${fmtUsd(campaign.putCollateral)} (Saves $${(campaign.collateralFreed / 1000).toFixed(1)}K)`
                      : campaign.eject50d
                        ? `50d (${fmtPx(campaign.eject50d.level)}): ${fmtUsd(campaign.eject50d.netPnl, true)}`
                        : `Assign ${campaign.assignedShares} sh`}
                  </div>
                  <div style={{ fontSize: 9.5, color: textDim, marginTop: 3, lineHeight: 1.35 }}>
                    {campaign.eject50d && (
                      <>
                        50d net {fmtUsd(campaign.eject50d.netPnl, true)} (call{" "}
                        <strong style={{ color: green }}>{fmtUsd(campaign.eject50d.callPnl, true)}</strong>) ·{" "}
                      </>
                    )}
                    {campaign.hasPutWing
                      ? `No forced assignment; shares still defend 50d`
                      : <>Assign: <strong>{campaign.assignedShares} sh</strong> @ <strong>{fmtPx(campaign.assignedAvgBasis)}</strong></>}
                  </div>
                </div>
              </div>

              {/* Expiration Payoff Curve */}
              <div
                style={{
                  background: bgCard,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "10px 12px",
                }}
              >
                <PayoffCurveSVG
                  campaign={campaign}
                  ejectPx={campaign?.eject2k?.ejectPx ?? activePosition?.defensePx ?? null}
                  A={A}
                />
              </div>

              {/* Near-Eject Action Plan (Strict Fidelity Step-by-Step Unwind Checklist) */}
              {campaign.eject2k && (() => {
                const ej = campaign.eject2k;
                const alertPx = ej.ejectPx * 1.015;
                const expLbl = fmtExpShort(activeChain?.date);
                const stopSh = activePosition?.stopShares ?? campaign.uncappedShares;
                const stopPx = activePosition?.stopPx ?? ej.uncappedStopPx;
                const remSh = Math.max(0, campaign.shares - (stopSh || 0));
                return (
                  <div
                    style={{
                      background: "rgba(248,113,113,0.06)",
                      border: "1px solid rgba(248,113,113,0.40)",
                      borderRadius: 10,
                      padding: "10px 12px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                      fontFamily: MONO,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                      <span style={{ fontSize: 10.5, fontWeight: 900, color: red }}>
                        🚨 NEAR-EJECT UNWIND PLAYBOOK (CAPS LOSS AT −$2,000 MAX)
                      </span>
                      <span style={{ fontSize: 10, fontWeight: 800, color: gold }}>
                        Warning Alert {fmtPx(alertPx)} (+1.5%) → Full Eject {fmtPx(ej.ejectPx)} ({ej.distPct.toFixed(1)}%)
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8, fontSize: 10, lineHeight: 1.45, color: textDim }}>
                      {/* Phase 1: Nearing Eject */}
                      <div style={{ background: "rgba(251,191,36,0.07)", border: "1px solid rgba(251,191,36,0.32)", borderRadius: 7, padding: "7px 9px" }}>
                        <div style={{ color: gold, fontWeight: 800, marginBottom: 3 }}>
                          🟡 PHASE 1: NEARING EJECT ({fmtPx(alertPx)})
                        </div>
                        <div>1. Fidelity price alert fires ~1.5% above eject.</div>
                        {stopSh > 0 && (
                          <div>
                            2. Confirm auto hard stop on{" "}
                            <strong style={{ color: text }}>{stopSh} uncapped sh</strong> @{" "}
                            <strong style={{ color: gold }}>{fmtPx(stopPx)}</strong>.
                          </div>
                        )}
                        <div>
                          {stopSh > 0 ? "3." : "2."} <strong style={{ color: text }}>Cancel working 50% GTC orders</strong> so Fidelity won&apos;t reject closing tickets.
                        </div>
                        <div>
                          {stopSh > 0 ? "4." : "3."} Stage mid-price limit tickets — never market-order multi-leg options.
                        </div>
                      </div>

                      {/* Phase 2: At Eject (Strict Fidelity Order) */}
                      <div style={{ background: "rgba(248,113,113,0.08)", border: "1px solid rgba(248,113,113,0.35)", borderRadius: 7, padding: "7px 9px" }}>
                        <div style={{ color: red, fontWeight: 800, marginBottom: 3 }}>
                          🔴 PHASE 2: AT {fmtPx(ej.ejectPx)} (EXACT FIDELITY ORDER)
                        </div>
                        {callQty > 0 && activeCall && (
                          <div>
                            <strong style={{ color: green }}>① BTC {callQty}× {expLbl} ${activeCall.strike}C FIRST</strong> — unlocks covered shares &amp; banks {fmtUsd(ej.callPnl, true)} cushion.
                          </div>
                        )}
                        <div>
                          <strong style={{ color: text }}>② Sell remaining {remSh > 0 ? remSh : campaign.shares} sh {ticker}</strong> — stops equity bleed immediately.
                        </div>
                        {putQty > 0 && activePut && (
                          <div>
                            <strong style={{ color: "#2dd4bf" }}>
                              ③ Close Put Spread as ONE vertical
                            </strong>{" "}
                            ({activePutWing ? `BTC $${activePut.strike}P / STC $${activePutWing.strike}P` : `BTC $${activePut.strike}P`}) — never sell long wing first!
                          </div>
                        )}
                        <div style={{ color: textMuted, marginTop: 2 }}>
                          ④ Verify 0 open legs → start 10-day post-loss cooldown.
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Order Ticket & AGENTS.md 6-Point Guardrail Strip */}
              <div
                style={{
                  background: bgCard,
                  border: `1px solid ${border}`,
                  borderRadius: 10,
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 800, color: textMuted, textTransform: "uppercase" }}>
                    Order Plan &amp; 50% GTC Profit Targets
                  </span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      onClick={saveCurrentAsActive}
                      style={{
                        background: savedNotice ? `${green}22` : "rgba(74,222,128,0.12)",
                        border: `1px solid ${green}66`,
                        color: green,
                        borderRadius: 5,
                        padding: "2px 8px",
                        fontFamily: MONO,
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {savedNotice
                        ? "✓ Saved to Active"
                        : activePosition
                          ? "↻ Update Active Position"
                          : "+ Save as Active Position"}
                    </button>
                    <button
                      type="button"
                      onClick={copyPlan}
                      style={{
                        background: copiedPlan ? `${green}22` : `${cyan}18`,
                        border: `1px solid ${copiedPlan ? green : `${cyan}66`}`,
                        color: copiedPlan ? green : cyan,
                        borderRadius: 5,
                        padding: "2px 8px",
                        fontFamily: MONO,
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {copiedPlan ? "✓ Copied Plan" : "Copy Order Plan"}
                    </button>
                  </div>
                </div>
                <div
                  style={{
                    fontFamily: MONO,
                    fontSize: 10.5,
                    color: text,
                    background: A.bg || "#090e1a",
                    border: `1px solid ${border}`,
                    borderRadius: 6,
                    padding: "7px 9px",
                    lineHeight: 1.45,
                  }}
                >
                  {orderPlanText}
                </div>

                {/* Guardrail Chips */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {[
                    ...campaign.checks,
                    {
                      id: "corr",
                      label: peerGuard.isCorrelated
                        ? `Correlated w/ ${peerGuard.sameLayerConflicts.map((c) => c.ticker).join(", ")} (${peerGuard.layerName})`
                        : peerGuard.sameThemeConflicts.length > 0
                          ? `Same Theme as ${peerGuard.sameThemeConflicts.map((c) => c.ticker).join(", ")} (${peerGuard.themeName})`
                          : "Uncorrelated Layer ✓",
                      status: peerGuard.isCorrelated
                        ? "fail"
                        : peerGuard.sameThemeConflicts.length > 0
                          ? "warn"
                          : "pass",
                    },
                    {
                      id: "peerEr",
                      label: peerGuard.hasPeerErRisk
                        ? `Peer ER: ${peerGuard.peerErBeforeExpiry[0].ticker} in ${peerGuard.peerErBeforeExpiry[0].erDays}d`
                        : peerGuard.nextPeerEr
                          ? `Peers ER-Safe (next: ${peerGuard.nextPeerEr.ticker} ${peerGuard.nextPeerEr.erDays}d)`
                          : "Peers ER-Safe",
                      status: peerGuard.hasPeerErRisk ? "fail" : "pass",
                    },
                  ].map((chk) => {
                    const col = chk.status === "pass" ? green : chk.status === "fail" ? red : gold;
                    const icon = chk.status === "pass" ? "✓" : chk.status === "fail" ? "✕" : "⚠";
                    return (
                      <span
                        key={chk.id}
                        style={{
                          fontFamily: MONO,
                          fontSize: 9.5,
                          fontWeight: 700,
                          color: col,
                          background: `${col}16`,
                          border: `1px solid ${col}48`,
                          borderRadius: 5,
                          padding: "2px 7px",
                        }}
                      >
                        {icon} {chk.label}
                      </span>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div
              style={{
                padding: 28,
                textAlign: "center",
                borderRadius: 10,
                border: `1px dashed ${border}`,
                fontFamily: MONO,
                fontSize: 12,
                color: textMuted,
              }}
            >
              {chainLoading ? `Loading live ${ticker} option chain…` : `Select a ticker to build a Covered Strangle campaign.`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default CoveredStranglePanel;
