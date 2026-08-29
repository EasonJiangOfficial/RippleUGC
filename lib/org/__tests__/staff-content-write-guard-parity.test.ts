/**
 * EVERY write verb on the staff-content surface must refuse the platform seat.
 *
 * ── The hole this is the permanent half of ─────────────────────────────────
 * `ensurePlatformEditorSeat` mints a `BrandTeamMember{brandId: <Ripple>, role:
 * EDITOR}` for every approved self-serve editor, and `requireOrgStaffSession`
 * resolves the OLDEST confined seat with no org predicate. For a pool-only
 * editor that seat IS the platform org, so `requireOrgLeader({ allowStaff:
 * true })` handed them `orgId === <Ripple>` — the id every handler under
 * `STAFF_ORG_CONTENT_API_PREFIXES` scopes its writes to. One approved editor
 * could author and DELETE the editor-training curriculum, and every pool
 * editor resolves the SAME tenant, so it was cross-write between them too.
 *
 * On 2026-08-28 that was closed by refusing the seat outright inside
 * `requireOrgLeader`. Right about the write, wrong about the read: the seat
 * exists precisely so a pool editor can OPEN Ripple's shared library, and
 * /editor/resources is nothing but that library. It showed a red "Forbidden"
 * with a "Try again" that could never work.
 *
 * So the seat is admitted with `teamRole === PLATFORM_STAFF_TEAM_ROLE`, and the
 * refusal moved onto the WRITE VERBS. That is only safe while every one of them
 * actually calls a guard — which is what this file checks, by walking the
 * routes rather than trusting a hand-kept list. A new write handler added under
 * an allowlisted prefix FAILS HERE until it refuses the seat.
 *
 * Sibling of `staff-content-guard-parity.test.ts`, which audits the OTHER half
 * (which route files may pass `allowStaff: true` at all).
 *
 * ponytail: file-granular, and it compares COUNTS rather than parsing each
 * handler body — a file with two write verbs and one guard call still fails,
 * but a file that guards the wrong one of two would pass. Upgrade to a real
 * AST walk if that ever stops being theoretical.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import { isStaffOrgContentApi } from "@/lib/org/staff-content-access";

const API_ROOT = path.join(process.cwd(), "app/api");

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

/** `app/api/org/resources/[id]/route.ts` → `/api/org/resources/[id]` */
function apiPath(file: string): string {
  return `/${path
    .relative(process.cwd(), path.dirname(file))
    .replace(/^app\//, "")}`;
}

/**
 * How many WRITE verbs this route file exports. Covers both spellings the repo
 * uses: a bare `export async function POST` and the `export const POST =
 * routeHandler(...)` wrapper.
 */
function writeVerbCount(src: string): number {
  return (
    src.match(
      /^export (?:async function|const) (?:POST|PATCH|PUT|DELETE)\b/gm,
    )?.length ?? 0
  );
}

/**
 * How many times this file refuses a confined seat. Either guard counts:
 * `refuseStaffWrite` / `refuseStaffResourceWrite` refuse BOTH confined seats,
 * `refusePlatformStaffWrite` refuses only the platform one (leaving a real
 * employing org's staff the "read AND add" the owner granted on 2026-08-19).
 */
function guardCallCount(src: string): number {
  return (
    src.match(
      /\b(?:refuseStaffWrite|refuseStaffResourceWrite|refusePlatformStaffWrite)\(/g,
    )?.length ?? 0
  );
}

/**
 * The routes in scope: under an allowlisted prefix AND resolving their caller
 * through `requireOrgLeader`, which is the ONE seam that can hand out the
 * platform seat. Deliberately EXCLUDES the learner writes that live in the
 * same tree — `lessons/[id]/finish` and `lessons/[id]/progress` gate on
 * `requireCommunityMember` and write the caller's OWN `LessonProgress`, never
 * org content, so no confined-seat refusal belongs on them.
 */
const guarded = routeFiles(API_ROOT)
  .filter((file) => isStaffOrgContentApi(apiPath(file)))
  .filter((file) => readFileSync(file, "utf8").includes("requireOrgLeader("))
  .map((file) => ({
    label: path.relative(process.cwd(), file),
    src: readFileSync(file, "utf8"),
  }));

describe("every staff-content write verb refuses the platform pool seat", () => {
  it("finds the staff-content routes at all", () => {
    expect(guarded.length).toBeGreaterThanOrEqual(8);
    expect(
      guarded.filter(({ src }) => writeVerbCount(src) > 0).length,
    ).toBeGreaterThanOrEqual(8);
  });

  it.each(guarded.map(({ label, src }) => [label, src]))("%s", (_l, src) => {
    const writes = writeVerbCount(src);
    if (writes === 0) return; // a read-only route (nav-visibility, play, …)
    // `guardCallCount` counts the CALL and, where the guard is imported, its
    // import too — so require at least one per write verb.
    expect(guardCallCount(src)).toBeGreaterThanOrEqual(writes);
  });

  it("the course tree — the surface the escalation actually reached — is covered", () => {
    const courses = guarded.filter(({ label }) =>
      label.includes("community/courses"),
    );
    expect(courses.length).toBeGreaterThanOrEqual(10);
    for (const { label, src } of courses) {
      if (writeVerbCount(src) === 0) continue;
      expect(
        guardCallCount(src),
        `${label} exports a write verb but refuses no confined seat`,
      ).toBeGreaterThan(0);
    }
  });
});
