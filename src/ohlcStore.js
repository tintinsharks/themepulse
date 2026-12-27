// ──────────────────────────────────────────────────────────────────────────
// Unified bounded LRU OHLC store + O(N) VCP series helper.
// Shared across DailyChartSVG, ChartPanelInline, IbdSheetView,
// ZangerBriefSection, and lead/core (useIndexBars).
// ──────────────────────────────────────────────────────────────────────────

import { authFetch } from "./utils.js";

export const DEFAULT_OHLC_MAX_ENTRIES = 250;
export const DEFAULT_OHLC_TTL_MS = 5 * 60 * 1000;
export const INTRADAY_OHLC_TTL_MS = 45 * 1000;

const INTRADAY_INTERVALS = new Set(["1m", "5m", "15m", "30m"]);

function makeAbortError() {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function normalizeTicker(ticker) {
  return String(ticker || "").trim().toUpperCase();
}

function normalizeInterval(interval) {
  return interval ? String(interval).trim() : "1d";
}

function filterValidBars(bars) {
  if (!Array.isArray(bars)) return [];
  return bars.filter((b) => b && b.close != null);
}

/**
 * Bounded LRU cache with optional per-entry and per-lookup TTL.
 * Uses Map insertion order (oldest first, most-recently-used last).
 */
export function createLruCache(maxEntries = DEFAULT_OHLC_MAX_ENTRIES, { now = () => Date.now() } = {}) {
  const limit = Math.max(0, Math.floor(Number(maxEntries) || 0));
  const map = new Map();

  function isExpired(entry, ttlOverride) {
    const ttl = ttlOverride !== undefined ? ttlOverride : entry.ttlMs;
    if (ttl == null || ttl < 0) return false;
    return now() - entry.ts >= ttl;
  }

  return {
    get(key, ttlMsOverride) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (isExpired(entry, ttlMsOverride)) {
        map.delete(key);
        return undefined;
      }
      // Refresh recency
      map.delete(key);
      map.set(key, entry);
      return entry.value;
    },

    has(key, ttlMsOverride) {
      const entry = map.get(key);
      if (!entry) return false;
      if (isExpired(entry, ttlMsOverride)) {
        map.delete(key);
        return false;
      }
      return true;
    },

    set(key, value, ttlMs = null) {
      if (limit <= 0) return;
      if (map.has(key)) map.delete(key);
      while (map.size >= limit) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
      }
      map.set(key, { value, ts: now(), ttlMs });
    },

    delete(key) {
      return map.delete(key);
    },

    clear() {
      map.clear();
    },

    keys() {
      return [...map.keys()];
    },

    get size() {
      return map.size;
    },
  };
}

/**
 * Race a shared promise against an individual caller's AbortSignal while
 * optionally notifying ref-counted abort tracking when the waiter aborts.
 */
function raceSignal(promise, signal, onWaiterAbort) {
  if (!signal) return promise;
  if (signal.aborted) {
    if (onWaiterAbort) onWaiterAbort();
    return Promise.reject(makeAbortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      if (onWaiterAbort) onWaiterAbort();
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

function attachWaiter(entry, signal) {
  if (!signal) {
    entry.pinned = true;
    return entry.promise;
  }
  if (signal.aborted) {
    return Promise.reject(makeAbortError());
  }
  entry.abortableWaiters++;
  return raceSignal(entry.promise, signal, () => {
    entry.abortableWaiters = Math.max(0, entry.abortableWaiters - 1);
    if (!entry.pinned && entry.abortableWaiters === 0 && entry.controller) {
      entry.controller.abort();
    }
  });
}

/**
 * Factory for the shared OHLC store (dependency-injected for unit tests).
 */
export function createOhlcStore({
  fetcher = authFetch,
  maxEntries = DEFAULT_OHLC_MAX_ENTRIES,
  defaultTtlMs = DEFAULT_OHLC_TTL_MS,
  intradayTtlMs = INTRADAY_OHLC_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const cache = createLruCache(maxEntries, { now });
  const inflight = new Map(); // `${interval}:${TICKER}` -> { promise, controller, abortableWaiters, pinned }
  const listeners = new Set();

  function notify(tk, ival, bars) {
    if (!listeners.size) return;
    for (const fn of listeners) {
      try { fn(tk, ival, bars); } catch { /* isolate listener errors */ }
    }
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function ttlFor(interval) {
    return INTRADAY_INTERVALS.has(interval) ? intradayTtlMs : defaultTtlMs;
  }

  function cacheKey(ticker, interval) {
    return `${normalizeInterval(interval)}:${normalizeTicker(ticker)}`;
  }

  function getCached(ticker, interval = "1d", { ttlMs } = {}) {
    const tk = normalizeTicker(ticker);
    if (!tk) return null;
    const ival = normalizeInterval(interval);
    const hit = cache.get(`${ival}:${tk}`, ttlMs !== undefined ? ttlMs : ttlFor(ival));
    return hit !== undefined ? hit : null;
  }

  function setCached(ticker, interval = "1d", bars, { ttlMs } = {}) {
    const tk = normalizeTicker(ticker);
    if (!tk || !Array.isArray(bars)) return;
    const ival = normalizeInterval(interval);
    cache.set(`${ival}:${tk}`, bars, ttlMs !== undefined ? ttlMs : ttlFor(ival));
    notify(tk, ival, bars);
  }

  async function fetchSingle(ticker, interval = "1d", { signal, force = false, ttlMs } = {}) {
    if (signal?.aborted) throw makeAbortError();
    const tk = normalizeTicker(ticker);
    if (!tk) return [];
    const ival = normalizeInterval(interval);
    const effTtl = ttlMs !== undefined ? ttlMs : ttlFor(ival);
    const key = `${ival}:${tk}`;

    if (!force) {
      const cached = cache.get(key, effTtl);
      if (cached !== undefined) return cached;
    }

    const existing = inflight.get(key);
    if (existing) {
      return attachWaiter(existing, signal);
    }

    const controller = new AbortController();
    const entry = {
      promise: null,
      controller,
      abortableWaiters: 0,
      pinned: false,
    };

    entry.promise = (async () => {
      try {
        const url = `/api/ohlc?ticker=${encodeURIComponent(tk)}&interval=${encodeURIComponent(ival)}`;
        const resp = await fetcher(url, { signal: controller.signal });
        if (!resp || !resp.ok) return null;
        const data = await resp.json().catch(() => null);
        if (!data || !Array.isArray(data.ohlc)) return null;
        const bars = filterValidBars(data.ohlc);
        cache.set(key, bars, effTtl);
        notify(tk, ival, bars);
        return bars;
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        return null;
      } finally {
        if (inflight.get(key) === entry) inflight.delete(key);
      }
    })();

    inflight.set(key, entry);
    return attachWaiter(entry, signal);
  }

  async function fetchBatch(
    tickers,
    interval = "1d",
    { chunkSize = 24, concurrency = 2, signal, onChunk, ttlMs, force = false } = {}
  ) {
    if (signal?.aborted) throw makeAbortError();
    const ival = normalizeInterval(interval);
    const effTtl = ttlMs !== undefined ? ttlMs : ttlFor(ival);

    const seen = new Set();
    const unique = [];
    for (const raw of tickers || []) {
      const tk = normalizeTicker(raw);
      if (!tk || seen.has(tk)) continue;
      seen.add(tk);
      unique.push(tk);
    }
    if (!unique.length) return {};

    const result = {};
    const coalesced = []; // Array<[tk, entry]>
    const missing = [];

    for (const tk of unique) {
      const key = `${ival}:${tk}`;
      if (!force) {
        const cached = cache.get(key, effTtl);
        if (cached !== undefined) {
          result[tk] = cached;
          continue;
        }
      }
      const existing = inflight.get(key);
      if (existing) {
        coalesced.push([tk, existing]);
        continue;
      }
      missing.push(tk);
    }

    const step = Math.max(1, Math.floor(Number(chunkSize) || 24));
    const maxWorkers = Math.max(1, Math.floor(Number(concurrency) || 2));
    const chunks = [];
    for (let i = 0; i < missing.length; i += step) {
      chunks.push(missing.slice(i, i + step));
    }

    // Register per-ticker in-flight entries up front so concurrent callers coalesce.
    const chunkDeferreds = chunks.map((chunk) => {
      let resolveChunk;
      const chunkPromise = new Promise((res) => { resolveChunk = res; });
      const controller = new AbortController();
      const entries = chunk.map((tk) => {
        const key = `${ival}:${tk}`;
        const entry = {
          promise: chunkPromise.then((patch) => (patch && tk in patch ? patch[tk] : null)),
          controller,
          abortableWaiters: 0,
          pinned: !signal,
        };
        inflight.set(key, entry);
        return [key, entry];
      });
      return { chunk, controller, resolveChunk, entries, started: false, finished: false };
    });

    const cleanupChunk = (item, patch) => {
      if (item.finished) return;
      item.finished = true;
      for (const [key, entry] of item.entries) {
        if (inflight.get(key) === entry) inflight.delete(key);
      }
      item.resolveChunk(patch);
    };

    const onBatchAbort = () => {
      for (const item of chunkDeferreds) {
        const hasOtherWaiters = item.entries.some(([, e]) => e.pinned || e.abortableWaiters > 0);
        if (!hasOtherWaiters) {
          item.controller.abort();
        }
      }
    };
    if (signal) signal.addEventListener("abort", onBatchAbort, { once: true });

    try {
      const tasks = [];

      if (chunkDeferreds.length > 0) {
        let cursor = 0;
        const workerCount = Math.min(maxWorkers, chunkDeferreds.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (cursor < chunkDeferreds.length) {
            if (signal?.aborted) break;
            const item = chunkDeferreds[cursor++];
            item.started = true;
            const patch = {};
            try {
              const url = `/api/ohlc?tickers=${encodeURIComponent(item.chunk.join(","))}&interval=${encodeURIComponent(ival)}`;
              const resp = await fetcher(url, {
                cache: ival === "30m" ? "no-store" : undefined,
                signal: item.controller.signal,
              });
              const data = resp && resp.ok ? await resp.json().catch(() => null) : null;
              const items = data?.items || null;
              for (const tk of item.chunk) {
                if (items && Array.isArray(items[tk])) {
                  const bars = filterValidBars(items[tk]);
                  cache.set(`${ival}:${tk}`, bars, effTtl);
                  notify(tk, ival, bars);
                  patch[tk] = bars;
                  result[tk] = bars;
                } else {
                  patch[tk] = [];
                  result[tk] = [];
                }
              }
              cleanupChunk(item, patch);
              if (onChunk && !signal?.aborted) {
                try { onChunk(patch); } catch { /* isolate callback errors */ }
              }
            } catch {
              cleanupChunk(item, null);
            }
          }
        });
        tasks.push(Promise.all(workers));
      }

      if (coalesced.length > 0) {
        tasks.push(
          Promise.all(
            coalesced.map(async ([tk, entry]) => {
              try {
                const bars = await attachWaiter(entry, signal);
                const normalized = Array.isArray(bars) ? bars : [];
                result[tk] = normalized;
                if (onChunk && !signal?.aborted) {
                  try { onChunk({ [tk]: normalized }); } catch { /* isolate callback errors */ }
                }
              } catch (err) {
                if (err?.name === "AbortError") throw err;
                result[tk] = [];
              }
            })
          )
        );
      }

      if (tasks.length > 0) {
        const allWork = Promise.all(tasks);
        // Prevent unhandled rejections if caller aborts while another waiter keeps a chunk alive
        allWork.catch(() => {});
        await raceSignal(allWork, signal);
      }

      if (signal?.aborted) throw makeAbortError();
      return result;
    } finally {
      if (signal) signal.removeEventListener("abort", onBatchAbort);
      // Resolve any unstarted chunks cleanly so no coalesced waiter ever hangs.
      for (const item of chunkDeferreds) {
        if (!item.started && !item.finished) cleanupChunk(item, null);
      }
    }
  }

  return {
    cache,
    cacheKey,
    getCached,
    setCached,
    subscribe,
    fetchSingle,
    fetchBatch,
    clear: () => {
      cache.clear();
      inflight.clear();
    },
    get size() {
      return cache.size;
    },
    get inflightSize() {
      return inflight.size;
    },
  };
}

export const ohlcStore = createOhlcStore();

/**
 * O(N) sliding-window VCP tightness score series (0-100, lower = tighter).
 * Uses prefix sums for ADR_LB and monotonic deques for TIGHT_LB & HIST_LB,
 * producing exact parity with the previous O(N * HIST_LB * (ADR_LB + TIGHT_LB))
 * triple-nested loop while eliminating chart-click UI jank.
 */
export function computeVcpSeries(ohlc, { tightLb = 5, adrLb = 20, histLb = 50 } = {}) {
  if (!Array.isArray(ohlc) || ohlc.length === 0) return [];
  const n = ohlc.length;
  const vcpScores = new Array(n).fill(null);
  const minIdx = Math.max(tightLb, adrLb) - 1;
  if (n <= minIdx) return vcpScores;

  // 1. Prefix sums for ADR over [i - adrLb + 1, i]
  const adrPrefSum = new Float64Array(n + 1);
  const adrPrefCnt = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const b = ohlc[i];
    const h = b.high;
    const l = b.low;
    const mid = (h + l) / 2;
    if (mid > 0) {
      adrPrefSum[i + 1] = adrPrefSum[i] + ((h - l) / mid) * 100;
      adrPrefCnt[i + 1] = adrPrefCnt[i] + 1;
    } else {
      adrPrefSum[i + 1] = adrPrefSum[i];
      adrPrefCnt[i + 1] = adrPrefCnt[i];
    }
  }

  // 2. Monotonic deques over tightLb window to compute rawScore[i] in O(N)
  const rawScores = new Array(n).fill(null);
  const maxCDq = new Int32Array(n);
  let maxCH = 0, maxCT = 0;
  const minCDq = new Int32Array(n);
  let minCH = 0, minCT = 0;
  const maxHDq = new Int32Array(n);
  let maxHH = 0, maxHT = 0;
  const minLDq = new Int32Array(n);
  let minLH = 0, minLT = 0;

  for (let i = 0; i < n; i++) {
    const b = ohlc[i];
    const c = b.close;
    const h = b.high;
    const l = b.low;
    const winStart = i - tightLb + 1;

    while (maxCH < maxCT && maxCDq[maxCH] < winStart) maxCH++;
    while (maxCH < maxCT && ohlc[maxCDq[maxCT - 1]].close <= c) maxCT--;
    maxCDq[maxCT++] = i;

    while (minCH < minCT && minCDq[minCH] < winStart) minCH++;
    while (minCH < minCT && ohlc[minCDq[minCT - 1]].close >= c) minCT--;
    minCDq[minCT++] = i;

    while (maxHH < maxHT && maxHDq[maxHH] < winStart) maxHH++;
    while (maxHH < maxHT && ohlc[maxHDq[maxHT - 1]].high <= h) maxHT--;
    maxHDq[maxHT++] = i;

    while (minLH < minLT && minLDq[minLH] < winStart) minLH++;
    while (minLH < minLT && ohlc[minLDq[minLT - 1]].low >= l) minLT--;
    minLDq[minLT++] = i;

    if (i < minIdx) continue;
    const adrWinStart = i - adrLb + 1;
    const adrCount = adrPrefCnt[i + 1] - adrPrefCnt[adrWinStart];
    if (adrCount === 0) continue;
    const adr = (adrPrefSum[i + 1] - adrPrefSum[adrWinStart]) / adrCount;
    if (adr <= 0) continue;

    const hiC = ohlc[maxCDq[maxCH]].close;
    const loC = ohlc[minCDq[minCH]].close;
    const hiH = ohlc[maxHDq[maxHH]].high;
    const loL = ohlc[minLDq[minLH]].low;
    const midC = (hiC + loC) / 2;
    const midHL = (hiH + loL) / 2;
    if (midC <= 0 || midHL <= 0) continue;

    const closeSpread = ((hiC - loC) / midC) * 100 / adr;
    const swingSpread = ((hiH - loL) / midHL) * 100 / adr;
    const raw = (closeSpread + swingSpread) / 2;
    if (Number.isFinite(raw)) rawScores[i] = raw;
  }

  // 3. Monotonic min/max deques over histLb window to normalize rawScore[i] in O(N)
  const minRDq = new Int32Array(n);
  let minRH = 0, minRT = 0;
  const maxRDq = new Int32Array(n);
  let maxRH = 0, maxRT = 0;

  for (let i = minIdx; i < n; i++) {
    const hStart = i - histLb + 1;
    while (minRH < minRT && minRDq[minRH] < hStart) minRH++;
    while (maxRH < maxRT && maxRDq[maxRH] < hStart) maxRH++;

    const r = rawScores[i];
    if (r == null) continue;

    while (minRH < minRT && rawScores[minRDq[minRT - 1]] >= r) minRT--;
    minRDq[minRT++] = i;

    while (maxRH < maxRT && rawScores[maxRDq[maxRT - 1]] <= r) maxRT--;
    maxRDq[maxRT++] = i;

    const histMin = rawScores[minRDq[minRH]];
    const histMax = rawScores[maxRDq[maxRH]];
    const range = histMax - histMin;
    vcpScores[i] = range > 0 ? Math.max(0, Math.min(100, ((r - histMin) / range) * 100)) : 50;
  }

  return vcpScores;
}
