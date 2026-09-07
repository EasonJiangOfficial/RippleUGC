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
 *   3. EXACTLY ONE MOUNT, in the full app shell. A second is a duplicated row.
 *
 * ⛳ RULE 3 CHANGED 2026-09-06 (owner: the launch row is for CREATORS USING THE
 * PRODUCT, and nowhere else). It used to demand TWO mounts, the second on the
 * shell-less branch — onboarding, /pricing, /admin. That was wrong on its own
 * terms: "Ripple V2 is now live, message us in your private Discord channel"
 * is addressed to an existing creator, and none of those three surfaces has
 * one. Onboarding is someone who has never seen V1; /admin is staff. Worse, the
 * banner fetches `/api/user/profile` to resolve that channel, so the extra
 * mount was a request on every shell-less page to render a row nobody there
 * should see.
 *
 * The tests below now pin ONE mount. Rules 1, 2 and 4 are unchanged and are
 * satisfied more strongly by one mount than by two.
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

  it("mounts it exactly once, in the app shell", () => {
    expect(
      source.match(/<V2LaunchBanner \/>/g),
      "A second mount is a duplicated row. If a new surface genuinely needs " +
        "the announcement, give it the same showAnnouncements gate and update " +
        "this count deliberately — do not let it drift.",
    ).toHaveLength(1);
  });

  it("does NOT mount on the shell-less branch (onboarding, /pricing, /admin)", () => {
    // The shell-less `return` runs before the app shell's. Everything before it
    // must be free of the banner, which is the cheap way to say "not there"
    // without asserting on the shape of a JSX tree.
    const shellLess = source.slice(0, source.indexOf("if (isShellLessPage) {"));
    const shellLessBody = source.slice(
      source.indexOf("if (isShellLessPage) {"),
      source.indexOf("<V2LaunchBanner />"),
    );
    expect(shellLess).not.toContain("<V2LaunchBanner />");
    expect(
      shellLessBody,
      "The banner is mounted inside the shell-less branch again. Owner ruling " +
        "2026-09-06: the launch row is for creators using the product. " +
        "Onboarding, /pricing and /admin are not that, and the banner's own " +
        "message (your private Discord channel) does not apply there.",
    ).not.toMatch(/return \(\s*<ToastProvider>[\s\S]*<V2LaunchBanner \/>/);
  });

  it("never mounts it on a session check alone", () => {
    expect(source).not.toMatch(
      /status === "authenticated" && \(?\s*<V2LaunchBanner \/>/,
    );
  });

  it("gates the mount on showAnnouncements, so it never renders under act-as", () => {
    // The mount must sit behind the predicate, and the predicate must be the
    // act-as/view-as one rather than a boolean that happens to share its name.
    // Asserted term-by-term rather than as one exact string: the predicate has
    // legitimately grown once already (isCommunityMemberView, 2026-09-06) and a
    // whole-line match turns every honest addition into a false red, which is
    // how a guard gets deleted instead of updated.
    const predicate = source.slice(
      source.indexOf("const showAnnouncements ="),
      source.indexOf(";", source.indexOf("const showAnnouncements =")),
    );
    expect(predicate.length).toBeGreaterThan(0);
    for (const term of [
      "!impersonating",
      "!adminActingAs",
      // A community member looking at a brand's space is not using the creator
      // product, and V2LaunchBanner's /api/user/profile fetch is asserted absent
      // there by AppLayout.onboarding-gate.test.tsx.
      "!isCommunityMemberView",
    ]) {
      expect(predicate, `showAnnouncements no longer excludes ${term}`).toContain(
        term,
      );
    }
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
