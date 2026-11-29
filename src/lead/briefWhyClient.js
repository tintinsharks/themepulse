// Shared on-demand client + persistent synced store for GET/POST /api/brief-why.
// Persists the latest AI Desk Note + all 50 mover 1-liners indefinitely (both in
// Upstash Redis on the server and in localStorage) until the next explicit refresh,
// and tracks the strict 3-runs-per-ET-day lockout.

import { useCallback, useEffect, useState } from "react";
import { authFetch } from "../utils.js";

export const BRIEF_WHY_CACHE_KEY = "tp-brief-why-cache-v1";
export const BRIEF_WHY_USAGE_KEY = "tp-brief-why-usage-v1";
export const BRIEF_WHY_SYNC_EVENT = "tp-brief-why-sync";
export const BRIEF_WHY_DAILY_LIMIT = 3;

export function getLocalEtDate(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function defaultUsage(now = new Date()) {
  return {
    date: getLocalEtDate(now),
    used: 0,
    limit: BRIEF_WHY_DAILY_LIMIT,
    remaining: BRIEF_WHY_DAILY_LIMIT,
  };
}

export function readBriefWhyCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(BRIEF_WHY_CACHE_KEY) || "null");
    if (!raw || typeof raw !== "object" || !raw.data || typeof raw.ts !== "number") return null;
    return raw;
  } catch {
    return null;
  }
}

export function readBriefWhyUsage(now = new Date()) {
  const today = getLocalEtDate(now);
  try {
    const raw = JSON.parse(localStorage.getItem(BRIEF_WHY_USAGE_KEY) || "null");
    if (raw && typeof raw === "object" && raw.date === today && typeof raw.used === "number") {
      const limit = typeof raw.limit === "number" && raw.limit > 0 ? raw.limit : BRIEF_WHY_DAILY_LIMIT;
      const used = Math.max(0, Math.floor(raw.used));
      return { date: today, used, limit, remaining: Math.max(0, limit - used) };
    }
  } catch { /* ignore */ }
  return defaultUsage(now);
}

export function writeBriefWhyUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const limit = typeof usage.limit === "number" && usage.limit > 0 ? usage.limit : BRIEF_WHY_DAILY_LIMIT;
  const used = Math.max(0, Math.floor(Number(usage.used) || 0));
  const clean = {
    date: typeof usage.date === "string" && usage.date ? usage.date : getLocalEtDate(),
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
  try {
    localStorage.setItem(BRIEF_WHY_USAGE_KEY, JSON.stringify(clean));
  } catch { /* ignore */ }
  return clean;
}

export function writeBriefWhyCache(data, { nowMs = Date.now(), usage = null } = {}) {
  const ts = data?.generatedAt && Number.isFinite(Date.parse(data.generatedAt))
    ? Date.parse(data.generatedAt)
    : nowMs;
  const entry = { ts, data };
  try {
    localStorage.setItem(BRIEF_WHY_CACHE_KEY, JSON.stringify(entry));
  } catch { /* ignore quota / private mode */ }
  const cleanUsage = usage ? writeBriefWhyUsage(usage) : null;
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(BRIEF_WHY_SYNC_EVENT, { detail: { entry, usage: cleanUsage } }));
    }
  } catch { /* ignore */ }
  return entry;
}

export function clearBriefWhyCache() {
  try {
    localStorage.removeItem(BRIEF_WHY_CACHE_KEY);
  } catch { /* ignore */ }
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(BRIEF_WHY_SYNC_EVENT, { detail: { entry: null, usage: null } }));
    }
  } catch { /* ignore */ }
}

/**
 * Normalize a buildGoToBriefingAnalysis() result + visible ThemePulse 50 movers
 * into the compact payload accepted by POST /api/brief-why.
 */
export function buildBriefWhyPayload({
  date = "",
  session = "intraday",
  macro = null,
  analysis = null,
  pageMovers = null,
  force = false,
} = {}) {
  const clusters = (analysis?.themeClusters || []).slice(0, 6).map((c) => ({
    theme: c.theme,
    count: c.count,
    aPlusACount: c.aPlusACount,
    avgChg: c.avgChg,
    avgZvr: c.avgZvr,
    breakoutCount: c.breakoutCount,
    pp2Count: c.pp2Count,
    rotationStatus: c.rotationStatus,
    rankNow: c.rankNow,
    subLayers: (c.subLayers || []).slice(0, 3),
    topTickers: (c.topTickers || []).slice(0, 5),
    catalysts: (c.catalysts || []).slice(0, 2).map((h) => ({ ticker: h.ticker, title: h.title })),
  }));

  const topLeaders = (analysis?.leaders || []).slice(0, 8).map((m) => ({
    ticker: m.ticker,
    grade: m.grade,
    aPlusScore: m.aPlusScore,
    theme: m.theme,
    layer: m.layer,
    chg: m.chg,
    zvr: m.zvr,
    cr: m.cr,
    rs: m.rs,
    ppCount: m.ppCount,
    earningsDays: m.earningsDays,
    topHeadline: m.topHeadline || null,
  }));

  const cleanPageMovers = Array.isArray(pageMovers)
    ? pageMovers.slice(0, 50).map((m) => ({
        ticker: m.ticker,
        company: m.company || "",
        theme: m.theme || "",
        layer: m.layerName || m.layer || "",
        chg: m.chg ?? null,
        zvr: m.zvr ?? null,
        rs: m.rsRank ?? m.rs ?? null,
        earningsDays: m.earningsDays ?? null,
        topHeadline: m.topHeadline || null,
      })).filter((m) => m.ticker)
    : [];

  return {
    date,
    session,
    macro,
    clusters,
    topLeaders,
    pageMovers: cleanPageMovers,
    force: Boolean(force),
  };
}

export function useBriefWhy() {
  const [entry, setEntry] = useState(() => readBriefWhyCache());
  const [usage, setUsage] = useState(() => readBriefWhyUsage());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Hydrate server-persisted analysis + authoritative daily usage count on mount
  useEffect(() => {
    let alive = true;
    authFetch("/api/brief-why", { method: "GET", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!alive || !json?.ok) return;
        if (json.usage) {
          const cleanU = writeBriefWhyUsage(json.usage);
          if (cleanU) setUsage(cleanU);
        }
        if (json.data) {
          const serverTs = json.data.generatedAt ? Date.parse(json.data.generatedAt) : Date.now();
          const local = readBriefWhyCache();
          if (!local || (Number.isFinite(serverTs) && serverTs >= (local.ts || 0))) {
            const saved = writeBriefWhyCache(json.data, { nowMs: serverTs || Date.now(), usage: json.usage || null });
            setEntry(saved);
          }
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onSync = (e) => {
      const det = e?.detail;
      if (det && "entry" in det) {
        setEntry(det.entry || null);
        if (det.usage) setUsage(det.usage);
        if (det.entry) setError(null);
      }
    };
    const onStorage = (e) => {
      if (e.key === BRIEF_WHY_CACHE_KEY) setEntry(readBriefWhyCache());
      if (e.key === BRIEF_WHY_USAGE_KEY) setUsage(readBriefWhyUsage());
    };
    window.addEventListener(BRIEF_WHY_SYNC_EVENT, onSync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BRIEF_WHY_SYNC_EVENT, onSync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const run = useCallback(async (params) => {
    const payload = params?.clusters ? params : buildBriefWhyPayload(params);
    if (!payload.clusters?.length) {
      setError("No matched theme clusters on screen to analyze.");
      return null;
    }
    setLoading(true);
    setError(null);
    try {
      const resp = await authFetch("/api/brief-why", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await resp.json().catch(() => null);
      if (json?.usage) {
        const cleanU = writeBriefWhyUsage(json.usage);
        if (cleanU) setUsage(cleanU);
      }
      if (!resp.ok || !json?.ok) {
        if (json?.data) {
          const saved = writeBriefWhyCache(json.data, { usage: json.usage || null });
          setEntry(saved);
        }
        const msg = json?.message || (resp.status === 401
          ? "Sign in with your ThemePulse PIN to run AI analysis."
          : `AI analysis failed (${resp.status}).`);
        setError(msg);
        return null;
      }
      const saved = writeBriefWhyCache(json, { usage: json.usage || null });
      setEntry(saved);
      return json;
    } catch {
      setError("Network error contacting /api/brief-why.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const clear = useCallback(() => {
    clearBriefWhyCache();
    setEntry(null);
    setError(null);
  }, []);

  const data = entry?.data || null;
  const updatedAt = entry?.ts || null;
  const locked = (usage?.remaining ?? BRIEF_WHY_DAILY_LIMIT) <= 0;

  return { data, usage, locked, loading, error, updatedAt, run, clear };
}
