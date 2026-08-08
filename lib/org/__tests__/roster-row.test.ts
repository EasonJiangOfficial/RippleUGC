/**
 * The SHARED roster-row builder (lib/org/roster-row.ts) — the thing that makes
 * "GET /api/brand/creators and GET /api/community/creators emit one shape" true
 * by construction instead of by review.
 *
 * The end-to-end guard lives in app/api/__tests__/roster-payload-parity.test.ts
 * (both real handlers, one set of DB rows). THIS file pins the builder's own
 * invariants — the ones that decide whether a KEY can go missing from a payload,
 * and whether one bad stored row can take a whole roster down.
 */
import { describe, it, expect } from "vitest";
import {
  BRAND_ONLY_MONEY_FIELDS,
  buildOrgRosterRow,
  safeOutboundUrl,
  type OrgRosterRowInput,
} from "@/lib/org/roster-row";

const EMPTY_TRACKER = {
  light: null,
  startDate: null,
  milestone: null,
  notes: null,
  phase: null,
};

function input(over: Partial<OrgRosterRowInput> = {}): OrgRosterRowInput {
  return {
    creatorId: "c1",
    name: "Alice",
    email: null,
    image: null,
    joinedAt: new Date("2024-03-04T05:06:07.000Z"),
    totalViews: 100,
    videoCount: 4,
    accounts: [],
    about: { headline: null, bio: null },
    portfolioUrlCandidates: [],
    publicProfileUrl: null,
    deals: [],
    status: null,
    tracker: EMPTY_TRACKER,
    latestEntry: null,
    ...over,
  };
}

describe("buildOrgRosterRow · the key set is the contract", () => {
  it("omits the MONEY key entirely when the lens passes no totalPaid (CR-8)", () => {
    const row = buildOrgRosterRow(input());
    for (const field of BRAND_ONLY_MONEY_FIELDS) {
      expect(field in row).toBe(false);
    }
    expect(JSON.stringify(row)).not.toContain("totalPaid");
  });

  it("carries the MONEY key — including a real 0 — when the brand lens passes it", () => {
    expect(buildOrgRosterRow(input({ totalPaid: 0 })).totalPaid).toBe(0);
    expect("totalPaid" in buildOrgRosterRow(input({ totalPaid: 0 }))).toBe(true);
  });

  it("never leaves an optional value `undefined` — JSON.stringify would DROP the key", () => {
    // Simulates an upstream select that forgot a column: the row must still
    // round-trip with every key present, or one lens silently loses a field.
    const row = buildOrgRosterRow(
      input({
        name: undefined as unknown as null,
        email: undefined as unknown as null,
        image: undefined as unknown as null,
        status: undefined as unknown as null,
        latestEntry: undefined as unknown as null,
      }),
    );
    const roundTripped = JSON.parse(JSON.stringify(row));
    for (const key of Object.keys(row)) {
      expect(key in roundTripped).toBe(true);
    }
    expect(roundTripped.name).toBeNull();
    expect(roundTripped.email).toBeNull();
    expect(roundTripped.image).toBeNull();
  });

  it("emits the member id under BOTH historical names, with the same value", () => {
    const row = buildOrgRosterRow(input({ creatorId: "member-9" }));
    expect(row.id).toBe("member-9");
    expect(row.creatorId).toBe("member-9");
  });
});

describe("buildOrgRosterRow · derived fields", () => {
  it("derives platforms (distinct, sorted), the account count and the handle", () => {
    const row = buildOrgRosterRow(
      input({
        accounts: [
          { platform: "TIKTOK", username: "a_tt", profileUrl: null },
          { platform: "INSTAGRAM", username: "a_ig", profileUrl: null },
          { platform: "TIKTOK", username: "a_tt2", profileUrl: null },
        ],
      }),
    );
    expect(row.platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(row.connectedAccountCount).toBe(3);
    expect(row.username).toBe("a_tt");
  });

  it("skips a blank handle when picking the display username", () => {
    const row = buildOrgRosterRow(
      input({
        accounts: [
          { platform: "YOUTUBE", username: "", profileUrl: null },
          { platform: "INSTAGRAM", username: "real_handle", profileUrl: null },
        ],
      }),
    );
    expect(row.username).toBe("real_handle");
  });

  it("has no handle at all when no account carries one", () => {
    const row = buildOrgRosterRow(
      input({
        accounts: [{ platform: "YOUTUBE", username: "", profileUrl: null }],
      }),
    );
    expect(row.username).toBeNull();
    expect(row.connectedAccountCount).toBe(1);
  });

  it("takes the FIRST safe portfolio candidate and falls through unsafe ones", () => {
    const row = buildOrgRosterRow(
      input({
        // eslint-disable-next-line no-script-url
        portfolioUrlCandidates: ["javascript:alert(1)", "/creators/alice"],
      }),
    );
    expect(row.portfolioUrl).toBe("/creators/alice");
  });

  it("is null when every portfolio candidate is unsafe or absent", () => {
    const row = buildOrgRosterRow(
      input({ portfolioUrlCandidates: ["//evil.example.com", null, "   "] }),
    );
    expect(row.portfolioUrl).toBeNull();
  });
});

describe("buildOrgRosterRow · one bad row must not take a roster down", () => {
  it("degrades a missing join date to the epoch instead of throwing", () => {
    expect(buildOrgRosterRow(input({ joinedAt: null })).joinedAt).toBe(
      new Date(0).toISOString(),
    );
    expect(buildOrgRosterRow(input({ joinedAt: undefined })).joinedAt).toBe(
      new Date(0).toISOString(),
    );
  });

  it("degrades an unparseable join date to the epoch instead of emitting Invalid Date", () => {
    expect(buildOrgRosterRow(input({ joinedAt: "not-a-date" })).joinedAt).toBe(
      new Date(0).toISOString(),
    );
    expect(
      buildOrgRosterRow(input({ joinedAt: new Date("nope") })).joinedAt,
    ).toBe(new Date(0).toISOString());
  });

  it("accepts an already-ISO join date unchanged", () => {
    expect(
      buildOrgRosterRow(input({ joinedAt: "2024-03-04T05:06:07.000Z" }))
        .joinedAt,
    ).toBe("2024-03-04T05:06:07.000Z");
  });

  it("scrubs an unsafe per-account profile link rather than emitting a live href", () => {
    const row = buildOrgRosterRow(
      input({
        accounts: [
          // eslint-disable-next-line no-script-url
          { platform: "TIKTOK", username: "a", profileUrl: "javascript:x" },
          {
            platform: "INSTAGRAM",
            username: "b",
            profileUrl: "https://instagram.com/b",
          },
        ],
      }),
    );
    expect(row.accounts[0].profileUrl).toBeNull();
    expect(row.accounts[1].profileUrl).toBe("https://instagram.com/b");
  });

  it("scrubs an unsafe public marketplace link too", () => {
    // eslint-disable-next-line no-script-url
    expect(
      buildOrgRosterRow(input({ publicProfileUrl: "javascript:alert(1)" }))
        .publicProfileUrl,
    ).toBeNull();
  });
});

describe("safeOutboundUrl", () => {
  it.each([
    ["https://example.com/x", "https://example.com/x"],
    ["http://example.com/x", "http://example.com/x"],
    ["/creators/alice", "/creators/alice"],
    ["  /creators/alice  ", "/creators/alice"],
  ])("accepts %s", (input_, expected) => {
    expect(safeOutboundUrl(input_)).toBe(expected);
  });

  it.each([
    // eslint-disable-next-line no-script-url
    "javascript:alert(1)",
    "data:text/html,<script>",
    "//evil.example.com",
    "/\\evil.example.com",
    "not a url",
    "",
    "   ",
  ])("rejects %s", (bad) => {
    expect(safeOutboundUrl(bad)).toBeNull();
  });

  it("rejects null/undefined", () => {
    expect(safeOutboundUrl(null)).toBeNull();
    expect(safeOutboundUrl(undefined)).toBeNull();
  });
});
