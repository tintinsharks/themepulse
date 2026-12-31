import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePowerFlag, buildPowerFlagsList } from "../src/lead/powerFlagMath.js";

// Exact Dec 29 BB forensic snapshot (the night before its +11.7% Dec 30 BGU breakout)
const BB_DEC29 = {
  ticker: "BB",
  company: "BlackBerry Limited",
  sector: "Technology",
  themes: [{ theme: "CYBER", subtheme: "Other Security" }],
  close: 12.95,
  change_pct: -0.69,
  cr_pct: 23.3,
  market_cap: "7.6B",
  market_cap_raw: 7563084900,
  avg_volume_raw: 14700000,
  avg_dollar_vol_raw: 190000000,
  avg_dollar_vol: "190.0M",
  adr20: 6.09,
  rs_rank: 98,
  rs_line_new_high: true,
  rsl_hi_ago: 0,
  sma20_lvl: 11.59,
  sma20_pct: 11.73,
  ema20_pct: 11.1,
  sma50_lvl: 9.9,
  sma50_pct: 30.85,
  above_50ma: true,
  off_52w_high: -3.3,
  hi52_lvl: 13.62,
  guirao_resistance: 13.62,
  gap_to_res_pct: 5.17,
  two_day_tight: 1,
  adr5: 4.5,
  ti65: 1.18,
  pp_count_30d: 2,
  rel_volume: 1.45,
  return_6m: 12,
  earnings_days: 77,
  earnings_display: "~3/18/2027",
};

test("catches Dec 29 BB as a COILING Power Flag with $5-10B half-size badge", () => {
  const res = evaluatePowerFlag(BB_DEC29);
  assert.equal(res.qualifies, true);
  assert.equal(res.status, "COILING");
  assert.equal(res.isMidCap, true);
  assert.match(res.sizeBadge, /½ Size/);
  assert.ok(res.flagTags.includes("2DT"));
  assert.ok(res.flagTags.includes("RS-DOT"));
  assert.ok(res.dnaScore >= 75);
});

test("upgrades Dec 29 BB to BREAKING_OUT live during its Dec 30 breakout", () => {
  const liveQuote = { price: 14.2, change: 9.65, high: 14.4, low: 13.53, yearHigh: 14.4 };
  const res = evaluatePowerFlag(BB_DEC29, liveQuote, 3.4);
  assert.equal(res.qualifies, true);
  assert.equal(res.status, "BREAKING_OUT");
  assert.equal(res.statusLabel, "🚀 BO");
});

test("rotates BB off the next day once prior close is +21.9% vertical above 20d SMA", () => {
  const bbDec31 = { ...BB_DEC29, close: 14.39, sma20_pct: 21.87, two_day_tight: 0, adr5: 7.5 };
  const res = evaluatePowerFlag(bbDec31);
  assert.equal(res.qualifies, false);
  assert.match(res.blockedReason, /Extended/);
});

test("blocks pre-earnings binary traps (ER <= 10d, like BB on Dec 21)", () => {
  const bbPreEr = { ...BB_DEC29, earnings_days: 1 };
  const res = evaluatePowerFlag(bbPreEr);
  assert.equal(res.qualifies, false);
  assert.match(res.blockedReason, /ER in 1d/);
});

test("blocks small caps (<$5B) and Healthcare by default", () => {
  assert.equal(evaluatePowerFlag({ ...BB_DEC29, market_cap_raw: 3.2e9 }).qualifies, false);
  assert.equal(evaluatePowerFlag({ ...BB_DEC29, sector: "Healthcare" }).qualifies, false);
});

test("buildPowerFlagsList ranks BREAKING_OUT above WAKING_UP above COILING", () => {
  const anet = {
    ...BB_DEC29,
    ticker: "ANET",
    market_cap_raw: 294e9,
    market_cap: "294.2B",
    close: 232.88,
    sma20_lvl: 210.34,
    sma20_pct: 10.7,
    hi52_lvl: 238.28,
    guirao_resistance: 238.28,
    gap_to_res_pct: 2.3,
    off_52w_high: -0.8,
    change_pct: 0.2,
    two_day_tight: 0,
    adr5: 5.5,
  };
  const ffiv = {
    ...anet,
    ticker: "FFIV",
    market_cap_raw: 26.4e9,
    close: 466.09,
    sma20_lvl: 421,
    hi52_lvl: 480.14,
    guirao_resistance: 480.14,
    gap_to_res_pct: 3.0,
    change_pct: 1.4,
    cr_pct: 94,
    rel_volume: 1.7,
  };
  const quotes = new Map([
    ["BB", { price: 14.2, change: 9.6, high: 14.4, low: 13.53 }],
    ["FFIV", { price: 472.5, change: 1.37, high: 473.0, low: 465.0 }],
    ["ANET", { price: 233.1, change: 0.1, high: 234.0, low: 231.5 }],
  ]);
  const zvr = new Map([["BB", 3.4], ["FFIV", 1.7], ["ANET", 0.9]]);
  const ranked = buildPowerFlagsList([anet, ffiv, BB_DEC29], { quotes, zvrByTicker: zvr, spyChg: -0.6 });
  assert.deepEqual(ranked.map((r) => r.ticker), ["BB", "FFIV", "ANET"]);
  assert.equal(ranked[0].status, "BREAKING_OUT");
  assert.equal(ranked[1].status, "WAKING_UP");
  assert.equal(ranked[2].status, "COILING");
  assert.equal(ranked[2].isMidCap, false);
});
