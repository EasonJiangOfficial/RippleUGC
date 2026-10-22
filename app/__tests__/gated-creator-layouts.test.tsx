import React from "react";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";
import { requireEditingAccess } from "@/app/editing/require-editing-access";

/** Records the ORDER the /editing gates run in. See that case below. */
const gateOrder = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/creator/require-onboarding-nav", () => ({
  redirectIfCreatorNavLocked: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/editor/require-lite-editing", () => ({
  redirectIfLiteEditingLocked: vi.fn(async () => {
    gateOrder.push("lite-lock");
  }),
}));

// The RELATIONSHIP half of /editing's access rule (assigned editor, or a job
// in flight). Its own behaviour is covered by
// app/editing/__tests__/require-editing-access.test.ts; stubbed here so this
// file can assert the PAGE runs both gates, and in which order, without
// standing up a session and a database.
vi.mock("@/app/editing/require-editing-access", () => ({
  requireEditingAccess: vi.fn(async () => {
    gateOrder.push("editing-access");
  }),
}));

// ⛳ ADDED 2026-09-04 with the "Check out the editing page" onboarding step
// (owner: *"I need to add, chekc out editing page to it for pro and max
// plan"*). The page now stamps `User.editingVisitedAt` on the way past its two
// gates, so it reads the session — and `getServerSession` throws outside a
// request scope, which is what this file runs a page in. Stubbed, and the stamp
// records itself in `gateOrder` so the ORDER it happens in is asserted rather
// than assumed: it MUST come last, because either gate can redirect and a
// redirect must not leave a creator credited with a page they were bounced off.
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "creator-1" } })),
}));

vi.mock("@/lib/auth", () => ({ authOptions: {} }));

vi.mock("@/lib/creator/editing-visit", () => ({
  markEditingVisited: vi.fn(async () => {
    gateOrder.push("visit-stamp");
  }),
}));

vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/feature-flags", () => ({
  SAPIENT_FEEDBACK_ENABLED: true,
}));

vi.mock("@/components/sapient/VideoFeedback", () => ({
  VideoFeedback: () => null,
}));

describe("gated creator layouts call redirectIfCreatorNavLocked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("/tools layout", async () => {
    const { default: Layout } = await import("@/app/tools/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/tools");
  });

  it("/finances layout", async () => {
    const { default: Layout } = await import("@/app/finances/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/finances");
  });

  // /accounts had a gated layout until the Auto Poster redesign deleted the
  // ROUTE (D5). The case is INVERTED rather than dropped, because "the gate
  // vanished" and "the surface vanished" look identical from a missing test.
  //
  // The gate did not vanish: it moved to the modal that replaced the page —
  // components/posts/AccountsModal.tsx checks the SAME NAV_RULES entry via
  // `isNavUnlocked(ACCOUNTS_SURFACE_PATH, …)`. That is an honest equivalent
  // because the layout gate was onboarding SEQUENCING, not authorization:
  // app/api/accounts/route.ts's `requireSession()` is the real boundary and it
  // is untouched. See lib/creator/__tests__/onboarding-roadmap-shared.test.ts
  // for the rule itself.
  it("/accounts has no layout to gate — the route is gone", () => {
    // Asserted off DISK rather than via a dynamic import: `@/app/accounts/*`
    // no longer resolves, so an import expression is a COMPILE error here, not
    // a runtime rejection the test could catch.
    const accountsDir = path.join(__dirname, "..", "accounts");
    expect(existsSync(path.join(accountsDir, "layout.tsx"))).toBe(false);
    expect(existsSync(path.join(accountsDir, "page.tsx"))).toBe(false);
  });

  it("/inspiration layout", async () => {
    const { default: Layout } = await import("@/app/inspiration/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/inspiration");
  });

  it("/dashboard/portfolio layout", async () => {
    const { default: Layout } = await import("@/app/dashboard/portfolio/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/dashboard/portfolio");
  });

  it("/referrals layout", async () => {
    const { default: Layout } = await import("@/app/(dashboard)/referrals/layout");
    await Layout({ children: <div>child</div> });
    expect(redirectIfCreatorNavLocked).toHaveBeenCalledWith("/referrals");
  });

  /**
   * DELETED WITH ITS SUBJECT, 2026-08-27. There used to be an
   * "/auto-edit layout blocks Lite via redirectIfLiteEditingLocked" case here.
   * `app/auto-edit/layout.tsx` no longer exists: owner ruled *"the editing page
   * on v2 should be fully replaced by the one on production"*, so V2's
   * auto-editing view is gone and `/auto-edit` is a bare redirect to
   * `/editing`. The Lite plan gate it enforced is NOT lost - it is the first of
   * the two gates asserted by the `/editing` case immediately below, which is
   * where the guard now runs for every door into editing.
   */

  /**
   * ⚠️ SUPERSEDED DESTINATION, SAME GATE (v2/catchup merge repair). This used
   * to assert the page THREW a redirect at `/posts/create`, because /editing
   * had been reduced to a redirect stub. Production reversed that on
   * 2026-08-19 (#1367) and /editing renders a real board again — so the page
   * returns rather than throws, and the planner is now only where its guard
   * sends a creator who has no editing (asserted in
   * lib/editor/__tests__/creator-request-link.test.ts).
   *
   * What this case is FOR is untouched, and is the thing the merge actually
   * broke: the PLAN gate must run on this surface, and it must run FIRST —
   * "your plan does not include this" is a different and more useful answer
   * than being bounced to the planner for having no editor.
   */
  // ⬅️ SPEC CHANGE 2026-10-21 (owner: editing is "only availbe on max and pro
  // plan unless assigned an editor"). The plan-only Lite lock that ran first
  // refused a LITE / FREE creator who HAS an assigned editor, so the page now
  // runs ONE gate, `requireEditingAccess`, which admits an assigned editor on
  // any plan, PRO / MAX / ADMIN, or a job in flight. Still before the stamp.
  it("/editing page runs its ONE access gate, then the visit stamp", async () => {
    gateOrder.length = 0;
    const { default: Page } = await import("@/app/editing/page");
    await Page();

    expect(redirectIfLiteEditingLocked).not.toHaveBeenCalled();
    expect(requireEditingAccess).toHaveBeenCalledTimes(1);
    expect(gateOrder).toEqual(["editing-access", "visit-stamp"]);
  });

  it("/video-feedback page is DISABLED (UI cleanup batch 2): it redirects to /posts/create and no longer runs the nav-lock gate", async () => {
    const { default: Page } = await import("@/app/video-feedback/page");
    // next/navigation redirect() throws a NEXT_REDIRECT error whose digest
    // carries the target URL — that IS the redirect happening.
    let caught: unknown;
    try {
      await Page();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(String((caught as { digest?: string })?.digest)).toContain(
      "/posts/create",
    );
    expect(redirectIfCreatorNavLocked).not.toHaveBeenCalled();
  });
});
