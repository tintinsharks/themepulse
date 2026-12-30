import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSchwabChainPayload } from "../api/_lib/schwab.js";

test("normalizeSchwabChainPayload converts real Schwab Market Data JSON into ThemePulse options bundle", () => {
  const nowMs = Date.parse("2026-12-30T15:00:00Z");
  const sample = {
    symbol: "FROG",
    status: "SUCCESS",
    underlyingPrice: 126.42,
    volatility: 61.9,
    underlying: {
      description: "JFrog Ltd.",
      mark: 126.42,
      close: 120.58,
      percentChange: 4.84,
    },
    callExpDateMap: {
      "2026-12-18:0": {
        "125.0": [{ symbol: "FROG  261218C00125000", strikePrice: 125, bid: 1, ask: 2, last: 1.5, volatility: 50 }],
      },
      "2027-01-15:16": {
        "145.0": [
          {
            symbol: "FROG  270115C00145000",
            strikePrice: 145,
            bid: 1.25,
            ask: 1.45,
            last: 1.35,
            netChange: 0.25,
            percentChange: 22.7,
            totalVolume: 84,
            openInterest: 412,
            volatility: 58.4,
            delta: 0.172,
            gamma: 0.0152,
            theta: -0.091,
            vega: 0.068,
            inTheMoney: false,
          },
        ],
      },
    },
    putExpDateMap: {
      "2027-01-15:16": {
        "105.0": [
          {
            symbol: "FROG  270115P00105000",
            strikePrice: 105,
            bid: 2.1,
            ask: 2.3,
            last: 2.2,
            totalVolume: 55,
            openInterest: 310,
            volatility: 64.2,
            delta: -0.185,
            gamma: 0.014,
            theta: -0.095,
            vega: 0.071,
            inTheMoney: false,
          },
        ],
        "90.0": [
          {
            symbol: "FROG  270115P00090000",
            strikePrice: 90,
            bid: 0.45,
            ask: 0.65,
            last: 0.55,
            totalVolume: 12,
            openInterest: 180,
            volatility: -999,
            delta: -999,
            inTheMoney: false,
          },
        ],
      },
    },
  };

  const out = normalizeSchwabChainPayload(sample, "FROG", nowMs);
  assert.ok(out);
  assert.equal(out.source, "schwab");
  assert.equal(out.ticker, "FROG");
  assert.equal(out.spot, 126.42);
  assert.equal(out.iv30, 0.619);
  assert.equal(out.stale, false);
  // Expired 2026-12-18 must be purged!
  assert.equal(out.expirations.length, 1);
  assert.equal(out.expirations[0].date, "2027-01-15");

  const ch = out.byExp.get(out.expirations[0].unix);
  assert.equal(ch.calls.length, 1);
  assert.equal(ch.calls[0].sym, "FROG270115C00145000");
  assert.equal(ch.calls[0].iv, 0.584);
  assert.equal(ch.calls[0].delta, 0.172);

  assert.equal(ch.puts.length, 2);
  // -999 sentinel values sanitized cleanly to null
  assert.equal(ch.puts[0].strike, 90);
  assert.equal(ch.puts[0].iv, null);
  assert.equal(ch.puts[0].delta, null);
  assert.equal(ch.puts[1].strike, 105);
  assert.equal(ch.puts[1].iv, 0.642);
  assert.equal(ch.puts[1].delta, -0.185);
});
