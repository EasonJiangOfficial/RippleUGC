# Gauntlet capture tools

Throwaway-grade Playwright scripts written during the v2 redesign gauntlet
(rounds 1 to 13). They drive the LOCAL dev server on port 3477 and reuse a
saved storageState, because the login endpoint rate-limits after about eight
logins. They are kept because every future round needs the same rig.

- `routecheck.mjs` walks the seven core routes and reports status per route.
- `gapshoot.mjs` captures a surface list in both themes and dumps grid metrics.
- `fullshot.mjs` / `shoot-orgadmin.mjs` capture whole surfaces.
- `forcechart.mjs` forces `--chart-1` through `--chart-5` as 2px strokes on
  the real light-mode campaign chart. This is the rig that proved the
  round-13 near-black series and then proved the fix.
- `cid.mjs` resolves the test campaign id.
- `redesign-seed-orgadmin.mjs` seeds org/admin fixtures.

Captured PNGs land in `e2e/visual/screenshots/`, which is `*.png`-ignored on
purpose. `.storage-state.json` is gitignored: it holds a live session.
