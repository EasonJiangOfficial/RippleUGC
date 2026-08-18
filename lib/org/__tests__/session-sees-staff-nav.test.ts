/**
 * `sessionSeesStaffNav` — who may see Team / Editors / VAs.
 *
 * THE BUG: it asked "what is your primary role" instead of "do you hold an org
 * staff seat". A community OWNER whose primary role is CREATOR (they created
 * the community from a creator account, so they are neither role BRAND nor an
 * auto-provisioned coaching account) returned false, so
 * `stripStaffNavForCreators` deleted Team / Editors / VAs from the OWNER's own
 * nav and both org layouts bounced them off /brand/team and /community/team.
 * Meanwhile the settings copy promised "Owner always sees every item."
 *
 * The load-bearing negative, pinned below: a session with NO seat is still not
 * staff. Widening this must never leak staff chrome to a plain creator.
 */
import { describe, expect, it } from "vitest";
import { sessionSeesStaffNav } from "@/lib/org/hideable-nav-items";

describe("sessionSeesStaffNav · seats, not roles", () => {
  it("the reported repro: a community OWNER whose primary role is CREATOR sees staff nav", () => {
    expect(
      sessionSeesStaffNav({
        role: "CREATOR",
        isCoachingAccount: false,
        staffSeat: "OWNER",
      }),
    ).toBe(true);
  });

  it("LOAD-BEARING NEGATIVE: a plain creator with no seat never sees staff nav", () => {
    expect(sessionSeesStaffNav({ role: "CREATOR", isCoachingAccount: false })).toBe(
      false,
    );
    expect(
      sessionSeesStaffNav({
        role: "CREATOR",
        isCoachingAccount: false,
        staffSeat: null,
      }),
    ).toBe(false);
    expect(
      sessionSeesStaffNav({
        role: "CREATOR",
        isCoachingAccount: false,
        staffSeat: "",
      }),
    ).toBe(false);
  });

  it("fails CLOSED on a seat value it does not recognise", () => {
    expect(
      sessionSeesStaffNav({
        role: "CREATOR",
        isCoachingAccount: false,
        staffSeat: "SOMETHING_NEW",
      }),
    ).toBe(false);
  });

  it("every real BrandTeamMember role counts as a seat", () => {
    for (const seat of ["OWNER", "MANAGER", "HEAD_EDITOR", "EDITOR", "VA"]) {
      expect(
        sessionSeesStaffNav({
          role: "CREATOR",
          isCoachingAccount: false,
          staffSeat: seat,
        }),
      ).toBe(true);
    }
  });

  it("keeps the two paths it already admitted: the org's own account and a coach-only account", () => {
    expect(sessionSeesStaffNav({ role: "BRAND" })).toBe(true);
    expect(sessionSeesStaffNav({ role: "CREATOR", isCoachingAccount: true })).toBe(
      true,
    );
  });

  it("no session at all is not staff", () => {
    expect(sessionSeesStaffNav(null)).toBe(false);
    expect(sessionSeesStaffNav(undefined)).toBe(false);
  });
});
