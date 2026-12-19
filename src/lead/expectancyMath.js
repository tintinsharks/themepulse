// ── Trading Expectancy Engine & Fidelity CSV Campaign Parser ────────────────
//
// Pure math + Fidelity Activity CSV round-trip campaign builder for the
// ThemePulse Expectancy tab. Reconstructs closed campaigns (flat → flat) on an
// economic cash-flow basis so wash-sale rollovers never double-count losses.

export const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export const DOL_CAP_STEPS = [0, 3000, 2500, 2000, 1500];
export const PCT_CAP_STEPS = [0, 8, 6, 5, 4];

export const VEHICLE_LABELS = {
  L: "Eq Long",
  S: "Eq Short",
  O: "Option",
};

export const EXTRA_TRADES_STORAGE_KEY = "tp-expectancy-extra-v1";
export const BASE_CAPITAL_STORAGE_KEY = "tp-expectancy-capital-v1";
export const DEFAULT_STARTING_CAPITAL = 276331.27; // Official Fidelity Z30-271367 Jan 1, 2026 beginning value

// Verified active closed round-trip campaigns — Fidelity Individual TOD (Z30-271367)
// Jan 1 – Dec 18, 2026 (253 campaigns; excludes multi-year legacy GME hold & open Dec positions).
// Compact tuple: [month, campaignLabel, type ("L"|"S"|"O"), costBasis, proceeds]
export const BASELINE_2026_RAW = [
  ["Jan","GMED","L",6956.4,6895.83],["Jan","HL","L",4985.97,5457],["Jan","TCMD","L",9490,10880],["Jan","AS","L",15029.98,16310.8],
  ["Jan","CSIQ","L",5525.48,5097.65],["Jan","COHR#1","L",5803.79,5457],["Jan","LITE#1","L",9209.43,8963.05],["Jan","TVTX","L",6414.48,6622.2],
  ["Jan","TWLO#1","L",9918.29,9508.1],["Jan","WERN","L",9162,9905.75],["Jan","COMP","L",6434.7,6150],["Jan","APO","L",12008.4,11617.6],
  ["Jan","WDC#1","L",5990.31,5550],["Jan","AEO","L",8019,7281],["Jan","DAL","L",9844.5,10549.5],["Jan","GH","L",5564.05,5213],
  ["Jan","LMND","L",11056.26,10406.5],["Jan","PACS","L",4971.7,5362.21],["Jan","U","L",6813.63,6510],["Jan","CLS","L",15732,15071],
  ["Jan","JBHT","L",9008.83,9900],["Jan","ADI","L",9924.12,10663.43],["Jan","DOCN#1","L",12464.63,12637.5],["Jan","FLNC","L",10288.88,9772],
  ["Jan","PL#1","L",2655.94,5486.55],["Jan","AEVA","L",32140.04,31050.1],["Jan","APLD","L",5352.8,5301.62],["Jan","ALAB#1","L",18777,17302],
  ["Jan","BKTI","L",16364.4,17360.5],["Jan","CIFR","L",11352,10308],["Jan","TSEM","L",22774.05,21865.88],["Jan","TE","L",4754.48,4193.1],
  ["Jan","DBI","L",11489.85,10635],["Jan","ISSC#1","L",29584.05,29341.49],["Jan","QS","L",18199.6,17430],["Jan","MTSI#1","L",14393.28,17333.71],
  ["Jan","VICR#1","L",4939.48,7015.64],["Jan","SATS#1","L",18389.3,21468.6],["Jan","BTU","L",5517.93,6250.92],["Jan","QNCCF","L",3868,3883.5],
  ["Jan","CRS#1","L",27670.4,27606.97],["Jan","COHR#2","L",33084.8,33435.2],["Jan","FIGR","L",10105.35,9090],["Jan","KRMN","L",33768,34131],
  ["Jan","MTSI#2","L",36080.8,34904.16],["Jan","VSAT","L",20036.52,19412.4],["Jan","AMTM","L",32625,31815],
  ["Feb","COHR#3","L",15603,14805.35],["Feb","FIX#1","L",29070,28174.88],["Feb","GILT","L",22249.85,23489],["Feb","PRIM#1","L",15367,14656],
  ["Feb","VICR#2","L",13536.52,13954.51],["Feb","CRCL","S",29581.9,30512],["Feb","GLW#1","L",32727.41,31710.12],["Feb","DUOL","S",11514.5,10819],
  ["Feb","MU#1","L",11601.62,11022.59],["Feb","STX","L",16974.4,15896.6],["Feb","SATS#2","L",26896.15,25538.44],["Feb","WT","L",32500,31247.4],
  ["Feb","DECK","L",23909.26,22963.2],["Feb","PLAB","L",13125,12852],["Feb","VICR#3","L",14827.68,14085],["Feb","GOOGL","L",15932,14848.5],
  ["Feb","DG","L",24385.6,23740.8],["Feb","ALGT","L",21227.75,20744.22],["Feb","ARMN","L",16010.7,15989],["Feb","HYMC","L",7572.64,7835.85],
  ["Feb","FSLY#1","L",13034,12047],["Feb","PL#2","L",10298.5,9950.2],["Feb","SOLS#1","L",34659,33759],["Feb","TPR","L",32150,31102.2],
  ["Feb","TER#1","L",44727.9,44020.2],
  ["Mar","FTAI","L",29377,29400],["Mar","MU#2","L",17069.41,15928.8],["Mar","FIX#2","L",14507.1,13702],["Mar","GLW#2","L",41809.25,43279.13],
  ["Mar","SATS#3","L",20607.38,19497.3],["Mar","LASR","L",13449.82,12559],["Mar","VG","L",16443,16968],["Mar","WDC#2","L",13785,12423],
  ["Mar","RCAT","L",13803,12431],["Mar","AVAV","L",25373.33,24138.95],["Mar","SNDK#1","L",64012.27,87682.31],["Mar","AAOI","L",16504.5,14074.5],
  ["Mar","NIO#1","L",13650,13850],["Mar","ORCL","L",20529.6,19437.25],["Mar","VIAV","L",15204.7,14151.2],["Mar","WIX","L",16493,17600],
  ["Mar","AMPX","L",11888,14482.99],["Mar","GLW#3","L",16311,15344.4],["Mar","KSS","S",19822.5,18825],["Mar","MRVL#1","L",22038.75,22403.75],
  ["Mar","SOLS#2","L",22762.98,22062.03],["Mar","TER#2","L",18615,17460],["Mar","VRT","L",46305.22,45444],["Mar","TQQQ","S",25976.04,24979.08],
  ["Mar","CC","L",54674.39,54862.79],["Mar","YOU#1","L",36412.64,36972.45],["Mar","PL#3","L",13390,13514.8],["Mar","IOT","L",46453.84,46112.92],
  ["Mar","AXTI#1","L",11673.73,10595.5],["Mar","NATGAS_ETF","L",92728.9,91810],["Mar","SQQQ#1","L",77350,76000],["Mar","CRK","L",17016.25,16713.75],
  ["Mar","LITE#2","L",151789.72,151059.55],["Mar","SNDK#2","L",36763.75,36371],["Mar","YOU#2","L",67594,68735.9],["Mar","GLW#4","L",84473.5,85331.87],
  ["Mar","LWLG","L",24883.11,23701.2],["Mar","POWL","L",45719.94,44494.89],["Mar","DOCN#2","L",45370.25,43054.28],["Mar","LITE#3","L",7179.75,6870.55],
  ["Mar","AGRO","L",14615.75,14539.75],["Mar","VIST","L",22154.48,21962.44],
  ["Apr","AXTI#2","L",11152,9760],["Apr","LITE#4","L",22759.1,21281.56],["Apr","MU#3","L",35993.1,34736.28],["Apr","NIO#2","L",11920,12039.75],
  ["Apr","BOAT","L",40115,41254.15],["Apr","AXTI#3","L",111343.19,107294.48],["Apr","GSAT","L",48154.5,48861.79],["Apr","GLW#5","L",62531.45,61608.58],
  ["Apr","ALAB#2","L",79915.5,81475.32],["Apr","BE#1","L",22552,22264.54],["Apr","MRVL#2","L",70253.85,99354.97],["Apr","UNHG","L",29480,28876.9],
  ["May","FSLY#2","L",41867,43031.11],["May","GLNG","L",54199.9,54571.09],["May","PRIM#2","L",52925.75,43991.14],["May","FIX#3","L",53692.71,59082.29],
  ["May","OUST","L",36685.05,35630.65],["May","TRADR2X#1","L",44158.35,40319.16],["May","AEHR","L",33650.05,31018.67],["May","COHU","L",42207.75,40875.74],
  ["May","FORM","L",62845.6,59394.99],["May","SNDK#3","L",92163.23,130018.28],["May","TRADR2X#2","L",42915,40949.15],["May","USAR","L",16757,16698.15],
  ["May","BE#2","L",29339.85,26648.45],["May","GLW_CALL","O",2963.35,988.62],["May","MRVL_CALL","O",1350.67,1639.29],["May","USAR_CALL","O",1278.36,286.64],
  ["May","MRVL#3","L",62486.5,59974.76],["May","NBIS","L",128286.95,137618.8],["May","SIVERS","L",16698.75,14397.14],["May","TWLO#2","L",40410,37159.23],
  ["May","APA","L",61659.25,60320.25],["May","YOU#3","L",29040,29746.88],["May","META_CALL","O",418.67,71.33],
  ["Jun","CELH","L",42553.66,41406.14],["Jun","CRWV","L",22294.8,20671.23],["Jun","LITE2X_ETF","L",29215.98,30061.39],["Jun","BB#1","L",90662.5,102610.36],
  ["Jun","NOW_CALL","O",2883.36,10978.41],["Jun","INOD","L",53489.99,55546.4],["Jun","OSCR#1","L",88448.75,88992],["Jun","NOW#1","L",150915.32,143684.54],
  ["Jun","GLW#6","L",37902,36461.24],["Jun","FCEL","L",38130,35072.06],["Jun","BB#2","L",38068.4,36029.65],["Jun","CRDO","L",49896.75,49144.98],
  ["Jun","ENTG","L",49589.25,48241.35],["Jun","INTC","L",37259,36479.24],["Jun","CECO","L",13446,13964.8],["Jun","HPE","L",25042.99,23849.5],
  ["Jun","SPACEX","S",38842.19,41137.54],["Jun","VECO","L",19807.2,19058.6],["Jun","ARM","L",56180.5,58111.05],["Jun","GLW#7","L",37329,38099.21],
  ["Jun","SIMO","L",41133.4,43410.29],["Jun","ABT","L",64792,63572.69],["Jun","MRVL#4","L",28761.99,26380.45],
  ["Jul","MTSI#3","L",22663.31,21524.55],["Jul","CRS#2","L",132472,143483.44],["Jul","MXL","L",53133.25,53503.89],["Jul","SNDK#4","L",53818.53,66673.62],
  ["Jul","XYZ","L",40275,38709.2],["Jul","FTNT","L",39640,39279.19],["Jul","PANW","L",58868.13,62035.72],["Jul","STT","L",69803.5,69748.44],
  ["Jul","NOW#2","L",58140,61024.86],["Jul","ASTH","L",33446,33021.81],["Jul","CRSR#1","L",29070,27569.43],["Jul","DELL","L",67154.25,66036.49],
  ["Jul","HIMS#1","L",74176.94,69358.57],["Jul","OSCR#2","L",179599.85,189631.13],["Jul","HIMS#2","L",20159.94,19259.66],["Jul","PTRN","L",28675,26485.1],
  ["Jul","ZD","L",106948,105599.87],["Jul","ACHC","L",103145,104712.84],["Jul","TDUP","L",26960,25267.08],["Jul","VRNS","L",57153,54022.88],
  ["Jul","CRSR#2","L",53975,52332.42],["Jul","MU#4","L",98849.96,98050.99],["Jul","OSCR#3","L",121077.98,114797.63],["Jul","ROKU","L",143032.5,142450.86],
  ["Aug","SEZL","S",37268.74,36313.88],["Aug","NVDA_PUT_S1","O",2493.31,3589.99],["Aug","NVDA_PUT_L1","O",606.63,213.37],["Aug","NVDA_PUT_S2","O",2839.99,4734.78],
  ["Aug","NVDA_PUT_S3","O",1715.01,2709.82],["Aug","NVDA_PUT_L2","O",1449.95,0],["Aug","AMAT","L",84922,81157.24],["Aug","LTH","L",66992,67273.61],
  ["Aug","TEAM#1","L",49577,49751.99],["Aug","GCT","L",53085,50628.95],["Aug","ZETA","L",61140,59835.91],
  ["Sep","TEAM#2","L",104611.5,107782.06],["Sep","SNDK#5","L",118792.32,117907.96],["Sep","TEAM#3","L",245600,243674.46],
  ["Oct","NET","L",70981.5,69340.57],["Oct","MRVL#5","L",68015.5,66613.65],["Oct","DDOG","L",37437.4,37543.23],["Oct","LITE#5","L",45022,42730.91],
  ["Oct","PENG","L",42261.25,43314.37],["Oct","SNOW","L",69583.5,71938.03],["Oct","CRSR#3","L",35462.5,33986.78],["Oct","ISSC#2","L",38990,38319.21],
  ["Oct","MDB","L",27847.05,25491.72],["Oct","AA","L",39316.5,37152.28],["Oct","HALO","L",53305.5,54865.11],["Oct","ONON","L",122264.92,118918.45],
  ["Oct","VSCO","L",43228.98,41754.03],
  ["Nov","ANF","L",25228.85,25332.57],["Nov","CAKE","L",59102.5,62880.2],["Nov","PLTR","L",20864.1,19861.62],["Nov","PYPL","L",26439.88,26799.19],
  ["Nov","SN","L",79652,88047.67],["Nov","GME_CALL","O",353.32,0],["Nov","SQQQ#2","L",10629.08,9541.96],["Nov","QQQ_PUT1","O",2648.32,141.69],
  ["Nov","CROX","L",32487,31901.34],["Nov","QQQ_PUT2","O",7205.63,27461.79],["Nov","QQQ_PUT3","O",4501.33,7329.52],["Nov","IPAR","L",34687.5,35206.77],
  ["Nov","PRCH","L",21407.5,21799.55],
  ["Dec","RPD","L",50375,50233.96],["Dec","YOU#4","L",11604.5,10999.77],["Dec","SEZL#2","L",15459,14722.19],["Dec","CROX#2","L",33140.19,32534.16],
  ["Dec","QUBT","L",18354.25,17140.64],["Dec","BUG","L",27050,28211.91],["Dec","SN#2","L",36677,38765.2],["Dec","INTA","L",14263.5,14525.7],
  ["Dec","MGNI","L",24520,24279.49],["Dec","APPN","L",11398,11114.76],["Dec","BOX#1","L",30475.25,30617.09],["Dec","PRCH#2","L",18876,18519.69],
  ["Dec","SG#1","L",75765.55,80501.21],["Dec","SG#2","L",40553.6,39179.19],["Dec","SN#3","L",24683.5,24064],["Dec","BOX#2","L",43351.01,42858.36],
  ["Dec","GEN_CALL","O",913.27,1635],
];

export function normalizeCampaign(entry, idx = 0, source = "base") {
  if (Array.isArray(entry)) {
    const [m, t, type, cost, proc] = entry;
    return {
      id: `${source}-${idx}-${m}-${t}`,
      m,
      t,
      type,
      cost: Number(cost) || 0,
      proc: Number(proc) || 0,
      source,
    };
  }
  const base = {
    id: entry.id || `${source}-${idx}-${entry.m}-${entry.t}`,
    m: entry.m || "Dec",
    t: String(entry.t || "").trim().toUpperCase(),
    type: entry.type === "S" || entry.type === "O" ? entry.type : "L",
    cost: Number(entry.cost) || 0,
    proc: Number(entry.proc) || 0,
    source: entry.source || source,
  };
  if (entry.entryDate) base.entryDate = String(entry.entryDate).slice(0, 10);
  if (entry.exitDate) base.exitDate = String(entry.exitDate).slice(0, 10);
  if (Number.isFinite(Number(entry.holdDays))) base.holdDays = Number(entry.holdDays);
  if (Number.isFinite(Number(entry.maxQty)) && Number(entry.maxQty) > 0) base.maxQty = Number(entry.maxQty);
  if (Number.isFinite(Number(entry.avgEntryPrice)) && Number(entry.avgEntryPrice) > 0) {
    base.avgEntryPrice = Number(entry.avgEntryPrice);
  }
  if (Number.isFinite(Number(entry.avgExitPrice)) && Number(entry.avgExitPrice) >= 0) {
    base.avgExitPrice = Number(entry.avgExitPrice);
  }
  if (Array.isArray(entry.fills) && entry.fills.length) {
    base.fills = entry.fills;
  }
  if (entry.enrichedFromCsv) base.enrichedFromCsv = true;
  if (entry.manualPin) base.manualPin = true;
  return base;
}

export function getBaselineCampaigns() {
  return BASELINE_2026_RAW.map((r, i) => normalizeCampaign(r, i, "base"));
}

/** Extract clean clickable ticker root from campaign label ("SNDK#3" -> "SNDK", "QQQ_PUT2" -> "QQQ"). */
export function rootTickerOf(label) {
  const s = String(label || "").trim().toUpperCase();
  const base = s.split("#")[0].split("_")[0];
  return /^[A-Z][A-Z0-9.-]{0,6}$/.test(base) ? base : "";
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Filter & apply What-If simulator rules (Hard $ Loss Cap, Hard % Stop Cap on
 * equities, and 2-Strike Cooldown on 0-win repeat equity-long tickers).
 */
export function simulateCampaigns(campaigns, {
  vehicle = "ALL", // "ALL" | "L" | "S" | "O" | "Dec"
  dolCap = 0,
  pctCap = 0,
  twoStrike = false,
} = {}) {
  const streak = {};
  const filtered = campaigns.filter((c) => {
    if (vehicle === "ALL") return true;
    if (vehicle === "Dec") return c.m === "Dec";
    return c.type === vehicle;
  });

  return filtered.map((c, i) => {
    const pnl = c.proc - c.cost;
    const pct = c.cost > 0 ? (pnl / c.cost) * 100 : 0;
    const base = c.t.split("#")[0];
    const prev = streak[base] || { l: 0, w: 0 };
    let skipped = false;
    if (twoStrike && c.type === "L" && prev.w === 0 && prev.l >= 2) {
      skipped = true;
    }
    if (c.type === "L") {
      streak[base] = {
        l: prev.l + (pnl <= 0 ? 1 : 0),
        w: prev.w + (pnl > 0 ? 1 : 0),
      };
    }

    let spnl = skipped ? 0 : pnl;
    if (!skipped && pnl < 0) {
      if (dolCap > 0 && spnl < -dolCap) spnl = -dolCap;
      if (pctCap > 0 && c.type !== "O" && c.cost > 0) {
        const pctFloor = -(pctCap / 100) * c.cost;
        if (spnl < pctFloor) spnl = pctFloor;
      }
    }

    return {
      ...c,
      idx: i + 1,
      pnl,
      pct,
      spnl,
      spct: c.cost > 0 ? (spnl / c.cost) * 100 : 0,
      skipped,
    };
  });
}

export function computeExpectancyStats(rows, useSim = false) {
  const active = useSim ? rows.filter((d) => !d.skipped) : rows;
  const key = useSim ? "spnl" : "pnl";
  const wins = active.filter((d) => d[key] > 0);
  const losses = active.filter((d) => d[key] <= 0);
  const grossWins = wins.reduce((a, d) => a + d[key], 0);
  const grossLosses = losses.reduce((a, d) => a + d[key], 0);
  const net = grossWins + grossLosses;
  const n = active.length;
  const winRate = n ? (wins.length / n) * 100 : 0;
  const lossRate = n ? (losses.length / n) * 100 : 0;
  const avgWin = wins.length ? grossWins / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(grossLosses / losses.length) : 0;
  const medWin = median(wins.map((d) => d[key]));
  const medLoss = Math.abs(median(losses.map((d) => d[key])));
  const payoff = avgLoss > 0 ? avgWin / avgLoss : 0;
  const expectancy = n ? net / n : 0;
  const expectancyR = avgLoss > 0 ? expectancy / avgLoss : 0;
  const profitFactor = Math.abs(grossLosses) > 0 ? grossWins / Math.abs(grossLosses) : 0;
  const avgWinPct = wins.length
    ? wins.reduce((a, d) => a + (d.cost > 0 ? (d[key] / d.cost) * 100 : 0), 0) / wins.length
    : 0;
  const avgLossPct = losses.length
    ? losses.reduce((a, d) => a + (d.cost > 0 ? (d[key] / d.cost) * 100 : 0), 0) / losses.length
    : 0;

  return {
    n,
    wins: wins.length,
    losses: losses.length,
    winRate,
    lossRate,
    grossWins,
    grossLosses,
    net,
    avgWin,
    avgLoss,
    medWin,
    medLoss,
    payoff,
    expectancy,
    expectancyR,
    profitFactor,
    avgWinPct,
    avgLossPct,
  };
}

export function computeMonthlyBreakdown(rows, useSim = false) {
  const key = useSim ? "spnl" : "pnl";
  return MONTHS.map((m) => {
    const items = rows.filter((d) => d.m === m && (!useSim || !d.skipped));
    const wins = items.filter((d) => d[key] > 0).length;
    const net = items.reduce((a, d) => a + d[key], 0);
    return {
      m,
      n: items.length,
      wins,
      losses: items.length - wins,
      winRate: items.length ? Math.round((wins / items.length) * 100) : 0,
      net,
    };
  });
}

export function computeDistributionBuckets(rows, useSim = false) {
  const key = useSim ? "spnl" : "pnl";
  const active = useSim ? rows.filter((d) => !d.skipped) : rows;
  const defs = [
    { label: "> +$5,000", fn: (v) => v > 5000, pos: true },
    { label: "+$2K to +$5K", fn: (v) => v > 2000 && v <= 5000, pos: true },
    { label: "+$500 to +$2K", fn: (v) => v > 500 && v <= 2000, pos: true },
    { label: "$0 to +$500", fn: (v) => v > 0 && v <= 500, pos: true },
    { label: "$0 to -$500", fn: (v) => v <= 0 && v >= -500, pos: false },
    { label: "-$500 to -$1.5K", fn: (v) => v < -500 && v >= -1500, pos: false },
    { label: "-$1.5K to -$3K", fn: (v) => v < -1500 && v >= -3000, pos: false },
    { label: "< -$3,000", fn: (v) => v < -3000, pos: false },
  ];
  return defs.map((b) => {
    const matched = active.filter((d) => b.fn(d[key]));
    return {
      label: b.label,
      pos: b.pos,
      n: matched.length,
      sum: matched.reduce((a, d) => a + d[key], 0),
    };
  });
}

export function computeDiagnostics(rows) {
  const byMonth = {};
  rows.forEach((d) => {
    (byMonth[d.m] ||= []).push(d);
  });
  let hiN = 0, hiW = 0, hiNet = 0, loN = 0, loW = 0, loNet = 0;
  Object.values(byMonth).forEach((arr) => {
    const w = arr.filter((x) => x.pnl > 0).length;
    const net = arr.reduce((a, x) => a + x.pnl, 0);
    if (arr.length >= 20) {
      hiN += arr.length;
      hiW += w;
      hiNet += net;
    } else {
      loN += arr.length;
      loW += w;
      loNet += net;
    }
  });

  const eq = rows.filter((d) => d.type === "L");
  const wEq = eq.filter((d) => d.pnl > 0);
  const lEq = eq.filter((d) => d.pnl <= 0);
  const avgWinCapital = wEq.length ? wEq.reduce((a, d) => a + d.cost, 0) / wEq.length : 0;
  const avgLossCapital = lEq.length ? lEq.reduce((a, d) => a + d.cost, 0) / lEq.length : 0;

  const byBase = {};
  eq.forEach((d) => {
    const base = d.t.split("#")[0];
    (byBase[base] ||= []).push(d);
  });
  const leaks = Object.entries(byBase)
    .map(([ticker, arr]) => ({
      ticker,
      n: arr.length,
      wins: arr.filter((x) => x.pnl > 0).length,
      net: arr.reduce((a, x) => a + x.pnl, 0),
    }))
    .filter((x) => x.n >= 3 && x.wins === 0)
    .sort((a, b) => a.net - b.net)
    .slice(0, 5);

  return {
    selective: { n: loN, wins: loW, winRate: loN ? (loW / loN) * 100 : 0, net: loNet, exp: loN ? loNet / loN : 0 },
    highVol: { n: hiN, wins: hiW, winRate: hiN ? (hiW / hiN) * 100 : 0, net: hiNet, exp: hiN ? hiNet / hiN : 0 },
    avgWinCapital,
    avgLossCapital,
    leaks,
  };
}

// ── Fidelity Accounts_History.csv Round-Trip Campaign Parser ────────────────
//
// Parses Fidelity's Activity CSV export ("Run Date,Action,Symbol,Description,
// Type,Price ($),Quantity,...,Amount ($),..."), sorts chronologically, and
// groups entries/exits per security into closed flat→flat campaigns.

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (ch === "," && !inQ) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function monthFromRunDate(rawDate) {
  const m = String(rawDate || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return "Dec";
  const idx = Number(m[1]) - 1;
  return MONTHS[idx] || "Dec";
}

function isoFromRunDate(rawDate) {
  const m = String(rawDate || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return null;
  const yr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const mo = String(Number(m[1])).padStart(2, "0");
  const dy = String(Number(m[2])).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
}

function dateSortKey(rawDate) {
  const m = String(rawDate || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return 0;
  const yr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return yr * 10000 + Number(m[1]) * 100 + Number(m[2]);
}

function isOptionSymbol(sym, action) {
  const s = String(sym || "").trim();
  const a = String(action || "").toUpperCase();
  return /^-[A-Z.]{1,6}\d{6}[CP]/.test(s) || /\b(CALL|PUT)\b/.test(a);
}

function cleanOptionLabel(sym) {
  const m = String(sym || "").trim().match(/^-?([A-Z.]{1,6})\d{6}([CP])(\d+(?:\.\d+)?)$/);
  if (!m) return String(sym || "").trim().replace(/^-/, "");
  return `${m[1]}_${m[2] === "P" ? "PUT" : "CALL"}${m[3]}`;
}

function calendarDaysBetween(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const t0 = Date.parse(`${startIso}T00:00:00Z`);
  const t1 = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.max(0, Math.round((t1 - t0) / 86400000));
}

function consolidateDailyFills(legs) {
  const out = [];
  for (const leg of legs) {
    const prev = out[out.length - 1];
    const sameSign = prev && Math.sign(prev.qty || 0) === Math.sign(leg.qty || 0);
    if (prev && prev.date === leg.date && sameSign) {
      const prevQty = prev.absQty || 0;
      const curQty = leg.absQty || 0;
      const totAbs = Math.round((prevQty + curQty) * 10000) / 10000;
      const totSigned = Math.round((prev.qty + leg.qty) * 10000) / 10000;
      const totAmt = Number(((prev.amount || 0) + (leg.amount || 0)).toFixed(2));
      let vwap = prev.price;
      if (prev.price != null && leg.price != null && totAbs > 0) {
        vwap = Number(((prev.price * prevQty + leg.price * curQty) / totAbs).toFixed(4));
      } else if (leg.price != null) {
        vwap = leg.price;
      }
      prev.qty = totSigned;
      prev.absQty = totAbs;
      prev.price = vwap;
      prev.amount = totAmt;
      // Keep "entry" when entry+add split on same day; promote "trim"+"exit" on same day to "exit"
      if (leg.role === "exit") {
        prev.role = "exit";
        prev.side = leg.side;
      }
      prev.splits = (prev.splits || 1) + 1;
    } else {
      out.push({ ...leg });
    }
  }
  return out;
}

function extractFallbackSymbol(action) {
  const m = String(action || "").match(/\(([A-Z0-9]{4,12})\)\s*\((?:Cash|Margin)\)/i);
  return m ? m[1].toUpperCase() : "";
}

export function parseFidelityActivityCsv(csvText, { ignoreSymbols = ["SPAXX", "FDRXX", "GME"] } = {}) {
  const lines = String(csvText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const headerIdx = lines.findIndex((l) => /^Run Date\s*,/i.test(l));
  if (headerIdx < 0) {
    return { campaigns: [], orphanExits: [], openCount: 0, skippedRows: lines.length, error: "Could not find Fidelity 'Run Date' CSV header." };
  }

  const headers = parseCsvLine(lines[headerIdx]).map((h) => h.toLowerCase());
  const col = (sub) => headers.findIndex((h) => h.includes(sub));
  const iDate = col("run date");
  const iAct = col("action");
  const iSym = col("symbol");
  const iPrice = col("price");
  const iQty = col("quantity");
  const iAmt = col("amount");

  const ignoreSet = new Set(ignoreSymbols.map((s) => s.toUpperCase()));
  const fills = [];
  let skippedRows = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const parts = parseCsvLine(lines[i]);
    if (parts.length <= Math.max(iDate, iAct, iSym, iQty, iAmt)) {
      skippedRows++;
      continue;
    }
    const rawDate = parts[iDate];
    if (!/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(rawDate)) {
      skippedRows++;
      continue;
    }
    const action = parts[iAct] || "";
    const actUp = action.toUpperCase();
    const isTrade =
      actUp.includes("YOU BOUGHT") ||
      actUp.includes("YOU SOLD") ||
      actUp.includes("EXPIRED") ||
      actUp.includes("ASSIGNED");
    if (!isTrade) {
      skippedRows++;
      continue;
    }

    const sym = (parts[iSym] || "").trim() || extractFallbackSymbol(action);
    const qty = Number(String(parts[iQty] || "").replace(/[,$\s]/g, ""));
    const amt = Number(String(parts[iAmt] || "").replace(/[,$\s]/g, ""));
    const rawPrice = iPrice >= 0 && parts[iPrice] != null
      ? Number(String(parts[iPrice]).replace(/[,$\s]/g, ""))
      : NaN;

    if (!sym || !Number.isFinite(qty) || qty === 0 || !Number.isFinite(amt)) {
      skippedRows++;
      continue;
    }
    if (ignoreSet.has(sym.toUpperCase())) {
      skippedRows++;
      continue;
    }

    const isOpt = isOptionSymbol(sym, action);
    const absQty = Math.abs(qty);
    let price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;
    if (price == null && absQty > 0) {
      if (actUp.includes("EXPIRED") && amt === 0) {
        price = 0;
      } else {
        const inferred = Math.abs(amt) / (isOpt ? absQty * 100 : absQty);
        price = Number.isFinite(inferred) ? Number(inferred.toFixed(4)) : null;
      }
    }

    fills.push({
      seq: i,
      dateKey: dateSortKey(rawDate),
      date: isoFromRunDate(rawDate),
      m: monthFromRunDate(rawDate),
      sym,
      action,
      isOpt,
      qty,
      absQty,
      price,
      amt,
    });
  }

  // Group fills by (sym, dateKey) so same-day buys & sells are ordered intelligently
  // based on the running position (Fidelity exports same-day buys before sells even
  // though dates are newest-first).
  const byDateSym = new Map();
  for (const f of fills) {
    const k = `${f.dateKey}|${f.sym}`;
    let arr = byDateSym.get(k);
    if (!arr) {
      arr = [];
      byDateSym.set(k, arr);
    }
    arr.push(f);
  }
  const dayGroups = [...byDateSym.values()].sort(
    (a, b) => (a[0].dateKey - b[0].dateKey) || (b[0].seq - a[0].seq)
  );

  const pos = {};
  const countBySym = {};
  const campaigns = [];
  const orphanExitsBySym = {};

  for (const grp of dayGroups) {
    const key = grp[0].sym;
    const prevPos = pos[key];
    const startQty = prevPos ? prevPos.qty : 0;

    // Order same-day fills cleanly:
    // - If starting flat or short, buys/opening fills go first unless closing a short.
    // - If starting long, check if sells alone close the existing position cleanly (sell -> buy re-entry),
    //   otherwise buys precede sells (add -> full close, e.g. BOX +600 -> +350 -> -950).
    const buys = grp.filter((f) => f.qty > 0).sort((a, b) => b.seq - a.seq);
    const sells = grp.filter((f) => f.qty < 0).sort((a, b) => b.seq - a.seq);
    let ordered;
    if (!buys.length || !sells.length) {
      ordered = grp.slice().sort((a, b) => b.seq - a.seq);
    } else if (startQty > 0) {
      const sellSum = sells.reduce((s, f) => s + Math.abs(f.qty), 0);
      if (Math.abs(sellSum - startQty) < 0.001 || sellSum < startQty) {
        ordered = [...sells, ...buys];
      } else {
        ordered = [...buys, ...sells];
      }
    } else if (startQty < 0) {
      const buySum = buys.reduce((s, f) => s + f.qty, 0);
      if (Math.abs(buySum - Math.abs(startQty)) < 0.001) {
        ordered = [...buys, ...sells];
      } else {
        ordered = [...sells, ...buys];
      }
    } else {
      const isShortDay = sells.some((f) => {
        const u = f.action.toUpperCase();
        return u.includes("SHORT SALE") || u.includes("OPENING TRANSACTION");
      });
      ordered = isShortDay ? [...sells, ...buys] : [...buys, ...sells];
    }

    for (const f of ordered) {
      const cur = pos[key] || {
        qty: 0,
        maxQty: 0,
        cashOut: 0,
        cashIn: 0,
        dir: null,
        isOpt: f.isOpt,
        legs: [],
      };
      const actUp = f.action.toUpperCase();
      const isShortOpen = actUp.includes("SHORT SALE") || actUp.includes("OPENING TRANSACTION");

      // Record orphan closing fills (e.g. Jan sells of positions opened in Dec 2025)
      if (cur.qty === 0 && f.qty < 0 && !isShortOpen) {
        const baseSym = f.isOpt ? cleanOptionLabel(key) : key.toUpperCase();
        const oKey = `${f.m}|${baseSym}`;
        const existing = orphanExitsBySym[oKey] || {
          m: f.m,
          t: baseSym,
          type: f.isOpt ? "O" : "L",
          proc: 0,
          qty: 0,
          exitDate: f.date,
          legs: [],
        };
        existing.proc = Number((existing.proc + Math.max(0, f.amt)).toFixed(2));
        existing.qty = Math.round((existing.qty + f.absQty) * 10000) / 10000;
        existing.exitDate = f.date;
        existing.legs.push({
          date: f.date,
          side: actUp.includes("EXPIRED") ? "EXPIRED" : "SELL",
          role: "exit",
          qty: f.qty,
          absQty: f.absQty,
          price: f.price,
          amount: Number(f.amt.toFixed(2)),
        });
        orphanExitsBySym[oKey] = existing;
        skippedRows++;
        continue;
      }

      const prevQty = cur.qty;
      if (prevQty === 0) {
        cur.dir = f.qty > 0 ? "L" : "S";
        cur.isOpt = f.isOpt;
      }
      let nextQty = Math.round((prevQty + f.qty) * 10000) / 10000;
      // If a regular non-short SELL exceeds tracked long qty, excess shares were carried from prior year;
      // clamp to 0 so the campaign closes cleanly instead of flipping phantom-short.
      if (cur.dir === "L" && nextQty < 0 && !isShortOpen) {
        nextQty = 0;
      }
      cur.qty = nextQty;
      cur.maxQty = Math.max(cur.maxQty, Math.abs(nextQty), Math.abs(f.qty));
      if (f.amt < 0) cur.cashOut += Math.abs(f.amt);
      else cur.cashIn += f.amt;

      let role;
      let side;
      if (prevQty === 0) {
        role = "entry";
        side = f.qty > 0 ? "BUY" : "SHORT";
      } else if (nextQty === 0) {
        role = "exit";
        if (actUp.includes("EXPIRED")) side = "EXPIRED";
        else if (actUp.includes("ASSIGNED")) side = "ASSIGNED";
        else side = cur.dir === "L" ? "SELL" : "COVER";
      } else if (Math.abs(nextQty) > Math.abs(prevQty)) {
        role = "add";
        side = cur.dir === "L" ? "ADD" : "SHORT_ADD";
      } else {
        role = "trim";
        side = cur.dir === "L" ? "TRIM" : "COVER_TRIM";
      }

      cur.legs.push({
        date: f.date,
        side,
        role,
        qty: f.qty,
        absQty: f.absQty,
        price: f.price,
        amount: Number(f.amt.toFixed(2)),
      });

      if (cur.qty === 0 && (cur.cashOut > 0 || cur.cashIn > 0)) {
        const baseLabel = cur.isOpt ? cleanOptionLabel(key) : key.toUpperCase();
        countBySym[baseLabel] = (countBySym[baseLabel] || 0) + 1;
        const label = countBySym[baseLabel] > 1 ? `${baseLabel}#${countBySym[baseLabel]}` : baseLabel;

        const cleanLegs = consolidateDailyFills(cur.legs);
        const entryLegs = cleanLegs.filter((l) => l.role === "entry" || l.role === "add");
        const exitLegs = cleanLegs.filter((l) => l.role === "trim" || l.role === "exit");
        const wAvg = (legs) => {
          let sumPxQty = 0;
          let sumQty = 0;
          for (const l of legs) {
            if (l.price != null && Number.isFinite(l.price) && l.absQty > 0) {
              sumPxQty += l.price * l.absQty;
              sumQty += l.absQty;
            }
          }
          return sumQty > 0 ? Number((sumPxQty / sumQty).toFixed(4)) : null;
        };
        const entryDate = cleanLegs[0]?.date || null;
        const exitDate = cleanLegs[cleanLegs.length - 1]?.date || null;
        const avgEntryPrice = wAvg(entryLegs);
        const avgExitPrice = wAvg(exitLegs);

        campaigns.push({
          id: `csv-${f.dateKey}-${label}-${campaigns.length}`,
          m: f.m,
          t: label,
          type: cur.isOpt ? "O" : cur.dir,
          cost: Number(cur.cashOut.toFixed(2)),
          proc: Number(cur.cashIn.toFixed(2)),
          source: "csv",
          entryDate,
          exitDate,
          holdDays: calendarDaysBetween(entryDate, exitDate),
          maxQty: cur.maxQty,
          avgEntryPrice,
          avgExitPrice,
          fills: cleanLegs,
        });
        delete pos[key];
      } else {
        pos[key] = cur;
      }
    }
  }

  const orphanExits = Object.values(orphanExitsBySym).map((o) => {
    const cleanLegs = consolidateDailyFills(o.legs);
    let pxSum = 0;
    let qSum = 0;
    for (const l of cleanLegs) {
      if (l.price != null && l.absQty > 0) {
        pxSum += l.price * l.absQty;
        qSum += l.absQty;
      }
    }
    return {
      m: o.m,
      t: o.t,
      type: o.type,
      proc: o.proc,
      maxQty: o.qty,
      exitDate: o.exitDate,
      avgExitPrice: qSum > 0 ? Number((pxSum / qSum).toFixed(4)) : null,
      fills: cleanLegs,
      carryoverFromPriorYear: true,
    };
  });

  return {
    campaigns,
    orphanExits,
    openCount: Object.keys(pos).length,
    skippedRows,
    error: null,
  };
}

// ── Performance & Benchmark (SPY / QQQ) Overlay Helpers ─────────────────────

/** Compute peak-to-trough Max Drawdown ($ and % of baseCapital) across chronological rows. */
export function computeMaxDrawdown(rows, { useSim = false, baseCapital = DEFAULT_STARTING_CAPITAL } = {}) {
  const key = useSim ? "spnl" : "pnl";
  let run = 0;
  let peak = 0;
  let maxDd = 0;
  for (const d of rows) {
    run += d[key] || 0;
    if (run > peak) peak = run;
    const dd = run - peak; // <= 0
    if (dd < maxDd) maxDd = dd;
  }
  const cap = baseCapital > 0 ? baseCapital : DEFAULT_STARTING_CAPITAL;
  return {
    dollars: maxDd,
    pct: (maxDd / cap) * 100,
  };
}

/**
 * Align daily OHLC bars for a benchmark (SPY / QQQ) onto the chronological
 * campaign axis (`0..rows.length`) so both start at 0% on Jan 1 (anchored to
 * the last trading close of `year - 1`, or first bar of `year` if unavailable).
 *
 * Returns `{ points: [{ x, pct, dollars, date }], ytdPct, ytdDollars }` or `null`
 * if insufficient bars exist.
 */
export function buildBenchmarkSeries(bars, rows, {
  year = 2026,
  baseCapital = DEFAULT_STARTING_CAPITAL,
} = {}) {
  if (!Array.isArray(bars) || !bars.length || !Array.isArray(rows) || !rows.length) {
    return null;
  }

  const valid = bars
    .filter((b) => b && typeof b.date === "string" && Number.isFinite(Number(b.close)) && Number(b.close) > 0)
    .map((b) => ({ date: b.date.slice(0, 10), close: Number(b.close) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const yearPrefix = `${year}-`;
  const yearBars = valid.filter((b) => b.date.startsWith(yearPrefix));
  if (!yearBars.length) return null;

  // Anchor to last trading day of prior year (exact YTD basis); fallback to first trading day of year
  const priorBars = valid.filter((b) => b.date < `${year}-01-01`);
  const anchorClose = priorBars.length ? priorBars[priorBars.length - 1].close : yearBars[0].close;
  if (!(anchorClose > 0)) return null;

  // Group year bars by month abbreviation ("Jan".."Dec")
  const byMonth = {};
  for (const b of yearBars) {
    const moIdx = Number(b.date.slice(5, 7)) - 1;
    const m = MONTHS[moIdx];
    if (m) (byMonth[m] ||= []).push(b);
  }

  // Count how many campaigns occur in each month within `rows`
  const monthCounts = {};
  for (const r of rows) {
    monthCounts[r.m] = (monthCounts[r.m] || 0) + 1;
  }

  const cap = baseCapital > 0 ? baseCapital : DEFAULT_STARTING_CAPITAL;
  const points = [{ x: 0, pct: 0, dollars: 0, date: `${year}-01-01` }];
  const monthSeen = {};
  let lastClose = anchorClose;
  let lastDate = `${year}-01-01`;

  // If the user filtered to a single month (e.g. Dec Only), anchor benchmark to start of first shown month
  const firstMonth = rows[0]?.m;
  const isSingleSubSlice = firstMonth && firstMonth !== "Jan";
  let effectiveAnchor = anchorClose;
  if (isSingleSubSlice) {
    const firstMoIdx = MONTHS.indexOf(firstMonth);
    const cutoff = `${year}-${String(firstMoIdx + 1).padStart(2, "0")}-01`;
    const beforeSlice = valid.filter((b) => b.date < cutoff);
    if (beforeSlice.length) {
      effectiveAnchor = beforeSlice[beforeSlice.length - 1].close;
    } else if (byMonth[firstMonth]?.length) {
      effectiveAnchor = byMonth[firstMonth][0].close;
    }
    lastClose = effectiveAnchor;
  }

  rows.forEach((r, i) => {
    monthSeen[r.m] = (monthSeen[r.m] || 0) + 1;
    const k = monthSeen[r.m];
    const totalInMo = monthCounts[r.m] || 1;
    const mBars = byMonth[r.m];
    if (mBars && mBars.length) {
      const frac = totalInMo === 1 ? 1 : k / totalInMo;
      const bIdx = Math.min(mBars.length - 1, Math.max(0, Math.round(frac * (mBars.length - 1))));
      lastClose = mBars[bIdx].close;
      lastDate = mBars[bIdx].date;
    }
    const pct = ((lastClose / effectiveAnchor) - 1) * 100;
    points.push({
      x: i + 1,
      pct,
      dollars: (pct / 100) * cap,
      date: lastDate,
    });
  });

  const last = points[points.length - 1];
  return {
    points,
    ytdPct: last.pct,
    ytdDollars: last.dollars,
  };
}

// ── Sector Strike-Zone vs. Bleed Guardrail (Z30-271367 2026 Audit) ──────────

export const SECTOR_STRIKE_PROFILES = {
  Technology: {
    tier: "strike",
    badge: "A+ STRIKE",
    n: 126,
    winRate: 33,
    pf: 1.51,
    exp: 444,
    net: 56005,
    guidance: "Core A+ edge — full size allowed on clean pivot; press winners.",
  },
  "Consumer Cyclical": {
    tier: "strike",
    badge: "A+ STRIKE",
    n: 21,
    winRate: 43,
    pf: 1.68,
    exp: 405,
    net: 8509,
    guidance: "Core A+ edge (highest Profit Factor 1.68) — full size on tight setup.",
  },
  "Communication Services": {
    tier: "strike",
    badge: "A+ STRIKE",
    n: 8,
    winRate: 25,
    pf: 1.50,
    exp: 420,
    net: 3359,
    guidance: "Positive edge (1.50 PF) — standard size on strong RS leaders.",
  },
  Industrials: {
    tier: "neutral",
    badge: "NEUTRAL",
    n: 26,
    winRate: 42,
    pf: 1.10,
    exp: 86,
    net: 2226,
    guidance: "Marginal edge (1.10 PF) — stick to top TMLs only; enforce hard -5% stop.",
  },
  Healthcare: {
    tier: "dead",
    badge: "HC CHURN",
    n: 14,
    winRate: 43,
    pf: 1.04,
    exp: 46,
    net: 642,
    avgLoss: 1832,
    guidance: "Dead money / high churn (1.04 PF, -$1,832 avg loss) — half size max, strict -$2K / -5% stop.",
  },
  Utilities: {
    tier: "bleed",
    badge: "BLEED",
    n: 1,
    winRate: 0,
    pf: 0.00,
    exp: -517,
    net: -517,
    guidance: "Historical bleed sector — skip unless A+ market-wide theme breakout.",
  },
  Energy: {
    tier: "bleed",
    badge: "BLEED",
    n: 7,
    winRate: 43,
    pf: 0.72,
    exp: -90,
    net: -632,
    guidance: "Historical bleed sector (0.72 PF) — cut size 50% or skip.",
  },
  "Consumer Defensive": {
    tier: "bleed",
    badge: "BLEED",
    n: 4,
    winRate: 25,
    pf: 0.28,
    exp: -337,
    net: -1349,
    guidance: "Historical bleed sector (0.28 PF, -$337/tr) — avoid or pilot size only.",
  },
  "Financial Services": {
    tier: "bleed",
    badge: "BLEED",
    n: 10,
    winRate: 30,
    pf: 0.35,
    exp: -317,
    net: -3167,
    guidance: "Historical bleed sector (0.35 PF, -$3,167 YTD) — cut size 50% or skip.",
  },
  "Basic Materials": {
    tier: "bleed",
    badge: "BLEED",
    n: 9,
    winRate: 33,
    pf: 0.15,
    exp: -564,
    net: -5075,
    guidance: "Worst bleed sector (0.15 PF, -$5,075 YTD) — avoid unless extreme A+ catalyst; hard -$1.5K cap.",
  },
};

const INDEX_HEDGE_SET = new Set(["QQQ", "SPY", "IWM", "TQQQ", "SQQQ", "DIA"]);

function normalizeSectorName(sector, industry) {
  const s = String(sector || "").trim();
  const ind = String(industry || "").trim();
  if (SECTOR_STRIKE_PROFILES[s]) return s;
  if (/tech|semi|software/i.test(s)) return "Technology";
  if (/consumer cyclical|discretionary/i.test(s)) return "Consumer Cyclical";
  if (/communication/i.test(s)) return "Communication Services";
  if (/industrial/i.test(s)) return "Industrials";
  if (/health|bio|pharma|med/i.test(s) || /health|bio|pharma|med/i.test(ind)) return "Healthcare";
  if (/material/i.test(s)) return "Basic Materials";
  if (/financ/i.test(s)) return "Financial Services";
  if (/defensive|staple/i.test(s)) return "Consumer Defensive";
  if (/energy/i.test(s)) return "Energy";
  if (/utilit/i.test(s)) return "Utilities";
  return s || null;
}

/** Look up historical 2026 Z30-271367 campaign track record for an individual ticker. */
export function evaluateTickerHistory(ticker, campaigns = null) {
  const sym = rootTickerOf(ticker);
  if (!sym) return null;
  const list = campaigns || getBaselineCampaigns();
  const matched = list.filter((c) => c.type === "L" && rootTickerOf(c.t) === sym);
  if (!matched.length) return null;
  const wins = matched.filter((c) => c.proc - c.cost > 0).length;
  const net = matched.reduce((a, c) => a + (c.proc - c.cost), 0);
  const isZeroWinRepeat = matched.length >= 2 && wins === 0;
  return {
    ticker: sym,
    n: matched.length,
    wins,
    losses: matched.length - wins,
    net,
    isZeroWinRepeat,
  };
}

/**
 * Evaluate whether a prospective trade falls in your A+ Strike Zone,
 * Neutral, Healthcare Churn, or Historical Bleed sector (plus repeat-ticker history).
 */
export function evaluateSectorStrikeZone({ sector, industry, ticker } = {}, campaigns = null) {
  const sym = rootTickerOf(ticker);
  const tickerHist = evaluateTickerHistory(sym, campaigns);

  if (sym && INDEX_HEDGE_SET.has(sym)) {
    return {
      tier: "strike",
      badge: "A+ HEDGE",
      sector: "Index / ETF",
      n: 27,
      winRate: 33,
      pf: 1.35,
      exp: 311,
      net: 8391,
      headline: `A+ TACTICAL INDEX (${sym})`,
      detail: "Index/ETF hedges: 1.35 PF · +$8.4K YTD (defined-risk puts = core edge).",
      guidance: "Defined-risk index hedges were a top profit center in 2026.",
      tickerHist,
    };
  }

  const norm = normalizeSectorName(sector, industry);
  const profile = norm ? SECTOR_STRIKE_PROFILES[norm] : null;

  if (!profile) {
    if (tickerHist?.isZeroWinRepeat) {
      return {
        tier: "bleed",
        badge: "0-WIN REPEAT",
        sector: norm || "Unknown",
        headline: `2-STRIKE WARNING · ${sym}`,
        detail: `${tickerHist.n}x tries · 0W · -$${Math.round(Math.abs(tickerHist.net)).toLocaleString()} YTD on ${sym}`,
        guidance: "0-win repeat ticker — wait for a brand-new multi-week base before re-entering.",
        tickerHist,
      };
    }
    return null;
  }

  const signExp = profile.exp >= 0 ? `+$${profile.exp}` : `-$${Math.abs(profile.exp)}`;
  const signNet = profile.net >= 0 ? `+$${profile.net.toLocaleString()}` : `-$${Math.abs(profile.net).toLocaleString()}`;
  const statStr = `${profile.n} trades · ${profile.winRate}% W · ${profile.pf.toFixed(2)} PF · ${signExp}/tr (${signNet} YTD)`;

  const tier = tickerHist?.isZeroWinRepeat && profile.tier === "strike" ? "dead" : profile.tier;
  const badge = tickerHist?.isZeroWinRepeat ? "2-STRIKE" : profile.badge;
  const headline =
    tickerHist?.isZeroWinRepeat
      ? `2-STRIKE COOLDOWN · ${sym} (${norm})`
      : profile.tier === "strike"
        ? `A+ STRIKE ZONE · ${norm}`
        : profile.tier === "dead"
          ? `CHURN / DEAD MONEY · ${norm}`
          : profile.tier === "bleed"
            ? `BLEED SECTOR WARNING · ${norm}`
            : `SELECTIVE SECTOR · ${norm}`;

  const histSuffix = tickerHist?.isZeroWinRepeat
    ? ` | ${sym}: ${tickerHist.n}x · 0W · -$${Math.round(Math.abs(tickerHist.net)).toLocaleString()} YTD`
    : "";

  return {
    ...profile,
    tier,
    badge,
    sector: norm,
    headline,
    detail: `${statStr}${histSuffix}`,
    tickerHist,
  };
}

/** Dynamic sector scorecard built from any campaign list + live ThemePulse stockMap. */
export function computeSectorScorecard(rows, stockMap = {}) {
  const bySec = {};
  for (const r of rows) {
    const sym = rootTickerOf(r.t);
    const info = stockMap?.[sym] || {};
    const sec = INDEX_HEDGE_SET.has(sym)
      ? "Index / ETF"
      : normalizeSectorName(info.sector, info.industry) || "Other / ETF";
    (bySec[sec] ||= []).push(r);
  }
  return Object.entries(bySec)
    .map(([sector, arr]) => {
      const st = computeExpectancyStats(arr, false);
      const prof = SECTOR_STRIKE_PROFILES[sector];
      const tier = sector === "Index / ETF" ? "strike" : prof?.tier || (st.profitFactor >= 1.3 ? "strike" : st.profitFactor < 0.85 ? "bleed" : "neutral");
      return { sector, tier, ...st };
    })
    .sort((a, b) => b.net - a.net);
}

// ── 2026 Calibrated Personal Risk & Pre-Trade Guardrails (Z30-271367) ───────

export const PERSONAL_RISK_RULES = {
  accountSize: 288000,     // Z30-271367 active equity baseline
  defaultRiskUsd: 1500,    // ~0.52% equity sweet spot (under $2,000 hard cap)
  maxRiskUsd: 2000,        // Hard $ loss cap (saved +$36.4K in 2026 sim)
  maxStopPct: 5.0,         // Hard -5.0% stop ceiling (saved +$30.7K in 2026 sim)
  maxInitPosUsd: 100000,   // Hard $100K initial size cap (>$120K avg loss = -$3,349)
  minCorePosUsd: 35000,    // $15K-$35K B/C chop bled -$50.7K; $70K-$120K = 5.10 PF
  minPreferredCapUsd: 10e9,// $10B+ liquid leaders = +$87.4K vs <$10B = -$32.7K
  minAdrPct: 3.5,          // Slow <3.5% ADR stocks = 0.55 PF / -$5.4K
  maxConcurrentPos: 5,     // 3-5 open = 2.00 PF (+$50.7K); 6+ open = -$11.9K
  stopCooldownDays: 10,    // <=10d re-entry after loss = 1W/7L (0.07 PF, -$10.7K)
  riskPct: 0.52,           // $1,500 on $288K
  maxAllocPct: 35.0,       // ~$100K max initial allocation
};

const LEVERAGED_INVERSE_ETFS = new Set([
  "TQQQ", "SQQQ", "SPXL", "SPXU", "UPRO", "SDS", "SSO", "QLD", "QID",
  "SOXL", "SOXS", "TNA", "TZA", "UVXY", "SVXY", "VXX", "LABU", "LABD",
  "FNGU", "FNGD", "BOIL", "KOLD", "NATGAS", "UNHG", "TRADR2X", "LITE2X",
  "NVDL", "NVDD", "NVDX", "TSLL", "TSLQ", "TSLT", "MSTU", "MSTX", "MSTZ",
  "CONL", "PLTU", "AMDL", "METU", "GGLL", "MSFU", "AAPU", "BITU", "SBIT",
]);

export function isLeveragedOrInverseEtf(ticker) {
  const sym = rootTickerOf(ticker);
  if (!sym) return false;
  return LEVERAGED_INVERSE_ETFS.has(sym) || /(?:2X|3X)$/.test(sym);
}

/**
 * Compute calendar days since the most recent losing campaign on a ticker, or
 * null if the most recent closed trade was a win (or none exists).
 */
export function daysSinceLastLoss(campaigns, todayStr) {
  if (!Array.isArray(campaigns) || !campaigns.length || !todayStr) return null;
  const closed = campaigns
    .filter((c) => c && c.exitDate && /^\d{4}-\d{2}-\d{2}$/.test(c.exitDate))
    .sort((a, b) => b.exitDate.localeCompare(a.exitDate));
  if (!closed.length) return null;
  const latest = closed[0];
  const pnl = typeof latest.pnl === "number" ? latest.pnl : (Number(latest.proc) - Number(latest.cost));
  if (!(pnl < 0)) return null;
  const diffMs = new Date(`${todayStr}T12:00:00Z`) - new Date(`${latest.exitDate}T12:00:00Z`);
  if (!Number.isFinite(diffMs) || diffMs < 0) return null;
  return Math.round(diffMs / 86400000);
}

/**
 * Evaluate right-time 2026 forensic risk/checklist warnings for the Quick Risk
 * Bar & TRADE calculator (stop > 5%, risk > $2K, leveraged ETF, bleed/churn/
 * 2-strike ticker, 10d post-loss cooldown, <$10B cap, <3.5% ADR, 5+ open pos, Wed).
 */
export function evaluateQuickRiskGuardrails({
  ticker,
  sector,
  industry,
  riskUsd = 0,
  stopPct = null,
  positionUsd = null,
  dow = null, // 0=Sun..6=Sat (3 = Wed)
  marketCap = null,
  adrPct = null,
  openPosCount = null,
  inPortfolio = false,
  lastLossDaysAgo = null,
} = {}) {
  const flags = [];
  const sym = rootTickerOf(ticker);
  const isIndexEtf = INDEX_HEDGE_SET.has(sym);

  if (isLeveragedOrInverseEtf(sym)) {
    flags.push({
      id: "levEtf",
      label: "🚫 2×/3× ETF",
      tone: "red",
      tip: `Leveraged/inverse ETFs went 1W/7L (0.08 PF, -$9,916) in 2026 — use defined-risk QQQ puts for hedges instead`,
    });
  }

  if (
    Number.isFinite(lastLossDaysAgo) &&
    lastLossDaysAgo >= 0 &&
    lastLossDaysAgo <= PERSONAL_RISK_RULES.stopCooldownDays
  ) {
    flags.push({
      id: "cool10d",
      label: `🚫 10d COOL (${lastLossDaysAgo}d)`,
      tone: "red",
      tip: `Stopped out on ${sym} ${lastLossDaysAgo}d ago — quick re-entries <=10d after a loss went 1W/7L (0.07 PF, -$10.7K) vs patient >10d at 1.87 PF (+$29.2K)`,
    });
  }

  const strike = evaluateSectorStrikeZone({ sector, industry, ticker: sym });
  if (strike && (strike.tier === "bleed" || strike.tier === "dead")) {
    flags.push({
      id: "sectorStrike",
      label: `${strike.tier === "bleed" ? "🚫" : "⚠"} ${strike.badge}`,
      tone: strike.tier === "bleed" ? "red" : "amber",
      tip: `${strike.headline}: ${strike.detail} — ${strike.guidance}`,
    });
  }

  if (
    !isIndexEtf &&
    Number.isFinite(marketCap) &&
    marketCap > 0 &&
    marketCap < PERSONAL_RISK_RULES.minPreferredCapUsd
  ) {
    const capB = (marketCap / 1e9).toFixed(1);
    flags.push({
      id: "smallCap",
      label: `⚠ $${capB}B CAP`,
      tone: "amber",
      tip: `Market cap $${capB}B is below your $10B institutional sweet spot ($10B+ made +$87.4K vs <$10B -$32.7K in 2026) — demand A+ setup & tight stop`,
    });
  }

  if (
    !isIndexEtf &&
    Number.isFinite(adrPct) &&
    adrPct > 0 &&
    adrPct < PERSONAL_RISK_RULES.minAdrPct
  ) {
    flags.push({
      id: "slowAdr",
      label: `⚠ ADR ${adrPct.toFixed(1)}%`,
      tone: "amber",
      tip: `Slow mover (<3.5% ADR) went 0.55 PF (-$5,443) in 2026 — hard to hit 3R+ winners vs tight stops`,
    });
  }

  if (
    !inPortfolio &&
    Number.isFinite(openPosCount) &&
    openPosCount >= PERSONAL_RISK_RULES.maxConcurrentPos
  ) {
    flags.push({
      id: "maxOpen",
      label: `⚠ ${openPosCount} OPEN`,
      tone: openPosCount >= 6 ? "red" : "amber",
      tip: `Portfolio already has ${openPosCount} open positions (3–5 open = 2.00 PF / +$50.7K vs 6+ open = -$11.9K) — enforce one-out before one-in`,
    });
  }

  if (Number.isFinite(riskUsd) && riskUsd > PERSONAL_RISK_RULES.maxRiskUsd) {
    flags.push({
      id: "riskCap",
      label: `⚠ >$${(PERSONAL_RISK_RULES.maxRiskUsd / 1000).toFixed(0)}K RISK`,
      tone: "red",
      tip: `Risk $${Math.round(riskUsd).toLocaleString()} exceeds your $${PERSONAL_RISK_RULES.maxRiskUsd.toLocaleString()} hard cap (capping at -$2K saved +$36.4K in 2026)`,
    });
  }

  if (Number.isFinite(stopPct) && stopPct > PERSONAL_RISK_RULES.maxStopPct) {
    flags.push({
      id: "stopCap",
      label: `⚠ >${PERSONAL_RISK_RULES.maxStopPct}% STOP`,
      tone: "red",
      tip: `Stop (-${stopPct.toFixed(1)}%) breaches your -${PERSONAL_RISK_RULES.maxStopPct}% ceiling (capping at -5% saved +$30.7K in 2026) — snap to -5% or tighter pivot`,
    });
  }

  if (Number.isFinite(positionUsd) && positionUsd > PERSONAL_RISK_RULES.maxInitPosUsd) {
    flags.push({
      id: "posCap",
      label: "⚠ >$100K INIT",
      tone: "amber",
      tip: `Initial size ($${Math.round(positionUsd).toLocaleString()}) > $100K cap (>$120K entries averaged -$3,349/loss in 2026) — scale above $100K only with open profit`,
    });
  }

  if (dow === 3) {
    flags.push({
      id: "wedCaution",
      label: "⚠ WED 18%",
      tone: "amber",
      tip: "Wednesday entries went 9W/40L (18.4% WR, -$29.8K) in 2026 — demand A+ VCS≥80 or ★ Go-To trigger only",
    });
  }

  return { flags, strike };
}
