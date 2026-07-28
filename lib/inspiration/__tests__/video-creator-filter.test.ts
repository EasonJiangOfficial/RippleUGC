import { describe, it, expect } from "vitest";
import {
  parseInspirationCreatorFilter,
  inspirationSourceMatchesFilter,
} from "@/lib/inspiration/video-creator-filter";

describe("parseInspirationCreatorFilter", () => {
  it("parses group modes and falls through to username", () => {
    expect(parseInspirationCreatorFilter("all")).toEqual({ kind: "all" });
    expect(parseInspirationCreatorFilter("campaign")).toEqual({
      kind: "campaign",
    });
    expect(parseInspirationCreatorFilter("niche")).toEqual({ kind: "niche" });
    expect(parseInspirationCreatorFilter("phrasly_yaz")).toEqual({
      kind: "username",
      username: "phrasly_yaz",
    });
  });
});

describe("inspirationSourceMatchesFilter", () => {
  const manual = {
    username: "manual_acct",
    origin: "MANUAL" as const,
    popularNicheId: "niche-a",
  };
  const campaignPeer = {
    username: "peer_acct",
    origin: "CAMPAIGN" as const,
    popularNicheId: "niche-a",
  };
  const otherNiche = {
    username: "other_niche",
    origin: "CAMPAIGN" as const,
    popularNicheId: "niche-b",
  };
  const noNiche = {
    username: "no_niche",
    origin: "MANUAL" as const,
    popularNicheId: null,
  };

  it("all includes every tracked source", () => {
    const f = parseInspirationCreatorFilter("all");
    expect(inspirationSourceMatchesFilter(manual, f, "niche-a")).toBe(true);
    expect(inspirationSourceMatchesFilter(campaignPeer, f, "niche-a")).toBe(
      true,
    );
  });

  it("campaign excludes manually added sources", () => {
    const f = parseInspirationCreatorFilter("campaign");
    expect(inspirationSourceMatchesFilter(manual, f, "niche-a")).toBe(false);
    expect(inspirationSourceMatchesFilter(campaignPeer, f, "niche-a")).toBe(
      true,
    );
  });

  it("niche matches popularNicheId to the campaign niche", () => {
    const f = parseInspirationCreatorFilter("niche");
    expect(inspirationSourceMatchesFilter(manual, f, "niche-a")).toBe(true);
    expect(inspirationSourceMatchesFilter(campaignPeer, f, "niche-a")).toBe(
      true,
    );
    expect(inspirationSourceMatchesFilter(otherNiche, f, "niche-a")).toBe(
      false,
    );
    expect(inspirationSourceMatchesFilter(noNiche, f, "niche-a")).toBe(false);
    expect(inspirationSourceMatchesFilter(manual, f, null)).toBe(false);
  });

  it("username matches a single handle", () => {
    const f = parseInspirationCreatorFilter("peer_acct");
    expect(inspirationSourceMatchesFilter(manual, f, "niche-a")).toBe(false);
    expect(inspirationSourceMatchesFilter(campaignPeer, f, "niche-a")).toBe(
      true,
    );
  });
});
