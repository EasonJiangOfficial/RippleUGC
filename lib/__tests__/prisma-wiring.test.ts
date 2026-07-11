import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Wiring test: prove that lib/prisma.ts actually feeds the env-bounded URL into
 * the PrismaClient constructor when the knobs are set — and, critically, that
 * it passes NO datasources override when they are unset (the byte-identical
 * rollout-safety property).
 *
 * We mock @prisma/client so no real client is constructed, capture the exact
 * constructor options, and reset the module registry + the global singleton
 * between cases so each import re-runs lib/prisma.ts fresh.
 */
describe("lib/prisma construction wiring", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...OLD_ENV };
    delete process.env.PRISMA_CONNECTION_LIMIT;
    delete process.env.PRISMA_POOL_TIMEOUT;
    // lib/prisma caches the client on globalThis in non-production — clear it so
    // the `?? new PrismaClient(...)` branch runs on every import.
    delete (globalThis as unknown as { prisma?: unknown }).prisma;
  });

  afterEach(() => {
    process.env = OLD_ENV;
    vi.doUnmock("@prisma/client");
    vi.restoreAllMocks();
  });

  it("passes a bounded datasource URL to PrismaClient when the env knobs are set", async () => {
    process.env.DATABASE_URL = "postgresql://appuser:pw@db.example.com:6543/postgres";
    process.env.PRISMA_CONNECTION_LIMIT = "7";

    const ctor = vi.fn();
    vi.doMock("@prisma/client", () => ({
      PrismaClient: class {
        constructor(options: unknown) {
          ctor(options);
        }
      },
    }));

    await import("@/lib/prisma");

    expect(ctor).toHaveBeenCalledTimes(1);
    const options = ctor.mock.calls[0][0] as {
      datasources?: { db?: { url?: string } };
    };
    expect(options.datasources?.db?.url).toBe(
      "postgresql://appuser:pw@db.example.com:6543/postgres?connection_limit=7",
    );
  });

  it("passes NO datasources override when the env knobs are unset (byte-identical)", async () => {
    process.env.DATABASE_URL = "postgresql://appuser:pw@db.example.com:6543/postgres";

    const ctor = vi.fn();
    vi.doMock("@prisma/client", () => ({
      PrismaClient: class {
        constructor(options: unknown) {
          ctor(options);
        }
      },
    }));

    await import("@/lib/prisma");

    expect(ctor).toHaveBeenCalledTimes(1);
    const options = ctor.mock.calls[0][0] as Record<string, unknown>;
    // The log option is still present; the datasources override must NOT be.
    expect(options).not.toHaveProperty("datasources");
  });
});
