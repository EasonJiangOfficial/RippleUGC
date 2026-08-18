/**
 * SHARED member-ops route handlers (lib/org/member-ops-http.ts) — the single
 * module behind BOTH leader lenses' per-member info + to-do routes.
 *
 * Two jobs here:
 *  1. PARITY. Every case runs under BOTH `orgKind`s. The module is what stops
 *     the brand and community routes drifting apart again (they were
 *     near-verbatim forks); if a behaviour is ever made lens-specific, one of
 *     the two parameterised runs goes red.
 *  2. SCOPE ISOLATION. `orgId` is supplied by the CALLING route from its own
 *     session guard, and every read/write must be filtered by it. The
 *     "cross-org" block below backs the prisma mocks with a fake store that
 *     only ever matches org A's rows, so a handler that dropped the `brandId`
 *     filter would start returning/writing org B's data and fail here.
 *
 * Auth is deliberately NOT tested here — it lives in the route files (see
 * app/api/__tests__/member-ops-lens-parity.test.ts). This module authorizes
 * nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockMembershipFindUnique = vi.fn();
const mockMembershipUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
const mockTodoFindFirst = vi.fn();
const mockTodoCreate = vi.fn();
const mockTodoUpdate = vi.fn();
const mockTodoDeleteMany = vi.fn();
const mockResolveUrl = vi.fn();
const mockGetTodos = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: {
      findUnique: (a: unknown) => mockMembershipFindUnique(a),
      update: (a: unknown) => mockMembershipUpdate(a),
    },
    user: { findUnique: (a: unknown) => mockUserFindUnique(a) },
    creatorTodo: {
      findFirst: (a: unknown) => mockTodoFindFirst(a),
      create: (a: unknown) => mockTodoCreate(a),
      update: (a: unknown) => mockTodoUpdate(a),
      deleteMany: (a: unknown) => mockTodoDeleteMany(a),
    },
  },
}));
vi.mock("@/lib/community/creator-info", () => ({
  resolveMemberPortfolioUrl: (a: unknown) => mockResolveUrl(a),
}));
vi.mock("@/lib/community/creator-todos", () => ({
  getCreatorTodosForLeader: (...a: unknown[]) => mockGetTodos(...a),
}));

import {
  requireOrgMember,
  handleGetMemberInfo,
  handlePatchMemberInfo,
  handleListMemberTodos,
  handleCreateMemberTodo,
  handleUpdateMemberTodo,
  handleDeleteMemberTodo,
  type MemberOpsOrgKind,
} from "@/lib/org/member-ops-http";

const jsonReq = (body: unknown, method = "PATCH") =>
  new NextRequest("https://app/x", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const ORGS: { orgKind: MemberOpsOrgKind; orgId: string; noun: string }[] = [
  { orgKind: "brand", orgId: "brand-1", noun: "brand" },
  { orgKind: "community", orgId: "comm-1", noun: "community" },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockMembershipFindUnique.mockResolvedValue({
    id: "m1",
    phone: "555",
    meetingDayOfWeek: 3,
    meetingTime: "14:00",
    portfolioUrl: null,
    // The row carries this column (the digest surface writes it) — the info
    // handlers must never read or write it.
    discordDigestEnabled: true,
  });
  mockUserFindUnique.mockResolvedValue({ email: "member@x.com" });
  mockResolveUrl.mockResolvedValue("https://jane.rippleugc.com");
  mockMembershipUpdate.mockResolvedValue({});
  mockGetTodos.mockResolvedValue([]);
  mockTodoFindFirst.mockResolvedValue(null);
  mockTodoCreate.mockResolvedValue({ id: "todo-new" });
  mockTodoUpdate.mockResolvedValue({});
  mockTodoDeleteMany.mockResolvedValue({ count: 1 });
});

describe.each(ORGS)("member-ops handlers [$orgKind]", ({ orgKind, orgId, noun }) => {
  const scope = { orgKind, orgId, memberId: "u1" } as const;
  const todoScope = { ...scope, todoId: "t1" };

  describe("membership gate", () => {
    it("404s a non-member with this lens's own noun (no existence leak)", async () => {
      mockMembershipFindUnique.mockResolvedValue(null);
      const res = await requireOrgMember(scope);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(404);
      expect(await res!.json()).toEqual({ error: `Not a member of this ${noun}` });
    });

    it("looks the membership up by (this org, this member) — never by member alone", async () => {
      await requireOrgMember(scope);
      expect(mockMembershipFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { brandId_creatorId: { brandId: orgId, creatorId: "u1" } },
        }),
      );
    });

    it("gates the info GET/PATCH and the to-do list/create (non-member: no read, no write)", async () => {
      mockMembershipFindUnique.mockResolvedValue(null);
      expect((await handleGetMemberInfo(scope)).status).toBe(404);
      expect((await handlePatchMemberInfo(jsonReq({ phone: "1" }), scope)).status).toBe(404);
      expect((await handleListMemberTodos(scope)).status).toBe(404);
      expect(
        (await handleCreateMemberTodo(jsonReq({ title: "x", dueDate: "2026-01-01" }, "POST"), scope))
          .status,
      ).toBe(404);
      expect(mockMembershipUpdate).not.toHaveBeenCalled();
      expect(mockGetTodos).not.toHaveBeenCalled();
      expect(mockTodoCreate).not.toHaveBeenCalled();
    });
  });

  describe("GET info", () => {
    it("returns stored info + email + the auto-resolved suggested portfolio url", async () => {
      const res = await handleGetMemberInfo(scope);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        info: {
          phone: "555",
          meetingDayOfWeek: 3,
          meetingTime: "14:00",
          portfolioUrl: null,
          // An existing membership row that predates the column reads null,
          // and null is what the GET must carry (not undefined, not absent).
          personalBrand: null,
        },
        email: "member@x.com",
        suggestedPortfolioUrl: "https://jane.rippleugc.com",
      });
      expect(mockResolveUrl).toHaveBeenCalledWith({ id: "u1", email: "member@x.com" });
    });

    it("never leaks the digest fields (they live on the dedicated /digest route)", async () => {
      const body = (await (await handleGetMemberInfo(scope)).json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("discord");
      expect(body.info).not.toHaveProperty("discordDigestEnabled");
    });
  });

  describe("PATCH info", () => {
    it("writes the full payload to THIS org's membership row", async () => {
      const res = await handlePatchMemberInfo(
        jsonReq({
          phone: "999",
          meetingDayOfWeek: 2,
          meetingTime: "09:30",
          portfolioUrl: "https://x.com",
        }),
        scope,
      );
      expect(res.status).toBe(200);
      expect(mockMembershipUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { brandId_creatorId: { brandId: orgId, creatorId: "u1" } },
          data: {
            phone: "999",
            meetingDayOfWeek: 2,
            meetingTime: "09:30",
            portfolioUrl: "https://x.com",
          },
        }),
      );
    });

    it("only updates fields present in the body (true partial PATCH)", async () => {
      await handlePatchMemberInfo(jsonReq({ phone: "111" }), scope);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ phone: "111" });
    });

    it("maps an empty string to null (clearing a field)", async () => {
      await handlePatchMemberInfo(jsonReq({ phone: "", portfolioUrl: "" }), scope);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
        phone: null,
        portfolioUrl: null,
      });
    });

    it("accepts null day-of-week without coercing it to 0", async () => {
      await handlePatchMemberInfo(jsonReq({ meetingDayOfWeek: null }), scope);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ meetingDayOfWeek: null });
    });

    it("400s an invalid meeting time / day-of-week and writes nothing", async () => {
      expect((await handlePatchMemberInfo(jsonReq({ meetingTime: "25:99" }), scope)).status).toBe(400);
      expect((await handlePatchMemberInfo(jsonReq({ meetingDayOfWeek: 7 }), scope)).status).toBe(400);
      expect(mockMembershipUpdate).not.toHaveBeenCalled();
    });

    it.each([
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com/file",
      "example.com",
      `https://example.com/${"a".repeat(600)}`,
    ])("400s and does NOT write the non-http(s)/oversized url %s", async (portfolioUrl) => {
      expect((await handlePatchMemberInfo(jsonReq({ portfolioUrl }), scope)).status).toBe(400);
      expect(mockMembershipUpdate).not.toHaveBeenCalled();
    });

    it("accepts and writes a valid https url verbatim", async () => {
      const res = await handlePatchMemberInfo(
        jsonReq({ portfolioUrl: "https://valid.example/x" }),
        scope,
      );
      expect(res.status).toBe(200);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
        portfolioUrl: "https://valid.example/x",
      });
    });

    // The digest toggle moved to the Alerts per-creator list and has its own
    // endpoint; this route must not be a second write path for that column.
    it("IGNORES discordDigestEnabled entirely (never written)", async () => {
      const res = await handlePatchMemberInfo(
        jsonReq({ phone: "222", discordDigestEnabled: true }),
        scope,
      );
      expect(res.status).toBe(200);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ phone: "222" });
      expect(mockMembershipUpdate.mock.calls[0][0].data).not.toHaveProperty(
        "discordDigestEnabled",
      );
    });

    it("a body of ONLY discordDigestEnabled writes no columns at all", async () => {
      await handlePatchMemberInfo(jsonReq({ discordDigestEnabled: false }), scope);
      expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({});
    });
  });

  describe("to-dos", () => {
    it("lists through the leader helper scoped to THIS org", async () => {
      mockGetTodos.mockResolvedValue([{ id: "t1" }]);
      const res = await handleListMemberTodos(scope);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ todos: [{ id: "t1" }] });
      expect(mockGetTodos).toHaveBeenCalledWith(orgId, "u1");
    });

    it("creates with brandId = THIS org, appended after the member's last to-do", async () => {
      mockTodoFindFirst.mockResolvedValue({ sortOrder: 4 });
      const res = await handleCreateMemberTodo(
        jsonReq({ title: "  Post 3 reels  ", dueDate: "2026-03-05" }, "POST"),
        scope,
      );
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ id: "todo-new" });
      expect(mockTodoFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { brandId: orgId, creatorId: "u1" } }),
      );
      expect(mockTodoCreate.mock.calls[0][0].data).toMatchObject({
        brandId: orgId,
        creatorId: "u1",
        title: "Post 3 reels",
        sortOrder: 5,
      });
    });

    it("400s a missing/blank/null dueDate rather than storing a 1970 deadline", async () => {
      for (const body of [
        { title: "x" },
        { title: "x", dueDate: "" },
        { title: "x", dueDate: null },
      ]) {
        expect((await handleCreateMemberTodo(jsonReq(body, "POST"), scope)).status).toBe(400);
      }
      expect(mockTodoCreate).not.toHaveBeenCalled();
    });

    it("400s a start date after the due date", async () => {
      const res = await handleCreateMemberTodo(
        jsonReq({ title: "x", startDate: "2026-03-09", dueDate: "2026-03-05" }, "POST"),
        scope,
      );
      expect(res.status).toBe(400);
      expect(mockTodoCreate).not.toHaveBeenCalled();
    });

    it("PATCH loads the row scoped to THIS org and clears the reminder stamps on a moved deadline", async () => {
      mockTodoFindFirst.mockResolvedValue({
        startDate: null,
        dueDate: new Date("2026-03-05T00:00:00.000Z"),
      });
      const res = await handleUpdateMemberTodo(
        jsonReq({ dueDate: "2026-03-09" }),
        todoScope,
      );
      expect(res.status).toBe(200);
      expect(mockTodoFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "t1", brandId: orgId, creatorId: "u1" },
        }),
      );
      expect(mockTodoUpdate.mock.calls[0][0].data).toMatchObject({
        dueReminderSentAt: null,
        overdueSentAt: null,
      });
    });

    it("PATCH { completed: true } marks the to-do done (leader check-off)", async () => {
      mockTodoFindFirst.mockResolvedValue({
        startDate: null,
        dueDate: new Date("2026-03-05T00:00:00.000Z"),
      });
      const res = await handleUpdateMemberTodo(jsonReq({ completed: true }), todoScope);
      expect(res.status).toBe(200);
      expect(mockTodoUpdate.mock.calls[0][0].data).toMatchObject({
        completedAt: expect.any(Date),
      });
    });

    it("PATCH { completed: false } clears completion (toggle off)", async () => {
      mockTodoFindFirst.mockResolvedValue({
        startDate: null,
        dueDate: new Date("2026-03-05T00:00:00.000Z"),
      });
      const res = await handleUpdateMemberTodo(jsonReq({ completed: false }), todoScope);
      expect(res.status).toBe(200);
      expect(mockTodoUpdate.mock.calls[0][0].data).toMatchObject({
        completedAt: null,
      });
    });

    it("PATCH 404s (and writes nothing) when the row is not this org's", async () => {
      mockTodoFindFirst.mockResolvedValue(null);
      const res = await handleUpdateMemberTodo(jsonReq({ title: "x" }), todoScope);
      expect(res.status).toBe(404);
      expect(mockTodoUpdate).not.toHaveBeenCalled();
    });

    it("PATCH 400s an empty body", async () => {
      const res = await handleUpdateMemberTodo(jsonReq({}), todoScope);
      expect(res.status).toBe(400);
      expect(mockTodoFindFirst).not.toHaveBeenCalled();
    });

    it("DELETE is scoped to THIS org and 404s when nothing matched", async () => {
      expect((await handleDeleteMemberTodo(todoScope)).status).toBe(200);
      expect(mockTodoDeleteMany).toHaveBeenCalledWith({
        where: { id: "t1", brandId: orgId, creatorId: "u1" },
      });
      mockTodoDeleteMany.mockResolvedValue({ count: 0 });
      expect((await handleDeleteMemberTodo(todoScope)).status).toBe(404);
    });
  });

  /**
   * ORG-WIDE To-Dos + Weekly Goals MASTER toggle (owner, 2026-08-09: "you
   * should be able to disable it for everyone in settings"). Parameterised over
   * BOTH lenses like everything else here — the whole point of this module is
   * that the brand and community sides cannot drift, and the owner named both.
   *
   * The flag is read through `prisma.user.findUnique`, the same mock the info
   * handlers use for the member's email, so the default fixture (no such field)
   * exercises the FAIL-OPEN path and every case above is unchanged.
   */
  describe("org-wide to-dos/weekly-goals master toggle", () => {
    const disable = () =>
      mockUserFindUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: false });

    it("OFF: all four to-do handlers 404 with the shared token, and nothing is written", async () => {
      disable();
      for (const res of [
        await handleListMemberTodos(scope),
        await handleCreateMemberTodo(
          jsonReq({ title: "x", dueDate: "2026-01-01" }, "POST"),
          scope,
        ),
        await handleUpdateMemberTodo(jsonReq({ title: "x" }), todoScope),
        await handleDeleteMemberTodo(todoScope),
      ]) {
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          error: "todos_and_weekly_goals_disabled",
        });
      }
      expect(mockGetTodos).not.toHaveBeenCalled();
      expect(mockTodoCreate).not.toHaveBeenCalled();
      expect(mockTodoUpdate).not.toHaveBeenCalled();
      expect(mockTodoDeleteMany).not.toHaveBeenCalled();
    });

    it("OFF: the INFO handlers are untouched (the gate is scoped to to-dos)", async () => {
      disable();
      expect((await handleGetMemberInfo(scope)).status).toBe(200);
      expect((await handlePatchMemberInfo(jsonReq({ phone: "1" }), scope)).status).toBe(200);
    });

    it("ON (explicitly true): the to-do handlers work exactly as before", async () => {
      mockUserFindUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true });
      expect((await handleListMemberTodos(scope)).status).toBe(200);
      expect(mockGetTodos).toHaveBeenCalledWith(orgId, "u1");
    });

    it("reads the flag for THIS org, never for the member", async () => {
      disable();
      await handleListMemberTodos(scope);
      expect(mockUserFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: orgId } }),
      );
    });

    it("a non-member is refused BEFORE the flag is ever read (no flag-state leak)", async () => {
      mockMembershipFindUnique.mockResolvedValue(null);
      disable();
      const res = await handleListMemberTodos(scope);
      expect(res.status).toBe(404);
      // The membership noun, NOT the feature-flag token.
      expect(await res.json()).toEqual({ error: `Not a member of this ${noun}` });
    });
  });
});

/**
 * CROSS-ORG ISOLATION — the property the two lenses must never lose while
 * sharing this module. The prisma mocks are backed by a store that ONLY
 * contains org-A rows and matches on the `brandId` the handler passes, so a
 * handler that dropped its org filter would read/write org A's data for an
 * org-B caller and fail every assertion below.
 */
describe("cross-org isolation (org B must never see org A's rows)", () => {
  const ORG_A = "org-a";
  const ORG_B = "org-b";
  const MEMBER = "shared-member";

  beforeEach(() => {
    mockMembershipFindUnique.mockImplementation((args: {
      where: { brandId_creatorId: { brandId: string; creatorId: string } };
    }) =>
      Promise.resolve(
        args.where.brandId_creatorId.brandId === ORG_A
          ? { id: "membership-a", phone: "A-PHONE", meetingDayOfWeek: null, meetingTime: null, portfolioUrl: null }
          : null,
      ),
    );
    mockTodoFindFirst.mockImplementation((args: { where: { brandId: string } }) =>
      Promise.resolve(
        args.where.brandId === ORG_A
          ? { sortOrder: 0, startDate: null, dueDate: new Date("2026-03-05T00:00:00.000Z") }
          : null,
      ),
    );
    mockTodoDeleteMany.mockImplementation((args: { where: { brandId: string } }) =>
      Promise.resolve({ count: args.where.brandId === ORG_A ? 1 : 0 }),
    );
  });

  it("org A's leader reads org A's row; org B's leader 404s on the SAME member", async () => {
    const a = await handleGetMemberInfo({ orgKind: "brand", orgId: ORG_A, memberId: MEMBER });
    expect(a.status).toBe(200);
    expect((await a.json()).info.phone).toBe("A-PHONE");

    const b = await handleGetMemberInfo({ orgKind: "community", orgId: ORG_B, memberId: MEMBER });
    expect(b.status).toBe(404);
  });

  it("org B's leader cannot PATCH the shared member's info", async () => {
    const res = await handlePatchMemberInfo(jsonReq({ phone: "hacked" }), {
      orgKind: "community",
      orgId: ORG_B,
      memberId: MEMBER,
    });
    expect(res.status).toBe(404);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("org B's leader cannot edit or delete a to-do that lives in org A", async () => {
    const patched = await handleUpdateMemberTodo(jsonReq({ title: "hacked" }), {
      orgKind: "community",
      orgId: ORG_B,
      memberId: MEMBER,
      todoId: "todo-a",
    });
    expect(patched.status).toBe(404);
    expect(mockTodoUpdate).not.toHaveBeenCalled();

    const deleted = await handleDeleteMemberTodo({
      orgKind: "brand",
      orgId: ORG_B,
      memberId: MEMBER,
      todoId: "todo-a",
    });
    expect(deleted.status).toBe(404);
  });

  it("org A's own leader still succeeds on the same rows (the guard is not vacuous)", async () => {
    const patched = await handleUpdateMemberTodo(jsonReq({ title: "ok" }), {
      orgKind: "brand",
      orgId: ORG_A,
      memberId: MEMBER,
      todoId: "todo-a",
    });
    expect(patched.status).toBe(200);

    const deleted = await handleDeleteMemberTodo({
      orgKind: "community",
      orgId: ORG_A,
      memberId: MEMBER,
      todoId: "todo-a",
    });
    expect(deleted.status).toBe(200);
  });
});
