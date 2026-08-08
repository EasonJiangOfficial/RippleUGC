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
import { createFakePrisma as createFakeCreditPrisma } from "@/lib/credits/__tests__/fake-prisma";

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
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  refundedAt: Date | null;
  /** The planner row this request was raised FROM (composer Plan path). */
  scheduledPostId: string | null;
  /** The creator's consent to an automated first pass. DEFAULT false. */
  autoEdit: boolean;
  /** PENDING | RUNNING | COMPLETE | FAILED | SKIPPED, or null. */
  autoEditStage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FakeEditorProfileRow {
  id: string;
  userId: string;
  globalScope: boolean;
  active: boolean;
  grantedByUserId: string | null;
  grantedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface FakeEditorEarningRow {
  id: string;
  editorUserId: string;
  editRequestId: string;
  amountCents: number;
  currency: string;
  rateVersion: number;
  status: string;
  recordedAt: Date;
  createdAt: Date;
  updatedAt: Date;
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
}

export interface FakeBrandTeamMemberRow {
  id: string;
  brandId: string;
  userId: string;
  role: string;
  invitedAt: Date;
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
  const editRequestAssets = new Map<string, Record<string, unknown>>();
  const editorProfiles = new Map<string, FakeEditorProfileRow>();
  const profilesByUser = new Map<string, string>();
  const editorEarnings = new Map<string, FakeEditorEarningRow>();
  const earningsByRequest = new Map<string, string>();
  const users = new Map<string, FakeUserRow>();
  const teamMembers = new Map<string, FakeBrandTeamMemberRow>();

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
      editRequests.set(row.id, row);
      for (const a of nested?.create ?? []) {
        const id = nextId("era");
        editRequestAssets.set(id, { id, editRequestId: row.id, ...a });
      }
      return { ...row };
    },
    async findUnique({ where }: { where: { id: string } }) {
      const row = editRequests.get(where.id);
      return row ? { ...row } : null;
    },
    async findFirst({ where }: { where: Record<string, unknown> }) {
      for (const row of editRequests.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) return { ...row };
      }
      return null;
    },
    async findMany({
      where = {},
      take,
    }: {
      where?: Record<string, unknown>;
      select?: unknown;
      orderBy?: unknown;
      take?: number;
    } = {}) {
      const out: FakeEditRequestRow[] = [];
      for (const row of editRequests.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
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
        globalScope: (data.globalScope as boolean) ?? false,
        active: (data.active as boolean) ?? true,
        grantedByUserId: (data.grantedByUserId as string | null) ?? null,
        grantedAt: now,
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

  const editorEarning = {
    async create({ data }: { data: Record<string, unknown> }) {
      const editRequestId = data.editRequestId as string;
      // PROPERTY (2): this unique is THE idempotency guarantee for editor pay.
      if (earningsByRequest.has(editRequestId)) {
        throw p2002("EditorEarning_editRequestId_key");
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
        recordedAt: now,
        createdAt: now,
        updatedAt: now,
      };
      // The DB CHECK that makes MONEY-OFF structural, mirrored here.
      if (row.status !== "RECORDED") {
        throw new Error(
          'fake: new row violates check constraint "EditorEarning_status_recorded_only"',
        );
      }
      editorEarnings.set(row.id, row);
      earningsByRequest.set(editRequestId, row.id);
      return { ...row };
    },
    async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
      const out: FakeEditorEarningRow[] = [];
      for (const row of editorEarnings.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) out.push({ ...row });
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
  };

  const user = {
    async findUnique({ where }: { where: { id: string } }) {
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
        user?: { editorProfile?: { active?: boolean } };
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
        }
        out.push({ ...row });
      }
      return out;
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

  const client: Record<string, unknown> = {
    editRequest,
    editorProfile,
    editorEarning,
    user,
    brandTeamMember,
    editRequestAsset: {
      async findMany({ where = {} }: { where?: Record<string, unknown> } = {}) {
        const out: Record<string, unknown>[] = [];
        for (const row of editRequestAssets.values()) {
          if (matches(row, where)) out.push({ ...row });
        }
        return out;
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
    async $executeRaw(...args: unknown[]) {
      return (
        (credits.client as { $executeRaw: (...a: unknown[]) => Promise<number> }
        ).$executeRaw(...args)
      );
    },
  };

  return {
    client,
    credits,
    editRequests,
    editRequestAssets,
    editorProfiles,
    editorEarnings,
    users,
    teamMembers,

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
        ...partial,
      };
      users.set(row.id, row);
      return row;
    },

    /** Seed a marketplace editor. */
    seedEditor(
      userId: string,
      opts: { globalScope?: boolean; active?: boolean; brandId?: string | null } = {},
    ) {
      const id = nextId("ep");
      const now = new Date();
      const row: FakeEditorProfileRow = {
        id,
        userId,
        globalScope: opts.globalScope ?? false,
        active: opts.active ?? true,
        grantedByUserId: "admin_1",
        grantedAt: now,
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
      return row;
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
      earningsByRequest.clear();
      users.clear();
      teamMembers.clear();
      idCounter = 0;
      credits.reset();
    },
  };
}

export type FakeMarketplacePrisma = ReturnType<typeof createFakeMarketplacePrisma>;
