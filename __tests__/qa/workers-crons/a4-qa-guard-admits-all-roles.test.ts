/**
 * workers-crons A4 — the QA guard's WORKER_ROLES rule (scripts/qa/guard/
 * qa-preflight.cjs rule 9) refuses only an UNSET/blank value. A value made of
 * empty tokens (",,,", " , ") passes the guard and `parseWorkerRoles` resolves
 * it to ALL roles (lib/worker/roles.ts) — so a QA lane can boot scrape+enrich
 * (metered RapidAPI / OpenAI crons) through a value the guard accepted.
 *
 * Environment finding (the guard, not product code). Expected: RED until the
 * guard checks the PARSED role set rather than the raw string.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { parseWorkerRoles } from "@/lib/worker/roles";

const guard = createRequire(import.meta.url)("../../../scripts/qa/guard/qa-preflight.cjs");

describe("workers-crons A4: guard vs parseWorkerRoles on empty-token WORKER_ROLES", () => {
  for (const value of [",,,", " , ", ",publish,,"]) {
    it(`WORKER_ROLES=${JSON.stringify(value)}: guard admits it, parser resolves scrape/enrich`, () => {
      const env = { ...process.env, WORKER_ROLES: value };
      const violations: string[] = guard.environmentViolations(env);
      const rolesViolation = violations.filter((v) => /WORKER_ROLES/.test(v));
      const parsed = parseWorkerRoles(value);
      const metered = ["scrape", "enrich"].filter((r) => parsed.has(r as never));
      // The invariant: a value the guard admits must never resolve to a metered role in QA.
      expect({ value, admittedByGuard: rolesViolation.length === 0, meteredRoles: metered }).toEqual({
        value,
        admittedByGuard: rolesViolation.length === 0,
        meteredRoles: rolesViolation.length === 0 ? [] : metered,
      });
    });
  }
  it("WORKER_ROLES='' is refused by the guard (control)", () => {
    const violations: string[] = guard.environmentViolations({ ...process.env, WORKER_ROLES: "" });
    expect(violations.some((v) => /WORKER_ROLES/.test(v))).toBe(true);
  });
});
