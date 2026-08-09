/**
 * lib/discord/commands/channel-map — "which student is THIS channel about?"
 *
 * Owner, 2026-08-09: "depending on the discord channel im in it should know
 * which student to push the notes and reminders to".
 *
 * The tests are about what must be IMPOSSIBLE, because a wrong answer here
 * files a manager's private note on the WRONG student's record:
 *   · A MANAGER FROM ANOTHER ORG standing in the channel resolves NOTHING.
 *     Presence in a channel is not a Ripple permission — this is the obvious
 *     exploit and it gets its own test.
 *   · A channel mapped to several creators is AMBIGUOUS, never rows[0]. The
 *     table's unique key is (messaging, creator) and NOT channelId, so this is
 *     a real shape of the data rather than a hypothetical.
 *   · A mapping that outlived the roster membership resolves nothing.
 *   · A SLACK mapping never answers a Discord command.
 * Prisma is mocked so the WHERE CLAUSES are assertable: the org scope IS the
 * security control, and a test that only checked returned rows would still pass
 * with it deleted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const channelFindMany = vi.fn();
const membershipFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    creatorApprovalChannel: { findMany: (...a: unknown[]) => channelFindMany(...a) },
    brandMembership: { findMany: (...a: unknown[]) => membershipFindMany(...a) },
  },
}));

import { resolveCreatorFromChannel } from "../channel-map";
import type { DiscordActor } from "../roster";

const BRAND_ORG = { orgId: "org-brand", orgName: "Acme", orgKind: "brand" as const };
const COMM_ORG = { orgId: "org-comm", orgName: "Skool", orgKind: "community" as const };

function actorWith(orgs: DiscordActor["orgs"]): DiscordActor {
  return { userId: "user-mgr", userName: "Manager", orgs };
}

/** One CreatorApprovalChannel row as the resolver selects it. */
function mappingRow(orgId: string, creatorId: string) {
  return {
    creatorUserId: creatorId,
    messaging: { campaign: { userId: orgId } },
  };
}

function membershipRow(brandId: string, creatorId: string, name: string | null) {
  return { id: `m-${brandId}-${creatorId}`, brandId, creatorId, creator: { name } };
}

beforeEach(() => {
  channelFindMany.mockReset().mockResolvedValue([]);
  membershipFindMany.mockReset().mockResolvedValue([]);
});

describe("resolveCreatorFromChannel — the happy path", () => {
  it("resolves the mapped creator and returns their MEMBERSHIP row", async () => {
    channelFindMany.mockResolvedValueOnce([mappingRow("org-brand", "cre-1")]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
    ]);
    const r = await resolveCreatorFromChannel(
      actorWith([BRAND_ORG]),
      "chan-1",
      "guild-1",
    );
    expect(r.kind).toBe("ok");
    expect(r.kind === "ok" && r.target).toEqual({
      membershipId: "m-org-brand-cre-1",
      creatorId: "cre-1",
      creatorName: "Sam Smith",
      org: BRAND_ORG,
    });
  });

  it("collapses several mapping rows for the SAME person into one answer", async () => {
    // One creator can hold rows under several of the caller's connections.
    // That is one person, not an ambiguity.
    channelFindMany.mockResolvedValueOnce([
      mappingRow("org-brand", "cre-1"),
      mappingRow("org-brand", "cre-1"),
    ]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
    ]);
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(r.kind).toBe("ok");
  });
});

describe("*** AUTHORISATION DOES NOT COME FROM THE CHANNEL ***", () => {
  it("scopes the mapping lookup to the CALLER'S OWN orgs", async () => {
    await resolveCreatorFromChannel(
      actorWith([BRAND_ORG, COMM_ORG]),
      "chan-1",
      "guild-1",
    );
    const where = channelFindMany.mock.calls[0][0].where;
    expect(where.channelId).toBe("chan-1");
    // THE control: the mapping must belong to a campaign one of the caller's
    // own orgs owns. Deleting this line is the exploit.
    expect(where.messaging.campaign).toEqual({
      userId: { in: ["org-brand", "org-comm"] },
    });
  });

  it("a manager from ANOTHER org standing in the channel gets NOTHING", async () => {
    // The DB honestly returns no rows because the org scope excluded them.
    channelFindMany.mockResolvedValueOnce([]);
    const r = await resolveCreatorFromChannel(
      actorWith([COMM_ORG]),
      "chan-owned-by-acme",
      "guild-1",
    );
    expect(r.kind).toBe("none");
    expect(membershipFindMany).not.toHaveBeenCalled();
  });

  it("DROPS a row whose org is not the caller's, even if the DB returned one", async () => {
    // Defence in depth: if the scope were ever loosened upstream, the projector
    // still refuses to emit a target the caller may not write to.
    channelFindMany.mockResolvedValueOnce([mappingRow("org-elsewhere", "cre-x")]);
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(r.kind).toBe("none");
    expect(membershipFindMany).not.toHaveBeenCalled();
  });

  it("asks the DB nothing when the caller has no orgs at all", async () => {
    const r = await resolveCreatorFromChannel(actorWith([]), "chan-1", "guild-1");
    expect(r.kind).toBe("none");
    expect(channelFindMany).not.toHaveBeenCalled();
  });

  it("binds to the DISCORD platform — a Slack mapping never answers a slash command", async () => {
    await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "guild-1");
    expect(channelFindMany.mock.calls[0][0].where.messaging.platform).toBe("DISCORD");
  });

  it("binds to the guild when the interaction carries one", async () => {
    await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "guild-7");
    expect(channelFindMany.mock.calls[0][0].where.messaging.guildId).toBe("guild-7");
  });

  it("omits the guild binding in a DM (Discord sends no guild_id there)", async () => {
    await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "dm-chan", undefined);
    expect(channelFindMany.mock.calls[0][0].where.messaging.guildId).toBeUndefined();
    // …and still carries every other predicate.
    expect(channelFindMany.mock.calls[0][0].where.messaging.platform).toBe("DISCORD");
  });
});

describe("ambiguity is reported, never resolved by picking rows[0]", () => {
  it("a channel mapped to TWO creators is ambiguous", async () => {
    channelFindMany.mockResolvedValueOnce([
      mappingRow("org-brand", "cre-1"),
      mappingRow("org-brand", "cre-2"),
    ]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
      membershipRow("org-brand", "cre-2", "Sam Jones"),
    ]);
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(r.kind).toBe("ambiguous");
    expect(r.kind === "ambiguous" && r.candidates.map((c) => c.creatorId)).toEqual([
      "cre-1",
      "cre-2",
    ]);
  });

  it("the same channel id under TWO of the caller's orgs is ambiguous", async () => {
    channelFindMany.mockResolvedValueOnce([
      mappingRow("org-brand", "cre-1"),
      mappingRow("org-comm", "cre-1"),
    ]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam Smith"),
      membershipRow("org-comm", "cre-1", "Sam Smith"),
    ]);
    const r = await resolveCreatorFromChannel(
      actorWith([BRAND_ORG, COMM_ORG]),
      "chan-1",
      "g",
    );
    expect(r.kind).toBe("ambiguous");
  });

  it("bounds how many mapping rows it will consider", async () => {
    await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(channelFindMany.mock.calls[0][0].take).toBeGreaterThan(1);
    expect(channelFindMany.mock.calls[0][0].take).toBeLessThanOrEqual(10);
  });
});

describe("the mapping is not the membership", () => {
  it("a mapping that OUTLIVED the roster membership resolves nothing", async () => {
    // CreatorApprovalChannel cascades from the messaging connection and the
    // User — NOT from BrandMembership — so it survives a roster removal.
    channelFindMany.mockResolvedValueOnce([mappingRow("org-brand", "cre-gone")]);
    membershipFindMany.mockResolvedValueOnce([]);
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(r.kind).toBe("none");
  });

  it("looks the membership up by the (org, creator) pairs it found", async () => {
    channelFindMany.mockResolvedValueOnce([mappingRow("org-brand", "cre-1")]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", "Sam"),
    ]);
    await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(membershipFindMany.mock.calls[0][0].where).toEqual({
      OR: [{ brandId: "org-brand", creatorId: "cre-1" }],
    });
  });

  it("an unnamed creator still resolves (the caller's reply supplies a label)", async () => {
    channelFindMany.mockResolvedValueOnce([mappingRow("org-brand", "cre-1")]);
    membershipFindMany.mockResolvedValueOnce([
      membershipRow("org-brand", "cre-1", null),
    ]);
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), "chan-1", "g");
    expect(r.kind).toBe("ok");
    expect(r.kind === "ok" && r.target.creatorName).toBeNull();
  });
});

describe("degenerate input", () => {
  it("no channel id (should not happen, but never crash) → none", async () => {
    const r = await resolveCreatorFromChannel(actorWith([BRAND_ORG]), undefined, "g");
    expect(r.kind).toBe("none");
    expect(channelFindMany).not.toHaveBeenCalled();
  });
});
