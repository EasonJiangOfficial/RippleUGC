import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockResolve = vi.fn();
const mockArchive = vi.fn();
const mockRestore = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolve(),
}));
vi.mock("@/lib/campaign-archive", () => ({
  archiveCampaign: (...a: unknown[]) => mockArchive(...a),
  restoreCampaign: (...a: unknown[]) => mockRestore(...a),
}));

import { POST, DELETE } from "@/app/api/campaigns/[id]/archive/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new Request("https://app/x");

beforeEach(() => {
  vi.clearAllMocks();
  mockResolve.mockResolvedValue({ actingUserId: "u1", error: null });
});

describe("POST /api/campaigns/[id]/archive — deactivate", () => {
  it("returns the auth error without touching the service", async () => {
    mockResolve.mockResolvedValue({
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(req(), params("c1"));
    expect(res.status).toBe(401);
    expect(mockArchive).not.toHaveBeenCalled();
  });

  it("deactivates an owned active campaign", async () => {
    mockArchive.mockResolvedValue({ ok: true });
    const res = await POST(req(), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deactivated: true });
    expect(mockArchive).toHaveBeenCalledWith("u1", "c1");
  });

  it("404s when not owned / already deactivated (service no-op)", async () => {
    mockArchive.mockResolvedValue({ ok: false });
    const res = await POST(req(), params("c1"));
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/campaigns/[id]/archive — reactivate", () => {
  it("returns the auth error without touching the service", async () => {
    mockResolve.mockResolvedValue({
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await DELETE(req(), params("c1"));
    expect(res.status).toBe(401);
    expect(mockRestore).not.toHaveBeenCalled();
  });

  it("reactivates an archived campaign", async () => {
    mockRestore.mockResolvedValue({ ok: true });
    const res = await DELETE(req(), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reactivated: true });
    expect(mockRestore).toHaveBeenCalledWith("u1", "c1");
  });

  it("409s with the plan-cap message when at the active limit", async () => {
    mockRestore.mockResolvedValue({
      ok: false,
      error:
        "You're at your plan limit of 1 active campaign. Upgrade or archive another to restore this one.",
    });
    const res = await DELETE(req(), params("c1"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/plan limit/i);
  });

  it("404s when not owned / already active (no error message)", async () => {
    mockRestore.mockResolvedValue({ ok: false });
    const res = await DELETE(req(), params("c1"));
    expect(res.status).toBe(404);
  });
});
