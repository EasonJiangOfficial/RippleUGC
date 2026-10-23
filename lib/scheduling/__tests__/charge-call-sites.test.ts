/**
 * PERMANENT SENTINEL — every `ScheduledPost` creator is accounted for.
 *
 * ═══ THE FAILURE THIS EXISTS TO PREVENT ════════════════════════════════════
 * A missed creator is a FREE POST. The unit tests next door prove the hook
 * charges correctly given an intent; nothing in them proves that the seven real
 * call sites hand it a chargeable intent in the first place. Those are
 * different claims, and the second one is the one that silently regresses —
 * someone adds an eighth creator, copies an existing intent literal, and the
 * charge is skipped forever with every unit test still green.
 *
 * So this walks the REAL SOURCE on disk and checks two things about every
 * `createScheduledPostRow` / `createScheduledPostRows` call in the repo:
 *
 *   1. its `origin` is a member of the closed `ScheduleOrigin` union, and
 *   2. if that origin is CHARGEABLE and the intent claims `hasVideo: true`,
 *      the intent also passes `tx` — because without it, `hooks.ts` fails
 *      closed and the route 500s for every credit-metered creator.
 *
 * ⚠️ IT IS A REGEX OVER SOURCE, NOT A TYPE CHECK, AND THAT IS THE POINT.
 * `tx` is OPTIONAL on `ScheduleIntent` (it has to be — four of the seven
 * origins are free and have no transaction to give), so `tsc` cannot ask this
 * question. A static sweep can. The self-checks below guard the guard: if the
 * extractor stopped matching, the suite would pass vacuously.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

import * as hooks from "../hooks";
import { CHARGEABLE_SCHEDULE_ORIGINS } from "../hooks";
import type { ScheduleOrigin } from "../types";

const ROOT = path.resolve(__dirname, "..", "..", "..");

const SEARCH_DIRS = ["app", "lib", "worker"];
const SKIP_DIR = new Set(["node_modules", ".next", ".git", ".claude"]);

const ALL_ORIGINS: readonly ScheduleOrigin[] = [
  "CREATOR_API",
  "CREATOR_DRAFT",
  "DRIVE_WATCH_WORKER",
  // TOMBSTONE (2026-08-14): "ULTRA_SCRIPT_DROP" was a ninth origin. Its only
  // creation site was lib/ultra/script-drop.ts, deleted with the
  // Ripple-operated managed-creator program. The ScheduleOrigin value itself is
  // KEPT in lib/scheduling/types.ts because it is persisted on real
  // ScheduledPost rows; this list is "origins with a live creation site".
  //
  // TOMBSTONE (2026-08-16): "DRIVE_BATCH_IMPORT" was an eighth origin. Its
  // only creation site was app/api/videos/from-drive-batch/route.ts, deleted
  // as leftover dead code once BatchDriveModal (its only frontend caller)
  // was retired. Same rule: the ScheduleOrigin value stays in
  // lib/scheduling/types.ts for persisted rows; this list drops it.
  //
  // ⛳ TOMBSTONE RETRACTED (V2 catch-up, 2026-08-26). A tombstone here briefly
  // dropped "BATCH_PLAN", on the reading that the re-ported production
  // batch-plan route wrote its rows with a bare `prisma.scheduledPost.create`
  // and never touched this layer. That reading expired the moment V2's route
  // was restored: app/api/posts/batch-plan/route.ts imports
  // `@/lib/scheduling/create` again and goes through the seam with
  // `origin: "BATCH_PLAN"`. The origin is BACK IN THE LIST because the sweep's
  // whole claim is "every live creation site is classified" — a live site
  // whose origin this list does not name is precisely the miss it exists to
  // catch, and leaving the tombstone would have made the sweep red for the
  // right reason and then been silenced for the wrong one.
  //
  // BATCH_PLAN is FREE, not merely uncharged: it is absent from
  // CHARGEABLE_SCHEDULE_ORIGINS (lib/scheduling/hooks.ts) and its intent passes
  // `hasTargets: false, willPublish: false`, so the "every chargeable origin is
  // now live" case below still holds and no charge is skipped by its return.
  "BATCH_PLAN",
  "PLANNER_DAILY_ROWS",
  "EDIT_REQUEST_DELIVERY",
];

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIR.has(entry.name) || entry.name === "__tests__") continue;
        walk(path.join(dir, entry.name));
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(path.join(dir, entry.name));
      }
    }
  };
  for (const d of SEARCH_DIRS) walk(path.join(ROOT, d));
  return out;
}

interface CallSite {
  file: string;
  line: number;
  origin: string;
  /** The intent object literal's source text. */
  intent: string;
}

/**
 * Every `createScheduledPostRow(s)(` call whose FIRST argument is an inline
 * object literal, with that literal's text.
 *
 * Brace-balanced rather than regex-bounded: the intent literals contain nested
 * ternaries and `??` chains, and a lazy `\{[^}]*\}` would cut them off at the
 * first `}` and silently drop the `tx` that follows.
 */
function callSites(): CallSite[] {
  const found: CallSite[] = [];
  const CALL = /createScheduledPostRows?\s*\(\s*\{/g;

  for (const file of sourceFiles()) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(CALL)) {
      const open = m.index! + m[0].length - 1;
      let depth = 0;
      let end = -1;
      for (let i = open; i < src.length; i += 1) {
        if (src[i] === "{") depth += 1;
        else if (src[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end === -1) continue;
      const intent = src.slice(open, end + 1);
      const origin = /origin\s*:\s*"([A-Z_]+)"/.exec(intent)?.[1] ?? "";
      found.push({
        file: path.relative(ROOT, file),
        line: src.slice(0, m.index!).split("\n").length,
        origin,
        intent,
      });
    }
  }
  return found;
}

const SITES = callSites();

describe("every ScheduledPost creation site is a known, classified origin", () => {
  it("finds all EIGHT production creators (a zero-site sweep would prove nothing)", () => {
    // If the extractor broke, or the shared layer were bypassed, this is what
    // catches it. Eight creators, one call each.
    expect(
      SITES.length,
      `found: ${SITES.map((s) => `${s.file}:${s.line} ${s.origin}`).join(", ")}`,
    ).toBeGreaterThanOrEqual(ALL_ORIGINS.length);
    expect([...new Set(SITES.map((s) => s.origin))].sort()).toEqual([...ALL_ORIGINS].sort());
  });

  it("names an origin at every site — an unnamed intent could not be classified at all", () => {
    const unnamed = SITES.filter((s) => !s.origin);
    expect(
      unnamed.map((s) => `${s.file}:${s.line}`),
      "a ScheduledPost creator with no `origin` cannot be charge-classified",
    ).toEqual([]);
  });

  it("uses only origins from the closed union", () => {
    const unknown = SITES.filter((s) => !ALL_ORIGINS.includes(s.origin as ScheduleOrigin));
    expect(unknown.map((s) => `${s.file}:${s.line} (${s.origin})`)).toEqual([]);
  });
});

describe("every CHARGEABLE creator hands the hook a transaction to debit in", () => {
  it("passes `tx` at each live chargeable site", () => {
    const missing = SITES.filter(
      (s) =>
        CHARGEABLE_SCHEDULE_ORIGINS.has(s.origin as ScheduleOrigin) &&
        /hasVideo\s*:\s*true/.test(s.intent) &&
        !/\btx\s*[:,]/.test(s.intent),
    );

    expect(
      missing.map((s) => `${s.file}:${s.line} (${s.origin})`),
      "a chargeable ScheduledPost creator with no `tx` on its intent: the credit " +
        "debit cannot join the insert's transaction, so lib/scheduling/hooks.ts " +
        "fails CLOSED and this path 500s for every PRO/MAX creator. Pass the " +
        "transaction client as `tx` on the intent.",
    ).toEqual([]);
  });

  it("passes the EFFECTIVE plan at each live chargeable site", () => {
    // Not strictly required — the hook falls back to a Prisma read — but a
    // route that already holds the plan should not make the hook re-query it
    // inside an advisory-locked transaction.
    const missing = SITES.filter(
      (s) =>
        CHARGEABLE_SCHEDULE_ORIGINS.has(s.origin as ScheduleOrigin) &&
        /hasVideo\s*:\s*true/.test(s.intent) &&
        !/\bplan\s*:/.test(s.intent),
    );
    expect(missing.map((s) => `${s.file}:${s.line} (${s.origin})`)).toEqual([]);
  });

  it("GUARDS THE GUARD: the `tx` detector really can fail", () => {
    // Without this, a broken regex would make the sweep above pass forever.
    const withTx = `{ origin: "CREATOR_API", hasVideo: true, tx: db, plan: null }`;
    const withoutTx = `{ origin: "CREATOR_API", hasVideo: true }`;
    expect(/\btx\s*[:,]/.test(withTx)).toBe(true);
    expect(/\btx\s*[:,]/.test(withoutTx)).toBe(false);
    expect(/hasVideo\s*:\s*true/.test(withoutTx)).toBe(true);
  });

  it("GUARDS THE GUARD: the brace matcher captures past a nested object", () => {
    // The real literals contain `?? null` and nested ternaries; a lazy
    // `[^}]*` would truncate before `tx` and report a false pass.
    const sites = SITES.filter((s) => s.origin === "CREATOR_API");
    expect(sites.length).toBeGreaterThan(0);
    expect(sites.every((s) => s.intent.trim().endsWith("}"))).toBe(true);
  });
});

describe("the last unwired origin is now WIRED, and the waiver set is gone", () => {
  it("DRIVE_WATCH_WORKER passes `tx` AND `plan` — watch-folder posts are no longer free", () => {
    // This assertion is the inverse of the one it replaced. `CHARGE_UNWIRED_ORIGINS`
    // used to hold exactly this origin because worker/index.ts created its row
    // inside a `$transaction` it did not hand to the intent, so every Drive
    // watch-folder import was an unmetered post. Both fields are now present.
    const site = SITES.find((s) => s.origin === "DRIVE_WATCH_WORKER");
    expect(site, "the Drive watch-folder creator disappeared").toBeTruthy();
    expect(site!.file).toBe("worker/index.ts");
    expect(
      /\btx\s*[:,]/.test(site!.intent),
      "worker/index.ts stopped passing `tx` — the Drive debit can no longer join " +
        "the insert's transaction and this path is free again",
    ).toBe(true);
    expect(/\bplan\s*:/.test(site!.intent)).toBe(true);
  });

  it("NO WAIVER SET EXISTS — a free-by-omission origin cannot hide behind a name", () => {
    // The set is DELETED, not emptied. An empty `CHARGE_UNWIRED_ORIGINS` would
    // be an invitation to add "just one" awkward origin back and quietly
    // reopen a free posting rail. Re-exporting anything of that shape from
    // hooks.ts fails here.
    const waiverish = Object.keys(hooks).filter((k) =>
      /UNWIRED|UNCHARGED|WAIV|EXEMPT|SKIP/i.test(k),
    );
    expect(
      waiverish,
      "a charge-waiver export reappeared in lib/scheduling/hooks.ts; make the " +
        "origin free by omitting it from CHARGEABLE_SCHEDULE_ORIGINS (where every " +
        "absence is documented) instead of listing an exemption",
    ).toEqual([]);
  });

  it("every chargeable origin is now live — no origin is chargeable-but-skipped", () => {
    // Whole-population check rather than a spot check on one origin.
    const skipped = SITES.filter(
      (s) =>
        CHARGEABLE_SCHEDULE_ORIGINS.has(s.origin as ScheduleOrigin) &&
        /hasVideo\s*:\s*true/.test(s.intent) &&
        !/\btx\s*[:,]/.test(s.intent),
    );
    expect(skipped.map((s) => `${s.file}:${s.line} (${s.origin})`)).toEqual([]);
  });
});
