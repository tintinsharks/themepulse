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

2. **Synthesize the desk callout for the current session phase**:
   - **Tape & Risk Guardrail**: Lead with `SPY`/`QQQ`/`IWM` (`Chg%`, `Opn%`, `CR%`) and **`Leader Damage`** count (flag loudly if Leader Damage ≥ 8!).
   - **Top 2–3 Surging Themes/Layers Right Now**: Call out the strongest `🔥 Surging Live` non-Healthcare layers (`Med%`, `vsSPY`, `green/n`, `Vol×`, active breakouts) and note any `ROC²` inflections (`↗`/`▲`) confirming the move.
   - **Top 3–5 Actionable Tickers**: Pull the highest-conviction setups matching the current Pacific Time window:
     - **7:05 AM PT (Open Thrust)**: `Tight Bases (2DT)` & `Early` with `ORH`, `ZVR ≥ 2.0×`, and green `vsSPY`.
     - **8:30 AM PT (Mid-Morning)**: Theme clusters (2+ names firing in the same layer) + `★ Go-To` holding `CR ≥ 65%`.
     - **10:00 AM PT (Midday Rotation)**: Newly surging layers + `ROC²` inflections + `Leader Damage` check.
     - **11:00 AM PT (Afternoon Leaders & Pullbacks)**: Leaders holding gains (`CR ≥ 65%`, `vsSPY > 0`) + `Pullback` setups **excluding** `⚠️` rolling-over `ROC² < -15↘` layers.
     - **12:30 PM PT (Power Hour)**: `Tight Bases`, `Early`, `Pullback`, and `★ Go-To` holding **`CR ≥ 75%`** on **`ZVR ≥ 1.5×`**.
   - **Catalyst Check**: If web search is available and any top 3 ticker has no live headline in the scan output, run a quick news check (`<TICKER> stock news today`) to confirm the catalyst and note any earnings risk.
   - **Avoid List**: Briefly note rolling-over `ROC²` layers (`↘`) or fading/damaged leaders so the user avoids traps.
   - **Quick Copy**: Include a clean comma-separated TradingView watchlist string of the top 5–8 tickers and link to `reports/playbook-latest.md`.
