/**
 * The evidence-ranked planner (lib/matching/plan-groups.ts), on fixtures shaped
 * like Meer Niazi's production data (2026-11-07): template series whose links
 * the old matcher crossed, YouTube Shorts with empty captions, and a daily
 * repost with an identical caption.
 */
import { describe, expect, it } from "vitest";
import { captionScore, planGroups, type PlanGroupMeta, type PlanPost } from "../plan-groups";

const NOW = Date.parse("2026-11-07T12:00:00Z");
const at = (iso: string) => Date.parse(iso);

let seq = 0;
function post(over: Partial<PlanPost> & Pick<PlanPost, "id" | "platform" | "postedAt">): PlanPost {
  seq++;
  return {
    platformPostId: `pp-${over.id}`,
    accountId: `acct-${over.platform}`,
    bucket: "deal-1",
    caption: null,
    hash: null,
    hashMissing: false,
    createdAt: at("2026-11-06T00:00:00Z"),
    groupId: null,
    manual: false,
    locked: false,
    ...over,
  };
}

const together = (clusters: string[][], ...ids: string[]) =>
  clusters.some((c) => ids.every((id) => c.includes(id)));
const alone = (clusters: string[][], id: string) => !clusters.some((c) => c.includes(id));
const apart = (clusters: string[][], a: string, b: string) => !clusters.some((c) => c.includes(a) && c.includes(b));

/** Meer's crossed template pairs exactly as the old matcher stored them. */
function meerTemplates(withHashes: boolean): { posts: PlanPost[]; groups: PlanGroupMeta[] } {
  const h = (hex: string) => (withHashes ? hex : null);
  const posts = [
    // Lil Tony / Lucki — stored crossed: G1 = LilTony IG + Lucki TT, G2 = Lucki IG + LilTony TT.
    post({ id: "liltony-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T19:23:00Z"), caption: "Lil Tony fans, does this sound like YOU?\n#liltony #teamilyaipartner", hash: h("ffff0000ffff0000"), groupId: "G1" }),
    post({ id: "liltony-tt", platform: "TIKTOK", postedAt: at("2026-11-05T21:29:00Z"), caption: "Lil Tony fans, does this sound like YOU? #liltony #teamilyaipartner", hash: h("ffff0000ffff0001"), groupId: "G2" }),
    post({ id: "lucki-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T21:13:00Z"), caption: "Lucki fans, is this YOU?\n#lucki #teamilyaipartner", hash: h("0f0f0f0f0f0f0f0f"), groupId: "G2" }),
    post({ id: "lucki-tt", platform: "TIKTOK", postedAt: at("2026-11-05T21:29:00Z"), caption: "Lucki fans, is this YOU? #lucki #teamilyaipartner", hash: h("0f0f0f0f0f0f0f0e"), groupId: "G1" }),
    // The 77-view Short: no caption, no twin within 30 minutes → stays alone.
    post({ id: "yt-77", platform: "YOUTUBE", postedAt: at("2026-11-05T20:13:03Z"), caption: "" }),
    // Travis Scott IG was stored with Rod Wave TT (25 h apart); Travis TT with King Von IG.
    post({ id: "travis-ig", platform: "INSTAGRAM", postedAt: at("2026-11-04T21:05:00Z"), caption: "Travis Scott fans, can YOU relate?\n#travisscott", hash: h("aaaa5555aaaa5555"), groupId: "G3" }),
    post({ id: "rodwave-tt", platform: "TIKTOK", postedAt: at("2026-11-03T19:43:00Z"), caption: "Rod Wave fans, can YOU relate? #rodwave", hash: h("1234123412341234"), groupId: "G3" }),
    post({ id: "travis-tt", platform: "TIKTOK", postedAt: at("2026-11-04T21:17:00Z"), caption: "Travis Scott fans, can YOU relate? #travisscott", hash: h("aaaa5555aaaa5554"), groupId: "G4" }),
    post({ id: "kingvon-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T22:05:00Z"), caption: "King Von fans, can YOU relate?\n#kingvon", hash: h("cccc3333cccc3333"), groupId: "G4" }),
    post({ id: "kingvon-tt", platform: "TIKTOK", postedAt: at("2026-11-06T04:39:00Z"), caption: "King Von fans, can YOU relate? #kingvon", hash: h("cccc3333cccc3332") }),
    // Travis YouTube Short: empty caption, 7 min after the TikTok → joins by time.
    post({ id: "travis-yt", platform: "YOUTUBE", postedAt: at("2026-11-04T21:24:00Z"), caption: "" }),
  ];
  const groups = ["G1", "G2", "G3", "G4"].map((id) => ({ id, closed: false, keepMembers: false }));
  return { posts, groups };
}

describe("planGroups on Meer's template series", () => {
  for (const withHashes of [false, true]) {
    it(`un-crosses every template pair ${withHashes ? "with" : "WITHOUT"} TikTok cover hashes`, () => {
      const { posts, groups } = meerTemplates(withHashes);
      const plan = planGroups({ posts, groups, exclusions: [], now: NOW });
      expect(together(plan.clusters, "liltony-ig", "liltony-tt")).toBe(true);
      expect(together(plan.clusters, "lucki-ig", "lucki-tt")).toBe(true);
      expect(apart(plan.clusters, "liltony-ig", "lucki-tt")).toBe(true);
      expect(apart(plan.clusters, "lucki-ig", "liltony-tt")).toBe(true);
      expect(together(plan.clusters, "travis-ig", "travis-tt", "travis-yt")).toBe(true);
      expect(together(plan.clusters, "kingvon-ig", "kingvon-tt")).toBe(true);
      expect(alone(plan.clusters, "rodwave-tt")).toBe(true);
      expect(alone(plan.clusters, "yt-77")).toBe(true);
    });
  }

  it("is idempotent: planning its own result changes nothing", () => {
    const { posts } = meerTemplates(true);
    const first = planGroups({ posts, groups: meerTemplates(true).groups, exclusions: [], now: NOW });
    const groupOf = new Map<string, string>();
    first.clusters.forEach((c, i) => c.forEach((id) => groupOf.set(id, `N${i}`)));
    const replanned = posts.map((p) => ({ ...p, groupId: groupOf.get(p.id) ?? null }));
    const groups = first.clusters.map((_, i) => ({ id: `N${i}`, closed: false, keepMembers: false }));
    const second = planGroups({ posts: replanned, groups, exclusions: [], now: NOW });
    expect(second.changed).toEqual([]);
    expect(second.counters.clustersChanged).toBe(0);
  });

  it("is deterministic regardless of input order", () => {
    const { posts, groups } = meerTemplates(false);
    const a = planGroups({ posts, groups, exclusions: [], now: NOW });
    const b = planGroups({ posts: [...posts].reverse(), groups: [...groups].reverse(), exclusions: [], now: NOW });
    expect(b.clusters.map((c) => c.join()).sort()).toEqual(a.clusters.map((c) => c.join()).sort());
  });
});

describe("planGroups on a daily repost with an identical caption (meerhustles)", () => {
  it("pairs each day's copies by time and drops the cross-day links", () => {
    const cap = "the AI influencer + Openart method is INSANEE\n.\n.";
    const posts = [
      post({ id: "ig-1304", platform: "INSTAGRAM", postedAt: at("2026-11-07T13:04:00Z"), caption: cap, groupId: "D1" }),
      post({ id: "fb-1304", platform: "FACEBOOK", postedAt: at("2026-11-07T13:04:00Z"), caption: cap, groupId: "D1" }),
      post({ id: "tt-2231", platform: "TIKTOK", postedAt: at("2026-11-07T22:31:00Z"), caption: cap, groupId: "D1" }),
      post({ id: "ig-2222", platform: "INSTAGRAM", postedAt: at("2026-11-07T22:22:00Z"), caption: cap, groupId: "D2" }),
      post({ id: "fb-2222", platform: "FACEBOOK", postedAt: at("2026-11-07T22:22:00Z"), caption: cap, groupId: "D2" }),
      post({ id: "tt-1315", platform: "TIKTOK", postedAt: at("2026-11-07T13:15:00Z"), caption: cap, groupId: "OLD" }),
      post({ id: "ig-1004", platform: "INSTAGRAM", postedAt: at("2026-10-04T15:00:00Z"), caption: cap, groupId: "OLD" }),
    ];
    const groups = ["D1", "D2", "OLD"].map((id) => ({ id, closed: false, keepMembers: false }));
    const plan = planGroups({ posts, groups, exclusions: [], now: NOW });
    expect(together(plan.clusters, "ig-1304", "fb-1304", "tt-1315")).toBe(true);
    expect(together(plan.clusters, "ig-2222", "fb-2222", "tt-2231")).toBe(true);
    expect(apart(plan.clusters, "tt-1315", "ig-1004")).toBe(true); // 33 days apart: a hard rule
    expect(plan.counters.hardRule).toBeGreaterThan(0);
  });
});

describe("planGroups rules", () => {
  it("captionScore: exact/contained = 1, template siblings partial, empty = 0", () => {
    expect(captionScore("lil tony fans, does this sound like you?", "lil tony fans, does this sound like you?")).toBe(1);
    expect(captionScore("lil tony fans, does this sound like you?", "lucki fans, is this you?")).toBeLessThan(0.5);
    expect(captionScore("", "anything")).toBe(0);
  });

  it("links NEITHER when two candidates on one platform score within 0.2 (a missing link beats a crossed one)", () => {
    const posts = [
      post({ id: "ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T21:00:00Z"), caption: "" }),
      post({ id: "tt-a", platform: "TIKTOK", postedAt: at("2026-11-05T21:10:00Z"), caption: "", accountId: "tt1" }),
      post({ id: "tt-b", platform: "TIKTOK", postedAt: at("2026-11-05T21:10:00Z"), caption: "", accountId: "tt2" }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [], now: NOW });
    expect(plan.clusters).toEqual([]);
    expect(plan.counters.ambiguousDropped).toBeGreaterThan(0);
  });

  it("never touches a manual link, a closed group, or a pay-locked post", () => {
    const cap = "same words on both";
    const posts = [
      post({ id: "m-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T10:00:00Z"), caption: "x", groupId: "MAN", manual: true }),
      post({ id: "m-tt", platform: "TIKTOK", postedAt: at("2026-11-02T10:00:00Z"), caption: "y", groupId: "MAN", manual: true }),
      post({ id: "lock-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, locked: true, accountId: "ig2" }),
      post({ id: "free-tt", platform: "TIKTOK", postedAt: at("2026-11-05T12:01:00Z"), caption: cap, accountId: "tt2" }),
    ];
    const plan = planGroups({ posts, groups: [{ id: "MAN", closed: true, keepMembers: false }], exclusions: [], now: NOW });
    expect(plan.changed).not.toContain("m-ig");
    expect(plan.changed).not.toContain("m-tt");
    expect(together(plan.clusters, "m-ig", "m-tt")).toBe(true);
    expect(alone(plan.clusters, "lock-ig")).toBe(true);
  });

  it("a Ripple-published group never loses a member and may gain an open platform", () => {
    const cap = "posted through ripple";
    const posts = [
      post({ id: "r-ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, groupId: "RIP" }),
      post({ id: "r-tt", platform: "TIKTOK", postedAt: at("2026-11-06T20:00:00Z"), caption: "nothing alike", groupId: "RIP" }),
      post({ id: "yt", platform: "YOUTUBE", postedAt: at("2026-11-05T12:05:00Z"), caption: cap }),
    ];
    const plan = planGroups({ posts, groups: [{ id: "RIP", closed: false, keepMembers: true }], exclusions: [], now: NOW });
    expect(together(plan.clusters, "r-ig", "r-tt", "yt")).toBe(true);
  });

  it("honours a human split (MatchExclusion) and a different deal", () => {
    const cap = "identical caption here";
    const posts = [
      post({ id: "a", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:00:00Z"), caption: cap }),
      post({ id: "b", platform: "TIKTOK", postedAt: at("2026-11-05T12:02:00Z"), caption: cap }),
      post({ id: "c", platform: "YOUTUBE", postedAt: at("2026-11-05T12:03:00Z"), caption: cap, bucket: "other-deal" }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [["a", "b"]], now: NOW });
    expect(apart(plan.clusters, "a", "b")).toBe(true);
    expect(alone(plan.clusters, "c")).toBe(true);
  });

  it("collapses provider twins (same platform + post id) into one node", () => {
    const cap = "twin rows one video";
    const posts = [
      post({ id: "tt-row1", platform: "TIKTOK", platformPostId: "741", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, accountId: "pfm" }),
      post({ id: "tt-row2", platform: "TIKTOK", platformPostId: "741", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, accountId: "pfm-twin" }),
      post({ id: "ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:03:00Z"), caption: cap }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [], now: NOW });
    expect(together(plan.clusters, "tt-row1", "tt-row2", "ig")).toBe(true);
  });

  it("clusters YouTube on deal D with both TikTok twins when one has no deal, in either input order", () => {
    const cap = "same video across connections";
    const youtube = post({ id: "yt", platform: "YOUTUBE", postedAt: at("2026-11-05T12:03:00Z"), caption: cap });
    const dealTwin = post({ id: "tt-deal", platform: "TIKTOK", platformPostId: "741", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, accountId: "tt-deal-account" });
    const noDealTwin = { ...dealTwin, id: "tt-no-deal", accountId: "tt-no-deal-account", bucket: null };
    const plans = [
      [youtube, dealTwin, noDealTwin],
      [youtube, noDealTwin, dealTwin],
    ].map((posts) => planGroups({ posts, groups: [], exclusions: [], now: NOW }));
    for (const plan of plans) {
      expect(plan.clusters).toEqual([["tt-deal", "tt-no-deal", "yt"]]);
      expect([...plan.changed].sort()).toEqual(["tt-deal", "tt-no-deal", "yt"]);
    }
    // The diff lists changed posts in input order; compare membership, too.
    expect({ ...plans[1], changed: [...plans[1].changed].sort() }).toEqual({ ...plans[0], changed: [...plans[0].changed].sort() });
  });

  it("freezes twins on different non-null deals with no edges and preserves their current group", () => {
    for (const groupId of [null, "G"]) {
      const cap = "same video across connections";
      const dealTwin = post({ id: "tt-deal", platform: "TIKTOK", platformPostId: "741", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, accountId: "tt-deal-account", groupId });
      const otherDealTwin = { ...dealTwin, id: "tt-other-deal", accountId: "tt-other-account", bucket: "other-deal" };
      const candidate = post({ id: "ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:03:00Z"), caption: cap });
      const partner = post({ id: "yt", platform: "YOUTUBE", postedAt: at("2026-10-25T12:00:00Z"), groupId });
      for (const twins of [[dealTwin, otherDealTwin], [otherDealTwin, dealTwin]]) {
        const posts = [...twins, candidate, ...(groupId ? [partner] : [])];
        const groups = groupId ? [{ id: groupId, closed: false, keepMembers: false }] : [];
        const plan = planGroups({ posts, groups, exclusions: [], now: NOW });
        expect(plan.edges).toEqual([]);
        expect(plan.changed).toEqual([]);
        expect(plan.clusters).toEqual(groupId ? [["tt-deal", "tt-other-deal", "yt"]] : []);
      }
    }
  });

  it("keeps all-no-deal twins in a null bucket so they never pair with a deal node", () => {
    const cap = "same video across connections";
    const twin = post({ id: "tt-1", platform: "TIKTOK", platformPostId: "741", postedAt: at("2026-11-05T12:00:00Z"), caption: cap, bucket: null });
    const posts = [
      twin,
      { ...twin, id: "tt-2", accountId: "tt-other-account" },
      post({ id: "yt-deal", platform: "YOUTUBE", postedAt: at("2026-11-05T12:03:00Z"), caption: cap }),
      post({ id: "ig-no-deal", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:03:00Z"), caption: cap, bucket: null }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [], now: NOW });
    expect(plan.clusters).toEqual([["ig-no-deal", "tt-1", "tt-2"]]);
    expect(alone(plan.clusters, "yt-deal")).toBe(true);
  });

  it("waits for a fresh post's cover hash instead of linking it blind", () => {
    const cap = "fresh video caption";
    const posts = [
      post({ id: "ig", platform: "INSTAGRAM", postedAt: at("2026-11-07T11:55:00Z"), caption: cap }),
      post({ id: "tt", platform: "TIKTOK", postedAt: at("2026-11-07T11:56:00Z"), caption: cap, hashMissing: true, createdAt: NOW - 2 * 60_000 }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [], now: NOW });
    expect(plan.followUp).toBe(true);
    expect(plan.clusters).toEqual([]);
  });

  it("refuses a time-only link beyond 30 minutes and any new link beyond 24 h", () => {
    const posts = [
      post({ id: "ig", platform: "INSTAGRAM", postedAt: at("2026-11-05T12:00:00Z"), caption: "" }),
      post({ id: "tt", platform: "TIKTOK", postedAt: at("2026-11-05T12:40:00Z"), caption: "" }),
      post({ id: "yt", platform: "YOUTUBE", postedAt: at("2026-11-06T13:00:00Z"), caption: "same words" }),
      post({ id: "fb", platform: "FACEBOOK", postedAt: at("2026-11-05T12:00:00Z"), caption: "same words", accountId: "fb" }),
    ];
    const plan = planGroups({ posts, groups: [], exclusions: [], now: NOW });
    expect(apart(plan.clusters, "ig", "tt")).toBe(true);
    expect(apart(plan.clusters, "yt", "fb")).toBe(true);
  });
});
