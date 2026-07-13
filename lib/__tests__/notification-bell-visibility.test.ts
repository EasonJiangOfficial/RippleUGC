/**
 * Tests for shouldShowNotificationBell (lib/notification-bell-visibility.ts)
 * — the pure gate consumed by components/layout/GlobalNotificationBell.tsx.
 *
 * Contract: only an EXPLICIT `false` claim hides the bell. Every other shape
 * (undefined claim, no user, no session, `true`) shows it — this is the
 * "non-org sessions keep the bell unconditionally" + "defaults preserve
 * current behavior" requirement.
 */
import { describe, it, expect } from "vitest";
import { shouldShowNotificationBell } from "../notification-bell-visibility";

describe("shouldShowNotificationBell", () => {
  it("shows the bell when the claim is explicitly true (org owner, pref ON)", () => {
    expect(
      shouldShowNotificationBell({ user: { showNotificationBell: true } }),
    ).toBe(true);
  });

  it("hides the bell when the claim is explicitly false (org owner, pref OFF)", () => {
    expect(
      shouldShowNotificationBell({ user: { showNotificationBell: false } }),
    ).toBe(false);
  });

  it("shows the bell when the claim is undefined (creator/admin — the pref doesn't exist for them)", () => {
    expect(shouldShowNotificationBell({ user: {} })).toBe(true);
  });

  it("shows the bell when session.user itself is undefined", () => {
    expect(shouldShowNotificationBell({ user: undefined })).toBe(true);
  });

  it("shows the bell when there is no session at all (null)", () => {
    expect(shouldShowNotificationBell(null)).toBe(true);
  });

  it("shows the bell when there is no session at all (undefined)", () => {
    expect(shouldShowNotificationBell(undefined)).toBe(true);
  });
});
