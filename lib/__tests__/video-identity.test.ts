/**
 * Connected-component video identity (§3 / CP-B) — pure DSU tests.
 *
 * Verifies the union-find resolves the RIGHT components (union/find + path
 * compression), that the result is INDEPENDENT of edge-insertion order, that
 * mixed u:/s:/p: chains collapse into ONE video (the H2 fix the old precedence
 * keying could not express), that orphans stay singletons, earliest-member
 * postedAt selection (ties + nulls), and the adversarial cases (duplicate edges,
 * self-edges, cycle-inducing edges, 10k-row perf). Negative-heavy: distinct
 * edge values must NEVER merge (the pay-once cross-tenant guarantee upstream
 * depends on it).
 */
import { describe, it, expect } from "vitest";
import {
  resolveVideoComponents,
  buildVideoIdentityIndex,
  groupByVideoIdentity,
  type VideoIdentityPost,
  type VideoComponent,
} from "@/lib/video-identity";

/** Sort components deterministically for order-independent comparison. */
function normalize(components: VideoComponent[]): Array<{
  key: string;
  postIds: string[];
  earliest: number | null;
}> {
  return components
    .map((c) => ({
      key: c.key,
      postIds: [...c.postIds].sort(),
      earliest: c.earliestPostedAt ? c.earliestPostedAt.getTime() : null,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

const D = (iso: string) => new Date(iso);

describe("resolveVideoComponents — basics", () => {
  it("returns [] for empty input", () => {
    expect(resolveVideoComponents([])).toEqual([]);
  });

  it("keeps a lone post with no edges as a p:<id> singleton", () => {
    const c = resolveVideoComponents([{ id: "P1", postedAt: D("2026-06-01") }]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe("p:P1");
    expect(c[0].postIds).toEqual(["P1"]);
    expect(c[0].earliestPostedAt).toEqual(D("2026-06-01"));
  });

  it("merges two posts sharing a unifiedVideoId into one u:<uvid> component", () => {
    const c = resolveVideoComponents([
      { id: "P1", unifiedVideoId: "U1" },
      { id: "P2", unifiedVideoId: "U1" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe("u:U1");
    expect(c[0].postIds).toEqual(["P1", "P2"]);
  });

  it("merges two posts sharing a scheduledPostId (no uvid) into one s:<id> component", () => {
    const c = resolveVideoComponents([
      { id: "P1", scheduledPostId: "S1" },
      { id: "P2", scheduledPostId: "S1" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe("s:S1");
    expect(c[0].postIds).toEqual(["P1", "P2"]);
  });
});

describe("resolveVideoComponents — cross-linked u:/s:/p: chains collapse (H2)", () => {
  // The doc's exact example: A carries unifiedVideoId U1 AND scheduledPostId S1;
  // B carries only S1; C carries only U1. Precedence keying split B off (it keyed
  // s:S1 while A,C keyed u:U1); connected components unify all three.
  it("collapses the A{U1,S1} / B{S1} / C{U1} example into ONE component", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", scheduledPostId: "S1" },
      { id: "B", scheduledPostId: "S1" },
      { id: "C", unifiedVideoId: "U1" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].postIds).toEqual(["A", "B", "C"]);
    // Has a unifiedVideoId ⇒ keyed u:, on the lexicographically-min uvid.
    expect(c[0].key).toBe("u:U1");
  });

  it("collapses a PURELY transitive chain A{U1}-B{U1,S1}-C{S1} (A and C never share a value)", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1" },
      { id: "B", unifiedVideoId: "U1", scheduledPostId: "S1" },
      { id: "C", scheduledPostId: "S1" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].postIds).toEqual(["A", "B", "C"]);
  });

  it("does NOT merge posts with DISTINCT uvids and DISTINCT scheds (no false-merge)", () => {
    const c = resolveVideoComponents([
      { id: "P1", unifiedVideoId: "U1", scheduledPostId: "S1" },
      { id: "P2", unifiedVideoId: "U2", scheduledPostId: "S2" },
      { id: "P3" },
    ]);
    // Three separate videos: each keyed by its own edge family (u: wins over s:).
    expect(normalize(c)).toEqual([
      { key: "p:P3", postIds: ["P3"], earliest: null },
      { key: "u:U1", postIds: ["P1"], earliest: null },
      { key: "u:U2", postIds: ["P2"], earliest: null },
    ]);
  });
});

describe("resolveVideoComponents — canonical key selection", () => {
  it("prefers u: over s: over p: and uses the lexicographic MIN of each family", () => {
    // One component (all share S1), carrying uvids {U2,U1} → key u:U1.
    const withUvid = resolveVideoComponents([
      { id: "P1", scheduledPostId: "S1", unifiedVideoId: "U2" },
      { id: "P2", scheduledPostId: "S1", unifiedVideoId: "U1" },
    ]);
    expect(withUvid[0].key).toBe("u:U1");

    // One component (all share S9), no uvid, scheds {S9,S1}... only one sched
    // per post; make two share via a third bridging post.
    const noUvid = resolveVideoComponents([
      { id: "P1", scheduledPostId: "S9" },
      { id: "P2", scheduledPostId: "S9" },
    ]);
    expect(noUvid[0].key).toBe("s:S9");

    // No edges at all: p:<min id>.
    const orphan = resolveVideoComponents([{ id: "Pz" }, { id: "Pa" }]);
    expect(orphan.map((c) => c.key).sort()).toEqual(["p:Pa", "p:Pz"]);
  });

  it("keys a bridged two-sched component on the min scheduledPostId", () => {
    // P1{S2,U-none}, P2{S1}, bridged by P3 that carries BOTH S1 and S2? A post
    // has one sched. Bridge via a shared uvid instead, then confirm s: is NOT
    // used because a uvid exists. So to get a multi-sched no-uvid component we
    // bridge two scheds through a post that shares each — impossible with one
    // sched field. A no-uvid component therefore always has exactly one sched
    // value; assert that invariant holds (key = that sched).
    const c = resolveVideoComponents([
      { id: "P1", scheduledPostId: "S2" },
      { id: "P2", scheduledPostId: "S2" },
      { id: "P3", scheduledPostId: "S2" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe("s:S2");
  });
});

describe("resolveVideoComponents — order independence", () => {
  const edges: VideoIdentityPost[] = [
    { id: "A", unifiedVideoId: "U1", scheduledPostId: "S1", postedAt: D("2026-06-03") },
    { id: "B", scheduledPostId: "S1", postedAt: D("2026-06-01") },
    { id: "C", unifiedVideoId: "U1", postedAt: D("2026-06-05") },
    { id: "D", unifiedVideoId: "U2", postedAt: D("2026-06-02") },
    { id: "E", postedAt: D("2026-06-04") },
  ];

  // Every permutation of the SAME edge set must yield identical components.
  const permutations: VideoIdentityPost[][] = [
    edges,
    [...edges].reverse(),
    [edges[2], edges[0], edges[4], edges[1], edges[3]],
    [edges[4], edges[3], edges[2], edges[1], edges[0]],
    [edges[1], edges[3], edges[0], edges[4], edges[2]],
  ];

  const expected = normalize(resolveVideoComponents(edges));

  it.each(permutations.map((p, i) => [i, p] as const))(
    "permutation %#, same components regardless of input order",
    (_i, perm) => {
      expect(normalize(resolveVideoComponents(perm))).toEqual(expected);
    },
  );

  it("the reference partition is {A,B,C}=u:U1, {D}=u:U2, {E}=p:E", () => {
    expect(expected).toEqual([
      { key: "p:E", postIds: ["E"], earliest: D("2026-06-04").getTime() },
      { key: "u:U1", postIds: ["A", "B", "C"], earliest: D("2026-06-01").getTime() },
      { key: "u:U2", postIds: ["D"], earliest: D("2026-06-02").getTime() },
    ]);
  });
});

describe("resolveVideoComponents — earliest-member postedAt", () => {
  it("selects the earliest non-null instant across the component", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", postedAt: D("2026-06-10T12:00:00Z") },
      { id: "B", unifiedVideoId: "U1", postedAt: D("2026-06-08T00:00:00Z") },
      { id: "C", unifiedVideoId: "U1", postedAt: D("2026-06-09T00:00:00Z") },
    ]);
    expect(c[0].earliestPostedAt).toEqual(D("2026-06-08T00:00:00Z"));
  });

  it("ignores null postedAt members when a dated member exists", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", postedAt: null },
      { id: "B", unifiedVideoId: "U1", postedAt: D("2026-06-08") },
      { id: "C", unifiedVideoId: "U1" }, // undefined postedAt
    ]);
    expect(c[0].earliestPostedAt).toEqual(D("2026-06-08"));
  });

  it("returns null only when EVERY member's postedAt is null/undefined", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", postedAt: null },
      { id: "B", unifiedVideoId: "U1" },
    ]);
    expect(c[0].earliestPostedAt).toBeNull();
  });

  it("returns the shared instant on an exact tie", () => {
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", postedAt: D("2026-06-08T00:00:00Z") },
      { id: "B", unifiedVideoId: "U1", postedAt: D("2026-06-08T00:00:00Z") },
    ]);
    expect(c[0].earliestPostedAt).toEqual(D("2026-06-08T00:00:00Z"));
  });
});

describe("resolveVideoComponents — adversarial", () => {
  it("treats duplicate/repeated edges as no-ops (three posts one uvid → one component)", () => {
    const c = resolveVideoComponents([
      { id: "P1", unifiedVideoId: "U1" },
      { id: "P2", unifiedVideoId: "U1" },
      { id: "P3", unifiedVideoId: "U1" },
    ]);
    expect(c).toHaveLength(1);
    expect(c[0].postIds).toEqual(["P1", "P2", "P3"]);
  });

  it("handles a self-referential value (a lone post carrying a uvid keys u:, not p:)", () => {
    const c = resolveVideoComponents([{ id: "P1", unifiedVideoId: "U1" }]);
    expect(c).toHaveLength(1);
    expect(c[0].key).toBe("u:U1");
    expect(c[0].postIds).toEqual(["P1"]);
  });

  it("resolves a cycle-inducing edge set without infinite-looping (A-B-C-A)", () => {
    // A~B via U1, B~C via S1, C~A via U2 → a cycle. find() must terminate and
    // all three land in one component.
    const c = resolveVideoComponents([
      { id: "A", unifiedVideoId: "U1", scheduledPostId: "S2" }, // shares U2? no
      { id: "B", unifiedVideoId: "U1", scheduledPostId: "S1" },
      { id: "C", unifiedVideoId: "U2", scheduledPostId: "S1" },
      { id: "Aa", unifiedVideoId: "U2", scheduledPostId: "S2" },
    ]);
    // A-B via U1; B-C via S1; C-Aa via U2; Aa-A via S2 → one 4-cycle component.
    expect(c).toHaveLength(1);
    expect(c[0].postIds).toEqual(["A", "Aa", "B", "C"]);
  });

  it("treats empty-string edge values as ABSENT (no accidental merge, no empty key)", () => {
    const c = resolveVideoComponents([
      { id: "P1", unifiedVideoId: "", scheduledPostId: "" },
      { id: "P2", unifiedVideoId: "", scheduledPostId: "" },
    ]);
    expect(normalize(c)).toEqual([
      { key: "p:P1", postIds: ["P1"], earliest: null },
      { key: "p:P2", postIds: ["P2"], earliest: null },
    ]);
  });

  it("10k-row transitive chain resolves to ONE component quickly (perf sanity)", () => {
    // Alternating uvid/sched links each post to the next: a single 10k chain.
    const posts: VideoIdentityPost[] = [];
    const n = 10_000;
    for (let i = 0; i < n; i++) {
      const post: VideoIdentityPost = { id: `P${i}` };
      // link to previous via the shared value carried on the boundary
      if (i > 0) {
        if (i % 2 === 1) post.unifiedVideoId = `U${i}`; // shares U{i} with P{i-1}
        else post.scheduledPostId = `S${i}`; // shares S{i} with P{i-1}
      }
      if (i < n - 1) {
        if ((i + 1) % 2 === 1) post.unifiedVideoId = `U${i + 1}`;
        else post.scheduledPostId = `S${i + 1}`;
      }
      posts.push(post);
    }
    const started = Date.now();
    const c = resolveVideoComponents(posts);
    const elapsedMs = Date.now() - started;
    expect(c).toHaveLength(1);
    expect(c[0].postIds).toHaveLength(n);
    expect(elapsedMs).toBeLessThan(2_000);
  });
});

describe("buildVideoIdentityIndex", () => {
  it("maps every post id to its (shared) component instance", () => {
    const posts: VideoIdentityPost[] = [
      { id: "A", unifiedVideoId: "U1" },
      { id: "B", unifiedVideoId: "U1" },
      { id: "C" },
    ];
    const idx = buildVideoIdentityIndex(posts);
    expect(idx.size).toBe(3);
    expect(idx.get("A")).toBe(idx.get("B")); // same instance
    expect(idx.get("A")!.key).toBe("u:U1");
    expect(idx.get("C")!.key).toBe("p:C");
  });
});

describe("groupByVideoIdentity", () => {
  interface Row {
    id: string;
    uvid: string | null;
    sched: string | null;
    label: string;
  }
  const toPost = (r: Row): VideoIdentityPost => ({
    id: r.id,
    unifiedVideoId: r.uvid,
    scheduledPostId: r.sched,
  });

  it("groups rows sharing a component together and keeps unrelated rows apart", () => {
    const rows: Row[] = [
      { id: "A", uvid: "U1", sched: null, label: "a" },
      { id: "B", uvid: null, sched: "S1", label: "b" },
      { id: "C", uvid: "U1", sched: "S1", label: "c" }, // bridges A and B
      { id: "D", uvid: null, sched: null, label: "d" },
    ];
    const groups = groupByVideoIdentity(rows, toPost);
    expect(groups.size).toBe(2);
    const abc = groups.get("u:U1")!.map((r) => r.label).sort();
    expect(abc).toEqual(["a", "b", "c"]);
    expect(groups.get("p:D")!.map((r) => r.label)).toEqual(["d"]);
  });

  it("DELTA vs uvid-only keying: a scheduledPostId collapses what precedence split", () => {
    // Two posts, no uvid, same scheduledPostId. Old `u:<uvid> ?? s:<postId>`
    // keying → TWO groups (each its own post id). Shared-identity → ONE group.
    const rows: Row[] = [
      { id: "P1", uvid: null, sched: "S1", label: "p1" },
      { id: "P2", uvid: null, sched: "S1", label: "p2" },
    ];
    const groups = groupByVideoIdentity(rows, toPost);
    expect(groups.size).toBe(1);
    expect(groups.get("s:S1")!.map((r) => r.label).sort()).toEqual(["p1", "p2"]);
  });

  it("BYTE-IDENTICAL to uvid-only keying when no scheduledPostId is supplied", () => {
    // Same rows but sched omitted → each unmatched post is its own group, exactly
    // like the pre-CP-B `s:<postId>` fallback (only the key prefix differs, p: vs s:).
    const rows: Row[] = [
      { id: "P1", uvid: null, sched: null, label: "p1" },
      { id: "P2", uvid: "U1", sched: null, label: "p2" },
      { id: "P3", uvid: "U1", sched: null, label: "p3" },
    ];
    const groups = groupByVideoIdentity(rows, toPost);
    expect(groups.size).toBe(2); // {P1}, {P2,P3}
    expect(groups.get("p:P1")!.map((r) => r.label)).toEqual(["p1"]);
    expect(groups.get("u:U1")!.map((r) => r.label).sort()).toEqual(["p2", "p3"]);
  });

  it("preserves first-seen order of component slots (order-sensitive downstream)", () => {
    const rows: Row[] = [
      { id: "B", uvid: null, sched: null, label: "b" },
      { id: "A", uvid: "U1", sched: null, label: "a1" },
      { id: "A2", uvid: "U1", sched: null, label: "a2" },
      { id: "C", uvid: null, sched: null, label: "c" },
    ];
    const groups = groupByVideoIdentity(rows, toPost);
    expect([...groups.keys()]).toEqual(["p:B", "u:U1", "p:C"]);
  });
});
