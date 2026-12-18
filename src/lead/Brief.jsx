import { useEffect, useMemo, useState } from "react";
import { Card, ChangesPanel, EarningsBadge, FlagButton, MONO, TierMark, closingRange, etClock, th, useRvolProfiles, useScanQuotes, zvrFor } from "./core.jsx";
import { useMarketQuality } from "../marketQualityStore.js";
import { collectBriefTickers, evalPivotStatus, matchMacroLive, normalizeWrittenBrief } from "./briefLive.js";
import RotationView from "./Rotation.jsx";
import TmlBriefCard from "./TmlBriefCard.jsx";
import ZangerBriefSection from "./ZangerBriefSection.jsx";

// ── Written desk notes (merged into Live Brief as collapsible drawer) ────
// Dated snapshots in public/data/briefs/ (brief-index.json + <id>.json),
// committed by the Gmail → GitHub bridge. Everything is rendered as text —
// never as HTML — and links are limited to http(s). Duplicate live-tape
// sections (index strip, live breakouts, presets, Go-To, rotation, portfolio)
// are omitted here because they live directly in Live Brief / Rotation / Flagged.
const BRIEF_DIR = "/data/briefs/";
const SUBTAB_STORAGE_KEY = "tp-brief-subtab";
const VALID_SUBTABS = new Set(["live", "split", "rotation"]);
const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);
const SESSION_LABEL = { am: "Premarket", pm: "Postmarket", intraday: "Intraday", postmarket: "Postmarket" };
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtShortIsoDate(iso) {
  if (typeof iso !== "string") return null;
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const mo = Number(m[2]) - 1;
  const dy = Number(m[3]);
  if (mo < 0 || mo > 11 || !Number.isFinite(dy)) return null;
  return `${MONTHS_SHORT[mo]} ${dy}`;
}

function WrittenBrief({
  A,
  stockMap,
  onTicker,
  chartTicker,
  briefIndex = null,
  briefIndexErr = null,
  liveTapeDate = null,
  onActiveBriefMeta,
}) {
  const [localIndex, setLocalIndex] = useState(null);
  const [sel, setSel] = useState(null);
  const [brief, setBrief] = useState(null);
  const [err, setErr] = useState(null);
  const [liveOn, setLiveOn] = useState(true);
  const { data: mq } = useMarketQuality(Boolean(liveOn && brief));
  const [focusSort, setFocusSort] = useState({ k: null, d: -1 });
  const [extSort, setExtSort] = useState({ k: null, d: -1 });
  const [brkSort, setBrkSort] = useState({ k: null, d: -1 });
  const profiles = useRvolProfiles();

  const index = briefIndex !== null ? briefIndex : localIndex;

  useEffect(() => {
    if (briefIndex !== null) {
      if (briefIndex.length > 0) {
        setSel((cur) => (cur && briefIndex.some((b) => b.file === cur) ? cur : briefIndex[0]?.file || null));
      }
      return undefined;
    }
    let alive = true;
    fetch(`${BRIEF_DIR}brief-index.json?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((ix) => {
        if (!alive) return;
        const list = Array.isArray(ix?.briefs) ? ix.briefs : [];
        setLocalIndex(list);
        setSel(list[0]?.file || ix?.latest || null);
      })
      .catch(() => { if (alive) setErr("No written briefs published yet."); });
    return () => { alive = false; };
  }, [briefIndex]);

  useEffect(() => {
    if (!sel || !/^[a-z0-9_-]+\.json$/i.test(sel)) return undefined;
    let alive = true;
    setBrief(null);
    const isLatest = !index?.length || index[0]?.file === sel;
    setLiveOn(isLatest);
    fetch(`${BRIEF_DIR}${sel}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((b) => { if (alive) { setBrief(b); setErr(null); } })
      .catch(() => { if (alive) setErr(`Couldn't load ${sel}.`); });
    return () => { alive = false; };
  }, [sel, index]);

  const normBrief = useMemo(() => normalizeWrittenBrief(brief), [brief]);

  useEffect(() => {
    if (!onActiveBriefMeta || !normBrief?.date) return;
    onActiveBriefMeta({
      date: normBrief.date,
      session: normBrief.session || null,
      file: sel || null,
    });
  }, [onActiveBriefMeta, normBrief?.date, normBrief?.session, sel]);

  const briefTickers = useMemo(() => collectBriefTickers(normBrief), [normBrief]);
  const { quotes, at } = useScanQuotes(briefTickers, liveOn && briefTickers.length > 0);

  const num = (v, dg = 2) => (typeof v === "number" ? v.toFixed(dg) : "—");
  const pct = (v, dg = 1) => (typeof v === "number" ? `${v > 0 ? "+" : ""}${v.toFixed(dg)}%` : "—");
  const fmtVol = (v) => (typeof v !== "number" || !Number.isFinite(v) || v <= 0 ? "—" : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)));
  const pc = (v) => (typeof v !== "number" ? A.textMuted : v >= 0 ? A.green : A.red);
  const rsC = (v) => (v >= 90 ? A.green : v >= 70 ? A.yellow : typeof v === "number" ? A.red : A.textMuted);
  const arr = (x) => (Array.isArray(x) ? x : []);
  const td = (align = "left") => ({
    padding: "6px 7px",
    fontSize: 11.5,
    color: A.text,
    borderBottom: `1px solid ${A.border}`,
    textAlign: align,
    verticalAlign: "top",
    fontVariantNumeric: "tabular-nums",
    ...(align === "right" ? { fontFamily: MONO } : {}),
  });
  const Tk = ({ t }) => (typeof t === "string" && t
    ? <><span onClick={() => onTicker(t)} style={{ cursor: "pointer", fontFamily: MONO, fontWeight: 700, color: chartTicker === t ? A.green : A.text }}>{t}</span><TierMark t={t} /><EarningsBadge s={stockMap?.[t]} /></>
    : null);
  const Src = ({ u }) => { const h = safeUrl(u); return h ? <a href={h} target="_blank" rel="noopener noreferrer" style={{ color: A.cyan, fontSize: 10, marginLeft: 4 }}>src</a> : null; };
  const label = (b) => `${b.label || b.date || b.id}${b.session ? ` · ${SESSION_LABEL[b.session] || b.session}` : ""}`;

  const liveInfo = (tk) => {
    if (!liveOn || !tk) return null;
    const q = quotes.get(tk);
    if (!q) return null;
    const s = stockMap?.[tk] || null;
    const px = q.rthPrice ?? q.price ?? null;
    const chg = q.change ?? (q.previousClose && px ? (px / q.previousClose - 1) * 100 : null);
    const cr = closingRange(q, s);
    const zvr = s ? zvrFor(s, q, profiles) : null;
    const hiLvl = s?.hi52_lvl ?? (s?.close && s?.off_52w_high != null ? s.close / (1 + s.off_52w_high / 100) : null);
    const hi = Math.max(hiLvl || 0, q.yearHigh || 0) || null;
    const offHi = hi && px ? (px / hi - 1) * 100 : null;
    const vs50 = s?.sma50_lvl && px ? (px / s.sma50_lvl - 1) * 100 : null;
    const extSession = q.ext_session || null;
    const extPx = extSession ? (q.price ?? null) : null;
    const extChg = extSession ? (q.ext_change ?? null) : null;
    const extVol = extSession ? (q.ext_volume ?? null) : null;
    return { q, px, chg, cr, zvr, offHi, vs50, extSession, extPx, extChg, extVol };
  };

  const toneColor = (tone) => (
    tone === "green" ? A.green
      : tone === "yellow" ? "#f59e0b"
        : tone === "red" ? A.red
          : tone === "cyan" ? A.cyan
            : A.textMuted
  );

  const STATUS_PRI = { buy_zone: 4, near_pivot: 3, extended: 2, below_pivot: 1, stopped: 0 };
  const makeSortTh = (sortState, setSortState) => (k, label, align = "right", textDefault = false) => (
    <th
      key={k}
      onClick={() => setSortState((p) => ({ k, d: p.k === k ? -p.d : (textDefault ? 1 : -1) }))}
      style={{
        ...th(A, align),
        cursor: "pointer",
        userSelect: "none",
        color: sortState.k === k ? A.text : A.textMuted,
      }}
    >
      {label}{sortState.k === k ? (sortState.d < 0 ? " ▼" : " ▲") : ""}
    </th>
  );
  const sortWith = (list, sortState, getVal) => {
    if (!sortState.k) return list;
    const { k, d } = sortState;
    return [...list].sort((a, b) => {
      const va = getVal(a, k), vb = getVal(b, k);
      if (va == null && vb == null) return String(a.ticker || "").localeCompare(String(b.ticker || ""));
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "string" || typeof vb === "string") {
        return String(va).localeCompare(String(vb)) * d || String(a.ticker || "").localeCompare(String(b.ticker || ""));
      }
      return (va - vb) * d || String(a.ticker || "").localeCompare(String(b.ticker || ""));
    });
  };
  const focusTh = makeSortTh(focusSort, setFocusSort);
  const extTh = makeSortTh(extSort, setExtSort);
  const brkTh = makeSortTh(brkSort, setBrkSort);

  const picker = (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <button
        type="button"
        onClick={() => setLiveOn((v) => !v)}
        title={liveOn ? "Showing live intraday prices & pivot status — click for frozen brief snapshot" : "Showing original brief snapshot — click to overlay live intraday data"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          background: liveOn ? "rgba(34,197,94,0.14)" : "transparent",
          border: `1px solid ${liveOn ? A.green : (A.borderLight || A.border)}`,
          color: liveOn ? A.green : A.textMuted,
          borderRadius: 6,
          padding: "3px 8px",
          fontSize: liveOn ? 10.5 : 11,
          fontWeight: liveOn ? 700 : 600,
          fontFamily: liveOn ? MONO : undefined,
          fontVariantNumeric: "tabular-nums",
          cursor: "pointer",
          transition: "background 0.15s, border-color 0.15s, color 0.15s",
        }}
      >
        <span className={liveOn && at ? "tp-livedot" : undefined} style={{ width: 6, height: 6, borderRadius: 3, background: liveOn ? A.green : A.textMuted, display: "inline-block" }} />
        {liveOn ? (at ? `LIVE · ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}` : "LIVE") : "Snapshot"}
      </button>
      {index && index.length > 0 && (
        <select value={sel || ""} onChange={(e) => setSel(e.target.value)}
          aria-label="Select written brief snapshot"
          style={{ background: A.bg, color: A.text, border: `1px solid ${A.borderLight || A.border}`, borderRadius: 6, fontSize: 11, padding: "3px 6px", maxWidth: 260, fontVariantNumeric: "tabular-nums" }}>
          {index.map((b) => <option key={b.id || b.file} value={b.file}>{label(b)}</option>)}
        </select>
      )}
    </div>
  );
  const displayErr = err || briefIndexErr;
  if (displayErr && !normBrief) return <Card A={A} title="Desk Brief" right={picker}><div style={{ fontSize: 12, color: A.textMuted }}>{displayErr}</div></Card>;
  if (!normBrief) return <Card A={A} title="Desk Brief" right={picker}><div style={{ fontSize: 12, color: A.textMuted }}>Loading…</div></Card>;

  const rg = normBrief.regime;
  const st = normBrief.skipTraps;
  const skipIsArr = Array.isArray(st);
  const hasSkip = skipIsArr ? st.length > 0 : Object.keys(st || {}).length > 0;
  const inBuyCount = liveOn
    ? arr(normBrief.focusSetups).filter((f) => {
        const li = liveInfo(f.ticker);
        const px = li?.px ?? f.price;
        return evalPivotStatus(px, f)?.state === "buy_zone";
      }).length
    : 0;
  const briefShortDate = fmtShortIsoDate(normBrief.date) || normBrief.date || null;
  const sessionLabel = SESSION_LABEL[normBrief.session] || normBrief.session || "";
  const isStaleVsTape = Boolean(liveTapeDate && normBrief.date && normBrief.date < liveTapeDate);
  const liveShortDate = fmtShortIsoDate(liveTapeDate) || liveTapeDate;
  const badgeColor = isStaleVsTape ? (A.yellow || "#f59e0b") : A.cyan;

  return (
    <div>
      <Card
        A={A}
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>Desk Call</span>
            {briefShortDate && (
              <span
                title={
                  isStaleVsTape
                    ? `Written snapshot from ${normBrief.date} (older than Live Tape ${liveTapeDate})`
                    : `Written snapshot from ${normBrief.date}${sessionLabel ? ` · ${sessionLabel}` : ""}`
                }
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "1.5px 7px",
                  borderRadius: 5,
                  color: badgeColor,
                  background: `${badgeColor}1a`,
                  border: `1px solid ${badgeColor}66`,
                  whiteSpace: "nowrap",
                }}
              >
                <span>{briefShortDate}{sessionLabel ? ` · ${sessionLabel}` : ""}</span>
                {isStaleVsTape && liveShortDate && (
                  <span style={{ opacity: 0.9 }}>· Tape {liveShortDate}</span>
                )}
              </span>
            )}
          </span>
        }
        sub={`${normBrief.dataAsOf ? `written ${normBrief.dataAsOf}` : `${sessionLabel}${normBrief.date ? ` · ${normBrief.date}` : ""}`}${liveOn && at ? ` · live price/pivot overlay active` : ""}`}
        right={picker}
      >
        {normBrief.headline && <div style={{ fontSize: 15, fontWeight: 700, color: A.text, lineHeight: 1.35, marginBottom: 6 }}>{String(normBrief.headline)}</div>}
        {rg.posture && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: /correction|defensive|risk off/i.test(rg.posture) ? A.red : A.green }}>{String(rg.posture)}</div>
          </div>
        )}
        {rg.note && <div style={{ fontSize: 11.5, color: A.textDim, marginTop: 4, lineHeight: 1.45 }}>{String(rg.note)}</div>}
      </Card>

      {arr(normBrief.macroTape).length > 0 && (
        <Card A={A} title="Macro tape" sub={liveOn && mq ? "Live VIX / 10Y / Crude / DXY overlaid from /api/market-quality" : undefined}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
            {arr(normBrief.macroTape).map((m, i) => {
              const liveM = liveOn ? matchMacroLive(m, mq) : null;
              const val = liveM?.value ?? m.value ?? "";
              const chg = liveM?.change ?? m.change ?? "";
              return (
                <div key={i} title={liveM ? `Brief snapshot: ${m.value} (${m.change})` : undefined}>
                  <div style={{ fontSize: 10.5, fontWeight: 600, color: A.textMuted, display: "flex", alignItems: "center", gap: 4 }}>
                    <span>{String(m.name ?? "")}</span>
                    {liveM && <span style={{ padding: "0 4px", borderRadius: 4, background: A.glowGreen, fontSize: 10, fontWeight: 700, color: A.green, fontFamily: MONO }}>LIVE</span>}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: A.text, fontFamily: MONO, fontVariantNumeric: "tabular-nums" }}>
                    {String(val)}{" "}
                    <span style={{ fontSize: 11, color: /^\+/.test(chg) ? A.green : /^-/.test(chg) ? A.red : A.textDim }}>{String(chg)}</span>
                  </div>
                  <div style={{ fontSize: 11, color: A.textDim, lineHeight: 1.4, marginTop: 2 }}>{String(m.impact ?? "")}<Src u={m.sourceUrl} /></div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {arr(normBrief.focusSetups).length > 0 && (
        <Card
          A={A}
          title={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>{normBrief.focusTitle}</span>
              {inBuyCount > 0 && (
                <span style={{ fontSize: 10, fontWeight: 800, fontFamily: MONO, fontVariantNumeric: "tabular-nums", padding: "1px 7px", borderRadius: 4, background: "rgba(34,197,94,0.18)", border: `1px solid ${A.green}`, color: A.green }}>
                  {inBuyCount} IN BUY ZONE
                </span>
              )}
            </span>
          }
          sub={liveOn ? "Live intraday Price, Chg%, ZVR, CR% & pivot status vs written buy zone/stop · click a ticker to chart" : "Pivot, buy zone and stop as written in the brief · click a ticker to chart"}
        >
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}><tr>
                {focusTh("ticker", "Ticker", "left", true)}
                {focusTh("layer", "Layer", "left", true)}
                {focusTh("rs", "RS")}
                {focusTh("eps", "EPS")}
                {focusTh("px", liveOn ? "Live" : "Price")}
                {liveOn && focusTh("chg", "Chg%")}
                {liveOn && focusTh("zvr", "ZVR")}
                {liveOn && focusTh("cr", "CR%")}
                {focusTh("pivot", "Pivot")}
                {focusTh("buyZoneMax", "Buy ≤")}
                {focusTh("stop", "Stop")}
                {liveOn && focusTh("status", "Status", "left")}
                {focusTh("baseStage", "Stage", "left", true)}
                {focusTh("sizing", "Size", "left", true)}
                <th style={th(A)}>Catalyst</th>
              </tr></thead>
              <tbody>{sortWith(
                arr(normBrief.focusSetups).map((f) => {
                  const li = liveInfo(f.ticker);
                  const px = li?.px ?? f.price;
                  const status = liveOn ? evalPivotStatus(px, f) : null;
                  return { ...f, _li: li, _px: px, _status: status };
                }),
                focusSort,
                (r, k) => {
                  if (k === "px") return r._px;
                  if (k === "chg") return r._li?.chg ?? null;
                  if (k === "zvr") return r._li?.zvr ?? null;
                  if (k === "cr") return r._li?.cr ?? null;
                  if (k === "status") return r._status ? (STATUS_PRI[r._status.state] ?? -1) : null;
                  return r[k] ?? null;
                }
              ).map((f, i) => {
                const li = f._li;
                const px = f._px;
                const status = f._status;
                const stColor = status ? toneColor(status.tone) : A.textMuted;
                const isCharted = chartTicker === f.ticker;
                const rowBg = status?.state === "buy_zone"
                  ? "rgba(34,197,94,0.08)"
                  : status?.state === "stopped"
                    ? "rgba(239,68,68,0.08)"
                    : isCharted
                      ? A.bgHover
                      : "transparent";
                return (
                  <tr
                    key={`${f.ticker}-${i}`}
                    data-nav={f.ticker}
                    className={isCharted ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker(f.ticker)}
                    style={{
                      cursor: "pointer",
                      background: rowBg,
                      boxShadow: isCharted ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={td()}><FlagButton t={f.ticker} A={A} /><Tk t={f.ticker} /><div style={{ fontSize: 10, color: A.textMuted }}>{String(f.company ?? "")}</div></td>
                    <td style={td()}>{String(f.layer ?? "")}<div style={{ fontSize: 10, color: A.textMuted }}>{String(f.theme ?? "")}</div></td>
                    <td style={{ ...td("right"), color: rsC(f.rs) }}>{f.rs ?? "—"}</td>
                    <td style={{ ...td("right"), color: rsC(f.eps) }}>{f.eps ?? "—"}</td>
                    <td style={{ ...td("right"), fontWeight: li ? 700 : 400 }} title={li ? `Brief price: ${num(f.price)}` : undefined}>{num(px)}</td>
                    {liveOn && <td style={{ ...td("right"), fontWeight: 700, color: pc(li?.chg) }}>{pct(li?.chg, 2)}</td>}
                    {liveOn && <td style={{ ...td("right"), fontWeight: (li?.zvr ?? 0) >= 1.5 ? 700 : 400, color: (li?.zvr ?? 0) >= 1.5 ? A.green : A.textDim }}>{li?.zvr != null ? `${li.zvr.toFixed(2)}x` : "—"}</td>}
                    {liveOn && <td style={{ ...td("right"), fontWeight: 600, color: li?.cr == null ? A.textMuted : li.cr >= 75 ? A.green : li.cr >= 50 ? "#f59e0b" : A.red }}>{li?.cr != null ? `${li.cr}%` : "—"}</td>}
                    <td style={td("right")}>{num(f.pivot)}</td>
                    <td style={td("right")}>{num(f.buyZoneMax)}</td>
                    <td style={{ ...td("right"), color: A.red }}>{num(f.stop)}</td>
                    {liveOn && (
                      <td style={td()}>
                        {status ? (
                          <span
                            title={status.detail}
                            style={{
                              display: "inline-block",
                              whiteSpace: "nowrap",
                              fontSize: 10,
                              fontWeight: 800,
                              fontFamily: MONO,
                              fontVariantNumeric: "tabular-nums",
                              padding: "2px 6px",
                              borderRadius: 4,
                              background: status.tone === "muted" ? "transparent" : `${stColor}20`,
                              border: `1px solid ${status.tone === "muted" ? A.border : stColor}`,
                              color: stColor,
                            }}
                          >
                            {status.label}
                          </span>
                        ) : "—"}
                      </td>
                    )}
                    <td style={td()}>{String(f.baseStage ?? "")}<div style={{ fontSize: 10, color: A.textMuted }}>{[f.continuity, f.rsLine].filter(Boolean).map(String).join(" · ")}</div></td>
                    <td style={td()}>{String(f.sizing ?? "")}</td>
                    <td style={{ ...td(), color: A.textDim, minWidth: 220 }}>{String(f.catalyst ?? "")}<Src u={f.sourceUrl} /></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </Card>
      )}

      {arr(normBrief.extendedMovers).length > 0 && (() => {
        const extRowsList = arr(normBrief.extendedMovers).map((m) => {
          const li = liveInfo(m.ticker);
          const isExt = Boolean(li?.extSession);
          const chg = isExt ? (li?.extChg ?? m.chgPct) : (li?.chg ?? m.chgPct);
          const px = isExt ? (li?.extPx ?? m.price) : (li?.px ?? m.price);
          const volNum = isExt ? (li?.extVol ?? null) : null;
          const volStr = isExt
            ? (li?.extVol != null ? fmtVol(li.extVol) : String(m.vol ?? "—"))
            : null;
          return { ...m, _li: li, _isExt: isExt, _chg: chg, _px: px, _volNum: volNum, _volStr: volStr };
        });
        const inExtNow = liveOn && extRowsList.some((r) => r._isExt);
        const extSessTag = extRowsList.find((r) => r._li?.extSession)?._li?.extSession === "premarket" ? "PM" : "AH";
        return (
        <Card
          A={A}
          title="Pre / after-market movers"
          sub={
            liveOn
              ? (inExtNow
                  ? `Showing live ${extSessTag === "PM" ? "pre-market" : "after-hours"} Chg% / Price / Vol (never mixed with prior RTH close)`
                  : "Showing live intraday Chg% / Price / ZVR vs original brief gap")
              : undefined
          }
        >
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}><tr>
                {extTh("ticker", "Ticker", "left", true)}
                {extTh("session", "Session", "left", true)}
                {extTh("chg", liveOn ? (inExtNow ? `${extSessTag} Chg%` : "Live Chg") : "Chg")}
                {extTh("px", liveOn ? (inExtNow ? `${extSessTag} Px` : "Live Px") : "Price")}
                {extTh("zvr", liveOn ? (inExtNow ? `${extSessTag} Vol` : "ZVR / Vol") : "Vol")}
                {extTh("rs", "RS")}
                <th style={th(A)}>Catalyst</th><th style={th(A)}>Protocol</th>
              </tr></thead>
              <tbody>{sortWith(
                extRowsList,
                extSort,
                (r, k) => {
                  if (k === "chg") return r._chg ?? null;
                  if (k === "px") return r._px ?? null;
                  if (k === "zvr") return r._isExt ? r._volNum : (r._li?.zvr ?? null);
                  return r[k] ?? null;
                }
              ).map((m, i) => {
                const li = m._li;
                const isExt = m._isExt;
                const chg = m._chg;
                const px = m._px;
                const hasLiveChg = isExt ? li?.extChg != null : Boolean(li);
                const isCharted = chartTicker === m.ticker;
                return (
                  <tr
                    key={`${m.ticker}-${i}`}
                    data-nav={m.ticker}
                    className={isCharted ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker(m.ticker)}
                    style={{
                      cursor: "pointer",
                      background: isCharted ? A.bgHover : "transparent",
                      boxShadow: isCharted ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={td()}><FlagButton t={m.ticker} A={A} /><Tk t={m.ticker} /></td>
                    <td style={td()}>{String(m.session ?? "")}</td>
                    <td style={{ ...td("right"), color: pc(chg), fontWeight: hasLiveChg ? 700 : 400 }}>
                      {pct(chg, 2)}
                      {hasLiveChg && typeof m.chgPct === "number" && Math.abs((chg ?? 0) - m.chgPct) >= 0.15 && (
                        <div style={{ fontSize: 10, color: A.textMuted }}>was {pct(m.chgPct, 1)}</div>
                      )}
                    </td>
                    <td style={td("right")}>{num(px)}</td>
                    <td style={td("right")}>
                      {isExt
                        ? m._volStr
                        : (li?.zvr != null ? <strong style={{ color: li.zvr >= 1.5 ? A.green : A.text }}>{li.zvr.toFixed(2)}x</strong> : String(m.vol ?? ""))}
                    </td>
                    <td style={{ ...td("right"), color: rsC(m.rs) }}>{m.rs ?? "—"}</td>
                    <td style={{ ...td(), color: A.textDim, minWidth: 200 }}>{String(m.catalyst ?? "")}<Src u={m.sourceUrl} /></td>
                    <td style={{ ...td(), color: A.textDim, minWidth: 200 }}>{String(m.protocol ?? "")}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </Card>
        );
      })()}

      {arr(normBrief.breakdowns).length > 0 && (
        <Card A={A} title="Breakdowns">
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}><tr>
                {brkTh("ticker", "Ticker", "left", true)}
                {brkTh("layer", "Layer", "left", true)}
                {liveOn && brkTh("chg", "Live Chg")}
                {brkTh("vs50", "vs 50d")}
                {brkTh("chg1mPct", "1M")}
                <th style={th(A)}>Catalyst</th>
              </tr></thead>
              <tbody>{sortWith(
                arr(normBrief.breakdowns).map((b) => {
                  const li = liveInfo(b.ticker);
                  return { ...b, _li: li, _vs50: li?.vs50 ?? b.vs50dPct };
                }),
                brkSort,
                (r, k) => {
                  if (k === "chg") return r._li?.chg ?? null;
                  if (k === "vs50") return r._vs50 ?? null;
                  return r[k] ?? null;
                }
              ).map((b, i) => {
                const li = b._li;
                const vs50 = b._vs50;
                const isCharted = chartTicker === b.ticker;
                return (
                  <tr
                    key={`${b.ticker}-${i}`}
                    data-nav={b.ticker}
                    className={isCharted ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker(b.ticker)}
                    style={{
                      cursor: "pointer",
                      background: isCharted ? A.bgHover : "transparent",
                      boxShadow: isCharted ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={td()}><FlagButton t={b.ticker} A={A} /><Tk t={b.ticker} /></td>
                    <td style={td()}>{String(b.layer ?? "")}</td>
                    {liveOn && <td style={{ ...td("right"), color: pc(li?.chg), fontWeight: 700 }}>{pct(li?.chg, 2)}</td>}
                    <td style={{ ...td("right"), color: pc(vs50) }}>{pct(vs50)}</td>
                    <td style={{ ...td("right"), color: pc(b.chg1mPct) }}>{pct(b.chg1mPct)}</td>
                    <td style={{ ...td(), color: A.textDim, minWidth: 220 }}>{String(b.catalyst ?? "")}<Src u={b.sourceUrl} /></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </Card>
      )}

      {(arr(normBrief.radar).length > 0 || hasSkip) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {arr(normBrief.radar).length > 0 && (
            <div style={{ flex: "1 1 300px", minWidth: 0 }}>
              <Card A={A} title="Radar">
                {arr(normBrief.radar).map((r, i) => (
                  <div key={i} style={{ display: "flex", gap: 10, fontSize: 11, padding: "4px 0", borderBottom: `1px solid ${A.border}` }}>
                    <span style={{ color: A.cyan, fontFamily: MONO, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{String(r.date ?? "")}</span>
                    <span style={{ color: A.text }}>{String(r.event ?? "")}</span>
                  </div>
                ))}
              </Card>
            </div>
          )}
          {hasSkip && (
            <div style={{ flex: "1 1 300px", minWidth: 0 }}>
              <Card A={A} title="Skip / traps">
                {skipIsArr ? (
                  st.map((item, i) => (
                    <div key={`${item?.ticker || i}`} style={{ fontSize: 11, padding: "4px 0", borderBottom: `1px solid ${A.border}` }}>
                      {item?.ticker && <span style={{ marginRight: 8 }}><Tk t={item.ticker} /></span>}
                      <span style={{ color: A.textDim }}>{String(item?.reason ?? item?.note ?? item ?? "")}</span>
                    </div>
                  ))
                ) : (
                  [["buyoutCapped", "Buyout-capped"], ["extended", "Extended"], ["stage4", "Stage 4"]].concat(
                    Object.keys(st).filter((k) => !["buyoutCapped", "extended", "stage4"].includes(k)).map((k) => [k, k]))
                    .filter(([k]) => arr(st[k]).length).map(([k, lab]) => (
                      <div key={k} style={{ fontSize: 11, padding: "4px 0", borderBottom: `1px solid ${A.border}` }}>
                        <span style={{ color: A.textMuted, marginRight: 8 }}>{lab}</span>
                        <span style={{ color: A.text }}>{arr(st[k]).map(String).join(" · ")}</span>
                      </div>
                    ))
                )}
              </Card>
            </div>
          )}
        </div>
      )}

    </div>
  );
}

function readInitialSubtab() {
  try {
    const qs = new URLSearchParams(window.location.search);
    if (qs.get("preset") || window.location.hash === "#goto") return "live";
    const saved = localStorage.getItem(SUBTAB_STORAGE_KEY);
    if (saved === "desk") return "live";
    if (VALID_SUBTABS.has(saved)) return saved;
  } catch { /* ignore */ }
  return "live";
}

function BriefPanel(props) {
  const { A } = props;
  const profiles = useRvolProfiles();
  const [subtab, setSubtab] = useState(readInitialSubtab);
  const [activeSec, setActiveSec] = useState("sec-breakouts");
  const [briefIndex, setBriefIndex] = useState(null);
  const [briefIndexErr, setBriefIndexErr] = useState(null);
  const [activeDeskMeta, setActiveDeskMeta] = useState(null);
  const [deskOpen, setDeskOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);

  const pickSubtab = (next) => {
    if (!VALID_SUBTABS.has(next)) return;
    setSubtab(next);
    try { localStorage.setItem(SUBTAB_STORAGE_KEY, next); } catch { /* ignore */ }
    props.onSplitModeChange?.(next === "split");
  };

  useEffect(() => {
    props.onSplitModeChange?.(subtab === "split");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Prefetch brief-index.json once so Desk Notes freshness date is always visible on the collapsible bar
  useEffect(() => {
    let alive = true;
    fetch(`${BRIEF_DIR}brief-index.json?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((ix) => {
        if (!alive) return;
        const list = Array.isArray(ix?.briefs) ? ix.briefs : [];
        setBriefIndex(list);
        setBriefIndexErr(null);
      })
      .catch(() => {
        if (!alive) return;
        setBriefIndex([]);
        setBriefIndexErr("No written briefs published yet.");
      });
    return () => { alive = false; };
  }, []);

  const liveJumpSections = useMemo(() => (
    subtab === "split"
      ? [
          { id: "sec-tml", scrollId: "sec-tml", label: "👑 TML" },
          { id: "sec-breadth", scrollId: "sec-breadth", label: "Tape" },
          { id: "sec-breakouts", scrollId: "sec-breakouts", label: "Breakouts" },
          { id: "sec-followthrough", scrollId: "sec-followthrough", label: "Follow-Through" },
          { id: "sec-desk", scrollId: "sec-desk", label: "Desk Notes" },
          { id: "sec-rotation", scrollId: "sec-rotation", label: "Rotation" },
        ]
      : [
          { id: "sec-tml", scrollId: "sec-tml", label: "👑 TML" },
          { id: "sec-breadth", scrollId: "sec-breadth", label: "Tape" },
          { id: "sec-breakouts", scrollId: "sec-breakouts", label: "Breakouts" },
          { id: "sec-followthrough", scrollId: "sec-followthrough", label: "Follow-Through" },
          { id: "sec-desk", scrollId: "sec-desk", label: "Desk Notes" },
        ]
  ), [subtab]);

  useEffect(() => {
    if (subtab !== "live" && subtab !== "split") return undefined;
    let raf = 0;
    const scrollTargets = subtab === "split"
      ? ["sec-tml", "sec-breadth", "sec-breakouts", "sec-followthrough", "sec-desk", "sec-rotation"]
      : ["sec-tml", "sec-breadth", "sec-breakouts", "sec-followthrough", "sec-desk"];
    const updateActive = () => {
      raf = 0;
      const threshold = 116;
      let current = "sec-tml";
      for (const domId of scrollTargets) {
        const el = document.getElementById(domId);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) current = domId;
      }
      setActiveSec((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(updateActive);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    updateActive();
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [subtab]);

  // Per-source freshness dates for the sub-tab pills & collapsible Desk Notes bar
  const latestStockDate = useMemo(() => {
    let maxD = null;
    for (const s of Object.values(props.stockMap || {})) {
      const d = typeof s?.last_bar_date === "string" ? s.last_bar_date.trim().slice(0, 10) : null;
      if (d && (!maxD || d > maxD)) maxD = d;
    }
    return maxD;
  }, [props.stockMap]);

  const rotDate = Array.isArray(props.dates) && props.dates.length
    ? String(props.dates[props.dates.length - 1]).slice(0, 10)
    : null;
  const clock = etClock();
  const liveDate = clock.rth
    ? clock.session
    : (props.breadth?.date ? String(props.breadth.date).slice(0, 10) : null) || latestStockDate || rotDate || clock.session;
  const deskDate = activeDeskMeta?.date
    ? String(activeDeskMeta.date).slice(0, 10)
    : (briefIndex?.[0]?.date ? String(briefIndex[0].date).slice(0, 10) : null);
  const deskSession = activeDeskMeta?.session || briefIndex?.[0]?.session || null;
  const deskShortDate = fmtShortIsoDate(deskDate) || deskDate;
  const deskSessionLabel = deskSession ? (SESSION_LABEL[deskSession] || deskSession) : null;

  const sourceDates = [liveDate, rotDate].filter(Boolean);
  const datesDiffer = new Set(sourceDates).size > 1;
  const newestDate = sourceDates.length
    ? sourceDates.reduce((m, d) => (d > m ? d : m), sourceDates[0])
    : null;

  const subtabs = [
    {
      id: "live",
      label: "Live Brief",
      date: liveDate,
      accent: A.green,
      tip: `Live Tape, Intraday Movers, Breakouts, Follow-Through & Desk Notes${liveDate ? ` · as of ${liveDate}` : ""}`,
    },
    {
      id: "split",
      label: "◫ Split",
      date: null,
      accent: A.cyan,
      tip: "Side-by-side Breakouts & Intraday Movers (left) + Theme Rotation (right) on desktop · auto-stacks on narrow screens",
    },
    {
      id: "rotation",
      label: "Theme Rotation",
      date: rotDate,
      accent: A.purple || "#a78bfa",
      tip: `What Changed Today & Theme/Layer RS Rotation${rotDate ? ` · layers as of ${rotDate}` : ""}`,
    },
  ];

  const jumpTo = (sec) => {
    setActiveSec(sec.id);
    if (sec.id === "sec-desk") {
      setDeskOpen(true);
      window.requestAnimationFrame(() => {
        document.getElementById("sec-desk")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    document.getElementById(sec.scrollId || sec.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const renderLiveBriefContent = () => (
    <>
      <div id="sec-tml" style={{ scrollMarginTop: 104 }}>
        <TmlBriefCard
          A={A}
          stockMap={props.stockMap}
          layers={props.layers}
          tickerLayer={props.tickerLayer}
          profiles={profiles}
          indexQuotes={props.indexQuotes}
          chartTicker={props.chartTicker}
          onTicker={props.onTicker}
          onLayer={props.layerOfTicker}
          onOpenScannerTml={props.onOpenScannerTml}
        />
      </div>
      <ZangerBriefSection
        A={A}
        stockMap={props.stockMap}
        tickerLayer={props.tickerLayer}
        layers={props.layers}
        themes={props.themes}
        members={props.members}
        tiers={props.tiers}
        breadth={props.breadth}
        monitor={props.monitor}
        pipeline={props.pipeline}
        indexQuotes={props.indexQuotes}
        idxBars={props.idxBars}
        portfolio={props.portfolio}
        setPortfolio={props.setPortfolio}
        watchlist={props.watchlist}
        setWatchlist={props.setWatchlist}
        onTicker={props.onTicker}
        chartTicker={props.chartTicker}
        onLayer={props.layerOfTicker}
        onTheme={props.onTheme}
        onOpenMarketHealth={props.onOpenMarketHealth}
      />

      <div id="sec-desk" style={{ marginTop: 10, scrollMarginTop: 104 }}>
        <button
          type="button"
          onClick={() => setDeskOpen((v) => !v)}
          aria-expanded={deskOpen}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "9px 14px",
            background: A.bgCard,
            border: `1px solid ${deskOpen ? A.cyan : A.border}`,
            borderRadius: deskOpen ? "8px 8px 0 0" : 8,
            color: A.text,
            fontSize: 12,
            fontWeight: 700,
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>
              <span style={{ fontFamily: MONO, marginRight: 6, color: deskOpen ? A.cyan : A.textMuted }}>{deskOpen ? "▾" : "▸"}</span>
              Desk Notes &amp; Focus Setups
            </span>
            {deskShortDate && (
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: "1px 6px",
                  borderRadius: 4,
                  color: A.cyan,
                  background: `${A.cyan}18`,
                  border: `1px solid ${A.cyan}55`,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {deskShortDate}{deskSessionLabel ? ` · ${deskSessionLabel}` : ""}
              </span>
            )}
            <span style={{ fontWeight: 400, fontSize: 11, color: A.textMuted }}>
              Written call, macro tape, pivot/stop focus setups, PM/AH movers, breakdowns &amp; radar
            </span>
          </span>
          <span style={{ fontFamily: MONO, fontSize: 10.5, color: deskOpen ? A.cyan : A.textMuted }}>
            {deskOpen ? "Hide" : "Show"}
          </span>
        </button>
        {deskOpen && (
          <div
            style={{
              marginTop: -1,
              padding: "10px 10px 2px",
              background: A.bg,
              border: `1px solid ${A.cyan}55`,
              borderTop: `1px solid ${A.border}`,
              borderRadius: "0 0 8px 8px",
            }}
          >
            <WrittenBrief
              A={A}
              stockMap={props.stockMap}
              onTicker={props.onTicker}
              chartTicker={props.chartTicker}
              briefIndex={briefIndex}
              briefIndexErr={briefIndexErr}
              liveTapeDate={liveDate}
              onActiveBriefMeta={setActiveDeskMeta}
            />
          </div>
        )}
      </div>
    </>
  );

  const renderRotationContent = () => (
    <div id="sec-rotation" style={{ scrollMarginTop: 104 }}>
      <Card
        A={A}
        title="Theme & Layer Rotation"
        sub={rotDate
          ? `All ${(props.layers || []).length} ThemePulse layers ranked 100→0 by live Layer RS & rotation flow · as of ${rotDate}`
          : `All ${(props.layers || []).length} ThemePulse layers ranked 100→0 by live Layer RS & rotation flow`}
      >
        <RotationView
          A={A}
          layers={props.layers}
          themes={props.themes}
          dates={props.dates}
          theme={props.theme}
          lb={props.lb}
          stockMap={props.stockMap}
          members={props.members}
          onTicker={props.onTicker}
          chartTicker={props.chartTicker}
          onLayer={props.onLayer}
          onTheme={(id) => props.onTheme(id)}
        />
      </Card>
      <div style={{ marginTop: 10 }}>
        <button
          type="button"
          onClick={() => setChangesOpen((v) => !v)}
          aria-expanded={changesOpen}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "9px 14px",
            background: A.bgCard,
            border: `1px solid ${A.border}`,
            borderRadius: changesOpen ? "8px 8px 0 0" : 8,
            color: A.textDim,
            fontSize: 12,
            fontWeight: 700,
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span>
            <span style={{ fontFamily: MONO, marginRight: 6, color: A.textMuted }}>{changesOpen ? "▾" : "▸"}</span>
            What Changed Today
            <span style={{ fontWeight: 400, fontSize: 11, color: A.textMuted, marginLeft: 8 }}>
              Layer status flips, emerging movers &amp; index moves
            </span>
          </span>
          <span style={{ fontFamily: MONO, fontSize: 10.5, color: A.textMuted }}>
            {changesOpen ? "Hide" : "Show"}
          </span>
        </button>
        {changesOpen && (
          <div style={{ marginTop: -1 }}>
            <ChangesPanel
              A={A}
              layers={props.layers}
              themes={props.themes}
              bars={props.idxBars || {}}
              liveQuotes={props.indexQuotes}
              date={rotDate}
              onTicker={props.onTicker}
              onLayer={props.onLayer}
              onTheme={props.onTheme}
            />
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <style>{`
        .tp-brief-split-wrap { container-type: inline-size; container-name: tp-brief-split; width: 100%; }
        .tp-brief-split-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: start; }
        .tp-brief-split-left, .tp-brief-split-right { min-width: 0; }
        @container tp-brief-split (min-width: 700px) {
          .tp-brief-split-grid { grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr); }
          .tp-brief-split-right { position: sticky; top: 96px; max-height: calc(100vh - 108px); overflow-y: auto; padding-right: 2px; }
        }
      `}</style>
      <div
        role="navigation"
        aria-label="Brief workspace"
        style={{
          position: "sticky",
          top: 48,
          zIndex: 20,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          padding: "6px 10px",
          marginBottom: 10,
          background: A.bgCardGlass || A.bgCard,
          backdropFilter: "blur(10px)",
          WebkitBackdropFilter: "blur(10px)",
          border: `1px solid ${A.border}`,
          borderBottom: `1px solid ${A.borderLight || A.border}`,
          borderRadius: 8,
          boxShadow: A.shadow,
        }}
      >
        {/* Persisted sub-tabs: Live Brief | Split | Theme Rotation */}
        <div
          role="tablist"
          aria-label="Brief views"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            flexWrap: "wrap",
          }}
        >
          {subtabs.map((t) => {
            const active = subtab === t.id;
            const shortDate = fmtShortIsoDate(t.date);
            const isStale = Boolean(datesDiffer && t.date && newestDate && t.date < newestDate);
            const amber = A.yellow || "#f59e0b";
            return (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={active}
                title={
                  isStale
                    ? `${t.tip} (older than latest ${newestDate})`
                    : t.tip
                }
                onClick={() => pickSubtab(t.id)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  background: active ? `${t.accent}20` : "transparent",
                  border: `1px solid ${active ? t.accent : A.border}`,
                  color: active ? t.accent : A.textDim,
                  borderRadius: 6,
                  padding: "4px 10px",
                  fontSize: 11.5,
                  fontWeight: active ? 700 : 600,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  transition: "background 0.15s, border-color 0.15s, color 0.15s",
                }}
              >
                <span>{t.label}</span>
                {datesDiffer && shortDate && (
                  <span
                    style={{
                      fontFamily: MONO,
                      fontSize: 9.5,
                      fontWeight: 700,
                      padding: "0.5px 5px",
                      borderRadius: 4,
                      color: isStale ? amber : (active ? t.accent : A.textMuted),
                      background: isStale ? `${amber}1f` : (active ? `${t.accent}18` : A.bgRow || A.bg),
                      border: `1px solid ${isStale ? `${amber}66` : (active ? `${t.accent}55` : A.border)}`,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {shortDate}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Section quick-jump pills on Live Brief & Split + Chart toggle in Split */}
        {(subtab === "live" || subtab === "split") && (
          <div style={{ display: "flex", alignItems: "center", gap: 4, overflowX: "auto", flexWrap: "nowrap", minWidth: 0 }}>
            {liveJumpSections.map((s) => {
              const active = activeSec === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => jumpTo(s)}
                  style={{
                    background: active ? A.glowGreen : "transparent",
                    border: `1px solid ${active ? A.green : "transparent"}`,
                    color: active ? A.green : A.textMuted,
                    borderRadius: 6,
                    padding: "2.5px 8px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                    fontVariantNumeric: "tabular-nums",
                    transition: "background 0.15s, border-color 0.15s, color 0.15s",
                  }}
                >
                  {s.label}
                </button>
              );
            })}
            {subtab === "split" && props.onToggleSplitChart && (
              <button
                type="button"
                onClick={() => props.onToggleSplitChart(!props.splitChartOpen)}
                title={props.splitChartOpen ? "Hide side chart for full-width Breakouts + Rotation split" : "Show side chart pane"}
                style={{
                  marginLeft: 4,
                  background: props.splitChartOpen ? "rgba(34,197,94,0.14)" : "transparent",
                  border: `1px solid ${props.splitChartOpen ? A.green : A.border}`,
                  color: props.splitChartOpen ? A.green : A.textDim,
                  borderRadius: 6,
                  padding: "2.5px 8px",
                  fontSize: 10.5,
                  fontWeight: 700,
                  fontFamily: MONO,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                {props.splitChartOpen ? `📈 ${props.chartTicker || "Chart"} ✕` : "📈 Show Chart"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Unified Live Brief: Live Tape + Movers + collapsible Desk Notes */}
      {subtab === "live" && (
        <div role="tabpanel" aria-label="Live Brief">
          {renderLiveBriefContent()}
        </div>
      )}

      {/* Split View: Breakouts & Live Brief (left) + Theme Rotation (right, sticky on desktop, auto-stacks on narrow screens) */}
      {subtab === "split" && (
        <div role="tabpanel" aria-label="Split View — Breakouts and Theme Rotation" className="tp-brief-split-wrap">
          <div className="tp-brief-split-grid">
            <div className="tp-brief-split-left">
              {renderLiveBriefContent()}
            </div>
            <div className="tp-brief-split-right">
              {renderRotationContent()}
            </div>
          </div>
        </div>
      )}

      {subtab === "rotation" && (
        <div role="tabpanel" aria-label="Theme Rotation">
          {renderRotationContent()}
        </div>
      )}
    </>
  );
}

export default BriefPanel;
