/**
 * EVERY RETIRED BOOSTED / SWELLO ROUTE ANSWERS 410 (owner, 2026-10-21,
 * verbatim): "turn off boosted posting across the board for everyone, swello
 * is disconinuiign services" and "prevent peopel from using boosted or making
 * boosted campaigns".
 *
 * Each verb of each route is called with a realistic request and must answer
 * 410 { code: "BOOSTED_RETIRED", error: "Boosted posting has ended" } without
 * touching the database. These replace the deleted per-route suites, which
 * pinned the boost, picker, partner-call, Swello-mapping, slot and confirm
 * behaviour the owner retired.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A route that reached Prisma would throw here: the 410 must come first.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("retired route touched the database"); } }),
}));

type Handler = (...args: unknown[]) => Promise<Response>;
const ROUTES: Array<[string, () => Promise<Record<string, unknown>>, string[]]> = [
  ["app/api/campaigns/[id]/boost", () => import("@/app/api/campaigns/[id]/boost/route"), ["GET", "POST", "DELETE"]],
  ["app/api/campaigns/boost-quote", () => import("@/app/api/campaigns/boost-quote/route"), ["GET"]],
  ["app/api/campaigns/boosted-picker", () => import("@/app/api/campaigns/boosted-picker/route"), ["GET", "POST"]],
  ["app/api/posts/boosted-slot", () => import("@/app/api/posts/boosted-slot/route"), ["GET"]],
  ["app/api/posts/[id]/swello/confirm", () => import("@/app/api/posts/[id]/swello/confirm/route"), ["POST"]],
  ["app/api/admin/campaigns/boosted", () => import("@/app/api/admin/campaigns/boosted/route"), ["GET"]],
  ["app/api/admin/campaigns/[id]/swello-mapping", () => import("@/app/api/admin/campaigns/[id]/swello-mapping/route"), ["GET", "POST"]],
  ["app/api/admin/campaigns/[id]/connected-accounts (partner attach)", () => import("@/app/api/admin/campaigns/[id]/connected-accounts/route"), ["POST", "PATCH"]],
  ["app/api/admin/partner-calls", () => import("@/app/api/admin/partner-calls/route"), ["GET", "POST"]],
  ["app/api/admin/posts/[id]/snapchat-refund", () => import("@/app/api/admin/posts/[id]/snapchat-refund/route"), ["POST"]],
  ["app/api/creator/partner-call", () => import("@/app/api/creator/partner-call/route"), ["GET", "POST", "DELETE"]],
];

describe("retired boosted routes", () => {
  for (const [name, load, verbs] of ROUTES) {
    for (const verb of verbs) {
      it(`${name} ${verb} → 410 BOOSTED_RETIRED`, async () => {
        const mod = await load();
        const handler = mod[verb] as Handler;
        expect(typeof handler).toBe("function");
        const req = new NextRequest("http://localhost/api/x", {
          method: verb,
          ...(verb === "GET" ? {} : { body: JSON.stringify({ campaignId: "c1", accountId: "a1" }), headers: { "content-type": "application/json" } }),
        });
        const res = await handler(req, { params: Promise.resolve({ id: "c1" }) });
        expect(res.status).toBe(410);
        expect(await res.json()).toEqual({ code: "BOOSTED_RETIRED", error: "Boosted posting has ended" });
      });
    }
  }
});
