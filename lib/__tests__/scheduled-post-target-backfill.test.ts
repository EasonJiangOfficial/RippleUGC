/**
 * §3 / CP-B legacy backfill classifier — decides whether a NULL-
 * scheduledPostTargetId PlatformPost's link is UNIQUELY recoverable. Money-
 * adjacent: a wrong match would fuse two different videos' identities, so the
 * classifier must refuse anything but an unambiguous 1:1 match. Negative-heavy.
 */
import { describe, it, expect } from "vitest";
import { classifyBackfillCandidate } from "@/lib/backfill/scheduled-post-target-links";

describe("classifyBackfillCandidate", () => {
  it("recoverable: exactly one FREE target with the matching platformPostId", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: false },
          { id: "t2", platformPostId: "TT999", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "recoverable", targetId: "t1" });
  });

  it("no_match: no same-account target carries this platformPostId", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "TT999", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("no_match: a target whose platformPostId is NULL (never captured) does not match", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [{ id: "t1", platformPostId: null, alreadyLinked: false }],
      }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("no_match: empty candidate list", () => {
    expect(
      classifyBackfillCandidate({ platformPostId: "IG123", candidateTargets: [] }),
    ).toEqual({ status: "unrecoverable_no_match" });
  });

  it("target_claimed: the only matching target is already linked to another post", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
        ],
      }),
    ).toEqual({ status: "unrecoverable_target_claimed" });
  });

  it("ambiguous: more than one FREE matching target — never guessed", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: false },
          { id: "t2", platformPostId: "IG123", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "unrecoverable_ambiguous" });
  });

  it("recoverable when one match is claimed and exactly one is free (picks the free one)", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
          { id: "t2", platformPostId: "IG123", alreadyLinked: false },
        ],
      }),
    ).toEqual({ status: "recoverable", targetId: "t2" });
  });

  it("target_claimed when multiple match but ALL are already linked", () => {
    expect(
      classifyBackfillCandidate({
        platformPostId: "IG123",
        candidateTargets: [
          { id: "t1", platformPostId: "IG123", alreadyLinked: true },
          { id: "t2", platformPostId: "IG123", alreadyLinked: true },
        ],
      }),
    ).toEqual({ status: "unrecoverable_target_claimed" });
  });
});
