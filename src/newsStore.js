// ──────────────────────────────────────────────────────────────────────────
// Unified bounded LRU ticker news & company payload store.
// Shared across ChartPanelInline, ZangerBriefSection, and Brief.
// ──────────────────────────────────────────────────────────────────────────

import { authFetch } from "./utils.js";
import { createLruCache } from "./ohlcStore.js";

export const DEFAULT_NEWS_MAX_ENTRIES = 200;
export const DEFAULT_NEWS_TTL_MS = 5 * 60 * 1000;

function makeAbortError() {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function normalizeTicker(ticker) {
  return String(ticker || "").trim().toUpperCase();
}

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
 * Factory for the shared news store (dependency-injected for unit tests).
 */
export function createNewsStore({
  fetcher = authFetch,
  maxEntries = DEFAULT_NEWS_MAX_ENTRIES,
  ttlMs = DEFAULT_NEWS_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const cache = createLruCache(maxEntries, { now });
  const inflight = new Map();

  function getCachedNews(ticker, { ttlMs: ttlOverride } = {}) {
    const tk = normalizeTicker(ticker);
    if (!tk) return null;
    const hit = cache.get(tk, ttlOverride !== undefined ? ttlOverride : ttlMs);
    return hit !== undefined ? hit : null;
  }

  function setCachedNews(ticker, payload, { ttlMs: ttlOverride } = {}) {
    const tk = normalizeTicker(ticker);
    if (!tk || payload == null) return;
    cache.set(tk, payload, ttlOverride !== undefined ? ttlOverride : ttlMs);
  }

  async function fetchTickerNews(ticker, { signal, force = false, ttlMs: ttlOverride, cache: fetchCache } = {}) {
    if (signal?.aborted) throw makeAbortError();
    const tk = normalizeTicker(ticker);
    if (!tk) return null;
    const effTtl = ttlOverride !== undefined ? ttlOverride : ttlMs;

    if (!force) {
      const cached = cache.get(tk, effTtl);
      if (cached !== undefined) return cached;
    }

    const existing = inflight.get(tk);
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
        const opts = { signal: controller.signal };
        if (fetchCache) opts.cache = fetchCache;
        const resp = await fetcher(`/api/live?news=${encodeURIComponent(tk)}`, opts);
        if (!resp || !resp.ok) return null;
        const data = await resp.json().catch(() => null);
        if (data) cache.set(tk, data, effTtl);
        return data;
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        return null;
      } finally {
        if (inflight.get(tk) === entry) inflight.delete(tk);
      }
    })();

    inflight.set(tk, entry);
    return attachWaiter(entry, signal);
  }

  async function fetchBatchNews(
    tickers,
    { concurrency = 4, signal, force = false, ttlMs: ttlOverride, cache: fetchCache } = {}
  ) {
    if (signal?.aborted) throw makeAbortError();
    const seen = new Set();
    const unique = [];
    for (const raw of tickers || []) {
      const tk = normalizeTicker(raw);
      if (!tk || seen.has(tk)) continue;
      seen.add(tk);
      unique.push(tk);
    }
    if (!unique.length) return {};

    const effTtl = ttlOverride !== undefined ? ttlOverride : ttlMs;
    const result = {};
    const toFetch = [];

    for (const tk of unique) {
      if (!force) {
        const cached = cache.get(tk, effTtl);
        if (cached !== undefined) {
          result[tk] = cached;
          continue;
        }
      }
      toFetch.push(tk);
    }

    if (toFetch.length > 0) {
      let cursor = 0;
      const workerCount = Math.min(Math.max(1, Math.floor(Number(concurrency) || 4)), toFetch.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < toFetch.length) {
          if (signal?.aborted) break;
          const tk = toFetch[cursor++];
          try {
            const data = await fetchTickerNews(tk, {
              signal,
              force,
              ttlMs: effTtl,
              cache: fetchCache,
            });
            result[tk] = data;
          } catch (err) {
            if (err?.name === "AbortError") throw err;
            result[tk] = null;
          }
        }
      });
      await Promise.all(workers);
    }

    if (signal?.aborted) throw makeAbortError();
    return result;
  }

  return {
    cache,
    getCachedNews,
    setCachedNews,
    fetchTickerNews,
    fetchBatchNews,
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

export const newsStore = createNewsStore();

export function getCachedNews(ticker, opts) {
  return newsStore.getCachedNews(ticker, opts);
}

export function fetchTickerNews(ticker, opts) {
  return newsStore.fetchTickerNews(ticker, opts);
}

export function fetchBatchNews(tickers, opts) {
  return newsStore.fetchBatchNews(tickers, opts);
}
