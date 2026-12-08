import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeDmiAdx,
  resampleDailyToWeekly,
  evaluateAdxpress,
  evaluateAdxtender,
  detectDmiChartSetups,
  analyzeAdxcellenceBars,
  buildAdxcellenceUniverse,
} from "../src/lead/adxcellenceMath.js";
import { PEAK_LOOKBACK, classify, withEpsRating } from "../src/lead/math.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function makeTradingDates(count, startIso = "2026-01-05") {
  const out = [];
  const dt = new Date(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) out.push(dt.toISOString().slice(0, 10));
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return out;
}

function buildAdxpressSeries() {
  // 40 flat range bars around $60 -> sharp 20-bar breakout -> 3-bar tight pause near 5/10 SMA -> pivot reversal up
  const dates = makeTradingDates(48);
  const bars = [];
  for (let i = 0; i < 40; i++) {
    const base = 60 + Math.sin(i * 0.5) * 0.8;
    bars.push({
      date: dates[i],
      open: base - 0.2,
      high: base + 0.6,
      low: base - 0.6,
      close: base,
      volume: 800_000,
    });
  }
  // 4-day range expansion thrust above 20d high (~$61.5 -> $68.5)
  const thrusts = [
    { o: 60.8, h: 63.0, l: 60.5, c: 62.8 },
    { o: 62.9, h: 65.2, l: 62.6, c: 65.0 },
    { o: 65.1, h: 67.4, l: 64.9, c: 67.1 },
    { o: 67.2, h: 69.0, l: 66.8, c: 68.7 },
  ];
  for (let k = 0; k < thrusts.length; k++) {
    const b = thrusts[k];
    bars.push({ date: dates[40 + k], open: b.o, high: b.h, low: b.l, close: b.c, volume: 2_200_000 });
  }
  // 3-bar tight pause near 5 SMA followed by pivot low reversal up
  const pauseAndRev = [
    { o: 68.6, h: 68.9, l: 67.8, c: 68.1 },
    { o: 68.1, h: 68.4, l: 67.5, c: 67.9 },
    { o: 67.9, h: 68.3, l: 67.4, c: 68.0 },
    { o: 68.1, h: 69.6, l: 67.9, c: 69.4 }, // pivot low reversal up
  ];
  for (let k = 0; k < pauseAndRev.length; k++) {
    const b = pauseAndRev[k];
    bars.push({ date: dates[44 + k], open: b.o, high: b.h, low: b.l, close: b.c, volume: 1_500_000 });
  }
  return bars;
}

function buildAdxtenderSeries() {
  // 45-bar established strong uptrend (ADX > 25) -> 5-bar orderly pullback to 20 EMA -> pivot reversal up
  const dates = makeTradingDates(52);
  const bars = [];
  let px = 32;
  for (let i = 0; i < 45; i++) {
    const step = i < 15 ? 0.15 : 0.45;
    px += step;
    bars.push({
      date: dates[i],
      open: px - step * 0.6,
      high: px + 0.35,
      low: px - 0.45,
      close: px,
      volume: 1_400_000,
    });
  }
  // Orderly 6-bar pullback right down to the 20 EMA without -DMI crossing +DMI
  const pbOffsets = [-0.5, -1.1, -1.7, -2.2, -2.6, -2.85];
  const peak = px;
  for (let k = 0; k < pbOffsets.length; k++) {
    const c = peak + pbOffsets[k];
    bars.push({
      date: dates[45 + k],
      open: c + 0.25,
      high: c + 0.35,
      low: c - 0.55,
      close: c,
      volume: 900_000,
    });
  }
  // Reversal up off 20 EMA pivot low
  const revC = peak - 1.5;
  bars.push({
    date: dates[51],
    open: peak - 2.6,
    high: revC + 0.25,
    low: peak - 2.8,
    close: revC,
    volume: 1_900_000,
  });
  return bars;
}

test("computeDmiAdx computes exact Wilder Directional Movement(13,8) with bullish +DMI > -DMI and rising ADX", () => {
  const bars = buildAdxpressSeries();
  const dmi = computeDmiAdx(bars, 13, 8);
  assert.ok(dmi, "Expected valid DMI(13,8) output");
  assert.equal(dmi.diPeriod, 13);
  assert.equal(dmi.adxPeriod, 8);
  assert.ok(dmi.latest.plusDi > 25, `Expected +DMI > 25, got ${dmi.latest.plusDi}`);
  assert.ok(dmi.latest.plusDi > dmi.latest.minusDi, "Expected +DMI > -DMI");
  assert.ok(dmi.latest.adx > 15, `Expected ADX > 15, got ${dmi.latest.adx}`);
});

test("evaluateAdxpress detects clean 6-rule Dr. Charles Schaap ADXpress breakout-pause-reversal and computes pivot-low stop", () => {
  const bars = buildAdxpressSeries();
  const res = evaluateAdxpress(bars);
  assert.ok(res, "Expected ADXpress evaluation");
  assert.equal(res.type, "ADXpress");
  assert.equal(res.matched, true, `Expected ADXpress match, rules: ${JSON.stringify(res.rules)}`);
  assert.equal(res.status, "TRIGGERED");
  assert.ok(res.rulesPassed >= 5);
  assert.ok(res.trigger > res.stop && res.riskPct > 0 && res.riskPct < 6);
});

test("evaluateAdxtender detects established trend pullback to 20 EMA where ADX cools and -DMI never crosses +DMI", () => {
  const bars = buildAdxtenderSeries();
  const res = evaluateAdxtender(bars);
  assert.ok(res, "Expected ADXtender evaluation");
  assert.equal(res.type, "ADXtender");
  assert.equal(res.matched, true, `Expected ADXtender match, rules: ${JSON.stringify(res.rules)}`);
  assert.ok(res.peakAdx > 25, `Expected prior peak ADX > 25, got ${res.peakAdx}`);
  assert.ok(res.adx < res.peakAdx, "Expected ADX to cool during retracement");
  assert.ok(res.plusDi > res.minusDi, "Expected +DMI to stay above -DMI");
  assert.ok(res.trigger > res.stop && res.riskPct > 0 && res.riskPct < 8);
});

test("resampleDailyToWeekly builds clean ISO-week bars and analyzeAdxcellenceBars computes Daily + Weekly structure", () => {
  const dates = makeTradingDates(160, "2025-06-02");
  const bars = dates.map((d, i) => {
    const c = 40 + i * 0.25;
    return { date: d, open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c, volume: 1_000_000 };
  });
  const weekly = resampleDailyToWeekly(bars);
  assert.ok(weekly.length >= 30 && weekly.length <= 35, `Expected ~32 weekly bars from 160 trading days, got ${weekly.length}`);
  assert.ok(weekly[0].volume >= 4_000_000, "Weekly bar volume should aggregate daily bars");

  const analysis = analyzeAdxcellenceBars(bars);
  assert.ok(analysis?.dailyDmi?.adx > 20);
  assert.ok(analysis?.weeklyDmi?.adx > 20, "Weekly resampled DMI(13,8) should compute cleanly");
});

test("detectDmiChartSetups labels triggered ADXpress (XP) and ADXtender (XT) bars with debouncing", () => {
  const pressBars = buildAdxpressSeries();
  const pressMarkers = detectDmiChartSetups(pressBars);
  assert.ok(pressMarkers.some((m) => m.type === "ADXpress" && m.shortTag === "XP" && m.status === "TRIGGERED"),
    `Expected TRIGGERED XP marker, got: ${JSON.stringify(pressMarkers)}`);
  assert.ok(pressMarkers.every((m) => m.summary && m.stop > 0 && m.trigger > 0));

  const tendBars = buildAdxtenderSeries();
  const tendMarkers = detectDmiChartSetups(tendBars);
  assert.ok(tendMarkers.some((m) => m.type === "ADXtender" && m.shortTag === "XT" && m.status === "TRIGGERED"),
    `Expected TRIGGERED XT marker, got: ${JSON.stringify(tendMarkers)}`);

  // Verify cooldown debouncing prevents adjacent same-type marker spam
  for (let i = 1; i < pressMarkers.length; i++) {
    if (pressMarkers[i].type === pressMarkers[i - 1].type) {
      assert.ok(pressMarkers[i].index - pressMarkers[i - 1].index > 6);
    }
  }
});

test("smoke test: buildAdxcellenceUniverse screens real public/dashboard_data.json broader momentum universe (RS>=70, $20M+, >50d)", () => {
  const dash = JSON.parse(fs.readFileSync(path.join(ROOT, "public/dashboard_data.json"), "utf8"));
  const rot = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/rs_rotation.json"), "utf8"));
  const hist = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/rank_history.json"), "utf8"));
  const chain = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/chain_layers.json"), "utf8"));

  const stockMap = withEpsRating(Object.fromEntries(dash.stocks.map((s) => [s.ticker, s])));
  const members = Object.fromEntries(chain.map((c) => [`${c.themeId}|${c.layer}`, c.tickers || []]));
  const peakDates = Object.keys(hist).sort().slice(-PEAK_LOOKBACK);
  const layers = rot.layers.map((l) => {
    const key = `${l.themeId}|${l.name}`;
    const tks = members[key] || (l.holds || []).map((x) => x.t);
    const ph = peakDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
    const { st, peak } = classify(l, ph.length ? ph : [l.now, l.w1, l.m1]);
    return { ...l, key, tks, hist: ph, st, peak };
  });
  const tickerLayer = {};
  const stPri = { lead: 3, emerg: 2, weak: 1, lag: 0, brk: -1 };
  for (const l of layers) {
    for (const t of l.tks) {
      const prev = tickerLayer[t];
      if (!prev || stPri[l.st] > stPri[prev.st] || (stPri[l.st] === stPri[prev.st] && l.now > prev.now)) {
        tickerLayer[t] = l;
      }
    }
  }

  const res = buildAdxcellenceUniverse({ stockMap, layers, tickerLayer });
  assert.ok(res.all.length > 20, `Expected >20 broader momentum ADXcellence candidates, got ${res.all.length}`);
  assert.ok(res.adxpress.length > 5, `Expected >5 ADXpress candidates, got ${res.adxpress.length}`);
  assert.ok(res.adxtender.length > 5, `Expected >5 ADXtender candidates, got ${res.adxtender.length}`);
  assert.ok(res.hydrateTickers.length > 10 && res.hydrateTickers.length <= 72);
  for (const r of res.all) {
    assert.ok(r.rs >= 70, `Expected RS >= 70, got ${r.t} RS ${r.rs}`);
  }
});
