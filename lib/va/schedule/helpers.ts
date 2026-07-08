/**
 * lib/va/schedule/helpers.ts
 *
 * Re-export BARREL for the PURE VA posting scheduler helpers (§2 of
 * ultra-workflow-v2.md). The implementation is split across small topical files
 * to stay under the module's file-size budget; this barrel preserves the
 * historical `./helpers` import surface so the algorithm files
 * (`build-day-grids`, `on-brand-approval`) and callers keep importing from one
 * place:
 *
 *   - `./types`    — shared interfaces + §2.2 constants.
 *   - `./tz`       — DST-correct calendar/timezone math (throws on gaps).
 *   - `./slots`    — `skipBreaks` + deterministic `jitter`.
 *   - `./capacity` — `usableWindow`, `mergeBreaks`, `capacityGuard`
 *                    (time + phase feasibility), and the campaign-order comparator.
 *
 * Zero I/O: no Prisma, no worker, no React, no Redis. Inputs are never mutated.
 */

export * from "./types";
export * from "./tz";
export * from "./slots";
export * from "./capacity";
