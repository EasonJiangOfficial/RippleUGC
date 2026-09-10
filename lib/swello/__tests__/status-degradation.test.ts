import { describe, expect, it, vi } from "vitest";
import { verifySwelloPostRow, type SwelloLocalPostIdentity, type SwelloPost, type SwelloPostsPage } from "../types";
import { readSwelloStatusObservation } from "../status-sync";

// The 2026-09-10 contract correction (docs/integrations/SWELLO-REMAINING-CUTOVER.md)
// removed three things today's status happy path leaned on: a `client_reference`
// GET filter, `updated_since`, and the presence of `account_id`/`content_id`.
// These pin the DEGRADED paths, because a silently ignored filter is otherwise
// byte-identical to "no matching posts" — the worst failure mode, since it reads
// as "nothing to do".

const identity: SwelloLocalPostIdentity = {
  clientReference: "ripple-ref",
  platform: "INSTAGRAM",
  remotePostId: "instagram_1",
  remoteAccountId: 8101,
  remoteContentId: 8201,
};
const ours = (over: Record<string, unknown> = {}) =>
  ({
    object: "post", id: "instagram_1", platform: "instagram", account: "fixture",
    account_id: 8101, content_id: 8201, client_reference: "ripple-ref",
    status: "posted", url: null, posted_at: "2026-09-07T12:00:00.000Z", stats: null,
    ...over,
  }) as unknown as SwelloPost;
/** A row for somebody else's post: exactly what an ignored filter returns. */
const foreign = (id: string) =>
  ours({ id, account_id: 9001, content_id: 9002, client_reference: `other-${id}` });
const page = (posts: SwelloPost[], has_more = false, next_cursor: string | null = null) =>
  ({ data: { object: "list", total: posts.length, has_more, next_cursor, metrics_as_of: null, posts } }) as unknown as SwelloPostsPage;
const reader = (pages: SwelloPostsPage[], maxRequests = 6) => {
  const posts = vi.fn(async () => pages.shift() ?? page([]));
  return {
    posts,
    run: () => readSwelloStatusObservation({ clientFor: () => ({ posts }), identity, deadline: Date.now() + 30_000, maxRequests }),
  };
};

describe("verifySwelloPostRow", () => {
  it("accepts a row only when every confirmed identifier it carries agrees", () => {
    expect(verifySwelloPostRow(ours(), identity)).toEqual({ kind: "MATCH" });
    // client_reference is a passthrough field the contract does not promise on
    // the row; absent is unconfirmed, not a mismatch.
    const { client_reference: _dropped, ...bare } = ours() as unknown as Record<string, unknown>;
    expect(verifySwelloPostRow(bare as unknown as SwelloPost, identity)).toEqual({ kind: "MATCH" });
  });
  it("treats another post's row as FOREIGN evidence about the filter, never about us", () => {
    expect(verifySwelloPostRow(foreign("instagram_999"), identity)).toEqual({ kind: "FOREIGN" });
  });
  it.each([
    ["our reference on a different post id", { id: "instagram_999" }, "REFERENCE_COLLISION"],
    ["a different platform", { platform: "tiktok" }, "PLATFORM_MISMATCH"],
    ["an absent account_id", { account_id: undefined }, "ACCOUNT_ID_ABSENT"],
    ["a foreign account_id", { account_id: 9001 }, "ACCOUNT_ID_MISMATCH"],
    ["an absent content_id", { content_id: undefined }, "CONTENT_ID_ABSENT"],
    ["a foreign content_id", { content_id: 9002 }, "CONTENT_ID_MISMATCH"],
    ["a foreign client_reference", { client_reference: "someone-else" }, "CLIENT_REFERENCE_MISMATCH"],
  ])("refuses %s and never invents the match", (_label, over, reason) => {
    expect(verifySwelloPostRow(ours(over), identity)).toEqual({ kind: "REJECTED", reason });
  });
});

describe("readSwelloStatusObservation", () => {
  it("sends the unpromised reference filter but also narrows by the promised platform", async () => {
    const scan = reader([page([ours()])]);
    await scan.run();
    expect(scan.posts).toHaveBeenCalledWith(expect.objectContaining({
      client_reference: "ripple-ref", status: "all", limit: 500, platform: ["instagram"],
    }));
  });

  // MOVED (2026-09-10), not weakened: `filterHonoured` / `MATCH_FILTERED` /
  // `NO_MATCH_FILTERED` claimed the server applied the filter on the ABSENCE of
  // a foreign row, which is not evidence of anything. The field and the two
  // reasons now say only what the scan can prove, and every assertion that
  // pinned the old vocabulary is restated below against the new ruling. The
  // PROVEN side of the pair (`filterIgnored: true` / `*_UNFILTERED`) is
  // unchanged — a foreign row really is proof.
  it("reports a match found with no proof either way as such", async () => {
    expect(await reader([page([ours()])]).run()).toMatchObject({
      observation: ours(), complete: true, invalid: false, filterIgnored: false, reason: "MATCH_FILTER_UNPROVEN", rejection: null,
    });
  });

  it("verifies the rows it got back rather than assuming the server filtered", async () => {
    // The server ignored client_reference and returned the whole feed. The row
    // is still accepted, but the read says which path found it.
    const result = await reader([page([foreign("a"), ours(), foreign("b")])]).run();
    expect(result).toMatchObject({ observation: ours(), complete: true, filterIgnored: true, reason: "MATCH_UNFILTERED" });
  });

  it("rejects deliberately non-matching rows instead of accepting a nearby one", async () => {
    // Same account, same day, one digit off on the post id: the docs are
    // explicit that a nearby account/time match authorizes nothing.
    const near = ours({ id: "instagram_11", client_reference: "someone-else" });
    const result = await reader([page([near, foreign("z")])]).run();
    expect(result).toMatchObject({ observation: null, complete: true, filterIgnored: true, reason: "NO_MATCH_UNFILTERED", rejection: null });
  });

  it("separates an ignored filter that ran out of budget from an empty result", async () => {
    const empty = await reader([page([])]).run();
    expect(empty).toMatchObject({ observation: null, filterIgnored: false, reason: "NO_MATCH_FILTER_UNPROVEN" });
    // Same observable outcome (no observation) — different truth, and the code
    // now says so instead of looking idle.
    const starved = await reader([page([foreign("a")], true, "c2"), page([foreign("b")], true, "c3")], 2).run();
    expect(starved).toMatchObject({ observation: null, complete: false, filterIgnored: true, reason: "UNFILTERED_SCAN_INCOMPLETE" });
  });

  it("never applies a match from a scan that did not finish", async () => {
    const result = await reader([page([ours()], true, "c2")], 1).run();
    expect(result).toMatchObject({ observation: null, complete: false, reason: "SCAN_INCOMPLETE" });
  });

  it.each([
    ["ACCOUNT_ID_ABSENT", { account_id: undefined }],
    ["CONTENT_ID_ABSENT", { content_id: undefined }],
    ["ACCOUNT_ID_MISMATCH", { account_id: 9001 }],
    ["CLIENT_REFERENCE_MISMATCH", { client_reference: "someone-else" }],
  ])("stays unresolved and names %s when the row cannot be tied to our post", async (rejection, over) => {
    const result = await reader([page([ours(over)])]).run();
    expect(result).toMatchObject({ observation: null, invalid: true, reason: "ROW_REJECTED", rejection });
  });

  it("a contradicting row poisons the whole read even when a valid row is present", async () => {
    const result = await reader([page([ours(), ours({ id: "instagram_1", account_id: 9001 })])]).run();
    // Duplicate post id is itself disqualifying; either way nothing is applied.
    expect(result.observation).toBeNull();
    expect(result.invalid).toBe(true);
  });

  it("refuses a feed that repeats a post id", async () => {
    const result = await reader([page([foreign("dup"), foreign("dup")])]).run();
    expect(result).toMatchObject({ observation: null, invalid: true, reason: "DUPLICATE_ROW" });
  });

  it.each([
    ["a missing cursor", null],
    ["a repeated cursor", "c2"],
  ])("refuses %s after has_more", async (_label, next) => {
    const pages = [page([foreign("a")], true, "c2"), page([foreign("b")], true, next)];
    const result = await reader(pages).run();
    expect(result).toMatchObject({ observation: null, invalid: true, reason: "PAGINATION_UNUSABLE" });
  });

  it("stops without a verdict when the flag flips or config disappears mid-scan", async () => {
    const posts = vi.fn(async () => page([ours()], true, "c2"));
    let live = true;
    const result = await readSwelloStatusObservation({
      clientFor: () => (live ? ((live = false), { posts }) : null),
      identity, deadline: Date.now() + 30_000, maxRequests: 3,
    });
    expect(result).toMatchObject({ observation: null, complete: false, stopped: true, reason: "STOPPED" });
    expect(posts).toHaveBeenCalledTimes(1);
  });

  it("counts every request it makes so the caller's budget cannot be overrun", async () => {
    const onRequest = vi.fn();
    const posts = vi.fn(async () => page([foreign("a")], true, "c2"));
    const result = await readSwelloStatusObservation({ clientFor: () => ({ posts }), identity, deadline: Date.now() + 30_000, maxRequests: 2, onRequest });
    expect(result.requests).toBe(2);
    expect(onRequest).toHaveBeenCalledTimes(2);
  });

  it("refuses an out-of-range request budget rather than scanning unbounded", async () => {
    const posts = vi.fn();
    for (const maxRequests of [0, 7, 1.5])
      await expect(readSwelloStatusObservation({ clientFor: () => ({ posts }), identity, deadline: Date.now() + 1000, maxRequests })).rejects.toThrow("Invalid status read budget");
    expect(posts).not.toHaveBeenCalled();
  });
});

// ── What the read may CLAIM, and what a live feed does to it ────────────────
describe("readSwelloStatusObservation — no claim beyond the evidence", () => {
  it("does not condemn a live feed that re-emits a row on a later page", async () => {
    // A shared post-id set across pages made an ordinary cross-page repeat —
    // the normal consequence of a feed that gains rows while it is paginated —
    // latch the candidate into DUPLICATE_ROW on every future tick. A repeat
    // INSIDE one page is still a contract violation; across pages it is not.
    const pages = [page([foreign("a"), ours()], true, "c2"), page([foreign("a")])];
    expect(await reader(pages).run()).toMatchObject({
      observation: ours(), complete: true, invalid: false, reason: "MATCH_UNFILTERED",
    });
  });

  it("refuses to call a feed that shifted under it a NO_MATCH", async () => {
    // Absence from a scan whose pagination window moved is not absence from the
    // feed: a row can slide from page 2 to page 1 after page 1 was read and
    // never be seen at all. Not fatal, and not a licence to say "not there".
    const pages = [page([foreign("a")], true, "c2"), page([foreign("a"), foreign("b")])];
    expect(await reader(pages).run()).toMatchObject({
      observation: null, complete: true, invalid: false, rejection: null, reason: "FEED_SHIFTED",
    });
  });

  it("still refuses a page that repeats a post id inside itself", async () => {
    expect(await reader([page([foreign("dup"), foreign("dup")])]).run()).toMatchObject({
      observation: null, invalid: true, reason: "DUPLICATE_ROW",
    });
  });

  it("never claims the filter was honoured on the ABSENCE of a foreign row", async () => {
    // `filterHonoured` started true and was only ever falsified by a foreign
    // row, so an empty feed — or a feed holding exactly our post — reported
    // MATCH_FILTERED / NO_MATCH_FILTERED. Both are consistent with a server
    // that ignored the filter entirely. The only fact this read has is whether
    // it saw PROOF the filter was ignored.
    const empty = await reader([page([])]).run();
    expect(empty).toMatchObject({ filterIgnored: false, reason: "NO_MATCH_FILTER_UNPROVEN" });
    expect(empty).not.toHaveProperty("filterHonoured");
    const onlyOurs = await reader([page([ours()])]).run();
    expect(onlyOurs).toMatchObject({ filterIgnored: false, reason: "MATCH_FILTER_UNPROVEN" });
    // A foreign row IS proof, and that side of the pair keeps saying so.
    const proven = await reader([page([foreign("a"), ours()])]).run();
    expect(proven).toMatchObject({ filterIgnored: true, reason: "MATCH_UNFILTERED" });
  });
});
