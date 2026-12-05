import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  UNUSED_STOCK_KEYS,
  encodeDashboardSplit,
  decodeDashboardCore,
  mergeFundamentals,
} from "../src/dashboardCodec.js";
import { withEpsRating, getEarningsBadge } from "../src/lead/math.js";
import { auditTaxonomy, pruneDeadCurated } from "../scripts/audit-taxonomy.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("encodeDashboardSplit + decodeDashboardCore + mergeFundamentals round-trips losslessly for kept fields", () => {
  const sample = {
    pipeline_meta: { last_run: "2026-12-04T21:30:00Z" },
    themes: [{ name: "AI Infra", score: 92 }],
    stocks: [
      {
        ticker: "AAA",
        company: "Alpha Corp",
        sector: "Technology",
        industry: "Semiconductors",
        price: 120,
        close: 120,
        last_bar_date: "2026-12-04",
        rs_rank: 96,
        sma_8w: 110, // unused -> should be stripped
        peg_pattern: "flag", // unused -> should be stripped
        quarters: [
          { label: "Q3-26", eps: 1.5, eps_yoy: 80, revenue: 500_000_000, report_date: "2026-12-01" },
          { label: "Q2-26", eps: 1.1, eps_yoy: 55, revenue: 420_000_000, report_date: "2026-09-01" },
          { label: "Q1-26", eps: 0.9, eps_yoy: 30, revenue: 380_000_000, report_date: "2026-06-01" },
        ],
        annual: [
          { year: 2025, eps: 4.0, revenue: 1_600_000_000 },
          { year: 2024, eps: 2.2, revenue: 1_100_000_000 },
        ],
      },
      {
        ticker: "BBB",
        company: "Beta Corp",
        sector: "Industrials",
        industry: "Aerospace & Defense",
        price: 45,
        close: 45,
        last_bar_date: "2026-12-04",
        rs_rank: 60,
        quarters: [
          { label: "Q3-26", eps: 0.4, eps_yoy: 10, revenue: 150_000_000, report_date: "2026-11-01" },
          { label: "Q2-26", eps: 0.38, eps_yoy: 8, revenue: 145_000_000, report_date: "2026-08-01" },
        ],
        annual: [
          { year: 2025, eps: 1.5, revenue: 580_000_000 },
          { year: 2024, eps: 1.4, revenue: 550_000_000 },
        ],
      },
    ],
  };

  const { core, fundamentals, stats } = encodeDashboardSplit(sample);
  assert.equal(core._format, "tp-core-v1");
  assert.equal(fundamentals._format, "tp-fundamentals-v1");
  assert.equal(fundamentals.last_run, "2026-12-04T21:30:00Z");
  assert.equal(stats.stockCount, 2);
  assert.equal(stats.fundamentalsTickerCount, 2);
  assert.ok(Array.isArray(core.stocks._cols));
  assert.ok(!core.stocks._cols.includes("quarters"));
  assert.ok(!core.stocks._cols.includes("annual"));
  assert.ok(!core.stocks._cols.includes("sma_8w"));
  assert.ok(!core.stocks._cols.includes("peg_pattern"));

  const decoded = decodeDashboardCore(core);
  assert.equal(decoded.stocks.length, 2);
  const aaa = decoded.stocks.find((s) => s.ticker === "AAA");
  const bbb = decoded.stocks.find((s) => s.ticker === "BBB");

  // Pre-baked EPS ratings, revenue fallback, and recent ER badge work BEFORE fundamentals merge
  assert.ok(aaa.eps_rating > bbb.eps_rating);
  assert.equal(aaa.eps_accel, true);
  assert.equal(aaa.last_earnings_actual_revenue, 500_000_000);
  assert.equal(aaa._q0_report_date, "2026-12-01");
  const badge = getEarningsBadge(aaa, new Date("2026-12-04T12:00:00Z"));
  assert.ok(badge && badge.kind === "recent" && badge.days === 3);

  // Unused keys remain stripped
  assert.equal(aaa.sma_8w, undefined);
  assert.equal(aaa.peg_pattern, undefined);
  assert.equal(aaa.quarters, undefined);

  // Merge guard rejects mismatched last_run
  const wrongRun = mergeFundamentals(decoded, { ...fundamentals, last_run: "2026-12-03T00:00:00Z" });
  assert.equal(wrongRun, decoded);

  // Matching merge hydrates quarters & annual immutably
  const hydrated = mergeFundamentals(decoded, fundamentals);
  assert.notEqual(hydrated, decoded);
  assert.equal(hydrated._fundamentalsHydrated, true);
  const aaaFull = hydrated.stocks.find((s) => s.ticker === "AAA");
  assert.deepEqual(aaaFull.quarters, sample.stocks[0].quarters);
  assert.deepEqual(aaaFull.annual, sample.stocks[0].annual);
});

test("decodeDashboardCore passes monolithic dashboard_data.json through untouched", () => {
  const plain = { stocks: [{ ticker: "NVDA", price: 150 }] };
  assert.equal(decodeDashboardCore(plain), plain);
});

test("real dashboard_data.json split shrinks raw size >60% and preserves exact EPS ratings", () => {
  const dashPath = path.join(ROOT, "public/dashboard_data.json");
  const rawBuf = fs.readFileSync(dashPath);
  const raw = JSON.parse(rawBuf.toString("utf8"));

  const { core, fundamentals } = encodeDashboardSplit(raw);
  const coreBytes = Buffer.byteLength(JSON.stringify(core), "utf8");
  assert.ok(
    coreBytes < rawBuf.length * 0.4,
    `Expected core JSON (${coreBytes}) to be <40% of raw (${rawBuf.length})`
  );

  const decoded = decodeDashboardCore(core);
  // Compare pre-baked EPS ratings in decoded core vs live withEpsRating on raw stocks
  const rawMap = Object.fromEntries(raw.stocks.map((s) => [s.ticker, s]));
  const liveRated = withEpsRating(rawMap);
  const decodedMap = Object.fromEntries(decoded.stocks.map((s) => [s.ticker, s]));
  const corePassThroughRated = withEpsRating(decodedMap);

  let checked = 0;
  for (const [ticker, s] of Object.entries(liveRated)) {
    if (s.eps_rating != null) {
      assert.equal(corePassThroughRated[ticker]?.eps_rating, s.eps_rating, `EPS mismatch on ${ticker}`);
      assert.equal(corePassThroughRated[ticker]?.eps_accel, s.eps_accel, `EPS accel mismatch on ${ticker}`);
      checked++;
    }
  }
  assert.ok(checked > 1000, `Expected >1000 EPS-rated stocks verified, got ${checked}`);

  // Merging fundamentals restores quarters/annual for every ticker that had them
  const hydrated = mergeFundamentals(decoded, fundamentals);
  const hydMap = Object.fromEntries(hydrated.stocks.map((s) => [s.ticker, s]));
  for (const s of raw.stocks) {
    if (Array.isArray(s.quarters) && s.quarters.length > 0) {
      assert.equal(hydMap[s.ticker].quarters.length, s.quarters.length);
    }
    if (Array.isArray(s.annual) && s.annual.length > 0) {
      assert.equal(hydMap[s.ticker].annual.length, s.annual.length);
    }
  }
});

test("UNUSED_STOCK_KEYS contains no key referenced by src/ runtime files", () => {
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|jsx)$/.test(ent.name) && ent.name !== "dashboardCodec.js") files.push(full);
    }
  };
  walk(path.join(ROOT, "src"));
  const combined = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  for (const key of UNUSED_STOCK_KEYS) {
    assert.ok(!combined.includes(key), `Key "${key}" in UNUSED_STOCK_KEYS is referenced in src/!`);
  }
});

test("public/data/chain_taxonomy.json has zero dead curated tickers and preserves Bitcoin ETFs", () => {
  const tax = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/chain_taxonomy.json"), "utf8"));
  const dash = JSON.parse(fs.readFileSync(path.join(ROOT, "public/dashboard_data.json"), "utf8"));

  const report = auditTaxonomy(tax, dash);
  assert.equal(report.deadCurated.length, 0, `Found dead curated tickers: ${report.deadCurated.map((d) => d.key).join(", ")}`);
  assert.equal(report.dupWithinLayer.length, 0);

  const btcEtf = tax.drawer.find((d) => d.layer === "Bitcoin ETFs");
  assert.ok(btcEtf && btcEtf.tickers.includes("IBIT"), "Bitcoin ETFs layer should be preserved");

  // Unit-check pruneDeadCurated preserves ETFs and removes dead equities + duplicates
  const syntheticTax = {
    drawer: [
      { theme: "Test", layer: "Equities", tickers: ["NVDA", "NVDA", "DEAD_TICKER"] },
      { theme: "Test", layer: "Crypto ETFs", tickers: ["IBIT", "FBTC"] },
    ],
  };
  const { taxonomy: cleaned, removed, deduped } = pruneDeadCurated(syntheticTax, dash);
  assert.equal(removed, 1);
  assert.equal(deduped, 1);
  assert.deepEqual(cleaned.drawer[0].tickers, ["NVDA"]);
  assert.deepEqual(cleaned.drawer[1].tickers, ["IBIT", "FBTC"]);
});
