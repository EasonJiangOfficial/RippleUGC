/**
 * lib/plan/__tests__/fake-boosted-prisma.ts — the credit fake, PLUS campaigns.
 *
 * NOT a test file (no `.test.` in the name) — a shared helper for the
 * boosted-campaign billing suites.
 *
 * ═══ WHY IT COMPOSES RATHER THAN REPLACES ══════════════════════════════════
 * `lib/credits/__tests__/fake-prisma.ts` already models the whole credit
 * surface with the three properties that make a fake-Prisma test NON-VACUOUS
 * (real unique constraints, a genuinely guarded `updateMany`, and OBSERVABLE
 * advisory locks). The boosted-campaign driver charges through
 * `debitCreditsInTx`, so it needs every one of those and it must not get a
 * second, weaker copy of them: a fake whose `idempotencyKey` uniqueness was
 * decorative would make the "a second tick writes nothing" test — the single
 * most important test in this unit — pass against a driver that charges twice.
 *
 * So this wraps the real credit fake and adds ONLY what it lacks: a `campaign`
 * delegate, and a `user.findMany` that understands the relation predicate the
 * sweep pages on.
 *
 * ⚠️ THE COMPOSED CLIENT IS THE ONE PASSED INTO `$transaction`. The credit
 * fake's own `$transaction` hands the callback ITS client, which has no
 * `campaign` delegate — a boost flips `fulfilment` inside the transaction, so
 * that would fail. `$transaction` is overridden to re-enter the credit fake's
 * (which is what owns the advisory-lock SCOPE) and then invoke the caller with
 * THIS client. Lock accounting therefore stays real: `fp.lockLog` still records
 * every `pg_advisory_xact_lock`, including the `boosted-campaign:<user>` one
 * the boost path must take before it counts.
 *
 * ⚠️ `campaign.findMany` REFUSES a predicate it does not model rather than
 * matching everything, and REFUSES an unmodelled `orderBy`. Both matter: the
 * driver's correctness IS its `where` (BOOSTED_CAMPAIGN_WHERE — one wrong
 * condition bills a customer for a free campaign) and its `orderBy` (which
 * campaign holds the free slot). A fake that silently ignored either would let
 * both tests pass against a driver that had neither.
 */
import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import type { PrismaTx } from "@/lib/credits/tx";

export interface FakeCampaignRow {
  id: string;
  userId: string;
  name: string;
  fulfilment: "NORMAL" | "BOOSTED";
  boostedAt: Date | null;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  /** Per-campaign self-attested partner-call marker. Null = not booked. */
  partnerCallBookedAt: Date | null;
  /**
   * The PENDING-BOOST marker. Modelled here so the refusal path's write is
   * observable: `boostCampaign` stamps it when it refuses PARTNER_CALL_REQUIRED
   * and clears it when the charge lands. Deliberately NOT in
   * `MODELLED_CAMPAIGN_WHERE` — `BOOSTED_CAMPAIGN_WHERE` must never select on
   * it, so a query that tries to would fail loudly here.
   */
  boostRequestedAt: Date | null;
  /** The unpaid marker on a paid deal (owner 2026-10-19). Null = not unpaid. */
  boostUnpaidAt: Date | null;
}

export function createBoostedFakePrisma() {
  const fp = createFakePrisma();
  const campaigns = new Map<string, FakeCampaignRow>();

  const MODELLED_CAMPAIGN_WHERE = new Set([
    "id",
    "userId",
    "fulfilment",
    "archivedAt",
    "masterCampaignId",
    "partnerCallBookedAt",
  ]);

  const matchesCampaignWhere = (
    row: FakeCampaignRow,
    where: Record<string, unknown> | undefined,
  ): boolean => {
    if (!where) return true;
    for (const [key, value] of Object.entries(where)) {
      if (!MODELLED_CAMPAIGN_WHERE.has(key)) {
        throw new Error(
          `fake campaign: unsupported where key "${key}" — teach this fake the new ` +
            `predicate rather than letting it match everything`,
        );
      }
      if ((row as unknown as Record<string, unknown>)[key] !== value) return false;
    }
    return true;
  };

  const campaign = {
    async findFirst({ where }: { where: Record<string, unknown>; select?: unknown }) {
      for (const row of campaigns.values()) {
        if (matchesCampaignWhere(row, where)) return { ...row };
      }
      return null;
    },
    async findUnique({ where }: { where: { id: string }; select?: unknown }) {
      const row = campaigns.get(where.id);
      return row ? { ...row } : null;
    },
    async findMany({
      where,
      orderBy,
    }: {
      where?: Record<string, unknown>;
      select?: unknown;
      orderBy?: ReadonlyArray<Record<string, "asc" | "desc">>;
    } = {}) {
      const rows = [...campaigns.values()].filter((r) => matchesCampaignWhere(r, where));
      if (orderBy) {
        const spec = orderBy.map((o) => Object.entries(o)[0]);
        const expected = JSON.stringify([
          ["boostedAt", "asc"],
          ["id", "asc"],
        ]);
        if (JSON.stringify(spec) !== expected) {
          throw new Error(
            `fake campaign.findMany: only BOOSTED_CAMPAIGN_ORDER_BY is modelled, got ` +
              `${JSON.stringify(spec)} — the inclusion order decides who pays, so an ` +
              `unmodelled sort must fail loudly rather than pass by accident`,
          );
        }
        rows.sort((a, b) => {
          const at = a.boostedAt ? a.boostedAt.getTime() : Number.POSITIVE_INFINITY;
          const bt = b.boostedAt ? b.boostedAt.getTime() : Number.POSITIVE_INFINITY;
          if (at !== bt) return at - bt;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
      }
      return rows.map((r) => ({ ...r }));
    },
    async update({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) {
      const row = campaigns.get(where.id);
      if (!row) throw new Error(`fake campaign.update: no row ${where.id}`);
      Object.assign(row, data);
      return { ...row };
    },
    async count({ where }: { where?: Record<string, unknown> } = {}) {
      return [...campaigns.values()].filter((r) => matchesCampaignWhere(r, where)).length;
    },
  };

  /**
   * The SWEEP's candidate predicate: users with at least one campaign matching
   * BOOSTED_CAMPAIGN_WHERE. The credit fake's own `user.findMany` throws on any
   * shape it does not model (deliberately), and this is a shape it does not
   * model, so it is replaced here rather than loosened there.
   *
   * Paging is modelled faithfully — `orderBy` id ascending, `cursor` naming a
   * row, `skip: 1` excluding it — because the sweep's bound IS its paging.
   */
  const user = {
    ...fp.client.user,
    async findMany({
      where,
      orderBy,
      take,
      cursor,
      skip,
    }: {
      where?: Record<string, unknown>;
      select?: unknown;
      orderBy?: { id?: "asc" | "desc" };
      take?: number;
      cursor?: { id: string };
      skip?: number;
    } = {}) {
      if (orderBy && orderBy.id !== "asc") {
        throw new Error("fake user.findMany: only `orderBy: { id: 'asc' }` is modelled");
      }
      const some = (where?.campaigns as { some?: Record<string, unknown> } | undefined)?.some;
      if (!some) {
        throw new Error(
          "fake user.findMany: only `{ campaigns: { some: … } }` is modelled here — " +
            "teach this fake the new predicate",
        );
      }
      let rows = [...fp.users.values()]
        .filter((u) =>
          [...campaigns.values()].some(
            (c) => c.userId === u.id && matchesCampaignWhere(c, some),
          ),
        )
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (cursor) {
        const at = rows.findIndex((r) => r.id === cursor.id);
        rows = at === -1 ? [] : rows.slice(at + (skip ?? 0));
      }
      if (typeof take === "number") rows = rows.slice(0, take);
      return rows.map((r) => ({ ...r }));
    },
  };

  // Spread-composed rather than proxied: every delegate on the credit fake is a
  // plain object literal closing over its own maps, with no `this`, so copying
  // the references is safe and keeps the SAME underlying stores.
  const scheduledPosts: Array<{
    campaignId: string;
    premiumRail: boolean;
    scheduledAt: Date | null;
    status: string;
  }> = [];
  const connectedAccounts: Array<{
    id: string;
    campaignId: string | null;
    accessToken: string;
  }> = [];

  const scheduledPost = {
    async findMany({
      where,
      select: _select,
    }: {
      where?: {
        campaignId?: string;
        premiumRail?: boolean;
        status?: { in: readonly string[] };
        scheduledAt?: { gte?: Date; lte?: Date };
      };
      select?: unknown;
    }) {
      return scheduledPosts
        .filter((row) => {
          if (where?.campaignId != null && row.campaignId !== where.campaignId) return false;
          if (where?.premiumRail != null && row.premiumRail !== where.premiumRail) return false;
          if (where?.status?.in && !where.status.in.includes(row.status)) return false;
          if (where?.scheduledAt) {
            if (!row.scheduledAt) return false;
            if (where.scheduledAt.gte && row.scheduledAt < where.scheduledAt.gte) return false;
            if (where.scheduledAt.lte && row.scheduledAt > where.scheduledAt.lte) return false;
          }
          return true;
        })
        .map((row) => ({ premiumRail: row.premiumRail, scheduledAt: row.scheduledAt }));
    },
  };

  const connectedAccount = {
    async findMany({
      where,
      select: _select,
    }: {
      where?: { campaignId?: string | null };
      select?: unknown;
    }) {
      return connectedAccounts
        .filter((row) => where?.campaignId === undefined || row.campaignId === where.campaignId)
        .map((row) => ({ id: row.id, accessToken: row.accessToken }));
    },
    async updateMany({
      where,
      data,
    }: {
      where?: { id?: { in: string[] } };
      data?: { campaignId?: string | null };
    }) {
      const ids = new Set(where?.id?.in ?? []);
      let count = 0;
      for (const row of connectedAccounts) {
        if (ids.has(row.id)) {
          if (data && "campaignId" in data) row.campaignId = data.campaignId ?? null;
          count += 1;
        }
      }
      return { count };
    },
  };

  const client = {
    ...fp.client,
    user,
    campaign,
    scheduledPost,
    connectedAccount,
    async $queryRaw(..._args: unknown[]) {
      // Campaign FOR UPDATE (unboost) and any other lock-only raw read.
      return [];
    },
    async $transaction<T>(fn: (tx: unknown) => Promise<T>, options?: unknown): Promise<T> {
      // Re-enter the credit fake's transaction so LOCK SCOPE stays real, then
      // hand the caller THIS client (the one that has `campaign`).
      return fp.client.$transaction(() => fn(client), options);
    },
  };

  return {
    ...fp,
    client,
    tx: client as unknown as PrismaTx,
    campaigns,
    scheduledPosts,
    connectedAccounts,
    /** Seed one campaign. Defaults describe an ordinary live, un-boosted, own campaign. */
    seedCampaign(row: Partial<FakeCampaignRow> & { id: string; userId: string }) {
      const full: FakeCampaignRow = {
        name: `Campaign ${row.id}`,
        fulfilment: "NORMAL",
        boostedAt: null,
        archivedAt: null,
        masterCampaignId: null,
        partnerCallBookedAt: null,
        boostRequestedAt: null,
        boostUnpaidAt: null,
        ...row,
      };
      campaigns.set(full.id, full);
      return full;
    },
    reset() {
      fp.reset();
      campaigns.clear();
      scheduledPosts.length = 0;
      connectedAccounts.length = 0;
    },
  };
}
