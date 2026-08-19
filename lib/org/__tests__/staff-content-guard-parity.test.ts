/**
 * The edge gate and the server guard must name ONE org-content surface.
 *
 * PR #1358 made the staff fallback inside `requireOrgLeader` UNCONDITIONAL, so
 * it widened EVERY route that calls the guard — roadmap and
 * editor-productivity included — while `STAFF_ORG_CONTENT_API_PREFIXES` only
 * opened two prefixes at the edge. Those extra routes stayed closed by the
 * middleware alone: one layer of defense where the module docstring promised
 * two, and a trap for whoever next added a prefix to the edge allowlist
 * believing the server guard restricted staff independently.
 *
 * This walks `app/api` and derives the expectation from the constant itself,
 * so there is no second hand-maintained list to drift:
 *   a route under an allowlisted prefix  → `requireOrgLeader({ allowStaff: true })`
 *   any other route                      → `requireOrgLeader()` (staff denied)
 *
 * Adding a prefix to `STAFF_ORG_CONTENT_API_PREFIXES` therefore FAILS here
 * until the routes it covers are deliberately opted in at the server too.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import {
  STAFF_ORG_CONTENT_API_PREFIXES,
  isStaffOrgContentApi,
} from "@/lib/org/staff-content-access";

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

const callers = routeFiles(API_ROOT)
  .map((file) => ({ file, src: readFileSync(file, "utf8") }))
  .filter(({ src }) => src.includes("await requireOrgLeader("));

describe("requireOrgLeader staff opt-in matches the edge allowlist", () => {
  it("finds the requireOrgLeader routes at all", () => {
    expect(callers.length).toBeGreaterThanOrEqual(20);
  });

  it.each(
    callers.map(({ file, src }) => [path.relative(process.cwd(), file), src]),
  )("%s", (label, src) => {
    const onAllowlist = isStaffOrgContentApi(
      apiPath(path.join(process.cwd(), label)),
    );
    const bare = src.match(/await requireOrgLeader\(\)/g)?.length ?? 0;
    const opted =
      src.match(/await requireOrgLeader\(\{ allowStaff: true \}\)/g)?.length ??
      0;
    const total = src.match(/await requireOrgLeader\(/g)?.length ?? 0;

    // No third spelling — every call site is one of the two audited forms.
    expect(bare + opted).toBe(total);

    if (onAllowlist) {
      expect(bare).toBe(0);
      expect(opted).toBe(total);
    } else {
      expect(opted).toBe(0);
      expect(bare).toBe(total);
    }
  });

  it("both allowlisted prefixes actually have routes behind them", () => {
    for (const prefix of STAFF_ORG_CONTENT_API_PREFIXES) {
      expect(
        callers.some(({ file }) => apiPath(file).startsWith(prefix)),
      ).toBe(true);
    }
  });

  it("the routes the edge does NOT allow are staff-denied at the guard", () => {
    const denied = callers
      .map(({ file }) => apiPath(file))
      .filter((p) => !isStaffOrgContentApi(p));
    // Regression anchors for the two surfaces #1358 silently widened.
    expect(denied).toContain("/api/community/roadmap");
    expect(denied).toContain("/api/community/editor-productivity");
  });
});
