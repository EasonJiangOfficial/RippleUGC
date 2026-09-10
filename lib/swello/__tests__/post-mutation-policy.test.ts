/**
 * lib/swello/__tests__/post-mutation-policy.test.ts
 *
 * The PATCH/replacement protocol's decisions, proven where they are decidable:
 * pure functions, no database, no provider.
 *
 * ⚠️ THE CONTRACT THIS PINS IS "PATCH SUCCESS IS OPAQUE"
 * (docs/integrations/SWELLO-REMAINING-CUTOVER.md, contract correction
 * 2026-09-10). Several tests below assert INDETERMINATE where a naive
 * implementation would assert success — that is the point of them: a 2xx, a
 * missing post, or a field the documented feed does not carry are all
 * "not known", and "not known" must never move money or local state.
 */
import { describe, expect, it } from "vitest";
import {
  authorizeSwelloReplacement,
  buildSwelloPatchIntent,
  classifySwelloPostMutation,
  evaluateSwelloCancellationReadback,
  evaluateSwelloPatchReadback,
  isPlannerOnlyPostMutation,
  nextSwelloMutationRevision,
  SWELLO_MUTATION_REVISION_MAX,
  SwelloMutationRefusal,
} from "../post-mutation-policy";

describe("what a mutation of a Swello-owned post IS", () => {
  it.each([
    [{}, "PLANNER_LOCAL"],
    [{ script: "notes", sortOrder: 4, creativePhase: "POSTED", manualPostUrls: {} }, "PLANNER_LOCAL"],
    [{ description: "fixed typo" }, "REMOTE_PATCH"],
    [{ hashtags: "#a" }, "REMOTE_PATCH"],
    [{ scheduledAt: "2026-09-11T10:00:00.000Z" }, "REMOTE_PATCH"],
    [{ description: "fixed", scheduledAt: "2026-09-11T10:00:00.000Z" }, "REMOTE_PATCH"],
    [{ videoId: null }, "REPLACEMENT"],
    [{ editedVideoId: null }, "REPLACEMENT"],
    [{ postToAccountIds: ["a"] }, "REPLACEMENT"],
    [{ description: "fixed", videoId: "v1" }, "REPLACEMENT"],
  ])("classifies %j as %s", (body, kind) => {
    expect(classifySwelloPostMutation(body).kind).toBe(kind);
  });

  it("agrees with the local-write predicate the route still guards with", () => {
    for (const body of [{}, { script: "x" }, { description: "x" }, { videoId: null }, { status: "CANCELLED" }]) {
      expect(classifySwelloPostMutation(body).kind === "PLANNER_LOCAL").toBe(isPlannerOnlyPostMutation(body));
    }
  });

  it("ignores undefined fields exactly as the local-write predicate does", () => {
    expect(classifySwelloPostMutation({ description: undefined, script: "notes" }).kind).toBe("PLANNER_LOCAL");
    expect(classifySwelloPostMutation({ description: undefined }).fields).toEqual([]);
  });

  it("KEEPS THE FENCES THAT ARE STILL CORRECT: a stale-account or stale-title change is not patchable", () => {
    // The stale-title refusal lives in the snapshot builder
    // (lib/swello/schedule-snapshot.ts:66,73) and only runs when a snapshot is
    // built. Routing a title or an account change through PATCH would step
    // around it, so both stay UNSUPPORTED / REPLACEMENT and keep refusing.
    expect(classifySwelloPostMutation({ youtubeSettings: { "acc-1": { title: "new" } } }).kind).toBe("UNSUPPORTED");
    expect(classifySwelloPostMutation({ tiktokSettings: { "acc-1": {} } }).kind).toBe("UNSUPPORTED");
    expect(classifySwelloPostMutation({ postToAccountIds: ["acc-2"] }).kind).toBe("REPLACEMENT");
  });

  it.each([
    { status: "CANCELLED" },
    { postNow: true },
    { footageAction: "HAND_OFF" },
    { premiumRail: false },
    { campaignId: "c2" },
    { creatorRequireApproval: true },
  ])("refuses effectful non-publishing fields outright: %j", body => {
    expect(classifySwelloPostMutation(body).kind).toBe("UNSUPPORTED");
  });

  it("refuses a request that mixes a planner field with a remote change", () => {
    // A partial apply is the torn state this lane exists to stop: the planner
    // half would commit locally while the remote half stayed unconfirmed.
    expect(classifySwelloPostMutation({ sortOrder: 3, description: "fixed" }).kind).toBe("UNSUPPORTED");
  });
});

describe("one revision at a time", () => {
  it("mints a monotonic revision from the revision the caller actually read", () => {
    expect(nextSwelloMutationRevision({ latestRevision: 0, baseRevision: 0 })).toBe(1);
    expect(nextSwelloMutationRevision({ latestRevision: 7, baseRevision: 7 })).toBe(8);
  });
  it("refuses an edit computed against a superseded revision", () => {
    expect(() => nextSwelloMutationRevision({ latestRevision: 2, baseRevision: 1 })).toThrow(SwelloMutationRefusal);
    expect(() => nextSwelloMutationRevision({ latestRevision: 2, baseRevision: 1 })).toThrow("STALE_REVISION");
    // A caller that read AHEAD of the journal is just as wrong as one behind it.
    expect(() => nextSwelloMutationRevision({ latestRevision: 1, baseRevision: 2 })).toThrow("STALE_REVISION");
  });
  it.each([[1.5, 1.5], [-1, -1], [Number.NaN, 0], [SWELLO_MUTATION_REVISION_MAX, SWELLO_MUTATION_REVISION_MAX]])(
    "refuses a revision that cannot be stored (%s)", (latestRevision, baseRevision) => {
      expect(() => nextSwelloMutationRevision({ latestRevision, baseRevision })).toThrow(SwelloMutationRefusal);
    });
});

describe("the PATCH body is a diff, and a no-op is not a mutation", () => {
  const previous = { caption: "old caption", scheduled_for: "2026-09-11T10:00:00.000Z" };
  it("sends only what actually changed", () => {
    expect(buildSwelloPatchIntent(previous, { caption: "new", scheduled_for: previous.scheduled_for })).toEqual({ caption: "new" });
    expect(buildSwelloPatchIntent(previous, { caption: previous.caption, scheduled_for: "2026-09-12T10:00:00.000Z" })).toEqual({ scheduled_for: "2026-09-12T10:00:00.000Z" });
  });
  it("compares times as instants, not as strings", () => {
    expect(() => buildSwelloPatchIntent(previous, { caption: previous.caption, scheduled_for: "2026-09-11T06:00:00.000-04:00" })).toThrow("NO_CHANGE");
  });
  it("refuses to mint an operation for nothing", () => {
    expect(() => buildSwelloPatchIntent(previous, { caption: previous.caption, scheduled_for: previous.scheduled_for })).toThrow(SwelloMutationRefusal);
    expect(() => buildSwelloPatchIntent(previous, {})).toThrow("NO_CHANGE");
  });
  it("refuses an unparseable time before anything is stored", () => {
    expect(() => buildSwelloPatchIntent(previous, { scheduled_for: "not a time" })).toThrow("INVALID_INPUT");
  });
});

describe("NEVER INFER SUCCESS — the readback verdict", () => {
  const previous = { caption: "old caption", scheduled_for: "2026-09-11T10:00:00.000Z" };
  const intent = { caption: "new caption" };
  const evaluate = (readback: Record<string, unknown> | null) =>
    evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent, previous, readback });

  it("confirms only when the readback carries the value we asked for", () => {
    expect(evaluate({ id: "tiktok_7033", caption: "new caption" })).toBe("CONFIRMED");
  });
  it("contradicts when the readback still shows the value it had before", () => {
    expect(evaluate({ id: "tiktok_7033", caption: "old caption" })).toBe("CONTRADICTED");
  });
  it.each([
    ["the post is absent from the feed", null],
    ["the feed row is a different post", { id: "tiktok_9999", caption: "new caption" }],
    ["the feed does not carry the field at all", { id: "tiktok_7033", status: "scheduled" }],
    ["the field is not a string", { id: "tiktok_7033", caption: 42 }],
  ])("stays INDETERMINATE when %s", (_label, readback) => {
    expect(evaluate(readback as Record<string, unknown> | null)).toBe("INDETERMINATE");
  });
  it("TODAY'S DOCUMENTED FEED CONFIRMS NOTHING, and that is the correct answer", () => {
    // swelloPostSchema carries no caption and no scheduled_for. A protocol that
    // returned CONFIRMED here would be inferring success from a 2xx.
    const documented = { object: "post", id: "tiktok_7033", platform: "tiktok", account: "sample", status: "scheduled", url: null, posted_at: null, stats: null };
    expect(evaluate(documented)).toBe("INDETERMINATE");
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: { scheduled_for: "2026-09-12T10:00:00.000Z" }, previous, readback: documented })).toBe("INDETERMINATE");
  });
  it("treats a jittered time as unknown, never as a failed write", () => {
    // The provider moves a requested time by design (jitter_minutes,
    // lib/swello/types.ts:109), so a third value is not proof of anything.
    const jittered = { id: "tiktok_7033", scheduled_for: "2026-09-12T10:17:00.000Z" };
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: { scheduled_for: "2026-09-12T10:00:00.000Z" }, previous, readback: jittered })).toBe("INDETERMINATE");
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: { scheduled_for: "2026-09-12T10:00:00.000Z" }, previous, readback: { id: "tiktok_7033", scheduled_for: previous.scheduled_for } })).toBe("CONTRADICTED");
  });
  it("requires EVERY intended field, not just one, before confirming", () => {
    const both = { caption: "new caption", scheduled_for: "2026-09-12T10:00:00.000Z" };
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: both, previous, readback: { id: "tiktok_7033", caption: "new caption" } })).toBe("INDETERMINATE");
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: both, previous, readback: { id: "tiktok_7033", ...both } })).toBe("CONFIRMED");
    // One contradicted field poisons the whole verdict even if another confirmed.
    expect(evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: both, previous, readback: { id: "tiktok_7033", caption: "new caption", scheduled_for: previous.scheduled_for } })).toBe("CONTRADICTED");
  });
  it("refuses to evaluate an empty intent instead of vacuously confirming it", () => {
    expect(() => evaluateSwelloPatchReadback({ remotePostId: "tiktok_7033", intent: {}, previous, readback: { id: "tiktok_7033" } })).toThrow(SwelloMutationRefusal);
  });
});

describe("cancellation is confirmed by readback, not by the DELETE response", () => {
  const evaluate = (readback: Record<string, unknown> | null) =>
    evaluateSwelloCancellationReadback({ remotePostId: "tiktok_7033", readback });
  it("confirms only an explicitly cancelled post", () => {
    expect(evaluate({ id: "tiktok_7033", status: "cancelled" })).toBe("CONFIRMED");
  });
  it.each(["scheduled", "queued", "assigned", "in progress", "posted", "failed"])(
    "contradicts a post the feed still reports as %s", status => {
      expect(evaluate({ id: "tiktok_7033", status })).toBe("CONTRADICTED");
    });
  it("A POST MISSING FROM THE FEED IS NOT CANCELLED", () => {
    // Absence is the exact input that would double-post if it were treated as
    // proof: the post may be filtered, paged out, or simply not returned.
    expect(evaluate(null)).toBe("INDETERMINATE");
    expect(evaluate({ id: "tiktok_other", status: "cancelled" })).toBe("INDETERMINATE");
    expect(evaluate({ id: "tiktok_7033", status: 7 })).toBe("INDETERMINATE");
  });
});

describe("⛳ THE DOUBLE-POST GATE", () => {
  const confirmed = (id: string) => ({ remotePostId: id, verdict: "CONFIRMED" as const });
  it("authorizes a replacement only when every original sibling is confirmed cancelled", () => {
    expect(authorizeSwelloReplacement([confirmed("a"), confirmed("b")])).toEqual({ allowed: true, confirmed: ["a", "b"] });
  });
  it.each(["INDETERMINATE", "CONTRADICTED"] as const)(
    "REFUSES while one sibling is %s — that post may still publish at the old time", verdict => {
      expect(authorizeSwelloReplacement([confirmed("a"), { remotePostId: "b", verdict }])).toEqual({
        allowed: false, reason: "CANCELLATION_NOT_CONFIRMED", unconfirmed: ["b"],
      });
    });
  it("REFUSES AN EMPTY SIBLING SET instead of passing vacuously", () => {
    // [].every(...) is true. A caller that lost its group must not be handed an
    // authorization it never proved.
    expect(authorizeSwelloReplacement([])).toEqual({ allowed: false, reason: "NO_SIBLINGS", unconfirmed: [] });
  });
  it("refuses an ambiguous sibling set rather than deduplicating it", () => {
    expect(() => authorizeSwelloReplacement([confirmed("a"), confirmed("a")])).toThrow("AMBIGUOUS_SIBLINGS");
    expect(() => authorizeSwelloReplacement([confirmed(" ")])).toThrow("AMBIGUOUS_SIBLINGS");
  });
});
