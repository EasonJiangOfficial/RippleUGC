/**
 * The one /api/editor route that is EXEMPT from the onboarding gate. If the
 * exemption is ever dropped, an approved editor is 403'd out of the only screen
 * that can clear the 403 — a deadlock with no way out but a DB edit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireEditor: vi.fn(),
  profileFindUnique: vi.fn(),
  completeEditorOnboarding: vi.fn(),
}));

vi.mock("@/lib/editor/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/auth")>();
  return { ...actual, requireEditor: h.requireEditor };
});
vi.mock("@/lib/prisma", () => ({
  prisma: { editorProfile: { findUnique: h.profileFindUnique } },
}));
vi.mock("@/lib/editor/provisioning", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/editor/provisioning")
  >();
  return { ...actual, completeEditorOnboarding: h.completeEditorOnboarding };
});

import { GET, POST } from "@/app/api/editor/onboarding/route";

beforeEach(() => {
  vi.clearAllMocks();
  h.requireEditor.mockResolvedValue({ userId: "editor-1", error: null });
  h.profileFindUnique.mockResolvedValue(null);
  h.completeEditorOnboarding.mockResolvedValue(null);
});

describe("the gate exemption", () => {
  it("BOTH verbs ask requireEditor to skip the onboarding gate", async () => {
    await GET();
    await POST();
    for (const call of h.requireEditor.mock.calls) {
      expect(call[0]).toMatchObject({ allowIncompleteOnboarding: true });
    }
  });

  it("still refuses a non-editor", async () => {
    const { NextResponse } = await import("next/server");
    h.requireEditor.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    expect((await GET()).status).toBe(403);
    expect((await POST()).status).toBe(403);
    expect(h.completeEditorOnboarding).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("reports COMPLETE for an editor with no profile (seated the old way)", async () => {
    const body = await (await GET()).json();
    expect(body.complete).toBe(true);
    expect(body.status).toBeNull();
    expect(body.steps.length).toBeGreaterThan(0);
  });

  it("reports INCOMPLETE for an approved applicant who has not finished", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: null,
    });

    expect((await (await GET()).json()).complete).toBe(false);
  });
});

describe("POST", () => {
  it("stamps and answers complete", async () => {
    const stamped = new Date("2026-08-20T10:00:00Z");
    h.completeEditorOnboarding.mockResolvedValue(stamped);

    const body = await (await POST()).json();
    expect(h.completeEditorOnboarding).toHaveBeenCalledWith("editor-1");
    expect(body).toMatchObject({ ok: true, complete: true });
  });

  it("answers complete for an editor who had nothing to stamp", async () => {
    expect((await (await POST()).json()).complete).toBe(true);
  });
});
