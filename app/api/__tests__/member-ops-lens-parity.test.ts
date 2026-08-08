/**
 * LENS PARITY + AUTH SENTINEL for the leader member-ops routes.
 *
 * The six route files under `/api/{brand,community}/creators/[id]/{info,todos}`
 * are deliberately THIN: each owns ONLY its own session guard and then
 * delegates to the SHARED handlers in lib/org/member-ops-http.ts (behaviour is
 * pinned in lib/org/__tests__/member-ops-http.test.ts). They used to be
 * near-verbatim forks, which is exactly the drift this branch exists to remove.
 *
 * This suite pins the two things the routes themselves still own:
 *  1. The AUTH DOES NOT MERGE. Each route calls its OWN guard
 *     (`requireBrandSession` vs `requireCommunityLeader`) and returns that
 *     guard's error verbatim, without touching the shared handler at all. A
 *     route that ever swapped in the other lens's guard — or dropped it —
 *     fails here.
 *  2. The org id is SERVER-RESOLVED. Every delegation passes the id that came
 *     back from the guard, plus its own `orgKind`; nothing from the request
 *     (params or body) can influence it, so a brand leader can never address a
 *     community's rows and vice versa.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrand = vi.fn();
const mockRequireCommunity = vi.fn();

const handlers = {
  handleGetMemberInfo: vi.fn(),
  handlePatchMemberInfo: vi.fn(),
  handleListMemberTodos: vi.fn(),
  handleCreateMemberTodo: vi.fn(),
  handleUpdateMemberTodo: vi.fn(),
  handleDeleteMemberTodo: vi.fn(),
};

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrand(),
}));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunity(),
}));
vi.mock("@/lib/org/member-ops-http", () => ({
  handleGetMemberInfo: (...a: unknown[]) => handlers.handleGetMemberInfo(...a),
  handlePatchMemberInfo: (...a: unknown[]) => handlers.handlePatchMemberInfo(...a),
  handleListMemberTodos: (...a: unknown[]) => handlers.handleListMemberTodos(...a),
  handleCreateMemberTodo: (...a: unknown[]) => handlers.handleCreateMemberTodo(...a),
  handleUpdateMemberTodo: (...a: unknown[]) => handlers.handleUpdateMemberTodo(...a),
  handleDeleteMemberTodo: (...a: unknown[]) => handlers.handleDeleteMemberTodo(...a),
}));

import * as brandInfo from "@/app/api/brand/creators/[id]/info/route";
import * as communityInfo from "@/app/api/community/creators/[id]/info/route";
import * as brandTodos from "@/app/api/brand/creators/[id]/todos/route";
import * as communityTodos from "@/app/api/community/creators/[id]/todos/route";
import * as brandTodo from "@/app/api/brand/creators/[id]/todos/[todoId]/route";
import * as communityTodo from "@/app/api/community/creators/[id]/todos/[todoId]/route";

const BRAND_ID = "brand-1";
const COMMUNITY_ID = "comm-1";
const MEMBER = "member-1";

const params = () => ({ params: Promise.resolve({ id: MEMBER }) });
const todoParams = () => ({ params: Promise.resolve({ id: MEMBER, todoId: "t-1" }) });
const req = (method: string, body?: unknown) =>
  new NextRequest("https://app/x", {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

interface Lens {
  name: "brand" | "community";
  orgId: string;
  /** The guard this lens's routes MUST use. */
  own: () => ReturnType<typeof vi.fn>;
  /** The OTHER lens's guard — must stay untouched. */
  other: () => ReturnType<typeof vi.fn>;
  info: typeof brandInfo;
  todos: typeof brandTodos;
  todo: typeof brandTodo;
}

const LENSES: Lens[] = [
  {
    name: "brand",
    orgId: BRAND_ID,
    own: () => mockRequireBrand,
    other: () => mockRequireCommunity,
    info: brandInfo,
    todos: brandTodos,
    todo: brandTodo,
  },
  {
    name: "community",
    orgId: COMMUNITY_ID,
    own: () => mockRequireCommunity,
    other: () => mockRequireBrand,
    info: communityInfo,
    todos: communityTodos,
    todo: communityTodo,
  },
];

const ok = () => NextResponse.json({ ok: true });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrand.mockResolvedValue({ brandId: BRAND_ID, userId: "u-b", error: null });
  mockRequireCommunity.mockResolvedValue({ communityId: COMMUNITY_ID, error: null });
  for (const h of Object.values(handlers)) h.mockResolvedValue(ok());
});

describe.each(LENSES)("$name member-ops routes", (lens) => {
  const scope = { orgKind: lens.name, orgId: lens.orgId, memberId: MEMBER };
  const todoScope = { ...scope, todoId: "t-1" };

  it("info GET/PATCH delegate with THIS lens's server-resolved org id", async () => {
    await lens.info.GET(req("GET"), params());
    expect(handlers.handleGetMemberInfo).toHaveBeenCalledWith(scope);

    await lens.info.PATCH(req("PATCH", { phone: "1" }), params());
    expect(handlers.handlePatchMemberInfo).toHaveBeenCalledWith(
      expect.anything(),
      scope,
    );
  });

  it("to-do list/create delegate with THIS lens's server-resolved org id", async () => {
    await lens.todos.GET(req("GET"), params());
    expect(handlers.handleListMemberTodos).toHaveBeenCalledWith(scope);

    await lens.todos.POST(req("POST", { title: "x", dueDate: "2026-01-01" }), params());
    expect(handlers.handleCreateMemberTodo).toHaveBeenCalledWith(
      expect.anything(),
      scope,
    );
  });

  it("to-do edit/delete delegate with THIS lens's server-resolved org id", async () => {
    await lens.todo.PATCH(req("PATCH", { title: "x" }), todoParams());
    expect(handlers.handleUpdateMemberTodo).toHaveBeenCalledWith(
      expect.anything(),
      todoScope,
    );

    await lens.todo.DELETE(req("DELETE"), todoParams());
    expect(handlers.handleDeleteMemberTodo).toHaveBeenCalledWith(todoScope);
  });

  it("uses ONLY its own guard — the other lens's guard is never consulted", async () => {
    await lens.info.GET(req("GET"), params());
    await lens.todos.GET(req("GET"), params());
    await lens.todo.DELETE(req("DELETE"), todoParams());
    expect(lens.own()).toHaveBeenCalled();
    expect(lens.other()).not.toHaveBeenCalled();
  });

  it("returns the guard's error verbatim and never reaches the shared handler", async () => {
    lens.own().mockResolvedValue({
      error: NextResponse.json({ error: "denied" }, { status: 403 }),
    });

    expect((await lens.info.GET(req("GET"), params())).status).toBe(403);
    expect((await lens.info.PATCH(req("PATCH", { phone: "1" }), params())).status).toBe(403);
    expect((await lens.todos.GET(req("GET"), params())).status).toBe(403);
    expect(
      (await lens.todos.POST(req("POST", { title: "x", dueDate: "2026-01-01" }), params()))
        .status,
    ).toBe(403);
    expect((await lens.todo.PATCH(req("PATCH", { title: "x" }), todoParams())).status).toBe(403);
    expect((await lens.todo.DELETE(req("DELETE"), todoParams())).status).toBe(403);

    for (const h of Object.values(handlers)) expect(h).not.toHaveBeenCalled();
  });
});

describe("the two lenses stay isolated", () => {
  it("the brand routes never pass the community's org id (and vice versa)", async () => {
    await brandInfo.GET(req("GET"), params());
    await communityInfo.GET(req("GET"), params());

    const scopes = handlers.handleGetMemberInfo.mock.calls.map((c) => c[0]);
    expect(scopes).toEqual([
      { orgKind: "brand", orgId: BRAND_ID, memberId: MEMBER },
      { orgKind: "community", orgId: COMMUNITY_ID, memberId: MEMBER },
    ]);
    // Neither call carried the OTHER org's id.
    expect(scopes[0].orgId).not.toBe(COMMUNITY_ID);
    expect(scopes[1].orgId).not.toBe(BRAND_ID);
  });

  it("a request body cannot influence the org id the handler is given", async () => {
    await brandTodos.POST(
      req("POST", { title: "x", dueDate: "2026-01-01", brandId: "attacker-org", orgId: "attacker-org" }),
      params(),
    );
    expect(handlers.handleCreateMemberTodo.mock.calls[0][1]).toEqual({
      orgKind: "brand",
      orgId: BRAND_ID,
      memberId: MEMBER,
    });
  });
});
