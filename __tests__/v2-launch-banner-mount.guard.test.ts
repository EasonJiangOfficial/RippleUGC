/**
 * WHERE THE V2 LAUNCH ANNOUNCEMENT IS MOUNTED, AND WHERE IT MUST NOT BE.
 *
 * A source contract, for the same reason the sibling
 * `reconnect-banner-in-app-only.guard.test.ts` is one: the failure mode is
 * somebody deleting a guard while refactoring the shell, which a rendered
 * snapshot of one route would never catch.
 *
 * Three rules, each one a defect that has already shipped once on this stack:
 *
 *   1. IN-APP ONLY. Owner, twice: "announcments should only be visible in the
 *      app not the landing page". `status === "authenticated"` is NOT enough,
 *      because a signed-in owner browsing the marketing site is authenticated
 *      and the notice then paints over the landing page's own fixed header. The
 *      honest predicate is the ROUTE.
 *   2. NEVER WHILE ACTING AS SOMEBODY ELSE. Dismissal is permanent and
 *      server-side, so under admin act-as an admin tidying the row away spends
 *      the acted-as creator's one and only viewing of it.
 *   3. EXACTLY TWO MOUNTS: the shell-less branch (onboarding, /pricing, /admin)
 *      and the full app shell. A third is a duplicated row.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(process.cwd(), "components/layout/AppLayout.tsx"),
  "utf8",
);

describe("V2LaunchBanner is mounted by the app shell", () => {
  it("is imported and mounted by AppLayout, not by a public/marketing layout", () => {
    expect(source).toContain(
      'import { V2LaunchBanner } from "@/components/V2LaunchBanner";',
    );
    expect(source).toContain("<V2LaunchBanner />");
  });

  it("mounts it exactly twice: the shell-less branch and the app shell", () => {
    expect(source.match(/<V2LaunchBanner \/>/g)).toHaveLength(2);
  });

  it("route-gates the shell-less mount on !isPublicPage, not just on the session", () => {
    expect(source).toMatch(
      /status === "authenticated" && !isPublicPage && showAnnouncements && \(\s*<V2LaunchBanner \/>/,
    );
  });

  it("never mounts it on a session check alone", () => {
    expect(source).not.toMatch(
      /status === "authenticated" && \(?\s*<V2LaunchBanner \/>/,
    );
  });

  it("gates BOTH mounts on showAnnouncements, so it never renders under act-as", () => {
    // Every mount must sit behind the predicate, and the predicate must be the
    // act-as/view-as one rather than a boolean that happens to share its name.
    expect(source).toContain(
      "const showAnnouncements = !impersonating && !adminActingAs;",
    );
    expect(source).toContain("{showAnnouncements && <V2LaunchBanner />}");
    for (const mount of source.split("<V2LaunchBanner />").slice(0, -1)) {
      expect(mount.slice(-400)).toContain("showAnnouncements");
    }
  });

  it("renders LAST in the stack, below every service and account notice", () => {
    // The row a creator can dismiss for good goes underneath the rows that
    // report something actually wrong with their account.
    const banner = source.lastIndexOf("<V2LaunchBanner />");
    for (const above of [
      "<PostingPausedBanner paused={postingPaused} />",
      "<PlatformDegradedBanner degraded={platformDegraded} />",
      "<ReconnectAccountsBanner />",
      "<CommunityFundingBanner />",
      "<TikTokBusinessReconnectBanner />",
    ]) {
      expect(source.lastIndexOf(above), above).toBeLessThan(banner);
    }
  });
});
