import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBreadthWaveSeries,
  buildQqqBreadthWaveSeries,
  diagnoseMarketPosture,
  buildRoc2QuadrantData,
  buildThemeTrajectoryFlow,
  buildDayByDayLayerHeatmap,
  selectDailyBriefIndexEntries,
  normalizeHistoricalDaySetups,
} from "../src/lead/atlasMath.js";

test("buildBreadthWaveSeries merges breadth + ad_history and diagnoses Bifurcated Rotation", () => {
  const breadth = {
    history: [
      { date: "2026-11-27", p20: 50.3, p50: 48.0, p200: 53.0, p1020: 39.0 },
      { date: "2026-12-01", p20: 63.7, p50: 52.7, p200: 54.4, p1020: 43.3 },
      { date: "2026-12-02", p20: 66.7, p50: 55.0, p200: 55.7, p1020: 47.0 },
      { date: "2026-12-03", p20: 65.0, p50: 54.7, p200: 53.7, p1020: 49.3 },
      { date: "2026-12-04", p20: 54.7, p50: 52.7, p200: 55.4, p1020: 51.0 },
    ],
    ad_history: [
      { date: "2026-12-04", adv: 1389, dec: 1521, nh: 288, nl: 154 },
    ],
  };

  const series = buildBreadthWaveSeries(breadth, 10);
  assert.equal(series.length, 5);
  assert.equal(series[4].nh, 288);
  assert.equal(series[4].phase, "ROTATION");

  const posture = diagnoseMarketPosture(series, 8);
  assert.equal(posture.tone, "warn");
  assert.ok(posture.label.includes("BIFURCATED ROTATION"));

  const qqqSeries = buildQqqBreadthWaveSeries({
    history: [
      { date: "2026-12-02", qqq: 666.26, p20: 70.8, p50: 55.7, p200: 52.8, adv: 53, dec: 52 },
      { date: "2026-12-03", qqq: 672.16, p20: 65.1, p50: 54.7, p200: 51.9, adv: 50, dec: 56 },
      { date: "2026-12-04", qqq: 654.41, p20: 58.5, p50: 53.8, p200: 50.9, adv: 44, dec: 61 },
    ],
  }, 10);
  assert.equal(qqqSeries.length, 3);
  assert.equal(qqqSeries[2].qqq, 654.41);
  assert.equal(qqqSeries[2].p20, 58.5);
  assert.equal(qqqSeries[2].pctAdv, 42);
});

test("buildRoc2QuadrantData, buildThemeTrajectoryFlow, and buildDayByDayLayerHeatmap classify layers accurately", () => {
  const layers = [
    { key: "cyber|Cloud + Network Sec", themeId: "cyber", theme: "Cyber", name: "Cloud + Network Sec", st: "lead", now: 99, w1: 89, w2: 94, m1: 75, holds: [{ t: "RBRK" }, { t: "AKAM" }] },
    { key: "software|CDN + Edge Cloud", themeId: "software", theme: "Software", name: "CDN + Edge Cloud", st: "lag", now: 83, w1: 27, w2: 42, m1: 29, holds: [{ t: "NET" }] },
    { key: "re|RE Services", themeId: "re", theme: "Real Estate", name: "RE Services", st: "lag", now: 37, w1: 69, w2: 38, m1: 43, holds: [{ t: "CBRE" }] },
    { key: "health|Biotech", themeId: "health", theme: "Healthcare", name: "Biotech", st: "lead", now: 98, w1: 96, w2: 95, m1: 90, holds: [{ t: "ETON" }] },
  ];

  const nonHealth = buildRoc2QuadrantData(layers, { excludeHealth: true });
  assert.equal(nonHealth.length, 3);
  assert.equal(nonHealth[0].name, "CDN + Edge Cloud");
  assert.ok(nonHealth[0].roc2 >= 50);
  assert.equal(nonHealth.find((x) => x.name === "RE Services").quad, "rollover");

  const withHealth = buildRoc2QuadrantData(layers, { excludeHealth: false });
  assert.equal(withHealth.length, 4);

  const flow = buildThemeTrajectoryFlow(layers);
  assert.equal(flow[0].theme, "Cyber");
  assert.equal(flow[0].d1m, 24);

  const rankHistory = {
    "2026-12-01": { layers: { "software|CDN + Edge Cloud": 27, "cyber|Cloud + Network Sec": 89, "re|RE Services": 69 } },
    "2026-12-02": { layers: { "software|CDN + Edge Cloud": 45, "cyber|Cloud + Network Sec": 93, "re|RE Services": 55 } },
    "2026-12-03": { layers: { "software|CDN + Edge Cloud": 68, "cyber|Cloud + Network Sec": 96, "re|RE Services": 44 } },
    "2026-12-04": { layers: { "software|CDN + Edge Cloud": 83, "cyber|Cloud + Network Sec": 99, "re|RE Services": 37 } },
  };
  const risers = buildDayByDayLayerHeatmap(rankHistory, layers, { days: 4, mode: "risers" });
  assert.equal(risers.dates.length, 4);
  assert.equal(risers.rows[0].name, "CDN + Edge Cloud");
  assert.equal(risers.rows[0].delta5d, 56);

  const faders = buildDayByDayLayerHeatmap(rankHistory, layers, { days: 4, mode: "faders" });
  assert.equal(faders.rows[0].name, "RE Services");
  assert.equal(faders.rows[0].delta5d, -32);
});

test("selectDailyBriefIndexEntries and normalizeHistoricalDaySetups compute live returns cleanly", () => {
  const briefIdx = {
    briefs: [
      { date: "2026-12-03", file: "brief-2026-12-03-am.json", label: "AM" },
      { date: "2026-12-03", file: "brief-2026-12-03-pm.json", label: "PM", regime: "Watch" },
      { date: "2026-12-02", file: "brief-2026-12-02-pm.json", label: "PM" },
    ],
  };
  const zangerIdx = {
    briefs: [
      { date: "2026-12-04", file: "zanger-2026-12-04-2344.json", label: "23:44" },
    ],
  };
  const days = selectDailyBriefIndexEntries(briefIdx, zangerIdx, 5);
  assert.deepEqual(days.map((d) => d.date), ["2026-12-04", "2026-12-03", "2026-12-02"]);
  assert.equal(days[1].briefFile, "brief-2026-12-03-pm.json");

  const norm = normalizeHistoricalDaySetups({
    date: "2026-12-02",
    zangerSnap: {
      bestSetups: {
        tier1: [{ ticker: "QLYS", confluenceScore: 5, grade: "A", theme: "Cyber", layer: "Threat Ops", screens: ["Go-To", "Early"], confluenceTags: ["SURGING"], price: 211.24, rs: 93 }],
      },
    },
    briefSnap: {
      headline: "Cyber Surge",
      regime: { status: "Confirmed Uptrend", exposure: "70%–85%", qqq: {}, spy: {}, iwm: {}, breadth: {} },
      focusSetups: [{ ticker: "OKTA", grade: "A+", theme: "Cyber", layer: "Platform", price: 210.34, rs: 97 }],
    },
    stockMap: { QLYS: { close: 243.81 }, OKTA: { close: 228.41 } },
  });
  assert.equal(typeof norm.regime, "string");
  assert.ok(norm.regime.includes("Confirmed Uptrend"));
  assert.ok(norm.regime.includes("70%–85%"));
  assert.equal(norm.setups.length, 2);
  assert.equal(norm.setups[0].ticker, "QLYS");
  assert.ok(norm.setups[0].retPct > 15);
  assert.ok(norm.setups[0].rMult > 2.1);
});
