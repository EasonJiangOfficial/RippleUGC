/**
 * ONE sign-in helper for the whole E2E suite — enforced, not just documented.
 *
 * WHY: there were FOUR hand-rolled copies of the login form (e2e/helpers.ts,
 * e2e/helpers/auth.ts, e2e/admin.spec.ts, e2e/admin-panel.spec.ts, plus four
 * inline copies in e2e/brand/login.spec.ts). The v2 redesign rewrote the
 * placeholders and the submit-button label, so each copy broke — one at a
 * time, invisibly. A broken login does not report itself as a broken login: it
 * reads as a navigation timeout inside whatever spec ran next, which is how
 * 72 specs failed for one root cause and stayed misdiagnosed.
 *
 * THE RULE: navigating to a sign-in page IS rolling your own login. Only
 * `e2e/helpers.ts#login` may do it. Everything else calls that helper — brand
 * and admin sign-ins included, via its `at` / `clearCookies` / `expectURL`
 * options.
 *
 * This is a source guard, so it fails in the ~65-second unit suite rather than
 * in a 16-minute Playwright run.
 */

import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

const E2E_DIR = path.join(process.cwd(), "e2e");

/** The one module allowed to navigate to a sign-in page. */
const LOGIN_OWNER = path.join(E2E_DIR, "helpers.ts");

/** `page.goto("/login")`, `.goto('/login/brand')`, template literals included. */
const GOTO_LOGIN = /\.goto\(\s*[`'"]\/login/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("E2E suite has exactly one login helper", () => {
  const files = walk(E2E_DIR)
    // e2e/visual/** are screenshot TOOLS, not specs — they drive the app by
    // hand on purpose and are not part of the suite's pass/fail signal.
    .filter((f) => !f.startsWith(path.join(E2E_DIR, "visual") + path.sep))
    .filter((f) => f !== LOGIN_OWNER);

  it("finds the spec files it is supposed to be guarding", () => {
    // A guard that silently scans nothing passes forever. Anchor it.
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain(path.join(E2E_DIR, "brand", "login.spec.ts"));
  });

  it("no spec navigates to a sign-in page itself", () => {
    const offenders = files.filter((f) => GOTO_LOGIN.test(fs.readFileSync(f, "utf8")));

    expect(
      offenders.map((f) => path.relative(process.cwd(), f)),
      "These files navigate to a sign-in page instead of calling " +
        "`login()` from e2e/helpers.ts. That is a second copy of the login " +
        "form, and the last four copies all rotted silently when the page " +
        "was redesigned. Use `login(page, email, password, landOn, opts)` — " +
        "`opts.at` picks the sign-in page, `opts.clearCookies` starts signed " +
        "out, `opts.expectURL` waits for a set of landing pages.",
    ).toEqual([]);
  });

  it("the one helper still selects on what elements ARE, not what they SAY", () => {
    const source = fs.readFileSync(LOGIN_OWNER, "utf8");
    const start = source.indexOf("export async function login(");
    expect(start, "e2e/helpers.ts no longer exports `login`").toBeGreaterThan(-1);
    // Stop at the next export — `register()` follows, and it legitimately
    // keys on the registration page's placeholders.
    const rest = source.slice(start + 1);
    const end = rest.indexOf("\nexport ");
    const body = end === -1 ? rest : rest.slice(0, end);

    expect(body).toContain('input[type="email"]');
    expect(body).toContain('input[type="password"]');
    expect(body).toContain('button[type="submit"]:visible');
    // Placeholders and button labels are copy, and copy is what rotted twice.
    expect(body).not.toMatch(/getByPlaceholder|getByRole\(\s*['"]button/);
  });
});
