// Pure intraday execution & market-regime guardrail engine.
// Shared across Node CLI (scripts/intraday-playbook.mjs), browser UI (Scanner,
// FocusCockpitDrawer, FlaggedTab), and Node unit tests. Zero React/DOM deps.

const isFiniteNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * Deterministic squat / chase / gap-fade risk auditor (internalized from
 * Dec 11 SG & Dec 14 SN post-mortems).
 *
 * Accepts either a CLI playbook row or a live UI row (`chg`, `zvr`, `cr`,
 * `fromOpen`, `open`, `price`, `prevClose`) plus `meta` from dashboard_data.
 */
export function evaluateExecutionFlags(row = {}, meta = {}) {
  const flags = [];
  const chg = isFiniteNum(row.chg) ? row.chg : null;
  const zvr = isFiniteNum(row.zvr) ? row.zvr : null;
  const cr = isFiniteNum(row.cr) ? Math.round(row.cr) : null;
  const open = isFiniteNum(row.open) && row.open > 0 ? row.open : null;
  const price = isFiniteNum(row.price) && row.price > 0 ? row.price : null;
  const prevClose = isFiniteNum(row.prevClose) && row.prevClose > 0 ? row.prevClose : null;

  let fromOpen = isFiniteNum(row.fromOpen) ? row.fromOpen : null;
  if (fromOpen == null && open && price) {
    fromOpen = ((price / open) - 1) * 100;
  }

  let gapPct = null;
  if (open && prevClose) {
    gapPct = ((open / prevClose) - 1) * 100;
  } else if (chg != null && fromOpen != null) {
    gapPct = chg - fromOpen;
  }

  const run90 = isFiniteNum(meta.price_pct_90d) ? meta.price_pct_90d : null;
  const baseWks = isFiniteNum(meta.base_weeks) ? meta.base_weeks : null;
  const consolValid = Boolean(meta.consol_valid);
  const negMargin = isFiniteNum(meta.profit_margin) && meta.profit_margin < 0;
  const dvolWow = isFiniteNum(meta.dvol_wow_chg) ? meta.dvol_wow_chg : null;

  // 1. Gap Fade (Red from Open after +1.0%+ opening gap — e.g. upgrade-gap traps)
  if (gapPct != null && gapPct >= 1.0 && fromOpen != null && fromOpen <= -0.15) {
    flags.push({
      code: "GAP_FADE",
      label: "⚠️ GAP FADE",
      short: "GAP FADE",
      tone: "red",
      tip: `Gapped +${gapPct.toFixed(1)}% at open, now trading ${fromOpen.toFixed(1)}% below open — institutional sell-the-gap trap`,
    });
  }

  // 2. Thin-Volume Morning/Intraday Pop
  if (chg != null && chg >= 2.5 && (zvr == null || zvr < 1.2)) {
    flags.push({
      code: "THIN_VOL",
      label: "⚠️ THIN VOL",
      short: "THIN VOL",
      tone: "amber",
      tip: `Up +${chg.toFixed(1)}% on light volume (${zvr != null ? `${zvr.toFixed(1)}×` : "n/a"} < 1.2× ZVR) — high squat risk`,
    });
  }

  // 3. Extended Intraday Chase without 1.5x+ institutional volume
  if (chg != null && chg >= 4.0 && (zvr == null || zvr < 1.5)) {
    flags.push({
      code: "CHASE",
      label: "⚠️ CHASE",
      short: "CHASE",
      tone: "amber",
      tip: `Up +${chg.toFixed(1)}% without ≥1.5× institutional volume — do not chase`,
    });
  }

  // 4. Weak Intraday Closing Range (active fade / squat)
  if (cr != null && cr < 65) {
    flags.push({
      code: "WEAK_CR",
      label: `⚠️ WEAK CR (${cr}%)`,
      short: `CR ${cr}%`,
      tone: cr < 40 ? "red" : "amber",
      tip: `Closing range ${cr}% (< 65%) — sellers pressing off intraday highs`,
    });
  }

  // 5. Extended 90d run + thin/unformed base
  if (run90 != null && run90 >= 90 && (baseWks == null || baseWks < 3) && !consolValid) {
    flags.push({
      code: "EXT_BASE",
      label: "⚠️ EXT/THIN BASE",
      short: "EXT BASE",
      tone: "amber",
      tip: `Extended +${Math.round(run90)}% over 90d with thin base (${baseWks != null ? `${baseWks.toFixed(1)}w` : "<3w"}) and no valid consolidation`,
    });
  }

  // 6. Negative-margin turnaround beta
  if (negMargin) {
    flags.push({
      code: "UNPROFITABLE",
      label: "⚠️ UNPROFITABLE",
      short: "NEG MRG",
      tone: "muted",
      tip: `Negative profit margin (${(meta.profit_margin * 100).toFixed(0)}%) — higher-beta fade risk in weak tapes`,
    });
  }

  // 7. Contracting dollar volume week-over-week
  if (dvolWow != null && dvolWow <= -25) {
    flags.push({
      code: "VOL_DRY",
      label: "⚠️ VOL DRY",
      short: "VOL DRY",
      tone: "muted",
      tip: `Dollar volume contracted ${Math.round(dvolWow)}% WoW`,
    });
  }

  const hasCode = (c) => flags.some((f) => f.code === c);
  const volConfirmed =
    zvr != null &&
    zvr >= 1.3 &&
    (cr == null || cr >= 75) &&
    !hasCode("THIN_VOL") &&
    !hasCode("GAP_FADE") &&
    !hasCode("CHASE");

  const hasRed = flags.some((f) => f.tone === "red");
  const hasAmber = flags.some((f) => f.tone === "amber");
  const isCleanConfirmed = volConfirmed && !hasRed && !hasAmber;

  const flagLabels = flags.map((f) => f.label);
  const label =
    volConfirmed && flags.length === 0
      ? "✅ VOL OK"
      : volConfirmed
      ? `✅ VOL · ${flagLabels.join(" ")}`
      : flagLabels.length
      ? flagLabels.join(" ")
      : cr != null && cr < 75
      ? `⏳ CR ${cr}%`
      : "⏳ WAIT VOL";

  let statusTone = "muted";
  let shortLabel = cr != null && cr < 75 ? `⏳ CR ${cr}%` : "⏳ WAIT VOL";
  if (isCleanConfirmed && flags.length === 0) {
    statusTone = "green";
    shortLabel = "✅ VOL OK";
  } else if (volConfirmed) {
    statusTone = "green";
    shortLabel = `✅ VOL · ${flags[0].short}`;
  } else if (hasRed) {
    statusTone = "red";
    const primary = flags.find((f) => f.tone === "red") || flags[0];
    shortLabel = `⚠️ ${primary.short}`;
  } else if (hasAmber) {
    statusTone = "amber";
    const primary = flags.find((f) => f.tone === "amber") || flags[0];
    shortLabel = `⚠️ ${primary.short}`;
  } else if (flags.length) {
    statusTone = "muted";
    shortLabel = flags[0].short;
  }

  const sortRank =
    isCleanConfirmed && flags.length === 0
      ? 5
      : volConfirmed
      ? 4
      : !flags.length
      ? 3
      : !hasRed && !hasAmber
      ? 2
      : !hasRed
      ? 1
      : 0;

  const tooltip =
    flags.length > 0
      ? flags.map((f) => `${f.short}: ${f.tip}`).join("\n")
      : volConfirmed
      ? `Institutional volume confirmed (ZVR ${zvr.toFixed(1)}×${cr != null ? `, CR ${cr}%` : ""}) — no squat or chase flags`
      : cr != null && cr < 75
      ? `Closing range ${cr}% — wait for CR ≥ 75% and ZVR ≥ 1.3×`
      : `Waiting for institutional volume confirmation (ZVR ≥ 1.3×, CR ≥ 75%)`;

  return {
    flags,
    flagLabels,
    volConfirmed,
    isCleanConfirmed,
    gapPct: gapPct != null ? +gapPct.toFixed(2) : null,
    fromOpen: fromOpen != null ? +fromOpen.toFixed(2) : null,
    statusTone,
    shortLabel,
    label,
    tooltip,
    sortRank,
  };
}

/**
 * Evaluate the live Market Gate + Leader Damage guardrail state for the UI banner.
 * Works with `/data/briefs/zanger-latest.json` and/or `/data/breadth.json`.
 */
export function evaluateMarketGuardrail(brief = null, breadth = null) {
  const m = brief?.market || null;
  const mm = m?.monitor || (m?.decision || m?.score != null ? m : null);
  const indices = Array.isArray(m?.indices) ? m.indices : [];
  const belowMajorMas =
    indices.length > 0 && indices.filter((i) => /below/i.test(i.maStatus || "")).length >= 2;

  const rawDecision =
    mm?.decision ||
    (breadth?.regime?.primary === "RISK OFF" ? "NO" : null) ||
    breadth?.conditions?.market_gate?.overall?.state ||
    null;
  const decision = rawDecision ? String(rawDecision).toUpperCase() : null;
  const score = isFiniteNum(mm?.score) ? mm.score : null;
  const regime = mm?.regime || breadth?.regime?.primary || null;
  const positionSize = mm?.positionSize || null;
  const vix = isFiniteNum(m?.vix?.price)
    ? m.vix.price
    : isFiniteNum(breadth?.conditions?.perf?.vix)
    ? breadth.conditions.perf.vix
    : null;
  const vixChg = isFiniteNum(m?.vix?.change) ? m.vix.change : null;

  const damagedList = Array.isArray(brief?.leaderDamage?.damagedLeaders)
    ? brief.leaderDamage.damagedLeaders
    : [];
  const leaderDamageCount = damagedList.length;
  const damagedTickers = damagedList.slice(0, 5).map((d) => d.ticker).filter(Boolean);

  const holdRatePct = isFiniteNum(brief?.delta?.holdRate?.pct) ? brief.delta.holdRate.pct : null;
  const holdRateTotal = isFiniteNum(brief?.delta?.holdRate?.totalToday) ? brief.delta.holdRate.totalToday : 0;
  const isSquatTape = holdRateTotal >= 5 && holdRatePct != null && holdRatePct < 45;

  const isRedLight = Boolean(
    decision === "NO" ||
      (score != null && score < 55) ||
      isSquatTape ||
      (decision == null && score == null && belowMajorMas)
  );
  const isDistributionTrap = leaderDamageCount >= 8;
  const isCaution =
    !isRedLight && (decision === "CAUTION" || (score != null && score < 70) || belowMajorMas);

  let severity = "green";
  if (isDistributionTrap) severity = "trap";
  else if (isRedLight) severity = "red";
  else if (isCaution) severity = "caution";

  let headline = "";
  let detail = "";
  const gateBits = [
    decision ? `Gate ${decision}` : null,
    score != null ? `${score}/100` : null,
    regime || null,
    positionSize ? `Size: ${positionSize}` : null,
    vix != null ? `VIX ${vix.toFixed(1)}` : null,
    holdRateTotal >= 3 && holdRatePct != null ? `Hold ${holdRatePct}%` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (severity === "trap") {
    headline = `🚨 LEADER DAMAGE ${leaderDamageCount} — ACTIVE DISTRIBUTION TRAP`;
    detail = `${gateBits ? `${gateBits} · ` : ""}Freeze new buys & tighten stops · Wait for 12:30 PM PT Power Hour (CR ≥ 75%, ZVR ≥ 1.3×)`;
  } else if (severity === "red") {
    headline = `🔴 RED LIGHT — READ-ONLY UNTIL 12:30 PM PT POWER HOUR`;
    detail = `${gateBits ? `${gateBits} · ` : ""}No morning entries or analyst-upgrade gaps · Demand CR ≥ 75% & ZVR ≥ 1.3×`;
  } else if (severity === "caution") {
    headline = `🟡 CAUTION PILOT MODE — HALF-SIZE ON A+ 30M ORH ONLY`;
    detail = `${gateBits ? `${gateBits} · ` : ""}Half-size early pilots OK (ZVR ≥ 1.5×, CR ≥ 70%); skip morning gaps (Opn% ≥ +2%) · Add Power Hour`;
  }

  return {
    hasData: Boolean(mm || breadth || leaderDamageCount > 0),
    decision,
    score,
    regime,
    positionSize,
    vix,
    vixChg,
    belowMajorMas,
    leaderDamageCount,
    damagedTickers,
    isRedLight,
    isDistributionTrap,
    isCaution,
    severity,
    headline,
    detail,
    stamp: brief?.stamp?.pretty || brief?.et || breadth?.date || null,
  };
}

/**
 * Partition non-Healthcare Surging Live layers into:
 *  - `leadership`: True leadership / accelerating rotation (Lyr RS >= 50 OR ROC² >= +5)
 *  - `reliefBounces`: Oversold downtrend relief bounces (Lyr RS < 50 AND ROC² < +5)
 */
export function partitionSurgingLayers(layers = []) {
  const leadership = [];
  const reliefBounces = [];
  for (const r of Array.isArray(layers) ? layers : []) {
    if (!r) continue;
    const lyrRs = isFiniteNum(r.now) ? r.now : isFiniteNum(r.rs) ? r.rs : null;
    const roc2 = isFiniteNum(r.roc2) ? r.roc2 : null;
    const isLeader = (lyrRs != null && lyrRs >= 50) || (roc2 != null && roc2 >= 5);
    if (isLeader) leadership.push(r);
    else reliefBounces.push(r);
  }
  return { leadership, reliefBounces };
}
