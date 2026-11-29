// ── Closed option-trade parsing + wheel bookkeeping ──
//
// Parses Schwab's "Realized Gain/Loss" CSV export into closed option trades
// and derives the numbers the wheel actually runs on: premium collected,
// capture rate, and effective cost basis on assignment.
//
// Kept as a separate pure module so the parsing and the basis math can be
// unit-tested without a browser. Schwab's export format is not documented and
// has changed across versions, so the column mapping is deliberately fuzzy:
// match on header substrings rather than exact names or fixed positions.

// ── OCC-style option symbol ─────────────────────────────────────────────────
// "-NVDA260812P200"  → short NVDA 08/12/2026 200 put
// "NVDA  260812P00200000" (21-char OCC) is also accepted.
//
// The leading "-" is how Schwab marks a short position in this report, and it
// is the only thing distinguishing a sold put from a bought one. Without it we
// cannot tell a wheel trade from a long-put hedge, so it is preserved.
export function parseOptionSymbol(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const isShort = s.startsWith("-");
  const body = s.replace(/^-/, "").replace(/\s+/g, "");

  // Canonical 21-char OCC: ROOT + YYMMDD + C/P + 8-digit strike (3 implied decimals)
  let m = body.match(/^([A-Z.]{1,6})(\d{6})([CP])(\d{8})$/);
  if (m) {
    return {
      underlying: m[1],
      expiry: occDate(m[2]),
      type: m[3] === "P" ? "PUT" : "CALL",
      strike: Number(m[4]) / 1000,
      short: isShort,
    };
  }

  // Schwab's compact display form: ROOT + YYMMDD + C/P + plain strike
  m = body.match(/^([A-Z.]{1,6})(\d{6})([CP])(\d+(?:\.\d+)?)$/);
  if (m) {
    return {
      underlying: m[1],
      expiry: occDate(m[2]),
      type: m[3] === "P" ? "PUT" : "CALL",
      strike: Number(m[4]),
      short: isShort,
    };
  }

  return null;
}

function occDate(yymmdd) {
  const yy = Number(yymmdd.slice(0, 2));
  // Options expiries are never pre-2000; a 2-digit year always means 20xx.
  return `20${String(yy).padStart(2, "0")}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
}

// ── Number / date coercion ──────────────────────────────────────────────────
// Handles "$1,396.63", "(281.44)" for negatives, "--", "N/A", bare "".
export function parseMoney(v) {
  if (v == null) return null;
  let s = String(v).trim();
  if (!s || s === "--" || s === "-" || /^n\/?a$/i.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  // Schwab writes gains with an explicit leading "+" ("+$1,096.68"), so the
  // sign characters have to come off before the numeric test.
  s = s.replace(/[()$,\s]/g, "").replace(/^[-+]/, "");
  if (!s || !/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

const MONTHS = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

export function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // Month-name form — what the expanded lot view renders on screen
  // ("Apr-09-2025", "Apr 9, 2025"). Only the CSV export uses MM/DD/YYYY, and
  // copying off the screen is the likelier route for a one-off check.
  m = s.match(/^([A-Za-z]{3,9})[-\s]+(\d{1,2}),?[-\s]+(\d{4})$/);
  if (m) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return `${m[3]}-${mo}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

// ── CSV ─────────────────────────────────────────────────────────────────────
// Minimal RFC4180-ish splitter: handles quoted fields containing commas and
// escaped double-quotes, which Schwab's "Name" column reliably contains.
export function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");

// Column resolution by fuzzy header match. Order matters: the first matching
// predicate wins, so more specific tests come first.
const COLUMN_TESTS = [
  ["symbol",    (h) => h === "symbol" || h.startsWith("symbol")],
  ["name",      (h) => h === "name" || h.includes("description")],
  ["closed",    (h) => h.includes("closed") && h.includes("date")],
  ["opened",    (h) => h.includes("opened") && h.includes("date")],
  // Schwab's expanded lot detail labels its date columns by position
  // mechanics ("Acquired" / "Date sold") rather than by trade lifecycle.
  ["acquired",  (h) => h === "acquired" || h === "dateacquired"],
  ["soldDate",  (h) => h === "datesold" || h === "solddate" || h === "sold"],
  ["quantity",  (h) => h === "quantity" || h === "qty" || h.includes("shares")],
  ["proceeds",  (h) => h.includes("proceeds")],
  ["cost",      (h) => h.includes("cost")],
  // Term-specific gain columns must be tested before the generic one.
  ["shortGain", (h) => h.includes("shortterm") && h.includes("gain")],
  ["longGain",  (h) => h.includes("longterm") && h.includes("gain")],
  ["gain",      (h) => h.includes("gain") && !h.includes("%") && !h.includes("percent")],
];

export function resolveColumns(headerCells) {
  const map = {};
  headerCells.forEach((raw, i) => {
    const h = norm(raw);
    if (!h) return;
    for (const [key, test] of COLUMN_TESTS) {
      if (map[key] === undefined && test(h)) { map[key] = i; return; }
    }
  });
  return map;
}

/**
 * Resolve when a trade opened and closed.
 *
 * "Opened Date"/"Closed Date" are already lifecycle-semantic and used as-is.
 * The lot-detail view instead gives "Acquired"/"Date sold", which describe
 * share movement, not the trade. For a SHORT option that ordering is
 * inverted: the sell-to-open comes first and the buy-to-close is the
 * "acquire". Reading those columns literally would report a short put as
 * closing before it opened and yield negative holding periods.
 */
export function lifecycleDates(cols, cells, isShort) {
  const at = (i) => (i !== undefined ? parseDate(cells[i]) : null);
  const opened = at(cols.opened);
  const closed = at(cols.closed);
  if (opened || closed) return { opened, closed };

  const acquired = at(cols.acquired);
  const sold = at(cols.soldDate);
  if (!acquired && !sold) return { opened: null, closed: null };

  return isShort
    ? { opened: sold, closed: acquired }
    : { opened: acquired, closed: sold };
}

const isTotalRow = (cells) => {
  const first = String(cells[0] || "").toLowerCase();
  return first.includes("total") || first.includes("subtotal") || first.startsWith("account");
};

/**
 * Parse a pasted Schwab Realized Gain/Loss export.
 *
 * Tolerates the preamble lines Schwab puts above the header, total/subtotal
 * rows, and stock rows mixed in with options (stock rows are reported
 * separately as `skipped` rather than silently dropped — a wheel that took
 * assignment will have both, and silently eating the stock rows would
 * misstate the picture).
 */
export function parseSchwabRealized(text) {
  const errors = [];
  const trades = [];
  let skippedNonOption = 0;

  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return { trades, errors: ["Nothing pasted."], skippedNonOption };

  // Find the header row: the first line that yields both a symbol and a
  // proceeds/cost column.
  let headerIdx = -1;
  let cols = null;
  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const c = resolveColumns(splitCsvLine(lines[i]));
    if (c.symbol !== undefined && (c.proceeds !== undefined || c.cost !== undefined)) {
      headerIdx = i;
      cols = c;
      break;
    }
  }

  if (headerIdx === -1) {
    return {
      trades,
      errors: ["Could not find a header row with Symbol and Proceeds/Cost columns. Paste the full CSV including its header line."],
      skippedNonOption,
    };
  }

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    if (cells.length < 2 || isTotalRow(cells)) continue;

    const rawSymbol = cells[cols.symbol];
    if (!rawSymbol) continue;

    const opt = parseOptionSymbol(rawSymbol);
    if (!opt) { skippedNonOption++; continue; }

    const proceeds = parseMoney(cells[cols.proceeds]);
    const cost = parseMoney(cells[cols.cost]);

    let gain = cols.gain !== undefined ? parseMoney(cells[cols.gain]) : null;
    if (gain == null && cols.shortGain !== undefined) gain = parseMoney(cells[cols.shortGain]);
    if (gain == null && cols.longGain !== undefined) gain = parseMoney(cells[cols.longGain]);
    // Derive rather than fail — proceeds/cost are the authoritative pair.
    // Round: binary floating point turns 2493.31 - 1396.63 into
    // 1096.6799999999998, which would surface raw in the UI.
    if (gain == null && proceeds != null && cost != null) {
      gain = Math.round((proceeds - cost) * 100) / 100;
    }

    if (proceeds == null && cost == null) {
      errors.push(`${rawSymbol}: no proceeds or cost value`);
      continue;
    }

    // Quantity is absolute; the short/long distinction lives on the symbol.
    const qtyRaw = cols.quantity !== undefined ? parseMoney(cells[cols.quantity]) : null;
    const contracts = qtyRaw != null ? Math.abs(qtyRaw) : null;

    trades.push({
      symbol: String(rawSymbol).trim(),
      underlying: opt.underlying,
      type: opt.type,
      strike: opt.strike,
      expiry: opt.expiry,
      short: opt.short,
      contracts,
      ...lifecycleDates(cols, cells, opt.short),
      // For a short option Schwab reports proceeds = credit received on the
      // sell-to-open and cost = debit paid on the buy-to-close.
      collected: opt.short ? proceeds : cost,
      paid: opt.short ? cost : proceeds,
      realized: gain,
    });
  }

  return { trades, errors, skippedNonOption };
}

// ── Merging imports ─────────────────────────────────────────────────────────

const fullKey = (t) =>
  `${t.symbol}|${t.opened || ""}|${t.closed || ""}|${t.contracts ?? t.shares ?? ""}|${t.collected}|${t.paid}`;
const looseKey = (t) => `${t.symbol}|${t.collected}|${t.paid}`;

/**
 * Merge newly parsed trades into the stored set.
 *
 * Every incoming row claims at most one stored slot, and a claimed slot can't
 * be claimed again. That single rule handles three cases that otherwise
 * conflict:
 *
 *  - Re-importing the same export: each row exactly matches a distinct stored
 *    row, so nothing is added.
 *  - Pasting the on-screen table (no quantity or dates) and later the full
 *    export: no exact match exists, so the row enriches the thinner stored
 *    record instead of duplicating it.
 *  - Several genuinely separate lots of one contract that happen to carry
 *    identical amounts: the first claims a slot, the rest find none free and
 *    are appended. Collapsing them would silently understate premium — real
 *    lot data has pairs differing by a single cent, so identical pairs are
 *    only a rounding coin-flip away.
 */
export function mergeTrades(existing, incoming, now) {
  const stamp = now || new Date().toISOString();
  const store = (existing || []).map((t) => ({ ...t }));
  const claimed = new Set();
  let added = 0, enriched = 0, duplicates = 0;

  const findFree = (pred) => store.findIndex((s, i) => !claimed.has(i) && pred(s));

  for (const t of incoming || []) {
    const exact = findFree((s) => fullKey(s) === fullKey(t));
    if (exact >= 0) { claimed.add(exact); duplicates++; continue; }

    const thinner = findFree(
      (s) =>
        looseKey(s) === looseKey(t) &&
        ((s.contracts == null && t.contracts != null) ||
         (s.shares == null && t.shares != null) ||
         (!s.opened && t.opened) ||
         (!s.closed && t.closed))
    );
    if (thinner >= 0) {
      claimed.add(thinner);
      for (const f of ["contracts", "shares", "opened", "closed", "realized", "gainPct", "basis", "daysHeld"]) {
        const cur = store[thinner][f];
        if ((cur == null || cur === "") && t[f] != null && t[f] !== "") store[thinner][f] = t[f];
      }
      enriched++;
      continue;
    }

    // importedAt is what makes a cross-device "clear all" work: a clear
    // records a timestamp, and anything imported before it is dropped.
    store.push({ ...t, importedAt: t.importedAt || stamp });
    claimed.add(store.length - 1); // so a later identical row can't claim it
    added++;
  }

  return { trades: store, added, enriched, duplicates };
}

/**
 * Drop trades imported before a "clear all".
 *
 * Without this, clearing on one device is undone the moment another device
 * with a stale copy syncs — the union merge would faithfully restore every
 * deleted trade. The timestamp acts as a tombstone: only imports newer than
 * the clear survive. Trades predating the importedAt stamp have no timestamp
 * and are therefore also cleared, which is the intent.
 */
export function applyClearTombstone(trades, clearedAt) {
  if (!clearedAt) return trades || [];
  return (trades || []).filter((t) => t && t.importedAt && t.importedAt > clearedAt);
}

/** Newest of a set of ISO timestamps, or null. */
export function newestStamp(...stamps) {
  return stamps.filter(Boolean).sort().pop() || null;
}

// ── Wheel bookkeeping ───────────────────────────────────────────────────────

const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

/**
 * Aggregate closed trades into wheel metrics.
 *
 * Two different "cost basis" numbers fall out of this, and conflating them is
 * the classic wheel bookkeeping error, so both are returned explicitly:
 *
 *  - taxBasisOnAssignment — for a SINGLE put that gets assigned, the shares'
 *    basis is strike minus that put's own premium. Premium from previously
 *    CLOSED puts does not touch it; those are already realized gains and have
 *    been taxed. This is the number that belongs on a Schedule D.
 *
 *  - economicBasis — strike minus ALL net premium ever collected on the name.
 *    This is the "how much am I really in for" view a wheel trader thinks in.
 *    It is not a tax basis and must never be reported as one.
 */
export function summarizeTrades(trades, opts = {}) {
  const list = (trades || []).filter((t) => {
    if (opts.underlying && t.underlying !== opts.underlying) return false;
    // Premium sold and premium bought are different businesses and must not be
    // averaged. Blending them counts premium PAID as if it were RECEIVED,
    // makes capture rate meaningless, and nets a directional loss against
    // income so neither book's performance is visible.
    if (opts.side === "short" && !t.short) return false;
    if (opts.side === "long" && t.short) return false;
    return true;
  });

  const collected = list.reduce((s, t) => s + (t.collected || 0), 0);
  const paid = list.reduce((s, t) => s + (t.paid || 0), 0);
  const realized = list.reduce((s, t) => s + (t.realized || 0), 0);
  const wins = list.filter((t) => (t.realized || 0) > 0).length;

  const byYear = {};
  for (const t of list) {
    const y = (t.closed || t.expiry || "").slice(0, 4) || "unknown";
    if (!byYear[y]) byYear[y] = { year: y, n: 0, collected: 0, paid: 0, realized: 0 };
    byYear[y].n++;
    byYear[y].collected += t.collected || 0;
    byYear[y].paid += t.paid || 0;
    byYear[y].realized += t.realized || 0;
  }
  const years = Object.values(byYear)
    .map((y) => ({
      ...y,
      collected: r2(y.collected),
      paid: r2(y.paid),
      realized: r2(y.realized),
      capturePct: y.collected > 0 ? r2((y.realized / y.collected) * 100) : null,
    }))
    .sort((a, b) => (a.year < b.year ? -1 : 1));

  // Per-share figures need contract counts; Schwab's screen view omits them,
  // so treat them as unknown rather than assuming 1 contract.
  const withQty = list.filter((t) => t.contracts > 0);
  const missingQty = list.length - withQty.length;

  const perTrade = list.map((t) => {
    const shares = t.contracts > 0 ? t.contracts * 100 : null;
    const premiumPerShare = shares ? (t.collected || 0) / shares : null;
    const netPerShare = shares ? (t.realized || 0) / shares : null;
    const daysHeld = t.opened && t.closed
      ? Math.round((new Date(t.closed) - new Date(t.opened)) / 86400000)
      : null;

    // Collateral is what the trade actually tied up. For a short put that's
    // the cash securing it; a covered call is secured by shares, so its
    // capital commitment isn't comparable and is left null rather than faked.
    const collateral = t.type === "PUT" && t.short && shares ? t.strike * shares : null;
    const roc = collateral ? (t.realized || 0) / collateral : null;
    // Same-day trades still tie up collateral for a day — flooring at 1
    // avoids a divide-by-zero producing an infinite rate.
    const expDays = daysHeld != null ? Math.max(daysHeld, 1) : null;

    return {
      ...t,
      shares,
      premiumPerShare: r2(premiumPerShare),
      netPerShare: r2(netPerShare),
      capturePct: t.collected > 0 ? r2(((t.realized || 0) / t.collected) * 100) : null,
      daysHeld,
      collateral: collateral ? Math.round(collateral) : null,
      rocPct: roc != null ? r2(roc * 100) : null,
      annRocPct: roc != null && expDays ? r2(roc * (365 / expDays) * 100) : null,
      perContract: t.contracts > 0 ? r2((t.realized || 0) / t.contracts) : null,
      perDay: expDays ? r2((t.realized || 0) / expDays) : null,
      // Tax basis had THIS put been assigned instead of closed — its own
      // premium only.
      taxBasisOnAssignment: t.type === "PUT" && t.short && premiumPerShare != null
        ? r2(t.strike - premiumPerShare)
        : null,
    };
  });

  // Dollars first: rank by what was actually made, not by process quality.
  perTrade.sort((a, b) => (b.realized || 0) - (a.realized || 0));

  // Capital efficiency across the whole book. Collateral-days is the honest
  // denominator — $200k tied up for one day and $9k for five are not the
  // same commitment, and summing raw collateral would treat them alike.
  const priced = perTrade.filter((t) => t.collateral);
  const collateralDays = priced.reduce(
    (s, t) => s + t.collateral * Math.max(t.daysHeld ?? 1, 1),
    0
  );
  const pricedRealized = priced.reduce((s, t) => s + (t.realized || 0), 0);
  const totalCollateral = priced.reduce((s, t) => s + t.collateral, 0);

  return {
    count: list.length,
    wins,
    losses: list.length - wins,
    winRatePct: list.length ? r2((wins / list.length) * 100) : null,
    collected: r2(collected),
    paid: r2(paid),
    realized: r2(realized),
    capturePct: collected > 0 ? r2((realized / collected) * 100) : null,
    // Dollar-productivity view
    totalCollateral: totalCollateral ? Math.round(totalCollateral) : null,
    rocPct: totalCollateral ? r2((pricedRealized / totalCollateral) * 100) : null,
    annRocPct: collateralDays ? r2((pricedRealized / collateralDays) * 365 * 100) : null,
    avgPerContract: (() => {
      const n = list.reduce((s, t) => s + (t.contracts || 0), 0);
      return n ? r2(realized / n) : null;
    })(),
    best: perTrade[0] || null,
    // Share of total profit contributed by the top 3 trades — surfaces
    // whether the P/L came from a few sized-up trades or the whole book.
    top3SharePct: (() => {
      if (perTrade.length < 3 || realized <= 0) return null;
      const top3 = perTrade.slice(0, 3).reduce((s, t) => s + (t.realized || 0), 0);
      return r2((top3 / realized) * 100);
    })(),
    years,
    perTrade,
    missingQty,
  };
}

/**
 * Economic basis if assigned `contracts` at `strike`, after applying all net
 * premium collected. Explicitly NOT a tax basis — see summarizeTrades.
 */
export function economicBasis(strike, contracts, netPremium) {
  if (!(strike > 0) || !(contracts > 0)) return null;
  const offset = netPremium / (contracts * 100);
  return { offsetPerShare: r2(offset), basis: r2(strike - offset) };
}

// ── Unified Equity + Option Realized Journal & Minervini Post-Analysis ───────

function parsePercentCell(v) {
  if (v == null) return null;
  let s = String(v).trim();
  if (!s || s === "--" || s === "-" || /^n\/?a$/i.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  s = s.replace(/[()%$,\s]/g, "").replace(/^[-+]/, "");
  if (!s || !/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

function findGainPctColumn(headerCells) {
  for (let i = 0; i < headerCells.length; i++) {
    const raw = String(headerCells[i] || "").toLowerCase();
    if ((raw.includes("gain") || raw.includes("return")) && (raw.includes("%") || raw.includes("percent"))) {
      return i;
    }
  }
  return undefined;
}

function calcDaysHeld(opened, closed) {
  if (!opened || !closed) return null;
  const ms = new Date(closed) - new Date(opened);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round(ms / 86400000));
}

function medianOf(nums) {
  const valid = (nums || []).filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = valid.length >> 1;
  return valid.length % 2 ? r2(valid[mid]) : r2((valid[mid - 1] + valid[mid]) / 2);
}

function meanOf(nums) {
  const valid = (nums || []).filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!valid.length) return null;
  return r2(valid.reduce((s, x) => s + x, 0) / valid.length);
}

/**
 * Parse a Schwab "Realized Gain/Loss" CSV containing BOTH stocks and options.
 * Keeps `parseSchwabRealized` 100% untouched for wheel-option backward compat.
 */
export function parseSchwabAllRealized(text) {
  const errors = [];
  const trades = [];
  let stockCount = 0;
  let optionCount = 0;

  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { trades, stockCount, optionCount, errors: ["Nothing pasted."] };
  }

  let headerIdx = -1;
  let cols = null;
  let gainPctCol;
  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const cells = splitCsvLine(lines[i]);
    const c = resolveColumns(cells);
    if (c.symbol !== undefined && (c.proceeds !== undefined || c.cost !== undefined)) {
      headerIdx = i;
      cols = c;
      gainPctCol = findGainPctColumn(cells);
      break;
    }
  }

  if (headerIdx === -1) {
    return {
      trades,
      stockCount,
      optionCount,
      errors: ["Could not find a header row with Symbol and Proceeds/Cost columns. Paste the full CSV including its header line."],
    };
  }

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    if (cells.length < 2 || isTotalRow(cells)) continue;

    const rawSymbol = cells[cols.symbol];
    if (!rawSymbol) continue;

    const proceeds = parseMoney(cells[cols.proceeds]);
    const cost = parseMoney(cells[cols.cost]);

    let gain = cols.gain !== undefined ? parseMoney(cells[cols.gain]) : null;
    if (gain == null && cols.shortGain !== undefined) gain = parseMoney(cells[cols.shortGain]);
    if (gain == null && cols.longGain !== undefined) gain = parseMoney(cells[cols.longGain]);
    if (gain == null && proceeds != null && cost != null) {
      gain = Math.round((proceeds - cost) * 100) / 100;
    }

    if (proceeds == null && cost == null) {
      errors.push(`${rawSymbol}: no proceeds or cost value`);
      continue;
    }

    const qtyRaw = cols.quantity !== undefined ? parseMoney(cells[cols.quantity]) : null;
    const pctFromCol = gainPctCol !== undefined ? parsePercentCell(cells[gainPctCol]) : null;
    const name = cols.name !== undefined ? String(cells[cols.name] || "").trim() : "";

    const opt = parseOptionSymbol(rawSymbol);
    if (opt) {
      const contracts = qtyRaw != null ? Math.abs(qtyRaw) : null;
      const dates = lifecycleDates(cols, cells, opt.short);
      const collected = opt.short ? proceeds : cost;
      const paid = opt.short ? cost : proceeds;
      const basis = opt.short
        ? (proceeds != null && Math.abs(proceeds) > 0 ? Math.abs(proceeds) : Math.abs(cost || 0))
        : (cost != null && Math.abs(cost) > 0 ? Math.abs(cost) : Math.abs(proceeds || 0));
      const gainPct = gain != null && basis > 0 ? r2((gain / basis) * 100) : pctFromCol;
      trades.push({
        assetType: "option",
        symbol: String(rawSymbol).trim(),
        ticker: opt.underlying,
        underlying: opt.underlying,
        name,
        type: opt.type,
        strike: opt.strike,
        expiry: opt.expiry,
        short: opt.short,
        contracts,
        shares: null,
        ...dates,
        daysHeld: calcDaysHeld(dates.opened, dates.closed),
        proceeds,
        cost,
        collected,
        paid,
        basis: basis > 0 ? r2(basis) : null,
        realized: gain,
        gainPct,
      });
      optionCount++;
      continue;
    }

    const trimmed = String(rawSymbol).trim();
    if (!/^-?[A-Za-z][A-Za-z0-9./-]{0,11}$/.test(trimmed)) {
      continue;
    }
    const isShort = trimmed.startsWith("-") || (qtyRaw != null && qtyRaw < 0);
    const cleanSym = trimmed.replace(/^-/, "").toUpperCase();
    const shares = qtyRaw != null ? Math.abs(qtyRaw) : null;
    const dates = lifecycleDates(cols, cells, isShort);
    const basis = isShort
      ? (proceeds != null && Math.abs(proceeds) > 0 ? Math.abs(proceeds) : Math.abs(cost || 0))
      : (cost != null && Math.abs(cost) > 0 ? Math.abs(cost) : Math.abs(proceeds || 0));
    const gainPct = gain != null && basis > 0 ? r2((gain / basis) * 100) : pctFromCol;

    trades.push({
      assetType: "stock",
      symbol: cleanSym,
      ticker: cleanSym,
      underlying: cleanSym,
      name,
      type: "STOCK",
      strike: null,
      expiry: null,
      short: isShort,
      contracts: null,
      shares,
      ...dates,
      daysHeld: calcDaysHeld(dates.opened, dates.closed),
      proceeds,
      cost,
      collected: isShort ? proceeds : cost,
      paid: isShort ? cost : proceeds,
      basis: basis > 0 ? r2(basis) : null,
      realized: gain,
      gainPct,
    });
    stockCount++;
  }

  return { trades, stockCount, optionCount, errors };
}

/**
 * Minervini SEPA post-analysis KPI summary across stocks and/or options:
 *   - Batting Avg (Win%)
 *   - Avg Gain % & Avg Loss % (plus USD equivalents)
 *   - Gain/Loss Ratio
 *   - Expectancy (% per trade & $ per trade)
 *   - Profit Factor
 *   - >8% Stop-Discipline Drag (violations count, dollar drag, hypothetical net P&L, expectancy drag)
 *   - Median Hold Days (Winners vs Losers)
 */
export function summarizePostAnalysis(trades, opts = {}) {
  const stopCapPct = typeof opts.stopCapPct === "number" && opts.stopCapPct > 0 ? opts.stopCapPct : 8;
  const assetFilter = opts.assetType || "all";

  const normalized = (trades || []).map((t) => {
    const assetType = t.assetType || (t.type === "PUT" || t.type === "CALL" || t.strike != null ? "option" : "stock");
    const realized = typeof t.realized === "number" && Number.isFinite(t.realized)
      ? t.realized
      : (t.proceeds != null && t.cost != null ? r2(t.proceeds - t.cost) : 0);
    const basisRaw = t.basis != null && t.basis > 0
      ? t.basis
      : (assetType === "option" && t.short
        ? Math.abs(t.collected || t.proceeds || 0)
        : Math.abs(t.cost ?? (t.short ? t.collected : t.collected) ?? 0));
    const basis = basisRaw > 0 ? r2(basisRaw) : null;
    const gainPct = typeof t.gainPct === "number" && Number.isFinite(t.gainPct)
      ? t.gainPct
      : (basis > 0 ? r2((realized / basis) * 100) : null);
    const daysHeld = typeof t.daysHeld === "number" && Number.isFinite(t.daysHeld)
      ? t.daysHeld
      : calcDaysHeld(t.opened, t.closed);
    const exceeds8PctStop = realized < 0 && gainPct != null && gainPct < -stopCapPct;
    return {
      ...t,
      assetType,
      underlying: t.underlying || t.ticker || t.symbol,
      realized: r2(realized),
      basis,
      gainPct,
      daysHeld,
      exceeds8PctStop,
    };
  });

  const list = normalized.filter((t) => {
    if (assetFilter === "stock") return t.assetType === "stock";
    if (assetFilter === "option") return t.assetType === "option";
    return true;
  });

  const stockCount = list.filter((t) => t.assetType === "stock").length;
  const optionCount = list.filter((t) => t.assetType === "option").length;

  const winTrades = list.filter((t) => t.realized > 0);
  const lossTrades = list.filter((t) => t.realized < 0);
  const breakevens = list.length - winTrades.length - lossTrades.length;

  const count = list.length;
  const wins = winTrades.length;
  const losses = lossTrades.length;
  const winRatePct = count ? r2((wins / count) * 100) : null;

  const avgGainPct = meanOf(winTrades.map((t) => t.gainPct));
  const avgLossPct = meanOf(lossTrades.map((t) => t.gainPct));
  const avgGainUsd = meanOf(winTrades.map((t) => t.realized));
  const avgLossUsd = meanOf(lossTrades.map((t) => t.realized));

  const gainLossRatio = avgGainPct != null && avgLossPct != null && avgLossPct < 0
    ? r2(avgGainPct / Math.abs(avgLossPct))
    : (avgGainUsd != null && avgLossUsd != null && avgLossUsd < 0
      ? r2(avgGainUsd / Math.abs(avgLossUsd))
      : null);

  const grossProfit = r2(winTrades.reduce((s, t) => s + t.realized, 0));
  const grossLoss = r2(lossTrades.reduce((s, t) => s + t.realized, 0));
  const totalRealized = r2(list.reduce((s, t) => s + t.realized, 0));

  const profitFactor = grossLoss < 0 ? r2(grossProfit / Math.abs(grossLoss)) : null;

  const winFrac = count ? wins / count : 0;
  const lossFrac = count ? losses / count : 0;
  const hasAnyPct = avgGainPct != null || avgLossPct != null;
  const expectancyPct = count && hasAnyPct
    ? r2(winFrac * (avgGainPct ?? 0) + lossFrac * (avgLossPct ?? 0))
    : null;
  const expectancyUsd = count ? r2(totalRealized / count) : null;

  // >8% Stop-Discipline Drag (Minervini hard-stop post-analysis)
  const stopViolations = lossTrades.filter((t) => t.exceeds8PctStop);
  const stopViolationCount = stopViolations.length;
  const stopViolationRatePct = losses > 0 ? r2((stopViolationCount / losses) * 100) : 0;

  let stopDragUsdRaw = 0;
  for (const t of stopViolations) {
    const effBasis = t.basis > 0
      ? t.basis
      : (t.gainPct != null && t.gainPct !== 0 ? Math.abs(t.realized / (t.gainPct / 100)) : 0);
    if (effBasis > 0) {
      const cappedLoss = -(effBasis * (stopCapPct / 100));
      stopDragUsdRaw += Math.max(0, cappedLoss - t.realized);
    }
  }
  const stopDragUsd = r2(stopDragUsdRaw);
  const hypotheticalRealizedUsd = r2(totalRealized + stopDragUsdRaw);

  const cappedLossPcts = lossTrades
    .map((t) => t.gainPct)
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .map((v) => Math.max(v, -stopCapPct));
  const cappedAvgLossPct = meanOf(cappedLossPcts);
  const hypotheticalExpectancyPct = count && hasAnyPct
    ? r2(winFrac * (avgGainPct ?? 0) + lossFrac * (cappedAvgLossPct ?? 0))
    : null;
  const stopDragPct = hypotheticalExpectancyPct != null && expectancyPct != null
    ? r2(hypotheticalExpectancyPct - expectancyPct)
    : 0;

  const medianHoldWinDays = medianOf(winTrades.map((t) => t.daysHeld));
  const medianHoldLossDays = medianOf(lossTrades.map((t) => t.daysHeld));
  const avgHoldWinDays = meanOf(winTrades.map((t) => t.daysHeld));
  const avgHoldLossDays = meanOf(lossTrades.map((t) => t.daysHeld));

  const sortedTrades = [...list].sort((a, b) => {
    const da = a.closed || a.opened || "";
    const db = b.closed || b.opened || "";
    if (da !== db) return db.localeCompare(da);
    return (b.realized || 0) - (a.realized || 0);
  });

  return {
    count,
    wins,
    losses,
    breakevens,
    stockCount,
    optionCount,
    winRatePct,
    avgGainPct,
    avgLossPct,
    avgGainUsd,
    avgLossUsd,
    gainLossRatio,
    expectancyPct,
    expectancyUsd,
    grossProfit,
    grossLoss,
    totalRealized,
    profitFactor,
    stopCapPct,
    stopViolationCount,
    stopViolationRatePct,
    stopDragUsd,
    stopDragPct,
    cappedAvgLossPct,
    hypotheticalRealizedUsd,
    hypotheticalExpectancyPct,
    medianHoldWinDays,
    medianHoldLossDays,
    avgHoldWinDays,
    avgHoldLossDays,
    trades: sortedTrades,
  };
}

// ── Custom Alerts & Order Ticket Helpers (pure, DOM/React-free) ──────────────

export const CUSTOM_ALERTS_KEY = "tp-custom-alerts";
export const CUSTOM_ALERTS_MAX = 200;
const CUSTOM_ALERT_TYPES = new Set(["above", "below", "orh"]);

export function sanitizeCustomAlert(raw) {
  if (!raw || typeof raw !== "object") return null;
  const ticker = String(raw.ticker || "").trim().toUpperCase().slice(0, 12);
  if (!/^[A-Z][A-Z0-9.\-]{0,11}$/.test(ticker)) return null;
  const type = CUSTOM_ALERT_TYPES.has(raw.type) ? raw.type : null;
  if (!type) return null;
  const rawPrice = raw.price != null && raw.price !== "" ? Number(raw.price) : null;
  const price = rawPrice != null && Number.isFinite(rawPrice) && rawPrice > 0
    ? Math.round(rawPrice * 100) / 100
    : null;
  if (type !== "orh" && price == null) return null;
  const id = String(raw.id || `${ticker}:${type}:${price ?? "orh"}`).trim().slice(0, 64);
  if (!id) return null;
  return {
    id,
    ticker,
    type,
    price,
    note: typeof raw.note === "string" ? raw.note.trim().slice(0, 140) : "",
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : new Date().toISOString(),
  };
}

export function sanitizeCustomAlerts(list, ops) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const a = sanitizeCustomAlert(raw);
    if (!a || seen.has(a.id)) continue;
    if (ops && ops[`alert:${a.id}`]?.op === "del") continue;
    seen.add(a.id);
    out.push(a);
    if (out.length >= CUSTOM_ALERTS_MAX) break;
  }
  return out;
}

export function mergeCustomAlerts(a, b, ops) {
  const byId = new Map();
  for (const item of [...(a || []), ...(b || [])]) {
    const clean = sanitizeCustomAlert(item);
    if (!clean) continue;
    if (ops && ops[`alert:${clean.id}`]?.op === "del") continue;
    const prev = byId.get(clean.id);
    if (!prev || String(clean.createdAt || "") > String(prev.createdAt || "")) {
      byId.set(clean.id, clean);
    }
  }
  return [...byId.values()].slice(0, CUSTOM_ALERTS_MAX);
}

/**
 * Evaluate a single custom price/ORH alert against a live quote.
 * Returns { id, ticker, alertType, type, level, price, msg, dedupKey } when triggered, else null.
 */
export function evaluateCustomAlert(alert, quote, stock) {
  const a = sanitizeCustomAlert(alert);
  if (!a) return null;
  const px = quote?.rthPrice ?? quote?.price ?? stock?.px_live ?? null;
  if (!(typeof px === "number" && Number.isFinite(px) && px > 0)) return null;
  const fmt = (v) => (v >= 1000 ? v.toFixed(0) : v.toFixed(2));
  const noteSuffix = a.note ? ` (${a.note})` : "";

  if (a.type === "above") {
    if (a.price != null && px >= a.price) {
      return {
        id: a.id,
        ticker: a.ticker,
        alertType: "above",
        type: "PIVOT",
        level: a.price,
        price: px,
        dedupKey: `${a.ticker}|CUSTOM:${a.id}`,
        msg: `crossed above $${fmt(a.price)} (now $${fmt(px)})${noteSuffix}`,
      };
    }
    return null;
  }

  if (a.type === "below") {
    if (a.price != null && px <= a.price) {
      return {
        id: a.id,
        ticker: a.ticker,
        alertType: "below",
        type: "STOP",
        level: a.price,
        price: px,
        dedupKey: `${a.ticker}|CUSTOM:${a.id}`,
        msg: `dropped below stop $${fmt(a.price)} (now $${fmt(px)})${noteSuffix}`,
      };
    }
    return null;
  }

  if (a.type === "orh") {
    const rawOrh = quote?.orh != null && Number.isFinite(Number(quote.orh)) && Number(quote.orh) > 0
      ? Number(quote.orh)
      : a.price;
    if (rawOrh != null && rawOrh > 0 && px >= rawOrh) {
      return {
        id: a.id,
        ticker: a.ticker,
        alertType: "orh",
        type: "ORH",
        level: Math.round(rawOrh * 100) / 100,
        price: px,
        dedupKey: `${a.ticker}|CUSTOM:${a.id}`,
        msg: `broke above ORH $${fmt(rawOrh)} (now $${fmt(px)})${noteSuffix}`,
      };
    }
    return null;
  }

  return null;
}

/**
 * Batch-evaluate armed custom alerts against a quote Map or plain object,
 * deduplicating against `seenSet` (mutates `seenSet` if provided).
 */
export function evaluateCustomAlerts(alerts, quoteSource, { seenSet, stockMap } = {}) {
  const getQuote = (t) => (quoteSource instanceof Map ? quoteSource.get(t) : quoteSource?.[t]);
  const hits = [];
  for (const a of alerts || []) {
    const q = getQuote(a?.ticker);
    const st = stockMap?.[a?.ticker];
    const hit = evaluateCustomAlert(a, q, st);
    if (!hit) continue;
    if (seenSet) {
      if (seenSet.has(hit.dedupKey)) continue;
      seenSet.add(hit.dedupKey);
    }
    hits.push(hit);
  }
  return hits;
}

/**
 * Format an actionable 1-line order ticket for clipboard copy:
 *   TICKER · Entry $X · Stop $Y (-Z%) · N sh ($Risk) · +2R $T
 */
export function formatOrderPlan({
  ticker,
  entry,
  stop,
  riskPct,
  shares,
  riskUsd,
  target2R,
} = {}) {
  const sym = String(ticker || "").trim().toUpperCase();
  if (!sym) return "";
  if (!(typeof entry === "number" && Number.isFinite(entry) && entry > 0)) return "";
  if (!(typeof stop === "number" && Number.isFinite(stop) && stop > 0 && stop < entry)) return "";

  const dist = entry - stop;
  const effRiskPct = typeof riskPct === "number" && Number.isFinite(riskPct)
    ? Math.abs(riskPct)
    : (dist / entry) * 100;
  const effRiskUsd = typeof riskUsd === "number" && Number.isFinite(riskUsd) && riskUsd > 0
    ? Math.round(riskUsd)
    : (typeof shares === "number" && Number.isFinite(shares) && shares > 0 ? Math.round(shares * dist) : null);
  const effShares = typeof shares === "number" && Number.isFinite(shares) && shares >= 0
    ? Math.floor(shares)
    : (effRiskUsd != null ? Math.floor(effRiskUsd / dist) : null);
  const effTarget2R = typeof target2R === "number" && Number.isFinite(target2R) && target2R > 0
    ? target2R
    : entry + 2 * dist;

  const fmtPx = (v) => (v >= 1000 ? v.toFixed(0) : v.toFixed(2));
  const parts = [
    sym,
    `Entry $${fmtPx(entry)}`,
    `Stop $${fmtPx(stop)} (-${effRiskPct.toFixed(1)}%)`,
  ];
  if (effShares != null && effRiskUsd != null) {
    parts.push(`${effShares.toLocaleString("en-US")} sh ($${effRiskUsd.toLocaleString("en-US")})`);
  } else if (effShares != null) {
    parts.push(`${effShares.toLocaleString("en-US")} sh`);
  }
  parts.push(`+2R $${fmtPx(effTarget2R)}`);
  return parts.join(" · ");
}
