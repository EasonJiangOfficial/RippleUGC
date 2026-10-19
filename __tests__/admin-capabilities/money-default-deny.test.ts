/**
 * MONEY IS DENIED BY DEFAULT, ONE GRANT AT A TIME.
 *
 * Non-negotiable from the brief: *"Money paths (escrow, invoices, payouts,
 * credits, Stripe) are especially sensitive — a scoped admin must not reach
 * them unless explicitly granted."*
 *
 * For every sensitive grant, an admin holding EVERY OTHER grant that exists is
 * still refused. Holding almost everything is the strongest form of the test:
 * if that cannot reach the money, no narrower grant can.
 *
 * The four mandatory rows (escrow adjust, invoice send, credits, impersonate)
 * additionally get a source-order proof that a refusal WRITES NOTHING: the auth
 * check precedes every prisma call in every handler in the file.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const getServerSessionMock = vi.fn();
const findUniqueMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUniqueMock(...a) } },
}));

import { requireAdmin } from "@/lib/admin-auth";
import { ADMIN_GRANTS, GRANT_IS_SENSITIVE, type AdminGrant } from "@/lib/admin/surfaces";
import { sanitizeGrants } from "@/lib/admin/surfaces";

const ROOT = process.cwd();
const SENSITIVE = ADMIN_GRANTS.filter((g) => GRANT_IS_SENSITIVE[g]);

beforeEach(() => {
  vi.clearAllMocks();
  getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
});

describe("holding everything except one sensitive grant does not reach it", () => {
  it("there are sensitive grants to test", () => {
    expect(SENSITIVE.length).toBe(14);
  });

  it.each(SENSITIVE)("%s is still refused", async (grant) => {
    // Everything else, sanitised so no orphan action is silently dropped.
    const everythingElse = sanitizeGrants(
      ADMIN_GRANTS.filter((g) => g !== grant) as AdminGrant[],
    );
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: everythingElse,
    });
    const res = await requireAdmin(grant);
    expect(res.error?.status, grant).toBe(403);
  });

  it.each(SENSITIVE)("%s IS reached once it is explicitly granted", async (grant) => {
    findUniqueMock.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: sanitizeGrants([
        grant,
        // An action needs its page; harmless for a page grant.
        `page:${grant.startsWith("page:") ? grant.slice(5) : grant.split(".")[0]}`,
      ]),
    });
    expect((await requireAdmin(grant)).error, grant).toBeNull();
  });

  it("a plain creator with an empty column reaches none of them", async () => {
    findUniqueMock.mockResolvedValue({ adminRole: "USER", adminCapabilities: [] });
    for (const g of SENSITIVE) {
      expect((await requireAdmin(g)).error?.status, g).toBe(403);
    }
  });
});

describe("a refusal writes NOTHING — the guard precedes every database call", () => {
  const MANDATORY = [
    "app/api/admin/escrow/[brandId]/adjust/route.ts",
    "app/api/admin/brand-billing/invoice/route.ts",
    "app/api/admin/credits/[userId]/route.ts",
    "app/api/admin/posts/[id]/snapchat-refund/route.ts",
    "app/api/admin/impersonate/route.ts",
  ];

  it.each(MANDATORY)("%s", (rel) => {
    const src = fs
      .readFileSync(path.join(ROOT, rel), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    // Split into handler bodies. Every one must guard before it touches data.
    const starts = [...src.matchAll(/(?:export\s+)?async function \w+/g)].map(
      (m) => m.index as number,
    );
    expect(starts.length, `${rel} has no handlers`).toBeGreaterThan(0);

    starts.forEach((start, i) => {
      const body = src.slice(start, starts[i + 1] ?? src.length);
      const auth = body.search(/await require(?:Admin|AdminAny)\(/);
      const db = body.search(/\b(prisma|tx)\./);
      if (auth === -1 && db === -1) return; // a pure helper
      expect(auth, `${rel}: a handler touches data without a guard`).toBeGreaterThan(-1);
      if (db !== -1) {
        expect(auth, `${rel}: the guard must come first`).toBeLessThan(db);
      }
    });
  });
});
