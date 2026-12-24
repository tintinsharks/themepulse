---
name: intraday-playbook
description: Run ThemePulse's live intraday trading playbook (Surging Live layers, Druckenmiller ROC² inflections/rollovers, 30m ORH, Tight Bases 2DT, Early, Pullback, ★ Go-To, and Leader Damage) and call out the highest-conviction themes and tickers.
---

# ThemePulse Intraday Playbook

Use this skill whenever the user asks to run the **ThemePulse intraday playbook** or identify live intraday **surging themes/layers and breakout tickers** during market hours.

## Procedure

1. **Run the live intraday playbook scanner** from `/Users/nprabhak/Claude Theme/themepulse`:
   ```bash
   node "/Users/nprabhak/Claude Theme/themepulse/scripts/intraday-playbook.mjs" --require-live
   ```
   - Automatically skips weekends and US market holidays (pass `--force` only when testing after hours).
   - Because `--require-live` connects to `https://themepulse.vercel.app`, if the first sandboxed attempt exits with code 2 (`live quotes required but unavailable`), retry the same command outside the sandbox so it pulls live quotes and 30m ORH bars.
   - Authenticates to `https://themepulse.vercel.app/api/auth` using `TP_PIN` from `.env.local`, pulls live quotes via `/api/live`, batches up to 48 candidates through `/api/ohlc` (`30m`, `5d`) for live 30m Opening Range (`ORH`) and Armed/Triggered pivot levels (including after-close `--force` runs), and saves the briefing to `reports/playbook-YYYY-MM-DD-HHMM-PT.md` and `reports/playbook-latest.md`.

2. **Synthesize the desk callout for the current session phase (with strict execution guardrails)**:
   - **Tape, Staleness, Market Gate & Afternoon Event Risk FIRST**:
     - Lead with the **Market Gate** (`decision`, `score/100`, `regime`, `VIX`, `10Y`), `SPY`/`QQQ`/`IWM`/`DIA` (`Chg%`, `Opn%`, `CR%`, MA status), and **`Leader Damage`** count, and surface any `⚠️ STALE PIPELINE` warning before sizing entries.
     - **🚨 `Leader Damage ≥ 8` Early-Warning Siren**: Whenever `Leader Damage` hits `≥ 8` — **even while `SPY`/`QQQ` are still green** — immediately call out **ACTIVE DISTRIBUTION TRAP**, freeze all new buys, and tighten stops on open positions (proven 60-minute leading indicator before full index reversals).
     - **🔴 RED LIGHT & 🟡 Two-Tier Pilot Rule**:
       - **🔴 RED LIGHT (`NO` / score `< 55`, OR live Breakout `Hold Rate < 45%` squat tape)**: Enforce **NO NEW ENTRIES BEFORE POWER HOUR (`12:30 PM PT / 3:30 PM ET`, `CR ≥ 75%`, `ZVR ≥ 1.3×`)**, including morning analyst-upgrade gaps (`Opn% ≥ +2%`) which institutions routinely use as exit liquidity. Treat morning strength strictly as **Watchlist Only**.
       - **🟡 CAUTION / RECOVERY PILOT (`55–69`, even if `≥2` indexes sit below `50d/200d`)**: Allow **Half-Size Early Pilots (`$25K–$40K`, risk `≤ $750–$1,000`, stop `≤ -3.5%` / LoD)** after the opening 30–60 min (`7:00–10:30 AM PT`) ONLY on **A+ / `★ Go-To` (`RS ≥ 90`)** names in an **A+ Strike Zone** + **Top-10 Leading Layer** triggering a tight **`30m ORH` / pivot** with **`ZVR ≥ 1.5×`** and **`CR ≥ 70%`** (still skip morning gap-ups `Opn% ≥ +2%`). Add the 2nd half only into Power Hour (`CR ≥ 75%`) using open profit cushion.
     - **Same-Day & Overnight Binary Catalysts / EOD Squat Cut**: Check for afternoon Fed speakers, Treasury auctions, AMC sector bellwether earnings, and next-morning CPI/PPI/FOMC prints. When Market Gate is `NO` / `Size: NONE`, explicitly advise cutting or trimming any active position printing a failed-gap / weak-CR (`CR < 25%`) squat before the bell rather than carrying it overnight into binary macro risk.
   - **👑 TML Live Pulse & Breadth (Section 1B)**: Report the institutional True Market Leaders breadth verdict (`BROAD LEADER STRENGTH` / `MIXED / SELECTIVE` / `LEADER DISTRIBUTION`, `% green`, `CR ≥ 65%`, `Med vsSPY`) and highlight the top non-Healthcare TMLs (plus 1-line Healthcare/Biotech summary).
   - **🔥 Cross-Scanner Leaders, Armed 30m Pivots & Specialist Triggers (Section 1C)**:
     - Call out top multi-family **Cross-Scanner Leaders** (Confluence, O'Neil, Elite RS, Classic Mom, EP/PEG, 13F, 30m Pivot, ATR Alpha / RS Blue Dot context).
     - Highlight **🎯 Tight Armed / Triggered 30m Pivots (`<= 2.0%` risk)** with exact `$entry / Stop $stop · risk% · OR status`.
     - Note **⚡ Specialist Triggers**: **Day-0 EP / BGU** breakaway gaps and **DE-Ready PEGs** (or top consolidating PEGs on deck).
     - Call out **🗜 VCS 80+ Critical Compression & Coiled Ranges** showing multi-day tight bases, 13d consolidation ranges, and `⚡ BO CONFIRMED` volume breakouts (`ZVR ≥ 1.5×`).
   - **Top 2–3 Surging Themes/Layers Right Now (Leadership vs. Relief Bounce Split)**: Call out the strongest `🔥 Surging Live` non-Healthcare **True Leadership** layers (`Lyr RS ≥ 50` or `ROC² ≥ +5`; report `Med%`, `vsSPY`, `green/n`, `Vol×`, active breakouts), separate out **↩️ Downtrend Relief Bounces** (`Lyr RS < 50` & `ROC² < +5`), and note any `ROC²` inflections (`↗`/`▲`) confirming the move.
   - **Mandatory Volume-Conviction Split on Top 3–5 Actionable Tickers** *(NEVER lump thin-volume morning pops with real institutional breakouts)*:
     - **✅ Volume-Confirmed (`ZVR ≥ 1.3×`, `CR ≥ 75%`)**: Highlight separately as the only true institutional bids.
     - **⚠️ Unconfirmed / Squat Risk (`ZVR < 1.2×` on `+2.5%+` move, or `GAP FADE`)**: Call out explicitly as **`⚠️ THIN VOL — DO NOT CHASE`** (e.g., `+5%` on `0.8×–0.9×` ZVR) or **`⚠️ GAP FADE`**. Demand `ZVR ≥ 1.3×` or Power Hour `CR ≥ 75%` confirmation before treating it as actionable.
     - **Structure, Extension & Entry-Cushion Audit**: Always surface any `⚠️ CHASE` (`+4%+` above prior close on `< 1.5× ZVR`), `⚠️ EXT/THIN BASE` (`≥ +90%` in 90d with `< 3w` base / invalid consolidation), `⚠️ UNPROFITABLE` (negative profit margin turnaround beta), or `⚠️ WEAK CR` (`< 65%`), and give exact **LOD / 20d SMA stop cushion** so entries never start underwater.
     - Match the current Pacific Time window:
       - **7:05 AM PT (Open Thrust)**: `Tight Bases (2DT)` & `Early` with `30m ORH`, **`ZVR ≥ 1.5×–2.0×`**, `CR ≥ 70%`, and green `vsSPY` — **half-size pilots OK** under `CAUTION (55–69)` on non-gap A+ Strike Zone leaders; wait for Power Hour only under `RED LIGHT (< 55)`, `Leader Damage ≥ 8`, `Hold Rate < 45%`, or `Opn% ≥ +2%` gap-ups.
       - **8:30 AM PT (Mid-Morning)**: Theme clusters (2+ names firing in the same layer) + `★ Go-To` holding `CR ≥ 70%` & `ZVR ≥ 1.5×` (check live `Hold Rate` — if `≥ 65%`, pilots stay green-lit).
       - **10:00 AM PT (Midday Rotation)**: Newly surging layers + `ROC²` inflections + `Leader Damage` check + afternoon Fed/macro check.
       - **11:00 AM PT (Afternoon Leaders & Pullbacks)**: Leaders holding gains (`CR ≥ 65%`, `vsSPY > 0`) + `Pullback` setups **excluding** `⚠️` rolling-over `ROC² < -15↘` layers.
       - **12:30 PM PT (Power Hour)**: Full confirmation & pyramid window — add 2nd half to holding pilots or initiate `Tight Bases`, `Early`, `Pullback`, and `★ Go-To` holding **`CR ≥ 75%`** on **`ZVR ≥ 1.3×–1.5×`**.
   - **Earnings / Peer-ER & Catalyst Guardrails**: Call out any `⚠️ ER Xd` or `⚠️ Peer ER: <PEER> (Xd)` flags surfaced across tables; if web search is available and any top 3 ticker has no live headline in the scan output, run a quick news check (`<TICKER> stock news today`) to confirm the catalyst and note any earnings risk.
   - **Avoid List & Quarantined Buyout Pins**: Briefly note rolling-over `ROC²` layers (`↘`), thin-vol squat / gap-fade traps, fading/damaged leaders, and any **🚫 Quarantined Buyout Pins** (automatically excluded from actionable queues and Quick Copy).
   - **Quick Copy**: Include a clean comma-separated TradingView watchlist string of the top 5–8 tickers and link to `reports/playbook-latest.md`.
   - **Personal 2026 Forensic Coaching Gate (See `AGENTS.md`)**: Before recommending any live entry, apply the user's `Z30-271367` guardrails — **standard risk `$1,500` (`$2,000` hard cap)**, **hard `-5.0%` max stop**, **`$40K–$100K` initial size** (skip B/C `$15K–$35K` boredom trades), **prefer `$10B+` caps & `ADR >= 3.5%`**, **max `5` concurrent open positions (one-out before one-in)**, **ban 2×/3× leveraged/inverse ETFs** (use `QQQ` puts for hedges), prioritize **A+ Strike Zone** (`Tech`, `Consumer Cyclical`, `Comm Services`) while flagging **Bleed Sectors**, **HC Churn**, **10-day post-loss cooldown (`1W/7L`)**, **2-Strike 0-Win tickers** (`AXTI`, `LITE`, `CRSR`, `MU`, `HIMS`), **same-day chases (`0W/13L`)**, and **Wednesday / mid-month OPEX breakouts**.

3. **Systematic Sync to Google Sheets (`ThemePulse Setup Performance Tracker`)** *(when `gsheets` is available and the user asks to log or during EOD/key intraday reviews)*:
   - Run the deterministic, idempotent sync CLI (dedupes by `YYYY-MM-DD-TICKER`, pre-fills all 30 columns `A:AD` including live `GOOGLEFINANCE` `Peak MFE %`, `Max MAE %`, `T+1D`, `T+5D`, `R-Multiple`, and true intraday `-7%` stop detection, and updates `Daily Session Log`):
     ```bash
     npm run sync:sheet -- --dry-run   # preview net-new setups first
     npm run sync:sheet                # append net-new Tier-1 & Coiled rows + update Daily Session Log
     ```
   - Spreadsheet ID: `1E9Qzmq4pt5V1VFVA8few-OZJfOn6VUeZmGR6BtoRRhY` (`Playbook Edge Dashboard`, `Playbook Movers Log`, `Daily Session Log`).
   - Remind the user to flip `Traded?` (`AC`) to `YES` for setups they actually execute so the Dashboard tracks **System Edge vs. Personal Execution Edge** automatically.

