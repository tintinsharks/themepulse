// ──────────────────────────────────────────────────────────────────────────
// CommandPalette — Keyboard-driven Cmd/Ctrl+K quick switcher for tickers,
// top-level views, and cockpit/theme actions (ARIA Dark & Light themed).
// ──────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FONT_MONO, FONT_SANS } from "../styles.js";
import { rankPaletteItems } from "./commandPaletteMath.js";

export { rankPaletteItems } from "./commandPaletteMath.js";

const TICKER_FALLBACK_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;

function fmtChg(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

export function CommandPalette({
  open = false,
  onClose,
  ARIA,
  themeMode = "dark",
  stocks = [],
  actions = [],
  onSelectTicker,
}) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const items = useMemo(
    () => rankPaletteItems(query, { stocks, actions, limit: 24 }),
    [query, stocks, actions]
  );

  // If user typed a valid ticker not in the pipeline universe (e.g. brand-new IPO),
  // allow jumping straight to its chart on Enter.
  const directTickerFallback = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q || items.length > 0 || !TICKER_FALLBACK_RE.test(q)) return null;
    return {
      id: `direct:${q}`,
      itemType: "stock",
      ticker: q,
      company: "Jump directly to live chart",
      rs: null,
      chg: null,
      matchType: "direct",
    };
  }, [query, items.length]);

  const renderedItems = useMemo(
    () => (directTickerFallback ? [directTickerFallback] : items),
    [items, directTickerFallback]
  );

  // Reset search & focus input whenever palette opens
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Keep activeIdx clamped when query filters list shorter
  useEffect(() => {
    setActiveIdx((prev) => {
      if (renderedItems.length === 0) return 0;
      return prev >= renderedItems.length ? 0 : prev;
    });
  }, [renderedItems.length]);

  // Keep active row scrolled into view
  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-palette-idx="${activeIdx}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIdx]);

  const executeItem = useCallback((item) => {
    if (!item) return;
    onClose?.();
    if (item.itemType === "stock") {
      onSelectTicker?.(item.ticker);
    } else if (typeof item.run === "function") {
      item.run();
    }
  }, [onClose, onSelectTicker]);

  // Capture Escape / Arrow / Enter while open so background listeners don't fight
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) => (renderedItems.length ? (prev + 1) % renderedItems.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((prev) => (renderedItems.length ? (prev - 1 + renderedItems.length) % renderedItems.length : 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const picked = renderedItems[activeIdx] || renderedItems[0];
        if (picked) executeItem(picked);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, renderedItems, activeIdx, executeItem, onClose]);

  if (!open) return null;

  const isLight = themeMode === "light";
  const stockCount = Array.isArray(stocks) ? stocks.length : Object.keys(stocks || {}).length;
  const rsColor = (rs) => (
    rs == null ? ARIA.textMuted
      : rs >= 90 ? ARIA.green
        : rs >= 70 ? ARIA.cyan
          : ARIA.textDim
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ThemePulse Command Palette"
      onClick={() => onClose?.()}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "11vh",
        paddingLeft: 12,
        paddingRight: 12,
        background: isLight ? "rgba(15, 23, 42, 0.34)" : "rgba(0, 0, 0, 0.58)",
        backdropFilter: "blur(4px)",
        WebkitBackdropFilter: "blur(4px)",
        fontFamily: FONT_SANS,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(590px, 94vw)",
          maxHeight: "74vh",
          display: "flex",
          flexDirection: "column",
          background: ARIA.bgCard,
          color: ARIA.text,
          border: `1px solid ${ARIA.borderLight || ARIA.border}`,
          borderRadius: 12,
          boxShadow: isLight
            ? "0 20px 50px rgba(15, 23, 42, 0.22)"
            : "0 24px 64px rgba(0, 0, 0, 0.65)",
          overflow: "hidden",
        }}
      >
        {/* Search Input Row */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "12px 14px",
            borderBottom: `1px solid ${ARIA.border}`,
            background: ARIA.bgCardGlass || ARIA.bgCard,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              fontFamily: FONT_MONO,
              fontSize: 13,
              fontWeight: 800,
              color: ARIA.green,
              userSelect: "none",
            }}
          >
            ⌘K
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder={`Jump to ticker (${stockCount.toLocaleString()} stocks), view, or action…`}
            aria-label="Search tickers, views, and actions"
            style={{
              flex: 1,
              minWidth: 0,
              border: "none",
              outline: "none",
              background: "transparent",
              color: ARIA.text,
              fontSize: 13.5,
              fontWeight: 500,
              fontFamily: FONT_SANS,
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActiveIdx(0);
                inputRef.current?.focus();
              }}
              title="Clear search"
              style={{
                background: "transparent",
                border: "none",
                color: ARIA.textMuted,
                cursor: "pointer",
                fontSize: 12,
                padding: "2px 4px",
              }}
            >
              ✕
            </button>
          )}
          <kbd
            style={{
              fontFamily: FONT_MONO,
              fontSize: 9.5,
              fontWeight: 700,
              color: ARIA.textMuted,
              background: ARIA.bg,
              border: `1px solid ${ARIA.border}`,
              borderRadius: 4,
              padding: "2px 5px",
            }}
          >
            ESC
          </kbd>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          role="listbox"
          aria-label="Command Palette Results"
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "6px",
          }}
        >
          {renderedItems.length === 0 ? (
            <div
              style={{
                padding: "24px 12px",
                textAlign: "center",
                color: ARIA.textMuted,
                fontSize: 12,
              }}
            >
              No matching tickers or actions for <strong style={{ color: ARIA.text }}>{query.trim()}</strong>.
            </div>
          ) : (
            renderedItems.map((item, idx) => {
              const isSelected = idx === activeIdx;
              const isStock = item.itemType === "stock";
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-palette-idx={idx}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => executeItem(item)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: `1px solid ${isSelected ? (isStock ? ARIA.green : ARIA.cyan) : "transparent"}`,
                    background: isSelected ? ARIA.bgHover : "transparent",
                    color: ARIA.text,
                    cursor: "pointer",
                    textAlign: "left",
                    fontFamily: FONT_SANS,
                    transition: "background-color 80ms ease",
                  }}
                >
                  {isStock ? (
                    <>
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                        <span
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: 12.5,
                            fontWeight: 800,
                            color: isSelected ? ARIA.green : ARIA.text,
                            minWidth: 56,
                            flexShrink: 0,
                          }}
                        >
                          {item.ticker}
                        </span>
                        <span
                          style={{
                            fontSize: 12,
                            color: ARIA.textDim,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.company || item.sector || "Equity"}
                        </span>
                      </div>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexShrink: 0, fontFamily: FONT_MONO, fontSize: 11 }}>
                        {item.rs != null && (
                          <span style={{ color: rsColor(item.rs), fontWeight: item.rs >= 90 ? 800 : 600 }}>
                            RS {Math.round(item.rs)}
                          </span>
                        )}
                        <span
                          style={{
                            minWidth: 50,
                            textAlign: "right",
                            fontWeight: 700,
                            color: item.chg == null ? ARIA.textMuted : item.chg >= 0 ? ARIA.green : ARIA.red,
                          }}
                        >
                          {fmtChg(item.chg)}
                        </span>
                        {isSelected && (
                          <span style={{ fontSize: 10, color: ARIA.textMuted }}>↵</span>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                        <span
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: 9.5,
                            fontWeight: 800,
                            letterSpacing: 0.4,
                            padding: "2px 6px",
                            borderRadius: 4,
                            flexShrink: 0,
                            color: item.kind === "view" ? ARIA.green : ARIA.cyan,
                            background: item.kind === "view"
                              ? (ARIA.glowGreen || "rgba(52,211,153,0.14)")
                              : "rgba(34,211,238,0.14)",
                            border: `1px solid ${item.kind === "view" ? `${ARIA.green}55` : `${ARIA.cyan}55`}`,
                          }}
                        >
                          {item.kind === "view" ? "VIEW" : "ACTION"}
                        </span>
                        <span style={{ fontSize: 12.5, fontWeight: 700, color: ARIA.text, whiteSpace: "nowrap" }}>
                          {item.label}
                        </span>
                        {item.subtitle && (
                          <span
                            style={{
                              fontSize: 11,
                              color: ARIA.textMuted,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {item.subtitle}
                          </span>
                        )}
                      </div>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, fontFamily: FONT_MONO, fontSize: 10 }}>
                        {item.active && (
                          <span style={{ color: ARIA.green, fontWeight: 700 }}>ACTIVE</span>
                        )}
                        {isSelected && (
                          <span style={{ color: ARIA.textMuted }}>↵</span>
                        )}
                      </div>
                    </>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hint Strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "6px 12px",
            borderTop: `1px solid ${ARIA.border}`,
            background: ARIA.bg,
            fontSize: 10.5,
            fontFamily: FONT_MONO,
            color: ARIA.textMuted,
          }}
        >
          <span>↑↓ navigate · ↵ open · esc close</span>
          <span>
            {query.trim()
              ? `${renderedItems.length} result${renderedItems.length === 1 ? "" : "s"}`
              : `${actions.length} quick actions · type any ticker`}
          </span>
        </div>
      </div>
    </div>
  );
}

export default CommandPalette;
