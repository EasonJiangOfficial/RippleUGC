/**
 * One Prisma connection helper for spec-scoped fixtures.
 *
 * Fixtures that set up database state must not each hand-roll a client: every
 * copy is another place the local-database refusal can be forgotten, and that
 * refusal is the only thing standing between a stray `npx playwright test` and
 * the production customer database (see e2e/assert-local-database.ts for the
 * full story). Asserting here means a new fixture inherits the guard instead of
 * having to remember it.
 */

import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import { assertLocalDatabase } from "../assert-local-database";

/** Run `fn` against a short-lived client, refusing any non-local database. */
export async function withPrisma<T>(fn: (prisma: PrismaClient) => Promise<T>): Promise<T> {
  assertLocalDatabase();
  const prisma = new PrismaClient(boundedDatasourcesFromEnv());
  try {
    return await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}
