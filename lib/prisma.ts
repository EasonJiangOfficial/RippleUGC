import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "./prisma-pool-bound";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
    // Env-activated pool bounding (PRISMA_CONNECTION_LIMIT / PRISMA_POOL_TIMEOUT).
    // Spreads NOTHING when the env vars are unset → byte-identical to before.
    // See lib/prisma-pool-bound.ts.
    ...boundedDatasourcesFromEnv(),
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
