# secret pantheon tech (FCL)

A Tampermonkey userscript that adds denser match history and ladder views, bot versions, stats and a sprint predictor to **Florent Code League** (`code.florent.vc`).

> Looking for another competition? See the [`main`](https://github.com/yufanwang07/secret-pantheon-tech) branch for the full branch index (including [`cambc`](https://github.com/yufanwang07/secret-pantheon-tech/tree/cambc)).

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) (Chrome/Edge/Brave: enable Developer Mode in `chrome://extensions` and allow User Scripts in Tampermonkey's extension details).
2. Open the raw script — Tampermonkey will prompt to install:

   **[Install `secret_pantheon_tech.user.js` (FCL)](https://raw.githubusercontent.com/yufanwang07/secret-pantheon-tech/fcl/secret_pantheon_tech.user.js)**

3. Reload `code.florent.vc`.

Updates check automatically via `@updateURL` on this `fcl` branch. It uses a separate `@namespace` (`prominence-chan/fcl`), so it can stay installed side-by-side with the `cambc` branch script.

## What it adds

No theme of its own: everything new reuses the site's existing classes (tables, cards, headings, buttons), and the only injected CSS is spacing (tighter rows) plus hiding folded rows.

- **Compression**
  - Native match history rows (matches page, team pages) are tightened, and consecutive unrated matches vs the same opponent fold into one row (`3x ▸` to expand; hover for map / series totals).
  - Ladder rows are tightened (bios clamp to one line).
- **Versioning**
  - Bot version (`vN`) next to each team name on native match rows.
  - Stats use your active bot (the submission marked active; falls back to your latest rated version, then your newest version) and opponents' latest bot.
- **Analytics**
  - Ladder `vs` column: a real table column after Rating with your map-normalized win rate vs each team (active bot vs their latest bot, last 7 days; hover for per-map breakdown).
  - Team pages: turret builds, win rate by map (or us vs them by map), and matchups tables. Opponent pages also get plain Quick 7 / Least-data 7 unrated challenge buttons next to the native Unrated Challenge button.
  - Matches page: statistics section (by map, vs enemy turret, with our turret, toughest opponents, game length / win conditions), switching to pair stats when the filters pick one team on each side.
  - Predictor (`/predictor`, in the sidebar under Tournaments): sprint brackets (no qualifiers) or a ladder field, exact single elim or 20,000-sim double elim, Elo blended with head-to-head results restricted to each team's latest bot version. Shows our run, title odds and a projected bracket as plain tables.

## Troubleshooting

- **Missing data when signed out**: `/api/ladder` is public, while match history, turret stats, and challenges require an active `code.florent.vc` session.
- **Clear cached stats**: run `Object.keys(localStorage).filter(k => k.startsWith('fcl-spt:')).forEach(k => localStorage.removeItem(k))` in DevTools console and reload.
