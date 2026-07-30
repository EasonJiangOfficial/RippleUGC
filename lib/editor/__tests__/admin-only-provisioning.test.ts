/**
 * STATIC GUARD — "Editors should only be added in admin" (owner spec Q15).
 *
 * ═══ WHY A STATIC TEST AND NOT A BEHAVIOURAL ONE ═══════════════════════════
 * The behavioural test in marketplace-requests.test.ts proves that
 * `provisionMarketplaceEditor` refuses a non-admin actor. That is necessary but
 * NOT sufficient: it says nothing about a future route, script, or worker job
 * that simply DOESN'T CALL the provisioning helper and writes `editorProfile`
 * directly. Q15's rule is about the whole codebase, so the assertion has to be
 * about the whole codebase.
 *
 * This test therefore scans the source tree and fails if ANY file outside
 * `lib/editor/provisioning.ts` performs a WRITE against `editorProfile`, or grants
 * an EDITOR/HEAD_EDITOR team seat outside the already-audited team-provisioning
 * module. It is deliberately a crude, greppable rule: a clever guard here would
 * be a guard someone could out-clever.
 *
 * If this test fails, the fix is to route the write through
 * lib/editor/provisioning.ts — NOT to add the new file to the allowlist.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative, sep } from "path";

const REPO_ROOT = join(__dirname, "..", "..", "..");

/** The ONLY module permitted to write EditorProfile. */
const PROVISIONING_MODULE = join("lib", "editor", "provisioning.ts");

/** Trees that ship product behaviour. */
const SCANNED_ROOTS = ["app", "lib", "worker", "components", "scripts"];

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".next",
  ".git",
  "__tests__",
  "__mocks__",
  "playwright-report",
  "test-results",
  ".codegraph",
]);

const CODE_EXT = /\.(ts|tsx|mjs|cjs|js)$/;

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIR_NAMES.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, out);
    else if (CODE_EXT.test(name) && !name.includes(".test.")) out.push(full);
  }
  return out;
}

function sourceFiles(): string[] {
  const out: string[] = [];
  for (const root of SCANNED_ROOTS) walk(join(REPO_ROOT, root), out);
  return out;
}

/**
 * A WRITE against the editorProfile delegate. Matches `.editorProfile.create(`,
 * `.upsert(`, `.update(`, `.updateMany(`, `.delete(`, `.deleteMany(`,
 * `.createMany(` on either `prisma` or a `tx`.
 */
const EDITOR_PROFILE_WRITE =
  /\beditorProfile\s*\.\s*(create|createMany|upsert|update|updateMany|delete|deleteMany)\s*\(/;

describe("Q15 — editor status is granted ONLY in admin", () => {
  const files = sourceFiles();

  it("scans a non-trivial number of files (the scan itself is not vacuous)", () => {
    // A silently-empty scan would make every assertion below pass for free.
    expect(files.length).toBeGreaterThan(200);
    // And it must actually contain the module we expect to be the sole writer.
    const provisioning = files.find((f) =>
      relative(REPO_ROOT, f).split(sep).join(sep) === PROVISIONING_MODULE,
    );
    expect(provisioning).toBeDefined();
    expect(EDITOR_PROFILE_WRITE.test(readFileSync(provisioning!, "utf8"))).toBe(true);
  });

  it("NO file outside lib/editor/provisioning.ts writes EditorProfile", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file);
      if (rel === PROVISIONING_MODULE) continue;
      const src = readFileSync(file, "utf8");
      if (EDITOR_PROFILE_WRITE.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("every admin route that provisions an editor goes through the helper", () => {
    // Any route under app/api/admin that mentions editorProfile at all must
    // import the provisioning module rather than reaching for Prisma directly.
    const adminRoutes = files.filter((f) =>
      relative(REPO_ROOT, f).startsWith(join("app", "api", "admin")),
    );
    const offenders: string[] = [];
    for (const file of adminRoutes) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("editorProfile") && !src.includes("MarketplaceEditor")) continue;
      if (!src.includes("@/lib/editor/provisioning")) {
        offenders.push(relative(REPO_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * ⚠️ A PRE-EXISTING SELF-SERVE PATH TO AN EDITOR *TEAM SEAT* EXISTS, AND IT IS
   * NOT A MARKETPLACE BYPASS — this test pins that distinction.
   *
   * `app/api/team-invite/[token]/accept/route.ts` lets ANYONE holding a shared
   * org staff-invite link create their own `BrandTeamMember` with the invite's
   * role, which may be `EDITOR`/`HEAD_EDITOR`, and redirects them to `/editor`.
   * That predates this unit and is how brand orgs onboard their own editors.
   *
   * Q15 ("editors should only be added in admin") is satisfied ANYWAY, because
   * marketplace participation is gated on an ACTIVE `EditorProfile` — which only
   * admin can create — and NOT on holding a team seat. This test asserts the
   * separation that makes that true: no self-serve seat-granting surface may also
   * write `EditorProfile`. If one ever does, a shared invite link becomes a
   * self-serve grant of marketplace editor status.
   *
   * (The behavioural half — "a seat-holder with no profile can claim nothing" —
   * is asserted in marketplace-requests.test.ts.)
   */
  it("no self-serve seat-granting surface also grants MARKETPLACE status", () => {
    const SEAT_WRITE = /\bbrandTeamMember\s*\.\s*(create|createMany|upsert)\s*\(/;

    const selfServeSeatWriters: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file);
      if (rel === PROVISIONING_MODULE) continue;
      const src = readFileSync(file, "utf8");
      if (!SEAT_WRITE.test(src)) continue;
      if (!/EDITOR/.test(src)) continue;
      selfServeSeatWriters.push(rel);
    }

    // The scan must actually find the known seat-granting surfaces, or the
    // assertion below passes for free.
    expect(selfServeSeatWriters.length).toBeGreaterThan(0);

    // THE INVARIANT: none of them may write EditorProfile.
    const bypasses = selfServeSeatWriters.filter((rel) =>
      EDITOR_PROFILE_WRITE.test(readFileSync(join(REPO_ROOT, rel), "utf8")),
    );
    expect(bypasses).toEqual([]);
  });
});
