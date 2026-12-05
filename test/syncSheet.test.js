import test from "node:test";
import assert from "node:assert/strict";
import {
  formatTierLabel,
  classifyRegime,
  inferPrimaryPreset,
  detectEntryWindow,
  dedupeNewSetups,
  buildMoversLogRow,
  buildDailySessionRow,
} from "../scripts/sync-sheet-setups.mjs";

test("sync-sheet helpers format non-date Tier labels, classify DMG regimes, and dedupe YYYY-MM-DD-TICKER", () => {
  assert.equal(formatTierLabel(5, false), "T1 (5/5)");
  assert.equal(formatTierLabel(4, false), "T1 (4/5)");
  assert.equal(formatTierLabel(3, false), "T2 (3/5)");
  assert.equal(formatTierLabel(4, true), "Coiled Watch");

  assert.equal(classifyRegime(2), "Clean (0-4 DMG)");
  assert.equal(classifyRegime(6), "Watch (5-7 DMG)");
  assert.equal(classifyRegime(9), "Caution (8+ DMG)");

  assert.equal(inferPrimaryPreset(["Go-To", "Early", "BO"]), "Early");
  assert.equal(inferPrimaryPreset(["Go-To", "Tight Bases"]), "Tight Bases (2DT)");
  assert.equal(inferPrimaryPreset(["Pullback"]), "Pullback (ROC²)");
  assert.equal(inferPrimaryPreset(["Go-To", "BO"]), "★ Go-To");

  assert.equal(detectEntryWindow({ hours: 10, minutes: 0 }), "Intraday Open");
  assert.equal(detectEntryWindow({ hours: 12, minutes: 30 }), "Intraday Midday");
  assert.equal(detectEntryWindow({ hours: 15, minutes: 30 }), "Power Hour");
  assert.equal(detectEntryWindow({ hours: 16, minutes: 30 }), "EOD Review");

  const netNew = dedupeNewSetups(
    ["2026-12-04-RBRK", "2026-12-04-BLMN"],
    [{ ticker: "RBRK" }, { ticker: "EXTR" }, { ticker: "EXTR" }, { ticker: "CBRL" }],
    "2026-12-04"
  );
  assert.deepEqual(netNew.map((x) => x.ticker), ["EXTR", "CBRL"]);
});

test("buildMoversLogRow emits exact 30-col schema with row-aligned GOOGLEFINANCE formulas", () => {
  const row = buildMoversLogRow(
    28,
    {
      ticker: "RBRK",
      screens: ["Go-To", "Early", "BO"],
      confluenceScore: 5,
      confluenceTags: ["SURGING", "3× SCR", "TAPE", "FRESH", "POST-ER"],
      theme: "Cyber",
      layer: "Cloud + Network Sec",
      grade: "A+",
      rs: 94,
      layerRs: 99,
      roc2: 15,
      price: 122.65,
      zvr: 2.1,
      cr: 100,
      topHeadline: "Rubrik beats Q3 estimates",
    },
    {
      dateStr: "2026-12-04",
      windowLabel: "EOD Review",
      regimeLabel: "Caution (8+ DMG)",
      spyRef: 728.08,
      isCoiledWatch: false,
    }
  );
  assert.equal(row.length, 30);
  assert.equal(row[0], '=IF(E28="","",TEXT(B28,"yyyy-mm-dd")&"-"&E28)');
  assert.equal(row[3], "T1 (5/5)");
  assert.equal(row[4], "RBRK");
  assert.equal(row[17], '=IF(ISNUMBER(O28),ROUND(O28*0.93,2),"")');
  assert.ok(row[22].includes('GOOGLEFINANCE(E28,"high"'));
  assert.ok(row[23].includes('GOOGLEFINANCE(E28,"low"'));
  assert.ok(row[26].includes('IF(AB28="YES",-1,T28/0.07)'));
  assert.equal(row[28], "WATCH");

  const daily = buildDailySessionRow(
    {
      market: {
        indices: [{ ticker: "SPY", price: 728.08, change: -1.5 }],
        vix: { price: 17.8 },
      },
      leaderDamage: { damagedLeaders: new Array(8).fill({}) },
      liveLayerHeat: { surging: [{ theme: "Cyber", name: "Cloud", medChg: 3.2 }] },
      bestSetups: { tier1: [{ ticker: "RBRK", confluenceScore: 5 }] },
      zangerMovers: [{ isBreakout: true }],
    },
    "2026-12-04"
  );
  assert.equal(daily.length, 13);
  assert.equal(daily[0], "2026-12-04");
  assert.equal(daily[7], "Caution (8+ DMG)");
  assert.ok(daily[11].includes("RBRK (5/5)"));
});
