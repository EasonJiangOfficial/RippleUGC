/**
 * Offer the new creator trial to previous creators, including Creator Catalyst.
 * Dry-run by default. Requires a FIXED --before instant on every invocation.
 *
 * This only offers access: acceptance starts the clock and funds credits.
 * It never changes plans, subscriptions, expiries, credits or loyalty markers.
 * Existing operator grants / other Stripe references are held out pending scope.
 * Optional --group-id must identify the existing Ripple Creators COMMUNITY.
 * Existing memberships and private community fields are preserved.
 *
 * node --env-file=<verified-env> --import tsx scripts/enroll-creator-trial-offer.ts \
 *   --before=2026-09-07T00:00:00.000Z [--group-id=<verified-id>] [--apply]
 */
import { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";

export const CATALYST_ORG_ID = "cmq2rfc8i0002la04nfghbk8v";
const PRODUCTION_PROJECT_REF = "tsvfsdtcvxfwqqogjtab";

export interface Candidate {
  id: string;
  createdAt: Date;
  role: string;
  isCreatorEnabled: boolean;
  isCoachingAccount: boolean;
  plan: string;
  stripeSubscriptionId: string | null;
  catalyst: boolean;
  creatorTrialOfferAt: Date | null;
  creatorTrialAcceptedAt: Date | null;
}
export type Outcome = "excluded" | "offered" | "already-offered" | "accepted";
export function classifyCandidate(user: Candidate, before: Date): Outcome {
  if (
    user.createdAt >= before ||
    user.plan === "ADMIN" ||
    user.isCoachingAccount ||
    (user.role !== "CREATOR" && !user.isCreatorEnabled) ||
    (user.stripeSubscriptionId !== null && !user.catalyst)
  )
    return "excluded";
  if (user.creatorTrialAcceptedAt) return "accepted";
  return user.creatorTrialOfferAt ? "already-offered" : "offered";
}

export interface EnrollmentStore {
  validateGroup(groupId: string): Promise<void>;
  listCandidates(before: Date): Promise<Candidate[]>;
  /** Recheck eligibility under a row lock; offer + membership commit together. */
  enroll(
    id: string,
    before: Date,
    offeredAt: Date,
    groupId?: string,
  ): Promise<Outcome>;
}
export interface EnrollmentSummary {
  candidates: number;
  excluded: number;
  offered: number;
  alreadyOffered: number;
  accepted: number;
  apply: boolean;
  groupRequested: boolean;
}
export async function enrollCreatorTrialOffers(
  store: EnrollmentStore,
  options: {
    before: Date;
    offeredAt?: Date;
    apply?: boolean;
    groupId?: string;
  },
): Promise<EnrollmentSummary> {
  const offeredAt = options.offeredAt ?? new Date();
  if (
    !Number.isFinite(options.before.getTime()) ||
    !Number.isFinite(offeredAt.getTime()) ||
    options.before > offeredAt
  )
    throw new Error(
      "A valid fixed cutoff at or before the offer time is required",
    );
  // Validate BEFORE any offer can be written, including on a replay.
  if (options.groupId) await store.validateGroup(options.groupId);
  const rows = await store.listCandidates(options.before);
  const result: EnrollmentSummary = {
    candidates: rows.length,
    excluded: 0,
    offered: 0,
    alreadyOffered: 0,
    accepted: 0,
    apply: options.apply === true,
    groupRequested: !!options.groupId,
  };
  for (const row of rows) {
    const outcome = options.apply
      ? await store.enroll(row.id, options.before, offeredAt, options.groupId)
      : classifyCandidate(row, options.before);
    if (outcome === "already-offered") result.alreadyOffered++;
    else result[outcome]++;
  }
  return result;
}

// Raw SQL deliberately uses the rollout column names: this script can be
// type-checked before the new Prisma client is generated. A missing migration
// fails the first SELECT, before any write. All values stay parameterized.
const candidateSelect = Prisma.sql`
  SELECT u.id, u."createdAt", u.role, u."isCreatorEnabled", u."isCoachingAccount",
    u.plan, u."stripeSubscriptionId", u."creatorTrialOfferAt", u."creatorTrialAcceptedAt",
    EXISTS (SELECT 1 FROM "BrandMembership" m
      WHERE m."creatorId" = u.id AND m."brandId" = ${CATALYST_ORG_ID}) AS catalyst
  FROM "User" u`;
export function createEnrollmentStore(db: PrismaClient): EnrollmentStore {
  const validateGroup = async (
    groupId: string,
    tx: Prisma.TransactionClient = db,
  ) => {
    const groups = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "User" WHERE id = ${groupId} AND role = 'BRAND'
      AND "orgType" = 'COMMUNITY' AND lower(btrim("brandName")) = 'ripple creators'
      FOR SHARE`);
    if (groups.length !== 1)
      throw new Error("Target must be the existing Ripple Creators community");
  };
  return {
    validateGroup,
    listCandidates: (before) =>
      db.$queryRaw<Candidate[]>(Prisma.sql`${candidateSelect}
      WHERE u."createdAt" < ${before} AND (u.role = 'CREATOR' OR u."isCreatorEnabled")
      ORDER BY u.id`),
    enroll: (id, before, offeredAt, groupId) =>
      db.$transaction(async (tx) => {
        // Group lock first, then creator: consistent across all script instances.
        if (groupId) await validateGroup(groupId, tx);
        const [user] = await tx.$queryRaw<
          Candidate[]
        >(Prisma.sql`${candidateSelect}
        WHERE u.id = ${id} FOR UPDATE OF u`);
        if (!user) return "excluded";
        const outcome = classifyCandidate(user, before);
        if (outcome === "excluded") return outcome;
        if (outcome === "offered") {
          const written = await tx.$executeRaw(Prisma.sql`
          UPDATE "User" u SET "creatorTrialOfferAt" = ${offeredAt}, "updatedAt" = NOW()
          WHERE u.id = ${id} AND u."creatorTrialOfferAt" IS NULL
            AND u."creatorTrialAcceptedAt" IS NULL
            AND (u."stripeSubscriptionId" IS NULL OR EXISTS (
              SELECT 1 FROM "BrandMembership" m WHERE m."creatorId" = u.id
              AND m."brandId" = ${CATALYST_ORG_ID}))`);
          if (written !== 1)
            throw new Error(
              "Trial offer eligibility changed; rerun the dry-run",
            );
        }
        if (groupId) {
          // Only membership identity; never copy community-private fields or
          // remove Catalyst membership (it still supplies billing provenance).
          await tx.$executeRaw(Prisma.sql`
          INSERT INTO "BrandMembership" (id, "brandId", "creatorId", "joinedAt", "discordDigestEnabled")
          VALUES (${randomUUID()}, ${groupId}, ${id}, NOW(), false)
          ON CONFLICT ("brandId", "creatorId") DO NOTHING`);
        }
        return outcome;
      }),
  };
}

export function parseArguments(args: string[]) {
  const allowed = /^(--apply|--before=.+|--group-id=.+)$/;
  if (args.some((arg) => !allowed.test(arg)))
    throw new Error("Unknown argument");
  const cutoff = args.filter((arg) => arg.startsWith("--before="));
  const groups = args.filter((arg) => arg.startsWith("--group-id="));
  if (
    cutoff.length !== 1 ||
    groups.length > 1 ||
    args.filter((arg) => arg === "--apply").length > 1
  )
    throw new Error(
      "Supply exactly one fixed --before ISO timestamp and at most one group/apply option",
    );
  const iso = cutoff[0].slice("--before=".length);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(iso) ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString() !==
      (iso.includes(".") ? iso : iso.replace("Z", ".000Z"))
  )
    throw new Error("--before must be an explicit UTC ISO timestamp");
  return {
    before: new Date(iso),
    apply: args.includes("--apply"),
    groupId: groups[0]?.slice("--group-id=".length),
  };
}
export function verifyDatabaseTarget(raw: string | undefined): void {
  if (!raw) throw new Error("DATABASE_URL is required");
  const url = new URL(raw);
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(
    url.hostname,
  );
  const production =
    url.hostname === `db.${PRODUCTION_PROJECT_REF}.supabase.co` ||
    (url.hostname.endsWith(".pooler.supabase.com") &&
      decodeURIComponent(url.username) ===
        `postgres.${PRODUCTION_PROJECT_REF}`);
  if (!local && !production)
    throw new Error("Database does not match the verified RippleUGC project");
}
async function main() {
  const options = parseArguments(process.argv.slice(2));
  verifyDatabaseTarget(process.env.DATABASE_URL);
  const db = new PrismaClient();
  try {
    const result = await enrollCreatorTrialOffers(
      createEnrollmentStore(db),
      options,
    );
    console.log(
      JSON.stringify({ ...result, cutoff: options.before.toISOString() }),
    );
  } finally {
    await db.$disconnect();
  }
}
if (basename(process.argv[1] ?? "") === "enroll-creator-trial-offer.ts") {
  main().catch((error: unknown) => {
    // Database errors may embed credentials or row data. Report only the class
    // and structured Prisma code; safe validation errors are written by us.
    const detail =
      error instanceof Error && error.name === "Error"
        ? error.message
        : error instanceof Error
          ? error.name
          : "Unknown error";
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string" &&
      /^P\d{4}$/.test(error.code)
        ? error.code
        : "";
    console.error(
      `Trial enrollment failed (${detail} ${code}). Earlier rows may have committed; rerun the same cutoff after repair.`,
    );
    process.exitCode = 1;
  });
}
