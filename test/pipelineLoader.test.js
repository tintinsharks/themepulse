import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeDashboardSplit } from "../src/dashboardCodec.js";
import { loadPipelineBundle, isRemoteNewer } from "../scripts/pipeline-loader.mjs";

function makeTempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pipeline-loader-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(root, rel, data) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data), "utf8");
}

function makeDashboard({ lastRun, price = 100, qRev = 500_000_000, ticker = "NVDA" }) {
  return {
    pipeline_meta: { last_run: lastRun },
    themes: [{ name: "AI Infra", score: 90 }],
    stocks: [
      {
        ticker,
        company: "Nvidia Corp",
        sector: "Technology",
        industry: "Semiconductors",
        price,
        close: price,
        rs_rank: 95,
        quarters: [
          { label: "Q3-26", eps: 1.5, eps_yoy: 80, revenue: qRev, report_date: "2026-12-01" },
          { label: "Q2-26", eps: 1.1, eps_yoy: 55, revenue: 400_000_000, report_date: "2026-09-01" },
        ],
        annual: [
          { year: 2025, eps: 4.0, revenue: 1_500_000_000 },
          { year: 2024, eps: 2.5, revenue: 1_000_000_000 },
        ],
      },
    ],
  };
}

function seedLocalFiles(root, { lastRun = "2026-12-05T10:00:00Z", price = 100, tag = "local" } = {}) {
  writeJson(root, "public/dashboard_data.json", makeDashboard({ lastRun, price, qRev: 450_000_000 }));
  writeJson(root, "public/data/rs_rotation.json", {
    layers: [{ themeId: "ai", name: `Compute-${tag}`, now: 92 }],
  });
  writeJson(root, "public/data/rank_history.json", { "2026-12-05": { source: tag } });
  writeJson(root, "public/data/chain_layers.json", [{ themeId: "ai", layer: `Compute-${tag}`, tickers: ["NVDA"] }]);
  writeJson(root, "public/data/layer_breadth.json", { layers: { [`ai|Compute-${tag}`]: { pct: 80 } } });
  writeJson(root, "public/data/rvol_profiles.json", { source: tag, buckets: [0.2, 0.5, 1.0] });
  writeJson(root, "public/market_monitor.json", { source: tag, regime: "UPTREND" });
}

function createMockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, signal: opts?.signal });
    const handler = routes[url];
    if (handler instanceof Error) {
      throw handler;
    }
    if (typeof handler === "function") {
      return handler(url, opts);
    }
    if (handler === undefined) {
      return { ok: false, status: 404, async json() { return { error: "Not Found" }; } };
    }
    if (handler && typeof handler === "object" && "__status" in handler) {
      return {
        ok: handler.__status >= 200 && handler.__status < 300,
        status: handler.__status,
        async json() {
          if (handler.__badJson) throw new SyntaxError("Unexpected token");
          return handler.body;
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return handler;
      },
    };
  };
  return { fetchImpl, calls };
}

test("remote newer than local decodes dashboard_core, merges fundamentals, and uses remote artifacts", async (t) => {
  const root = makeTempRoot(t);
  seedLocalFiles(root, { lastRun: "2026-12-05T10:00:00Z", price: 100, tag: "local" });

  const remoteRaw = makeDashboard({
    lastRun: "2026-12-06T21:30:00Z",
    price: 125,
    qRev: 620_000_000,
  });
  const { core, fundamentals } = encodeDashboardSplit(remoteRaw);
  assert.ok(Array.isArray(core.stocks._cols), "sanity check: core is columnar");

  const base = "https://example.test";
  const { fetchImpl, calls } = createMockFetch({
    [`${base}/data/dashboard_core.json`]: core,
    [`${base}/data/fundamentals.json`]: fundamentals,
    [`${base}/data/rs_rotation.json`]: { layers: [{ themeId: "ai", name: "Compute-remote", now: 98 }] },
    [`${base}/data/rank_history.json`]: { "2026-12-06": { source: "remote" } },
    [`${base}/data/chain_layers.json`]: [{ themeId: "ai", layer: "Compute-remote", tickers: ["NVDA"] }],
    [`${base}/data/layer_breadth.json`]: { layers: { "ai|Compute-remote": { pct: 91 } } },
    [`${base}/data/rvol_profiles.json`]: { source: "remote", buckets: [0.3, 0.6, 1.0] },
    [`${base}/market_monitor.json`]: { source: "remote", regime: "POWER_TREND" },
  });

  const bundle = await loadPipelineBundle({ root, baseUrl: `${base}/`, fetchImpl });

  assert.equal(bundle.pipelineSource, "remote");
  assert.equal(bundle.pipelineDate, "2026-12-06T21:30:00Z");
  assert.equal(bundle.localDate, "2026-12-05T10:00:00Z");
  assert.equal(bundle.remoteDate, "2026-12-06T21:30:00Z");

  // Columnar core decoded + fundamentals merged
  assert.ok(Array.isArray(bundle.dash.stocks));
  assert.equal(bundle.dash.stocks.length, 1);
  assert.equal(bundle.dash.stocks[0].ticker, "NVDA");
  assert.equal(bundle.dash.stocks[0].price, 125);
  assert.equal(bundle.dash._fundamentalsHydrated, true);
  assert.equal(bundle.dash.stocks[0].quarters?.[0]?.revenue, 620_000_000);
  assert.equal(bundle.dash.stocks[0].annual?.[0]?.year, 2025);

  // Remote secondary files used
  assert.equal(bundle.rot.layers[0].name, "Compute-remote");
  assert.equal(bundle.hist["2026-12-06"].source, "remote");
  assert.equal(bundle.chain[0].layer, "Compute-remote");
  assert.equal(bundle.lb.layers["ai|Compute-remote"].pct, 91);
  assert.equal(bundle.profiles.source, "remote");
  assert.equal(bundle.monitor.source, "remote");

  // 1 initial core fetch + 7 parallel secondary fetches
  assert.equal(calls.length, 8);
  assert.ok(calls.every((c) => c.signal instanceof AbortSignal));
});

test("local newer than or equal to remote keeps local files and skips secondary fetches", async (t) => {
  const root = makeTempRoot(t);
  seedLocalFiles(root, { lastRun: "2026-12-06T21:30:00Z", price: 110, tag: "local" });

  const base = "https://example.test";

  // Case A: local strictly newer than remote
  {
    const olderRemote = encodeDashboardSplit(
      makeDashboard({ lastRun: "2026-12-05T21:30:00Z", price: 90 }),
    ).core;
    const { fetchImpl, calls } = createMockFetch({
      [`${base}/data/dashboard_core.json`]: olderRemote,
    });

    const bundle = await loadPipelineBundle({ root, baseUrl: base, fetchImpl });

    assert.equal(bundle.pipelineSource, "local");
    assert.equal(bundle.pipelineDate, "2026-12-06T21:30:00Z");
    assert.equal(bundle.localDate, "2026-12-06T21:30:00Z");
    assert.equal(bundle.remoteDate, "2026-12-05T21:30:00Z");
    assert.equal(bundle.dash.stocks[0].price, 110);
    assert.equal(bundle.rot.layers[0].name, "Compute-local");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${base}/data/dashboard_core.json`);
  }

  // Case B: local equal to remote
  {
    const equalRemote = encodeDashboardSplit(
      makeDashboard({ lastRun: "2026-12-06T21:30:00Z", price: 999 }),
    ).core;
    const { fetchImpl, calls } = createMockFetch({
      [`${base}/data/dashboard_core.json`]: equalRemote,
    });

    const bundle = await loadPipelineBundle({ root, baseUrl: base, fetchImpl });

    assert.equal(bundle.pipelineSource, "local");
    assert.equal(bundle.dash.stocks[0].price, 110);
    assert.equal(bundle.rot.layers[0].name, "Compute-local");
    assert.equal(calls.length, 1);
  }
});

test("offline: true never calls fetchImpl and uses local files", async (t) => {
  const root = makeTempRoot(t);
  seedLocalFiles(root, { lastRun: "2026-12-05T10:00:00Z", price: 105, tag: "local" });

  let fetchCalled = false;
  const fetchImpl = async () => {
    fetchCalled = true;
    throw new Error("should not be called when offline");
  };

  const bundle = await loadPipelineBundle({ root, offline: true, fetchImpl });

  assert.equal(fetchCalled, false);
  assert.equal(bundle.pipelineSource, "local");
  assert.equal(bundle.pipelineDate, "2026-12-05T10:00:00Z");
  assert.equal(bundle.localDate, "2026-12-05T10:00:00Z");
  assert.equal(bundle.remoteDate, null);
  assert.equal(bundle.dash.stocks[0].price, 105);
  assert.equal(bundle.monitor.source, "local");
});

test("network error or HTTP 500 on remote falls back to local without throwing", async (t) => {
  const root = makeTempRoot(t);
  seedLocalFiles(root, { lastRun: "2026-12-05T10:00:00Z", price: 102, tag: "local" });
  const base = "https://example.test";

  // Network rejection
  {
    const { fetchImpl, calls } = createMockFetch({
      [`${base}/data/dashboard_core.json`]: new TypeError("fetch failed: ECONNREFUSED"),
    });
    const bundle = await loadPipelineBundle({ root, baseUrl: base, fetchImpl });
    assert.equal(bundle.pipelineSource, "local");
    assert.equal(bundle.pipelineDate, "2026-12-05T10:00:00Z");
    assert.equal(bundle.remoteDate, null);
    assert.equal(bundle.dash.stocks[0].price, 102);
    assert.equal(calls.length, 1);
  }

  // HTTP 500 response
  {
    const { fetchImpl, calls } = createMockFetch({
      [`${base}/data/dashboard_core.json`]: { __status: 500, body: { error: "Internal Server Error" } },
    });
    const bundle = await loadPipelineBundle({ root, baseUrl: base, fetchImpl });
    assert.equal(bundle.pipelineSource, "local");
    assert.equal(bundle.remoteDate, null);
    assert.equal(bundle.dash.stocks[0].price, 102);
    assert.equal(calls.length, 1);
  }
});

test("partial remote failure keeps decoded remote dash and falls back to local for missing files", async (t) => {
  const root = makeTempRoot(t);
  seedLocalFiles(root, { lastRun: "2026-12-05T10:00:00Z", price: 100, tag: "local" });

  const remoteRaw = makeDashboard({ lastRun: "2026-12-06T22:00:00Z", price: 140, qRev: 700_000_000 });
  const { core, fundamentals } = encodeDashboardSplit(remoteRaw);
  const base = "https://example.test";

  // market_monitor.json 404s, rvol_profiles.json 500s, rank_history.json throws network error
  const { fetchImpl } = createMockFetch({
    [`${base}/data/dashboard_core.json`]: core,
    [`${base}/data/fundamentals.json`]: fundamentals,
    [`${base}/data/rs_rotation.json`]: { layers: [{ themeId: "ai", name: "Compute-remote", now: 97 }] },
    [`${base}/data/rank_history.json`]: new Error("socket hang up"),
    [`${base}/data/chain_layers.json`]: [{ themeId: "ai", layer: "Compute-remote", tickers: ["NVDA"] }],
    [`${base}/data/layer_breadth.json`]: { layers: { "ai|Compute-remote": { pct: 88 } } },
    [`${base}/data/rvol_profiles.json`]: { __status: 500, body: { error: "boom" } },
    // market_monitor.json omitted -> 404
  });

  const bundle = await loadPipelineBundle({ root, baseUrl: base, fetchImpl });

  assert.equal(bundle.pipelineSource, "remote");
  assert.equal(bundle.pipelineDate, "2026-12-06T22:00:00Z");
  assert.equal(bundle.dash.stocks[0].price, 140);
  assert.equal(bundle.dash.stocks[0].quarters?.[0]?.revenue, 700_000_000);
  assert.equal(bundle.rot.layers[0].name, "Compute-remote");
  assert.equal(bundle.chain[0].layer, "Compute-remote");

  // Failed remote files cleanly fell back to local
  assert.equal(bundle.monitor.source, "local");
  assert.equal(bundle.monitor.regime, "UPTREND");
  assert.equal(bundle.profiles.source, "local");
  assert.equal(bundle.hist["2026-12-05"].source, "local");
});

test("uses remote when local files are missing, and throws only when neither source has dash + rot", async (t) => {
  const emptyRoot = makeTempRoot(t);
  const base = "https://example.test";

  const remoteRaw = makeDashboard({ lastRun: "2026-12-06T22:00:00Z", price: 150 });
  const { core, fundamentals } = encodeDashboardSplit(remoteRaw);

  // Remote succeeds when local is absent
  {
    const { fetchImpl } = createMockFetch({
      [`${base}/data/dashboard_core.json`]: core,
      [`${base}/data/fundamentals.json`]: fundamentals,
      [`${base}/data/rs_rotation.json`]: { layers: [{ themeId: "ai", name: "Compute-remote", now: 95 }] },
    });
    const bundle = await loadPipelineBundle({ root: emptyRoot, baseUrl: base, fetchImpl });
    assert.equal(bundle.pipelineSource, "remote");
    assert.equal(bundle.localDate, null);
    assert.equal(bundle.remoteDate, "2026-12-06T22:00:00Z");
    assert.equal(bundle.dash.stocks[0].price, 150);
    assert.deepEqual(bundle.hist, {});
    assert.deepEqual(bundle.chain, []);
    assert.deepEqual(bundle.lb, {});
    assert.equal(bundle.profiles, null);
    assert.equal(bundle.monitor, null);
  }

  // Neither local nor remote available -> throws
  {
    const { fetchImpl } = createMockFetch({});
    await assert.rejects(
      () => loadPipelineBundle({ root: emptyRoot, baseUrl: base, fetchImpl }),
      /Missing dashboard_data stocks or rs_rotation layers/,
    );
  }
});

test("isRemoteNewer handles timezone offsets and lexical fallback", () => {
  assert.equal(isRemoteNewer("2026-12-05T17:00:00-05:00", "2026-12-05T21:00:00Z"), true);
  assert.equal(isRemoteNewer("2026-12-05T16:00:00-05:00", "2026-12-05T21:00:00Z"), false);
  assert.equal(isRemoteNewer("2026-12-05T10:31:52", "2026-12-05T10:31:51"), true);
  assert.equal(isRemoteNewer("run-2026-12-06", "run-2026-12-05"), true);
  assert.equal(isRemoteNewer("run-2026-12-05", "run-2026-12-05"), false);
  assert.equal(isRemoteNewer("", "2026-12-05T10:00:00Z"), false);
  assert.equal(isRemoteNewer("2026-12-05T10:00:00Z", ""), true);
});
