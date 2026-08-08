// @vitest-environment jsdom
/**
 * The brand onboarding TOUR must teach the screen the product actually has.
 *
 * `app/onboarding/brand/page.tsx` renders a static demo of the "Invite
 * creators" surface behind `data-tutorial="invite-creators-card"`. It was built
 * as a 1:1 mirror of components/brand/InviteCreatorsCard — collapsed behind an
 * accordion, email invite behind a modal, no sent-invites list. That component
 * is deleted; /brand/creators (and /community/creators) now render the shared
 * components/org/OrgInviteCreatorsCard, which is always open, has an INLINE
 * email form, and lists sent invites with their status. A tour that walks a new
 * brand through a retired screen is worse than no tour.
 *
 * The anchors below are DERIVED: every one is first asserted to exist in the
 * REAL component's source, then required in the tour. So changing the real
 * card's copy fails here and forces the tour to be brought along, instead of
 * letting the demo drift silently for a second time.
 *
 * This is a copy/shape guard only — re-shooting any screenshot art is still a
 * separate job, and nothing here can verify how the tour LOOKS.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { inviteStatusBadge } from "@/components/org/OrgInviteCreatorsCard";

const REPO_ROOT = path.join(__dirname, "..", "..", "..", "..");

/** Collapse whitespace so JSX line-wrapping never hides a matching string. */
function flatSource(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\s+/g, " ");
}

const REAL_CARD = "components/org/OrgInviteCreatorsCard.tsx";
const TOUR = "app/onboarding/brand/page.tsx";

/**
 * Copy that exists on the real surface and must therefore exist in the demo.
 * Deliberately excludes anything interpolated (the org noun), which cannot be
 * compared as a literal.
 */
const SHARED_COPY = [
  "Invite creators",
  "Invite Code",
  "Invite Link",
  "Or invite by email",
  "Send invite",
  "creator@example.com",
  "Invites expire in 7 days.",
] as const;

describe("Brand onboarding tour · the invite demo mirrors the shipped surface", () => {
  it.each(SHARED_COPY)("the real card still says %j", (copy) => {
    // Anchor integrity: an anchor that has fallen out of the real component
    // would make the tour assertion below meaningless.
    expect(flatSource(REAL_CARD)).toContain(copy);
  });

  it.each(SHARED_COPY)("the tour demo also says %j", (copy) => {
    expect(flatSource(TOUR)).toContain(copy);
  });

  it("the demo is ALWAYS OPEN — the retired accordion is gone", () => {
    const tour = flatSource(TOUR);
    expect(tour).not.toContain("inviteExpanded");
    // …and the real card never had one to begin with.
    expect(flatSource(REAL_CARD)).not.toContain("aria-expanded");
  });

  it("the demo shows the sent-invites list the retired brand card lacked", () => {
    const tour = flatSource(TOUR);
    // The section heading the real card renders above the list. DERIVED, not
    // restated: this used to pin the literal
    // `<h2 className="text-base font-semibold text-themed">Invites</h2>`, which
    // the V2.1 restyle invalidated the moment the real card moved to
    // `text-heading-3` — a guard that only ever asserted a frozen class string
    // cannot survive its own subject being restyled, and would have had to be
    // deleted. REPLACED instead: the demo must still HEAD the list "Invites",
    // and its shared header component must carry the SAME title treatment the
    // real card gives that <h2>, whatever that treatment currently is.
    const headingClass = flatSource(REAL_CARD).match(
      /<h2 className="([^"]*)">Invites<\/h2>/,
    )?.[1];
    expect(
      headingClass,
      "the real card still heads its list with <h2>Invites</h2>",
    ).toBeTruthy();
    expect(tour).toContain('title="Invites"');
    expect(tour).toContain(headingClass!);
    // Status labels come from the real badge helper, not from a copy here, so
    // renaming a status in the component fails this.
    const pending = inviteStatusBadge({
      id: "i1",
      email: "maya@example.com",
      status: "PENDING",
      expiresAt: "2099-01-01T00:00:00.000Z",
      acceptedAt: null,
      createdAt: "2026-04-04T00:00:00.000Z",
      expired: false,
    });
    const accepted = inviteStatusBadge({
      id: "i2",
      email: "devon@example.com",
      status: "ACCEPTED",
      expiresAt: "2099-01-01T00:00:00.000Z",
      acceptedAt: "2026-04-02T00:00:00.000Z",
      createdAt: "2026-04-01T00:00:00.000Z",
      expired: false,
    });
    expect(pending.label).toBe("Pending");
    expect(accepted.label).toBe("Accepted");
    for (const badge of [pending, accepted]) {
      expect(tour).toContain(`label: "${badge.label}"`);
      expect(tour).toContain(badge.className);
    }
  });

  it("the tour step still points at the invite surface", () => {
    const tour = flatSource(TOUR);
    expect(tour).toContain(`element: '[data-tutorial="invite-creators-card"]'`);
    expect(tour).toContain(`data-tutorial="invite-creators-card"`);
  });
});
