/**
 * The reconnect notice is IN-APP ONLY. Owner, twice: "this banner should be in
 * the app not on the landing page".
 *
 * Gating on `status === "authenticated"` alone was NOT enough and is the bug
 * that already shipped once for the announcements banner: a SIGNED-IN owner
 * browsing the marketing site is still authenticated, so the notice rendered
 * over the landing page's own fixed header. The honest predicate is the
 * ROUTE. AppLayout mounts this component twice and both must stay in-app:
 *
 *   1. the shell-less branch (onboarding, /pricing, /admin, and the public
 *      routes) — guarded explicitly by `!isPublicPage`;
 *   2. the full authenticated app shell — a branch a public route never
 *      reaches, so it needs no extra guard.
 *
 * A source contract rather than a render test on purpose: the failure mode is
 * someone deleting the guard while refactoring the shell, which a rendered
 * snapshot of one route would not catch.
 *
 * Retiring Outstand widened who sees this notice (every OUTSTAND row now
 * reports stale — lib/accounts/token-expired.ts), which makes the route gate
 * matter more, not less.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(process.cwd(), "components/layout/AppLayout.tsx"),
  "utf8",
);

describe("ReconnectAccountsBanner is mounted in-app only", () => {
  it("is mounted by AppLayout, not by a public/marketing layout", () => {
    expect(source).toContain("<ReconnectAccountsBanner />");
  });

  it("route-gates the shell-less mount on !isPublicPage, not just on the session", () => {
    // The shell-less branch renders it directly after PostingPausedBanner,
    // under the identical guard. Anything that drops `!isPublicPage` here puts
    // the notice back over the landing page header.
    expect(source).toMatch(
      /status === "authenticated" && !isPublicPage && \(\s*<ReconnectAccountsBanner \/>/,
    );
  });

  it("never mounts it on a session check alone", () => {
    expect(source).not.toMatch(
      /status === "authenticated" && \(?\s*<ReconnectAccountsBanner \/>/,
    );
  });

  it("mounts it exactly twice — the shell-less branch and the app shell", () => {
    expect(source.match(/<ReconnectAccountsBanner \/>/g)).toHaveLength(2);
  });
});
