/**
 * Tests for the manual-match selection state machine (lib/matching/match-draft.ts).
 *
 * Covers the four behaviours the UI bug report called out:
 *  • empty-slot add (first/second/third platform fill the SAME draft)
 *  • 2→3 completion stays in one draft and produces ONE 3-post group
 *  • clicking an already-filled platform commits the draft + starts a new one
 *  • one-post-per-platform enforcement
 */
import { describe, it, expect } from "vitest";
import {
  emptySelection,
  selectPost,
  removeFromDraft,
  removeCommitted,
  draftPostIds,
  isDraftComplete,
  finalizeMatches,
  pendingMatchCount,
  selectionFromMatches,
  type DraftPost,
} from "../match-draft";

const ig = (id: string): DraftPost => ({ id, platform: "INSTAGRAM" });
const tt = (id: string): DraftPost => ({ id, platform: "TIKTOK" });
const yt = (id: string): DraftPost => ({ id, platform: "YOUTUBE" });
const fb = (id: string): DraftPost => ({ id, platform: "FACEBOOK" });

describe("emptySelection", () => {
  it("starts with an empty draft and no committed matches", () => {
    const s = emptySelection();
    expect(s.draft).toEqual({});
    expect(s.committed).toEqual([]);
  });
});

describe("selectPost — empty-slot add", () => {
  it("adds a post to an empty platform slot", () => {
    const s = selectPost(emptySelection(), ig("ig1"));
    expect(s.draft).toEqual({ INSTAGRAM: "ig1" });
    expect(s.committed).toEqual([]);
  });

  it("fills a second platform in the SAME draft", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    expect(s.draft).toEqual({ INSTAGRAM: "ig1", TIKTOK: "tt1" });
    expect(s.committed).toEqual([]);
  });

  it("does not mutate the input state", () => {
    const before = emptySelection();
    const after = selectPost(before, ig("ig1"));
    expect(before.draft).toEqual({});
    expect(after).not.toBe(before);
  });
});

describe("selectPost — 2→3 completion (the bounce bug)", () => {
  it("clicking the 3rd platform adds it to the SAME draft, not a new screen", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    // 3rd card from the remaining platform — must complete the SAME draft.
    s = selectPost(s, yt("yt1"));
    expect(s.draft).toEqual({
      INSTAGRAM: "ig1",
      TIKTOK: "tt1",
      YOUTUBE: "yt1",
    });
    // Critically: it must NOT have committed anything yet (no bounce).
    expect(s.committed).toEqual([]);
  });

  it("a completed 3-platform draft finalizes to ONE group with 3 members", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1"));
    const matches = finalizeMatches(s);
    expect(matches).toHaveLength(1);
    expect([...matches[0].postIds].sort()).toEqual(["ig1", "tt1", "yt1"]);
  });

  it("does NOT produce three pairwise matches for a 3-platform selection", () => {
    let s = selectPost(emptySelection(), yt("yt1"));
    s = selectPost(s, ig("ig1"));
    s = selectPost(s, tt("tt1"));
    const matches = finalizeMatches(s);
    // The old bug produced 3 pairs (IG↔TT, YT↔IG, TT↔YT). It must be ONE.
    expect(matches).toHaveLength(1);
    expect(matches[0].postIds).toHaveLength(3);
  });

  it("completes a draft that started with YOUTUBE+INSTAGRAM", () => {
    let s = selectPost(emptySelection(), yt("yt1"));
    s = selectPost(s, ig("ig1"));
    s = selectPost(s, tt("tt1"));
    expect(s.draft).toEqual({
      YOUTUBE: "yt1",
      INSTAGRAM: "ig1",
      TIKTOK: "tt1",
    });
    expect(s.committed).toEqual([]);
  });
});

describe("selectPost — FACEBOOK joins the draft (4-platform groups)", () => {
  it("completes a FACEBOOK-only pair (FB + IG) as ONE ready match", () => {
    let s = selectPost(emptySelection(), fb("fb1"));
    s = selectPost(s, ig("ig1"));
    expect(s.draft).toEqual({ FACEBOOK: "fb1", INSTAGRAM: "ig1" });
    expect(isDraftComplete(s.draft)).toBe(true);
    const matches = finalizeMatches(s);
    expect(matches).toHaveLength(1);
    expect([...matches[0].postIds].sort()).toEqual(["fb1", "ig1"]);
  });

  it("clicking the 4th platform (FACEBOOK) stays in the SAME draft — no bounce", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1"));
    s = selectPost(s, fb("fb1"));
    expect(s.draft).toEqual({
      INSTAGRAM: "ig1",
      TIKTOK: "tt1",
      YOUTUBE: "yt1",
      FACEBOOK: "fb1",
    });
    expect(s.committed).toEqual([]);
  });

  it("a completed 4-platform draft finalizes to ONE group with 4 members", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1"));
    s = selectPost(s, fb("fb1"));
    const matches = finalizeMatches(s);
    expect(matches).toHaveLength(1);
    expect([...matches[0].postIds].sort()).toEqual(["fb1", "ig1", "tt1", "yt1"]);
  });

  it("a second FACEBOOK click commits the 4-post draft and starts a new one", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1"));
    s = selectPost(s, fb("fb1"));
    s = selectPost(s, fb("fb2"));
    expect(s.committed).toHaveLength(1);
    expect([...s.committed[0].postIds].sort()).toEqual([
      "fb1",
      "ig1",
      "tt1",
      "yt1",
    ]);
    expect(s.draft).toEqual({ FACEBOOK: "fb2" });
  });

  it("a draft never holds two FACEBOOK posts (one per platform applies to FB)", () => {
    let s = selectPost(emptySelection(), fb("fb1"));
    s = selectPost(s, fb("fb2"));
    // fb1 alone wasn't a complete match — it is discarded, fb2 starts fresh.
    expect(s.draft).toEqual({ FACEBOOK: "fb2" });
    expect(s.committed).toEqual([]);
  });
});

describe("selectPost — clicking an already-filled platform", () => {
  it("commits the current draft and starts a new draft with the clicked post", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1")); // draft: ig1 + tt1
    // Click a DIFFERENT Instagram post — IG slot is filled → commit + new draft.
    s = selectPost(s, ig("ig2"));
    expect(s.committed).toEqual([{ postIds: ["ig1", "tt1"] }]);
    expect(s.draft).toEqual({ INSTAGRAM: "ig2" });
  });

  it("discards a single-post draft instead of committing it", () => {
    let s = selectPost(emptySelection(), ig("ig1")); // 1-post draft
    // Click another IG post — slot filled, but draft has only 1 post.
    s = selectPost(s, ig("ig2"));
    // A 1-post draft can't be a match → discarded, not committed.
    expect(s.committed).toEqual([]);
    expect(s.draft).toEqual({ INSTAGRAM: "ig2" });
  });

  it("commits a 3-post draft when a 4th click reuses a platform", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1")); // full 3-post draft
    s = selectPost(s, tt("tt2")); // TikTok slot filled → commit + new draft
    expect(s.committed).toEqual([{ postIds: ["ig1", "tt1", "yt1"] }]);
    expect(s.draft).toEqual({ TIKTOK: "tt2" });
  });
});

describe("selectPost — toggle off", () => {
  it("clicking the post already in the draft removes it", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, ig("ig1")); // same post again
    expect(s.draft).toEqual({});
    expect(s.committed).toEqual([]);
  });
});

describe("selectPost — committed posts are locked", () => {
  it("ignores a click on a post already in a committed match", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, ig("ig2")); // commits {ig1,tt1}, new draft {ig2}
    const before = s;
    // ig1 is now locked into the committed match — clicking it is a no-op.
    s = selectPost(s, ig("ig1"));
    expect(s).toBe(before);
  });
});

describe("one-post-per-platform enforcement", () => {
  it("a draft never holds two posts from the same platform", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, ig("ig2")); // second IG post replaces draft entirely
    const ids = draftPostIds(s.draft);
    expect(ids).toEqual(["ig2"]);
  });

  it("draftPostIds returns at most one id per platform", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1"));
    expect(draftPostIds(s.draft)).toEqual(["ig1", "tt1", "yt1"]);
  });
});

describe("isDraftComplete", () => {
  it("is false for an empty draft", () => {
    expect(isDraftComplete({})).toBe(false);
  });

  it("is false for a 1-platform draft", () => {
    expect(isDraftComplete({ INSTAGRAM: "ig1" })).toBe(false);
  });

  it("is true for a 2-platform draft", () => {
    expect(isDraftComplete({ INSTAGRAM: "ig1", TIKTOK: "tt1" })).toBe(true);
  });

  it("is true for a 3-platform draft", () => {
    expect(
      isDraftComplete({ INSTAGRAM: "ig1", TIKTOK: "tt1", YOUTUBE: "yt1" }),
    ).toBe(true);
  });
});

describe("finalizeMatches", () => {
  it("includes a complete draft as a final match", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    expect(finalizeMatches(s)).toEqual([{ postIds: ["ig1", "tt1"] }]);
  });

  it("excludes an incomplete (1-post) draft", () => {
    const s = selectPost(emptySelection(), ig("ig1"));
    expect(finalizeMatches(s)).toEqual([]);
  });

  it("returns committed matches plus a ready draft", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, ig("ig2")); // commit {ig1,tt1}
    s = selectPost(s, tt("tt2")); // draft {ig2,tt2}
    const matches = finalizeMatches(s);
    expect(matches).toEqual([
      { postIds: ["ig1", "tt1"] },
      { postIds: ["ig2", "tt2"] },
    ]);
  });

  it("mixes a 3-post committed group with a 2-post draft", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, yt("yt1")); // full 3-post draft
    s = selectPost(s, ig("ig2")); // commit 3-post group, new draft {ig2}
    s = selectPost(s, yt("yt2")); // draft {ig2,yt2}
    expect(finalizeMatches(s)).toEqual([
      { postIds: ["ig1", "tt1", "yt1"] },
      { postIds: ["ig2", "yt2"] },
    ]);
  });
});

describe("pendingMatchCount", () => {
  it("counts a ready draft", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    expect(pendingMatchCount(s)).toBe(1);
  });

  it("does not count an incomplete draft", () => {
    const s = selectPost(emptySelection(), ig("ig1"));
    expect(pendingMatchCount(s)).toBe(0);
  });
});

describe("removeFromDraft", () => {
  it("removes a platform slot from the draft", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = removeFromDraft(s, "INSTAGRAM");
    expect(s.draft).toEqual({ TIKTOK: "tt1" });
  });

  it("is a no-op for an empty slot", () => {
    const s = selectPost(emptySelection(), ig("ig1"));
    const after = removeFromDraft(s, "TIKTOK");
    expect(after).toBe(s);
  });
});

describe("selectionFromMatches", () => {
  it("restores matches as committed with an empty draft", () => {
    const s = selectionFromMatches([
      { postIds: ["ig1", "tt1"] },
      { postIds: ["ig2", "tt2", "yt2"] },
    ]);
    expect(s.draft).toEqual({});
    expect(s.committed).toEqual([
      { postIds: ["ig1", "tt1"] },
      { postIds: ["ig2", "tt2", "yt2"] },
    ]);
  });

  it("produces an empty selection from an empty list", () => {
    expect(selectionFromMatches([])).toEqual(emptySelection());
  });

  it("round-trips through finalizeMatches (retry-after-failure path)", () => {
    const failed = [{ postIds: ["ig1", "tt1", "yt1"] }];
    const restored = selectionFromMatches(failed);
    expect(finalizeMatches(restored)).toEqual(failed);
  });

  it("does not alias the input match objects", () => {
    const input = [{ postIds: ["ig1", "tt1"] }];
    const s = selectionFromMatches(input);
    expect(s.committed[0]).not.toBe(input[0]);
  });
});

describe("removeCommitted", () => {
  it("drops a committed match by index", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, ig("ig2")); // commit {ig1,tt1}
    s = removeCommitted(s, 0);
    expect(s.committed).toEqual([]);
    expect(s.draft).toEqual({ INSTAGRAM: "ig2" });
  });

  it("ignores an out-of-range index", () => {
    const s = emptySelection();
    expect(removeCommitted(s, 5)).toBe(s);
    expect(removeCommitted(s, -1)).toBe(s);
  });

  it("removing the first of two committed matches keeps the second and the draft", () => {
    // Build: commit {ig1,tt1}, commit {ig2,tt2}, leave {ig3} in draft.
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, ig("ig2")); // commit {ig1,tt1}, draft={ig2}
    s = selectPost(s, tt("tt2"));
    s = selectPost(s, ig("ig3")); // commit {ig2,tt2}, draft={ig3}
    expect(s.committed).toHaveLength(2);
    s = removeCommitted(s, 0);
    // The second committed match survives and the draft is untouched.
    expect(s.committed).toEqual([{ postIds: ["ig2", "tt2"] }]);
    expect(s.draft).toEqual({ INSTAGRAM: "ig3" });
  });
});

describe("selectPost — multi-match workflow (end to end)", () => {
  it("builds 3 committed matches plus a ready draft, finalizing to 4 groups", () => {
    let s = emptySelection();
    // Match 1: ig1+tt1
    s = selectPost(s, ig("ig1"));
    s = selectPost(s, tt("tt1"));
    // Click ig2 → commits match 1, draft={ig2}
    s = selectPost(s, ig("ig2"));
    s = selectPost(s, tt("tt2"));
    // Click ig3 → commits match 2, draft={ig3}
    s = selectPost(s, ig("ig3"));
    s = selectPost(s, tt("tt3"));
    s = selectPost(s, yt("yt3")); // 2→3 completion stays in draft 3
    // Click ig4 → commits the 3-post match 3, draft={ig4}
    s = selectPost(s, ig("ig4"));
    s = selectPost(s, tt("tt4")); // draft 4 ready
    expect(s.committed).toHaveLength(3);
    expect(s.committed[2].postIds.sort()).toEqual(["ig3", "tt3", "yt3"]);
    const finals = finalizeMatches(s);
    expect(finals).toHaveLength(4);
    expect(finals[3].postIds.sort()).toEqual(["ig4", "tt4"]);
  });
});

describe("selectPost — toggle-off then reselect", () => {
  it("toggling a draft post off and clicking a different post on that platform re-fills the slot", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, ig("ig1")); // toggle off — draft empty
    expect(s.draft).toEqual({});
    s = selectPost(s, ig("ig2")); // empty slot again → fills with ig2
    expect(s.draft).toEqual({ INSTAGRAM: "ig2" });
    expect(s.committed).toEqual([]);
  });

  it("toggling off the only complete-pair member makes the draft incomplete again", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    expect(isDraftComplete(s.draft)).toBe(true);
    s = selectPost(s, tt("tt1")); // toggle TikTok off
    expect(isDraftComplete(s.draft)).toBe(false);
    expect(finalizeMatches(s)).toEqual([]);
  });
});

describe("selectPost — committed posts stay immutable", () => {
  it("clicking any post already locked into a committed match is a pure no-op", () => {
    let s = selectPost(emptySelection(), ig("ig1"));
    s = selectPost(s, tt("tt1"));
    s = selectPost(s, ig("ig2")); // commit {ig1,tt1}
    const before = s;
    // ig1 and tt1 are now locked — clicking either returns the SAME state.
    expect(selectPost(s, ig("ig1"))).toBe(before);
    expect(selectPost(s, tt("tt1"))).toBe(before);
  });
});

describe("selectionFromMatches — restore a 3-post match", () => {
  it("round-trips a mixed 2-post and 3-post match set", () => {
    const matches = [
      { postIds: ["ig1", "tt1", "yt1"] },
      { postIds: ["ig2", "tt2"] },
    ];
    const s = selectionFromMatches(matches);
    expect(s.draft).toEqual({});
    expect(s.committed).toEqual(matches);
    // finalize gives back exactly the input (draft is empty).
    expect(finalizeMatches(s)).toEqual(matches);
    expect(pendingMatchCount(s)).toBe(2);
  });
});
