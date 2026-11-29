import { useMemo, useState } from "react";
import { ARIA_DARK } from "../styles.js";
import { MONO, td, th, useJson } from "./core.jsx";
import {
  REGIMES,
  summarizeApexEvidence,
  summarizeAttribution,
} from "./signalLedgerMath.js";

const fmtPct = (v, digits = 1) =>
  typeof v === "number" && Number.isFinite(v)
    ? `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`
    : "—";

const fmtRate = (v) =>
  typeof v === "number" && Number.isFinite(v) ? `${Math.round(v)}%` : "—";

const fmtPx = (v) =>
  typeof v === "number" && Number.isFinite(v) ? `$${v.toFixed(2)}` : "—";

const shortDate = (d) => {
  if (typeof d !== "string") return "—";
  const parts = d.split("-");
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : d;
};

function retColor(v, A) {
  if (typeof v !== "number" || !Number.isFinite(v)) return A.textMuted;
  if (v > 0) return A.green;
  if (v < 0) return A.red;
  return A.textDim;
}

function regimeColor(regime, A) {
  if (regime === "YES") return A.green;
  if (regime === "CAUTION") return A.yellow;
  if (regime === "NO") return A.red;
  return A.textMuted;
}

/**
 * Collapsible, zero-clutter Signal Attribution & Apex Edge card.
 * Collapsed by default to a single 1-line summary header; expands into two sub-pills:
 *   1. Apex Campaigns (live day-1 returns from apex_evidence.json + apex_campaigns.json)
 *   2. Signal Ledger (regime-conditioned YES / CAUTION / NO forward T+5/T+20 attribution)
 */
export default function SignalAttributionCard({
  A = ARIA_DARK,
  defaultOpen = false,
  onTicker = null,
  style = null,
}) {
  const ledger = useJson("/data/signal_ledger.json");
  const apexEvidence = useJson("/data/apex_evidence.json");
  const apexCampaigns = useJson("/data/apex_campaigns.json");

  const [open, setOpen] = useState(Boolean(defaultOpen));
  const [tab, setTab] = useState("apex");
  const [regimeFilter, setRegimeFilter] = useState("ALL");

  const apex = useMemo(
    () => summarizeApexEvidence(apexEvidence, apexCampaigns),
    [apexEvidence, apexCampaigns]
  );
  const attr = useMemo(() => summarizeAttribution(ledger), [ledger]);

  const activeLedgerSignals = useMemo(() => {
    const source =
      regimeFilter === "ALL"
        ? attr.signals
        : Object.values(attr.byRegimeAndSignal?.[regimeFilter] || {});
    return [...source].sort(
      (a, b) =>
        (b.n5 > 0 ? 1 : 0) - (a.n5 > 0 ? 1 : 0) ||
        (b.medianRet5d ?? -Infinity) - (a.medianRet5d ?? -Infinity) ||
        b.count - a.count ||
        a.signalType.localeCompare(b.signalType)
    );
  }, [attr, regimeFilter]);

  const hasLedger5d = (attr.overall?.n5 ?? 0) > 0;
  const headerTracked = apex.totalTracked > 0 ? apex.totalTracked : attr.totalEntries;
  const headerHit = apex.totalTracked > 0 ? apex.hitRate : attr.overall?.winRate5d;
  const headerMed = apex.totalTracked > 0 ? apex.medianRet : attr.overall?.medianRet5d;

  const cardShadow = [A.cardSheen, A.shadow].filter(Boolean).join(", ") || undefined;

  const pillStyle = (active, accent) => ({
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "3px 9px",
    borderRadius: 999,
    fontSize: 11,
    fontWeight: active ? 700 : 600,
    cursor: "pointer",
    background: active ? `${accent || A.cyan}20` : "transparent",
    color: active ? accent || A.cyan : A.textMuted,
    border: `1px solid ${active ? accent || A.cyan : A.border}`,
    whiteSpace: "nowrap",
    transition: "background-color 120ms ease, border-color 120ms ease, color 120ms ease",
  });

  return (
    <div
      style={{
        background: A.bgCard,
        border: `1px solid ${A.border}`,
        borderRadius: 10,
        marginBottom: 12,
        boxShadow: cardShadow,
        overflow: "hidden",
        ...style,
      }}
    >
      {/* Collapsed 1-line summary header (zero visual bloat when closed) */}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: "6px 10px",
          flexWrap: "wrap",
          padding: "9px 14px",
          background: "transparent",
          border: "none",
          borderBottom: open ? `1px solid ${A.border}` : "none",
          color: A.text,
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <span
          aria-hidden
          style={{
            fontSize: 10,
            color: A.textMuted,
            fontFamily: MONO,
            width: 10,
            display: "inline-block",
          }}
        >
          {open ? "▾" : "▸"}
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: "-0.01em", color: A.text }}>
          Signal Attribution &amp; Apex Edge
        </span>
        <span
          style={{
            fontSize: 11,
            fontFamily: MONO,
            color: A.textDim,
            fontVariantNumeric: "tabular-nums",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          <span style={{ color: A.textMuted }}>·</span>
          <span>{headerTracked} tracked</span>
          {headerHit != null && (
            <>
              <span style={{ color: A.textMuted }}>·</span>
              <span style={{ color: headerHit >= 55 ? A.green : headerHit >= 45 ? A.yellow : A.red, fontWeight: 600 }}>
                {fmtRate(headerHit)} hit
              </span>
            </>
          )}
          {headerMed != null && (
            <>
              <span style={{ color: A.textMuted }}>·</span>
              <span style={{ color: retColor(headerMed, A), fontWeight: 600 }}>
                {fmtPct(headerMed)} med
              </span>
            </>
          )}
          {attr.totalEntries > 0 && apex.totalTracked > 0 && (
            <>
              <span style={{ color: A.textMuted }}>·</span>
              <span style={{ color: A.textMuted }}>
                {attr.totalEntries} ledger{hasLedger5d ? ` (${fmtPct(attr.overall.medianRet5d)} 5d)` : ""}
              </span>
            </>
          )}
        </span>

        <span
          style={{
            marginLeft: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 10.5,
            fontFamily: MONO,
            color: A.textMuted,
            whiteSpace: "nowrap",
          }}
        >
          {apex.updated && <span>as of {shortDate(apex.updated)}</span>}
          <span
            style={{
              padding: "1px 7px",
              borderRadius: 999,
              border: `1px solid ${A.border}`,
              color: A.textDim,
              fontSize: 10,
            }}
          >
            {open ? "Hide" : "Expand"}
          </span>
        </span>
      </button>

      {open && (
        <div style={{ padding: "10px 14px 12px" }}>
          {/* Sub-pills: Apex Campaigns | Signal Ledger */}
          <div
            role="tablist"
            aria-label="Attribution views"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
              marginBottom: 10,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "apex"}
                onClick={() => setTab("apex")}
                style={pillStyle(tab === "apex", A.green)}
              >
                <span>Apex Campaigns</span>
                <span style={{ fontFamily: MONO, opacity: 0.85 }}>{apex.totalTracked}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "ledger"}
                onClick={() => setTab("ledger")}
                style={pillStyle(tab === "ledger", A.cyan)}
              >
                <span>Signal Ledger</span>
                <span style={{ fontFamily: MONO, opacity: 0.85 }}>{attr.totalEntries}</span>
              </button>
            </div>

            {tab === "ledger" && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                <span style={{ fontSize: 10, color: A.textMuted, marginRight: 2, letterSpacing: 0.35, textTransform: "uppercase" }}>
                  Regime
                </span>
                {["ALL", ...REGIMES].map((reg) => {
                  const active = regimeFilter === reg;
                  const accent = reg === "ALL" ? A.text : regimeColor(reg, A);
                  const count = reg === "ALL" ? attr.totalEntries : attr.byRegime?.[reg]?.count ?? 0;
                  return (
                    <button
                      key={reg}
                      type="button"
                      onClick={() => setRegimeFilter(reg)}
                      style={{
                        padding: "2px 7px",
                        borderRadius: 999,
                        fontSize: 10,
                        fontWeight: active ? 700 : 600,
                        fontFamily: MONO,
                        cursor: "pointer",
                        background: active ? `${accent}1e` : "transparent",
                        color: active ? accent : A.textMuted,
                        border: `1px solid ${active ? accent : A.border}`,
                      }}
                    >
                      {reg} {count}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── TAB 1: APEX CAMPAIGNS ─────────────────────────────────────── */}
          {tab === "apex" && (
            <div>
              {apex.totalTracked === 0 ? (
                <div
                  style={{
                    fontSize: 11.5,
                    color: A.textMuted,
                    padding: "8px 10px",
                    background: A.bg,
                    border: `1px solid ${A.border}`,
                    borderRadius: 6,
                  }}
                >
                  No tracked Apex campaigns found in /data/apex_evidence.json yet.
                </div>
              ) : (
                <>
                  {/* Compact KPI cohort strip */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
                      gap: 8,
                      marginBottom: 10,
                    }}
                  >
                    <div
                      style={{
                        padding: "6px 9px",
                        background: A.bg,
                        border: `1px solid ${A.border}`,
                        borderRadius: 6,
                      }}
                    >
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>
                        All Tracked ({apex.openCount} open{apex.closedCount ? ` · ${apex.closedCount} closed` : ""})
                      </div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 2, fontFamily: MONO }}>
                        <span style={{ fontSize: 14, fontWeight: 800, color: retColor(apex.medianRet, A) }}>
                          {fmtPct(apex.medianRet)}
                        </span>
                        <span style={{ fontSize: 11, color: A.textDim }}>
                          {fmtRate(apex.hitRate)} hit · MFE {fmtPct(apex.avgPeakRet)}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: "6px 9px",
                        background: A.bg,
                        border: `1px solid ${A.border}`,
                        borderRadius: 6,
                      }}
                    >
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>
                        From On-Deck ({apex.cohorts.fromOnDeck.n})
                      </div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 2, fontFamily: MONO }}>
                        <span style={{ fontSize: 14, fontWeight: 800, color: retColor(apex.cohorts.fromOnDeck.medianRet, A) }}>
                          {fmtPct(apex.cohorts.fromOnDeck.medianRet)}
                        </span>
                        <span style={{ fontSize: 11, color: A.textDim }}>
                          {fmtRate(apex.cohorts.fromOnDeck.hitRate)} hit
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: "6px 9px",
                        background: A.bg,
                        border: `1px solid ${A.border}`,
                        borderRadius: 6,
                      }}
                    >
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>
                        Cold Entry ({apex.cohorts.cold.n})
                      </div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 2, fontFamily: MONO }}>
                        <span style={{ fontSize: 14, fontWeight: 800, color: retColor(apex.cohorts.cold.medianRet, A) }}>
                          {fmtPct(apex.cohorts.cold.medianRet)}
                        </span>
                        <span style={{ fontSize: 11, color: A.textDim }}>
                          {fmtRate(apex.cohorts.cold.hitRate)} hit
                        </span>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: "6px 9px",
                        background: A.bg,
                        border: `1px solid ${A.border}`,
                        borderRadius: 6,
                      }}
                    >
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>
                        Today Active
                      </div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 2, fontFamily: MONO }}>
                        <span style={{ fontSize: 14, fontWeight: 800, color: A.cyan }}>
                          {apex.todayApexCount}
                        </span>
                        <span style={{ fontSize: 11, color: A.textDim }}>
                          Apex · {apex.todayOnDeckCount} On-Deck
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Compact Apex Campaigns Table */}
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead>
                        <tr>
                          <th style={th(A, "left")}>Ticker</th>
                          <th style={th(A, "left")}>Layer</th>
                          <th style={th(A, "left")}>Source</th>
                          <th style={th(A, "right")}>Entered</th>
                          <th style={th(A, "right")}>Entry</th>
                          <th style={th(A, "right")}>Ret%</th>
                          <th style={th(A, "right")}>Peak MFE</th>
                          <th style={th(A, "right")}>Off Peak</th>
                        </tr>
                      </thead>
                      <tbody>
                        {apex.campaigns.map((c) => (
                          <tr key={`${c.status}-${c.ticker}`}>
                            <td style={td(A, "left")}>
                              {onTicker ? (
                                <button
                                  type="button"
                                  onClick={() => onTicker(c.ticker)}
                                  style={{
                                    background: "transparent",
                                    border: `1px solid ${c.isTodayApex ? A.green : A.border}`,
                                    color: A.text,
                                    borderRadius: 4,
                                    padding: "1px 5px",
                                    fontSize: 11,
                                    fontWeight: 700,
                                    fontFamily: MONO,
                                    cursor: "pointer",
                                  }}
                                >
                                  {c.ticker}
                                </button>
                              ) : (
                                <span style={{ fontFamily: MONO, fontWeight: 700, color: A.text }}>
                                  {c.ticker}
                                </span>
                              )}
                            </td>
                            <td style={{ ...td(A, "left"), color: A.textDim, fontSize: 11.5 }}>
                              {c.layer || "—"}
                            </td>
                            <td style={td(A, "left")}>
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  fontFamily: MONO,
                                  padding: "1px 5px",
                                  borderRadius: 4,
                                  color: c.ondeck ? A.cyan : A.textMuted,
                                  background: c.ondeck ? `${A.cyan}18` : A.bgRow,
                                  border: `1px solid ${c.ondeck ? `${A.cyan}55` : A.border}`,
                                }}
                              >
                                {c.ondeck ? "ON-DECK" : "COLD"}
                              </span>
                            </td>
                            <td style={{ ...td(A, "right"), color: A.textMuted }}>{shortDate(c.entered)}</td>
                            <td style={td(A, "right")}>{fmtPx(c.entryPx)}</td>
                            <td style={{ ...td(A, "right"), fontWeight: 700, color: retColor(c.ret, A) }}>
                              {fmtPct(c.ret, 2)}
                            </td>
                            <td style={{ ...td(A, "right"), color: c.peakRet > 0 ? A.green : A.textMuted }}>
                              {fmtPct(c.peakRet, 1)}
                            </td>
                            <td style={{ ...td(A, "right"), color: c.offPeak < 0 ? A.red : A.textMuted }}>
                              {fmtPct(c.offPeak, 1)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── TAB 2: SIGNAL LEDGER ──────────────────────────────────────── */}
          {tab === "ledger" && (
            <div>
              {/* Regime-Conditioned Summary Strip (YES / CAUTION / NO) */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                {REGIMES.map((reg) => {
                  const r = attr.byRegime?.[reg] || { count: 0, n5: 0 };
                  const col = regimeColor(reg, A);
                  const active = regimeFilter === reg;
                  return (
                    <button
                      key={reg}
                      type="button"
                      onClick={() => setRegimeFilter(active ? "ALL" : reg)}
                      style={{
                        padding: "6px 9px",
                        background: active ? `${col}14` : A.bg,
                        border: `1px solid ${active ? col : A.border}`,
                        borderRadius: 6,
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontSize: 10, fontWeight: 800, fontFamily: MONO, color: col, letterSpacing: 0.4 }}>
                          {reg} TAPE
                        </span>
                        <span style={{ fontSize: 10, fontFamily: MONO, color: A.textMuted }}>
                          {r.count} sig{r.n5 ? ` · ${r.n5} 5d` : ""}
                        </span>
                      </div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 7, marginTop: 3, fontFamily: MONO }}>
                        <span style={{ fontSize: 13.5, fontWeight: 800, color: retColor(r.medianRet5d, A) }}>
                          {fmtPct(r.medianRet5d)}
                        </span>
                        <span style={{ fontSize: 10.5, color: A.textDim }}>
                          {r.winRate5d != null ? `${fmtRate(r.winRate5d)} hit` : "building 5d"}
                        </span>
                        {r.medianSpyExcess5d != null && (
                          <span style={{ fontSize: 10.5, color: retColor(r.medianSpyExcess5d, A), marginLeft: "auto" }}>
                            α {fmtPct(r.medianSpyExcess5d)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {attr.totalEntries === 0 ? (
                <div
                  style={{
                    fontSize: 11.5,
                    color: A.textMuted,
                    padding: "8px 10px",
                    background: A.bg,
                    border: `1px solid ${A.border}`,
                    borderRadius: 6,
                    lineHeight: 1.45,
                  }}
                >
                  Signal ledger has not accrued rows yet. Run{" "}
                  <code style={{ fontFamily: MONO, color: A.textDim }}>
                    node scripts/update-signal-ledger.mjs
                  </code>{" "}
                  after daily EOD scans to accumulate T+1 / T+5 / T+10 / T+20 forward returns and SPY-excess alpha across{" "}
                  <span style={{ color: A.green }}>YES</span>, <span style={{ color: A.yellow }}>CAUTION</span>, and{" "}
                  <span style={{ color: A.red }}>NO</span> regimes.
                </div>
              ) : (
                <>
                  {!hasLedger5d && (
                    <div
                      style={{
                        fontSize: 11,
                        color: A.textMuted,
                        marginBottom: 8,
                        fontFamily: MONO,
                      }}
                    >
                      {attr.totalEntries} signal{attr.totalEntries === 1 ? "" : "s"} logged across {attr.tradingDays} session
                      {attr.tradingDays === 1 ? "" : "s"} — T+5 &amp; T+20 forward attribution populates as subsequent closes stamp.
                    </div>
                  )}

                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead>
                        <tr>
                          <th style={th(A, "left")}>Signal</th>
                          <th style={th(A, "right")}>N</th>
                          <th style={th(A, "right")}>5d Hit</th>
                          <th style={th(A, "right")}>Med T+5</th>
                          <th style={th(A, "right")}>SPY α 5d</th>
                          <th style={th(A, "right")}>20d Hit</th>
                          <th style={th(A, "right")}>Med T+20</th>
                          <th style={th(A, "right")}>Avg MFE</th>
                          <th style={th(A, "right")}>Avg MAE</th>
                          <th style={th(A, "right")}>Exp</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeLedgerSignals.map((row) => (
                          <tr key={row.signalType} style={{ opacity: row.count > 0 ? 1 : 0.45 }}>
                            <td style={{ ...td(A, "left"), fontFamily: MONO, fontWeight: 700, color: A.text }}>
                              {row.signalType}
                            </td>
                            <td style={td(A, "right")}>{row.count}</td>
                            <td style={{ ...td(A, "right"), color: row.winRate5d != null ? (row.winRate5d >= 55 ? A.green : row.winRate5d >= 45 ? A.yellow : A.red) : A.textMuted }}>
                              {fmtRate(row.winRate5d)}
                            </td>
                            <td style={{ ...td(A, "right"), fontWeight: 700, color: retColor(row.medianRet5d, A) }}>
                              {fmtPct(row.medianRet5d)}
                            </td>
                            <td style={{ ...td(A, "right"), color: retColor(row.medianSpyExcess5d, A) }}>
                              {fmtPct(row.medianSpyExcess5d)}
                            </td>
                            <td style={{ ...td(A, "right"), color: row.winRate20d != null ? (row.winRate20d >= 55 ? A.green : row.winRate20d >= 45 ? A.yellow : A.red) : A.textMuted }}>
                              {fmtRate(row.winRate20d)}
                            </td>
                            <td style={{ ...td(A, "right"), fontWeight: 700, color: retColor(row.medianRet20d, A) }}>
                              {fmtPct(row.medianRet20d)}
                            </td>
                            <td style={{ ...td(A, "right"), color: row.avgMfe != null ? A.green : A.textMuted }}>
                              {fmtPct(row.avgMfe)}
                            </td>
                            <td style={{ ...td(A, "right"), color: row.avgMae != null && row.avgMae < 0 ? A.red : A.textMuted }}>
                              {fmtPct(row.avgMae)}
                            </td>
                            <td style={{ ...td(A, "right"), fontWeight: 700, color: retColor(row.expectancy, A) }}>
                              {fmtPct(row.expectancy)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
