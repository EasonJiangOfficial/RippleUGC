/**
 * app/api/editor/onboarding/__tests__/route.test.ts
 *
 * GET /api/editor/onboarding — thin: `requireEditor()` then
 * `getEditorOnboardingRoadmap(userId)`, verbatim as JSON. Pins the auth guard
 * (401/403 pass the error straight through) and that the userId reaching the
 * loader is the SESSION's, never anything the client could supply (there is
 * no body/query to supply from — GET, no params — but the wiring is asserted
 * anyway, matching the discipline of every other /api/editor/* route test).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const authMock = vi.hoisted(() => ({ requireEditor: vi.fn() }));
vi.mock("@/lib/editor/auth", () => authMock);

const onboardingMock = vi.hoisted(() => ({ getEditorOnboardingRoadmap: vi.fn() }));
vi.mock("@/lib/editor/onboarding", () => onboardingMock);

import { GET } from "@/app/api/editor/onboarding/route";

const ROADMAP = {
  steps: [],
  trail: [],
  done: 2,
  total: 3,
  pct: 67,
  nextStep: { id: "tax", title: "Sign and upload your tax form" },
  complete: false,
  discord: {
    allowed: true,
    reason: "member",
    message: "You're in.",
    joinUrl: "https://discord.gg/test",
    actionLabel: "Open Discord",
    userActionable: false,
  },
  hasDestination: true,
  paypalEmailMasked: "ed****@example.com",
  usPerson: null,
  hasTaxForm: false,
};

beforeEach(() => {
  authMock.requireEditor.mockReset();
  onboardingMock.getEditorOnboardingRoadmap.mockReset();
});

describe("GET /api/editor/onboarding", () => {
  it("401/403 from requireEditor passes straight through, and the loader is never called", async () => {
    const denied = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    authMock.requireEditor.mockResolvedValue({ userId: null, error: denied });

    const res = await GET();

    expect(res.status).toBe(401);
    expect(onboardingMock.getEditorOnboardingRoadmap).not.toHaveBeenCalled();
  });

  it("an authenticated editor gets their roadmap, keyed on the SESSION userId", async () => {
    authMock.requireEditor.mockResolvedValue({ userId: "ed_1", error: null });
    onboardingMock.getEditorOnboardingRoadmap.mockResolvedValue(ROADMAP);

    const res = await GET();
    const body = await res.json();

    expect(onboardingMock.getEditorOnboardingRoadmap).toHaveBeenCalledWith("ed_1");
    expect(body).toEqual(ROADMAP);
  });
});
