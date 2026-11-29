// Pure helpers for highlighting, counting, filtering, and grouping flagged
// tickers across the Execution Cockpit (Focus, Flagged, Lists, Alerts, Journal).

export const COCKPIT_FLAG_COLORS = ["red", "blue", "gold"];

export const COCKPIT_FLAG_LABELS = {
  red: "Red",
  blue: "Blue",
  gold: "Gold",
};

/**
 * Returns the normalized flag color ("red" | "blue" | "gold") for a ticker, or null.
 */
export function getFlagColor(flags, ticker) {
  if (!flags || !ticker) return null;
  const c = flags[ticker]?.c;
  return COCKPIT_FLAG_COLORS.includes(c) ? c : null;
}

/**
 * Summarizes flag counts across either an explicit ticker list or the entire flags map.
 */
export function summarizeFlagCounts(flags, tickers = null) {
  const counts = { total: 0, red: 0, blue: 0, gold: 0, unflagged: 0 };
  if (Array.isArray(tickers)) {
    const seen = new Set();
    for (const t of tickers) {
      if (!t || seen.has(t)) continue;
      seen.add(t);
      const c = getFlagColor(flags, t);
      if (c) {
        counts[c]++;
        counts.total++;
      } else {
        counts.unflagged++;
      }
    }
    return counts;
  }
  for (const [t, v] of Object.entries(flags || {})) {
    if (!t) continue;
    const c = COCKPIT_FLAG_COLORS.includes(v?.c) ? v.c : null;
    if (c) {
      counts[c]++;
      counts.total++;
    }
  }
  return counts;
}

/**
 * Filters a list of items by flag filter:
 *   null | "all"      -> keep all
 *   "flagged"         -> keep any flagged ticker
 *   "unflagged"       -> keep unflagged tickers
 *   "red"|"blue"|"gold" -> keep tickers with that exact color
 */
export function filterByFlag(items, flags, filter, getTicker = (x) => x) {
  const arr = Array.isArray(items) ? items : [];
  if (!filter || filter === "all") return arr;
  if (filter === "flagged") {
    return arr.filter((item) => getFlagColor(flags, getTicker(item)) != null);
  }
  if (filter === "unflagged") {
    return arr.filter((item) => getFlagColor(flags, getTicker(item)) == null);
  }
  if (COCKPIT_FLAG_COLORS.includes(filter)) {
    return arr.filter((item) => getFlagColor(flags, getTicker(item)) === filter);
  }
  return arr;
}

/**
 * Groups rows by flag color in canonical COCKPIT_FLAG_COLORS order, skipping empty colors.
 * Computes average day change (`avgChg`) for each bucket when numeric `chg` is present.
 */
export function groupByFlagColor(rows, getColor = (r) => r?.c) {
  const buckets = new Map(COCKPIT_FLAG_COLORS.map((c) => [c, []]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const c = getColor(row);
    if (buckets.has(c)) buckets.get(c).push(row);
  }
  const out = [];
  for (const color of COCKPIT_FLAG_COLORS) {
    const groupRows = buckets.get(color);
    if (!groupRows || !groupRows.length) continue;
    let sumChg = 0;
    let nChg = 0;
    for (const r of groupRows) {
      if (typeof r?.chg === "number" && Number.isFinite(r.chg)) {
        sumChg += r.chg;
        nChg++;
      }
    }
    out.push({
      color,
      label: COCKPIT_FLAG_LABELS[color],
      rows: groupRows,
      count: groupRows.length,
      avgChg: nChg > 0 ? +(sumChg / nChg).toFixed(2) : null,
    });
  }
  return out;
}

function withHexAlpha(color, hexAlpha) {
  if (!color || typeof color !== "string") return "transparent";
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return `${color}${hexAlpha}`;
  return color;
}

/**
 * Produces consistent row background tint + left color accent stripe for flagged rows,
 * preserving active-row emphasis without washing out the flag color.
 */
export function flagRowHighlight(colorHex, { selected = false, selectedAccent = null, hoverBg = null } = {}) {
  if (colorHex) {
    return {
      background: withHexAlpha(colorHex, selected ? "29" : "15"),
      boxShadow: `inset ${selected ? 4 : 3}px 0 0 ${colorHex}`,
    };
  }
  return {
    background: selected ? (hoverBg || "transparent") : "transparent",
    boxShadow: selected && selectedAccent ? `inset 2px 0 0 ${selectedAccent}` : "none",
  };
}

/**
 * Safely resolves a display string for a stock's layer/theme label.
 * Handles tickerLayer entries as well as dashboard_data.json's `stock.themes`
 * array where items are `{ theme, subtheme }` objects (never returning an object).
 */
export function resolveLayerName(layerObj, stock) {
  if (typeof layerObj?.name === "string" && layerObj.name.trim()) return layerObj.name.trim();
  const firstTheme = Array.isArray(stock?.themes) ? stock.themes[0] : null;
  if (typeof firstTheme === "string" && firstTheme.trim()) return firstTheme.trim();
  if (firstTheme && typeof firstTheme === "object") {
    const label = firstTheme.subtheme || firstTheme.theme || firstTheme.name;
    if (typeof label === "string" && label.trim()) return label.trim();
  }
  if (typeof stock?.industry === "string" && stock.industry.trim()) return stock.industry.trim();
  return null;
}
