/**
 * Offer the new creator trial to previous creators, including Creator Catalyst.
 * Dry-run by default. Requires a FIXED --before instant on every invocation.
 *
 * This only offers access: acceptance starts the clock and funds credits.
 * It never changes plans, subscriptions, expiries, credits or loyalty markers.
 * Includes paid legacy creators and operator-comped creators. Existing billing
 * anchors are preserved. Ripple Creators means all platform creators, not a group.
 * --effective-at is the future instant when the Decide screen must begin.
 *
 * node --env-file=<verified-env> --import tsx scripts/enroll-creator-trial-offer.ts \
 *   --before=2026-09-07T07:00:00.000Z --effective-at=2026-09-07T07:00:00.000Z [--apply]
 */
import { Prisma, PrismaClient } from "@prisma/client";
import { basename } from "node:path";

const PRODUCTION_PROJECT_REF = "tsvfsdtcvxfwqqogjtab";

export interface Candidate {
  id: string;
  createdAt: Date;
  role: string;
  isCreatorEnabled: boolean;
  isCoachingAccount: boolean;
  plan: string;
  stripeSubscriptionId: string | null;
  creatorTrialOfferAt: Date | null;
  creatorTrialAcceptedAt: Date | null;
  creatorTrialCompletedAt: Date | null;
}
export type Outcome = "excluded" | "offered" | "already-offered" | "accepted";
export function classifyCandidate(user: Candidate, before: Date): Outcome {
  if (
    user.createdAt >= before ||
    user.plan === "ADMIN" ||
    user.isCoachingAccount ||
    (user.role !== "CREATOR" && !user.isCreatorEnabled)
  )
    return "excluded";
  if (user.creatorTrialAcceptedAt || user.creatorTrialCompletedAt)
    return "accepted";
  return user.creatorTrialOfferAt ? "already-offered" : "offered";
}

export interface EnrollmentStore {
  listCandidates(before: Date): Promise<Candidate[]>;
  /** Recheck creator eligibility under a row lock; preserve billing anchors. */
  enroll(id: string, before: Date, effectiveAt: Date): Promise<Outcome>;
}
export interface EnrollmentSummary {
  candidates: number;
  excluded: number;
  offered: number;
  alreadyOffered: number;
  accepted: number;
  apply: boolean;
}
export async function enrollCreatorTrialOffers(
  store: EnrollmentStore,
  options: {
    before: Date;
    effectiveAt: Date;
    apply?: boolean;
  },
): Promise<EnrollmentSummary> {
  const effectiveAt = options.effectiveAt;
  if (
    !Number.isFinite(options.before.getTime()) ||
    !Number.isFinite(effectiveAt.getTime()) ||
    options.before > effectiveAt
  )
    throw new Error(
      "A valid fixed cutoff at or before the effective time is required",
    );
  const rows = await store.listCandidates(options.before);
  const result: EnrollmentSummary = {
    candidates: rows.length,
    excluded: 0,
    offered: 0,
    alreadyOffered: 0,
    accepted: 0,
    apply: options.apply === true,
  };
  for (const row of rows) {
    const outcome = options.apply
      ? await store.enroll(row.id, options.before, effectiveAt)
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
    u.plan, u."stripeSubscriptionId", u."creatorTrialOfferAt", u."creatorTrialAcceptedAt", u."creatorTrialCompletedAt"
  FROM "User" u`;
export function createEnrollmentStore(db: PrismaClient): EnrollmentStore {
  return {
    listCandidates: (before) =>
      db.$queryRaw<Candidate[]>(Prisma.sql`${candidateSelect}
      WHERE u."createdAt" < ${before} AND (u.role = 'CREATOR' OR u."isCreatorEnabled")
      ORDER BY u.id`),
    enroll: (id, before, effectiveAt) =>
      db.$transaction(async (tx) => {
        const [user] = await tx.$queryRaw<
          Candidate[]
        >(Prisma.sql`${candidateSelect}
        WHERE u.id = ${id} FOR UPDATE OF u`);
        if (!user) return "excluded";
        const outcome = classifyCandidate(user, before);
        if (outcome === "excluded") return outcome;
        if (outcome === "offered") {
          const written = await tx.$executeRaw(Prisma.sql`
          UPDATE "User" u SET "creatorTrialOfferAt" = ${effectiveAt}, "updatedAt" = NOW()
          WHERE u.id = ${id} AND u."creatorTrialOfferAt" IS NULL
            AND u."creatorTrialAcceptedAt" IS NULL
            AND u."creatorTrialCompletedAt" IS NULL`);
          if (written !== 1)
            throw new Error(
              "Trial offer eligibility changed; rerun the dry-run",
            );
        }
        return outcome;
      }),
  };
}

export function parseArguments(args: string[]) {
  if (
    args.some((arg) => !/^(--apply|--before=.+|--effective-at=.+)$/.test(arg))
  )
    throw new Error("Unknown argument");
  if (args.filter((arg) => arg === "--apply").length > 1)
    throw new Error("Duplicate --apply");
  const instant = (key: string) => {
    const values = args.filter((arg) => arg.startsWith(`${key}=`));
    if (values.length !== 1)
      throw new Error(`Supply exactly one ${key} UTC ISO timestamp`);
    const iso = values[0].slice(key.length + 1);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(iso) ||
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString() !==
        (iso.includes(".") ? iso : iso.replace("Z", ".000Z"))
    )
      throw new Error(`${key} must be an explicit UTC ISO timestamp`);
    return new Date(iso);
  };
  return {
    before: instant("--before"),
    effectiveAt: instant("--effective-at"),
    apply: args.includes("--apply"),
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
      JSON.stringify({
        ...result,
        cutoff: options.before.toISOString(),
        effectiveAt: options.effectiveAt.toISOString(),
      }),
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
