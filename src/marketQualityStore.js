// Shared client store for /api/market-quality.
// Deduplicates concurrent fetches (single-flight), runs a single 60s poll
// interval across all mounted views, pauses while document.hidden, and shares
// cached market quality data with manual refresh() support.

import { useEffect, useState } from "react";
import { authFetch } from "./utils.js";

const DEFAULT_POLL_MS = 60_000;

async function defaultMarketQualityFetcher() {
  const r = await authFetch("/api/market-quality", { cache: "no-store" });
  if (!r.ok) return null;
  const d = await r.json();
  return d?.ok ? d : null;
}

/**
 * Factory for the shared /api/market-quality store (dependency-injected for tests).
 */
export function createMarketQualityStore({
  fetcher = defaultMarketQualityFetcher,
  pollMs = DEFAULT_POLL_MS,
  now = () => Date.now(),
  isHidden = () => typeof document !== "undefined" && document.hidden,
} = {}) {
  let snapshot = { data: null, loading: false, updatedAt: 0 };
  let inflight = null;
  let timer = null;
  let visBound = false;
  let activeCount = 0;
  const listeners = new Set();

  const notify = () => {
    listeners.forEach((fn) => {
      try { fn(); } catch { /* isolate listener errors */ }
    });
  };

  const setSnapshot = (next) => {
    if (
      next.data === snapshot.data &&
      next.loading === snapshot.loading &&
      next.updatedAt === snapshot.updatedAt
    ) {
      return;
    }
    snapshot = next;
    notify();
  };

  const isFresh = () => Boolean(snapshot.data) && (now() - snapshot.updatedAt < pollMs - 500);

  async function pull({ force = false } = {}) {
    if (inflight) return inflight;
    if (!force && isFresh()) return snapshot.data;

    setSnapshot({ ...snapshot, loading: true });
    inflight = Promise.resolve()
      .then(() => fetcher())
      .then((d) => {
        if (d?.ok) {
          setSnapshot({ data: d, loading: false, updatedAt: now() });
          return d;
        }
        setSnapshot({ ...snapshot, loading: false });
        return snapshot.data;
      })
      .catch(() => {
        setSnapshot({ ...snapshot, loading: false });
        return snapshot.data;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  const onVis = () => {
    if (!isHidden() && activeCount > 0 && !isFresh()) {
      pull();
    }
  };

  const startPolling = () => {
    if (timer == null) {
      timer = setInterval(() => {
        if (!isHidden() && activeCount > 0) pull();
      }, pollMs);
    }
    if (!visBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
      visBound = true;
    }
  };

  const stopPolling = () => {
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
    if (visBound && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVis);
      visBound = false;
    }
  };

  function acquire() {
    activeCount += 1;
    if (activeCount === 1) startPolling();
    if (!isHidden() && !isFresh()) pull();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeCount = Math.max(0, activeCount - 1);
      if (activeCount === 0) stopPolling();
    };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  function refresh() {
    return pull({ force: true });
  }

  return {
    getSnapshot: () => snapshot,
    getData: () => snapshot.data,
    pull,
    refresh,
    acquire,
    subscribe,
    _activeCount: () => activeCount,
  };
}

export const marketQualityStore = createMarketQualityStore();

/**
 * Subscribe to the shared /api/market-quality store.
 * Pass `enabled = false` to read cached data without activating polling.
 */
export function useMarketQuality(enabled = true) {
  const [snap, setSnap] = useState(() => marketQualityStore.getSnapshot());

  useEffect(() => {
    const unsub = marketQualityStore.subscribe(() => {
      setSnap(marketQualityStore.getSnapshot());
    });
    setSnap(marketQualityStore.getSnapshot());
    const release = enabled ? marketQualityStore.acquire() : null;
    return () => {
      if (release) release();
      unsub();
    };
  }, [enabled]);

  return {
    data: snap.data,
    loading: snap.loading,
    updatedAt: snap.updatedAt,
    refresh: marketQualityStore.refresh,
  };
}
