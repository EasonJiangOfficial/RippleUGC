/**
 * Integration flow: brand logo upload → settings endpoint reflects it.
 *
 * POST /api/brand/logo uploads, persists brandLogo path on the user record.
 * GET  /api/brand/settings must return the updated brandLogo.
 *
 * Storage is mocked — we don't actually upload to S3.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        if (!select) return u;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k] ?? null;
        return out;
      }),
      findFirst: vi.fn(async () => null),
      update: vi.fn(async ({ where, data, select }: any) => {
        const u = store.users.get(where.id);
        if (!u) throw new Error("Not found");
        const merged = { ...u, ...data };
        store.users.set(where.id, merged);
        if (!select) return merged;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (merged as any)[k] ?? null;
        return out;
      }),
    },
    // requireBrandSession/requireBrandOwner resolve non-BRAND-role callers
    // through their BrandTeamMember rows — no seats exist in this flow, so a
    // CREATOR session resolves to no org (403).
    brandTeamMember: {
      findMany: vi.fn(async () => []),
    },
  };
  return { prisma };
});

const uploadBuffer = vi.hoisted(() => vi.fn(async () => {}));
const createSignedDownloadUrl = vi.hoisted(() =>
  vi.fn(async (p: string) => `https://signed/${p}`)
);
const deleteStorageObject = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer,
  createSignedDownloadUrl,
  deleteStorageObject,
}));

const logoRoute = await import("@/app/api/brand/logo/route");
const settingsRoute = await import("@/app/api/brand/settings/route");

function asBrand(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "brand@test.com" },
  });
}
function asCreator(userId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR", email: "c@test.com" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
});

describe("Flow: brand logo upload → settings contract reflects it", () => {
  it("upload sets brandLogo, settings endpoint returns it", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, {
      id: brandId,
      role: "BRAND",
      email: "brand@test.com",
      brandLogo: null,
      brandName: "Acme",
      name: "Acme Inc",
      brandWebsite: null,
      brandColors: null,
      brandSlug: null,
    });
    asBrand(brandId);

    // Build a fake multipart upload with a small PNG
    const fakePng = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: "image/png",
    });
    const form = new FormData();
    form.append("file", fakePng, "logo.png");

    const uploadReq = new NextRequest("https://test.app/api/brand/logo", {
      method: "POST",
      body: form,
    });
    const uploadRes = await logoRoute.POST(uploadReq);
    expect(uploadRes.status).toBe(200);
    const uploadBody = await uploadRes.json();
    expect(uploadBody.imageUrl).toContain("/api/brand/logo?v=");

    // storage was called
    expect(uploadBuffer).toHaveBeenCalledWith(
      `brand-logos/${brandId}/logo.jpg`,
      expect.any(Buffer),
      "image/png"
    );

    // brandLogo is persisted
    expect(store.users.get(brandId)!.brandLogo).toBe(
      `brand-logos/${brandId}/logo.jpg`
    );

    // Settings endpoint returns it
    const settingsRes = await settingsRoute.GET();
    expect(settingsRes.status).toBe(200);
    const settings = await settingsRes.json();
    expect(settings.brandLogo).toBe(`brand-logos/${brandId}/logo.jpg`);
    expect(settings.brandName).toBe("Acme");
  });

  it("rejects non-brand users from uploading", async () => {
    store.users.set("u1", { id: "u1", role: "CREATOR" });
    asCreator("u1");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([1])], { type: "image/png" }), "x.png");
    const res = await logoRoute.POST(
      new NextRequest("https://test.app/api/brand/logo", { method: "POST", body: form })
    );
    expect(res.status).toBe(403);
  });

  it("rejects disallowed mime types", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, { id: brandId, role: "BRAND", brandLogo: null });
    asBrand(brandId);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([1])], { type: "image/gif" }), "x.gif");
    const res = await logoRoute.POST(
      new NextRequest("https://test.app/api/brand/logo", { method: "POST", body: form })
    );
    expect(res.status).toBe(400);
  });
});
