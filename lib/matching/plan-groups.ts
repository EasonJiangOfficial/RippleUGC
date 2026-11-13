/**
 * lib/matching/plan-groups.ts — the evidence-ranked same-video planner. PURE:
 * no Prisma, no fetch, no clock (the caller passes `now`).
 *
 * Owner, 2026-11-07: "for the post syncing and combining it's still not working
 * properly at least on the coaching side, make sure theyre using the same
 * algorithm and system". Every surface reads cross-platform identity from
 * UnifiedVideoLink, and the matcher wrote wrong links for template series
 * ("Lil Tony fans, does this sound like YOU?" next to "Lucki fans, is this
 * YOU?"): it scored captions yes/no at Jaccard >= 0.2, broke ties by list
 * order, had no maximum time gap, and never re-checked a group. Diagnosis and
 * numbers: the 2026-11-07 grouping design (DESIGN.md, scratchpad grouping/).
 *
 * This planner re-plans the recent window from scratch, ranking every allowed
 * pair by HOW STRONG the evidence is:
 *   score = 2·c + 3·h + t
 *     c = 1.0 for an exact or contained caption, else word Jaccard (0 if empty)
 *     h = max(0, 1 − d/16), cover-hash distance d; never for YouTube (its cover
 *         hash measured useless: d 25-37 against true twins)
 *     t = exp(−gap / 120 min)
 * An existing automatic link gets +0.5 (hysteresis) so a real twin is not
 * dropped for falling just under the creation rules. When a post has two
 * allowed edges to the same platform within 0.2 of each other the planner
 * links NEITHER: a missing link is better than a crossed one.
 *
 * It only PLANS. Nothing here writes; the read-only dry run
 * (scripts/match-recompute-dryrun.ts) prints the plan against production, and
 * a later, verified write path applies it.
 */
import { normalizeCaption, wordSimilarity } from "./caption-match";
import { oneBucket, type Bucket } from "./deal-rule";
import { hammingDistance } from "./utils";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PLAN_WINDOW_DAYS = 30;
export const PLAN_MAX_GROUP_SIZE = 4;
const GAP_LIMIT_MS = 24 * HOUR;
const HASH_GAP_LIMIT_MS = 7 * DAY;
const STRONG_HASH = 3;
const HASH_HIT = 10;
const TIME_ONLY_MS = 30 * MINUTE;
const INCUMBENT_BONUS = 0.5;
const AMBIGUITY_MARGIN = 0.2;
const HASH_PENDING_MS = 10 * MINUTE;

export interface PlanPost {
  id: string;
  platform: string;
  /** Provider id; two rows with the same platform + platformPostId are one post. */
  platformPostId: string;
  accountId: string;
  /** ConnectedAccount.campaignId — the deal bucket (deal-rule.ts). */
  bucket: Bucket;
  caption: string | null;
  /** 16-hex dHash of the cover, or null when missing/failed. */
  hash: string | null;
  /** True when the post is hashable but has no hash row yet. */
  hashMissing: boolean;
  postedAt: number;
  createdAt: number;
  /** Current UnifiedVideo, if any. */
  groupId: string | null;
  /** Current link is manualOverride. */
  manual: boolean;
  /** Any pay/brand-lock flag (manual earnings override, excluded, irrelevant). */
  locked: boolean;
}

export interface PlanGroupMeta {
  id: string;
  /** A labelled or manually curated group: never gains or loses a member. */
  closed: boolean;
  /** A Ripple-published group (UnifiedVideo.videoId): never loses a member. */
  keepMembers: boolean;
}

export interface PlanInput {
  posts: readonly PlanPost[];
  groups: readonly PlanGroupMeta[];
  /** Unordered pairs of post ids a human split apart (MatchExclusion). */
  exclusions: ReadonlyArray<readonly [string, string]>;
  now: number;
}

export interface PlanEdge { a: string; b: string; score: number; gapMs: number; c: number; d: number | null; incumbent: boolean }

export interface PlanResult {
  /** Target clusters (node representative post ids → all member post ids), size ≥ 2. */
  clusters: string[][];
  /** Post ids whose membership would change. */
  changed: string[];
  counters: { clustersChanged: number; linksMoved: number; linksRemoved: number; linksCreated: number; hardRule: number; ambiguousDropped: number };
  /** Some posts await their cover hash; plan again in a few minutes. */
  followUp: boolean;
  /** Every edge considered, best first (for the dry run's explanation). */
  edges: PlanEdge[];
}

interface Node {
  key: string;
  ids: string[];
  platform: string;
  accountIds: Set<string>;
  bucket: Bucket;
  caption: string;
  hash: string | null;
  postedAt: number;
  hashPending: boolean;
  groupId: string | null;
  groupIds: Set<string>;
  frozen: boolean;
  /** A member of a Ripple-published group (its own spread is not ours to judge). */
  kept: boolean;
}

const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** c: 1.0 exact/contained, else word Jaccard; 0 when either side is empty. */
export function captionScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length > 10 && b.length > 10 && (a.includes(b) || b.includes(a))) return 1;
  if (a.length < 5 || b.length < 5) return 0;
  return wordSimilarity(a, b);
}

export function planGroups(input: PlanInput): PlanResult {
  const groupMeta = new Map(input.groups.map((g) => [g.id, g]));
  const excluded = new Set(input.exclusions.map(([a, b]) => pair(a, b)));
  // Provider payloads may disagree. Use the lowest row id for caption/time
  // and the first available hash, with all flags and memberships aggregated.
  const posts = [...input.posts].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  // ── Nodes: provider twins (same platform + platformPostId) collapse. ──
  const byTwin = new Map<string, Node>();
  for (const p of posts) {
    const key = `${p.platform}:${p.platformPostId}`;
    const meta = p.groupId ? groupMeta.get(p.groupId) : undefined;
    const frozen = p.locked || p.manual || !!meta?.closed;
    const existing = byTwin.get(key);
    if (existing) {
      existing.ids.push(p.id);
      existing.accountIds.add(p.accountId);
      existing.frozen ||= frozen;
      existing.kept ||= !!meta?.keepMembers;
      if (p.groupId) existing.groupIds.add(p.groupId);
      existing.groupId ??= p.groupId;
      if (existing.groupIds.size > 1) existing.frozen = true;
      // A no-deal twin does not erase a deal; conflicting deals freeze the node.
      if (p.bucket !== null) {
        if (existing.bucket !== null && existing.bucket !== p.bucket) existing.frozen = true;
        existing.bucket ??= p.bucket;
      }
      existing.hashPending ||= p.hashMissing && input.now - p.createdAt < HASH_PENDING_MS;
      if (!existing.hash && p.hash) existing.hash = p.hash;
      continue;
    }
    byTwin.set(key, {
      key,
      ids: [p.id],
      platform: p.platform,
      accountIds: new Set([p.accountId]),
      bucket: p.bucket,
      caption: normalizeCaption(p.caption),
      hash: p.hash,
      postedAt: p.postedAt,
      hashPending: p.hashMissing && input.now - p.createdAt < HASH_PENDING_MS,
      groupId: p.groupId,
      groupIds: new Set(p.groupId ? [p.groupId] : []),
      frozen,
      kept: !!meta?.keepMembers,
    });
  }
  const nodes = [...byTwin.values()].sort((x, y) => (x.key < y.key ? -1 : 1));
  const nodesByGroup = new Map<string, Node[]>();
  for (const n of nodes) {
    for (const gid of n.groupIds) (nodesByGroup.get(gid) ?? nodesByGroup.set(gid, []).get(gid)!).push(n);
  }
  // A frozen twin pins ALL its groups. Propagate across other twins too.
  const frozenGroups = new Set<string>();
  const frozenQueue = nodes.filter((n) => n.frozen);
  for (let i = 0; i < frozenQueue.length; i++) {
    for (const gid of frozenQueue[i].groupIds) {
      if (frozenGroups.has(gid)) continue;
      frozenGroups.add(gid);
      for (const n of nodesByGroup.get(gid)!) {
        if (!n.frozen) {
          n.frozen = true;
          frozenQueue.push(n);
        }
      }
    }
  }
  const followUp = nodes.some((n) => n.hashPending);

  const isExcluded = (x: Node, y: Node) => x.ids.some((a) => y.ids.some((b) => excluded.has(pair(a, b))));
  const hashDistance = (x: Node, y: Node): number | null =>
    x.hash && y.hash && x.platform !== "YOUTUBE" && y.platform !== "YOUTUBE" ? hammingDistance(x.hash, y.hash) : null;

  // ── Edges ──
  let hardRule = 0;
  const edges: PlanEdge[] = [];
  const ambiguityEdges: PlanEdge[] = [];
  const evidenceScores = new Map<PlanEdge, number>();
  const edgeByPair = new Map<string, PlanEdge>();
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const x = nodes[i], y = nodes[j];
      if (x.platform === y.platform) continue;
      if (x.frozen || y.frozen) continue;
      if ([...x.accountIds].some((id) => y.accountIds.has(id))) continue;
      if (!oneBucket([x.bucket, y.bucket])) continue;
      const incumbent = !!x.groupId && x.groupId === y.groupId;
      const gapMs = Math.abs(x.postedAt - y.postedAt);
      const d = hashDistance(x, y);
      const strongHash = d !== null && d <= STRONG_HASH;
      // Hard rules, for new and existing links alike: a human split, or more
      // than 7 days apart without a near-identical cover.
      if (isExcluded(x, y) || (gapMs > 7 * DAY && !strongHash)) {
        if (incumbent) hardRule++;
        continue;
      }
      const c = captionScore(x.caption, y.caption);
      const h = d === null ? 0 : Math.max(0, 1 - d / 16);
      const t = Math.exp(-gapMs / (120 * MINUTE));
      const evidence = 2 * c + 3 * h + t;
      const score = evidence + (incumbent ? INCUMBENT_BONUS : 0);
      const e: PlanEdge = { a: x.key, b: y.key, score, gapMs, c, d, incumbent };
      evidenceScores.set(e, evidence);
      // Even an incumbent-only candidate may disappear after a write. Keep
      // its evidence in the guard so that removing it cannot resolve a tie.
      ambiguityEdges.push(e);
      if (!incumbent) {
        if (x.hashPending || y.hashPending) continue;
        if (gapMs > (strongHash ? HASH_GAP_LIMIT_MS : GAP_LIMIT_MS)) continue;
        const hashHit = d !== null && d <= HASH_HIT;
        if (!(c >= 0.2 || hashHit || gapMs <= TIME_ONLY_MS)) continue;
      }
      edges.push(e);
      edgeByPair.set(pair(x.key, y.key), e);
    }
  }

  // ── Ambiguity guard: two hard-rule-valid candidates on one platform within
  // the margin keeps NEITHER. Hysteresis must not change ambiguity. ──
  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  const dropped = new Set<PlanEdge>();
  const byNodePlatform = new Map<string, PlanEdge[]>();
  for (const e of ambiguityEdges) {
    for (const [self, other] of [[e.a, e.b], [e.b, e.a]] as const) {
      const k = `${self}→${nodeByKey.get(other)!.platform}`;
      (byNodePlatform.get(k) ?? byNodePlatform.set(k, []).get(k)!).push(e);
    }
  }
  const evidenceScore = (e: PlanEdge) => evidenceScores.get(e)!;
  for (const list of byNodePlatform.values()) {
    if (list.length < 2) continue;
    list.sort((p, q) => evidenceScore(q) - evidenceScore(p));
    if (evidenceScore(list[0]) - evidenceScore(list[1]) < AMBIGUITY_MARGIN) {
      for (const e of list) if (evidenceScore(list[0]) - evidenceScore(e) < AMBIGUITY_MARGIN && edgeByPair.has(pair(e.a, e.b))) dropped.add(e);
    }
  }
  const usable = edges
    .filter((e) => !dropped.has(e))
    .sort((p, q) => q.score - p.score || p.gapMs - q.gapMs || (p.a + p.b < q.a + q.b ? -1 : 1));

  // ── Clusters: frozen rows stay with their current group; a Ripple-published
  // group starts as one cluster that may gain open platforms; every other node
  // starts alone and joins best-edge-first. ──
  const clusterOf = new Map<string, Set<Node>>();
  const seed = (members: Node[]) => {
    const set = new Set(members);
    for (const m of members) clusterOf.set(m.key, set);
  };
  const keptGroups = new Map<string, Node[]>();
  for (const n of nodes) {
    if (!n.frozen && n.groupId && n.kept) (keptGroups.get(n.groupId) ?? keptGroups.set(n.groupId, []).get(n.groupId)!).push(n);
  }
  for (const [, members] of keptGroups) seed(members);
  for (const n of nodes) if (!clusterOf.has(n.key)) seed([n]);

  // Every new pairing must be close in time. A Ripple-published group's own
  // members are deterministic and may span days, so only the newcomer's side
  // is checked against it (its admitted edge already bounds the gap).
  const withinGap = (A: Set<Node>, B: Set<Node>, strong: boolean) => {
    if ([...A, ...B].some((n) => n.kept)) return true;
    for (const x of A) for (const y of B) {
      const gap = Math.abs(x.postedAt - y.postedAt);
      if (gap > (strong ? HASH_GAP_LIMIT_MS : GAP_LIMIT_MS)) {
        const e = edgeByPair.get(pair(x.key, y.key));
        if (!(e?.incumbent && gap <= 7 * DAY)) return false;
      }
    }
    return true;
  };
  // Gaining a kept member can admit an earlier rejected edge. Revisit edges
  // after growth; each successful pass reduces the number of clusters.
  let grew: boolean;
  do {
    grew = false;
    for (const e of usable) {
      const A = clusterOf.get(e.a)!, B = clusterOf.get(e.b)!;
      if (A === B) continue;
      if ([...A].some((n) => n.frozen) || [...B].some((n) => n.frozen)) continue;
      if ([...A].some((x) => x.kept && [...B].some((y) => y.kept && x.groupId !== y.groupId))) continue;
      const platformsA = new Set([...A].map((n) => n.platform));
      if ([...B].some((n) => platformsA.has(n.platform))) continue;
      if (A.size + B.size > PLAN_MAX_GROUP_SIZE) continue;
      if (!oneBucket([...A, ...B].map((n) => n.bucket))) continue;
      if ([...A].some((x) => [...B].some((y) => isExcluded(x, y)))) continue;
      if (!withinGap(A, B, e.d !== null && e.d <= STRONG_HASH)) continue;
      const merged = new Set([...A, ...B]);
      for (const m of merged) clusterOf.set(m.key, merged);
      grew = true;
    }
  } while (grew);

  // ── Diff against the current groups ──
  const seen = new Set<Set<Node>>();
  const clusters: string[][] = [];
  const target = new Map<string, string>(); // post id → canonical cluster key
  // Frozen provider twins can belong to different groups. Emit those groups
  // by row membership, preserving each one rather than joining them by node.
  for (const gid of [...frozenGroups].sort()) {
    const ids = posts.filter((p) => p.groupId === gid).map((p) => p.id);
    for (const id of ids) target.set(id, ids[0]);
    if (ids.length >= 2) clusters.push(ids);
  }
  for (const n of nodes) {
    if (n.frozen) {
      for (const id of n.ids) if (!target.has(id)) target.set(id, `solo:${id}`);
      continue;
    }
    const set = clusterOf.get(n.key)!;
    if (seen.has(set)) continue;
    seen.add(set);
    const ids = [...set].flatMap((m) => m.ids).sort();
    const key = ids[0];
    for (const id of ids) target.set(id, set.size >= 2 ? key : `solo:${id}`);
    if (set.size >= 2) clusters.push(ids);
  }
  // Members that share a current group should share a target cluster and vice versa.
  const changed: string[] = [];
  let linksMoved = 0, linksRemoved = 0, linksCreated = 0;
  for (const p of posts) {
    const sameNow = posts.filter((q) => q.id !== p.id && q.groupId && q.groupId === p.groupId).map((q) => q.id);
    const sameTarget = posts.filter((q) => q.id !== p.id && target.get(q.id) === target.get(p.id)).map((q) => q.id);
    if (sameNow.join() === sameTarget.join()) continue;
    changed.push(p.id);
    const isSoloTarget = target.get(p.id)!.startsWith("solo:");
    if (p.groupId && isSoloTarget) linksRemoved++;
    else if (!p.groupId && !isSoloTarget) linksCreated++;
    else linksMoved++;
  }
  const clustersChanged = new Set(changed.map((id) => target.get(id))).size;
  return {
    clusters,
    changed,
    counters: { clustersChanged, linksMoved, linksRemoved, linksCreated, hardRule, ambiguousDropped: dropped.size },
    followUp,
    edges: [...edges].sort((p, q) => q.score - p.score),
  };
}
