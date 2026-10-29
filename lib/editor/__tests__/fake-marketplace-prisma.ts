/**
 * In-memory fake Prisma client covering the editing-marketplace model surface
 * (`editRequest`, `editRequestAsset`, `editorProfile`, `editorEarning`,
 * `brandTeamMember`, `user`) COMPOSED with the credit fake from
 * lib/credits/__tests__/fake-prisma.ts.
 *
 * NOT a test file itself (no `.test.` in the name) — a shared helper.
 *
 * ═══ WHY IT IS COMPOSED WITH THE CREDIT FAKE, NOT MOCKED ALONGSIDE IT ══════
 * `createEditRequest` charges inside the SAME transaction that creates the
 * request, and the Q14 sweep refunds through the REAL `refundCredits` (per the
 * spec: do not hand-roll a refund). If the credit half were `vi.fn()`-mocked,
 * the two properties that matter most here would be untestable:
 *
 *   - "a retried timeout sweep refunds ONCE" would only prove a spy was called
 *     once, not that the LEDGER's per-reference bound holds; and
 *   - "a LITE user never reaches a credit check" would prove nothing about the
 *     real order of checks inside `debitCreditsInTx`.
 *
 * So the genuine credit engine runs against the genuine credit fake, and the
 * assertions are about LEDGER STATE and BALANCES, not about call counts.
 *
 * ═══ THE THREE PROPERTIES THAT MAKE A FAKE-PRISMA TEST NON-VACUOUS ═════════
 * Copied deliberately from the credit/escrow fakes — read these before writing a
 * marketplace test, because a fake lacking them lets a test pass while asserting
 * nothing about the real `where` clause:
 *
 *   1. `updateMany` is a GENERIC, FIELD-BY-FIELD GUARDED update. EVERY key in
 *      `where` must match the CURRENT row or the call returns `{ count: 0 }` and
 *      writes NOTHING. This is what makes the production claim CAS
 *      (`WHERE id=? AND status='AVAILABLE' AND editorUserId IS NULL AND <scope>`)
 *      genuinely testable: delete `editorUserId: null` from the predicate and the
 *      two-simultaneous-claims test goes RED. Operators supported: plain
 *      equality, `null`, `{ lte }`, `{ lt }`, `{ gte }`, `{ in }`, `{ notIn }`,
 *      `{ not }`.
 *   2. UNIQUE CONSTRAINTS ARE REAL. A duplicate `EditorEarning.editRequestId` or
 *      `EditorProfile.userId` throws a `Prisma.PrismaClientKnownRequestError`
 *      with `code: "P2002"` — the shape `recordEditorEarningInTx` matches. A fake
 *      that returned success would make the "an editor is never paid twice"
 *      assertion meaningless.
 *   3. READS RETURN COPIES. Every read returns a fresh shallow clone, so a
 *      caller can never mutate the store by mutating a returned object (which
 *      would let a broken CAS look correct).
 */
import { Prisma } from "@prisma/client";
import { vi } from "vitest";
import { createFakePrisma as createFakeCreditPrisma } from "@/lib/credits/__tests__/fake-prisma";

// Model Discord membership at the transport boundary, not the onboarding gate.
// Only seeded identities are members; no fixture can make a provider request.
const discordFixtures = vi.hoisted(() => ({ members: new Set<string>(), nextId: 0 }));
vi.mock("@/lib/discord/rest", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/discord/rest")>(),
  fetchGuildMember: async (_token: string, _guild: string, discordUserId: string) =>
    discordFixtures.members.has(discordUserId)
      ? { ok: true, value: { user: { id: discordUserId } } }
      : { ok: false, failure: { kind: "not_found", message: "Synthetic member not in guild" } },
}));
type EditorOnboardingFixture = {
  destination?: boolean;
  taxForm?: boolean;
  discord?: "member" | "not_linked" | "not_in_guild";
};

export interface FakeEditRequestRow {
  id: string;
  creatorUserId: string;
  brandId: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  title: string | null;
  caption: string | null;
  notes: string | null;
  status: string;
  editorUserId: string | null;
  claimedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  deliveredAssetPath: string | null;
  deliveryNote: string | null;
  reclaimCount: number;
  creditsCharged: number;
  videoCount: number;
  deliveredVideoCount: number;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  refundedAt: Date | null;
  /** The planner row this request was raised FROM (composer Plan path). */
  scheduledPostId: string | null;
  /** The creator's consent to an automated first pass. DEFAULT false. */
  autoEdit: boolean;
  /** PENDING | RUNNING | COMPLETE | FAILED | SKIPPED, or null. */
  autoEditStage: string | null;
  /**
   * Was this request's edit paid for by the FREE TRIAL? Stamped at submit from
   * `isTrialFunded(creator)` and never updated. Mirrors the column default
   * (`false`) so a test that omits it exercises the same not-subsidised state a
   * real insert would produce — and so the subsidy total can never be inflated
   * by a fake that defaulted the other way.
   */
  trialSubsidised: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface FakeEditorProfileRow {
  id: string;
  userId: string;
  globalScope: boolean;
  active: boolean;
  /** The editor's opt-out for the batched "new jobs waiting" digest email.
   *  Mirrors the column default (true) so a test that omits it exercises the
   *  same opted-IN state a real insert would produce. */
  emailOnNewJobs: boolean;
  /** NULL ⇒ a self-serve applicant awaiting manual approval; may claim nothing.
   *  Distinct from `active: false`, which is a REVOCATION. */
  approvedAt: Date | null;
  grantedByUserId: string | null;
  grantedAt: Date;
  /** The self-serve application answers (owner, 2026-08-15). NULL ⇒ an editor
   *  an admin added directly, who never filled a form in. */
  applicationAnswers: unknown | null;
  /** Promoted out of the blob by `registerSelfServeEditor`, never separately. */
  portfolioUrl: string | null;
  weeklyVideoCapacity: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The planner row an EditRequest may have been raised from. Present ONLY so the
 * `scheduledPost: { select: { scheduledAt } }` join that carries the creator's
 * intended publish instant (owner, 2026-08-08) resolves to a real value rather
 * than silently to `undefined` — which would let "the board shows the scheduled
 * time" pass while the join was broken.
 */
export interface FakeScheduledPostRow {
  referenceVideoId?: string | null;
  publishTransport?: string | null;
  status?: string;
  userId?: string;
  creativePhase?: string;
  editedByUserId?: string | null;
  editorState?: string | null;
  editorHandOffNote?: string | null;
  description?: string | null;
  /** The named job's clocks (lib/posts/editor-hold.ts). */
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  id: string;
  scheduledAt: Date | null;
  /**
   * The creator's `PostEditAsset` rows on this post — the OTHER table that
   * holds "the material the creator handed over". `uploadedAt: null` is an
   * abandoned presign and is NOT offered to an editor, so it is stored rather
   * than pre-filtered: the read model applies the filter and the fake has to
   * be able to prove it does.
   */
  editAssets: Array<{ uploadedAt: Date | null }>;
}

export interface FakeEditorEarningRow {
  id: string;
  editorUserId: string;
  editRequestId: string;
  amountCents: number;
  currency: string;
  rateVersion: number;
  /** RECORDED | PAID | FAILED | FORFEITED — CHECK-bounded, mirrored below. */
  status: string;
  /**
   * ─── THE FORFEIT TRAIL (2026-08-15) ────────────────────────────────────
   * NULL on every live row. Also the PREDICATE of the partial unique index that
   * replaced the plain `@unique` on `editRequestId` — which is why this fake
   * has to model it rather than treat it as an inert column: "a request may
   * carry many accruals but at most one LIVE one" is the single constraint the
   * whole pay lifecycle rests on, and a fake that let two live rows coexist
   * would make every assertion about it vacuous.
   */
  forfeitedAt: Date | null;
  forfeitReason: string | null;
  forfeitedByUserId: string | null;
  paidAt: Date | null;
  payoutProviderId: string | null;
  recordedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** One remake round the creator asked for — see `model EditRequestRevision`. */
export interface FakeEditRequestRevisionRow {
  id: string;
  editRequestId: string;
  revisionNumber: number;
  note: string;
  requestedByUserId: string;
  supersededAssetPath: string | null;
  supersededAssetPaths: Array<{ index: number; assetPath: string }> | null;
  createdAt: Date;
}

/** One reasoned exit or objection — see `model EditRequestIssue`. */
export interface FakeEditRequestIssueRow {
  id: string;
  editRequestId: string;
  kind: string;
  actorUserId: string;
  reasonCode: string;
  reasonNote: string | null;
  createdAt: Date;
}

export interface FakeUserRow {
  id: string;
  plan: string;
  adminRole: string | null;
  isPlatformOrg: boolean;
  role: string;
  brandId: string | null;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  /** Display name — every marketplace email greets by first name. */
  name: string | null;
  /** Org display name when this row is a brand/community. */
  brandName: string | null;
  /**
   * Org flag. Default TRUE mirrors the column. A fake that defaulted false
   * would make every seated-editor claim look restricted.
   */
  editorsMayWorkOutside: boolean;
  /** `null` ⇒ this user has no address and can never be mailed. */
  email: string | null;
  /** Written by the Resend webhook. Anything but "ok"/null is SUPPRESSED, and
   *  the send layer must refuse before it ever reaches the outbox. */
  emailDeliveryStatus: string | null;
  /** The billing anchor `remainingMonthlyEdits` counts the month from. */
  createdAt: Date;
}

export interface FakeBrandTeamMemberRow {
  id: string;
  brandId: string;
  userId: string;
  role: string;
  invitedAt: Date;
}

/**
 * ═══ ADDED FOR THE ONBOARDING GATE (v2/editor-discord-join) ════════════════
 * `claimEditRequest` now reads `getEditorPayoutAccountView` +
 * `getEditorTaxFormStatus` (see lib/editor/onboarding.ts) before it will let
 * an editor claim anything. `seedEditor` defaults every seeded editor to
 * FULLY ONBOARDED (paypal + tax on file) below — see its `onboarded` option —
 * so this is additive: every pre-existing test that calls `seedEditor` without
 * knowing this gate exists keeps passing, and only a test that explicitly
 * seeds `{ onboarded: false }` (or answers/upload individually) exercises the
 * refusal.
 */
export interface FakeEditorPayoutAccountRow {
  id: string;
  userId: string;
  paypalEmailMasked: string;
  version: number;
  usPerson: boolean | null;
  updatedAt: Date;
}

export interface FakeEditorTaxFormRow {
  id: string;
  userId: string;
  formType: string;
  status: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: Date | null;
  supersededAt: Date | null;
  createdAt: Date;
}

function p2002(target: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on the fields: (\`${target}\`)`,
    { code: "P2002", clientVersion: "test", meta: { target: [target] } },
  );
}

/**
 * THE guarded matcher — property (1) above. Returns false unless EVERY key in
 * `where` matches the row. An unsupported operator THROWS rather than silently
 * matching, so a new predicate shape can never quietly weaken a test.
 */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    const actual = row[key];

    if (expected === null) {
      if (actual !== null && actual !== undefined) return false;
      continue;
    }

    if (
      typeof expected === "object" &&
      !(expected instanceof Date) &&
      !Array.isArray(expected)
    ) {
      const op = expected as Record<string, unknown>;
      const keys = Object.keys(op);
      for (const k of keys) {
        const v = op[k];
        switch (k) {
          case "lte":
            if (!(toTime(actual) <= toTime(v))) return false;
            break;
          case "lt":
            if (!(toTime(actual) < toTime(v))) return false;
            break;
          case "gte":
            if (!(toTime(actual) >= toTime(v))) return false;
            break;
          case "gt":
            if (!(toTime(actual) > toTime(v))) return false;
            break;
          case "in":
            if (!(v as unknown[]).includes(actual)) return false;
            break;
          case "notIn":
            if ((v as unknown[]).includes(actual)) return false;
            break;
          case "not":
            if (v === null) {
              if (actual === null || actual === undefined) return false;
            } else if (actual === v) {
              return false;
            }
            break;
          default:
            throw new Error(
              `fake-marketplace-prisma: unsupported operator "${k}" on field "${key}". ` +
                `Add it to matches() — do NOT let it match silently.`,
            );
        }
      }
      continue;
    }

    if (expected instanceof Date) {
      if (toTime(actual) !== toTime(expected)) return false;
      continue;
    }

    if (actual !== expected) return false;
  }
  return true;
}

function toTime(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  if (v === null || v === undefined) return NaN;
  return NaN;
}

export function createFakeMarketplacePrisma() {
  const credits = createFakeCreditPrisma();
  /**
   * The credit fake's delegates, viewed structurally so they can be re-mounted on
   * the merged client. ONE contained cast, exactly like the credit fake's own
   * `tx` cast — not a claim that either object satisfies the whole Prisma client.
   */
  const creditDelegates = credits.client as unknown as Record<string, unknown>;

  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_${idCounter}`;
  };

  const editRequests = new Map<string, FakeEditRequestRow>();
  const editRequestDeliveries = new Map<string, { editRequestId: string; index: number; assetPath: string; deliveredAt: Date }>();
  const editRequestAssets = new Map<string, Record<string, unknown>>();
  const scheduledPosts = new Map<string, FakeScheduledPostRow>();
  const outboxRows = new Map<string, Record<string, unknown>>();
  const outboxByKey = new Map<string, Record<string, unknown>>();
  const editorProfiles = new Map<string, FakeEditorProfileRow>();
  const profilesByUser = new Map<string, string>();
  const editorEarnings = new Map<string, FakeEditorEarningRow>();
  const earningsByRequest = new Map<string, string>();
  const editRequestIssues = new Map<string, FakeEditRequestIssueRow>();
  const editRequestRevisions = new Map<string, FakeEditRequestRevisionRow>();
  const users = new Map<string, FakeUserRow>();
  const editorDiscordIds = new Map<string, string | null>();
  const teamMembers = new Map<string, FakeBrandTeamMemberRow>();
  const editorAssignments = new Map<string, { id: string; brandId: string; editorUserId: string; creatorUserId: string }>();
  const orgChargeSettings = new Map<string, { id: string; editorUserId: string; brandId: string; creditsPerVideoCents: number; usdCentsPerVideo: number }>();
  const orgChargeVideoRates = new Map<string, { id: string; editorUserId: string; scheduledPostId: string; creditsPerVideoCents: number; usdCentsPerVideo: number }>();
  const editorPayoutAccounts = new Map<string, FakeEditorPayoutAccountRow>();
  const editorTaxForms = new Map<string, FakeEditorTaxFormRow>();

  /**
   * Resolve the RELATION keys a `select` asked for.
   *
   * ⚠️ ONLY the keys explicitly requested are attached. A fake that eagerly
   * attached every relation would let production code read `row.scheduledPost`
   * without selecting it and still pass here, while real Prisma returns
   * `undefined` — the class of bug where a test proves the opposite of
   * production. Unrecognised relation keys are IGNORED rather than thrown on,
   * because `select` also carries scalar keys.
   */
  function hydrate(
    row: FakeEditRequestRow,
    select?: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = { ...row };
    if (!select) return out;
    if (select.creator) {
      const u = row.creatorUserId ? users.get(row.creatorUserId) : undefined;
      out.creator = u ? { name: u.name } : null;
    }
    if (select.deliveries) {
      out.deliveries = [...editRequestDeliveries.values()]
        .filter((delivery) => delivery.editRequestId === row.id)
        .sort((a, b) => a.index - b.index).map((delivery) => ({ ...delivery }));
    }
    if (select.editor) {
      const u = row.editorUserId ? users.get(row.editorUserId) : undefined;
      out.editor = u ? { name: u.name } : null;
    }
    if (select.scheduledPost) {
      const p = row.scheduledPostId ? scheduledPosts.get(row.scheduledPostId) : undefined;
      const nested = (select.scheduledPost as { select?: Record<string, unknown> })
        .select;
      out.scheduledPost = p
        ? {
            scheduledAt: p.scheduledAt,
            // The FILTERED relation count, mirroring
            // `_count: { select: { editAssets: { where: { uploadedAt: { not: null } } } } }`.
            // An unconfirmed upload must not be counted — see FakeScheduledPostRow.
            ...(nested?._count
              ? {
                  _count: {
                    editAssets: p.editAssets.filter((a) => a.uploadedAt !== null)
                      .length,
                  },
                }
              : {}),
          }
        : null;
    }
    if (select._count) {
      let assets = 0;
      for (const a of editRequestAssets.values()) {
        if ((a as { editRequestId?: string }).editRequestId === row.id) assets += 1;
      }
      out._count = { assets };
    }
    return out;
  }

  const editRequest = {
    async create({ data }: { data: Record<string, unknown> }) {
      const now = new Date();
      const nested = data.assets as { create?: Record<string, unknown>[] } | undefined;
      const row: FakeEditRequestRow = {
        id: (data.id as string) ?? nextId("er"),
        creatorUserId: data.creatorUserId as string,
        brandId: (data.brandId as string | null) ?? null,
        campaignId: (data.campaignId as string | null) ?? null,
        referenceVideoId: data.referenceVideoId as string,
        referenceVideoType: (data.referenceVideoType as string | null) ?? null,
        referenceVideoSnapshot: data.referenceVideoSnapshot ?? null,
        title: (data.title as string | null) ?? null,
        caption: (data.caption as string | null) ?? null,
        notes: (data.notes as string | null) ?? null,
        status: (data.status as string) ?? "AVAILABLE",
        editorUserId: (data.editorUserId as string | null) ?? null,
        claimedAt: (data.claimedAt as Date | null) ?? null,
        deliveredAt: null,
        cancelledAt: null,
        cancelReason: null,
        deliveredAssetPath: null,
        deliveryNote: null,
        reclaimCount: (data.reclaimCount as number) ?? 0,
        creditsCharged: (data.creditsCharged as number) ?? 0,
        videoCount: (data.videoCount as number) ?? 1,
        deliveredVideoCount: (data.deliveredVideoCount as number) ?? 0,
        claimDeadlineAt: (data.claimDeadlineAt as Date) ?? now,
        deliveryDeadlineAt: (data.deliveryDeadlineAt as Date | null) ?? null,
        refundedAt: null,
        scheduledPostId: (data.scheduledPostId as string | null) ?? null,
        // Mirrors the column defaults EXACTLY — `autoEdit` defaults to false and
        // `autoEditStage` to null, so a test that omits them exercises the same
        // OFF state a real insert would produce. Coercing to `Boolean(...)`
        // here instead would hide a caller passing a truthy non-boolean.
        autoEdit: (data.autoEdit as boolean | undefined) ?? false,
        autoEditStage: (data.autoEditStage as string | null | undefined) ?? null,
        // Same discipline: mirrors the column default (`false`), and is NOT
        // coerced with `Boolean(...)` so a caller writing a truthy non-boolean
        // shows up rather than being laundered into a subsidy count.
        trialSubsidised: (data.trialSubsidised as boolean | undefined) ?? false,
        createdAt: now,
        updatedAt: now,
      };
      // The DB's NOT NULL + non-blank CHECK on referenceVideoId, mirrored so a
      // test cannot "pass" by writing a request the real database would reject.
      if (!row.referenceVideoId || row.referenceVideoId.trim() === "") {
        throw new Error(
          'fake: null value in column "referenceVideoId" violates not-null constraint',
        );
      }
      // `EditRequest_autoEdit_stage_coherent`, mirrored. Consent and state
      // cannot disagree in the real database, so a test must not be able to
      // write a row where they do — that would let "the toggle defaults OFF"
      // pass while a stage was silently being queued.
      if (row.autoEdit ? row.autoEditStage === null : row.autoEditStage !== null) {
        throw new Error(
          'fake: new row violates check constraint "EditRequest_autoEdit_stage_coherent"',
        );
      }
      if (editRequests.has(row.id)) throw p2002("EditRequest_id_key");
      editRequests.set(row.id, row);
      for (const a of nested?.create ?? []) {
        const id = nextId("era");
        editRequestAssets.set(id, { id, editRequestId: row.id, ...a });
      }
      return { ...row };
    },
    async findUnique({
      where,
      select,
    }: {
      where: { id: string };
      select?: Record<string, unknown>;
    }) {
      const row = editRequests.get(where.id);
      return row ? hydrate(row, select) : null;
    },
    async findFirst({
      where,
      select,
    }: {
      where: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) {
      for (const row of editRequests.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) {
          return hydrate(row, select);
        }
      }
      return null;
    },
    async findMany({
      where = {},
      select,
      take,
    }: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
      orderBy?: unknown;
      take?: number;
    } = {}) {
      const out: Record<string, unknown>[] = [];
      for (const row of editRequests.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) {
          out.push(hydrate(row, select));
        }
      }
      return typeof take === "number" ? out.slice(0, take) : out;
    },
    async count({ where = {} }: { where?: Record<string, unknown> } = {}) {
      let n = 0;
      for (const row of editRequests.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) n += 1;
      }
      return n;
    },
    /** PROPERTY (1): generic, field-by-field guarded CAS. */
    async updateMany({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      let count = 0;
      for (const row of editRequests.values()) {
        if (!matches(row as unknown as Record<string, unknown>, where)) continue;
        Object.assign(row, data, { updatedAt: new Date() });
        count += 1;
      }
      return { count };
    },
  };

  const editorProfile = {
    async findUnique({ where }: { where: { userId: string } }) {
      const id = profilesByUser.get(where.userId);
      return id ? { ...editorProfiles.get(id)! } : null;
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeEditorProfileRow[] = [];
      for (const row of editorProfiles.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async create({ data }: { data: Record<string, unknown> }) {
      const userId = data.userId as string;
      // PROPERTY (2): the unique constraint is REAL.
      if (profilesByUser.has(userId)) throw p2002("EditorProfile_userId_key");
      const now = new Date();
      const row: FakeEditorProfileRow = {
        id: nextId("ep"),
        userId,
        // Mirrors the COLUMN default, which flipped to TRUE on 2026-08-11
        // ("all the editors on the platform should be already included in
        // general for Ripple"). A fake that kept the old false would let a test
        // pass while production put the editor in a different pool.
        globalScope: (data.globalScope as boolean) ?? true,
        active: (data.active as boolean) ?? true,
        approvedAt: (data.approvedAt as Date | null | undefined) ?? null,
        emailOnNewJobs: (data.emailOnNewJobs as boolean | undefined) ?? true,
        grantedByUserId: (data.grantedByUserId as string | null) ?? null,
        grantedAt: now,
        // Mirrors the NULLABLE, NO-DEFAULT columns. An admin-direct grant
        // passes none of these and the row reads null — which is the truth,
        // not missing data.
        applicationAnswers: data.applicationAnswers ?? null,
        portfolioUrl: (data.portfolioUrl as string | null | undefined) ?? null,
        weeklyVideoCapacity:
          (data.weeklyVideoCapacity as number | null | undefined) ?? null,
        createdAt: now,
        updatedAt: now,
      };
      editorProfiles.set(row.id, row);
      profilesByUser.set(userId, row.id);
      return { ...row };
    },
    async update({
      where,
      data,
    }: {
      where: { userId: string };
      data: Record<string, unknown>;
    }) {
      const id = profilesByUser.get(where.userId);
      if (!id) throw new Error("fake editorProfile.update: not found");
      const row = editorProfiles.get(id)!;
      Object.assign(row, data, { updatedAt: new Date() });
      return { ...row };
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { userId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      if (profilesByUser.has(where.userId)) {
        return editorProfile.update({ where, data: update });
      }
      return editorProfile.create({ data: create });
    },
  };

  /**
   * Mirror of `EditorEarning_status_allowed`, `EditorEarning_forfeit_coherent`
   * and `EditorEarning_forfeit_never_paid` (20260818120000_editor_earning_forfeit).
   *
   * ⚠️ APPLIED ON EVERY WRITE PATH, create AND updateMany. The forfeit is a
   * two-column write (`status` + the stamps) and the whole safety argument is
   * that the database refuses to let them come apart — a fake that checked only
   * on insert would let the forfeit CAS write a half-state and still pass.
   */
  function assertEarningConstraints(row: FakeEditorEarningRow) {
    if (!["RECORDED", "PAID", "FAILED", "FORFEITED"].includes(row.status)) {
      throw new Error(
        'fake: new row violates check constraint "EditorEarning_status_allowed"',
      );
    }
    const isForfeited = row.status === "FORFEITED";
    if (
      isForfeited !== (row.forfeitedAt !== null) ||
      isForfeited !== (row.forfeitReason !== null)
    ) {
      throw new Error(
        'fake: new row violates check constraint "EditorEarning_forfeit_coherent"',
      );
    }
    if (
      row.forfeitReason !== null &&
      !["LATE_REPOOL", "LATE_REFUND", "VOLUNTARY_RELEASE", "LATE_AUTO_REFUND"].includes(
        row.forfeitReason,
      )
    ) {
      throw new Error(
        'fake: new row violates check constraint "EditorEarning_forfeitReason_allowed"',
      );
    }
    // ⛔ Money that already left can never be forfeited.
    if (isForfeited && row.payoutProviderId !== null) {
      throw new Error(
        'fake: new row violates check constraint "EditorEarning_forfeit_never_paid"',
      );
    }
  }

  /**
   * The LIVE accrual for a request, or undefined. This IS the partial unique's
   * predicate (`WHERE forfeitedAt IS NULL`) — see `FakeEditorEarningRow`.
   * `earningsByRequest` deliberately maps a request to its LIVE row only, and is
   * cleared when that row is forfeited so the next claim can mint.
   */
  function liveEarningFor(editRequestId: string): FakeEditorEarningRow | undefined {
    const id = earningsByRequest.get(editRequestId);
    return id ? editorEarnings.get(id) : undefined;
  }

  const editorEarning = {
    async create({ data }: { data: Record<string, unknown> }) {
      const editRequestId = data.editRequestId as string;
      // PROPERTY (2): the PARTIAL unique is THE idempotency guarantee for editor
      // pay. It collides only with a LIVE row, so a request whose previous
      // accrual was forfeited accepts a fresh one — which is precisely what lets
      // a replacement editor be paid instead of silently working for nothing.
      if (liveEarningFor(editRequestId)) {
        throw p2002("EditorEarning_editRequestId_live_key");
      }
      const now = new Date();
      const row: FakeEditorEarningRow = {
        id: nextId("ee"),
        editorUserId: data.editorUserId as string,
        editRequestId,
        amountCents: data.amountCents as number,
        currency: (data.currency as string) ?? "USD",
        rateVersion: (data.rateVersion as number) ?? 1,
        status: (data.status as string) ?? "RECORDED",
        // Mirror the column defaults: a new accrual is never born forfeited.
        forfeitedAt: (data.forfeitedAt as Date | null | undefined) ?? null,
        forfeitReason: (data.forfeitReason as string | null | undefined) ?? null,
        forfeitedByUserId:
          (data.forfeitedByUserId as string | null | undefined) ?? null,
        paidAt: (data.paidAt as Date | null | undefined) ?? null,
        payoutProviderId:
          (data.payoutProviderId as string | null | undefined) ?? null,
        recordedAt: (data.recordedAt as Date | undefined) ?? now,
        createdAt: now,
        updatedAt: now,
      };
      assertEarningConstraints(row);
      editorEarnings.set(row.id, row);
      if (row.forfeitedAt === null) earningsByRequest.set(editRequestId, row.id);
      return { ...row };
    },
    /**
     * ⚠️ `ON CONFLICT DO NOTHING`, WHICH IS NOT `create()` WITH THE THROW
     * SWALLOWED. `recordEditorEarningInTx` moved to this because a raising
     * INSERT aborts the whole Postgres transaction and a JS catch cannot
     * un-abort it — see that function's body for the delivery it cost. This
     * fake mirrors the DIFFERENCE that matters: it RETURNS `{ count: 0 }` on a
     * live duplicate and throws nothing, so a caller that keeps writing after
     * it behaves here the way it now behaves against a real database.
     *
     * It cannot model the old bug — no fake has transaction abort semantics,
     * which is exactly why that defect survived every unit test in this
     * directory. The proof lives in
     * integration/editor-earning-duplicate-does-not-poison-tx.integration.test.ts,
     * against real Postgres.
     */
    async createMany({
      data,
      skipDuplicates,
    }: {
      data: Record<string, unknown>[] | Record<string, unknown>;
      skipDuplicates?: boolean;
    }) {
      const rows = Array.isArray(data) ? data : [data];
      let count = 0;
      for (const one of rows) {
        const editRequestId = one.editRequestId as string;
        if (liveEarningFor(editRequestId)) {
          if (skipDuplicates) continue;
          throw p2002("EditorEarning_editRequestId_live_key");
        }
        await editorEarning.create({ data: one });
        count += 1;
      }
      return { count };
    },
    async findFirstOrThrow(args: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) {
      const row = await editorEarning.findFirst(args);
      if (!row) throw new Error("fake-marketplace-prisma: findFirstOrThrow found nothing");
      return row;
    },
    async findFirst({
      where = {},
      select,
    }: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
      orderBy?: unknown;
    } = {}) {
      const rows = await editorEarning.findMany({ where });
      const row = rows[0];
      if (!row) return null;
      if (!select) return { ...row };
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(select)) {
        out[k] = (row as unknown as Record<string, unknown>)[k];
      }
      return out;
    },
    /**
     * PROPERTY (1) for the money table: a generic, field-by-field guarded CAS.
     * `forfeitEditorEarningInTx` is a compare-and-set on `status: "RECORDED"`,
     * and that guard is the ONLY thing stopping a PAID accrual being clawed back
     * — so the fake has to enforce the predicate for real, and re-check the
     * constraints on the RESULT.
     */
    async updateMany({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      let count = 0;
      for (const row of editorEarnings.values()) {
        if (!matches(row as unknown as Record<string, unknown>, where)) continue;
        const next = { ...row, ...data, updatedAt: new Date() } as FakeEditorEarningRow;
        assertEarningConstraints(next);
        Object.assign(row, next);
        // The partial unique's predicate changed: a forfeited row is no longer
        // the request's live one, so the slot re-opens for the next claim.
        if (row.forfeitedAt !== null) {
          if (earningsByRequest.get(row.editRequestId) === row.id) {
            earningsByRequest.delete(row.editRequestId);
          }
        } else {
          earningsByRequest.set(row.editRequestId, row.id);
        }
        count += 1;
      }
      return { count };
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      // `request: { trialSubsidised: true }` is a RELATION filter — resolved
      // EXPLICITLY here rather than left to matches(), for the same reason
      // brandTeamMember.findMany resolves its own: a silently-ignored relation
      // filter would make "the free trial's subsidy total excludes a paying
      // customer's edits" pass while the join did nothing, which is the single
      // assertion that whole report rests on. matches() would throw instead of
      // matching silently, and that throw is what led here.
      const { request: requestFilter, ...flat } = where as {
        request?: { trialSubsidised?: boolean };
      } & Record<string, unknown>;
      const out: FakeEditorEarningRow[] = [];
      for (const row of editorEarnings.values()) {
        if (!matches(row as unknown as Record<string, unknown>, flat)) continue;
        if (requestFilter && typeof requestFilter.trialSubsidised === "boolean") {
          // The FK is @unique and ON DELETE RESTRICT, so an earning ALWAYS has
          // a request. A missing one is a broken fixture, not a "no match" —
          // skipping silently would hide it.
          const req = editRequests.get(row.editRequestId);
          if (!req) {
            throw new Error(
              `fake-marketplace-prisma: EditorEarning ${row.id} references ` +
                `missing EditRequest ${row.editRequestId} — the FK is RESTRICT, ` +
                `so this can only be a bad fixture.`,
            );
          }
          if (req.trialSubsidised !== requestFilter.trialSubsidised) continue;
        }
        out.push({ ...row });
      }
      return out;
    },
    async aggregate({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const rows = await editorEarning.findMany({ where });
      return {
        _sum: {
          amountCents: rows.length
            ? rows.reduce((s, r) => s + r.amountCents, 0)
            : null,
        },
        _count: { _all: rows.length },
      };
    },
    /**
     * ⚠️ `editRequestId` IS NO LONGER A PRISMA-LEVEL UNIQUE, so production code
     * uses `findFirst` for it now (the uniqueness is the SQL-only partial
     * index). This overload is kept ONLY for `id`, plus a live-row lookup for
     * any straggler, and it resolves `editRequestId` to the LIVE row — never a
     * forfeited one — so it can never hand back money the editor has lost.
     */
    async findUnique({ where }: { where: { editRequestId?: string; id?: string } }) {
      const row = where.editRequestId
        ? liveEarningFor(where.editRequestId)
        : where.id
          ? editorEarnings.get(where.id)
          : undefined;
      return row ? { ...row } : null;
    },
    async count({ where = {} }: { where?: Record<string, unknown> } = {}) {
      return (await editorEarning.findMany({ where })).length;
    },
  };

  /**
   * `EditRequestIssue` — the reasoned-exit ledger. An append-only log, so the
   * fake needs nothing but create + the reads the rate query performs.
   */
  const editRequestIssue = {
    async create({ data }: { data: Record<string, unknown> }) {
      const row: FakeEditRequestIssueRow = {
        id: nextId("eri"),
        editRequestId: data.editRequestId as string,
        kind: data.kind as string,
        actorUserId: data.actorUserId as string,
        reasonCode: data.reasonCode as string,
        reasonNote: (data.reasonNote as string | null) ?? null,
        createdAt: (data.createdAt as Date) ?? new Date(),
      };
      // The DB CHECK, mirrored: an unreviewed kind must not be writable here
      // either, or a typo'd literal in production code would pass its test.
      if (
        !["EDITOR_RELEASE", "CREATOR_CANCEL", "EDITOR_ESCALATION"].includes(row.kind)
      ) {
        throw new Error(
          'fake: new row violates check constraint "EditRequestIssue_kind_check"',
        );
      }
      editRequestIssues.set(row.id, row);
      return { ...row };
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeEditRequestIssueRow[] = [];
      for (const row of editRequestIssues.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async count({ where = {} }: { where?: Record<string, unknown> } = {}) {
      return (await editRequestIssue.findMany({ where })).length;
    },
    /**
     * Supports the two shapes the release alerting actually uses: grouped by
     * `actorUserId` with a `having` count floor, and grouped by `reasonCode`.
     * ⚠️ The `having` is APPLIED, not ignored — it is the bound that keeps the
     * reconciler from being a per-editor loop, so a fake that dropped it would
     * let that guarantee regress silently.
     */
    async groupBy({
      by,
      where = {},
      having,
    }: {
      by: string[];
      where?: Record<string, unknown>;
      _count?: unknown;
      having?: Record<string, { _count?: { gte?: number } }>;
    }) {
      const key = by[0];
      const rows = await editRequestIssue.findMany({ where });
      const counts = new Map<string, number>();
      for (const row of rows) {
        const k = (row as unknown as Record<string, unknown>)[key] as string;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      const gte = having?.[key]?._count?.gte;
      return [...counts.entries()]
        .filter(([, n]) => (typeof gte === "number" ? n >= gte : true))
        .map(([k, n]) => ({ [key]: k, _count: { _all: n } })) as Array<
        Record<string, string> & { _count: { _all: number } }
      >;
    },
  };

  /**
   * `EditRequestRevision` — the remake-round history.
   *
   * ⚠️ THE `@@unique([editRequestId, revisionNumber])` IS REAL HERE. It is the
   * second of `requestEditRevision`'s two concurrency guards (the first being
   * the CAS on `status: DELIVERED`), and a fake that let two round-2 rows
   * through would make that whole argument untestable.
   */
  const editRequestRevision = {
    async create({ data }: { data: Record<string, unknown> }) {
      const editRequestId = data.editRequestId as string;
      const revisionNumber = data.revisionNumber as number;
      for (const r of editRequestRevisions.values()) {
        if (r.editRequestId === editRequestId && r.revisionNumber === revisionNumber) {
          throw p2002("EditRequestRevision_editRequestId_revisionNumber_key");
        }
      }
      const row: FakeEditRequestRevisionRow = {
        id: nextId("err"),
        editRequestId,
        revisionNumber,
        note: data.note as string,
        requestedByUserId: data.requestedByUserId as string,
        supersededAssetPath:
          (data.supersededAssetPath as string | null | undefined) ?? null,
        supersededAssetPaths:
          (data.supersededAssetPaths as Array<{ index: number; assetPath: string }> | null | undefined) ?? null,
        createdAt: new Date(),
      };
      editRequestRevisions.set(row.id, row);
      return { ...row };
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeEditRequestRevisionRow[] = [];
      for (const row of editRequestRevisions.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async count({ where = {} }: { where?: Record<string, unknown> } = {}) {
      return (await editRequestRevision.findMany({ where })).length;
    },
  };

  const user = {
    async findUnique({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) {
      // seedEditor models the required User FK even when a test does not need
      // a full mailable user row. Keep all unrelated user reads unchanged.
      if (select?.discordUserId && Object.keys(select).length === 1 && editorDiscordIds.has(where.id)) {
        return { discordUserId: editorDiscordIds.get(where.id) };
      }
      const row = users.get(where.id);
      return row ? { ...row } : null;
    },
    async findFirst({ where = {} }: { where?: Record<string, unknown> } = {}) {
      for (const row of users.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) return { ...row };
      }
      return null;
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeUserRow[] = [];
      for (const row of users.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = users.get(where.id);
      if (!row) throw new Error("fake user.update: not found");
      Object.assign(row, data);
      return { ...row };
    },
    async create({ data }: { data: Record<string, unknown> }) {
      const row: FakeUserRow = {
        id: (data.id as string) ?? nextId("u"),
        plan: (data.plan as string) ?? "FREE",
        adminRole: (data.adminRole as string | null) ?? null,
        isPlatformOrg: (data.isPlatformOrg as boolean) ?? false,
        role: (data.role as string) ?? "CREATOR",
        brandId: (data.brandId as string | null) ?? null,
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
        name: (data.name as string | null) ?? null,
        brandName: (data.brandName as string | null) ?? null,
        editorsMayWorkOutside: (data.editorsMayWorkOutside as boolean | undefined) ?? true,
        email: (data.email as string | null) ?? null,
        emailDeliveryStatus: (data.emailDeliveryStatus as string | null) ?? null,
        createdAt: (data.createdAt as Date | undefined) ?? new Date(),
      };
      users.set(row.id, row);
      return { ...row };
    },
  };

  const brandTeamMember = {
    async findFirst({ where = {} }: { where?: Record<string, unknown> } = {}) {
      for (const row of teamMembers.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) return { ...row };
      }
      return null;
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      // `user: { editorProfile: { active: true } }` is a RELATION filter — resolve
      // it explicitly rather than letting matches() throw, because the production
      // notify fan-out depends on it and a silently-ignored relation filter would
      // make the "unprovisioned editors are not spammed" assertion vacuous.
      const { user: userFilter, ...flat } = where as {
        user?: {
          editorProfile?: { active?: boolean; approvedAt?: unknown };
        };
      } & Record<string, unknown>;
      const out: FakeBrandTeamMemberRow[] = [];
      for (const row of teamMembers.values()) {
        if (!matches(row as unknown as Record<string, unknown>, flat)) continue;
        if (userFilter?.editorProfile) {
          const pid = profilesByUser.get(row.userId);
          const prof = pid ? editorProfiles.get(pid) : undefined;
          const wantActive = userFilter.editorProfile.active;
          if (!prof) continue;
          if (typeof wantActive === "boolean" && prof.active !== wantActive) continue;
          // The APPROVAL gate, resolved for real. Without this the "a pending
          // applicant is never notified about jobs they cannot claim" assertion
          // would be vacuous — exactly the failure mode this whole block exists
          // to avoid.
          if (
            userFilter.editorProfile.approvedAt !== undefined &&
            !matches(
              prof as unknown as Record<string, unknown>,
              { approvedAt: userFilter.editorProfile.approvedAt },
            )
          ) {
            continue;
          }
        }
        out.push({ ...row });
      }
      return out;
    },
    async deleteMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      let count = 0;
      for (const [id, row] of teamMembers) {
        if (!matches(row as unknown as Record<string, unknown>, where)) continue;
        teamMembers.delete(id);
        count += 1;
      }
      return { count };
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { brandId_userId: { brandId: string; userId: string } };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const { brandId, userId } = where.brandId_userId;
      for (const row of teamMembers.values()) {
        if (row.brandId === brandId && row.userId === userId) {
          Object.assign(row, update);
          return { ...row };
        }
      }
      const row: FakeBrandTeamMemberRow = {
        id: nextId("btm"),
        brandId: create.brandId as string,
        userId: create.userId as string,
        role: (create.role as string) ?? "EDITOR",
        invitedAt: new Date(),
      };
      teamMembers.set(row.id, row);
      return { ...row };
    },
  };

  const scheduledPost = {
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeScheduledPostRow[] = [];
      for (const row of scheduledPosts.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    // PROPERTY (1) for posts too: EVERY key in `where` must match, so a guard
    // such as `editClaimDueAt: null` is really applied (and `id: { in }` works).
    async updateMany({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
      let count = 0;
      for (const row of scheduledPosts.values()) {
        if (!matches(row as unknown as Record<string, unknown>, where)) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
    async findUnique({ where }: { where: { id: string } }) {
      const row = scheduledPosts.get(where.id);
      return row ? { ...row } : null;
    },
  };

  const emailOutbox = {
    async findUnique({ where }: { where: { messageKey: string } }) {
      const row = outboxByKey.get(where.messageKey);
      return row ? { ...row } : null;
    },
    async create({ data }: { data: Record<string, unknown> }) {
      const key = data.messageKey as string;
      // PROPERTY (2): `EmailOutbox.messageKey` is @unique, and that uniqueness
      // IS the "a retried job must not send twice" guarantee. A fake that let a
      // duplicate through would make every idempotency assertion meaningless.
      if (outboxByKey.has(key)) throw p2002("EmailOutbox_messageKey_key");
      const row = {
        id: nextId("ob"),
        messageKey: key,
        to: data.to as string,
        subject: data.subject as string,
        htmlBody: data.html ?? data.htmlBody,
        status: (data.status as string) ?? "PENDING",
        costOwnerUserId: (data.costOwnerUserId as string | null) ?? null,
        createdAt: new Date(),
      };
      outboxByKey.set(key, row);
      outboxRows.set(row.id, row);
      return { ...row };
    },
  };

  /** `getEditorPayoutAccountView` — `findUnique({ where: { userId }, select })`. */
  const editorPayoutAccount = {
    async findUnique({
      where,
      select,
    }: {
      where: { userId: string };
      select?: Record<string, unknown>;
    }) {
      const row = editorPayoutAccounts.get(where.userId);
      if (!row) return null;
      if (!select) return { ...row };
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(select)) {
        out[k] = (row as unknown as Record<string, unknown>)[k];
      }
      return out;
    },
  };

  /** `getEditorTaxFormStatus` — `findFirst({ where, orderBy: { uploadedAt: "desc" }, select })`. */
  const editorTaxForm = {
    async findFirst({
      where,
      select,
    }: {
      where: Record<string, unknown>;
      orderBy?: unknown;
      select?: Record<string, unknown>;
    }) {
      const rows = [...editorTaxForms.values()]
        .filter((r) => matches(r as unknown as Record<string, unknown>, where))
        .sort(
          (a, b) => (b.uploadedAt?.getTime() ?? 0) - (a.uploadedAt?.getTime() ?? 0),
        );
      const row = rows[0];
      if (!row) return null;
      if (!select) return { ...row };
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(select)) {
        out[k] = (row as unknown as Record<string, unknown>)[k];
      }
      return out;
    },
  };

  /** See `seedEditorOnboarding`'s public docblock below — this is the shared
   *  implementation `seedEditor` and the public method both call. */
  function seedEditorOnboardingImpl(
    userId: string,
    opts: EditorOnboardingFixture = {},
  ) {
    seedEditorDiscord(userId, opts.discord ?? "member");
    const now = new Date();
    if (opts.destination ?? true) {
      editorPayoutAccounts.set(userId, {
        id: nextId("epa"),
        userId,
        paypalEmailMasked: "ed****@example.test",
        version: 1,
        usPerson: true,
        updatedAt: now,
      });
    } else {
      editorPayoutAccounts.delete(userId);
    }
    if (opts.taxForm ?? true) {
      const taxId = nextId("etf");
      editorTaxForms.set(taxId, {
        id: taxId,
        userId,
        // "W9" is `allowedTaxFormTypes(true)`'s one entry — matches
        // `usPerson: true` above, so `filedFormMismatch` never fires here.
        formType: "W9",
        status: "FILED",
        contentType: "application/pdf",
        sizeBytes: 1024,
        uploadedAt: now,
        supersededAt: null,
        createdAt: now,
      });
    } else {
      for (const [id, row] of editorTaxForms) {
        if (row.userId === userId) editorTaxForms.delete(id);
      }
    }
  }

  function seedEditorDiscord(userId: string, state: NonNullable<EditorOnboardingFixture["discord"]>) {
    // Never reuse an id, including after reset: the real membership cache must
    // not reuse a previous fixture's success after a member leaves the guild.
    const discordId = `900000000000${String(++discordFixtures.nextId).padStart(6, "0")}`;
    editorDiscordIds.set(userId, state === "not_linked" ? null : discordId);
    if (state === "member") discordFixtures.members.add(discordId);
  }

  const editorAssignment = {
    async findFirst({ where = {} }: { where?: Record<string, unknown> } = {}) {
      for (const row of editorAssignments.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) return { ...row };
      }
      return null;
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: Array<{ id: string; brandId: string; editorUserId: string; creatorUserId: string }> = [];
      for (const row of editorAssignments.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
  };

  const editorOrgChargeSettings = {
    async findUnique({
      where,
    }: {
      where: { editorUserId_brandId?: { editorUserId: string; brandId: string }; id?: string };
    }) {
      if (where.editorUserId_brandId) {
        const { editorUserId, brandId } = where.editorUserId_brandId;
        for (const row of orgChargeSettings.values()) {
          if (row.editorUserId === editorUserId && row.brandId === brandId) return { ...row };
        }
      }
      if (where.id) {
        const row = orgChargeSettings.get(where.id);
        return row ? { ...row } : null;
      }
      return null;
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out = [];
      for (const row of orgChargeSettings.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { editorUserId_brandId: { editorUserId: string; brandId: string } };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const { editorUserId, brandId } = where.editorUserId_brandId;
      for (const [id, row] of orgChargeSettings) {
        if (row.editorUserId === editorUserId && row.brandId === brandId) {
          const next = { ...row, ...update };
          orgChargeSettings.set(id, next as typeof row);
          return { ...next };
        }
      }
      const id = nextId("ocs");
      const row = {
        id,
        editorUserId,
        brandId,
        creditsPerVideoCents: (create.creditsPerVideoCents as number) ?? 0,
        usdCentsPerVideo: (create.usdCentsPerVideo as number) ?? 0,
      };
      orgChargeSettings.set(id, row);
      return { ...row };
    },
  };


  const editorOrgChargeVideoRate = {
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out = [];
      for (const row of orgChargeVideoRates.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
      }
      return out;
    },
    async findUnique({
      where,
    }: {
      where: {
        editorUserId_scheduledPostId?: { editorUserId: string; scheduledPostId: string };
        id?: string;
      };
    }) {
      if (where.editorUserId_scheduledPostId) {
        const { editorUserId, scheduledPostId } = where.editorUserId_scheduledPostId;
        for (const row of orgChargeVideoRates.values()) {
          if (row.editorUserId === editorUserId && row.scheduledPostId === scheduledPostId) {
            return { ...row };
          }
        }
      }
      if (where.id) {
        const row = orgChargeVideoRates.get(where.id);
        return row ? { ...row } : null;
      }
      return null;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { editorUserId_scheduledPostId: { editorUserId: string; scheduledPostId: string } };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const { editorUserId, scheduledPostId } = where.editorUserId_scheduledPostId;
      for (const [id, row] of orgChargeVideoRates) {
        if (row.editorUserId === editorUserId && row.scheduledPostId === scheduledPostId) {
          const next = { ...row, ...update };
          orgChargeVideoRates.set(id, next as typeof row);
          return { ...next };
        }
      }
      const id = nextId("ocv");
      const row = {
        id,
        editorUserId,
        scheduledPostId,
        creditsPerVideoCents: (create.creditsPerVideoCents as number) ?? 0,
        usdCentsPerVideo: (create.usdCentsPerVideo as number) ?? 0,
      };
      orgChargeVideoRates.set(id, row);
      return { ...row };
    },
    async deleteMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      let count = 0;
      for (const [id, row] of [...orgChargeVideoRates]) {
        if (!matches(row as unknown as Record<string, unknown>, where)) continue;
        orgChargeVideoRates.delete(id);
        count += 1;
      }
      return { count };
    },
  };

  const client: Record<string, unknown> = {
    editRequest,
    // 2026-10-23: Pro and Max include monthly edits (SiteSettings limits). The
    // fake includes NONE, so every video is a paid edit: the money these
    // suites assert. A suite that wants the allowance mocks
    // @/lib/editor/monthly-edit-budget instead.
    // ponytail: -1, not 0. A real limit of 0 PAUSES editing (ruling "null =
    // unlimited, 0 = editing paused"); -1 is unreachable through Admin (zod
    // min 0) and leaves 0 included edits, which is what these suites need.
    siteSettings: {
      async findUnique() {
        return { proMonthlyEditLimit: -1, maxMonthlyEditLimit: -1 };
      },
    },
    editRequestDelivery: {
      async findMany({ where }: { where: { editRequestId: string } }) {
        return [...editRequestDeliveries.values()].filter((delivery) => delivery.editRequestId === where.editRequestId)
          .sort((a, b) => a.index - b.index).map((delivery) => ({ ...delivery }));
      },
      async deleteMany({ where }: { where: { editRequestId: string } }) {
        let count = 0;
        for (const [key, delivery] of editRequestDeliveries) if (delivery.editRequestId === where.editRequestId) {
          editRequestDeliveries.delete(key); count++;
        }
        return { count };
      },
      async createMany({ data }: { data: Array<{ editRequestId: string; index: number; assetPath: string; deliveredAt: Date }> }) {
        for (const delivery of data) editRequestDeliveries.set(`${delivery.editRequestId}:${delivery.index}`, { ...delivery });
        return { count: data.length };
      },
    },
    editTask: { async findMany() { return []; } },
    editorProfile,
    scheduledPost,
    emailOutbox,
    editorEarning,
    editRequestIssue,
    editRequestRevision,
    user,
    brandTeamMember,
    editorAssignment,
    editorOrgChargeSettings,
    editorOrgChargeVideoRate,
    editorPayoutAccount,
    editorTaxForm,
    editRequestAsset: {
      async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
        const out: Record<string, unknown>[] = [];
        for (const row of editRequestAssets.values()) {
          if (matches(row, where)) out.push({ ...row });
        }
        return out;
      },
      /**
       * ADDED for editing-intake-05: `createEditRequest` attaches the
       * ingredients a DUPLICATE submit carried to the request they belong to,
       * instead of leaving them orphaned in the bucket until the 24h TTL sweep
       * after telling the creator "sent".
       *
       * `skipDuplicates` is accepted and ignored, exactly as Postgres would
       * treat it here: there is no unique index on (editRequestId,
       * storagePath) — see the `ponytail:` note on `attachIngredientsOnDuplicate`.
       */
      async createMany({
        data,
      }: {
        data: ReadonlyArray<Record<string, unknown>>;
        skipDuplicates?: boolean;
      }) {
        for (const row of data) {
          const id = nextId("era");
          editRequestAssets.set(id, { id, ...row });
        }
        return { count: data.length };
      },
    },
    // The credit delegates — the REAL engine runs against the REAL credit fake.
    creditAccount: creditDelegates.creditAccount,
    creditLedgerEntry: creditDelegates.creditLedgerEntry,
    creditCycleEvent: creditDelegates.creditCycleEvent,
    creditKillSwitch: creditDelegates.creditKillSwitch,
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      // Passes the MERGED client, so a callback that charges credits AND writes an
      // EditRequest in one transaction sees both surfaces — which is exactly what
      // createEditRequest does.
      return fn(client);
    },
    // Unit fake does not model row locks; lock races are covered in real PG.
    async $queryRaw() { return []; },
    async $executeRaw(...args: unknown[]) {
      return (
        (credits.client as { $executeRaw: (...a: unknown[]) => Promise<number> }
        ).$executeRaw(...args)
      );
    },
  };

  /**
   * The delegate map, typed for the ONE thing a test legitimately needs it for:
   * temporarily REPLACING a method so it throws, or so a call is traced.
   *
   * ⚠️ A SINGLE, CONTAINED CAST, exactly like the credit fake's own `tx` cast —
   * not a claim that this object satisfies the Prisma client. It exists because
   * `client` is a `Record<string, unknown>` (deliberately: the fake implements a
   * SUBSET of Prisma), and the properties two failure-isolation tests and one
   * call-ORDER test need are the only ones worth naming. Both classes of test
   * are unwritable without it: "an email failure can never break a claim" needs
   * a write that throws, and "the advisory lock is taken BEFORE the count" needs
   * the two calls interleaved into one ordered trace.
   */
  const mutable = client as unknown as {
    editRequest: {
      count: (args?: unknown) => Promise<number>;
      findMany: (args?: unknown) => Promise<unknown[]>;
    };
    user: { findUnique: (args?: unknown) => Promise<unknown> };
    emailOutbox: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> };
    $executeRaw: (...args: unknown[]) => Promise<number>;
  };

  return {
    client,
    /** See the docblock above — for stubbing a delegate, never for reading. */
    mutable,
    credits,
    editRequests,
    editRequestAssets,
    editorProfiles,
    editorEarnings,
    /** Every reasoned exit raised — the evidence that a release recorded WHY. */
    editRequestIssues,
    /** Every remake round asked for. */
    editRequestRevisions,
    editRequestDeliveries,
    users,
    teamMembers,
    scheduledPosts,
    /** Every enqueued email, keyed by its outbox `messageKey`. THE evidence for
     *  "a retried job does not send twice" and for what a template actually
     *  rendered — asserted as ROWS, never as a spy call count. */
    outbox: outboxByKey,

    /** Seed the planner row an EditRequest was raised from. */
    seedScheduledPost(
      id: string,
      scheduledAt: Date | null,
      editAssets: Array<{ uploadedAt: Date | null }> = [],
      extra: Partial<FakeScheduledPostRow> = {},
    ) {
      const row: FakeScheduledPostRow = {
        id,
        scheduledAt,
        editAssets,
        publishTransport: null,
        status: "SCHEDULED",
        ...extra,
      };
      scheduledPosts.set(id, row);
      return row;
    },

    seedEditorAssignment(partial: { brandId: string; editorUserId: string; creatorUserId: string }) {
      const id = nextId("ea");
      editorAssignments.set(id, { id, ...partial });
      return id;
    },

    seedOrgChargeSettings(partial: {
      editorUserId: string;
      brandId: string;
      creditsPerVideoCents: number;
      usdCentsPerVideo: number;
    }) {
      const id = nextId("ocs");
      const row = { id, ...partial };
      orgChargeSettings.set(id, row);
      return row;
    },

    getOrgChargeSettings(editorUserId: string, brandId: string) {
      for (const row of orgChargeSettings.values()) {
        if (row.editorUserId === editorUserId && row.brandId === brandId) {
          return { ...row };
        }
      }
      return null;
    },

    /** Seed a user (defaults to a credit-metered MAX creator). */
    seedUser(partial: Partial<FakeUserRow> & { id: string }) {
      const row: FakeUserRow = {
        plan: "MAX",
        adminRole: null,
        isPlatformOrg: false,
        role: "CREATOR",
        brandId: null,
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
        name: null,
        brandName: null,
        editorsMayWorkOutside: true,
        // ⚠️ DEFAULTS TO A REAL ADDRESS. A default of `null` would make every
        // email assertion in every suite silently vacuous ("no recipient" is a
        // legitimate no-send), which is the opposite of what a fake should do.
        // A test that wants the unmailable case sets it explicitly.
        email: `${partial.id}@example.test`,
        emailDeliveryStatus: "ok",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        ...partial,
      };
      users.set(row.id, row);
      return row;
    },

    /** Seed a marketplace editor. */
    seedEditor(
      userId: string,
      opts: {
        globalScope?: boolean;
        active?: boolean;
        brandId?: string | null;
        /** The digest opt-out. Defaults to the column default (true). */
        emailOnNewJobs?: boolean;
        /**
         * Pass `false` to seed a self-serve applicant still WAITING on the
         * owner's manual approval. Defaults TRUE: an editor a test seeds without
         * saying otherwise is one who can work, which is what every pre-existing
         * assertion in this suite means by "an editor".
         */
        approved?: boolean;
        /**
         * Pass `false` to seed an editor who has NOT completed onboarding
         * (no PayPal destination, no filed tax form) — the fixture the
         * `NOT_ONBOARDED` claim refusal is asserted against. Defaults TRUE:
         * every pre-existing caller of `seedEditor` predates the onboarding
         * gate and means "an editor who can claim work", so the default
         * seeds a fully onboarded one. Discord defaults to a linked member
         * independently, so incomplete payout fixtures isolate that gate.
         */
        onboarded?: boolean;
      } = {},
    ) {
      seedEditorDiscord(userId, "member");
      const id = nextId("ep");
      const now = new Date();
      const row: FakeEditorProfileRow = {
        id,
        userId,
        globalScope: opts.globalScope ?? false,
        active: opts.active ?? true,
        approvedAt: opts.approved === false ? null : now,
        emailOnNewJobs: opts.emailOnNewJobs ?? true,
        grantedByUserId: "admin_1",
        grantedAt: now,
        // `seedEditor` means "an editor an admin put here", so there is no
        // application — the same NULL a real ADMIN_DIRECT grant leaves.
        applicationAnswers: null,
        portfolioUrl: null,
        weeklyVideoCapacity: null,
        createdAt: now,
        updatedAt: now,
      };
      editorProfiles.set(id, row);
      profilesByUser.set(userId, id);
      if (opts.brandId) {
        const seatId = nextId("btm");
        teamMembers.set(seatId, {
          id: seatId,
          brandId: opts.brandId,
          userId,
          role: "EDITOR",
          invitedAt: now,
        });
      }
      if (opts.onboarded ?? true) {
        seedEditorOnboardingImpl(userId);
      }
      return row;
    },

    /**
     * Seed (or replace) an editor's onboarding state directly — the PayPal
     * destination + filed tax form `getEditorOnboardingRoadmap` reads.
     * `seedEditor` calls this automatically unless `{ onboarded: false }` is
     * passed; call it directly to CLEAR a specific editor's onboarding
     * (`seedEditorOnboarding(id, { destination: false })`) without touching
     * their profile/seat.
     *
     * Discord defaults to a linked synthetic guild member. Set `discord` to
     * `not_linked` or `not_in_guild` to exercise the real refusal path.
     */
    seedEditorOnboarding(
      userId: string,
      opts: EditorOnboardingFixture = {},
    ) {
      seedEditorOnboardingImpl(userId, opts);
    },

    /** Give a user a credit balance via the REAL credit fake. */
    async seedCredits(userId: string, balanceCredits: number) {
      const acct = await (
        credits.client as {
          creditAccount: { create: (a: { data: unknown }) => Promise<{ id: string }> };
        }
      ).creditAccount.create({
        data: { userId, balanceCredits, currentCycleKey: "2026-07" },
      });
      return acct;
    },

    /** Every ledger entry for one reference — the authority for refund tests. */
    ledgerFor(refType: string, refId: string) {
      return [...credits.ledgerEntries.values()].filter(
        (e) => e.refType === refType && e.refId === refId,
      );
    },

    reset() {
      editRequests.clear();
      editRequestAssets.clear();
      editorProfiles.clear();
      profilesByUser.clear();
      editorEarnings.clear();
      editRequestIssues.clear();
      editRequestRevisions.clear();
      editRequestDeliveries.clear();
      earningsByRequest.clear();
      users.clear();
      for (const id of editorDiscordIds.values()) if (id) discordFixtures.members.delete(id);
      editorDiscordIds.clear();
      teamMembers.clear();
      editorAssignments.clear();
      orgChargeSettings.clear();
      orgChargeVideoRates.clear();
      editorPayoutAccounts.clear();
      editorTaxForms.clear();
      scheduledPosts.clear();
      outboxRows.clear();
      outboxByKey.clear();
      idCounter = 0;
      credits.reset();
    },
  };
}

export type FakeMarketplacePrisma = ReturnType<typeof createFakeMarketplacePrisma>;
