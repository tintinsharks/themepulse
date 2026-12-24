import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateExecutionFlags,
  evaluateMarketGuardrail,
  partitionSurgingLayers,
} from "../src/lead/executionGuardrails.js";

test("evaluateExecutionFlags approves clean institutional breakouts with VOL OK", () => {
  const res = evaluateExecutionFlags(
    { chg: 3.2, zvr: 2.3, cr: 79, fromOpen: 2.1, open: 106.9, price: 109.22, prevClose: 105.83 },
    { price_pct_90d: 35, base_weeks: 5, consol_valid: true, profit_margin: 0.08, dvol_wow_chg: 12 }
  );
  assert.equal(res.volConfirmed, true);
  assert.equal(res.isCleanConfirmed, true);
  assert.equal(res.flags.length, 0);
  assert.equal(res.shortLabel, "✅ VOL OK");
  assert.equal(res.label, "✅ VOL OK");
  assert.equal(res.statusTone, "green");
  assert.equal(res.sortRank, 5);
});

test("evaluateExecutionFlags catches GAP FADE on analyst-upgrade gaps trading below open (SN & SG cases)", () => {
  // Dec 14 SN: gapped from $241.23 to $245.00 (+1.56%), slipped to $244.50 (-0.20% from open)
  const sn = evaluateExecutionFlags(
    { chg: 1.36, zvr: 1.4, cr: 80, open: 245.0, price: 244.5, prevClose: 241.23 },
    { profit_margin: 0.11, price_pct_90d: 34, base_weeks: 2.4 }
  );
  assert.ok(sn.flags.some((f) => f.code === "GAP_FADE"), "Expected GAP_FADE on SN");
  assert.equal(sn.volConfirmed, false, "GAP_FADE must block volConfirmed even with ZVR >= 1.3 and CR >= 75");
  assert.equal(sn.isCleanConfirmed, false);
  assert.equal(sn.statusTone, "red");

  // Dec 14 SG: gapped +2.5% (chg +0.3%, fromOpen -2.15%) using chg/fromOpen fallback
  const sg = evaluateExecutionFlags(
    { chg: 0.3, zvr: 0.9, cr: 23, fromOpen: -2.15 },
    { price_pct_90d: 124, base_weeks: 2, consol_valid: false, profit_margin: -0.2 }
  );
  assert.ok(sg.flags.some((f) => f.code === "GAP_FADE"));
  assert.ok(sg.flags.some((f) => f.code === "WEAK_CR"));
  assert.ok(sg.flags.some((f) => f.code === "EXT_BASE"));
  assert.ok(sg.flags.some((f) => f.code === "UNPROFITABLE"));
  assert.equal(sg.statusTone, "red");
});

test("evaluateExecutionFlags catches THIN VOL and CHASE on light-volume morning pops", () => {
  const res = evaluateExecutionFlags(
    { chg: 4.5, zvr: 0.8, cr: 95, fromOpen: 3.9 },
    { profit_margin: -0.26, dvol_wow_chg: -30 }
  );
  assert.ok(res.flags.some((f) => f.code === "THIN_VOL"));
  assert.ok(res.flags.some((f) => f.code === "CHASE"));
  assert.ok(res.flags.some((f) => f.code === "UNPROFITABLE"));
  assert.ok(res.flags.some((f) => f.code === "VOL_DRY"));
  assert.equal(res.volConfirmed, false);
  assert.equal(res.isCleanConfirmed, false);
});

test("evaluateMarketGuardrail distinguishes Distribution Trap (LD >= 8), RED LIGHT, CAUTION, and GREEN", () => {
  const trap = evaluateMarketGuardrail({
    market: { decision: "NO", score: 40, regime: "Downtrend", positionSize: "MINIMAL", vix: { price: 22.3 } },
    leaderDamage: { damagedLeaders: Array.from({ length: 8 }, (_, i) => ({ ticker: `L${i}` })) },
  });
  assert.equal(trap.severity, "trap");
  assert.equal(trap.isDistributionTrap, true);
  assert.equal(trap.isRedLight, true);
  assert.match(trap.headline, /LEADER DAMAGE 8/);

  const red = evaluateMarketGuardrail({
    market: { decision: "NO", score: 44, regime: "Downtrend", positionSize: "MINIMAL" },
    leaderDamage: { damagedLeaders: [{ ticker: "SLS" }] },
  });
  assert.equal(red.severity, "red");
  assert.equal(red.isRedLight, true);
  assert.equal(red.isDistributionTrap, false);
  assert.match(red.headline, /RED LIGHT/);

  const caution = evaluateMarketGuardrail({
    market: {
      decision: "CAUTION",
      score: 62,
      regime: "Rally Attempt",
      positionSize: "HALF",
      indices: [{ ticker: "SPY", maStatus: "Below 50 & 200" }, { ticker: "QQQ", maStatus: "Below 50 & 200" }],
    },
    leaderDamage: { damagedLeaders: [] },
  });
  assert.equal(caution.severity, "caution");
  assert.equal(caution.isRedLight, false);

  const squatRed = evaluateMarketGuardrail({
    market: { decision: "CAUTION", score: 62, regime: "Rally Attempt" },
    delta: { holdRate: { holding: 2, totalToday: 6, pct: 33 } },
    leaderDamage: { damagedLeaders: [] },
  });
  assert.equal(squatRed.severity, "red");
  assert.equal(squatRed.isRedLight, true);

  const green = evaluateMarketGuardrail({
    market: {
      decision: "YES",
      score: 78,
      regime: "Confirmed Uptrend",
      indices: [{ ticker: "SPY", maStatus: "Above 20 & 50" }, { ticker: "QQQ", maStatus: "Above 20 & 50" }],
    },
    leaderDamage: { damagedLeaders: [{ ticker: "X" }] },
  });
  assert.equal(green.severity, "green");
  assert.equal(green.isRedLight, false);
});

test("partitionSurgingLayers separates true leadership (Lyr RS >= 50 or ROC2 >= +5) from downtrend relief bounces", () => {
  const input = [
    { theme: "Semiconductors", name: "Equipment", now: 18, roc2: -27, medChg: 4.3 },
    { theme: "AI Infra", name: "Photonics", now: 11, roc2: -4, medChg: 3.0 },
    { theme: "Internet", name: "E-Commerce", now: 68, roc2: 68, medChg: 2.5 },
    { theme: "Cyber", name: "Threat Operations", now: 99, roc2: 1, medChg: 2.0 },
    { theme: "Semiconductors", name: "Semiconductors", now: 12, roc2: 1, medChg: 3.4 },
    { theme: "Infra Build", name: "Construction Materials", now: 46, roc2: 31, medChg: 2.5 },
    { theme: "Consumer", name: "Restaurants + QSR", now: 92, roc2: -2, medChg: 1.5 },
  ];
  const { leadership, reliefBounces } = partitionSurgingLayers(input);
  assert.deepEqual(
    leadership.map((r) => r.name),
    ["E-Commerce", "Threat Operations", "Construction Materials", "Restaurants + QSR"]
  );
  assert.deepEqual(
    reliefBounces.map((r) => r.name),
    ["Equipment", "Photonics", "Semiconductors"]
  );
});
