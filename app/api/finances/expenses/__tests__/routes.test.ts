/**
 * /api/finances/expenses — owner-only rows, validation, edit and delete.
 * The prisma mock below behaves like a tiny table so "another user cannot
 * read or write" is checked against real where-clauses, not call shapes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

type Row = {
  id: string;
  userId: string;
  amountCents: number;
  currency: string;
  spentOn: Date;
  category: string;
  note: string | null;
  campaignId: string | null;
  repeatsMonthly: boolean;
  endsOn: Date | null;
  createdAt: Date;
};

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  campaigns: [] as { id: string; userId: string }[],
  sessionUser: "alice" as string | null,
  impersonating: false,
  adminActAs: false,
  seq: 0,
}));

function match(r: Row, where: { id?: string; userId?: string }) {
  return (where.id === undefined || r.id === where.id) && (where.userId === undefined || r.userId === where.userId);
}
function pick(r: Row) {
  const { userId: _u, createdAt: _c, ...rest } = r;
  return rest;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    expense: {
      findMany: vi.fn(async ({ where }) => state.rows.filter((r) => match(r, where)).map(pick)),
      findFirst: vi.fn(async ({ where }) => {
        const r = state.rows.find((x) => match(x, where));
        return r ? pick(r) : null;
      }),
      count: vi.fn(async ({ where }) => state.rows.filter((r) => match(r, where)).length),
      create: vi.fn(async ({ data }) => {
        const r: Row = { id: `exp-${++state.seq}`, currency: "USD", createdAt: new Date(), note: null, campaignId: null, repeatsMonthly: false, endsOn: null, ...data };
        state.rows.push(r);
        return pick(r);
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        const hits = state.rows.filter((r) => match(r, where));
        hits.forEach((r) => Object.assign(r, data));
        return { count: hits.length };
      }),
      deleteMany: vi.fn(async ({ where }) => {
        const before = state.rows.length;
        state.rows = state.rows.filter((r) => !match(r, where));
        return { count: before - state.rows.length };
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where }) =>
        state.campaigns.find((c) => c.id === where.id && c.userId === where.userId) ?? null,
      ),
    },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () =>
    state.sessionUser
      ? { userId: state.sessionUser, error: null }
      : { userId: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) },
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: async () =>
    state.sessionUser
      ? { actingUserId: state.sessionUser, impersonating: state.impersonating, error: null }
      : { actingUserId: null, impersonating: false, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) },
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () =>
    state.adminActAs ? NextResponse.json({ error: "Not while acting as a user" }, { status: 403 }) : null,
}));

import { GET, POST } from "@/app/api/finances/expenses/route";
import { PATCH, DELETE } from "@/app/api/finances/expenses/[id]/route";

function req(method: string, body?: unknown) {
  return new NextRequest("http://localhost/api/finances/expenses", {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const valid = { amountCents: 2500, spentOn: "2026-10-01", category: "EDITOR" };

async function addAs(user: string, body: Record<string, unknown> = valid) {
  state.sessionUser = user;
  const res = await POST(req("POST", body));
  return { res, json: await res.json() };
}

beforeEach(() => {
  state.rows = [];
  state.campaigns = [
    { id: "folk", userId: "alice" },
    { id: "bobs-deal", userId: "bob" },
  ];
  state.sessionUser = "alice";
  state.impersonating = false;
  state.adminActAs = false;
  state.seq = 0;
});

describe("auth", () => {
  it("401 on every verb without a session", async () => {
    state.sessionUser = null;
    expect((await GET()).status).toBe(401);
    expect((await POST(req("POST", valid))).status).toBe(401);
    expect((await PATCH(req("PATCH", { amountCents: 1 }), ctx("x"))).status).toBe(401);
    expect((await DELETE(req("DELETE"), ctx("x"))).status).toBe(401);
  });

  it("another user can't read, edit or delete my rows", async () => {
    const { json } = await addAs("alice");
    const id = json.expense.id;

    state.sessionUser = "bob";
    expect((await (await GET()).json()).expenses).toEqual([]);
    expect((await PATCH(req("PATCH", { amountCents: 1 }), ctx(id))).status).toBe(404);
    expect((await DELETE(req("DELETE"), ctx(id))).status).toBe(404);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].amountCents).toBe(2500);
  });

  it("a body can't pick the owner or link someone else's deal", async () => {
    expect((await addAs("alice", { ...valid, userId: "bob" })).res.status).toBe(400);
    expect((await addAs("alice", { ...valid, campaignId: "bobs-deal" })).res.status).toBe(400);
    const { json } = await addAs("alice", { ...valid, campaignId: "folk" });
    expect((await PATCH(req("PATCH", { campaignId: "bobs-deal" }), ctx(json.expense.id))).status).toBe(400);
    expect(state.rows.every((r) => r.userId === "alice")).toBe(true);
  });

  it("view-as reads nothing; admin act-as can't write", async () => {
    await addAs("alice");
    state.impersonating = true;
    expect(await (await GET()).json()).toEqual({ expenses: [], private: true });

    state.impersonating = false;
    state.adminActAs = true;
    const id = state.rows[0].id;
    expect((await POST(req("POST", valid))).status).toBe(403);
    expect((await PATCH(req("PATCH", { amountCents: 1 }), ctx(id))).status).toBe(403);
    expect((await DELETE(req("DELETE"), ctx(id))).status).toBe(403);
    expect(state.rows).toHaveLength(1);
  });
});

describe("validation", () => {
  it.each([
    [{ ...valid, amountCents: 0 }],
    [{ ...valid, amountCents: 12.5 }],
    [{ ...valid, spentOn: "2026-02-30" }],
    [{ ...valid, category: "CANDY" }],
    [{ ...valid, endsOn: "2026-12-01" }], // end date on a one-off
    [{ ...valid, repeatsMonthly: true, endsOn: "2026-09-01" }], // ends before it starts
  ])("rejects %j", async (body) => {
    expect((await addAs("alice", body)).res.status).toBe(400);
    expect(state.rows).toHaveLength(0);
  });

  it("stores a calendar day and returns it unchanged", async () => {
    const { res, json } = await addAs("alice", { ...valid, note: "  Editor for Folk  ", repeatsMonthly: true, endsOn: "2026-12-31" });
    expect(res.status).toBe(201);
    expect(json.expense).toMatchObject({ spentOn: "2026-10-01", endsOn: "2026-12-31", note: "Editor for Folk", repeatsMonthly: true });
    expect(state.rows[0].spentOn.toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });
});

describe("edit and delete", () => {
  it("edits only the fields sent", async () => {
    const { json } = await addAs("alice", { ...valid, note: "keep me" });
    const res = await PATCH(req("PATCH", { amountCents: 9900, category: "ADS" }), ctx(json.expense.id));
    expect(res.status).toBe(200);
    expect((await res.json()).expense).toMatchObject({ amountCents: 9900, category: "ADS", note: "keep me", spentOn: "2026-10-01" });
  });

  it("turning repeat off clears its end date", async () => {
    const { json } = await addAs("alice", { ...valid, repeatsMonthly: true, endsOn: "2026-12-31" });
    const res = await PATCH(req("PATCH", { repeatsMonthly: false }), ctx(json.expense.id));
    expect((await res.json()).expense).toMatchObject({ repeatsMonthly: false, endsOn: null });
  });

  it("checks the end date against a moved start date", async () => {
    const { json } = await addAs("alice", { ...valid, repeatsMonthly: true, endsOn: "2026-10-31" });
    expect((await PATCH(req("PATCH", { spentOn: "2026-11-15" }), ctx(json.expense.id))).status).toBe(400);
  });

  it("unlinks a deal with null, and deletes once", async () => {
    const { json } = await addAs("alice", { ...valid, campaignId: "folk" });
    const id = json.expense.id;
    expect((await (await PATCH(req("PATCH", { campaignId: null }), ctx(id))).json()).expense.campaignId).toBeNull();
    expect((await DELETE(req("DELETE"), ctx(id))).status).toBe(200);
    expect((await DELETE(req("DELETE"), ctx(id))).status).toBe(404);
    expect(state.rows).toHaveLength(0);
  });

  it("404s an unknown id", async () => {
    expect((await PATCH(req("PATCH", { amountCents: 5 }), ctx("nope"))).status).toBe(404);
  });
});
