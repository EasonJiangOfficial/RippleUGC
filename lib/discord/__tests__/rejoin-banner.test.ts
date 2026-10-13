import { describe, it, expect } from "vitest";
import { discordRejoinVariant as variant, isRejoinCandidate } from "@/lib/discord/rejoin-banner";
import { shouldShowDiscordLinkDeadline, DISCORD_LINK_DEADLINE_ISO } from "@/lib/discord/link-deadline";

const before = new Date("2026-10-13T12:00:00Z");
const after = new Date("2026-10-16T04:00:00Z");
const creator = { adminRole: "USER", role: "CREATOR" };
const linked = { ...creator, discordLinked: true };
const unlinked = { ...creator, discordLinked: false };
const out = { configured: true, linked: true, membershipReason: "not_in_guild", entitled: true };
const noLink = { configured: true, linked: false, membershipReason: "not_linked", entitled: true };

describe("discordRejoinVariant", () => {
  it("A: linked, entitled, not in the guild", () => {
    expect(variant(linked, out, before)).toBe("A");
  });
  it("C: linked, free tier, not in the guild", () => {
    expect(variant(linked, { ...out, entitled: false }, before)).toBe("C");
  });
  it("B and D: unlinked, only once the deadline has passed", () => {
    expect(variant(unlinked, noLink, after)).toBe("B");
    expect(variant(unlinked, { ...noLink, entitled: false }, after)).toBe("D");
    expect(variant(unlinked, noLink, new Date(Date.parse(DISCORD_LINK_DEADLINE_ISO) - 1))).toBeNull();
  });
  it("a linked member who is in the guild sees nothing", () => {
    expect(variant(linked, { ...out, membershipReason: "member" }, before)).toBeNull();
  });
  it.each(["unreachable", "rate_limited", "bot_misconfigured", "not_configured"])(
    "membership %s is unknown, so nothing",
    (membershipReason) => {
      expect(variant(linked, { ...out, membershipReason }, before)).toBeNull();
    },
  );
  it("unknown inputs show nothing", () => {
    expect(variant(null, out, before)).toBeNull();
    expect(variant(linked, null, before)).toBeNull();
    expect(variant({ ...creator }, out, before)).toBeNull(); // linked state unknown
    expect(variant(linked, { ...out, entitled: undefined }, before)).toBeNull();
    expect(variant(linked, { ...out, configured: false }, before)).toBeNull();
    expect(variant(linked, { ...out, configured: undefined }, before)).toBeNull();
    // Profile and status must agree about the link.
    expect(variant(linked, { ...out, linked: false }, before)).toBeNull();
    expect(variant(unlinked, { ...noLink, linked: true }, after)).toBeNull();
  });
  it("dismissed, admins, brands, editors, coaching-only: nothing", () => {
    expect(variant({ ...linked, discordRejoinBannerDismissed: true }, out, before)).toBeNull();
    expect(variant({ ...linked, adminRole: "ADMIN" }, out, before)).toBeNull();
    expect(variant({ ...linked, adminRole: "REVIEWER" }, out, before)).toBeNull();
    expect(variant({ ...linked, role: "BRAND" }, out, before)).toBeNull();
    expect(variant({ ...linked, isEditorStaff: true }, out, before)).toBeNull();
    expect(variant({ ...linked, isCoachingAccount: true }, out, before)).toBeNull();
    expect(variant({ ...linked, isCoachingAccount: true, isCreatorEnabled: true }, out, before)).toBe("A");
  });
});

describe("never both with the deadline row", () => {
  it("no profile/status/time makes both rows show", () => {
    const profiles = [linked, unlinked, { ...unlinked, discordLinkDeadlineBannerDismissed: true }];
    const statuses = [out, { ...out, entitled: false }, noLink, { ...noLink, entitled: false }];
    const times = [before, new Date(Date.parse(DISCORD_LINK_DEADLINE_ISO) - 1), new Date(DISCORD_LINK_DEADLINE_ISO), after];
    for (const p of profiles) {
      for (const s of statuses) {
        for (const t of times) {
          expect(shouldShowDiscordLinkDeadline(p, t) && variant(p, s, t) !== null).toBe(false);
        }
      }
    }
  });
  it("an unlinked creator the deadline row would address is not a rejoin candidate", () => {
    expect(isRejoinCandidate(unlinked, before)).toBe(false);
  });
});
