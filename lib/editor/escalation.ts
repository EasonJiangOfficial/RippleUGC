/**
 * THE EDITOR ESCALATION LEDGER — "a human has to look at this post's editing
 * round trip" — and the ONE module allowed to WRITE `EditorEscalation`.
 *
 * ═══ WHY `status` IS A REAL COLUMN ══════════════════════════════════════════
 * V2 has no such column: it derives "still open" from whether the paired
 * `SystemAlert` is unresolved. That is a bug wearing a normalisation costume.
 * `SystemAlert` rows AUTO-RESOLVE (a health check goes green, an aggregation
 * window rolls over, an admin clears the health tab), and the moment one does,
 * a HUMAN's escalation silently disappears from the queue with nobody having
 * decided anything. The two lifecycles are simply not the same lifecycle.
 *
 * So `status` is stored, and only this module writes it. `EditorEscalation` is
 * never closed as a side effect of anything else — not an alert resolving, not
 * the post publishing, not a new editing round starting. A guard test
 * (`lib/editor/__tests__/escalation.test.ts`) scans the whole source tree and
 * fails if any other file calls a write method on the table.
 *
 * ═══ `brandId = NULL` IS A ROUTE, NOT A MISSING FIELD ═══════════════════════
 * NULL means "there is no sponsoring org, so this goes to RIPPLE's admin
 * queue". It is a destination, spelled as an absence.
 *
 * That makes every query on this table three-valued-logic territory:
 *
 *   - An ORG inbox asks `WHERE "brandId" = $org`. NULL rows do not match, and
 *     that is CORRECT — they were never that org's to see.
 *   - The ADMIN queue must therefore add NO `brandId` predicate at all. The
 *     tempting spelling, "everything that is not some org's",
 *     `WHERE "brandId" <> $org`, evaluates to UNKNOWN for NULL and drops
 *     exactly the rows the admin queue exists to show. Same trap on the write
 *     side: an org-fenced `UPDATE ... WHERE "brandId" = $org` can never touch a
 *     platform row, which is why the admin lane has its own function here
 *     rather than a nullable parameter on the org one.
 *
 * ═══ RAISING IS NOT A POST MUTATION, AND NEVER A PUBLISH GATE ═══════════════
 * {@link escalationCreateData} emits `EditorEscalation` columns and nothing
 * else. Raising one does not touch `creativePhase`, `status`, `videoId` or
 * `editedVideoId`, and no publish decision reads this table.
 * `lib/posts/editor-hold.ts` remains the single authority on whether a post is
 * held at an editor; it does not know this module exists and must not learn.
 * An escalation is a message to a human, not a lock on a row.
 */
/**
 * TYPE-ONLY, and it has to stay that way. `components/editor/EscalationInbox.tsx`
 * is a "use client" component that imports this module for the status
 * allowlist, so a VALUE import of `@prisma/client` here would drag the Prisma
 * runtime into the browser bundle. Everything below is either a type or plain
 * data, and {@link isDuplicateEscalation} duck-types the error instead of
 * reaching for `Prisma.PrismaClientKnownRequestError`.
 */
import type { EditorEscalation, Prisma } from "@prisma/client";

// ─── The allowlists (plain Strings in the DB, on purpose) ────────────────────

/**
 * Why the row exists. A String column rather than a Postgres enum, matching
 * `editorState` / `PostRevisionEvent.source`: a fifth reason must not need a
 * migration.
 *
 * `CLAIM_TIMEOUT` / `DELIVERY_TIMEOUT` are raised by the deadline sweep with no
 * human actor; `EDITOR_BLOCKED` / `CREATOR_REPORTED` are raised by a person.
 */
export const ESCALATION_REASONS = [
  "CLAIM_TIMEOUT",
  "DELIVERY_TIMEOUT",
  "EDITOR_BLOCKED",
  "CREATOR_REPORTED",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

/** The exact four values `DebugRequestStatus` already uses. */
export const ESCALATION_STATUSES = [
  "OPEN",
  "IN_PROGRESS",
  "RESOLVED",
  "DISMISSED",
] as const;
export type EscalationStatus = (typeof ESCALATION_STATUSES)[number];

/** Still needs a human. These two are what an inbox badge counts. */
export const LIVE_ESCALATION_STATUSES = ["OPEN", "IN_PROGRESS"] as const;

/** Somebody decided. Both stamp `resolvedAt` / `resolvedByUserId`. */
export const CLOSED_ESCALATION_STATUSES = ["RESOLVED", "DISMISSED"] as const;

/** Matches the `note` / `resolutionNote` @db.Text columns' practical ceiling. */
export const ESCALATION_NOTE_MAX = 2000;

export function isEscalationReason(value: unknown): value is EscalationReason {
  return (
    typeof value === "string" &&
    (ESCALATION_REASONS as readonly string[]).includes(value)
  );
}

export function isEscalationStatus(value: unknown): value is EscalationStatus {
  return (
    typeof value === "string" &&
    (ESCALATION_STATUSES as readonly string[]).includes(value)
  );
}

/** RESOLVED or DISMISSED — the two that end the row's life. */
export function isClosedEscalationStatus(status: string): boolean {
  return (CLOSED_ESCALATION_STATUSES as readonly string[]).includes(status);
}

// ─── Raising ────────────────────────────────────────────────────────────────

export interface RaiseEscalationInput {
  readonly scheduledPostId: string;
  /**
   * The sponsoring org, or NULL to route the row to Ripple's admin queue.
   * REQUIRED (not optional) so a caller has to make the routing decision out
   * loud instead of forgetting the field and silently sending an org's problem
   * to Ripple.
   */
  readonly brandId: string | null;
  readonly reason: EscalationReason;
  /** The editing round this is about; null when it is not about a round. */
  readonly revisionNumber?: number | null;
  /** NULL means THE SWEEP raised it, not a human. Never a system sentinel id. */
  readonly raisedByUserId: string | null;
  readonly note?: string | null;
  /** Idempotency key. Omit for a hand-raised row that has no natural key. */
  readonly dedupeKey?: string | null;
}

/**
 * The dedupe key the deadline sweep writes, e.g.
 * `claim-timeout:post_123:2`. One key per (reason, post, round), so a cron that
 * ticks every ten minutes against a post overdue for a week creates ONE row.
 *
 * `revisionNumber = null` gets the literal `none` rather than a coerced `0`:
 * null is "not about a round", and a round-less escalation must not collide
 * with round 0 if one ever exists.
 */
export function escalationDedupeKey(
  reason: EscalationReason,
  scheduledPostId: string,
  revisionNumber: number | null | undefined,
): string {
  const slug = reason.toLowerCase().replace(/_/g, "-");
  return `${slug}:${scheduledPostId}:${revisionNumber ?? "none"}`;
}

/**
 * The `editorEscalation.create` payload — `EditorEscalation` columns ONLY.
 *
 * `status` is deliberately absent: the DB default `OPEN` is the single place a
 * new row's status is decided, so no caller can mint one pre-closed.
 */
export function escalationCreateData(
  input: RaiseEscalationInput,
): Prisma.EditorEscalationUncheckedCreateInput {
  return {
    scheduledPostId: input.scheduledPostId,
    brandId: input.brandId,
    reason: input.reason,
    revisionNumber: input.revisionNumber ?? null,
    raisedByUserId: input.raisedByUserId,
    note: input.note?.trim().slice(0, ESCALATION_NOTE_MAX) || null,
    dedupeKey: input.dedupeKey || null,
  };
}

/** A P2002 on `EditorEscalation_dedupeKey_key`, and no other unique index. */
export function isDuplicateEscalation(err: unknown): boolean {
  // Duck-typed rather than `instanceof Prisma.PrismaClientKnownRequestError`,
  // for the bundle reason at the top of this file — and it is not a weakening:
  // a real `PrismaClientKnownRequestError` carries `code` and `meta` exactly
  // like the `{ code, meta }` shape a test mock raises, which is why the repo's
  // other P2002 helpers (lib/platform-org.ts) already read it this way.
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  if (code !== "P2002") return false;
  // Postgres surfaces `meta.target` as either the column list or the
  // constraint name, and both spell out `dedupeKey`.
  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  const spelled = Array.isArray(target) ? target.join(",") : String(target ?? "");
  return spelled.includes("dedupeKey");
}

/** The slice of Prisma this module needs. Kept structural so tests can fake it. */
export interface EscalationWriteClient {
  editorEscalation: {
    create(args: {
      data: Prisma.EditorEscalationUncheckedCreateInput;
    }): Promise<EditorEscalation>;
    updateMany(args: {
      where: Prisma.EditorEscalationWhereInput;
      data: Prisma.EditorEscalationUncheckedUpdateInput;
    }): Promise<{ count: number }>;
    findUnique(args: {
      where: Prisma.EditorEscalationWhereUniqueInput;
    }): Promise<EditorEscalation | null>;
  };
}

/**
 * Raise one, idempotently.
 *
 * On a `dedupeKey` collision the EXISTING row is returned UNTOUCHED — not
 * upserted, not reopened. That is the whole point: the sweep re-runs forever,
 * and a re-raise must never undo an admin who already resolved the row. A
 * genuinely new problem needs a new key.
 *
 * Writes to `EditorEscalation` and nothing else. It does not move the post's
 * phase or status, does not touch `videoId` / `editedVideoId`, and creates no
 * publish gate.
 */
export async function raiseEscalation(
  db: EscalationWriteClient,
  input: RaiseEscalationInput,
): Promise<EditorEscalation> {
  const data = escalationCreateData(input);
  try {
    return await db.editorEscalation.create({ data });
  } catch (err) {
    if (!data.dedupeKey || !isDuplicateEscalation(err)) throw err;
    const existing = await db.editorEscalation.findUnique({
      where: { dedupeKey: data.dedupeKey },
    });
    if (!existing) throw err;
    return existing;
  }
}

// ─── Closing (and re-opening) ───────────────────────────────────────────────

export interface EscalationStatusChange {
  readonly status: EscalationStatus;
  /** Whoever pressed the button. Stamped only when the change closes the row. */
  readonly actorUserId: string;
  readonly resolutionNote?: string | null;
}

/**
 * The `editorEscalation.update` payload for a status change.
 *
 * Closing stamps who and when. Re-opening CLEARS all three resolution fields:
 * a row that is open again has no resolution, and leaving a stale
 * `resolvedAt` behind is how "when was this fixed" reports start lying.
 */
export function escalationStatusUpdateData(
  change: EscalationStatusChange,
  now: Date = new Date(),
): Prisma.EditorEscalationUncheckedUpdateInput {
  const closing = isClosedEscalationStatus(change.status);
  return {
    status: change.status,
    resolvedAt: closing ? now : null,
    resolvedByUserId: closing ? change.actorUserId : null,
    resolutionNote: closing
      ? change.resolutionNote?.trim().slice(0, ESCALATION_NOTE_MAX) || null
      : null,
  };
}

async function applyStatus(
  db: EscalationWriteClient,
  id: string,
  where: Prisma.EditorEscalationWhereInput,
  change: EscalationStatusChange,
): Promise<EditorEscalation | null> {
  // updateMany, not update: the tenancy fence lives IN the WHERE, so a
  // mismatched row is a no-op rather than a read-then-write with a gap in it.
  const { count } = await db.editorEscalation.updateMany({
    where,
    data: escalationStatusUpdateData(change),
  });
  if (count === 0) return null;
  return db.editorEscalation.findUnique({ where: { id } });
}

/**
 * ORG lane. Fenced to the org that owns the row, in the WHERE.
 *
 * `brandId = $org` also means a platform row (`brandId IS NULL`) can never be
 * closed from an org inbox, which is correct: those belong to Ripple.
 * Returns null when the id is not this org's, which callers report as 404.
 */
export function setEscalationStatusForOrg(
  db: EscalationWriteClient,
  brandId: string,
  id: string,
  change: EscalationStatusChange,
): Promise<EditorEscalation | null> {
  return applyStatus(db, id, { id, brandId }, change);
}

/**
 * ADMIN lane. Any row, INCLUDING the `brandId IS NULL` platform rows — hence
 * no `brandId` predicate at all. See the three-valued-logic note at the top.
 */
export function setEscalationStatusAsAdmin(
  db: EscalationWriteClient,
  id: string,
  change: EscalationStatusChange,
): Promise<EditorEscalation | null> {
  return applyStatus(db, id, { id }, change);
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** One org's inbox. NULL-brand rows are excluded, and that is correct. */
export function orgEscalationWhere(
  brandId: string,
  status?: EscalationStatus | null,
): Prisma.EditorEscalationWhereInput {
  return { brandId, ...(status ? { status } : {}) };
}

/**
 * `ALL` — every escalation in the product, org-owned and platform alike.
 * `PLATFORM` — only the `brandId IS NULL` rows that have no org to go to.
 */
export type AdminEscalationScope = "ALL" | "PLATFORM";

export function isAdminEscalationScope(
  value: unknown,
): value is AdminEscalationScope {
  return value === "ALL" || value === "PLATFORM";
}

/**
 * The admin queue's WHERE.
 *
 * ⚠️ `ALL` emits NO `brandId` key. Do not "tidy" this into
 * `{ brandId: { not: someOrgId } }` or any other predicate on the column: in
 * SQL every comparison with NULL is UNKNOWN, so the platform rows — the ones
 * that exist precisely because they have nowhere else to go — would vanish
 * from the only queue that shows them.
 */
export function adminEscalationWhere(
  scope: AdminEscalationScope,
  status?: EscalationStatus | null,
): Prisma.EditorEscalationWhereInput {
  return {
    ...(scope === "PLATFORM" ? { brandId: null } : {}),
    ...(status ? { status } : {}),
  };
}

/** Newest first, matching both `(…, createdAt DESC)` indexes. */
export const ESCALATION_ORDER_BY = [
  { createdAt: "desc" },
] as const satisfies readonly Prisma.EditorEscalationOrderByWithRelationInput[];

/** Page size for both inboxes. A queue longer than this is a staffing problem. */
export const ESCALATION_PAGE_SIZE = 200;

/**
 * The columns both inboxes read. Shared so the org route, the admin route and
 * `components/editor/EscalationInbox.tsx` cannot drift into three shapes.
 * MONEY-FREE: no rate, no payout, no balance.
 */
export const ESCALATION_LIST_SELECT = {
  id: true,
  scheduledPostId: true,
  brandId: true,
  reason: true,
  status: true,
  revisionNumber: true,
  raisedByUserId: true,
  note: true,
  createdAt: true,
  resolvedAt: true,
  resolutionNote: true,
  post: {
    select: {
      id: true,
      scheduledAt: true,
      creativePhase: true,
      editorState: true,
      user: { select: { id: true, name: true, email: true } },
    },
  },
} as const satisfies Prisma.EditorEscalationSelect;

/** The JSON one row serialises to (dates become ISO strings over the wire). */
export interface EscalationListItem {
  id: string;
  scheduledPostId: string;
  brandId: string | null;
  reason: string;
  status: string;
  revisionNumber: number | null;
  raisedByUserId: string | null;
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
  post: {
    id: string;
    scheduledAt: string;
    creativePhase: string;
    editorState: string;
    user: { id: string; name: string | null; email: string };
  } | null;
}

/**
 * Zero-filled counts for all four statuses from a `groupBy(["status"])`.
 * Zero-filling matters: an inbox that renders only the keys Postgres returned
 * shows "OPEN 3" one minute and no OPEN row at all the next, which reads as a
 * broken page rather than as an empty queue.
 */
export function escalationCountsByStatus(
  rows: readonly { status: string; _count: { _all: number } }[],
): Record<EscalationStatus, number> {
  const counts = { OPEN: 0, IN_PROGRESS: 0, RESOLVED: 0, DISMISSED: 0 };
  for (const row of rows) {
    if (isEscalationStatus(row.status)) counts[row.status] = row._count._all;
  }
  return counts;
}
