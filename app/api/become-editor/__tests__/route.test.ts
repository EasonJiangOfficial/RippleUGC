/**
 * POST /api/become-editor is the door a stranger walks through. What is pinned
 * here is what a curl can do that the form cannot: post junk, post unknown
 * keys, and re-post after a decision.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  applyToBecomeEditor: vi.fn(),
  profileFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    editorProfile: { findUnique: h.profileFindUnique },
    user: { findUnique: h.userFindUnique },
  },
}));
vi.mock("@/lib/editor/provisioning", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/editor/provisioning")
  >();
  return { ...actual, applyToBecomeEditor: h.applyToBecomeEditor };
});

import { GET, POST } from "@/app/api/become-editor/route";

/**
 * These handlers go through `routeHandler` (lib/api/json-boundary.ts), whose
 * route-facing type requires the `req` Next always passes — so a zero-argument
 * call is a type error, not a shortcut. None of the verbs exercised here reads
 * the request, so one shared throwaway is the whole fixture.
 */
const anyReq = () => new Request("https://test.local/");


const VALID = {
  // Required since 2026-08-27: the country seeds the editor UI language.
  country: "US",
  portfolioUrls: ["https://example.com/reel"],
  yearsEditing: "UNDER_1",
  software: ["CAPCUT"],
  weeklyVideoCapacity: 3,
  turnaround: "UNDER_24H",
};

function post(body: unknown) {
  return new Request("http://localhost/api/become-editor", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireSession.mockResolvedValue({ userId: "user-1", error: null });
  h.profileFindUnique.mockResolvedValue(null);
  h.userFindUnique.mockResolvedValue({ email: "editor@example.com" });
});

describe("auth", () => {
  it("passes the session guard's own error straight through", async () => {
    const { NextResponse } = await import("next/server");
    h.requireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    expect((await POST(post(VALID))).status).toBe(401);
    expect((await GET(anyReq())).status).toBe(401);
  });
});

describe("GET", () => {
  it('reports "none" and the account email for someone who has not applied', async () => {
    const body = await (await GET(anyReq())).json();
    expect(body.state).toBe("none");
    expect(body.accountEmail).toBe("editor@example.com");
    expect(body.answers).toBeNull();
  });

  it("returns the answers already on file so a re-apply is an edit", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "PENDING",
      appliedAt: new Date("2026-08-01"),
      reviewNote: null,
      answers: VALID,
      onboardingCompletedAt: null,
    });

    const body = await (await GET(anyReq())).json();
    expect(body.state).toBe("pending");
    expect(body.answers).toMatchObject({ yearsEditing: "UNDER_1" });
  });
});

describe("POST validation — the server is the authority", () => {
  it("400s a body that is not JSON at all", async () => {
    const res = await POST(
      new Request("http://localhost/api/become-editor", {
        method: "POST",
        body: "not json",
      }),
    );
    expect(res.status).toBe(400);
    expect(h.applyToBecomeEditor).not.toHaveBeenCalled();
  });

  it("400s a javascript: portfolio link", async () => {
    const res = await POST(
      post({ ...VALID, portfolioUrls: ["javascript:alert(1)"] }),
    );
    expect(res.status).toBe(400);
    expect(h.applyToBecomeEditor).not.toHaveBeenCalled();
  });

  it("400s an unknown key instead of persisting it", async () => {
    const res = await POST(post({ ...VALID, status: "APPROVED" }));
    expect(res.status).toBe(400);
    expect(h.applyToBecomeEditor).not.toHaveBeenCalled();
  });
});

describe("POST success + the decided-application 409", () => {
  it("records the application", async () => {
    h.applyToBecomeEditor.mockResolvedValue({
      ok: true,
      editorProfileId: "p1",
      state: "pending",
      created: true,
      answersUpdated: true,
    });

    const res = await POST(post(VALID));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, state: "pending" });
  });

  it("409s rather than SILENTLY binning what an approved editor just typed", async () => {
    h.applyToBecomeEditor.mockResolvedValue({
      ok: true,
      editorProfileId: "p1",
      state: "approved",
      created: false,
      answersUpdated: false,
    });

    const res = await POST(post(VALID));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already an approved");
  });
});
