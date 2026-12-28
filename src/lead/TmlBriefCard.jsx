import { useMemo, useState } from "react";
import {
  Card,
  CopyTickersBtn,
  EarningsBadge,
  LayerLink,
  MONO,
  TierMark,
  isOperatingEquity,
  pinReason,
  useRvolProfiles,
  useScanQuotes,
} from "./core.jsx";
import {
  buildEarningsGuardrails,
  buildTrueMarketLeadersPulse,
  formatEarningsTag,
} from "./playbookLeadersMath.js";

const TML_ACCENT = "#fbbf24";
const TML_EXPANDED_KEY = "tp-tml-brief-expanded";

function readInitialCollapsed() {
  try {
    return localStorage.getItem(TML_EXPANDED_KEY) !== "1";
  } catch {
    return true;
  }
}

function verdictMeta(verdict, A) {
  if (verdict === "BROAD LEADER STRENGTH") {
    return {
      color: A.green,
      bg: `${A.green}1f`,
      border: `${A.green}66`,
    };
  }
  if (verdict === "MIXED / SELECTIVE") {
    return {
      color: TML_ACCENT,
      bg: `${TML_ACCENT}1f`,
      border: `${TML_ACCENT}66`,
    };
  }
  return {
    color: A.red,
    bg: `${A.red}1f`,
    border: `${A.red}66`,
  };
}

function pctTone(pct, A) {
  if (pct == null || !Number.isFinite(pct)) return A.textMuted;
  if (pct >= 65) return A.green;
  if (pct >= 45) return TML_ACCENT;
  return A.red;
}

function crTone(cr, A) {
  if (cr == null || !Number.isFinite(cr)) return A.textMuted;
  if (cr >= 75) return A.green;
  if (cr >= 65) return A.cyan || "#38bdf8";
  if (cr >= 40) return A.textDim;
  return A.red;
}

function fmtSignedPct(v, d = 1) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
}

function FlagPill({ label, color, title }) {
  return (
    <span
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "0.5px 4.5px",
        borderRadius: 3,
        fontSize: 9,
        fontWeight: 800,
        fontFamily: MONO,
        color,
        background: `${color}1d`,
        border: `1px solid ${color}55`,
        whiteSpace: "nowrap",
        lineHeight: "13px",
      }}
    >
      {label}
    </span>
  );
}

export default function TmlBriefCard({
  A,
  stockMap = {},
  layers = [],
  tickerLayer = {},
  profiles = null,
  indexQuotes = null,
  liveQuotes: liveQuotesProp = null,
  chartTicker = null,
  onTicker,
  onLayer,
  onOpenScannerTml,
  leftColumn = null,
  leftExpanded = null,
}) {
  const [bucket, setBucket] = useState("nonHealth"); // "nonHealth" | "health"
  const [collapsed, setCollapsed] = useState(readInitialCollapsed);
  const fetchedProfiles = useRvolProfiles();
  const effProfiles = profiles || fetchedProfiles;

  const setExpanded = (expanded) => {
    setCollapsed(!expanded);
    try {
      localStorage.setItem(TML_EXPANDED_KEY, expanded ? "1" : "0");
    } catch {
      /* ignore storage errors */
    }
  };

  // Lightweight pre-pass of Institutional TML candidates ($10B+ MCap, $100M+ ADV, RS 90+) for live quotes
  const candidateTickers = useMemo(() => {
    const out = ["SPY"];
    const seen = new Set(out);
    for (const [k, s] of Object.entries(stockMap || {})) {
      if (!s || !isOperatingEquity(s) || pinReason(s)) continue;
      const t = s.ticker || k;
      if (!t || seen.has(t)) continue;
      const mcap = typeof s.market_cap_raw === "number" ? s.market_cap_raw : 0;
      const adv = typeof s.avg_dollar_vol_raw === "number" ? s.avg_dollar_vol_raw : 0;
      const rs = typeof s.rs_rank === "number" ? s.rs_rank : 0;
      const off = s.off_52w_high ?? s.pct_from_high ?? -99;
      const s50 = s.sma50_pct ?? (s.above_50ma ? 1 : -99);
      if (mcap >= 10e9 && adv >= 100e6 && rs >= 90 && s50 >= -2 && off >= -18) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }, [stockMap]);

  const hasExternalQuotes = Boolean(
    liveQuotesProp && (liveQuotesProp instanceof Map ? liveQuotesProp.size > 0 : Object.keys(liveQuotesProp).length > 0)
  );
  const { quotes: scannedQuotes, at } = useScanQuotes(
    candidateTickers,
    !hasExternalQuotes && candidateTickers.length > 1
  );

  const liveQuotes = useMemo(
    () => (hasExternalQuotes ? liveQuotesProp : scannedQuotes),
    [hasExternalQuotes, liveQuotesProp, scannedQuotes]
  );

  const spyChg = useMemo(() => {
    const idxSpy = indexQuotes instanceof Map ? indexQuotes.get("SPY") : indexQuotes?.SPY;
    const scanSpy = liveQuotes instanceof Map ? liveQuotes.get("SPY") : liveQuotes?.SPY;
    const q = idxSpy || scanSpy || null;
    if (typeof q?.change === "number" && Number.isFinite(q.change)) return q.change;
    const px = q?.rthPrice ?? q?.price ?? null;
    const prev = q?.previousClose ?? null;
    if (typeof px === "number" && typeof prev === "number" && prev > 0) {
      return +((px / prev - 1) * 100).toFixed(2);
    }
    const s = stockMap?.SPY;
    if (typeof s?.chg_live === "number" && Number.isFinite(s.chg_live)) return s.chg_live;
    if (typeof s?.change_pct === "number" && Number.isFinite(s.change_pct)) return s.change_pct;
    return null;
  }, [indexQuotes, liveQuotes, stockMap]);

  const earningsGuardrails = useMemo(
    () => buildEarningsGuardrails({ stockMap, tickerLayer }),
    [stockMap, tickerLayer]
  );

  const tmlPulse = useMemo(
    () =>
      buildTrueMarketLeadersPulse({
        stockMap,
        liveQuotes,
        tickerLayer,
        layers: layers || [],
        profiles: effProfiles,
        spyChg,
        earningsGuardrails,
      }),
    [stockMap, liveQuotes, tickerLayer, layers, effProfiles, spyChg, earningsGuardrails]
  );

  const nonHealthRows = useMemo(
    () => (tmlPulse?.nonHealth || []).slice(0, 12),
    [tmlPulse?.nonHealth]
  );
  const healthRows = useMemo(
    () => (tmlPulse?.health || []).slice(0, 6),
    [tmlPulse?.health]
  );
  const activeRows = bucket === "health" ? healthRows : nonHealthRows;
  const copyTickers = useMemo(() => activeRows.map((r) => r.ticker), [activeRows]);

  const hasStocks = Boolean(stockMap && Object.keys(stockMap).length > 0);
  if (!hasStocks && !leftColumn) return null;

  const br = tmlPulse?.breadth || {
    total: 0,
    green: 0,
    pctGreen: 0,
    cr65Count: 0,
    pctCr65: 0,
    medianChg: null,
    medianVsSpy: null,
    verdict: "LEADER DISTRIBUTION",
  };
  const nhBr = tmlPulse?.nonHealthBreadth || {
    total: 0,
    green: 0,
    pctGreen: 0,
  };
  const vStyle = verdictMeta(br.verdict, A);
  const chgColor = (v) => (v == null || !Number.isFinite(v) ? A.textMuted : v > 0 ? A.green : v < 0 ? A.red : A.textDim);

  const handleOpenScannerTml = (e) => {
    e.stopPropagation();
    if (typeof onOpenScannerTml === "function") {
      onOpenScannerTml();
      return;
    }
    try {
      localStorage.setItem("tp-scan-tab", "tml");
      localStorage.setItem("themepulse-view", "scanner");
    } catch {
      /* ignore storage errors */
    }
    try {
      window.dispatchEvent(new CustomEvent("tp-open-scanner", { detail: { tab: "tml" } }));
    } catch {
      /* ignore */
    }
    try {
      const buttons = [...document.querySelectorAll("button")];
      const scannerBtn = buttons.find((b) => b.textContent?.trim() === "SCANNER");
      if (scannerBtn) {
        scannerBtn.click();
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.set("view", "scanner");
      window.location.assign(url.pathname + url.search + url.hash);
    } catch {
      /* ignore */
    }
  };

  const tmlBodyContent = (
    <>
      {/* Live TML Breadth Stats + Progress Bar */}
      <div
        style={{
          padding: "7px 9px",
          borderRadius: 7,
          background: A.bgHover || "rgba(148,163,184,0.06)",
          border: `1px solid ${A.border}`,
          marginBottom: 9,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "4px 12px",
            fontFamily: MONO,
            fontSize: 10.5,
            fontVariantNumeric: "tabular-nums",
            color: A.textDim,
            marginBottom: 6,
          }}
        >
          <span>
            Green:{" "}
            <strong style={{ color: pctTone(br.pctGreen, A) }}>
              {br.green}/{br.total} ({br.pctGreen}%)
            </strong>
          </span>
          <span>
            CR ≥ 65%:{" "}
            <strong style={{ color: br.pctCr65 >= 50 ? A.green : br.pctCr65 >= 35 ? TML_ACCENT : A.red }}>
              {br.pctCr65}%
            </strong>
          </span>
          <span>
            Med vsSPY:{" "}
            <strong style={{ color: chgColor(br.medianVsSpy) }}>
              {fmtSignedPct(br.medianVsSpy, 1)}
            </strong>
          </span>
          <span>
            Non-Health:{" "}
            <strong style={{ color: pctTone(nhBr.pctGreen, A) }}>
              {nhBr.green}/{nhBr.total} ({nhBr.pctGreen}%)
            </strong>
          </span>
        </div>

        {/* Visual TML Breadth Progress Bar with 45% / 65% verdict thresholds */}
        <div
          title={`TML Breadth: ${br.pctGreen}% green (${br.green}/${br.total}) · 45% = Mixed/Selective · 65% = Broad Leader Strength`}
          style={{
            position: "relative",
            height: 6,
            borderRadius: 4,
            background: A.bg,
            border: `1px solid ${A.border}`,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              height: "100%",
              width: `${Math.max(0, Math.min(100, br.pctGreen))}%`,
              background: br.total > 0 ? vStyle.color : A.textMuted,
              borderRadius: 3,
              transition: "width 220ms ease",
            }}
          />
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              left: "45%",
              top: 0,
              bottom: 0,
              width: 1,
              background: "rgba(148,163,184,0.45)",
            }}
          />
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              left: "65%",
              top: 0,
              bottom: 0,
              width: 1,
              background: "rgba(148,163,184,0.65)",
            }}
          />
        </div>
      </div>

          {/* Compact Bucket Toggle */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              {[
                {
                  id: "nonHealth",
                  label: `Non-Health (${nonHealthRows.length})`,
                  accent: TML_ACCENT,
                  tip: "Top institutional Non-Health True Market Leaders (up to 12)",
                },
                {
                  id: "health",
                  label: `Health/Biotech (${healthRows.length})`,
                  accent: A.cyan || "#38bdf8",
                  tip: "Top institutional Healthcare & Biotech True Market Leaders (up to 6)",
                },
              ].map((tab) => {
                const active = bucket === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setBucket(tab.id)}
                    title={tab.tip}
                    style={{
                      background: active ? `${tab.accent}1f` : "transparent",
                      border: `1px solid ${active ? tab.accent : A.border}`,
                      color: active ? tab.accent : A.textDim,
                      borderRadius: 6,
                      padding: "2.5px 9px",
                      fontSize: 10.5,
                      fontWeight: active ? 700 : 600,
                      fontFamily: MONO,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <span
              style={{
                fontSize: 10,
                fontFamily: MONO,
                color: A.textMuted,
              }}
            >
              $10B+ MCap · $100M+ ADV · RS 90+ · &gt;50d · ≤15% off 52wH
            </span>
          </div>

          {/* Dense 2-Column Pill-Table Grid */}
          {activeRows.length === 0 ? (
            <div
              style={{
                fontSize: 11.5,
                color: A.textMuted,
                padding: "8px 4px",
              }}
            >
              No institutional {bucket === "health" ? "Health/Biotech" : "Non-Health"} TMLs currently qualify.
            </div>
          ) : (
            <div
              data-nav-scope="tml-brief"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(305px, 1fr))",
                gap: 6,
              }}
            >
              {activeRows.map((r) => {
                const isCharted = chartTicker === r.ticker;
                const erTag = r.erTag || formatEarningsTag(r.ticker, r.layerKey, earningsGuardrails);
                const isOwnEr = Boolean(erTag && !erTag.includes("Peer ER"));
                const isRocRollover = r.roc2 != null && r.roc2 <= -15;
                const zvrVal = typeof r.zvr === "number" && Number.isFinite(r.zvr) ? r.zvr : null;
                const zvrColor =
                  zvrVal == null
                    ? A.textMuted
                    : zvrVal >= 2.0
                      ? TML_ACCENT
                      : zvrVal >= 1.3
                        ? A.green
                        : zvrVal >= 1.0
                          ? (A.cyan || "#38bdf8")
                          : A.textMuted;

                return (
                  <div
                    key={r.ticker}
                    data-nav={r.ticker}
                    onClick={() => onTicker?.(r.ticker)}
                    title={`${r.ticker}${r.company ? ` — ${r.company}` : ""} · RS ${r.rs ?? "—"} · $${r.mcapB ?? "—"}B MCap · $${r.advM ?? "—"}M ADV · Off 52wH: ${fmtSignedPct(r.off52, 1)}`}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                      padding: "6px 8px",
                      borderRadius: 7,
                      cursor: onTicker ? "pointer" : "default",
                      background: isCharted
                        ? `${TML_ACCENT}14`
                        : (A.bgRow || A.bg),
                      border: `1px solid ${isCharted ? TML_ACCENT : A.border}`,
                      boxShadow: isCharted ? `inset 2px 0 0 ${TML_ACCENT}` : "none",
                      minWidth: 0,
                    }}
                  >
                    {/* Top Row: Ticker + Chg% + vsSPY + CR% + RS */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          minWidth: 0,
                          overflow: "hidden",
                        }}
                      >
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 12,
                            fontWeight: 800,
                            color: isCharted ? TML_ACCENT : A.text,
                            letterSpacing: 0.2,
                          }}
                        >
                          {r.ticker}
                        </span>
                        <TierMark t={r.ticker} />
                        <EarningsBadge s={stockMap?.[r.ticker]} />
                      </div>

                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          fontFamily: MONO,
                          fontSize: 10.5,
                          fontVariantNumeric: "tabular-nums",
                          flexShrink: 0,
                        }}
                      >
                        <span
                          title="Intraday / Latest Change %"
                          style={{
                            fontWeight: 800,
                            color: chgColor(r.chg),
                            minWidth: 44,
                            textAlign: "right",
                          }}
                        >
                          {fmtSignedPct(r.chg, 1)}
                        </span>
                        <span
                          title="Intraday spread vs SPY"
                          style={{
                            color: chgColor(r.vsSpy),
                            fontWeight: 600,
                            minWidth: 52,
                            textAlign: "right",
                            fontSize: 10,
                          }}
                        >
                          <span style={{ color: A.textMuted, fontWeight: 500, fontSize: 9, marginRight: 2 }}>vs</span>
                          {fmtSignedPct(r.vsSpy, 1)}
                        </span>
                        <span
                          title="Intraday Closing Range (0–100%)"
                          style={{
                            color: crTone(r.cr, A),
                            fontWeight: r.cr != null && r.cr >= 65 ? 700 : 500,
                            minWidth: 44,
                            textAlign: "right",
                            fontSize: 10,
                          }}
                        >
                          <span style={{ color: A.textMuted, fontWeight: 500, fontSize: 9, marginRight: 2 }}>CR</span>
                          {r.cr != null ? `${r.cr}%` : "—"}
                        </span>
                        <span
                          title={zvrVal != null ? `Pace-adjusted ZVR: ${zvrVal.toFixed(2)}× vs 10d intraday profile · RS ${r.rs ?? "—"}` : `ZVR unavailable · RS ${r.rs ?? "—"}`}
                          style={{
                            padding: "0.5px 4.5px",
                            borderRadius: 4,
                            fontSize: 9.5,
                            fontWeight: zvrVal != null && zvrVal >= 1.3 ? 800 : 600,
                            color: zvrColor,
                            background: zvrVal != null && zvrVal >= 1.3 ? `${zvrColor}1c` : "transparent",
                            border: `1px solid ${zvrVal != null && zvrVal >= 1.3 ? `${zvrColor}55` : A.border}`,
                            minWidth: 46,
                            textAlign: "center",
                          }}
                        >
                          {zvrVal != null ? `ZVR ${zvrVal.toFixed(1)}×` : "ZVR —"}
                        </span>
                      </div>
                    </div>

                    {/* Bottom Row: Layer + Warning Flags */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 10.5,
                          color: A.textDim,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          minWidth: 0,
                        }}
                      >
                        <LayerLink r={r} A={A} onLayer={onLayer} />
                      </div>

                      {(erTag || isRocRollover) && (
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          {erTag && (
                            <FlagPill
                              label={erTag}
                              color={isOwnEr ? A.red : TML_ACCENT}
                              title={
                                isOwnEr
                                  ? `${r.ticker} reports earnings within 3 days`
                                  : `Major $10B+ layer peer reports earnings within 3 days (${erTag})`
                              }
                            />
                          )}
                          {isRocRollover && (
                            <FlagPill
                              label="⚠️ ROC²↘"
                              color={r.roc2 <= -25 ? A.red : TML_ACCENT}
                              title={`Layer ROC² rolling over (${Math.round(r.roc2)}) — watch for leader distribution`}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
    </>
  );

  // Unified 2-Column Mode: Left = Index Tape & Gate, Right = 👑 TML Pulse (single outer box)
  if (leftColumn != null) {
    return (
      <div
        style={{
          background: A.bgCard,
          border: `1px solid ${A.border}`,
          borderRadius: 10,
          marginBottom: 8,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
            alignItems: "stretch",
          }}
        >
          {/* Column 1: Index Tape & Market Gate */}
          <div
            style={{
              padding: "8px 11px",
              borderRight: `1px solid ${A.border}`,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 5,
            }}
          >
            {leftColumn}
          </div>

          {/* Column 2: 👑 TML Pulse */}
          <div
            id="sec-tml"
            style={{
              padding: "8px 11px",
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 5,
              scrollMarginTop: 96,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                <button
                  type="button"
                  onClick={() => setExpanded(collapsed)}
                  aria-expanded={!collapsed}
                  title={collapsed ? "Expand TML Live Pulse leaders" : "Collapse TML Live Pulse leaders"}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    background: "none",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: TML_ACCENT,
                    fontSize: 10.5,
                    fontWeight: 800,
                    letterSpacing: 0.3,
                    fontFamily: MONO,
                    whiteSpace: "nowrap",
                  }}
                >
                  <span style={{ color: A.textMuted, fontSize: 10 }}>{collapsed ? "▸" : "▾"}</span>
                  <span>👑 TML Pulse</span>
                </button>
                <span
                  title="Broad Leader Strength: ≥65% green & ≥50% CR ≥65% · Mixed/Selective: 45–64% green · Leader Distribution: <45% green"
                  style={{
                    display: "inline-block",
                    padding: "1px 5.5px",
                    borderRadius: 4,
                    fontSize: 9,
                    fontWeight: 800,
                    letterSpacing: 0.25,
                    fontFamily: MONO,
                    color: br.total > 0 ? vStyle.color : A.textMuted,
                    background: br.total > 0 ? vStyle.bg : "transparent",
                    border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
                    whiteSpace: "nowrap",
                  }}
                >
                  {br.total > 0 ? br.verdict : "NO TMLs"}
                </span>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                {!collapsed && (
                  <CopyTickersBtn
                    tickers={copyTickers}
                    A={A}
                    label={`Copy ${copyTickers.length}`}
                    title={`Copy ${copyTickers.length} ${bucket === "health" ? "Health/Biotech" : "Non-Health"} TML tickers in TradingView format`}
                  />
                )}
                <button
                  type="button"
                  onClick={handleOpenScannerTml}
                  title="Open the full True Market Leaders (👑 TML) Scanner tab"
                  style={{
                    background: `${TML_ACCENT}16`,
                    border: `1px solid ${TML_ACCENT}55`,
                    color: TML_ACCENT,
                    borderRadius: 4,
                    padding: "1.5px 6px",
                    fontSize: 9.5,
                    fontWeight: 700,
                    fontFamily: MONO,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  TML →
                </button>
              </div>
            </div>

            {hasStocks ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "3px 7px",
                  fontFamily: MONO,
                  fontSize: 10.5,
                  fontVariantNumeric: "tabular-nums",
                  color: A.textDim,
                }}
              >
                <span style={{ whiteSpace: "nowrap" }}>
                  Grn{" "}
                  <strong style={{ color: pctTone(br.pctGreen, A) }}>
                    {br.green}/{br.total} ({br.pctGreen}%)
                  </strong>
                </span>
                <span style={{ color: A.textMuted }}>·</span>
                <span style={{ whiteSpace: "nowrap" }}>
                  CR≥65%{" "}
                  <strong style={{ color: br.pctCr65 >= 50 ? A.green : br.pctCr65 >= 35 ? TML_ACCENT : A.red }}>
                    {br.pctCr65}%
                  </strong>
                </span>
                <span style={{ color: A.textMuted }}>·</span>
                <span style={{ whiteSpace: "nowrap" }}>
                  vsSPY{" "}
                  <strong style={{ color: chgColor(br.medianVsSpy) }}>
                    {fmtSignedPct(br.medianVsSpy, 1)}
                  </strong>
                </span>
                <span style={{ color: A.textMuted }}>·</span>
                <span style={{ whiteSpace: "nowrap" }}>
                  NH{" "}
                  <strong style={{ color: pctTone(nhBr.pctGreen, A) }}>
                    {nhBr.pctGreen}%
                  </strong>
                </span>
              </div>
            ) : (
              <div style={{ fontSize: 10, color: A.textMuted, fontFamily: MONO }}>Loading TML leaders…</div>
            )}
          </div>
        </div>

        {/* Full-Width Expandable Drawer when Index Tape is expanded */}
        {leftExpanded && (
          <div style={{ borderTop: `1px solid ${A.border}`, padding: "10px 12px" }}>
            {leftExpanded}
          </div>
        )}

        {/* Full-Width Expandable Drawer when TML Pulse is expanded */}
        {!collapsed && hasStocks && (
          <div style={{ borderTop: `1px solid ${A.border}`, padding: "10px 12px" }}>
            {tmlBodyContent}
          </div>
        )}
      </div>
    );
  }

  if (collapsed) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 12px",
          padding: "6px 12px",
          marginBottom: 8,
          borderRadius: 8,
          background: A.bgCard,
          border: `1px solid ${br.total > 0 ? (vStyle.border || A.border) : A.border}`,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "4px 8px",
            minWidth: 0,
            fontFamily: MONO,
            fontSize: 10.5,
            fontVariantNumeric: "tabular-nums",
            color: A.textDim,
          }}
        >
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 800,
              letterSpacing: 0.4,
              color: TML_ACCENT,
              whiteSpace: "nowrap",
            }}
          >
            👑 TML PULSE
          </span>
          <span
            title="Broad Leader Strength: ≥65% green & ≥50% CR ≥65% · Mixed/Selective: 45–64% green · Leader Distribution: <45% green"
            style={{
              display: "inline-block",
              padding: "1px 6px",
              borderRadius: 4,
              fontSize: 9.5,
              fontWeight: 800,
              letterSpacing: 0.3,
              fontFamily: MONO,
              color: br.total > 0 ? vStyle.color : A.textMuted,
              background: br.total > 0 ? vStyle.bg : "transparent",
              border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
              whiteSpace: "nowrap",
            }}
          >
            {br.total > 0 ? br.verdict : "NO TMLs"}
          </span>
          <span style={{ whiteSpace: "nowrap" }}>
            Green{" "}
            <strong style={{ color: pctTone(br.pctGreen, A) }}>
              {br.green}/{br.total} ({br.pctGreen}%)
            </strong>
          </span>
          <span style={{ color: A.textMuted }} aria-hidden="true">·</span>
          <span style={{ whiteSpace: "nowrap" }}>
            CR ≥65%:{" "}
            <strong style={{ color: br.pctCr65 >= 50 ? A.green : br.pctCr65 >= 35 ? TML_ACCENT : A.red }}>
              {br.pctCr65}%
            </strong>
          </span>
          <span style={{ color: A.textMuted }} aria-hidden="true">·</span>
          <span style={{ whiteSpace: "nowrap" }}>
            Med vsSPY:{" "}
            <strong style={{ color: chgColor(br.medianVsSpy) }}>
              {fmtSignedPct(br.medianVsSpy, 1)}
            </strong>
          </span>
          <span style={{ color: A.textMuted }} aria-hidden="true">·</span>
          <span style={{ whiteSpace: "nowrap" }}>
            Non-Health:{" "}
            <strong style={{ color: pctTone(nhBr.pctGreen, A) }}>
              {nhBr.green}/{nhBr.total} ({nhBr.pctGreen}%)
            </strong>
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            title="Expand True Market Leaders (TML) Live Pulse"
            style={{
              background: "transparent",
              border: `1px solid ${A.border}`,
              color: A.textDim,
              borderRadius: 6,
              padding: "2.5px 8px",
              fontSize: 10,
              fontWeight: 700,
              fontFamily: MONO,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Expand ▾
          </button>
          <button
            type="button"
            onClick={handleOpenScannerTml}
            title="Open the full True Market Leaders (👑 TML) Scanner tab"
            style={{
              background: `${TML_ACCENT}18`,
              border: `1px solid ${TML_ACCENT}66`,
              color: TML_ACCENT,
              borderRadius: 6,
              padding: "2.5px 8px",
              fontSize: 10,
              fontWeight: 700,
              fontFamily: MONO,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Open TML →
          </button>
        </div>
      </div>
    );
  }

  return (
    <Card
      A={A}
      style={{
        borderColor: br.total > 0 ? vStyle.border : A.border,
        padding: "10px 13px",
      }}
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-expanded={true}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              color: A.text,
              fontWeight: 700,
              fontSize: "inherit",
            }}
          >
            <span style={{ fontFamily: MONO, fontSize: 11, color: A.textMuted }}>
              ▾
            </span>
            <span>👑 True Market Leaders (TML) Live Pulse</span>
          </button>
          <span
            title="Broad Leader Strength: ≥65% green & ≥50% CR ≥65% · Mixed/Selective: 45–64% green · Leader Distribution: <45% green"
            style={{
              display: "inline-block",
              padding: "1.5px 7px",
              borderRadius: 4,
              fontSize: 9.5,
              fontWeight: 800,
              letterSpacing: 0.3,
              fontFamily: MONO,
              color: br.total > 0 ? vStyle.color : A.textMuted,
              background: br.total > 0 ? vStyle.bg : "transparent",
              border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
              whiteSpace: "nowrap",
            }}
          >
            {br.total > 0 ? br.verdict : "NO TMLs"}
          </span>
          {at && (
            <span
              style={{
                fontFamily: MONO,
                fontSize: 9.5,
                fontWeight: 600,
                color: A.textMuted,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              LIVE · {at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </span>
          )}
        </span>
      }
      right={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <CopyTickersBtn
            tickers={copyTickers}
            A={A}
            label={`Copy ${copyTickers.length}`}
            title={`Copy ${copyTickers.length} ${bucket === "health" ? "Health/Biotech" : "Non-Health"} TML tickers in TradingView format`}
          />
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-expanded={true}
            title="Collapse True Market Leaders (TML) Live Pulse to compact 1-line ribbon"
            style={{
              background: "transparent",
              border: `1px solid ${A.border}`,
              color: A.textDim,
              borderRadius: 6,
              padding: "3px 9px",
              fontSize: 10.5,
              fontWeight: 700,
              fontFamily: MONO,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Collapse ▴
          </button>
          <button
            type="button"
            onClick={handleOpenScannerTml}
            title="Open the full True Market Leaders (👑 TML) Scanner tab"
            style={{
              background: `${TML_ACCENT}18`,
              border: `1px solid ${TML_ACCENT}66`,
              color: TML_ACCENT,
              borderRadius: 6,
              padding: "3px 9px",
              fontSize: 10.5,
              fontWeight: 700,
              fontFamily: MONO,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Open TML Tab →
          </button>
        </div>
      }
    >
      {tmlBodyContent}
    </Card>
  );
}
