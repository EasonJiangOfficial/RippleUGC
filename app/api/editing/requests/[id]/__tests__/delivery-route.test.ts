/**
 * `GET /api/editing/requests/[id]/delivery` — the `/auto-edit` deliveries
 * page's per-item download link.
 *
 * ═══ THE PROPERTY THIS FILE EXISTS TO PROVE ════════════════════════════════
 * A creator may only download THEIR OWN delivered cut. The scoping is a
 * `findFirst({ where: { id, creatorUserId } })` — a second creator's request id
 * simply does not match, and a miss is indistinguishable from a genuine 404
 * (this repo's convention for every asset-access denial: a 403 would confirm
 * the id exists to a caller probing at random).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  request: null as Record<string, unknown> | null,
  where: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        db.where = where;
        return db.request;
      }),
    },
  },
}));

const mockSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockSession(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const signUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...args: unknown[]) => signUrl(...args),
}));

import { GET } from "../delivery/route";

const CREATOR = "u_creator";
const OTHER = "u_other_creator";
const REQUEST_ID = "edit_1";

function ctx() {
  return { params: Promise.resolve({ id: REQUEST_ID }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.request = null;
  db.where = null;
  mockSession.mockReturnValue({ userId: CREATOR, plan: "MAX", error: null });
  signUrl.mockResolvedValue("https://signed.example/delivered.mp4");
});

describe("GET /api/editing/requests/[id]/delivery", () => {
  it("signs a URL for the request's own DELIVERED asset", async () => {
    db.request = {
      status: "DELIVERED",
      deliveredAssetPath: `edit-deliveries/${REQUEST_ID}/cut.mp4`,
    };

    const res = await GET(new Request("http://localhost"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe("https://signed.example/delivered.mp4");
    expect(signUrl).toHaveBeenCalledWith(
      `edit-deliveries/${REQUEST_ID}/cut.mp4`,
      expect.any(Number),
    );
    // The IDOR guard: the query is scoped to the session creator.
    expect(db.where).toMatchObject({ id: REQUEST_ID, creatorUserId: CREATOR });
  });

  it("404s a request that belongs to a DIFFERENT creator — never a bare bucket path", async () => {
    // The fake DB is scoped exactly like the real Prisma query: a where-clause
    // naming another creator's id matches nothing.
    db.request = null;

    const res = await GET(new Request("http://localhost"), ctx());
    expect(res.status).toBe(404);
    expect(signUrl).not.toHaveBeenCalled();
    expect(db.where).toMatchObject({ id: REQUEST_ID, creatorUserId: CREATOR });
    void OTHER; // documents which principal the 404 stands in for
  });

  it("404s a request that has not been delivered yet", async () => {
    db.request = { status: "CLAIMED", deliveredAssetPath: null };
    const res = await GET(new Request("http://localhost"), ctx());
    expect(res.status).toBe(404);
    expect(signUrl).not.toHaveBeenCalled();
  });

  it("404s rather than signs a path outside this request's delivery namespace", async () => {
    // Should never happen (the path is server-derived at delivery), but a
    // stray/foreign path must never be handed to the signer.
    db.request = { status: "DELIVERED", deliveredAssetPath: "edit-deliveries/other-request/cut.mp4" };
    const res = await GET(new Request("http://localhost"), ctx());
    expect(res.status).toBe(404);
    expect(signUrl).not.toHaveBeenCalled();
  });

  it("502s (never a raw error, never a bare URL) when signing throws", async () => {
    db.request = {
      status: "DELIVERED",
      deliveredAssetPath: `edit-deliveries/${REQUEST_ID}/cut.mp4`,
    };
    signUrl.mockRejectedValueOnce(new Error("bucket unset"));
    const res = await GET(new Request("http://localhost"), ctx());
    expect(res.status).toBe(502);
  });
});
