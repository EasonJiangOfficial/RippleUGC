import { describe, it, expect } from "vitest";
import {
  shouldShowDiscordLinkDeadline as show,
  DISCORD_LINK_DEADLINE_ISO,
} from "@/lib/discord/link-deadline";

const before = new Date("2026-10-13T12:00:00Z");
const base = { discordLinked: false, adminRole: "USER", role: "CREATOR" };

describe("shouldShowDiscordLinkDeadline", () => {
  it("shows for an unlinked creator before the deadline", () => {
    expect(show(base, before)).toBe(true);
  });
  it("hides at and after the deadline instant", () => {
    const at = new Date(DISCORD_LINK_DEADLINE_ISO);
    expect(show(base, new Date(at.getTime() - 1))).toBe(true);
    expect(show(base, at)).toBe(false);
  });
  it("hides when linked, or when linked state is unknown", () => {
    expect(show({ ...base, discordLinked: true }, before)).toBe(false);
    expect(show({ role: "USER" }, before)).toBe(false);
    expect(show(null, before)).toBe(false);
  });
  it("hides when dismissed", () => {
    expect(show({ ...base, discordLinkDeadlineBannerDismissed: true }, before)).toBe(false);
  });
  it("hides for admins, brands and editor staff", () => {
    expect(show({ ...base, adminRole: "ADMIN" }, before)).toBe(false);
    expect(show({ ...base, role: "BRAND" }, before)).toBe(false);
    expect(show({ ...base, isEditorStaff: true }, before)).toBe(false);
  });
  it("hides for app-review (REVIEWER) accounts and VA seats", () => {
    expect(show({ ...base, adminRole: "REVIEWER" }, before)).toBe(false);
    expect(show({ ...base, role: "VA" }, before)).toBe(false);
    expect(show({ ...base, role: "VA", isCreatorEnabled: true }, before)).toBe(true);
  });
  it("hides for coaching-only accounts but not for coaches with a creator account", () => {
    expect(show({ ...base, isCoachingAccount: true }, before)).toBe(false);
    expect(
      show({ ...base, isCoachingAccount: true, isCreatorEnabled: true }, before),
    ).toBe(true);
  });
});
