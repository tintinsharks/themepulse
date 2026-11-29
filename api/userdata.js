// ════════════════════════════════════════════════════════════════════════════
// api/userdata.js — Server-side persistence for watchlist + portfolio + analyzed picks
// ════════════════════════════════════════════════════════════════════════════
//
// Personal-dashboard model: single-user, no auth required (URL is the
// security boundary). Stores three lists in one Upstash Redis key:
//
//   {
//     analyzedPicks: [...],   // 1-week TTL applied at read time
//     watchlist:     [...],   // persists until manually deleted
//     portfolio:     [...],   // persists until manually deleted
//     updated_at:    "ISO8601"
//   }
//
// GET   /api/userdata        → returns the full state (requires Bearer token from /api/auth)
// POST  /api/userdata {...}  → merges/persists state (requires Bearer token from /api/auth)
//
// Env vars: UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, TP_PIN, TP_SESSION_SECRET
// ════════════════════════════════════════════════════════════════════════════

import { requireAuth } from "./auth.js";
import { applyCors } from "./_lib/cors.js";
import { mergeTrades, mergeCustomAlerts } from "../src/wheelTrades.js";

const DATA_KEY = "tp_user_state";
const ANALYZED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week
const ANALYZED_MAX = 50;
const MAX_CAS_RETRIES = 3;

const CAS_SET_LUA = [
  "local cur = redis.call('GET', KEYS[1])",
  "local curRev = 0",
  "if cur then",
  "  local ok, parsed = pcall(cjson.decode, cur)",
  "  if ok and type(parsed) == 'table' and tonumber(parsed['_rev']) then",
  "    curRev = tonumber(parsed['_rev'])",
  "  end",
  "end",
  "if curRev ~= tonumber(ARGV[1]) then",
  "  return 0",
  "end",
  "redis.call('SET', KEYS[1], ARGV[2])",
  "return 1",
].join("\n");

async function redisCmd(...args) {
  const resp = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  const result = await resp.json();
  if (result.error) throw new Error(result.error);
  return result;
}

function applyAnalyzedTtl(picks) {
  if (!Array.isArray(picks)) return [];
  const cutoff = Date.now() - ANALYZED_TTL_MS;
  return picks
    .filter((p) => {
      if (!p || !p.analyzed_at) return false;
      const t = Date.parse(p.analyzed_at);
      return Number.isFinite(t) && t >= cutoff;
    })
    .slice(0, ANALYZED_MAX);
}

function emptyState() {
  return {
    _rev: 0,
    analyzedPicks: [],
    watchlist: [],
    portfolio: [],
    focus: [],
    ondeck: [],
    listOps: {},
    wheelTrades: [],
    wheelClearedAt: null,
    equityTrades: [],
    equityClearedAt: null,
    customAlerts: [],
    updated_at: null,
  };
}

const CUSTOM_ALERTS_MAX = 200;
const CUSTOM_ALERT_TYPES = new Set(["above", "below", "orh"]);

function sanitizeCustomAlerts(alerts, ops) {
  if (!Array.isArray(alerts)) return [];
  const seen = new Set();
  const out = [];
  for (const a of alerts) {
    if (!a || typeof a !== "object") continue;
    const ticker = String(a.ticker || "").trim().toUpperCase().slice(0, 12);
    if (!/^[A-Z][A-Z0-9.\-]{0,11}$/.test(ticker)) continue;
    const type = CUSTOM_ALERT_TYPES.has(a.type) ? a.type : null;
    if (!type) continue;
    const rawPrice = a.price != null && a.price !== "" ? Number(a.price) : null;
    const price = rawPrice != null && Number.isFinite(rawPrice) && rawPrice > 0
      ? Math.round(rawPrice * 100) / 100
      : null;
    if (type !== "orh" && price == null) continue;
    const id = String(a.id || `${ticker}:${type}:${price ?? "orh"}`).trim().slice(0, 64);
    if (!id || seen.has(id)) continue;
    if ((ops || {})[`alert:${id}`]?.op === "del") continue;
    seen.add(id);
    out.push({
      id,
      ticker,
      type,
      price,
      note: typeof a.note === "string" ? a.note.trim().slice(0, 140) : "",
      createdAt: typeof a.createdAt === "string" && a.createdAt ? a.createdAt : new Date().toISOString(),
    });
    if (out.length >= CUSTOM_ALERTS_MAX) break;
  }
  return out;
}

// ── Wheel closed trades ───────────────────────────────────────────────────
// Unlike the ticker lists these are records, not strings, so the LWW op log
// doesn't apply. The client unions them (see mergeTrades in wheelTrades.js)
// and posts the result; the server's job is to enforce the clear tombstone
// so a stale device can't resurrect a cleared history, mirroring how
// applyListOps is re-applied to the lists at read time.
const WHEEL_MAX = 2000;

// A clear can never be dated in the future. A future tombstone — from clock
// skew, or a client sending a day-end timestamp — would silently swallow
// every subsequent import, and because the stamp only moves forward there
// would be no way to undo it. Clamping to now both prevents that and heals a
// bad value already in storage on the next write.
function clampClear(clearedAt, nowIso = new Date().toISOString()) {
  if (!clearedAt) return null;
  return clearedAt > nowIso ? nowIso : clearedAt;
}

function applyWheelClear(trades, clearedAt) {
  if (!Array.isArray(trades)) return [];
  const effective = clampClear(clearedAt);
  const kept = effective
    ? trades.filter((t) => t && t.importedAt && t.importedAt > effective)
    : trades;
  return kept.slice(0, WHEEL_MAX);
}

const newest = (...stamps) => stamps.filter(Boolean).sort().pop() || null;

// ── LWW-element-set for the ticker lists ──────────────────────────────────
// `listOps` maps "field:TICKER" -> { op: "add"|"del", at: ISO }. Merges keep
// the NEWEST op per key and lists are filtered by it, so a stale client that
// POSTs an old list can't resurrect tickers deleted on another device.
const OPS_TTL_MS = 120 * 24 * 60 * 60 * 1000;
const OPS_MAX = 800;

function mergeListOps(a, b) {
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) {
    if (!v || !v.at) continue;
    if (!out[k] || v.at > out[k].at) out[k] = v;
  }
  const cutoff = new Date(Date.now() - OPS_TTL_MS).toISOString();
  return Object.fromEntries(
    Object.entries(out)
      .filter(([, v]) => v && v.at && v.at >= cutoff)
      .sort((x, y) => (y[1].at > x[1].at ? 1 : -1))
      .slice(0, OPS_MAX)
  );
}

function applyListOps(field, list, ops) {
  return (list || []).filter((t) => (ops || {})[`${field}:${t}`]?.op !== "del");
}

function unionTickers(a, b) {
  const out = [];
  const seen = new Set();
  for (const t of [...(a || []), ...(b || [])]) {
    if (typeof t !== "string" || !t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function mergeAnalyzedPicks(existingPicks, incomingPicks) {
  if (!Array.isArray(incomingPicks)) return applyAnalyzedTtl(existingPicks);
  const byKey = new Map();
  for (const p of [...(existingPicks || []), ...incomingPicks]) {
    if (!p || typeof p !== "object" || !p.analyzed_at) continue;
    const key = p.ticker ? String(p.ticker).toUpperCase() : `${p.symbol || ""}::${p.analyzed_at}`;
    const prev = byKey.get(key);
    if (!prev || String(p.analyzed_at) > String(prev.analyzed_at)) {
      byKey.set(key, p);
    }
  }
  const combined = [...byKey.values()].sort((a, b) =>
    String(b.analyzed_at || "").localeCompare(String(a.analyzed_at || ""))
  );
  return applyAnalyzedTtl(combined);
}

function normalizeRev(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function mergeUserState(existing, body, nowIso = new Date().toISOString()) {
  const base = { ...emptyState(), ...(existing || {}) };
  const incoming = body && typeof body === "object" ? body : {};
  const ops = mergeListOps(base.listOps, incoming.listOps);

  const pickList = (field) => {
    const raw = Array.isArray(incoming[field])
      ? unionTickers(base[field], incoming[field])
      : base[field];
    return applyListOps(field, raw, ops);
  };

  // A clear only ever moves forward, so an older client can't undo it —
  // but never past now, so it can't swallow future imports.
  const wheelClearedAt = clampClear(newest(base.wheelClearedAt, incoming.wheelClearedAt), nowIso);
  const equityClearedAt = clampClear(newest(base.equityClearedAt, incoming.equityClearedAt), nowIso);

  const mergedWheel = Array.isArray(incoming.wheelTrades)
    ? mergeTrades(base.wheelTrades || [], incoming.wheelTrades, nowIso).trades
    : (base.wheelTrades || []);
  const mergedEquity = Array.isArray(incoming.equityTrades)
    ? mergeTrades(base.equityTrades || [], incoming.equityTrades, nowIso).trades
    : (base.equityTrades || []);

  const mergedAlerts = Array.isArray(incoming.customAlerts)
    ? mergeCustomAlerts(base.customAlerts || [], incoming.customAlerts, ops)
    : sanitizeCustomAlerts(base.customAlerts, ops);

  return {
    _rev: normalizeRev(base._rev) + 1,
    wheelTrades: applyWheelClear(mergedWheel, wheelClearedAt),
    wheelClearedAt,
    equityTrades: applyWheelClear(mergedEquity, equityClearedAt),
    equityClearedAt,
    customAlerts: mergedAlerts,
    analyzedPicks: mergeAnalyzedPicks(base.analyzedPicks, incoming.analyzedPicks),
    watchlist: pickList("watchlist"),
    portfolio: pickList("portfolio"),
    focus: pickList("focus"),
    ondeck: pickList("ondeck"),
    listOps: ops,
    updated_at: nowIso,
  };
}

async function compareAndSwapState(expectedRev, serialized) {
  try {
    const res = await redisCmd("EVAL", CAS_SET_LUA, 1, DATA_KEY, String(expectedRev), serialized);
    const committed = res?.result === 1 || res?.result === "1" || res?.result === true;
    return { committed, conflict: !committed };
  } catch (err) {
    const msg = String(err?.message || "");
    if (!/unexpected redis cmd|unknown command|NOSCRIPT|not allowed/i.test(msg)) {
      throw err;
    }
    // Fallback for GET/SET-only environments: re-check _rev before SET
    const cur = await redisCmd("GET", DATA_KEY);
    let latestRev = 0;
    if (cur?.result) {
      try {
        latestRev = normalizeRev(JSON.parse(cur.result)?._rev);
      } catch { /* treat corrupt JSON as rev 0 */ }
    }
    if (latestRev !== expectedRev) {
      return { committed: false, conflict: true };
    }
    await redisCmd("SET", DATA_KEY, serialized);
    return { committed: true, conflict: false };
  }
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, POST, OPTIONS" });
  if (req.method === "OPTIONS") return res.status(200).end();

  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return res.status(500).json({
      ok: false,
      error: "Upstash not configured (set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN)",
    });
  }

  // ── Scopes: pm-movers / ah-movers — the graded movers-scan routine's
  // results (6AM premarket / 8PM after-hours). GET returns the latest blob;
  // POST (bearer RVOL_SCANNER_TOKEN, same token as the old agent-picks cron)
  // stores { date, generated_at, rows[], top_setups[] }. Piggybacked here
  // because the api/ dir is at Vercel's 12-function cap.
  // ── Scope: flags — red/blue/gold ticker flags from the LEADERS tab.
  // Stored as { TICKER: { c: "red"|"blue"|"gold"|null, at: ISO } }. POST sends
  // only the changed tickers; each merges by timestamp (latest wins), and a
  // null color is a tombstone so an unflag on one device beats an older flag
  // on another. Tombstones older than 30 days are pruned.
  if (req.query && req.query.scope === "flags") {
    const kvKey = "themepulse:flags";
    const COLORS = new Set(["red", "blue", "gold"]);
    if (!requireAuth(req, res)) return;
    try {
      const cur = await redisCmd("GET", kvKey);
      let flags = {};
      try { flags = cur.result ? JSON.parse(cur.result) : {}; } catch { flags = {}; }
      if (req.method === "GET") {
        res.setHeader("Cache-Control", "private, no-store");
        return res.status(200).json({ ok: true, flags });
      }
      if (req.method === "POST") {
        const body = (req.body && req.body.flags) || {};
        let changed = 0;
        for (const [rawT, v] of Object.entries(body)) {
          const t = String(rawT).toUpperCase().slice(0, 12);
          if (!/^[A-Z][A-Z.\-]{0,11}$/.test(t) || !v || typeof v !== "object") continue;
          const c = COLORS.has(v.c) ? v.c : null;
          const at = typeof v.at === "string" ? v.at : new Date().toISOString();
          if (!flags[t] || String(flags[t].at || "") < at) { flags[t] = { c, at }; changed++; }
        }
        const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
        for (const [t, v] of Object.entries(flags)) if (!v.c && String(v.at) < cutoff) delete flags[t];
        if (Object.keys(flags).length > 2000) return res.status(400).json({ ok: false, error: "too many flags" });
        if (changed) await redisCmd("SET", kvKey, JSON.stringify(flags));
        return res.status(200).json({ ok: true, flags });
      }
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (req.query && (req.query.scope === "pm-movers" || req.query.scope === "ah-movers")) {
    const kvKey = `themepulse:${req.query.scope}`;
    try {
      if (req.method === "GET") {
        if (!requireAuth(req, res)) return;
        res.setHeader("Cache-Control", "private, max-age=60");
        if (req.query.history) {
          const hr = await redisCmd("GET", `${kvKey}:history`);
          return res.status(200).json({ ok: true, history: hr.result ? JSON.parse(hr.result) : [] });
        }
        const r = await redisCmd("GET", kvKey);
        return res.status(200).json({ ok: true, data: r.result ? JSON.parse(r.result) : null });
      }
      if (req.method === "POST") {
        const auth = req.headers.authorization || "";
        const expected = process.env.RVOL_SCANNER_TOKEN;
        if (!expected || auth !== `Bearer ${expected}`) {
          return res.status(401).json({ ok: false, error: "unauthorized" });
        }
        const b = req.body || {};
        if (!b.date || !Array.isArray(b.rows)) {
          return res.status(400).json({ ok: false, error: "need { date, rows[] }" });
        }
        const blob = {
          date: String(b.date),
          generated_at: new Date().toISOString(),
          rows: b.rows.slice(0, 60),
          top_setups: Array.isArray(b.top_setups) ? b.top_setups.slice(0, 12) : [],
        };
        await redisCmd("SET", kvKey, JSON.stringify(blob));
        // Bank the blob into a capped per-scope history (last 30 sessions,
        // deduped by date — same-day re-pushes replace) so grade follow-
        // through can be audited later. Failures here never fail the POST.
        try {
          const histKey = `${kvKey}:history`;
          const hr = await redisCmd("GET", histKey);
          let hist = [];
          try { hist = JSON.parse(hr.result || "[]"); } catch { hist = []; }
          if (!Array.isArray(hist)) hist = [];
          hist = hist.filter((h) => h && h.date !== blob.date);
          hist.push(blob);
          hist.sort((a, b) => (a.date < b.date ? -1 : 1));
          await redisCmd("SET", histKey, JSON.stringify(hist.slice(-30)));
        } catch { /* history is best-effort */ }
        return res.status(200).json({ ok: true, count: blob.rows.length });
      }
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (!requireAuth(req, res)) return;

  try {
    if (req.method === "GET") {
      res.setHeader("Cache-Control", "private, no-store");
      const result = await redisCmd("GET", DATA_KEY);
      const stored = result.result ? JSON.parse(result.result) : null;
      // Merge over defaults so newer fields (e.g. focus) always appear even for
      // states written before they existed.
      const state = { ...emptyState(), ...(stored || {}) };
      // Apply 1-week TTL filter to analyzed picks at read time
      state.analyzedPicks = applyAnalyzedTtl(state.analyzedPicks);
      // Honor deletes at read time too, in case a legacy write slipped a
      // tombstoned ticker back into a stored list.
      for (const f of ["watchlist", "portfolio", "focus", "ondeck"]) {
        state[f] = applyListOps(f, state[f], state.listOps);
      }
      state.wheelTrades = applyWheelClear(state.wheelTrades, state.wheelClearedAt);
      state.equityTrades = applyWheelClear(state.equityTrades, state.equityClearedAt);
      state.customAlerts = sanitizeCustomAlerts(state.customAlerts, state.listOps);
      return res.status(200).json({ ok: true, ...state });
    }

    if (req.method === "POST") {
      res.setHeader("Cache-Control", "private, no-store");
      const body = req.body || {};
      let lastRev = 0;

      for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt++) {
        let existing = emptyState();
        const cur = await redisCmd("GET", DATA_KEY);
        if (cur?.result) {
          try {
            existing = { ...emptyState(), ...JSON.parse(cur.result) };
          } catch {
            existing = emptyState();
          }
        }
        const expectedRev = normalizeRev(existing._rev);
        lastRev = expectedRev;

        const merged = mergeUserState(existing, body);
        const { committed } = await compareAndSwapState(expectedRev, JSON.stringify(merged));
        if (committed) {
          return res.status(200).json({ ok: true, ...merged });
        }
      }

      return res.status(409).json({
        ok: false,
        error: "conflict",
        _rev: lastRev,
        message: "Concurrent update conflict after retries — please retry.",
      });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    console.error("userdata error:", err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
}
