/**
 * Integration tests for the /api/communities collection + detail handlers.
 *
 * The route handlers are imported directly and called with mocked NextAuth
 * sessions, a Prisma mock, and `COMMUNITY_ENABLED=true`. We exercise:
 *
 *   - POST   /api/communities            → creates and promotes role
 *   - POST   /api/communities (dup)      → 409 one-community-per-owner
 *   - PATCH  /api/communities/[id]       → 403 for non-owner
 *   - DELETE /api/communities/[id]       → cascades memberships (soft-marks
 *                                          ACTIVE → LEFT, then deletes)
 *
 * Resend is mocked. Prisma is mocked with an in-memory store (matches the
 * codebase pattern in lib/__tests__/brand-inspiration-lifecycle.test.ts) so
 * relational lookups and the one-owner unique constraint are exercised
 * realistically without a live DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Force feature flag ON before module load ──────────────────────────────
process.env.NEXT_PUBLIC_COMMUNITY_ENABLED = "true";
process.env.RESEND_API_KEY = "re_test_communities";
process.env.NEXTAUTH_URL = "https://app.test";

// COMMUNITY_ENABLED is captured at import time inside lib/feature-flags.ts.
// Mock the module so the route handlers see it as `true`.
vi.mock("@/lib/feature-flags", () => ({
  COMMUNITY_ENABLED: true,
  YOUTUBE_ENABLED: false,
}));

// ─── Mock next-auth ────────────────────────────────────────────────────────
const mockGetServerSession = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));

vi.mock("@/lib/auth", () => ({
  authOptions: { providers: [] },
}));

// Mock @/lib/community since the [id] route uses requireCommunityOwner.
vi.mock("@/lib/community", async () => {
  // The community guard reads the same prisma mock we set up below — the
  // implementation is small enough to inline a faithful copy here.
  const prismaModule = (await import("@/lib/prisma")) as unknown as {
    prisma: {
      community: {
        findUnique: (args: {
          where: { id: string };
        }) => Promise<{ ownerId: string } | null>;
      };
    };
  };
  const { prisma } = prismaModule;
  const { NextResponse } = await import("next/server");
  return {
    requireCommunityOwner: async (
      _req: unknown,
      userId: string | null | undefined,
      communityId: string,
    ) => {
      if (!userId) {
        return {
          ok: false,
          data: null,
          error: NextResponse.json(
            { error: "Unauthorized" },
            { status: 401 },
          ),
        };
      }
      const c = await prisma.community.findUnique({
        where: { id: communityId },
      });
      if (!c) {
        return {
          ok: false,
          data: null,
          error: NextResponse.json({ error: "Not found" }, { status: 404 }),
        };
      }
      if (c.ownerId !== userId) {
        return {
          ok: false,
          data: null,
          error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
        };
      }
      return {
        ok: true,
        data: { communityId },
        error: null,
      };
    },
  };
});

// ─── Mock Resend ────────────────────────────────────────────────────────────
vi.mock("resend", () => ({
  Resend: class MockResend {
    emails = { send: vi.fn().mockResolvedValue({ id: "email-123" }) };
  },
}));

// ─── Mock Prisma ────────────────────────────────────────────────────────────

interface UserRow {
  id: string;
  role: "CREATOR" | "BRAND" | "COMMUNITY_OWNER";
}

interface CommunityRow {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  description: string | null;
  logoPath: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  defaultTheme: "LIGHT" | "DARK" | "SYSTEM";
  headingFont: string | null;
  bodyFont: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  licensePlan: "FREE" | "PRO" | "ADMIN";
  licenseSeats: number;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
}

interface MembershipRow {
  id: string;
  communityId: string;
  creatorId: string;
  status: "ACTIVE" | "REMOVED" | "LEFT";
  leftAt: Date | null;
}

const store = vi.hoisted(() => ({
  users: new Map<string, { id: string; role: string; email: string | null; name: string | null }>(),
  communities: new Map<string, CommunityRow>(),
  memberships: [] as MembershipRow[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = (prefix: string) => `${prefix}-${++store.seq}`;

  // Helper: make a community row from a partial create payload.
  const makeCommunity = (data: Partial<CommunityRow>): CommunityRow => ({
    id: genId("community"),
    ownerId: data.ownerId!,
    name: data.name ?? "Untitled",
    slug: data.slug ?? "untitled",
    description: data.description ?? null,
    logoPath: null,
    primaryColor: data.primaryColor ?? null,
    secondaryColor: data.secondaryColor ?? null,
    defaultTheme: data.defaultTheme ?? "SYSTEM",
    headingFont: data.headingFont ?? null,
    bodyFont: data.bodyFont ?? null,
    customDomain: data.customDomain ?? null,
    customDomainVerified: false,
    licensePlan: "FREE",
    licenseSeats: 0,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripePriceId: null,
  });

  type Where = Record<string, unknown>;

  const findCommunity = (where: Where): CommunityRow | null => {
    if (where.id) {
      return store.communities.get(where.id as string) ?? null;
    }
    if (where.slug) {
      for (const c of store.communities.values()) {
        if (c.slug === where.slug) return c;
      }
      return null;
    }
    if (where.ownerId) {
      for (const c of store.communities.values()) {
        if (c.ownerId === where.ownerId) return c;
      }
      return null;
    }
    if (where.customDomain) {
      for (const c of store.communities.values()) {
        if (c.customDomain === where.customDomain) return c;
      }
      return null;
    }
    return null;
  };

  const buildTxClient = () => ({
    community: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        // P2002 simulation: if owner already has a community, throw a Prisma
        // unique-constraint error.
        if (
          data.ownerId &&
          findCommunity({ ownerId: data.ownerId })
        ) {
          const e = new Error("Unique constraint failed") as Error & {
            code: string;
          };
          e.code = "P2002";
          throw e;
        }
        if (data.slug && findCommunity({ slug: data.slug })) {
          const e = new Error("Unique constraint failed") as Error & {
            code: string;
          };
          e.code = "P2002";
          throw e;
        }
        const row = makeCommunity(data as Partial<CommunityRow>);
        store.communities.set(row.id, row);
        return row;
      },
      delete: async ({ where }: { where: Where }) => {
        const c = findCommunity(where);
        if (!c) {
          const e = new Error("Not found") as Error & { code: string };
          e.code = "P2025";
          throw e;
        }
        store.communities.delete(c.id);
        // Cascade memberships
        for (let i = store.memberships.length - 1; i >= 0; i--) {
          if (store.memberships[i]!.communityId === c.id) {
            store.memberships.splice(i, 1);
          }
        }
        return c;
      },
    },
    communityMembership: {
      updateMany: async ({
        where,
        data,
      }: {
        where: { communityId: string; status: string };
        data: { status: string; leftAt: Date };
      }) => {
        let count = 0;
        for (const m of store.memberships) {
          if (
            m.communityId === where.communityId &&
            m.status === where.status
          ) {
            m.status = data.status as MembershipRow["status"];
            m.leftAt = data.leftAt;
            count++;
          }
        }
        return { count };
      },
    },
    user: {
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { role: string };
      }) => {
        const u = store.users.get(where.id);
        if (!u) throw new Error("User not found");
        u.role = data.role;
        return u;
      },
    },
  });

  const prisma = {
    community: {
      findUnique: async ({ where }: { where: Where }) =>
        findCommunity(where),
      findFirst: async ({ where }: { where: Where }) => {
        // PATCH route uses { customDomain, id: { not: id } } for domain
        // uniqueness check.
        const list = [...store.communities.values()];
        return (
          list.find((c) => {
            if (where.customDomain && c.customDomain !== where.customDomain)
              return false;
            const idClause = where.id as { not?: string } | string | undefined;
            if (
              idClause &&
              typeof idClause === "object" &&
              "not" in idClause &&
              c.id === idClause.not
            ) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
      update: async ({
        where,
        data,
      }: {
        where: Where;
        data: Record<string, unknown>;
      }) => {
        const c = findCommunity(where);
        if (!c) {
          const e = new Error("Not found") as Error & { code: string };
          e.code = "P2025";
          throw e;
        }
        Object.assign(c, data);
        return c;
      },
    },
    communityMembership: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        store.memberships.find(
          (m) =>
            (where.creatorId === undefined ||
              m.creatorId === where.creatorId) &&
            (where.communityId === undefined ||
              m.communityId === where.communityId) &&
            (where.status === undefined || m.status === where.status),
        ) ?? null,
      findMany: async ({
        where,
      }: {
        where: { communityId: string; status: string };
      }) => {
        return store.memberships
          .filter(
            (m) =>
              m.communityId === where.communityId &&
              m.status === where.status,
          )
          .map((m) => {
            const u = store.users.get(m.creatorId);
            return {
              id: m.id,
              creator: { email: u?.email ?? null, name: u?.name ?? null },
            };
          });
      },
    },
    user: {
      findUnique: async ({
        where,
      }: {
        where: { id: string };
      }) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        return { ...u };
      },
    },
    $transaction: async <T,>(
      fn: (tx: ReturnType<typeof buildTxClient>) => Promise<T>,
    ): Promise<T> => fn(buildTxClient()),
  };

  return { prisma };
});

// Now import the handlers AFTER all mocks are set up.
import { POST as createCommunity } from "@/app/api/communities/route";
import {
  PATCH as patchCommunity,
  DELETE as deleteCommunity,
} from "@/app/api/communities/[id]/route";
import { NextRequest } from "next/server";

// ─── Test helpers ───────────────────────────────────────────────────────────

function reset() {
  store.users.clear();
  store.communities.clear();
  store.memberships.length = 0;
  store.seq = 0;
  mockGetServerSession.mockReset();
}

function addUser(args: {
  id?: string;
  role?: "CREATOR" | "BRAND" | "COMMUNITY_OWNER";
  email?: string | null;
  name?: string | null;
} = {}): string {
  const id = args.id ?? `user-${++store.seq}`;
  store.users.set(id, {
    id,
    role: args.role ?? "CREATOR",
    email: args.email ?? `${id}@test.com`,
    name: args.name ?? null,
  });
  return id;
}

function addMembership(args: {
  communityId: string;
  creatorId: string;
}): string {
  const id = `membership-${++store.seq}`;
  store.memberships.push({
    id,
    communityId: args.communityId,
    creatorId: args.creatorId,
    status: "ACTIVE",
    leftAt: null,
  });
  return id;
}

function setSession(userId: string | null) {
  if (userId === null) {
    mockGetServerSession.mockResolvedValue(null);
    return;
  }
  const u = store.users.get(userId);
  mockGetServerSession.mockResolvedValue({
    user: { id: userId, role: u?.role ?? "CREATOR" },
  });
}

function makeJsonRequest(
  url: string,
  body: unknown,
  method = "POST",
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("POST /api/communities", () => {
  beforeEach(reset);

  it("creates a community and promotes the user to COMMUNITY_OWNER", async () => {
    const userId = addUser({ role: "CREATOR" });
    setSession(userId);

    const req = makeJsonRequest("https://app.test/api/communities", {
      name: "Acme Coaches",
      slug: "acme-coaches",
      description: "A community for coaches",
    });

    const res = await createCommunity(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Acme Coaches");
    expect(body.slug).toBe("acme-coaches");
    expect(body.ownerId).toBe(userId);

    // Role promoted
    expect(store.users.get(userId)?.role).toBe("COMMUNITY_OWNER");
  });

  it("returns 409 when the same owner attempts to create a second community", async () => {
    const userId = addUser({ role: "CREATOR" });
    setSession(userId);

    const first = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "First",
        slug: "first-community",
      }),
    );
    expect(first.status).toBe(201);

    setSession(userId);
    const second = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "Second",
        slug: "second-community",
      }),
    );
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.error).toMatch(/already own/i);
  });

  it("returns 401 when there is no session", async () => {
    setSession(null);
    const res = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "X",
        slug: "x-slug",
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe("PATCH /api/communities/[id]", () => {
  beforeEach(reset);

  it("returns 403 for a non-owner", async () => {
    const ownerId = addUser({ role: "COMMUNITY_OWNER" });
    const otherId = addUser({ role: "CREATOR" });

    // Pre-seed an owned community.
    setSession(ownerId);
    const created = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "Owned",
        slug: "owned-community",
      }),
    );
    const community = await created.json();

    // Non-owner attempts to PATCH.
    setSession(otherId);
    const patchReq = makeJsonRequest(
      `https://app.test/api/communities/${community.id}`,
      { name: "Hijacked" },
      "PATCH",
    );
    const res = await patchCommunity(patchReq, {
      params: Promise.resolve({ id: community.id }),
    });
    expect(res.status).toBe(403);
  });

  it("allows the owner to update name", async () => {
    const ownerId = addUser({ role: "CREATOR" });
    setSession(ownerId);
    const created = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "Original",
        slug: "original-community",
      }),
    );
    const community = await created.json();

    setSession(ownerId);
    const patchReq = makeJsonRequest(
      `https://app.test/api/communities/${community.id}`,
      { name: "Renamed" },
      "PATCH",
    );
    const res = await patchCommunity(patchReq, {
      params: Promise.resolve({ id: community.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("Renamed");
  });
});

describe("DELETE /api/communities/[id]", () => {
  beforeEach(reset);

  it("cascades memberships when the owner deletes the community", async () => {
    const ownerId = addUser({ role: "CREATOR" });
    setSession(ownerId);
    const created = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "ToDelete",
        slug: "todelete-community",
      }),
    );
    const community = await created.json();

    // Add 2 active memberships.
    const m1 = addUser();
    const m2 = addUser();
    addMembership({ communityId: community.id, creatorId: m1 });
    addMembership({ communityId: community.id, creatorId: m2 });

    expect(
      store.memberships.filter((m) => m.communityId === community.id),
    ).toHaveLength(2);

    setSession(ownerId);
    const deleteReq = new NextRequest(
      `https://app.test/api/communities/${community.id}`,
      { method: "DELETE" },
    );
    const res = await deleteCommunity(deleteReq, {
      params: Promise.resolve({ id: community.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    // Community is gone, memberships cascaded.
    expect(store.communities.has(community.id)).toBe(false);
    expect(
      store.memberships.filter((m) => m.communityId === community.id),
    ).toHaveLength(0);
  });

  it("returns 403 for a non-owner attempting delete", async () => {
    const ownerId = addUser({ role: "CREATOR" });
    setSession(ownerId);
    const created = await createCommunity(
      makeJsonRequest("https://app.test/api/communities", {
        name: "Locked",
        slug: "locked-community",
      }),
    );
    const community = await created.json();

    const intruderId = addUser({ role: "CREATOR" });
    setSession(intruderId);
    const deleteReq = new NextRequest(
      `https://app.test/api/communities/${community.id}`,
      { method: "DELETE" },
    );
    const res = await deleteCommunity(deleteReq, {
      params: Promise.resolve({ id: community.id }),
    });
    expect(res.status).toBe(403);

    // Community still exists.
    expect(store.communities.has(community.id)).toBe(true);
  });
});
