/**
 * tenancy-and-security-03 — `page:stats` still reads user e-mails, plans,
 * `adminRole` and org affiliations through `posts.topUsers`, and the whole
 * brand roster through `brands.brandList`.
 *
 * app/api/admin/route.ts:126-136 is explicit about the rule it is enforcing:
 * "`posts.allUsers` (every user's id/email/plan/adminRole) is gated on
 * page:manage … so neither grant leaks the other's data", and ":118-131 …
 * hiding the Manage tab hid a button, while the Stats tab handed over the same
 * rows as JSON. It was also the enumeration step for picking a full admin to
 * delete."
 *
 * `allUsers` IS gated (:490). `topUsers` (:489) is NOT, and it is built by the
 * SAME `mapUserRow`. `brands.brandList` (:523) — named in the same docblock as
 * the Manage tab's other dataset — is not gated either.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none), GET /api/admin:
 *   qa-ts-scoped-manage → posts.allUsers 57 rows, revenue.mrr 0
 *   qa-ts-scoped-stats  → posts.allUsers  0 rows, revenue.mrr 69
 *   BOTH                → posts.topUsers 10 rows, e.g.
 *     {"id":"qa-user-creator-publishing","email":"creator-publishing@qa.ripple.local",
 *      "name":"QA Creator (publishing)","plan":"MAX","adminRole":"USER",
 *      "brands":["QA Brand Co"],"staff":[]}
 *     and brands.brandList 5 rows carrying every org's e-mail.
 *
 * A route test would have to mock ~30 parallel Prisma queries, so this is a
 * SOURCE guard in the style of __tests__/admin-capabilities/route-guard-map.test.ts:
 * the two leaking projections must become grant-conditional the way `allUsers`
 * already is. RED at v2/qa HEAD.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC = readFileSync(
  path.join(process.cwd(), "app/api/admin/route.ts"),
  "utf8",
);

/** Strip comments so a docblock mentioning a name cannot satisfy an assertion. */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The value expression of `key:` up to the next top-level projection. */
function projectionLine(key: string): string {
  const start = CODE.search(new RegExp(`^\\s*${key}:`, "m"));
  if (start === -1) return "";
  const rest = CODE.slice(start + key.length + 1);
  // Stop at the next `\n      <ident>:` at the same or shallower indent.
  const end = rest.search(/\n\s{0,8}[A-Za-z_$][\w$]*\s*:/);
  return rest.slice(0, end === -1 ? 200 : end);
}

describe("tenancy-and-security-03: page:stats must not read Manage-tab user rows", () => {
  it("CONTROL: allUsers is gated on canSeeAllUsers", () => {
    expect(projectionLine("allUsers")).toContain("canSeeAllUsers");
  });

  it("topUsers is gated the same way as allUsers", () => {
    // topUsers uses the identical mapUserRow projection (id, email, name, plan,
    // adminRole, trial state, brand/community/staff affiliations).
    expect(projectionLine("topUsers")).toMatch(/canSee(AllUsers|Manage)/);
  });

  it("brands.brandList is gated on the Manage grant", () => {
    expect(projectionLine("brandList")).toMatch(/canSee(AllUsers|Manage)/);
  });
});
