import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), campaigns: vi.fn(), impersonation: vi.fn() }));
vi.mock("@/lib/editor/creator-session", () => ({ requireCreatorWithPlan: () => mocks.session() }));
vi.mock("@/lib/editor/creator-requests", () => ({ getCreatorEditRequest: (...args: unknown[]) => mocks.read(...args), listPostableCampaigns: (...args: unknown[]) => mocks.campaigns(...args) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => mocks.impersonation() }));
import { GET } from "../route";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ userId: "owner", plan: "LITE", creditMetered: false, error: null });
  mocks.read.mockImplementation(async (owner, id) => owner === "owner" && id === "own" ? { id, notes: "Original private notes", scheduledPostId: null } : null);
  mocks.campaigns.mockResolvedValue([]);
  mocks.impersonation.mockResolvedValue(null);
});
const run = (id = "own", cookie?: string) => GET(new NextRequest("http://localhost/api/editing/requests/own/detail", { headers: cookie ? { cookie } : {} }), { params: Promise.resolve({ id }) });
describe("existing creator request detail", () => {
  it("allows Lite to read its paid history without exposing a new request door", async () => {
    const response = await run();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).request.notes).toBe("Original private notes");
    expect(mocks.read).toHaveBeenCalledWith("owner", "own");
  });
  it("does not disclose another creator's request or query its campaign choices", async () => {
    const response = await run("another-request");
    expect(response.status).toBe(404);
    expect(mocks.campaigns).not.toHaveBeenCalled();
  });
  it("refuses unauthenticated reads before private data", async () => {
    mocks.session.mockResolvedValue({ error: NextResponse.json({}, { status: 401 }) });
    expect((await run()).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("marks admin view as read-only", async () => {
    mocks.impersonation.mockResolvedValue(NextResponse.json({}, { status: 403 }));
    expect((await (await run()).json()).canMutate).toBe(false);
  });
  it.each(["rc_impersonate", "rc_preview_role", "rc_student_view"])("marks %s read-only", async (cookie) => {
    expect((await (await run("own", `${cookie}=present`)).json()).canMutate).toBe(false);
  });
});
