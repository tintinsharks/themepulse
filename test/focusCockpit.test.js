import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSchwabRealized,
  parseSchwabAllRealized,
  summarizePostAnalysis,
  mergeTrades,
  sanitizeCustomAlerts,
  mergeCustomAlerts,
  evaluateCustomAlert,
  evaluateCustomAlerts,
  formatOrderPlan,
} from "../src/wheelTrades.js";
import userdataHandler from "../api/userdata.js";
import { createToken } from "../api/auth.js";
import {
  getFlagColor,
  summarizeFlagCounts,
  filterByFlag,
  groupByFlagColor,
  flagRowHighlight,
  resolveLayerName,
} from "../src/lead/cockpitFlagsMath.js";

test("parseSchwabAllRealized parses both stocks and options while parseSchwabRealized keeps skipping stocks", () => {
  const csv = [
    "Realized Gain/Loss — Account XXXX-1234",
    "Symbol,Name,Opened Date,Closed Date,Quantity,Proceeds,Cost Basis",
    '"NVDA","NVIDIA CORP",04/01/2026,04/13/2026,100,"$11,600.00","$10,000.00"',
    '"PLTR","PALANTIR TECH",04/02/2026,04/08/2026,200,"$10,800.00","$10,000.00"',
    '"META","META PLATFORMS",04/05/2026,04/08/2026,20,"$9,600.00","$10,000.00"',
    '"SMCI","SUPER MICRO",03/20/2026,04/08/2026,100,"$8,500.00","$10,000.00"',
    '"-NVDA260812P200","PUT NVDA",04/01/2026,04/10/2026,2,"$2,493.31","$1,396.63"',
    '"Total","","","","","$42,993.31","$41,396.63"',
  ].join("\n");

  // Backward compatibility check on parseSchwabRealized
  const legacy = parseSchwabRealized(csv);
  assert.equal(legacy.errors.length, 0);
  assert.equal(legacy.skippedNonOption, 4);
  assert.equal(legacy.trades.length, 1);
  assert.equal(legacy.trades[0].underlying, "NVDA");

  // Unified stock + option parser
  const all = parseSchwabAllRealized(csv);
  assert.equal(all.errors.length, 0);
  assert.equal(all.stockCount, 4);
  assert.equal(all.optionCount, 1);
  assert.equal(all.trades.length, 5);

  const nvdaStock = all.trades.find((t) => t.assetType === "stock" && t.symbol === "NVDA");
  assert.equal(nvdaStock.realized, 1600);
  assert.equal(nvdaStock.gainPct, 16);
  assert.equal(nvdaStock.daysHeld, 12);
  assert.equal(nvdaStock.shares, 100);

  const nvdaOpt = all.trades.find((t) => t.assetType === "option");
  assert.equal(nvdaOpt.underlying, "NVDA");
  assert.equal(nvdaOpt.realized, 1096.68);
  assert.equal(nvdaOpt.contracts, 2);
  assert.equal(nvdaOpt.daysHeld, 9);
});

test("summarizePostAnalysis computes Minervini KPIs: Win%, Avg W/L, G/L ratio, expectancy, PF, >8% stop drag, and median hold days", () => {
  const trades = [
    { assetType: "stock", symbol: "NVDA", underlying: "NVDA", opened: "2026-04-01", closed: "2026-04-13", basis: 10000, realized: 1600, gainPct: 16, daysHeld: 12 },
    { assetType: "stock", symbol: "PLTR", underlying: "PLTR", opened: "2026-04-02", closed: "2026-04-08", basis: 10000, realized: 800, gainPct: 8, daysHeld: 6 },
    { assetType: "stock", symbol: "META", underlying: "META", opened: "2026-04-05", closed: "2026-04-08", basis: 10000, realized: -400, gainPct: -4, daysHeld: 3 },
    { assetType: "stock", symbol: "SMCI", underlying: "SMCI", opened: "2026-03-20", closed: "2026-04-08", basis: 10000, realized: -1500, gainPct: -15, daysHeld: 19 },
    { assetType: "option", symbol: "-NVDA260812P200", underlying: "NVDA", type: "PUT", short: true, opened: "2026-04-01", closed: "2026-04-10", basis: 2000, realized: 1000, gainPct: 50, daysHeld: 9 },
  ];

  // Stock-only analysis
  const st = summarizePostAnalysis(trades, { assetType: "stock" });
  assert.equal(st.count, 4);
  assert.equal(st.wins, 2);
  assert.equal(st.losses, 2);
  assert.equal(st.winRatePct, 50);
  assert.equal(st.avgGainPct, 12);
  assert.equal(st.avgLossPct, -9.5);
  assert.equal(st.gainLossRatio, 1.26);
  assert.equal(st.expectancyPct, 1.25);
  assert.equal(st.expectancyUsd, 125);
  assert.equal(st.grossProfit, 2400);
  assert.equal(st.grossLoss, -1900);
  assert.equal(st.totalRealized, 500);
  assert.equal(st.profitFactor, 1.26);
  // >8% stop discipline drag: SMCI lost -$1500 (-15%) on $10,000 basis vs -$800 cap -> $700 drag
  assert.equal(st.stopViolationCount, 1);
  assert.equal(st.stopViolationRatePct, 50);
  assert.equal(st.stopDragUsd, 700);
  assert.equal(st.hypotheticalRealizedUsd, 1200);
  assert.equal(st.cappedAvgLossPct, -6);
  assert.equal(st.stopDragPct, 1.75);
  // Median hold days: winners (6, 12) -> 9d; losers (3, 19) -> 11d
  assert.equal(st.medianHoldWinDays, 9);
  assert.equal(st.medianHoldLossDays, 11);

  // Combined stock + option analysis
  const all = summarizePostAnalysis(trades, { assetType: "all" });
  assert.equal(all.count, 5);
  assert.equal(all.stockCount, 4);
  assert.equal(all.optionCount, 1);
  assert.equal(all.wins, 3);
  assert.equal(all.winRatePct, 60);
  assert.equal(all.totalRealized, 1500);
  assert.equal(all.medianHoldWinDays, 9);

  // Option-only analysis (0 losses -> clean stop discipline)
  const opt = summarizePostAnalysis(trades, { assetType: "option" });
  assert.equal(opt.count, 1);
  assert.equal(opt.stopViolationCount, 0);
  assert.equal(opt.stopDragUsd, 0);
  assert.equal(opt.profitFactor, null);
});

test("mergeTrades deduplicates equity trades cleanly by symbol/dates/shares", () => {
  const s1 = {
    assetType: "stock", symbol: "NVDA", underlying: "NVDA", opened: "2026-04-01", closed: "2026-04-13",
    shares: 100, collected: 10000, paid: 11600, realized: 1600,
  };
  const m1 = mergeTrades([], [s1], "2026-04-14T00:00:00.000Z");
  assert.equal(m1.added, 1);
  const m2 = mergeTrades(m1.trades, [s1], "2026-04-15T00:00:00.000Z");
  assert.equal(m2.added, 0);
  assert.equal(m2.duplicates, 1);
});

test("evaluateCustomAlert & evaluateCustomAlerts trigger accurately for above, below, and orh alerts", () => {
  const aboveAlert = { id: "NVDA:above:140", ticker: "NVDA", type: "above", price: 140, note: "30m Pivot" };
  const belowAlert = { id: "NVDA:below:132.5", ticker: "NVDA", type: "below", price: 132.5, note: "LOD Stop" };
  const orhAlert = { id: "PLTR:orh:live", ticker: "PLTR", type: "orh", price: null, note: "ORH Break" };
  const orhFallbackAlert = { id: "META:orh:580", ticker: "META", type: "orh", price: 580, note: "Stored ORH" };

  // Above pivot: below target does not fire, at/above fires PIVOT
  assert.equal(evaluateCustomAlert(aboveAlert, { price: 139.95 }), null);
  const hitAbove = evaluateCustomAlert(aboveAlert, { rthPrice: 140.25 });
  assert.equal(hitAbove.type, "PIVOT");
  assert.equal(hitAbove.level, 140);
  assert.match(hitAbove.msg, /crossed above \$140\.00/);

  // Below stop: above target does not fire, at/below fires STOP
  assert.equal(evaluateCustomAlert(belowAlert, { price: 133.1 }), null);
  const hitBelow = evaluateCustomAlert(belowAlert, { price: 132.4 });
  assert.equal(hitBelow.type, "STOP");
  assert.equal(hitBelow.level, 132.5);
  assert.match(hitBelow.msg, /dropped below stop \$132\.50/);

  // ORH break: uses live q.orh when present, falls back to alert.price
  assert.equal(evaluateCustomAlert(orhAlert, { price: 95.0, orh: 96.5 }), null);
  const hitOrh = evaluateCustomAlert(orhAlert, { price: 96.8, orh: 96.5 });
  assert.equal(hitOrh.type, "ORH");
  assert.equal(hitOrh.level, 96.5);
  assert.match(hitOrh.msg, /broke above ORH \$96\.50/);

  const hitOrhFallback = evaluateCustomAlert(orhFallbackAlert, { price: 582.1 });
  assert.equal(hitOrhFallback.type, "ORH");
  assert.equal(hitOrhFallback.level, 580);

  // Batch dedup via seenSet
  const quotes = new Map([
    ["NVDA", { rthPrice: 141 }],
    ["PLTR", { rthPrice: 97, orh: 96.5 }],
  ]);
  const seen = new Set();
  const batch1 = evaluateCustomAlerts([aboveAlert, belowAlert, orhAlert], quotes, { seenSet: seen });
  assert.deepEqual(batch1.map((h) => `${h.ticker}:${h.type}`), ["NVDA:PIVOT", "PLTR:ORH"]);
  const batch2 = evaluateCustomAlerts([aboveAlert, belowAlert, orhAlert], quotes, { seenSet: seen });
  assert.equal(batch2.length, 0);
});

test("sanitizeCustomAlerts & mergeCustomAlerts honor delete tombstones and schema validation", () => {
  const ops = { "alert:NVDA:above:140": { op: "del", at: "2026-04-10T10:00:00.000Z" } };
  const merged = mergeCustomAlerts(
    [
      { id: "NVDA:above:140", ticker: "NVDA", type: "above", price: 140, createdAt: "2026-04-10T09:00:00.000Z" },
      { id: "BAD", ticker: "123", type: "above", price: -5 },
    ],
    [
      { id: "PLTR:below:90", ticker: "pltr", type: "below", price: 90, note: "Stop", createdAt: "2026-04-10T09:30:00.000Z" },
    ],
    ops
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].ticker, "PLTR");
  assert.equal(sanitizeCustomAlerts([{ ticker: "NVDA", type: "above", price: null }]).length, 0);
  assert.equal(sanitizeCustomAlerts([{ ticker: "NVDA", type: "orh", price: null }]).length, 1);
});

test("formatOrderPlan produces compact order ticket and rejects invalid stops", () => {
  const line = formatOrderPlan({
    ticker: "nvda",
    entry: 140,
    stop: 134.4,
    riskUsd: 500,
  });
  assert.equal(line, "NVDA · Entry $140.00 · Stop $134.40 (-4.0%) · 89 sh ($500) · +2R $151.20");

  // Explicit pre-computed values
  const explicit = formatOrderPlan({
    ticker: "CLS",
    entry: 112.5,
    stop: 108.0,
    riskPct: 4.0,
    shares: 111,
    riskUsd: 500,
    target2R: 121.5,
  });
  assert.equal(explicit, "CLS · Entry $112.50 · Stop $108.00 (-4.0%) · 111 sh ($500) · +2R $121.50");

  // Invalid stop >= entry returns empty string
  assert.equal(formatOrderPlan({ ticker: "NVDA", entry: 140, stop: 145, riskUsd: 500 }), "");
  assert.equal(formatOrderPlan({ ticker: "", entry: 140, stop: 130, riskUsd: 500 }), "");
});

test("api/userdata persists customAlerts and equityTrades while preserving backward compatibility", async () => {
  const prevEnv = {
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    TP_PIN: process.env.TP_PIN,
    TP_SESSION_SECRET: process.env.TP_SESSION_SECRET,
  };
  const prevFetch = globalThis.fetch;

  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "token";
  process.env.TP_PIN = "1234";
  process.env.TP_SESSION_SECRET = "test-secret-key-for-userdata";

  const store = new Map();
  // Seed legacy state without customAlerts / equityTrades
  store.set("tp_user_state", JSON.stringify({
    watchlist: ["NVDA"],
    portfolio: ["CLS"],
    focus: ["PLTR"],
    wheelTrades: [],
  }));

  globalThis.fetch = async (_url, opts) => {
    const [cmd, key, val] = JSON.parse(opts.body);
    if (cmd === "GET") {
      return { ok: true, json: async () => ({ result: store.get(key) ?? null }) };
    }
    if (cmd === "SET") {
      store.set(key, val);
      return { ok: true, json: async () => ({ result: "OK" }) };
    }
    throw new Error(`unexpected redis cmd ${cmd}`);
  };

  const token = createToken(process.env.TP_PIN);
  const runReq = async (method, body) => {
    let statusCode = 200;
    let payload = null;
    const req = {
      method,
      headers: { authorization: `Bearer ${token}` },
      query: {},
      body,
    };
    const res = {
      setHeader() {},
      status(code) { statusCode = code; return this; },
      json(d) { payload = d; return this; },
      end() { return this; },
    };
    await userdataHandler(req, res);
    return { statusCode, payload };
  };

  try {
    // 1. Legacy GET fills defaults cleanly
    const g1 = await runReq("GET");
    assert.equal(g1.statusCode, 200);
    assert.equal(g1.payload.ok, true);
    assert.deepEqual(g1.payload.watchlist, ["NVDA"]);
    assert.deepEqual(g1.payload.customAlerts, []);
    assert.deepEqual(g1.payload.equityTrades, []);

    // 2. POST saves customAlerts + equityTrades without clobbering existing lists
    const p1 = await runReq("POST", {
      customAlerts: [
        { id: "NVDA:above:145", ticker: "NVDA", type: "above", price: 145, note: "Pivot" },
        { id: "PLTR:orh:live", ticker: "PLTR", type: "orh", price: null, note: "ORH" },
      ],
      equityTrades: [
        { assetType: "stock", symbol: "NVDA", underlying: "NVDA", realized: 1200, importedAt: "2026-04-10T12:00:00.000Z" },
      ],
    });
    assert.equal(p1.statusCode, 200);
    assert.deepEqual(p1.payload.watchlist, ["NVDA"]);
    assert.equal(p1.payload.customAlerts.length, 2);
    assert.equal(p1.payload.equityTrades.length, 1);

    // 3. Delete tombstone drops deleted customAlert on subsequent read/write
    const p2 = await runReq("POST", {
      listOps: { "alert:NVDA:above:145": { op: "del", at: new Date().toISOString() } },
    });
    assert.equal(p2.statusCode, 200);
    assert.deepEqual(p2.payload.customAlerts.map((a) => a.id), ["PLTR:orh:live"]);
  } finally {
    globalThis.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("cockpitFlagsMath counts, filters, groups by color, and styles flagged rows accurately", () => {
  const flags = {
    NVDA: { c: "red", at: "2026-11-29T10:00:00Z" },
    CLS: { c: "gold", at: "2026-11-29T10:01:00Z" },
    PLTR: { c: "red", at: "2026-11-29T10:02:00Z" },
    META: { c: "blue", at: "2026-11-29T10:03:00Z" },
    SMCI: { c: null, at: "2026-11-29T10:04:00Z" }, // cleared tombstone
    BAD: { c: "purple", at: "2026-11-29T10:05:00Z" }, // unknown color ignored
  };

  assert.equal(getFlagColor(flags, "NVDA"), "red");
  assert.equal(getFlagColor(flags, "SMCI"), null);
  assert.equal(getFlagColor(flags, "BAD"), null);

  // Whole-map summary ignores tombstones & unknown colors
  const allCounts = summarizeFlagCounts(flags);
  assert.deepEqual(allCounts, { total: 4, red: 2, blue: 1, gold: 1, unflagged: 0 });

  // Scoped ticker summary deduplicates and counts unflagged
  const focusCounts = summarizeFlagCounts(flags, ["NVDA", "CLS", "AAPL", "NVDA"]);
  assert.deepEqual(focusCounts, { total: 2, red: 1, blue: 0, gold: 1, unflagged: 1 });

  // Filtering by all / flagged / unflagged / specific color
  const items = [{ t: "NVDA" }, { t: "CLS" }, { t: "META" }, { t: "AAPL" }];
  assert.equal(filterByFlag(items, flags, null, (x) => x.t).length, 4);
  assert.deepEqual(filterByFlag(items, flags, "flagged", (x) => x.t).map((x) => x.t), ["NVDA", "CLS", "META"]);
  assert.deepEqual(filterByFlag(items, flags, "unflagged", (x) => x.t).map((x) => x.t), ["AAPL"]);
  assert.deepEqual(filterByFlag(items, flags, "gold", (x) => x.t).map((x) => x.t), ["CLS"]);
  assert.deepEqual(filterByFlag(items, flags, "red", (x) => x.t).map((x) => x.t), ["NVDA"]);

  // Grouping in canonical red -> blue -> gold order with avgChg and skipping empty colors
  const rows = [
    { t: "CLS", c: "gold", chg: 4.5 },
    { t: "NVDA", c: "red", chg: 3.0 },
    { t: "PLTR", c: "red", chg: 1.0 },
  ];
  const groups = groupByFlagColor(rows);
  assert.deepEqual(groups.map((g) => g.color), ["red", "gold"]);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].avgChg, 2);
  assert.equal(groups[1].count, 1);
  assert.equal(groups[1].avgChg, 4.5);

  // Row highlight styling preserves flag color tint & left bar for both default and selected states
  const hlFlagged = flagRowHighlight("#f87171", { selected: false, selectedAccent: "#22d3ee", hoverBg: "#222" });
  assert.equal(hlFlagged.background, "#f8717115");
  assert.equal(hlFlagged.boxShadow, "inset 3px 0 0 #f87171");

  const hlFlaggedSel = flagRowHighlight("#f87171", { selected: true, selectedAccent: "#22d3ee", hoverBg: "#222" });
  assert.equal(hlFlaggedSel.background, "#f8717129");
  assert.equal(hlFlaggedSel.boxShadow, "inset 4px 0 0 #f87171");

  const hlPlainSel = flagRowHighlight(null, { selected: true, selectedAccent: "#22d3ee", hoverBg: "#222" });
  assert.equal(hlPlainSel.background, "#222");
  assert.equal(hlPlainSel.boxShadow, "inset 2px 0 0 #22d3ee");

  const hlPlain = flagRowHighlight(null);
  assert.equal(hlPlain.background, "transparent");
  assert.equal(hlPlain.boxShadow, "none");

  // Regression: dashboard_data.json stock.themes contains { theme, subtheme } objects, never render raw objects
  assert.equal(resolveLayerName({ name: "AI Infrastructure" }, { themes: [{ theme: "AI", subtheme: "GPU" }] }), "AI Infrastructure");
  assert.equal(resolveLayerName(null, { themes: [{ theme: "HEALTHCARE", subtheme: "Biotech" }] }), "Biotech");
  assert.equal(resolveLayerName(null, { themes: [{ theme: "ENERGY" }] }), "ENERGY");
  assert.equal(resolveLayerName(null, { themes: ["Semiconductors"] }), "Semiconductors");
  assert.equal(resolveLayerName(null, { themes: [], industry: "Software" }), "Software");
  assert.equal(resolveLayerName(null, {}), null);
});
