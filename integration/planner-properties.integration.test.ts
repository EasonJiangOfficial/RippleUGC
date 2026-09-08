import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn(async () => ({ actingUserId: "planner-properties-test-owner", impersonating: false, error: null })) }));
import { prisma as db } from "@/lib/prisma";
import { GET, PATCH } from "@/app/api/planner/properties/route";
import { defaultPlannerConfig } from "@/lib/planner/properties";
const owner = "planner-properties-test-owner", other = "planner-properties-test-other";
const propertyId = "10000000-0000-4000-8000-000000000001";
const config = () => ({ ...defaultPlannerConfig(), properties: [{ id: propertyId, name: "Notes", type: "text" as const, options: [] }] });
const patch = (body: unknown) => PATCH(new NextRequest("http://localhost/api/planner/properties", { method: "PATCH", body: JSON.stringify(body) }));
async function clear() { await db.user.deleteMany({ where: { id: { in: [owner, other] } } }); }
beforeEach(async () => {
  await clear();
  await db.user.createMany({ data: [{ id: owner, email: "planner-owner@example.invalid" }, { id: other, email: "planner-other@example.invalid" }] });
  await db.scheduledPost.createMany({ data: [{ id: "planner-properties-owned", userId: owner, description: "Untouched caption", scheduledAt: new Date("2026-10-01T12:00:00Z") }, { id: "planner-properties-foreign", userId: other, description: "Private", scheduledAt: new Date("2026-10-01T12:00:00Z") }] });
});
afterAll(async () => { await clear(); await db.$disconnect(); });
describe("planner properties real PostgreSQL", () => {
  it("persists a definition and value, then returns both on reload", async () => {
    expect((await patch({ action: "configure", revision: 0, config: config() })).status).toBe(200);
    expect((await patch({ action: "value", revision: 1, propertyId, postId: "planner-properties-owned", value: "Saved" })).status).toBe(200);
    const result = await GET(new NextRequest("http://localhost/api/planner/properties?postId=planner-properties-owned"));
    const data = await result.json(); expect(data.revision).toBe(2); expect(data.values["planner-properties-owned"][propertyId]).toBe("Saved");
  });
  it("allows exactly one simultaneous first configuration write", async () => {
    const results = await Promise.all([patch({ action: "configure", revision: 0, config: config() }), patch({ action: "configure", revision: 0, config: defaultPlannerConfig() })]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await db.plannerConfiguration.findUniqueOrThrow({ where: { userId: owner } })).revision).toBe(1);
  });
  it("rolls back the revision and value on invalid or foreign writes", async () => {
    await patch({ action: "configure", revision: 0, config: config() });
    expect((await patch({ action: "value", revision: 1, propertyId, postId: "planner-properties-foreign", value: "No" })).status).toBe(400);
    expect((await patch({ action: "value", revision: 1, propertyId, postId: "planner-properties-owned", value: 42 })).status).toBe(400);
    expect((await db.plannerConfiguration.findUniqueOrThrow({ where: { userId: owner } })).revision).toBe(1);
    expect(await db.plannerRowValues.count()).toBe(0);
  });
  it("property deletion clears metadata but leaves the post and schedule untouched", async () => {
    await patch({ action: "configure", revision: 0, config: config() });
    await patch({ action: "value", revision: 1, propertyId, postId: "planner-properties-owned", value: "Saved" });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: "planner-properties-owned" } });
    expect((await patch({ action: "configure", revision: 2, config: defaultPlannerConfig() })).status).toBe(200);
    expect((await db.plannerRowValues.findUniqueOrThrow({ where: { postId: before.id } })).values).toEqual({});
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: before.id } })).toEqual(before);
    expect((await patch({ action: "value", revision: 2, propertyId, postId: before.id, value: "Stale" })).status).toBe(409);
  });
  it("new tables are RLS protected", async () => {
    const rows = await db.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname IN ('PlannerConfiguration', 'PlannerRowValues')`;
    expect(rows).toHaveLength(2); expect(rows.every(r => r.relrowsecurity)).toBe(true);
  });
});
