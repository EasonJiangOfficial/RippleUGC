/**
 * lib/editor/provisioning.ts — application, review and the onboarding stamp.
 *
 * The properties pinned here are the ones whose loss is SILENT:
 *   · a second submit never creates a second row;
 *   · a DECIDED application's answers are refused, not quietly binned;
 *   · approval mints the EXISTING platform-org seat (never a parallel concept)
 *     and never a SECOND seat for someone who already has one;
 *   · approval sets `isCreatorEnabled`, or middleware confinement locks a
 *     creator out of their own dashboard the instant they are approved;
 *   · the onboarding stamp is idempotent and refuses a non-APPROVED profile.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  profileFindUnique: vi.fn(),
  profileCreate: vi.fn(),
  profileUpdate: vi.fn(),
  seatFindFirst: vi.fn(),
  seatUpsert: vi.fn(),
  getOrCreatePlatformOrg: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: h.userFindUnique, update: h.userUpdate },
    editorProfile: {
      findUnique: h.profileFindUnique,
      create: h.profileCreate,
      update: h.profileUpdate,
    },
    brandTeamMember: { findFirst: h.seatFindFirst, upsert: h.seatUpsert },
  },
}));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: h.getOrCreatePlatformOrg,
}));

import {
  applyToBecomeEditor,
  reviewEditorApplication,
  completeEditorOnboarding,
  applicationStateFor,
} from "@/lib/editor/provisioning";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

const USER = "user-1";
const ADMIN = "admin-1";
const PLATFORM_ORG = "org-ripple";

const ANSWERS = {
  // Required since 2026-08-27: the country seeds the editor UI language.
  country: "PH",
  portfolioUrls: ["https://example.com/reel", "https://example.com/second"],
  yearsEditing: "THREE_TO_FIVE",
  software: ["CAPCUT"],
  weeklyVideoCapacity: 8,
  turnaround: "UNDER_24H",
} as unknown as EditorApplicationAnswers;

beforeEach(() => {
  vi.clearAllMocks();
  h.userFindUnique.mockResolvedValue({ id: USER });
  h.getOrCreatePlatformOrg.mockResolvedValue({
    id: PLATFORM_ORG,
    isPlatformOrg: true,
  });
});

describe("applyToBecomeEditor", () => {
  it("creates ONE PENDING row and promotes the first portfolio link", async () => {
    h.profileFindUnique.mockResolvedValue(null);
    h.profileCreate.mockResolvedValue({ id: "p1", status: "PENDING" });

    const result = await applyToBecomeEditor({ userId: USER, answers: ANSWERS });

    expect(result).toMatchObject({ ok: true, created: true, state: "pending" });
    const data = h.profileCreate.mock.calls[0][0].data;
    expect(data.status).toBe("PENDING");
    expect(data.portfolioUrl).toBe("https://example.com/reel");
    expect(data.answers).toEqual(ANSWERS);
  });

  it("UPDATES a pending row in place — a re-apply is never a second application", async () => {
    h.profileFindUnique.mockResolvedValue({ id: "p1", status: "PENDING" });
    h.profileUpdate.mockResolvedValue({ id: "p1", status: "PENDING" });

    const result = await applyToBecomeEditor({ userId: USER, answers: ANSWERS });

    expect(h.profileCreate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ created: false, answersUpdated: true });
  });

  it.each(["APPROVED", "REJECTED", "REVOKED"])(
    "REFUSES to rewrite the answers a %s decision was taken on",
    async (status) => {
      h.profileFindUnique.mockResolvedValue({ id: "p1", status });

      const result = await applyToBecomeEditor({
        userId: USER,
        answers: ANSWERS,
      });

      expect(h.profileUpdate).not.toHaveBeenCalled();
      expect(h.profileCreate).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, answersUpdated: false });
    },
  );

  it("404s an unknown user", async () => {
    h.userFindUnique.mockResolvedValue(null);
    expect(await applyToBecomeEditor({ userId: USER, answers: ANSWERS })).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});

describe("reviewEditorApplication", () => {
  it("REFUSES a non-admin actor even though the route already checked", async () => {
    h.userFindUnique.mockResolvedValue({ adminRole: null });

    const result = await reviewEditorApplication({
      actorUserId: USER,
      targetUserId: USER,
      decision: "APPROVE",
    });

    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(h.profileUpdate).not.toHaveBeenCalled();
  });

  it("fails CLOSED when the actor row cannot be read", async () => {
    h.userFindUnique.mockRejectedValue(new Error("db down"));

    expect(
      await reviewEditorApplication({
        actorUserId: ADMIN,
        targetUserId: USER,
        decision: "APPROVE",
      }),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("approves: mints the PLATFORM-ORG editor seat and enables the creator side", async () => {
    h.userFindUnique.mockResolvedValue({ adminRole: "ADMIN" });
    h.profileFindUnique.mockResolvedValue({ id: "p1" });
    h.seatFindFirst.mockResolvedValue(null);
    h.seatUpsert.mockResolvedValue({ id: "seat-1" });
    h.profileUpdate.mockResolvedValue({ id: "p1", status: "APPROVED" });

    const result = await reviewEditorApplication({
      actorUserId: ADMIN,
      targetUserId: USER,
      decision: "APPROVE",
      note: "  looks good  ",
    });

    expect(result).toMatchObject({
      ok: true,
      status: "APPROVED",
      platformSeatId: "seat-1",
    });
    expect(h.seatUpsert.mock.calls[0][0].create).toMatchObject({
      brandId: PLATFORM_ORG,
      userId: USER,
      role: "EDITOR",
    });
    // Without this the new seat confines them to /editor and their own
    // creator dashboard 403s.
    expect(h.userUpdate).toHaveBeenCalledWith({
      where: { id: USER },
      data: { isCreatorEnabled: true },
    });
    expect(h.profileUpdate.mock.calls[0][0].data.reviewNote).toBe("looks good");
  });

  it("never mints a SECOND seat for someone who already holds an editor seat", async () => {
    h.userFindUnique.mockResolvedValue({ adminRole: "ADMIN" });
    h.profileFindUnique.mockResolvedValue({ id: "p1" });
    h.seatFindFirst.mockResolvedValue({ id: "existing-seat" });
    h.profileUpdate.mockResolvedValue({ id: "p1", status: "APPROVED" });

    const result = await reviewEditorApplication({
      actorUserId: ADMIN,
      targetUserId: USER,
      decision: "APPROVE",
    });

    expect(h.seatUpsert).not.toHaveBeenCalled();
    expect(h.getOrCreatePlatformOrg).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, platformSeatId: null });
  });

  it("declines WITHOUT touching any seat", async () => {
    h.userFindUnique.mockResolvedValue({ adminRole: "ADMIN" });
    h.profileFindUnique.mockResolvedValue({ id: "p1" });
    h.profileUpdate.mockResolvedValue({ id: "p1", status: "REJECTED" });

    const result = await reviewEditorApplication({
      actorUserId: ADMIN,
      targetUserId: USER,
      decision: "DECLINE",
    });

    expect(result).toMatchObject({ ok: true, status: "REJECTED" });
    expect(h.seatUpsert).not.toHaveBeenCalled();
    expect(h.userUpdate).not.toHaveBeenCalled();
  });

  it("404s when there is no application to review", async () => {
    h.userFindUnique.mockResolvedValue({ adminRole: "ADMIN" });
    h.profileFindUnique.mockResolvedValue(null);

    expect(
      await reviewEditorApplication({
        actorUserId: ADMIN,
        targetUserId: USER,
        decision: "APPROVE",
      }),
    ).toMatchObject({ ok: false, status: 404 });
  });
});

describe("completeEditorOnboarding", () => {
  it("stamps an APPROVED profile", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: null,
    });
    const stamped = new Date("2026-08-20T10:00:00Z");
    h.profileUpdate.mockResolvedValue({ onboardingCompletedAt: stamped });

    expect(await completeEditorOnboarding(USER)).toEqual(stamped);
  });

  it("is idempotent — the FIRST timestamp is the audit fact", async () => {
    const first = new Date("2026-08-01T10:00:00Z");
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: first,
    });

    expect(await completeEditorOnboarding(USER)).toEqual(first);
    expect(h.profileUpdate).not.toHaveBeenCalled();
  });

  it("never CREATES a profile for an editor seated the old way", async () => {
    h.profileFindUnique.mockResolvedValue(null);

    expect(await completeEditorOnboarding(USER)).toBeNull();
    expect(h.profileCreate).not.toHaveBeenCalled();
    expect(h.profileUpdate).not.toHaveBeenCalled();
  });

  it("refuses to stamp a PENDING profile", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "PENDING",
      onboardingCompletedAt: null,
    });

    expect(await completeEditorOnboarding(USER)).toBeNull();
    expect(h.profileUpdate).not.toHaveBeenCalled();
  });
});

describe("applicationStateFor", () => {
  it("maps every status, and an absent profile, to a state the UI can render", () => {
    expect(applicationStateFor(null)).toBe("none");
    expect(applicationStateFor({ status: "PENDING" })).toBe("pending");
    expect(applicationStateFor({ status: "APPROVED" })).toBe("approved");
    expect(applicationStateFor({ status: "REJECTED" })).toBe("rejected");
    expect(applicationStateFor({ status: "REVOKED" })).toBe("revoked");
  });
});
