# secret pantheon tech (FCL)

A Tampermonkey userscript that adds deeper stats, one-click scrimmages, compact match views, and a tournament predictor to **Florent Code League** (`code.florent.vc`).

> Looking for another competition? See the [`main`](https://github.com/yufanwang07/secret-pantheon-tech) branch for the full branch index (including [`cambc`](https://github.com/yufanwang07/secret-pantheon-tech/tree/cambc)).

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) (Chrome/Edge/Brave: enable Developer Mode in `chrome://extensions` and allow User Scripts in Tampermonkey's extension details).
2. Open the raw script — Tampermonkey will prompt to install:

   **[Install `secret_pantheon_tech.user.js` (FCL)](https://raw.githubusercontent.com/yufanwang07/secret-pantheon-tech/fcl/secret_pantheon_tech.user.js)**

3. Reload `code.florent.vc`.

Updates check automatically via `@updateURL` on this `fcl` branch. It uses a separate `@namespace` (`prominence-chan/fcl`), so it can stay installed side-by-side with the `cambc` branch script.

## What it adds

- **Ladder (`/ladder`)**
  - `vs` column showing your map-normalized win rate against each team over the last 7 days on your active bot (hover for per-map breakdown).
  - One-click **Quick unrated** (7 random maps) and **Least-data unrated** (7 least-played maps vs that team in the last 7 days; dims once every map in the active pool is covered) directly in each row, with a bottom-right toast linking straight to the queued match.
  - Filtered category ranks (`#1`, `#2`, ...) alongside overall ladder ranks when using Nordic / Non-Nordic / Student / Non-Student filters.
  - `original view` toggle in the header to drop back to stock Florent layout at any time.
- **Team pages (`/team`, `/team/:teamId`)**
  - 7-day Elo delta badge in the header plus one-click Quick 7 / Least-data 7 challenge buttons on opponent pages.
  - **Turret builds** card (`last 5 / 50 / 500` games, `all / rated / unrated`) across all 4 FCL turrets (Gunner, Sentinel, Launcher, Spike): build share, average per game, and win rate when built.
  - **Win rate by map** card (head-to-head vs opponent on their page; normalized across opponents on yours).
  - **Team matchups** card (`1h / 3h / 12h / 24h / 2d / 7d`, sortable by rank, win rate, or games played).
  - **Matches of interest** (head-to-head vs your team on opponent pages), **Live** strip, and enhanced **Match History** with bot version tags (`vN`), pre-match Elo + deltas, `fold runs` for consecutive unrated matches, `color: result / elo`, and pagination. Native Settings tab and Share modal remain untouched.
- **Matches (`/matches`)**
  - Keeps Florent's full native filter bar (type, date range, maps, left/right teams, bot version, W/L).
  - Sticky right-hand **Statistics of interest** panel: map- and opponent-normalized win rate, win rate by map, vs enemy turret, with our turret, toughest opponents, and game length / win-condition breakdown (auto-switches to 1v1 matchup stats when both sides filter to a single team).
  - Compact match list with `active bot unrated`, `fold runs`, `my team left`, and `color: result / elo` toggles.
- **Match detail (`/match/:matchId`)**
  - One-click **Random 7**, **Least-data 7**, and **Rematch** (replaying the exact maps from that match) action strip, plus a series turret-totals comparison bar.
- **Tournament Predictor (`/predictor`)**
  - Added to the sidebar right below **Tournaments**.
  - Simulates **All Ladder**, **Nordic**, **Non-Nordic**, **Student**, **Non-Student**, or any published FCL tournament (locking in completed matches with a `live bracket / pure odds` toggle).
  - Supports **Single Elimination** (exact) and **Double Elimination** (20,000 Monte Carlo runs), `Bo5 / Bo7 / Bo9 / Bo15 / Bo21`, Elo blended with recent head-to-head results, **Your run** summary, **Title odds** table, and a zoomable/pannable **Most common bracket** view.

## Troubleshooting

- **Missing data when signed out**: `/api/ladder` is public, while match history, turret stats, and one-click challenges require an active `code.florent.vc` session.
- **Switch back temporarily**: click `original view` in the Ladder, Team, or Matches header.
- **Clear cached stats**: run `Object.keys(localStorage).filter(k => k.startsWith('fcl-spt:')).forEach(k => localStorage.removeItem(k))` in DevTools console and reload.
