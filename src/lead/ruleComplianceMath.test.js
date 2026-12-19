import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMPLIANCE_RULES,
  gradeComplianceScore,
  auditCampaignCompliance,
  toIsoWeek,
  isoWeekDateRange,
} from "./ruleComplianceMath.js";
import {
  getBaselineCampaigns,
  simulateCampaigns,
} from "./expectancyMath.js";
import { hydrateBaselineFill } from "./modelBookMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_JSON_PATH = path.resolve(__dirname, "../../public/dashboard_data.json");

function loadDashboardStockMap() {
  const raw = JSON.parse(fs.readFileSync(DASHBOARD_JSON_PATH, "utf8"));
  const map = {};
  for (const s of raw.stocks || []) {
    if (s && s.ticker) map[s.ticker] = s;
  }
  return map;
}

test("COMPLIANCE_RULES exposes all 8 core auditable rules with metadata", () => {
  assert.equal(COMPLIANCE_RULES.length, 8);
  const ids = COMPLIANCE_RULES.map((r) => r.id);
  assert.deepEqual(ids, [
    "loss_cap",
    "stop_cap",
    "init_size",
    "no_lev_etf",
    "no_bleed_sector",
    "cooldown_10d",
    "no_0d_chase",
    "two_strike",
  ]);
  for (const r of COMPLIANCE_RULES) {
    assert.ok(typeof r.label === "string" && r.label.length > 0);
    assert.ok(r.severity === "high" || r.severity === "medium");
    assert.ok(typeof r.description === "string" && r.description.length > 0);
  }
});

test("gradeComplianceScore maps 0–100 thresholds and invalid inputs accurately", () => {
  assert.deepEqual(gradeComplianceScore(100), { grade: "A+", tone: "green" });
  assert.deepEqual(gradeComplianceScore(95), { grade: "A+", tone: "green" });
  assert.deepEqual(gradeComplianceScore(94.9), { grade: "A", tone: "green" });
  assert.deepEqual(gradeComplianceScore(88), { grade: "A", tone: "green" });
  assert.deepEqual(gradeComplianceScore(87.9), { grade: "B", tone: "cyan" });
  assert.deepEqual(gradeComplianceScore(78), { grade: "B", tone: "cyan" });
  assert.deepEqual(gradeComplianceScore(77.9), { grade: "C", tone: "amber" });
  assert.deepEqual(gradeComplianceScore(68), { grade: "C", tone: "amber" });
  assert.deepEqual(gradeComplianceScore(67.9), { grade: "D", tone: "amber" });
  assert.deepEqual(gradeComplianceScore(55), { grade: "D", tone: "amber" });
  assert.deepEqual(gradeComplianceScore(54.9), { grade: "F", tone: "red" });
  assert.deepEqual(gradeComplianceScore(0), { grade: "F", tone: "red" });
  assert.deepEqual(gradeComplianceScore(null), { grade: "—", tone: "muted" });
  assert.deepEqual(gradeComplianceScore(NaN), { grade: "—", tone: "muted" });
});

test("toIsoWeek and isoWeekDateRange compute ISO-8601 week keys and Mon–Fri ranges", () => {
  assert.equal(toIsoWeek("2026-12-18"), "2026-W51");
  assert.equal(isoWeekDateRange("2026-W51"), "Dec 14–18");
  assert.equal(toIsoWeek("2026-12-01"), "2026-W49");
  assert.equal(isoWeekDateRange("2026-W49"), "Nov 30–Dec 4");
  assert.equal(toIsoWeek("2026-01-02"), "2026-W01");
  assert.equal(isoWeekDateRange("2026-W01"), "Dec 29–Jan 2");
  assert.equal(toIsoWeek(null), null);
  assert.equal(isoWeekDateRange("invalid"), "");
});

test("individual rule checks enforce exact boundaries, exemptions, and chronological state", () => {
  const stockMap = {
    NVDA: { sector: "Technology" },
    XOM: { sector: "Energy" },
    AA: { sector: "Basic Materials" },
    SN: { sector: "Consumer Cyclical" },
  };

  // Pass intentionally unsorted campaigns to verify chronological sorting
  const synthetic = [
    // Exact boundary compliant equity trade (-$2,000 exact, -5.0% exact on $40K)
    {
      id: "ok-boundary",
      m: "Jan",
      t: "NVDA#1",
      type: "L",
      cost: 40000,
      proc: 38000,
      entryDate: "2026-01-05",
      exitDate: "2026-01-09",
    },
    // Breaches loss_cap (-$2,001) and stop_cap (-5.0025%)
    {
      id: "breach-caps",
      m: "Feb",
      t: "SN#1",
      type: "L",
      cost: 40000,
      proc: 37999,
      entryDate: "2026-02-02",
      exitDate: "2026-02-05",
    },
    // Option with -50% loss (-$1,500) does NOT breach stop_cap or loss_cap
    {
      id: "ok-opt",
      m: "Feb",
      t: "QQQ_PUT1",
      type: "O",
      cost: 3000,
      proc: 1500,
      entryDate: "2026-02-10",
      exitDate: "2026-02-12",
    },
    // Option roll 1 day after option loss does NOT trigger cooldown_10d
    {
      id: "ok-opt-roll",
      m: "Feb",
      t: "QQQ_PUT2",
      type: "O",
      cost: 3000,
      proc: 9000,
      entryDate: "2026-02-13",
      exitDate: "2026-02-20",
    },
    // Properly pyramided winner ($40K initial entry + adds -> $130K cost, +$12K) is COMPLIANT
    {
      id: "ok-pyramid",
      m: "Mar",
      t: "NVDA#2",
      type: "L",
      cost: 130000,
      proc: 142000,
      entryDate: "2026-03-02",
      exitDate: "2026-03-20",
      fills: [
        { date: "2026-03-02", side: "BUY", role: "entry", qty: 400, absQty: 400, price: 100, amount: -40000 },
        { date: "2026-03-09", side: "ADD", role: "add", qty: 900, absQty: 900, price: 100, amount: -90000 },
        { date: "2026-03-20", side: "SELL", role: "exit", qty: -1300, absQty: 1300, price: 109.23, amount: 142000 },
      ],
    },
    // Oversized initial entry fill (>$100K) breaches init_size even on a winner
    {
      id: "breach-init-win",
      m: "Mar",
      t: "NVDA#3",
      type: "L",
      cost: 110000,
      proc: 115000,
      entryDate: "2026-03-25",
      exitDate: "2026-03-31",
      fills: [
        { date: "2026-03-25", side: "BUY", role: "entry", qty: 1000, absQty: 1000, price: 110, amount: -110000 },
        { date: "2026-03-31", side: "SELL", role: "exit", qty: -1000, absQty: 1000, price: 115, amount: 115000 },
      ],
    },
    // Losing position >$100K breaches init_size
    {
      id: "breach-init-loss",
      m: "Apr",
      t: "SN#2",
      type: "L",
      cost: 120000,
      proc: 118500,
      entryDate: "2026-04-06",
      exitDate: "2026-04-10",
    },
    // Leveraged ETF breaches no_lev_etf (and NOT no_bleed_sector)
    {
      id: "breach-lev",
      m: "Apr",
      t: "SQQQ",
      type: "L",
      cost: 30000,
      proc: 29500,
      entryDate: "2026-04-13",
      exitDate: "2026-04-15",
    },
    // Bleed sector trade breaches no_bleed_sector
    {
      id: "breach-bleed",
      m: "Apr",
      t: "XOM",
      type: "L",
      cost: 25000,
      proc: 25800,
      entryDate: "2026-04-20",
      exitDate: "2026-04-24",
    },
    // 0-day losing chase on equity long
    {
      id: "breach-0d",
      m: "May",
      t: "SN#3",
      type: "L",
      cost: 20000,
      proc: 19600,
      entryDate: "2026-05-04",
      exitDate: "2026-05-04",
    },
    // 0-day WINNING equity long is NOT a losing chase
    {
      id: "ok-0d-win",
      m: "May",
      t: "NVDA#4",
      type: "L",
      cost: 20000,
      proc: 20600,
      entryDate: "2026-05-05",
      exitDate: "2026-05-05",
    },
    // Repeat ticker test (passed OUT OF CHRONOLOGICAL ORDER intentionally):
    // 3rd try: entered 5d after 2nd loss -> breaches BOTH cooldown_10d AND two_strike!
    {
      id: "repeat-3",
      m: "Jun",
      t: "TESTR#3",
      type: "L",
      cost: 20000,
      proc: 19500,
      entryDate: "2026-06-22",
      exitDate: "2026-06-24",
    },
    // 1st try: loss exiting Jun 03
    {
      id: "repeat-1",
      m: "Jun",
      t: "TESTR#1",
      type: "L",
      cost: 20000,
      proc: 19700,
      entryDate: "2026-06-01",
      exitDate: "2026-06-03",
    },
    // 2nd try: entered 12d after 1st loss (Jun 15) -> compliant (>10d cooldown, only 1 prior loss)
    {
      id: "repeat-2",
      m: "Jun",
      t: "TESTR#2",
      type: "L",
      cost: 20000,
      proc: 19600,
      entryDate: "2026-06-15",
      exitDate: "2026-06-17",
    },
  ];

  const audit = auditCampaignCompliance(synthetic, stockMap);
  const byId = Object.fromEntries(audit.rows.map((r) => [r.id, r]));

  assert.equal(byId["ok-boundary"].compliant, true);
  assert.deepEqual(byId["breach-caps"].breaches.map((b) => b.id).sort(), ["loss_cap", "stop_cap"]);
  assert.equal(byId["ok-opt"].compliant, true);
  assert.equal(byId["ok-opt-roll"].compliant, true);
  assert.equal(byId["ok-pyramid"].compliant, true);
  assert.deepEqual(byId["breach-init-win"].breaches.map((b) => b.id), ["init_size"]);
  assert.deepEqual(byId["breach-init-loss"].breaches.map((b) => b.id), ["init_size"]);
  assert.deepEqual(byId["breach-lev"].breaches.map((b) => b.id), ["no_lev_etf"]);
  assert.deepEqual(byId["breach-bleed"].breaches.map((b) => b.id), ["no_bleed_sector"]);
  // SN#3 is 3rd 0-win repeat on SN (after SN#1 loss & SN#2 loss) AND 0d losing chase
  assert.deepEqual(byId["breach-0d"].breaches.map((b) => b.id).sort(), ["no_0d_chase", "two_strike"]);
  assert.equal(byId["ok-0d-win"].compliant, true);

  // Chronological state verified despite unsorted input
  assert.equal(byId["repeat-1"].compliant, true);
  assert.equal(byId["repeat-2"].compliant, true);
  assert.deepEqual(byId["repeat-3"].breaches.map((b) => b.id).sort(), ["cooldown_10d", "two_strike"]);
});

test("auditCampaignCompliance handles empty or null input safely", () => {
  const empty = auditCampaignCompliance([], {});
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.overall.n, 0);
  assert.equal(empty.overall.grade, "—");
  assert.equal(empty.overall.tone, "muted");
  assert.equal(empty.byRule.length, 8);
  assert.equal(empty.byMonth.length, 12);
  assert.equal(empty.byWeek.length, 0);

  const nul = auditCampaignCompliance(null);
  assert.equal(nul.overall.n, 0);
});

test("real 2026 audit against all 253 hydrated baseline campaigns & dashboard_data.json stockMap", () => {
  const stockMap = loadDashboardStockMap();
  assert.ok(Object.keys(stockMap).length > 1000, "Expected populated dashboard stockMap");

  const hydrated = getBaselineCampaigns().map(hydrateBaselineFill);
  assert.equal(hydrated.length, 253);

  // Snapshot original first campaign to verify immutability
  const snapBefore = JSON.stringify(hydrated[0]);
  const audit = auditCampaignCompliance(hydrated, stockMap);
  assert.equal(JSON.stringify(hydrated[0]), snapBefore, "Input campaigns must not be mutated");

  // 1. Exact total reconciliation against verified 2026 Z30-271367 audit ($68,391.91)
  assert.equal(audit.rows.length, 253);
  assert.equal(audit.overall.n, 253);
  assert.equal(audit.overall.compliantCount + audit.overall.violatedCount, 253);
  assert.equal(audit.overall.cleanStats.n, audit.overall.compliantCount);
  assert.equal(audit.overall.violatedStats.n, audit.overall.violatedCount);
  const combinedNet = audit.overall.cleanStats.net + audit.overall.violatedStats.net;
  assert.ok(
    Math.abs(combinedNet - 68391.91) < 0.05,
    `Expected clean + violated net == 68391.91, got ${combinedNet}`
  );

  // 2. Clean 0-Breach trades massively outperform Rule-Breaking trades
  assert.ok(audit.overall.cleanStats.net > 200000, `Expected Clean net > $200K, got ${audit.overall.cleanStats.net}`);
  assert.ok(audit.overall.cleanStats.profitFactor > 5.0, `Expected Clean PF > 5.0, got ${audit.overall.cleanStats.profitFactor}`);
  assert.ok(audit.overall.cleanStats.expectancy > 1400, `Expected Clean expectancy > $1,400, got ${audit.overall.cleanStats.expectancy}`);
  assert.ok(audit.overall.violatedStats.net < -130000, `Expected Violated net < -$130K, got ${audit.overall.violatedStats.net}`);
  assert.ok(audit.overall.violatedStats.profitFactor < 0.2, `Expected Violated PF < 0.2, got ${audit.overall.violatedStats.profitFactor}`);

  // 3. Per-rule breakdown matches verified 2026 forensic counts & sorted worst-first
  assert.equal(audit.byRule.length, 8);
  for (let i = 1; i < audit.byRule.length; i++) {
    assert.ok(
      audit.byRule[i - 1].netPnl <= audit.byRule[i].netPnl,
      "byRule must be sorted by worst dollar impact (ascending netPnl)"
    );
  }
  const ruleMap = Object.fromEntries(audit.byRule.map((r) => [r.id, r]));
  assert.equal(ruleMap.no_0d_chase.breachCount, 13);
  assert.ok(Math.abs(ruleMap.no_0d_chase.netPnl - (-13239.77)) < 0.5);
  assert.equal(ruleMap.cooldown_10d.breachCount, 8);
  assert.ok(Math.abs(ruleMap.cooldown_10d.netPnl - (-10714.56)) < 0.5);
  assert.equal(ruleMap.no_lev_etf.breachCount, 8);
  assert.ok(Math.abs(ruleMap.no_lev_etf.netPnl - (-9915.71)) < 0.5);
  assert.equal(ruleMap.no_bleed_sector.breachCount, 31);
  assert.ok(Math.abs(ruleMap.no_bleed_sector.netPnl - (-10739.85)) < 0.5);

  // two_strike matches simulateCampaigns({ twoStrike: true }) exactly
  const simTwoStrike = simulateCampaigns(hydrated, { twoStrike: true });
  const simSkipped = simTwoStrike.filter((r) => r.skipped);
  assert.equal(ruleMap.two_strike.breachCount, simSkipped.length);
  const simSkippedNet = simSkipped.reduce((s, r) => s + r.pnl, 0);
  assert.ok(Math.abs(ruleMap.two_strike.netPnl - simSkippedNet) < 0.05);

  // 4. Monthly breakdown across Jan–Dec
  assert.equal(audit.byMonth.length, 12);
  assert.equal(audit.byMonth[0].m, "Jan");
  assert.equal(audit.byMonth[11].m, "Dec");
  assert.equal(audit.byMonth.reduce((s, x) => s + x.n, 0), 253);
  const monthlyNet = audit.byMonth.reduce((s, x) => s + x.net, 0);
  assert.ok(Math.abs(monthlyNet - 68391.91) < 0.05);
  const dec = audit.byMonth[11];
  assert.equal(dec.n, 17);
  assert.equal(dec.grade, "C");
  assert.ok(dec.compliancePct > 70);

  // 5. ISO-Weekly breakdown sorted newest-first & covers all 253 hydrated campaigns
  assert.ok(audit.byWeek.length >= 40);
  assert.equal(audit.byWeek.reduce((s, w) => s + w.n, 0), 253);
  for (let i = 1; i < audit.byWeek.length; i++) {
    assert.ok(
      audit.byWeek[i - 1].week > audit.byWeek[i].week,
      `byWeek must be sorted newest-first: ${audit.byWeek[i - 1].week} vs ${audit.byWeek[i].week}`
    );
  }
  const w51 = audit.byWeek.find((w) => w.week === "2026-W51");
  assert.ok(w51, "Expected 2026-W51 in byWeek");
  assert.equal(w51.dateRange, "Dec 14–18");
  assert.equal(w51.n, 3);
  assert.deepEqual(w51.tickers.sort(), ["BOX#2", "SG#2", "SN#3"]);
});
