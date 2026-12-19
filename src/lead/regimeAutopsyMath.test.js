import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { getBaselineCampaigns, computeExpectancyStats } from "./expectancyMath.js";
import { hydrateBaselineFill } from "./modelBookMath.js";
import {
  buildQqqRegimeLookup,
  classifyTrafficLight,
  computeRegimeAutopsy,
  lookupQqqRegime,
} from "./regimeAutopsyMath.js";

function makeSyntheticHistory() {
  // 65 weekdays starting 2026-01-05:
  // Days 0..49: steady uptrend from 500 -> 549 (p20 = 65 => green once warmed up)
  // Days 50..54: still above 21 EMA (550..554), but weak breadth p20 = 40 (=> yellow)
  // Days 55..59: sharp drop below 21 EMA (510..506), strong breadth p20 = 55 (=> yellow)
  // Days 60..64: deep drop below 21 EMA & 50 SMA (480..476), weak breadth p20 = 25 (=> red)
  const history = [];
  const startMs = Date.parse("2026-01-05T00:00:00Z"); // Monday
  let dayOffset = 0;

  while (history.length < 65) {
    const d = new Date(startMs + dayOffset * 86400000);
    dayOffset++;
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const date = d.toISOString().slice(0, 10);
    const idx = history.length;

    let qqq;
    let p20;
    let p50;
    let p200;
    if (idx < 50) {
      qqq = 500 + idx;
      p20 = 65;
      p50 = 62;
      p200 = 70;
    } else if (idx < 55) {
      qqq = 550 + (idx - 50);
      p20 = 40;
      p50 = 55;
      p200 = 68;
    } else if (idx < 60) {
      qqq = 510 - (idx - 55);
      p20 = 55;
      p50 = 48;
      p200 = 60;
    } else {
      qqq = 480 - (idx - 60);
      p20 = 25;
      p50 = 30;
      p200 = 45;
    }

    history.push({ date, qqq, p20, p50, p200, adv: 60, dec: 40 });
  }

  return history;
}

test("classifyTrafficLight maps green, yellow, red, and null boundaries", () => {
  assert.equal(classifyTrafficLight(true, 50), "green");
  assert.equal(classifyTrafficLight(true, 72.5), "green");
  assert.equal(classifyTrafficLight(true, 49.9), "yellow");
  assert.equal(classifyTrafficLight(false, 50), "yellow");
  assert.equal(classifyTrafficLight(false, 49.9), "red");
  assert.equal(classifyTrafficLight(false, 12), "red");
  assert.equal(classifyTrafficLight(null, 60), null);
  assert.equal(classifyTrafficLight(true, null), null);
});

test("buildQqqRegimeLookup computes EMA10, EMA21, SMA50 chronologically and classifies regimes", () => {
  const history = makeSyntheticHistory();
  // Shuffle input to confirm chronological sorting
  const shuffled = [...history].reverse();
  const map = buildQqqRegimeLookup(shuffled);

  assert.ok(map instanceof Map);
  assert.equal(map.size, history.length);

  // Warm-up boundaries: index 0 has null MAs; index 9 has EMA10; index 20 has EMA21; index 49 has SMA50
  const d0 = map.get(history[0].date);
  assert.equal(d0.ema10, null);
  assert.equal(d0.ema21, null);
  assert.equal(d0.sma50, null);
  assert.equal(d0.above21, null);
  assert.equal(d0.trafficLight, null);

  const d9 = map.get(history[9].date);
  assert.equal(typeof d9.ema10, "number");
  assert.equal(d9.above10, true);
  assert.equal(d9.ema21, null);

  const d20 = map.get(history[20].date);
  assert.equal(typeof d20.ema21, "number");
  assert.equal(d20.above21, true);
  assert.equal(d20.sma50, null);
  assert.equal(d20.trafficLight, "green");

  // Index 49: exact SMA50 of 500..549 is 524.5
  const d49 = map.get(history[49].date);
  assert.ok(Math.abs(d49.sma50 - 524.5) < 1e-9);
  assert.equal(d49.above50, true);
  assert.equal(d49.above21, true);
  assert.equal(d49.trafficLight, "green");

  // Index 52: above 21 EMA, weak p20=40 => yellow
  const d52 = map.get(history[52].date);
  assert.equal(d52.above21, true);
  assert.equal(d52.p20, 40);
  assert.equal(d52.trafficLight, "yellow");

  // Index 57: below 21 EMA, strong p20=55 => yellow
  const d57 = map.get(history[57].date);
  assert.equal(d57.above21, false);
  assert.equal(d57.p20, 55);
  assert.equal(d57.trafficLight, "yellow");

  // Index 62: below 21 EMA & below 50 SMA, weak p20=25 => red
  const d62 = map.get(history[62].date);
  assert.equal(d62.above21, false);
  assert.equal(d62.above50, false);
  assert.equal(d62.p20, 25);
  assert.equal(d62.trafficLight, "red");

  // Payload wrapper `{ history }` is also accepted
  const fromWrapper = buildQqqRegimeLookup({ history });
  assert.equal(fromWrapper.size, history.length);
  assert.equal(fromWrapper.get(history[62].date).trafficLight, "red");
});

test("lookupQqqRegime falls back to nearest prior trading day within 4 calendar days", () => {
  const map = buildQqqRegimeLookup(makeSyntheticHistory());
  // 2026-01-09 is Friday (index 4); 2026-01-10 Sat (-1d), 2026-01-11 Sun (-2d)
  const fri = lookupQqqRegime(map, "2026-01-09");
  const sat = lookupQqqRegime(map, "2026-01-10");
  const sun = lookupQqqRegime(map, "2026-01-11");
  assert.equal(fri.date, "2026-01-09");
  assert.equal(sat.date, "2026-01-09");
  assert.equal(sun.date, "2026-01-09");

  // Plain object lookup works identically and enforces 4-day lookback ceiling
  const plainObj = { "2026-03-10": { date: "2026-03-10", trafficLight: "green" } };
  assert.equal(lookupQqqRegime(plainObj, "2026-03-14")?.date, "2026-03-10"); // 4 days later -> hit
  assert.equal(lookupQqqRegime(plainObj, "2026-03-15"), null); // 5 days later -> miss
  assert.equal(lookupQqqRegime(plainObj, "2026-03-09"), null); // prior to bar -> miss
  assert.equal(lookupQqqRegime(plainObj, null), null);
});

test("computeRegimeAutopsy accurately partitions regimes, vehicles, and What-If simulations", () => {
  const history = makeSyntheticHistory();
  const greenDate = history[49].date; // above21=true, above50=true, p20=65 => green
  const yellowAboveDate = history[52].date; // above21=true, above50=true, p20=40 => yellow
  const yellowBelowDate = history[57].date; // above21=false, above50=false, p20=55 => yellow
  const redDate = history[62].date; // above21=false, above50=false, p20=25 => red

  const campaigns = [
    // Green Eq Long winner: +$5,000
    { id: "c1", m: "Mar", t: "NVDA", type: "L", cost: 50000, proc: 55000, entryDate: greenDate },
    // Yellow (above21, weak p20) Eq Long loser: -$1,000
    { id: "c2", m: "Mar", t: "AMD", type: "L", cost: 40000, proc: 39000, entryDate: yellowAboveDate },
    // Yellow (below21, strong p20) Eq Long loser: -$2,000
    { id: "c3", m: "Mar", t: "META", type: "L", cost: 40000, proc: 38000, entryDate: yellowBelowDate },
    // Red Eq Long loser: -$4,000
    { id: "c4", m: "Apr", t: "MU", type: "L", cost: 50000, proc: 46000, entryDate: redDate },
    // Red Option hedge winner: +$3,000
    { id: "c5", m: "Apr", t: "QQQ_PUT1", type: "O", cost: 2000, proc: 5000, entryDate: redDate },
    // Unmatched carryover (no entryDate)
    { id: "c6", m: "Jan", t: "OLD", type: "L", cost: 10000, proc: 12000, carryoverFromPriorYear: true },
    // Unmatched out-of-range date
    { id: "c7", m: "Dec", t: "FAR", type: "L", cost: 10000, proc: 9500, entryDate: "2026-12-30" },
  ];

  const autopsy = computeRegimeAutopsy(campaigns, history);

  assert.equal(autopsy.matchedCount, 5);
  assert.equal(autopsy.unmatchedCount, 2);
  assert.equal(autopsy.totalCount, 7);

  // byQqq21: above21 = c1(+5000), c2(-1000); below21 = c3(-2000), c4(-4000), c5(+3000)
  assert.equal(autopsy.byQqq21.above21.all.n, 2);
  assert.equal(autopsy.byQqq21.above21.all.net, 4000);
  assert.equal(autopsy.byQqq21.above21.eqLong.n, 2);
  assert.equal(autopsy.byQqq21.above21.eqLong.net, 4000);
  assert.equal(autopsy.byQqq21.above21.options.n, 0);

  assert.equal(autopsy.byQqq21.below21.all.n, 3);
  assert.equal(autopsy.byQqq21.below21.all.net, -3000);
  assert.equal(autopsy.byQqq21.below21.eqLong.n, 2);
  assert.equal(autopsy.byQqq21.below21.eqLong.net, -6000);
  assert.equal(autopsy.byQqq21.below21.options.n, 1);
  assert.equal(autopsy.byQqq21.below21.options.net, 3000);

  // byQqq50: above50 = c1, c2; below50 = c3, c4, c5
  assert.equal(autopsy.byQqq50.above50.all.n, 2);
  assert.equal(autopsy.byQqq50.below50.all.n, 3);

  // byBreadthP20: strong = c1(+5000), c3(-2000); weak = c2(-1000), c4(-4000), c5(+3000)
  assert.equal(autopsy.byBreadthP20.strong.all.n, 2);
  assert.equal(autopsy.byBreadthP20.strong.all.net, 3000);
  assert.equal(autopsy.byBreadthP20.weak.all.n, 3);
  assert.equal(autopsy.byBreadthP20.weak.all.net, -2000);

  // byTrafficLight: green = c1; yellow = c2, c3; red = c4, c5
  assert.equal(autopsy.byTrafficLight.green.eqLong.net, 5000);
  assert.equal(autopsy.byTrafficLight.yellow.eqLong.net, -3000);
  assert.equal(autopsy.byTrafficLight.red.eqLong.net, -4000);
  assert.equal(autopsy.byTrafficLight.red.all.net, -1000);

  // regimeSimulation on matched Eq Longs: c1(+5000), c2(-1000), c3(-2000), c4(-4000) => actual = -2000
  const sim = autopsy.regimeSimulation;
  assert.equal(sim.actual.n, 4);
  assert.equal(sim.actual.net, -2000);

  // skipRedEqLong skips c4(-4000) => net = +2000, delta = +4000
  assert.equal(sim.skipRedEqLong.n, 3);
  assert.equal(sim.skipRedEqLong.skippedCount, 1);
  assert.equal(sim.skipRedEqLong.net, 2000);
  assert.equal(sim.skipRedEqLong.deltaNet, 4000);

  // skipBelow21EqLong skips c3(-2000) & c4(-4000) => net = +4000, delta = +6000
  assert.equal(sim.skipBelow21EqLong.n, 2);
  assert.equal(sim.skipBelow21EqLong.skippedCount, 2);
  assert.equal(sim.skipBelow21EqLong.net, 4000);
  assert.equal(sim.skipBelow21EqLong.deltaNet, 6000);

  // halfRiskBelow21 scales c3(-2000 -> -1000) & c4(-4000 -> -2000) => net = +1000, delta = +3000
  assert.equal(sim.halfRiskBelow21.n, 4);
  assert.equal(sim.halfRiskBelow21.affectedCount, 2);
  assert.equal(sim.halfRiskBelow21.skippedCount, 0);
  assert.equal(sim.halfRiskBelow21.net, 1000);
  assert.equal(sim.halfRiskBelow21.deltaNet, 3000);
});

test("smoke test: real 2026 qqq_breadth_history.json + all 253 hydrated baseline campaigns", () => {
  const jsonPath = fileURLToPath(
    new URL("../../public/data/qqq_breadth_history.json", import.meta.url)
  );
  const payload = JSON.parse(readFileSync(jsonPath, "utf8"));
  assert.ok(Array.isArray(payload.history) && payload.history.length >= 700);

  const regimeMap = buildQqqRegimeLookup(payload.history);
  assert.equal(regimeMap.size, payload.history.length);

  // Verify last bar (2026-12-18) has full indicators
  const latest = regimeMap.get("2026-12-18");
  assert.ok(latest);
  assert.equal(typeof latest.ema10, "number");
  assert.equal(typeof latest.ema21, "number");
  assert.equal(typeof latest.sma50, "number");
  assert.ok(["green", "yellow", "red"].includes(latest.trafficLight));

  const hydrated = getBaselineCampaigns().map(hydrateBaselineFill);
  assert.equal(hydrated.length, 253);

  const autopsy = computeRegimeAutopsy(hydrated, payload.history);
  assert.equal(autopsy.totalCount, 253);
  assert.equal(autopsy.matchedCount + autopsy.unmatchedCount, 253);
  assert.equal(autopsy.matchedCount, 236);
  assert.equal(autopsy.unmatchedCount, 17);

  // Conservation across every regime partition
  const totalMatchedStats = computeExpectancyStats(autopsy.matchedRows, false);

  assert.equal(
    autopsy.byQqq21.above21.all.n + autopsy.byQqq21.below21.all.n,
    autopsy.matchedCount
  );
  assert.ok(
    Math.abs(
      autopsy.byQqq21.above21.all.net + autopsy.byQqq21.below21.all.net - totalMatchedStats.net
    ) < 0.01
  );

  assert.equal(
    autopsy.byQqq50.above50.all.n + autopsy.byQqq50.below50.all.n,
    autopsy.matchedCount
  );
  assert.ok(
    Math.abs(
      autopsy.byQqq50.above50.all.net + autopsy.byQqq50.below50.all.net - totalMatchedStats.net
    ) < 0.01
  );

  assert.equal(
    autopsy.byBreadthP20.strong.all.n + autopsy.byBreadthP20.weak.all.n,
    autopsy.matchedCount
  );
  assert.ok(
    Math.abs(
      autopsy.byBreadthP20.strong.all.net + autopsy.byBreadthP20.weak.all.net - totalMatchedStats.net
    ) < 0.01
  );

  assert.equal(
    autopsy.byTrafficLight.green.all.n +
      autopsy.byTrafficLight.yellow.all.n +
      autopsy.byTrafficLight.red.all.n,
    autopsy.matchedCount
  );
  assert.ok(
    Math.abs(
      autopsy.byTrafficLight.green.all.net +
        autopsy.byTrafficLight.yellow.all.net +
        autopsy.byTrafficLight.red.all.net -
        totalMatchedStats.net
    ) < 0.01
  );

  // Vehicle partition conservation inside byQqq21
  for (const bucket of [autopsy.byQqq21.above21, autopsy.byQqq21.below21]) {
    assert.equal(bucket.eqLong.n + bucket.eqShort.n + bucket.options.n, bucket.all.n);
    assert.ok(
      Math.abs(bucket.eqLong.net + bucket.eqShort.net + bucket.options.net - bucket.all.net) < 0.01
    );
  }

  // Exact simulation mathematical invariants
  const sim = autopsy.regimeSimulation;
  assert.equal(sim.actual.n, 215);
  assert.equal(sim.skipRedEqLong.n + autopsy.byTrafficLight.red.eqLong.n, sim.actual.n);
  assert.ok(
    Math.abs(sim.skipRedEqLong.deltaNet - -autopsy.byTrafficLight.red.eqLong.net) < 0.01
  );
  assert.equal(sim.skipBelow21EqLong.n, autopsy.byQqq21.above21.eqLong.n);
  assert.ok(Math.abs(sim.skipBelow21EqLong.net - autopsy.byQqq21.above21.eqLong.net) < 0.01);
  assert.ok(
    Math.abs(sim.halfRiskBelow21.deltaNet - -0.5 * autopsy.byQqq21.below21.eqLong.net) < 0.01
  );
  assert.ok(
    sim.skipBelow21EqLong.maxDrawdown.dollars > sim.actual.maxDrawdown.dollars,
    "Skipping below-21 EMA entries should reduce peak-to-trough max drawdown"
  );
});
