import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCode33,
  detectOhlcLeaderSignals,
  detectVcpTightness,
  isMinerviniTrendTemplate,
  scoreNextLeader,
  trendTemplateCount,
} from "../src/lead/nextLeadersMath.js";

test("isMinerviniTrendTemplate requires all 7 tt_mask bits plus RS >= 70", () => {
  assert.equal(trendTemplateCount({ tt_mask: 127, rs_rank: 85 }), 8);
  assert.equal(isMinerviniTrendTemplate({ tt_mask: 127, rs_rank: 85 }), true);
  assert.equal(isMinerviniTrendTemplate({ tt_mask: 127, rs_rank: 65 }), false);
  assert.equal(isMinerviniTrendTemplate({ tt_mask: 63, rs_rank: 95 }), false);
});

test("detectCode33 identifies 3 consecutive quarters of EPS, Sales, and Margin acceleration", () => {
  const c33 = detectCode33({
    quarters: [
      { eps_yoy: 62, sales_yoy: 38, net_margin: 18.5 },
      { eps_yoy: 41, sales_yoy: 29, net_margin: 15.0 },
      { eps_yoy: 22, sales_yoy: 21, net_margin: 12.1 },
    ],
  });
  assert.equal(c33.isCode33, true);
  assert.equal(c33.isDualAccel, true);

  const flat = detectCode33({
    quarters: [
      { eps_yoy: 20, sales_yoy: 15, net_margin: 10 },
      { eps_yoy: 35, sales_yoy: 22, net_margin: 12 },
      { eps_yoy: 40, sales_yoy: 25, net_margin: 14 },
    ],
  });
  assert.equal(flat.isCode33, false);
  assert.equal(flat.isDualAccel, false);
});

test("detectVcpTightness detects contraction + VDU and rejects buyout-pinned stocks", () => {
  const good = detectVcpTightness({
    adr5: 2.8,
    adr20: 4.5,
    vcs_score: 42,
    base_weeks: 5,
    base_pos_pct: 78,
    pullback_vol_ratio: 0.65,
    two_day_tight: 1,
  });
  assert.equal(good.pass, true);
  assert.equal(good.vcp, true);
  assert.equal(good.vdu, true);
  assert.equal(good.tight, true);

  // Deal-pinned stock (adr20 < 0.7%, tight range) must NOT trigger VCP
  const pinned = detectVcpTightness({
    adr5: 0.2,
    adr20: 0.4,
    vcs_score: 70,
    base_weeks: 8,
    pullback_vol_ratio: 0.5,
    two_day_tight: 1,
  });
  assert.equal(pinned.pass, false);
});

test("detectOhlcLeaderSignals detects David Ryan ANTS (MVP) and O'Neil 3 Weeks Tight (3WT)", () => {
  // 55 daily bars: first 35 flat on 1M vol, last 15 steady up (13/15 up days, +26% gain, 1.5x vol)
  const bars = [];
  let px = 50;
  for (let i = 0; i < 40; i++) {
    bars.push({ date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}`, close: px, volume: 1_000_000 });
  }
  for (let i = 0; i < 15; i++) {
    px = i === 5 || i === 11 ? px * 0.996 : px * 1.022;
    bars.push({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, close: +px.toFixed(2), volume: 1_800_000 });
  }
  const antSig = detectOhlcLeaderSignals(bars, false);
  assert.equal(antSig.ants, "MVP");
  assert.match(antSig.antsTip, /ANTS \(MVP\)/);

  // Weekly bars with 3 consecutive tight closes within 1.0% above 10w MA
  const weeklyBars = [
    ...Array.from({ length: 10 }, (_, i) => ({ date: `2026-08-${String(i + 1).padStart(2, "0")}`, close: 80 + i * 2, volume: 5_000_000 })),
    { date: "2026-11-14", close: 100.0, volume: 4_000_000 },
    { date: "2026-11-21", close: 100.6, volume: 3_500_000 },
    { date: "2026-11-28", close: 100.9, volume: 3_200_000 },
  ];
  const wtSig = detectOhlcLeaderSignals(weeklyBars, true);
  assert.equal(wtSig.threeWeeksTight, true);
  assert.match(wtSig.threeWeeksTightTip, /3WT/);
});

test("scoreNextLeader ranks multi-pillar O'Neil/Minervini/Ryan leader high and rejects extended chases", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const leader = scoreNextLeader({}, {
    ticker: "ECO",
    close: 42.5,
    avg_dollar_vol_raw: 65e6,
    adr20: 4.5,
    adr5: 3.1,
    off_52w_high: -4.2,
    sma20_pct: 2.1,
    tt_mask: 127,
    rs_rank: 96,
    rs_line_new_high: 1,
    eps_rating: 92,
    roe: 0.24,
    base_weeks: 5,
    base_pos_pct: 75,
    pullback_vol_ratio: 0.68,
    two_day_tight: 1,
    pp_count_30d: 3,
    udv20: 1.6,
    hv52_date: "2026-11-20",
    ipo_date: "2023-04-12",
    quarters: [
      { eps_yoy: 80, sales_yoy: 45, net_margin: 22 },
      { eps_yoy: 52, sales_yoy: 32, net_margin: 18 },
      { eps_yoy: 28, sales_yoy: 22, net_margin: 14 },
    ],
  }, { now: 88, st: "lead" }, now);

  assert.equal(leader.qualifies, true);
  assert.ok(leader.score >= 85, `expected elite score >= 85, got ${leader.score}`);
  assert.ok(leader.tags.includes("TT8"));
  assert.ok(leader.tags.includes("RS-NH"));
  assert.ok(leader.tags.includes("C33"));
  assert.ok(leader.tags.includes("VCP"));
  assert.ok(leader.tags.includes("VDU"));

  // Extended +4x ADR above 20d -> rejected (not an early next leader!)
  const extended = scoreNextLeader({}, {
    ticker: "CHASE",
    close: 100,
    avg_dollar_vol_raw: 80e6,
    adr20: 4.0,
    off_52w_high: 0,
    sma20_pct: 18.0,
    tt_mask: 127,
    rs_rank: 98,
  }, null, now);
  assert.equal(extended.qualifies, false);
});
