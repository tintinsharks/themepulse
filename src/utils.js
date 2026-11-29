// ── Shared utility functions extracted from App.jsx ──
import { VOL_PROFILE, sessionElapsedFrac, volProfileFracAt } from "./lead/math.js";

/** Return a Date object representing the current time in US Eastern timezone */
export function getETNow() {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
}

/** Count weekday sessions strictly after YYYY-MM-DD up through nowEt's date */
export function pipelineAgeWeekdays(dateStr, nowEt = getETNow()) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d));
  const end = new Date(Date.UTC(nowEt.getFullYear(), nowEt.getMonth(), nowEt.getDate()));
  if (cur >= end) return 0;
  let weekdays = 0;
  while (cur < end) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const dow = cur.getUTCDay();
    if (dow !== 0 && dow !== 6) weekdays++;
  }
  return weekdays;
}

/** True when pipeline data is > 2 weekday sessions behind (tolerates weekends + 1-day holidays) */
export function isPipelineStale(dateStr, nowEt = getETNow()) {
  const age = pipelineAgeWeekdays(dateStr, nowEt);
  return age != null && age > 2;
}

/** Grade color map: A+ (dark green) through G (dark red) */
export const GRADE_COLORS = {
  "A+":"#1B7A2B","A":"#2E8B3C","A-":"#44A04D",
  "B+":"#5CB85C","B":"#78C878","B-":"#93D893",
  "C+":"#B0E8B0","C":"#CCF2CC","C-":"#E8F8E8",
  "D+":"#e5e5e5","D":"#FFF0F0","D-":"#FFE0E0",
  "E+":"#FFCECE","E":"#FFBABA","E-":"#FFA5A5",
  "F+":"#FF8C8C","F":"#FF7070","F-":"#FF5050",
  "G+":"#FF3030","G":"#E01010",
};

// ── Projected EOD RVol (Zanger-style volume signal) ──
// Delegates to the single canonical intraday U-profile in ./lead/math.js
// (VOL_PROFILE / sessionElapsedFrac) so UI, scanner, and API stay in lockstep.
export const _volCurve = VOL_PROFILE;

export function _cumVolFrac(mins) {
  return volProfileFracAt(mins);
}

export function projectedRVol(rv, now = new Date()) {
  if (!rv || rv <= 0) return rv || 0;
  const frac = sessionElapsedFrac(now);
  return frac > 0 && frac < 1 ? rv / frac : rv;
}

/** Determine RS/TS quadrant from weekly/monthly scores */
export function getQuad(wrs, mrs) {
  if (wrs >= 50 && mrs >= 50) return "STRONG";
  if (wrs >= 50) return "IMPROVING";
  if (mrs >= 50) return "WEAKENING";
  return "WEAK";
}

/** Scroll a row into view WITHOUT scrolling the page. Walks up to the
 * first scrollable ancestor (overflow auto/scroll with actual overflow)
 * and adjusts its scrollTop only. Native scrollIntoView bubbles to the
 * document, which yanks the whole page when multiple scrollers nest. */
export function scrollRowIntoScroller(row) {
  if (!row) return;
  let scroller = row.parentElement;
  while (scroller && scroller !== document.body) {
    const s = getComputedStyle(scroller);
    const canScroll = /(auto|scroll)/.test(s.overflowY) && scroller.scrollHeight > scroller.clientHeight;
    if (canScroll) break;
    scroller = scroller.parentElement;
  }
  if (!scroller || scroller === document.body) return;
  const rowRect = row.getBoundingClientRect();
  const contRect = scroller.getBoundingClientRect();
  if (rowRect.top < contRect.top) {
    scroller.scrollTop += rowRect.top - contRect.top;
  } else if (rowRect.bottom > contRect.bottom) {
    scroller.scrollTop += rowRect.bottom - contRect.bottom;
  }
}

/** Quadrant color palette */
export const QC = {
  STRONG: { bg: "#064e3b", text: "#4aad8c", tag: "#059669" },
  IMPROVING: { bg: "#422006", text: "#fcd34d", tag: "#d97706" },
  WEAKENING: { bg: "#431407", text: "#fdba74", tag: "#ea580c" },
  WEAK: { bg: "#450a0a", text: "#fca5a5", tag: "#dc2626" },
};

// ── PIN write-auth token helpers (shared by App.jsx & src/lead/core.jsx) ──
const AUTH_TOKEN_KEY = "tp-auth-token";
export function getAuthToken() {
  try { return localStorage.getItem(AUTH_TOKEN_KEY) || ""; } catch { return ""; }
}
export function setAuthToken(tok) {
  try {
    if (tok) localStorage.setItem(AUTH_TOKEN_KEY, tok);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {}
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("tp-auth-changed", { detail: { unlocked: Boolean(tok) } }));
    }
  } catch {}
}
export function authHeaders(extra = {}) {
  const tok = getAuthToken();
  return tok ? { ...extra, Authorization: `Bearer ${tok}` } : extra;
}
export function notifyAuthRequired() {
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("tp-auth-required"));
  } catch {}
}
export async function authFetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: authHeaders(opts.headers || {}) });
  if (r.status === 401) {
    setAuthToken("");
    notifyAuthRequired();
  }
  return r;
}
