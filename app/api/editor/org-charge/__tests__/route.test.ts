/**
 * /api/editor/org-charge — session editor only; body.userId is ignored.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
vi.mock("@/lib/platform-org", () => ({
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => null),
}));

import { GET, PATCH } from "../route";

const CREATOR = "u_creator";
const ORG_A = "org_a";

const asEditor = (userId = "ed_org") =>
  authMock.requireEditor.mockResolvedValue({
    userId,
    brandId: ORG_A,
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  });

function patchRequest(body: unknown): Request {
  return new Request("http://localhost/api/editor/org-charge", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  asEditor();
});

describe("GET /api/editor/org-charge", () => {
  it("returns per-creator video counts for the session editor", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({
      brandId: ORG_A,
      editorUserId: "ed_org",
      creatorUserId: CREATOR,
    });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
    });

    const res = await GET(new Request("http://localhost/api/editor/org-charge"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.orgs).toHaveLength(1);
    expect(body.orgs[0].creators[0].videosEdited).toBe(1);
  });
});

describe("PATCH /api/editor/org-charge", () => {
  it("writes the session editor's rates and ignores a foreign userId", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditor("ed_other", { brandId: ORG_A });

    const res = await PATCH(
      patchRequest({
        userId: "ed_other",
        brandId: ORG_A,
        // SPEC CHANGE 2026-10-23: editor-side pay labels move to dollars.
        // A stale client may still send this. It is IGNORED; the column is 0.
        creditsPerVideo: "5.00",
        usdPerVideo: "40.00",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.orgs[0].usdCentsPerVideo).toBe(4000);
    expect(body.orgs[0].usdPerVideoLabel).toBe("40.00");
    expect(fake.getOrgChargeSettings("ed_org", ORG_A)?.creditsPerVideoCents).toBe(0);

    expect(fake.getOrgChargeSettings("ed_other", ORG_A)).toBeNull();
  });

  it("writes a per-video override for the session editor", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({
      brandId: ORG_A,
      editorUserId: "ed_org",
      creatorUserId: CREATOR,
    });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Easy cut",
    });

    const res = await PATCH(
      patchRequest({
        userId: "ed_other",
        scheduledPostId: "p1",
        usdPerVideo: "3.50",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.orgs[0].creators[0].videos[0].usesDefault).toBe(false);
    // SPEC CHANGE 2026-10-23: per-video overrides are dollars only.
    // $3.50 typed -> 350 cents stored -> "3.50" shown.
    expect(body.orgs[0].creators[0].videos[0].usdCents).toBe(350);
    expect(body.orgs[0].creators[0].videos[0].usdLabel).toBe("3.50");
    expect(body.orgs[0].creators[0].videos[0]).not.toHaveProperty("creditsCents");
  });

  it("refuses a stranger", async () => {
    authMock.requireEditor.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      isHeadEditor: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });
    const res = await PATCH(
      patchRequest({
        brandId: ORG_A,
        usdPerVideo: "0",
      }),
    );
    expect(res.status).toBe(403);
  });
});
