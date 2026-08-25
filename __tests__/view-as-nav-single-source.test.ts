/**
 * The read-only "View as" nav must be derived in exactly ONE place.
 *
 * WHY THIS GUARD EXISTS. There are two surfaces a leader reaches while
 * previewing a member: the `/community/view/[creatorId]` landing, and every
 * ordinary creator page (`/dashboard`, `/finances`, …) they navigate to
 * afterwards. The owner reported the stripped four-item sidebar on BOTH, at
 * different times, which raised the obvious worry that they were two copies of
 * the same defect and a fix to one would leave the other broken.
 *
 * They are not two copies: `AppLayout` — and therefore `Sidebar` — is mounted
 * once, at the ROOT `app/layout.tsx`, so every route in the app inherits the
 * same nav derivation. That is what makes a single fix in
 * `components/layout/Sidebar.tsx` cover both surfaces.
 *
 * This test pins that property rather than the fix, because the failure mode is
 * a future route group growing its OWN shell: the moment a second file mounts
 * `<Sidebar`, "fix it in one place" silently stops being true and the next
 * person re-lives this ticket. If that is ever a deliberate choice, update the
 * allow-list below and say why — do not delete the guard.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

/**
 * Files allowed to mount <Sidebar> directly. Only the root layout is real app
 * chrome; the rest are dev-only visual harnesses and tests, which mount it
 * deliberately in isolation to photograph or assert it.
 */
const ALLOWED = [
  "components/layout/AppLayout.tsx", // the one real mount
];

function isHarnessOrTest(file: string): boolean {
  return (
    file.includes("__tests__/") ||
    file.includes("/e2e/") ||
    file.startsWith("e2e/") ||
    file.includes("app/review/harness/") ||
    file.endsWith(".test.ts") ||
    file.endsWith(".test.tsx")
  );
}

describe("View-as nav has a single source", () => {
  it("mounts <Sidebar> in exactly one non-harness file", () => {
    const out = execFileSync(
      "git",
      ["grep", "-lE", "<Sidebar(>|[[:space:]])", "--", "app", "components", "e2e"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    const mounts = out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .filter((f) => !isHarnessOrTest(f))
      // Settings cards render a PREVIEW of sidebar items, not the nav shell.
      .filter((f) => !f.startsWith("components/settings/"))
      .filter((f) => f !== "components/layout/Sidebar.tsx");

    expect(mounts.sort()).toEqual(ALLOWED);
  });

  it("the root layout is what mounts AppLayout, so every route inherits that nav", () => {
    const root = readFileSync("app/layout.tsx", "utf8");
    expect(root).toContain("<AppLayout");

    // No route-group layout may mount its own AppLayout — that would be a
    // second shell with a second nav derivation.
    const out = execFileSync(
      "git",
      ["grep", "-l", "<AppLayout", "--", "app", "components"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    const shells = out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .filter((f) => !isHarnessOrTest(f));

    expect(shells).toEqual(["app/layout.tsx"]);
  });
});
