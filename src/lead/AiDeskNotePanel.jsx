import { MONO } from "./core.jsx";

const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

function formatAge(ts) {
  if (!ts) return "";
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return "just now";
  if (mins === 1) return "1m ago";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  try {
    return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  } catch {
    return `${hrs}h ago`;
  }
}

/**
 * Shared AI Trading Desk Note display for Gemini 2.5 Flash + Google Search grounded synthesis.
 * - compact=true (Written Brief): renders Macro Takeaway + Top 3 Standouts/Risks + Sources
 *   (because Written Brief already renders the Theme Cluster cards right below with AI Why inline).
 * - compact=false (Breakouts Drawer): renders full Desk Note including per-theme cluster cards.
 */
export default function AiDeskNotePanel({
  A,
  data,
  usage = null,
  locked = false,
  loading,
  error,
  updatedAt,
  compact = false,
  paper = false,
  clustersMeta = null,
  onTicker,
  onThemeClick,
  activeTheme = null,
  onRefresh,
  onClose,
}) {
  if (!loading && !error && !data) return null;

  const T = paper
    ? {
        bg: "#ffffff",
        cardBg: "#f9f8f4",
        hoverBg: "#eff6ff",
        border: "#cbd5e1",
        panelBorder: "#0a3970",
        panelBg: "#f8fafc",
        text: "#0f172a",
        textDim: "#334155",
        textMuted: "#64748b",
        accent: "#0a3970",
        cyan: "#0369a1",
        green: "#15803d",
        red: "#b91c1c",
        amber: "#b45309",
      }
    : {
        bg: A.bg,
        cardBg: A.bgCard,
        hoverBg: A.bgHover,
        border: A.border,
        panelBorder: "rgba(168,85,247,0.34)",
        panelBg: "linear-gradient(135deg, rgba(168,85,247,0.08) 0%, rgba(56,189,248,0.05) 100%)",
        text: A.text,
        textDim: A.textDim,
        textMuted: A.textMuted,
        accent: "#c084fc",
        cyan: A.cyan,
        green: A.green,
        red: A.red,
        amber: "#f59e0b",
      };

  const metaByTheme = new Map();
  if (Array.isArray(clustersMeta)) {
    for (const c of clustersMeta) {
      if (c?.theme) metaByTheme.set(c.theme.toLowerCase(), c);
    }
  }

  return (
    <div
      style={{
        marginBottom: 10,
        padding: "10px 12px",
        borderRadius: paper ? 4 : 8,
        background: T.panelBg,
        border: `1px solid ${T.panelBorder}`,
      }}
    >
      {/* Header strip */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: data || error ? 7 : 0 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, fontWeight: 800, color: T.accent, letterSpacing: 0.2 }}>
            ✨ AI Desk Note
          </span>
          {data?.model && (
            <span style={{ fontFamily: MONO, fontSize: 9.5, color: T.textMuted }}>
              {data.model} · {data.grounded === false ? "Live headline synthesis" : "Google Search grounded"}
            </span>
          )}
          {updatedAt && !loading && (
            <span style={{ fontFamily: MONO, fontSize: 9.5, color: T.textMuted }}>
              · saved {formatAge(updatedAt)}
            </span>
          )}
          {usage && (
            <span
              title={`${usage.used} of ${usage.limit} daily Analyze Why runs used today (ET) · resets at midnight ET`}
              style={{
                fontFamily: MONO,
                fontSize: 9.5,
                fontWeight: 700,
                color: locked ? T.amber : T.textMuted,
              }}
            >
              · {locked ? `🔒 ${usage.used}/${usage.limit} today` : `${usage.remaining}/${usage.limit} left today`}
            </span>
          )}
          {loading && (
            <span style={{ fontFamily: MONO, fontSize: 10.5, color: T.cyan }}>
              Searching live news &amp; catalysts…
            </span>
          )}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          {onRefresh && (
            <button
              type="button"
              disabled={loading || locked}
              onClick={onRefresh}
              title={locked
                ? `Daily lockout active (${usage?.used ?? 3}/${usage?.limit ?? 3} runs used today) — resets at midnight ET`
                : `Run a fresh Gemini web-grounded analysis (${usage ? `${usage.remaining}/${usage.limit} runs left today` : "replaces saved note"})`}
              style={{
                background: locked ? "rgba(245,158,11,0.1)" : "transparent",
                border: `1px solid ${locked ? "rgba(245,158,11,0.4)" : T.border}`,
                color: locked ? T.amber : loading ? T.textMuted : T.textDim,
                borderRadius: 5,
                padding: "2px 7px",
                fontSize: 10,
                fontWeight: 600,
                cursor: locked ? "not-allowed" : loading ? "wait" : "pointer",
                opacity: locked ? 0.85 : 1,
              }}
            >
              {loading
                ? "Refreshing…"
                : locked
                  ? `🔒 Locked (${usage?.used ?? 3}/${usage?.limit ?? 3})`
                  : `↻ Refresh${usage ? ` (${usage.remaining} left)` : ""}`}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Hide AI Desk Note drawer"
              style={{
                background: "none",
                border: "none",
                color: T.textMuted,
                cursor: "pointer",
                fontSize: 12,
                padding: "0 4px",
              }}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          style={{
            fontSize: 11,
            color: T.amber,
            background: "rgba(251,191,36,0.08)",
            border: "1px solid rgba(251,191,36,0.3)",
            borderRadius: 6,
            padding: "6px 9px",
            lineHeight: 1.45,
          }}
        >
          {error}
        </div>
      )}

      {data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {/* 1. Macro Rotation Takeaway */}
          {data.macroTakeaway && (
            <div style={{ fontSize: 12, color: T.text, lineHeight: 1.45 }}>
              <strong style={{ color: T.cyan, fontSize: 10.5, fontFamily: MONO, letterSpacing: 0.3, marginRight: 6 }}>
                MACRO:
              </strong>
              {data.macroTakeaway}
            </div>
          )}

          {/* 2. Per-Theme Grounded "Why?" Cards (shown in full drawer mode) */}
          {!compact && Array.isArray(data.themes) && data.themes.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 7 }}>
              {data.themes.map((t) => {
                const meta = metaByTheme.get(String(t.theme || "").toLowerCase());
                const focused = activeTheme && activeTheme === t.theme;
                return (
                  <div
                    key={t.theme}
                    style={{
                      padding: "7px 9px",
                      borderRadius: paper ? 4 : 7,
                      background: focused ? T.hoverBg : T.bg,
                      border: `1px solid ${focused ? T.cyan : T.border}`,
                      borderLeft: `3px solid ${meta?.aPlusCount > 0 ? T.green : T.accent}`,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => onThemeClick && onThemeClick(t.theme)}
                        title={onThemeClick ? `Click to filter sheet to ${t.theme}` : undefined}
                        style={{
                          background: "none",
                          border: "none",
                          padding: 0,
                          cursor: onThemeClick ? "pointer" : "default",
                          color: T.text,
                          fontWeight: 800,
                          fontSize: 11.5,
                          display: "inline-flex",
                          alignItems: "baseline",
                          gap: 5,
                        }}
                      >
                        <span>{t.theme}</span>
                        {meta?.count != null && (
                          <span style={{ fontFamily: MONO, fontSize: 10, color: T.textMuted, fontWeight: 700 }}>
                            {meta.count} {meta.count === 1 ? "name" : "names"}
                          </span>
                        )}
                      </button>
                      {meta?.avgChg != null && (
                        <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: meta.avgChg >= 0 ? T.green : T.red }}>
                          avg {meta.avgChg > 0 ? "+" : ""}{meta.avgChg.toFixed(1)}%
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: T.textDim, lineHeight: 1.45, marginTop: 3 }}>
                      {t.why}
                    </div>
                    {meta?.topTickers?.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 5 }}>
                        {meta.topTickers.slice(0, 4).map((tk) => (
                          <button
                            key={tk.ticker}
                            type="button"
                            onClick={() => onTicker && onTicker(tk.ticker)}
                            style={{
                              background: T.cardBg,
                              border: `1px solid ${T.border}`,
                              borderRadius: 4,
                              padding: "1px 5px",
                              fontFamily: MONO,
                              fontSize: 9.5,
                              color: T.text,
                              cursor: onTicker ? "pointer" : "default",
                            }}
                          >
                            <strong>{tk.ticker}</strong>{" "}
                            <span style={{ color: tk.grade === "A+" ? T.green : tk.grade === "A" ? T.cyan : T.amber, fontWeight: 700 }}>
                              {tk.grade}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 3. Top 3 Standouts & Risks */}
          {Array.isArray(data.standouts) && data.standouts.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {data.standouts.map((s, idx) => {
                const isRisk = s.kind === "risk";
                const accent = isRisk ? T.amber : T.green;
                return (
                  <div
                    key={`${s.ticker}-${idx}`}
                    style={{
                      display: "flex",
                      alignItems: "baseline",
                      gap: 7,
                      fontSize: 11,
                      lineHeight: 1.4,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: MONO,
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: isRisk ? "rgba(245,158,11,0.16)" : "rgba(34,197,94,0.16)",
                        color: accent,
                        border: `1px solid ${accent}66`,
                        flexShrink: 0,
                      }}
                    >
                      {isRisk ? "⚠ RISK" : "★ LEAD"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onTicker && onTicker(s.ticker)}
                      style={{
                        background: "none",
                        border: "none",
                        padding: 0,
                        fontFamily: MONO,
                        fontWeight: 800,
                        fontSize: 11.5,
                        color: T.text,
                        cursor: onTicker ? "pointer" : "default",
                        flexShrink: 0,
                      }}
                    >
                      {s.ticker}
                    </button>
                    <span style={{ color: T.textDim }}>{s.note}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* 4. Grounded Web Sources */}
          {Array.isArray(data.sources) && data.sources.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, paddingTop: 4, borderTop: `1px solid ${T.border}` }}>
              <span style={{ fontSize: 9.5, fontFamily: MONO, fontWeight: 700, color: T.textMuted }}>
                SOURCES:
              </span>
              {data.sources.slice(0, 6).map((src, i) => {
                const href = safeUrl(src?.url);
                if (!href) return null;
                return (
                  <a
                    key={`${href}-${i}`}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={src.title || href}
                    style={{
                      fontSize: 10,
                      color: T.cyan,
                      background: T.bg,
                      border: `1px solid ${T.border}`,
                      borderRadius: 4,
                      padding: "1px 6px",
                      textDecoration: "none",
                      maxWidth: 200,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {src.host || src.title}
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
