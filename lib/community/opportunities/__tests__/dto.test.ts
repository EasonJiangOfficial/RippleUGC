/**
 * lib/community/opportunities/__tests__/dto.test.ts — split leader/member DTOs.
 *
 * The security-critical invariant (F8 / CR-16): the MEMBER wire shape exposes
 * ONLY `isMine`, never a foreign `postedByUserId` (nor notes/emails/account
 * ids). The leader DTO keeps the moderation/audit fields + poster id. Pure
 * functions — no mock needed.
 */
import { describe, it, expect } from "vitest";
import {
  LEADER_OPPORTUNITY_SELECT,
  MEMBER_OPPORTUNITY_SELECT,
  mapLeaderOpportunity,
  mapMemberOpportunity,
  deriveEffectiveStatus,
  type LeaderOpportunityRow,
  type MemberOpportunityRow,
} from "@/lib/community/opportunities/dto";

const AUTHOR = "member-author";
const OTHER = "member-other";
const NOW = new Date("2026-07-16T12:00:00.000Z");
const PAST = new Date("2026-07-15T00:00:00.000Z");
const FUTURE = new Date("2026-07-20T00:00:00.000Z");

function memberRow(over: Partial<MemberOpportunityRow> = {}): MemberOpportunityRow {
  return {
    id: "opp-1",
    title: "UGC for a skincare brand",
    description: "30s hook + demo",
    niches: ["beauty"],
    videoType: "talking head",
    bonuses: "usage bonus",
    payRange: "$200-400",
    deadline: FUTURE,
    slots: 3,
    externalLink: "https://brand.example/brief",
    kind: "REFERRAL",
    status: "OPEN",
    createdAt: NOW,
    postedByUserId: AUTHOR,
    ...over,
  };
}

function leaderRow(over: Partial<LeaderOpportunityRow> = {}): LeaderOpportunityRow {
  return {
    id: "opp-1",
    communityId: "community-a",
    postedByUserId: AUTHOR,
    title: "UGC for a skincare brand",
    description: "30s hook + demo",
    niches: ["beauty"],
    videoType: "talking head",
    bonuses: "usage bonus",
    payRange: "$200-400",
    deadline: FUTURE,
    slots: 3,
    externalLink: "https://brand.example/brief",
    kind: "REFERRAL",
    status: "PENDING",
    closeReason: null,
    openedAt: null,
    moderatedAt: null,
    moderatedByUserId: null,
    closedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    _count: { applications: 4 },
    ...over,
  };
}

describe("MEMBER_OPPORTUNITY_SELECT + mapMemberOpportunity — privacy", () => {
  it("the member DTO key set is the public allowlist — NO foreign postedByUserId (nor notes/emails/account ids)", () => {
    const dto = mapMemberOpportunity(memberRow({ postedByUserId: OTHER }), AUTHOR, NOW);
    const keys = Object.keys(dto).sort();
    expect(keys).toEqual(
      [
        "bonuses",
        "createdAt",
        "deadline",
        "description",
        "effectiveStatus",
        "externalLink",
        "id",
        "isMine",
        "kind",
        "niches",
        "payRange",
        "slots",
        "status",
        "title",
        "videoType",
      ].sort(),
    );
    // Explicitly: the foreign poster id never rides along.
    expect(dto).not.toHaveProperty("postedByUserId");
    expect(dto).not.toHaveProperty("note");
    expect(dto).not.toHaveProperty("communityId");
  });

  it("isMine is TRUE only for the author, FALSE for another viewer", () => {
    expect(mapMemberOpportunity(memberRow({ postedByUserId: AUTHOR }), AUTHOR, NOW).isMine).toBe(true);
    expect(mapMemberOpportunity(memberRow({ postedByUserId: AUTHOR }), OTHER, NOW).isMine).toBe(false);
  });

  it("isMine is FALSE for a tombstoned (null) poster — never anyone's own", () => {
    // A null viewer-less computation must not treat null===null as ownership.
    expect(mapMemberOpportunity(memberRow({ postedByUserId: null }), AUTHOR, NOW).isMine).toBe(false);
  });

  it("the member SELECT includes postedByUserId (server-side) but never leader-only fields", () => {
    expect(MEMBER_OPPORTUNITY_SELECT).toHaveProperty("postedByUserId", true);
    // Public-safe select never pulls moderation/audit columns.
    expect(MEMBER_OPPORTUNITY_SELECT).not.toHaveProperty("moderatedByUserId");
    expect(MEMBER_OPPORTUNITY_SELECT).not.toHaveProperty("closeReason");
    expect(MEMBER_OPPORTUNITY_SELECT).not.toHaveProperty("communityId");
  });
});

describe("LEADER_OPPORTUNITY_SELECT + mapLeaderOpportunity — full", () => {
  it("exposes moderation/audit fields, poster id, and applicationCount", () => {
    const dto = mapLeaderOpportunity(
      leaderRow({ status: "CLOSED", closeReason: "FULL", moderatedByUserId: "leader-9", postedByUserId: OTHER }),
      NOW,
    );
    expect(dto.postedByUserId).toBe(OTHER);
    expect(dto.closeReason).toBe("FULL");
    expect(dto.moderatedByUserId).toBe("leader-9");
    expect(dto.applicationCount).toBe(4);
  });

  it("the leader SELECT carries postedByUserId + moderation fields + the applications count", () => {
    expect(LEADER_OPPORTUNITY_SELECT).toHaveProperty("postedByUserId", true);
    expect(LEADER_OPPORTUNITY_SELECT).toHaveProperty("moderatedByUserId", true);
    expect(LEADER_OPPORTUNITY_SELECT).toHaveProperty("closeReason", true);
    expect(LEADER_OPPORTUNITY_SELECT._count).toEqual({ select: { applications: true } });
  });
});

describe("deriveEffectiveStatus / mapper effectiveStatus — query-time expiry (§6)", () => {
  it("an OPEN row past its deadline is EXPIRED (derived, not stored)", () => {
    expect(deriveEffectiveStatus("OPEN", PAST, NOW)).toBe("EXPIRED");
    expect(mapMemberOpportunity(memberRow({ status: "OPEN", deadline: PAST }), AUTHOR, NOW).effectiveStatus).toBe("EXPIRED");
  });

  it("an OPEN row with a future or null deadline stays OPEN", () => {
    expect(deriveEffectiveStatus("OPEN", FUTURE, NOW)).toBe("OPEN");
    expect(deriveEffectiveStatus("OPEN", null, NOW)).toBe("OPEN");
  });

  it("deadline exactly == now is NOT expired; 1ms before now IS (strict boundary)", () => {
    expect(deriveEffectiveStatus("OPEN", new Date(NOW.getTime()), NOW)).toBe("OPEN");
    expect(deriveEffectiveStatus("OPEN", new Date(NOW.getTime() - 1), NOW)).toBe("EXPIRED");
  });

  it("a non-OPEN status is never EXPIRED even with a past deadline", () => {
    expect(deriveEffectiveStatus("CLOSED", PAST, NOW)).toBe("CLOSED");
    expect(deriveEffectiveStatus("PENDING", PAST, NOW)).toBe("PENDING");
    expect(deriveEffectiveStatus("REJECTED", PAST, NOW)).toBe("REJECTED");
  });
});
