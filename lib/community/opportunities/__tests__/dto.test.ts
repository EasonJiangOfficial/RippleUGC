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
    imageUrl: null,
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
    imageUrl: null,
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
        // Additive, and public-safe: the value is OUR route URL derived from
        // the row id, never a poster identity and never a signed bucket link.
        "imageUrl",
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

describe("T9: externalLink read-time http(s) validation (CJ-6 / codex CX-5 / CV-2)", () => {
  // The DTO is the boundary: a hostile/malformed externalLink that somehow
  // reached the DB (write-time schema bypass, legacy row) must NEVER reach the
  // wire as a live href. Only absolute http(s) survives; everything else → null.
  const BAD: Array<[string, string | null]> = [
    ["javascript:alert(1)", null],
    ["JavaScript:alert(1)", null], // scheme is case-insensitive in URL()
    ["data:text/html,<script>1</script>", null],
    ["ftp://files.example/x", null],
    ["//evil.example/x", null], // protocol-relative → not absolute http(s)
    ["/relative/path", null], // relative → rejected (unlike safeOutboundUrl)
    ["not a url at all", null],
    ["https://", null], // malformed https (no host) → URL() throws → null
    ["  ", null], // blank-after-trim → null
  ];

  it.each(BAD)("member DTO: %s → null", (input, expected) => {
    const dto = mapMemberOpportunity(memberRow({ externalLink: input }), AUTHOR, NOW);
    expect(dto.externalLink).toBe(expected);
  });

  it.each(BAD)("leader DTO: %s → null", (input, expected) => {
    const dto = mapLeaderOpportunity(leaderRow({ externalLink: input }), NOW);
    expect(dto.externalLink).toBe(expected);
  });

  it("a valid https URL passes through unchanged on BOTH DTOs", () => {
    const ok = "https://brand.example/brief?ref=abc";
    expect(mapMemberOpportunity(memberRow({ externalLink: ok }), AUTHOR, NOW).externalLink).toBe(ok);
    expect(mapLeaderOpportunity(leaderRow({ externalLink: ok }), NOW).externalLink).toBe(ok);
  });

  it("a valid http URL passes on BOTH DTOs; a null link stays null", () => {
    const ok = "http://brand.example/brief";
    expect(mapMemberOpportunity(memberRow({ externalLink: ok }), AUTHOR, NOW).externalLink).toBe(ok);
    expect(mapLeaderOpportunity(leaderRow({ externalLink: ok }), NOW).externalLink).toBe(ok);
    expect(mapMemberOpportunity(memberRow({ externalLink: null }), AUTHOR, NOW).externalLink).toBeNull();
    expect(mapLeaderOpportunity(leaderRow({ externalLink: null }), NOW).externalLink).toBeNull();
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
