/**
 * Unit tests for the pure campaign-scoping helpers used by the
 * "Same-Campaign Creators" sync (lib/inspiration/campaign-scope.ts).
 */
import { describe, it, expect } from "vitest";
import {
  isSyncableInspirationUsername,
  normalizeInspirationUsername,
  peerCampaignIdsFor,
  SYNCABLE_INSPIRATION_PLATFORMS,
  type CampaignGroupInfo,
} from "@/lib/inspiration/campaign-scope";

describe("isSyncableInspirationUsername", () => {
  it("accepts real IG/TikTok handles", () => {
    expect(isSyncableInspirationUsername("beschy_phrasly")).toBe(true);
    expect(isSyncableInspirationUsername("maria.baio")).toBe(true);
    expect(isSyncableInspirationUsername("alexi.trades")).toBe(true);
    expect(isSyncableInspirationUsername("jordanlifts0")).toBe(true);
    expect(isSyncableInspirationUsername("@handle")).toBe(true); // leading @ stripped
    expect(isSyncableInspirationUsername("  padded  ")).toBe(true);
  });

  it("rejects Post-for-Me placeholder ids", () => {
    expect(isSyncableInspirationUsername("spc_zN5luhJMvD6U")).toBe(false);
    expect(isSyncableInspirationUsername("spc_3J834qPHqtxa")).toBe(false);
    expect(isSyncableInspirationUsername("sa_1AbCdEfGh")).toBe(false);
    expect(isSyncableInspirationUsername("SPC_UPPER")).toBe(false);
  });

  it("rejects empty and display-name-ish strings", () => {
    expect(isSyncableInspirationUsername("")).toBe(false);
    expect(isSyncableInspirationUsername("   ")).toBe(false);
    expect(isSyncableInspirationUsername("Maria Baio")).toBe(false); // space
    expect(isSyncableInspirationUsername("maria🌸")).toBe(false); // emoji
    expect(isSyncableInspirationUsername("@")).toBe(false);
  });

  it("does not reject handles merely CONTAINING spc/sa", () => {
    expect(isSyncableInspirationUsername("spacer_fit")).toBe(true);
    expect(isSyncableInspirationUsername("salsa_dancer")).toBe(true);
    expect(isSyncableInspirationUsername("my_spc_handle")).toBe(true);
  });
});

describe("normalizeInspirationUsername", () => {
  it("lowercases, trims, and strips a leading @", () => {
    expect(normalizeInspirationUsername("@Maria")).toBe("maria");
    expect(normalizeInspirationUsername("BeschyLifts")).toBe("beschylifts");
    expect(normalizeInspirationUsername("  handle ")).toBe("handle");
  });
});

describe("SYNCABLE_INSPIRATION_PLATFORMS", () => {
  it("only contains platforms the scraper supports (matches the manual-add form)", () => {
    expect(SYNCABLE_INSPIRATION_PLATFORMS).toEqual(["INSTAGRAM", "TIKTOK"]);
  });
});

describe("peerCampaignIdsFor", () => {
  const c = (
    id: string,
    userId: string,
    masterCampaignId: string | null = null,
    isMaster = false,
  ): CampaignGroupInfo => ({ id, userId, masterCampaignId, isMaster });

  it("groups replicas with their master and siblings only", () => {
    const all = [
      c("m1", "brand", null, true),
      c("r1a", "alice", "m1"),
      c("r1b", "bob", "m1"),
      c("m2", "brand", null, true),
      c("r2c", "carol", "m2"),
    ];
    expect(peerCampaignIdsFor(all[1], all).sort()).toEqual(["m1", "r1a", "r1b"]);
    expect(peerCampaignIdsFor(all[4], all).sort()).toEqual(["m2", "r2c"]);
  });

  it("groups a master with its replicas", () => {
    const all = [c("m1", "brand", null, true), c("r1a", "alice", "m1"), c("x", "dan")];
    expect(peerCampaignIdsFor(all[0], all).sort()).toEqual(["m1", "r1a"]);
  });

  it("falls back to the whole candidate set for legacy ungrouped campaigns", () => {
    const all = [c("legacy-1", "a"), c("legacy-2", "b"), c("m1", "brand", null, true)];
    expect(peerCampaignIdsFor(all[0], all).sort()).toEqual(["legacy-1", "legacy-2", "m1"]);
  });

  it("works when the master is missing from the candidate set (group-only view)", () => {
    const members = [c("r1a", "alice", "m1"), c("r1b", "bob", "m1")];
    expect(peerCampaignIdsFor(members[0], members).sort()).toEqual(["r1a", "r1b"]);
  });
});
