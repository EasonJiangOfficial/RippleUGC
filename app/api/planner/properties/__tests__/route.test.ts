import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { defaultPlannerConfig } from "@/lib/planner/properties";
const mocks = vi.hoisted(() => ({
  identity: vi.fn(),
  tx: {
    plannerConfiguration: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    plannerRowValues: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    scheduledPost: { findFirst: vi.fn() },
  },
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: mocks.identity }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: typeof mocks.tx) => unknown) => fn(mocks.tx) } }));
import { GET, PATCH } from "../route";
const propertyId = "10000000-0000-4000-8000-000000000001";
const config = () => ({ ...defaultPlannerConfig(), properties: [{ id: propertyId, name: "Notes", type: "text" as const, options: [] }] });
const request = (body: unknown) => new NextRequest("http://localhost/api/planner/properties", { method: "PATCH", body: JSON.stringify(body) });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity.mockResolvedValue({ actingUserId: "owner", impersonating: false, error: null });
  mocks.tx.plannerConfiguration.findUnique.mockResolvedValue(null);
  mocks.tx.plannerConfiguration.findUniqueOrThrow.mockResolvedValue({ revision: 1, config: config() });
  mocks.tx.plannerConfiguration.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.plannerRowValues.findMany.mockResolvedValue([]);
  mocks.tx.plannerRowValues.findUnique.mockResolvedValue(null);
  mocks.tx.scheduledPost.findFirst.mockResolvedValue({ id: "post" });
});
describe("planner properties API", () => {
  it("refuses unauthenticated reads and writes", async () => {
    mocks.identity.mockResolvedValue({ error: NextResponse.json({}, { status: 401 }) });
    expect((await GET(new NextRequest("http://localhost/api/planner/properties"))).status).toBe(401);
    expect((await PATCH(request({}))).status).toBe(401);
    expect(mocks.tx.plannerConfiguration.findUnique).not.toHaveBeenCalled();
  });
  it("does not leak personal definitions into brand view-as", async () => {
    mocks.identity.mockResolvedValue({ actingUserId: "other", impersonating: true, error: null });
    expect((await GET(new NextRequest("http://localhost/api/planner/properties"))).status).toBe(403);
    expect((await PATCH(request({}))).status).toBe(403);
  });
  it("GET never creates data and scopes values to current owner and current post ownership", async () => {
    const result = await GET(new NextRequest("http://localhost/api/planner/properties?postId=post"));
    expect(result.status).toBe(200);
    expect(mocks.tx.plannerConfiguration.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.plannerRowValues.findMany.mock.calls[0][0].where).toEqual({ userId: "owner", postId: { in: ["post"] }, post: { userId: "owner" } });
    expect(result.headers.get("cache-control")).toContain("no-store");
  });
  it("rejects unknown fields and malformed input", async () => {
    expect((await PATCH(request({ action: "configure", revision: 0, config: config(), userId: "other" }))).status).toBe(400);
    expect(mocks.tx.plannerConfiguration.updateMany).not.toHaveBeenCalled();
  });
  it("rejects stale revisions before any value write", async () => {
    mocks.tx.plannerConfiguration.updateMany.mockResolvedValue({ count: 0 });
    expect((await PATCH(request({ action: "value", revision: 0, propertyId, postId: "post", value: "new" }))).status).toBe(409);
    expect(mocks.tx.plannerRowValues.upsert).not.toHaveBeenCalled();
  });
  it("denies foreign row writes", async () => {
    mocks.tx.scheduledPost.findFirst.mockResolvedValue(null);
    expect((await PATCH(request({ action: "value", revision: 0, propertyId, postId: "foreign", value: "new" }))).status).toBe(400);
    expect(mocks.tx.scheduledPost.findFirst.mock.calls[0][0].where).toEqual({ id: "foreign", userId: "owner" });
    expect(mocks.tx.plannerRowValues.upsert).not.toHaveBeenCalled();
  });
  it("writes only validated metadata, never a ScheduledPost mutation", async () => {
    expect((await PATCH(request({ action: "value", revision: 0, propertyId, postId: "post", value: "new" }))).status).toBe(200);
    expect(mocks.tx.plannerRowValues.upsert.mock.calls[0][0].create).toEqual({ postId: "post", userId: "owner", values: { [propertyId]: "new" } });
  });
  it("prunes values when deleting a custom property", async () => {
    mocks.tx.plannerRowValues.findMany.mockResolvedValue([{ postId: "post", values: { [propertyId]: "old" } }]);
    expect((await PATCH(request({ action: "configure", revision: 0, config: defaultPlannerConfig() }))).status).toBe(200);
    expect(mocks.tx.plannerRowValues.update).toHaveBeenCalledWith({ where: { postId: "post" }, data: { values: {} } });
  });
  it("rejects implicit type conversion", async () => {
    const next = config(); next.properties[0].type = "number" as "text";
    expect((await PATCH(request({ action: "configure", revision: 0, config: next }))).status).toBe(400);
  });
});
