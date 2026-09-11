import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ session: vi.fn(), guard: vi.fn(), limit: vi.fn(), confirm: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: f.guard }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: f.limit }));
vi.mock("@/lib/swello/confirmation-service", () => ({ confirmSwelloWarnings: f.confirm, SwelloConfirmationRefusal: class extends Error { constructor(readonly reason: string) { super(reason); } } }));
import { POST } from "@/app/api/posts/[id]/swello/confirm/route";
import { SwelloConfirmationRefusal } from "@/lib/swello/confirmation-service";
const valid = { operationId: "operation", expectedVersion: 2, acknowledged: true };
const request = (body: unknown = valid) => POST(new Request("http://localhost/api/posts/post/swello/confirm", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "post" }) });
beforeEach(() => {
  vi.clearAllMocks(); f.session.mockResolvedValue({ userId: "owner", error: null }); f.guard.mockResolvedValue(null); f.limit.mockResolvedValue({ allowed: true }); f.confirm.mockResolvedValue({ status: "UNKNOWN" });
});
it("uses authenticated owner and route post, returning only the safe result", async () => {
  const response = await request(); expect(response.status).toBe(200); expect(await response.json()).toEqual({ status: "UNKNOWN" });
  expect(f.confirm).toHaveBeenCalledWith({ userId: "owner", scheduledPostId: "post", operationId: "operation", expectedVersion: 2 });
  expect(f.limit).toHaveBeenCalledWith("swello-confirm:owner", { maxRequests: 20, windowSec: 60 });
});
it.each([{ ...valid, acknowledged: false }, { ...valid, force: true }, { ...valid, userId: "foreign" }, { ...valid, expectedVersion: -1 }])("rejects non-acknowledgment input %j", async body => {
  expect((await request(body)).status).toBe(400); expect(f.confirm).not.toHaveBeenCalled();
});
it("rejects unauthenticated requests before service access", async () => {
  f.session.mockResolvedValue({ error: new Response(null, { status: 401 }) }); expect((await request()).status).toBe(401); expect(f.confirm).not.toHaveBeenCalled();
});
it("blocks impersonation and rate limits before claiming", async () => {
  f.guard.mockResolvedValue(new Response(null, { status: 403 })); expect((await request()).status).toBe(403);
  f.guard.mockResolvedValue(null); f.limit.mockResolvedValue({ allowed: false }); expect((await request()).status).toBe(429); expect(f.confirm).not.toHaveBeenCalled();
});
it("returns scoped 404 and suppresses private failure details", async () => {
  f.confirm.mockRejectedValue(new SwelloConfirmationRefusal("NOT_FOUND")); expect((await request()).status).toBe(404);
  f.confirm.mockRejectedValue(new Error("private provider payload")); const response = await request(); expect(response.status).toBe(500); expect(JSON.stringify(await response.json())).not.toContain("private provider payload");
});
