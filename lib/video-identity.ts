/**
 * Connected-component video identity — §3 of the data-integrity program
 * (`docs/plans/data-integrity-program-2026-07.md`, CP-B).
 *
 * THE single grouping authority shared by the pay cycle and the creator-facing
 * earnings ledger, so the two surfaces can never disagree on "which platform
 * posts are the same real-world video". Precedence keying (`u:` → `s:` → `p:`)
 * SPLIT a video when its edges were mixed (post A carries a unifiedVideoId, its
 * scheduled sibling B carries only a scheduledPostId) — codex H2 — and diverged
 * from the video-earnings ledger's own keying (M8). Connected components close
 * both.
 *
 * Identity is resolved as CONNECTED COMPONENTS over the post graph:
 *   - Nodes: platform posts (`PlatformPost`).
 *   - Edges: two posts are the SAME video iff they share a `unifiedVideoId`
 *     (the cross-platform matcher linked them) OR a `scheduledPostId` (they were
 *     published together through one scheduled post, via
 *     `PlatformPost.scheduledPostTargetId → PostTarget.scheduledPostId`).
 *   - TRANSITIVE: A~B by `unifiedVideoId` and B~C by `scheduledPostId` ⇒ A, B, C
 *     are ONE video. Precedence keying could not express this.
 *
 * Canonical key of a component: `u:<min unifiedVideoId>` if the component has
 * any unified id, else `s:<min scheduledPostId>`, else `p:<min post id>`. `min`
 * is the lexicographic minimum, so the key is DETERMINISTIC for a GIVEN edge set
 * — the same edges always yield the same key, independent of input / edge-
 * insertion order.
 *
 * NOT a stable anchor under graph enrichment (codex F1 — corrects an earlier
 * claim that CP-C's `PayClaim` is keyed on this as a stable anchor). The key is
 * stable only for a FIXED edge set; it RE-KEYS as the graph gains edges. A
 * component keyed `s:X` (scheduled-only) re-keys to `u:Y` the moment the async
 * cross-platform matcher adds a unifiedVideoId edge — a higher-precedence key
 * part appears (and even within one precedence lane `min` can shift as members
 * merge in). CP-C therefore MUST reconcile prior claims via ALL component-member
 * anchors (every member post id + every unifiedVideoId + every scheduledPostId
 * in the component — "claim-as-authority", program doc strategy 3a), NOT by
 * canonical-key equality alone: matching on the key would orphan a claim whose
 * component has since re-keyed.
 *
 * Cycle assignment: the component's EARLIEST-member `postedAt` (a straddling
 * video pays once, in the cycle of its earliest member). Null `postedAt` (legacy
 * rows) never wins the earliest slot unless every member is null.
 *
 * PURE — no Prisma, no I/O, no mutation of inputs. Callers project their own
 * rows into `VideoIdentityPost` and consume the components / grouping.
 */

/** One node in the identity graph — a platform post projected to its edges. */
export interface VideoIdentityPost {
  /** Stable unique node id — the `PlatformPost.id`. */
  id: string;
  /**
   * `UnifiedVideoLink.unifiedVideoId` if the cross-platform matcher has linked
   * this post; null/undefined/"" means "not matched" (no unified-video edge).
   */
  unifiedVideoId?: string | null;
  /**
   * `PostTarget.scheduledPostId` reached via `PlatformPost.scheduledPostTargetId`
   * if this post was published through the scheduler; null/undefined/"" means
   * "no scheduled-post edge" (a native post, or a legacy row whose
   * `scheduledPostTargetId` was never captured — see the §3 backfill).
   */
  scheduledPostId?: string | null;
  /** When the post went live on the platform. null when unknown (legacy rows). */
  postedAt?: Date | null;
}

/** One resolved video — a connected component of the post graph. */
export interface VideoComponent {
  /**
   * Deterministic canonical key: `u:<min unifiedVideoId>` ?? `s:<min
   * scheduledPostId>` ?? `p:<min postId>`. STABLE across edge-insertion order
   * and across re-resolution of the same edge set.
   */
  key: string;
  /** Member post ids, ascending (deduped, stable). */
  postIds: string[];
  /**
   * Earliest member `postedAt` — the cycle-assignment timestamp. null ONLY when
   * every member's `postedAt` is null.
   */
  earliestPostedAt: Date | null;
}

/** A non-empty edge value — falsy (null/undefined/"") means "no edge". */
function edgeValue(v: string | null | undefined): string | null {
  return v ? v : null;
}

/**
 * Union-find (disjoint-set) with path compression + union by size. Node ids are
 * opaque strings. Near-linear (inverse-Ackermann) in the number of union/find
 * operations — the 10k-row close stays trivially fast.
 */
class DisjointSet {
  private readonly parent = new Map<string, string>();
  private readonly size = new Map<string, number>();

  add(x: string): void {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      this.size.set(x, 1);
    }
  }

  find(x: string): string {
    // First walk to the root...
    let root = x;
    let hop = this.parent.get(root);
    while (hop !== undefined && hop !== root) {
      root = hop;
      hop = this.parent.get(root);
    }
    // ...then compress the path so every node on it points straight at the root.
    let cur = x;
    let next = this.parent.get(cur);
    while (next !== undefined && next !== cur && cur !== root) {
      this.parent.set(cur, root);
      cur = next;
      next = this.parent.get(cur);
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return; // already merged — duplicate/cycle-inducing edges are no-ops
    const sa = this.size.get(ra) ?? 1;
    const sb = this.size.get(rb) ?? 1;
    // Attach the smaller tree under the larger to keep trees shallow.
    const [big, small] = sa >= sb ? [ra, rb] : [rb, ra];
    this.parent.set(small, big);
    this.size.set(big, sa + sb);
  }
}

/** Union every post that shares a (non-empty) value under `get` with the first
 *  post seen carrying that value. O(n). */
function unionBySharedValue(
  dsu: DisjointSet,
  posts: readonly VideoIdentityPost[],
  get: (p: VideoIdentityPost) => string | null | undefined,
): void {
  const anchorByValue = new Map<string, string>();
  for (const p of posts) {
    const value = edgeValue(get(p));
    if (value === null) continue;
    const anchor = anchorByValue.get(value);
    if (anchor === undefined) {
      anchorByValue.set(value, p.id);
    } else {
      dsu.union(anchor, p.id);
    }
  }
}

/** Lexicographic minimum of a non-empty string list. */
function minString(values: readonly string[]): string {
  let min = values[0];
  for (let i = 1; i < values.length; i++) {
    if (values[i] < min) min = values[i];
  }
  return min;
}

/** The earlier of two possibly-null instants; null only when both are null. */
function earlier(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

/**
 * Resolve the posts into connected-component videos.
 *
 * Deterministic: the returned components are sorted by canonical key ascending,
 * each component's `postIds` are ascending, and the result depends ONLY on the
 * set of edges, never on input order. Pure — inputs are never mutated.
 */
export function resolveVideoComponents(
  posts: readonly VideoIdentityPost[],
): VideoComponent[] {
  const dsu = new DisjointSet();
  for (const p of posts) dsu.add(p.id);

  // Two edge families: shared unifiedVideoId, shared scheduledPostId.
  unionBySharedValue(dsu, posts, (p) => p.unifiedVideoId);
  unionBySharedValue(dsu, posts, (p) => p.scheduledPostId);

  // Accumulate each component's members + candidate key parts + earliest instant.
  interface Acc {
    ids: Set<string>;
    uvids: Set<string>;
    scheds: Set<string>;
    earliest: Date | null;
  }
  const byRoot = new Map<string, Acc>();
  for (const p of posts) {
    const root = dsu.find(p.id);
    let acc = byRoot.get(root);
    if (acc === undefined) {
      acc = { ids: new Set(), uvids: new Set(), scheds: new Set(), earliest: null };
      byRoot.set(root, acc);
    }
    acc.ids.add(p.id);
    const uvid = edgeValue(p.unifiedVideoId);
    if (uvid !== null) acc.uvids.add(uvid);
    const sched = edgeValue(p.scheduledPostId);
    if (sched !== null) acc.scheds.add(sched);
    acc.earliest = earlier(acc.earliest, p.postedAt ?? null);
  }

  const components: VideoComponent[] = [];
  for (const acc of byRoot.values()) {
    const ids = [...acc.ids].sort();
    const uvids = [...acc.uvids];
    const scheds = [...acc.scheds];
    const key =
      uvids.length > 0
        ? `u:${minString(uvids)}`
        : scheds.length > 0
          ? `s:${minString(scheds)}`
          : `p:${minString(ids)}`;
    components.push({ key, postIds: ids, earliestPostedAt: acc.earliest });
  }

  components.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return components;
}

/**
 * Map every post id to its resolved `VideoComponent` (each component instance is
 * shared by all of its members). Convenience over `resolveVideoComponents` for
 * callers that need per-post lookup.
 */
export function buildVideoIdentityIndex(
  posts: readonly VideoIdentityPost[],
): Map<string, VideoComponent> {
  const components = resolveVideoComponents(posts);
  const index = new Map<string, VideoComponent>();
  for (const component of components) {
    for (const id of component.postIds) index.set(id, component);
  }
  return index;
}

/**
 * Group arbitrary rows by their connected-component video identity, keyed by the
 * component's canonical key.
 *
 * The returned Map is built in FIRST-SEEN row order (the first row of each
 * component establishes that component's slot), so a caller whose downstream
 * math is order-sensitive (e.g. a largest-remainder cents split) sees the same
 * ordering it did before it delegated grouping here. Pure — `rows` and the
 * projected posts are never mutated.
 */
export function groupByVideoIdentity<T>(
  rows: readonly T[],
  toPost: (row: T) => VideoIdentityPost,
): Map<string, T[]> {
  const posts = rows.map(toPost);
  const index = buildVideoIdentityIndex(posts);
  const groups = new Map<string, T[]>();
  rows.forEach((row, i) => {
    const component = index.get(posts[i].id);
    // Every projected post was add()-ed, so the index always has it; the ?? is
    // an unreachable defensive fallback that keeps a singleton on its own.
    const key = component?.key ?? `p:${posts[i].id}`;
    const list = groups.get(key);
    if (list === undefined) {
      groups.set(key, [row]);
    } else {
      list.push(row);
    }
  });
  return groups;
}
