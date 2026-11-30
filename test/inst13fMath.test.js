import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  classify13fTone,
  format13fShares,
  extract13fMetrics,
  build13fRows,
} from "../src/lead/inst13fMath.js";

test("classify13fTone and format13fShares classify and format 13F deltas accurately", () => {
  assert.equal(classify13fTone(12.5), "strong_accum");
  assert.equal(classify13fTone(2.4), "accum");
  assert.equal(classify13fTone(0.3), "flat");
  assert.equal(classify13fTone(-2.5), "distrib");
  assert.equal(classify13fTone(-14.0), "heavy_distrib");
  assert.equal(classify13fTone(null), "none");

  assert.equal(format13fShares(1_250_000_000), "+1.25B");
  assert.equal(format13fShares(383_652_174), "+384M");
  assert.equal(format13fShares(-12_450_000), "-12.4M");
  assert.equal(format13fShares(45_200), "+45.2K");
  assert.equal(format13fShares(null), "—");
});

test("extract13fMetrics normalizes 13F sponsorship and tape fields cleanly", () => {
  const m = extract13fMetrics({
    ticker: "KYMR",
    inst_net_change_pct: 9.19,
    inst_net_share_change: 4_200_000,
    inst_own_pct: 88.2,
    inst_trans_pct: 3.1,
    inst_holder_count: 263,
    inst_new_holders: 15,
    inst_top10_concentration: 52.4,
    inst_current_quarter: "2025-Q4",
    inst_latest_filing: "2026-03-31",
    udv20: 1.56,
    pp_count_30d: 3,
    insider_cluster_buy: true,
    insider_unique_buyers_90d: 3,
    insider_buy_value_90d_usd: 1_500_000,
  });

  assert.equal(m.netPct, 9.19);
  assert.equal(m.holders, 263);
  assert.equal(m.newHolders, 15);
  assert.equal(m.newFundPct, 5.7);
  assert.equal(m.quarter, "2025-Q4");
  assert.equal(m.tone, "strong_accum");
  assert.equal(m.insiderCluster, true);

  assert.equal(extract13fMetrics({ ticker: "EMPTY" }), null);
});

test("build13fRows filters up/down/all, enforces leadersOnly & operating equities, and ranks cleanly", () => {
  const stocks = [
    { ticker: "KYMR", rs_rank: 98, close: 45, avg_dollar_vol_raw: 60e6, inst_net_change_pct: 9.2, inst_holder_count: 263, inst_current_quarter: "2025-Q4" },
    { ticker: "KNSA", rs_rank: 98, close: 30, avg_dollar_vol_raw: 40e6, inst_net_change_pct: 20.0, inst_holder_count: 228, inst_current_quarter: "2025-Q4" },
    { ticker: "LAGG", rs_rank: 25, close: 15, avg_dollar_vol_raw: 20e6, inst_net_change_pct: 80.0, inst_holder_count: 50, inst_current_quarter: "2025-Q4" },
    { ticker: "DIST1", rs_rank: 88, close: 50, avg_dollar_vol_raw: 80e6, inst_net_change_pct: -27.1, inst_holder_count: 120, inst_current_quarter: "2025-Q4" },
    { ticker: "DIST2", rs_rank: 82, close: 20, avg_dollar_vol_raw: 30e6, inst_net_change_pct: -8.5, inst_holder_count: 90, inst_current_quarter: "2025-Q4" },
    { ticker: "SPY", company: "SPDR S&P 500 ETF Trust", rs_rank: 85, close: 580, avg_dollar_vol_raw: 30e9, inst_net_change_pct: 5.0 },
  ];

  // Leaders up: excludes ETF & low-RS LAGG, ranks highest +netPct first
  const upLeaders = build13fRows(stocks, { direction: "up", leadersOnly: true });
  assert.deepEqual(upLeaders.rows.map((r) => r.ticker), ["KNSA", "KYMR"]);
  assert.deepEqual(upLeaders.counts, { up: 2, down: 2, all: 4 });
  assert.equal(upLeaders.quarter, "2025-Q4");

  // Leaders down: ranks steepest negative netPct first
  const downLeaders = build13fRows(stocks, { direction: "down", leadersOnly: true });
  assert.deepEqual(downLeaders.rows.map((r) => r.ticker), ["DIST1", "DIST2"]);

  // All 13F (leadersOnly: false) includes LAGG, still excludes ETF SPY
  const allUp = build13fRows(stocks, { direction: "up", leadersOnly: false });
  assert.deepEqual(allUp.rows.map((r) => r.ticker), ["LAGG", "KNSA", "KYMR"]);
});

test("build13fRows smoke test against public/dashboard_data.json", () => {
  const p = path.resolve(process.cwd(), "public/dashboard_data.json");
  if (!fs.existsSync(p)) return;
  const dash = JSON.parse(fs.readFileSync(p, "utf8"));
  const res = build13fRows(dash.stocks || [], { direction: "all", leadersOnly: false });
  assert.ok(res.counts.all > 500, `expected >500 13F stocks, got ${res.counts.all}`);
  assert.ok(res.counts.up > 0 && res.counts.down > 0, "expected both accumulating and distributing 13F names");
});
