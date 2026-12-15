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
   - Authenticates to `https://themepulse.vercel.app/api/auth` using `TP_PIN` from `.env.local`, pulls live quotes via `/api/live`, runs live 30m Opening Range High (`ORH`) checks via `/api/ohlc` during RTH, and saves the briefing to `reports/playbook-YYYY-MM-DD-HHMM-PT.md` and `reports/playbook-latest.md`.

2. **Synthesize the desk callout for the current session phase (with strict execution guardrails)**:
   - **Tape, Market Gate & Afternoon Event Risk FIRST**:
     - Lead with the **Market Gate** (`decision`, `score/100`, `regime`, `VIX`, `10Y`), `SPY`/`QQQ`/`IWM`/`DIA` (`Chg%`, `CR%`, MA status), and **`Leader Damage`** count.
     - **🚨 `Leader Damage ≥ 8` Early-Warning Siren**: Whenever `Leader Damage` hits `≥ 8` — **even while `SPY`/`QQQ` are still green** — immediately call out **ACTIVE DISTRIBUTION TRAP**, freeze all new buys, and tighten stops on open positions (proven 60-minute leading indicator before full index reversals).
     - **🔴 RED LIGHT Hard Power-Hour Entry Rule**: Whenever Market Gate is `NO` (score < 55) or ≥2 major indexes sit below their 50d/200d (no confirmed FTD), enforce **NO NEW ENTRIES BEFORE POWER HOUR (`12:30 PM PT / 3:30 PM ET`, `CR ≥ 75%`, `ZVR ≥ 1.3×`)** — **explicitly including morning analyst-upgrade gaps even on `A+` institutional leaders** (e.g., `SN` BTIG $300 PT), which institutions routinely use as exit liquidity in downtrends. Treat all morning strength strictly as **Watchlist Only**.
     - **Same-Day & Overnight Binary Catalysts / EOD Squat Cut**: Check for afternoon Fed speakers, Treasury auctions, AMC sector bellwether earnings, and next-morning CPI/PPI/FOMC prints. When Market Gate is `NO` / `Size: NONE`, explicitly advise cutting or trimming any active position printing a failed-gap / weak-CR (`CR < 25%`) squat before the bell rather than carrying it overnight into binary macro risk.
   - **Top 2–3 Surging Themes/Layers Right Now**: Call out the strongest `🔥 Surging Live` non-Healthcare layers (`Med%`, `vsSPY`, `green/n`, `Vol×`, active breakouts) and note any `ROC²` inflections (`↗`/`▲`) confirming the move.
   - **Mandatory Volume-Conviction Split on Actionable Tickers** *(NEVER lump thin-volume morning pops with real institutional breakouts)*:
     - **✅ Volume-Confirmed (`ZVR ≥ 1.3×`, `CR ≥ 75%`)**: Highlight separately as the only true institutional bids.
     - **⚠️ Unconfirmed / Squat Risk (`ZVR < 1.2×` on `+2.5%+` move)**: Call out explicitly as **`⚠️ THIN VOL — DO NOT CHASE`** (e.g., `+5%` on `0.8×–0.9×` ZVR). Demand `ZVR ≥ 1.3×` or Power Hour `CR ≥ 75%` confirmation before treating it as actionable.
     - **Structure, Extension & Entry-Cushion Audit**: Always surface any `⚠️ CHASE` (`+4%+` above prior close on `< 1.5× ZVR`), `⚠️ EXT/THIN BASE` (`≥ +90%` in 90d with `< 3w` base / invalid consolidation), `⚠️ UNPROFITABLE` (negative profit margin turnaround beta), or `⚠️ WEAK CR` (`< 65%`), and give exact **LOD / 20d SMA stop cushion** so entries never start underwater.
     - Match the current Pacific Time window:
       - **7:05 AM PT (Open Thrust)**: `Tight Bases (2DT)` & `Early` with `ORH`, **`ZVR ≥ 1.5×–2.0×`**, and green `vsSPY` (skip thin-vol gaps under RED LIGHT).
       - **8:30 AM PT (Mid-Morning)**: Theme clusters (2+ names firing in the same layer) + `★ Go-To` holding `CR ≥ 65%` & `ZVR ≥ 1.3×`.
       - **10:00 AM PT (Midday Rotation)**: Newly surging layers + `ROC²` inflections + `Leader Damage` check + afternoon Fed/macro check.
       - **11:00 AM PT (Afternoon Leaders & Pullbacks)**: Leaders holding gains (`CR ≥ 65%`, `vsSPY > 0`) + `Pullback` setups **excluding** `⚠️` rolling-over `ROC² < -15↘` layers.
       - **12:30 PM PT (Power Hour)**: Highest-probability entries — `Tight Bases`, `Early`, `Pullback`, and `★ Go-To` holding **`CR ≥ 75%`** on **`ZVR ≥ 1.5×`**.
   - **Catalyst Check**: If web search is available and any top 3 ticker has no live headline in the scan output, run a quick news check (`<TICKER> stock news today`) to confirm the catalyst and note any earnings risk.
   - **Avoid List**: Briefly note rolling-over `ROC²` layers (`↘`), thin-vol squat traps, or fading/damaged leaders so the user avoids traps.
   - **Quick Copy**: Include a clean comma-separated TradingView watchlist string of the top 5–8 tickers and link to `reports/playbook-latest.md`.

3. **Systematic Sync to Google Sheets (`ThemePulse Setup Performance Tracker`)** *(when `gsheets` is available and the user asks to log or during EOD/key intraday reviews)*:
   - Run the deterministic, idempotent sync CLI (dedupes by `YYYY-MM-DD-TICKER`, pre-fills all 30 columns `A:AD` including live `GOOGLEFINANCE` `Peak MFE %`, `Max MAE %`, `T+1D`, `T+5D`, `R-Multiple`, and true intraday `-7%` stop detection, and updates `Daily Session Log`):
     ```bash
     npm run sync:sheet -- --dry-run   # preview net-new setups first
     npm run sync:sheet                # append net-new Tier-1 & Coiled rows + update Daily Session Log
     ```
   - Spreadsheet ID: `1E9Qzmq4pt5V1VFVA8few-OZJfOn6VUeZmGR6BtoRRhY` (`Playbook Edge Dashboard`, `Playbook Movers Log`, `Daily Session Log`).
   - Remind the user to flip `Traded?` (`AC`) to `YES` for setups they actually execute so the Dashboard tracks **System Edge vs. Personal Execution Edge** automatically.

