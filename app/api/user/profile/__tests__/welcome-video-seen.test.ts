/**
 * PATCH /api/user/profile `welcomeVideoSeen` — the once-only welcome popup stamp
 * (owner, 2026-09-16: "when they get into ripple for the first time, there
 * should be a popup that has this video").
 *
 * The prisma double keeps ONE in-memory row and honours the `welcomeVideoSeenAt:
 * null` filter, so "stamps once" and "idempotent" are real behaviour here, not
 * a count of calls.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEditorHome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/creator/onboarding-access", () => ({ editorOnlyOnboardingHome: () => mockEditorHome() }));
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const row = vi.hoisted(() => ({ welcomeVideoSeenAt: null as Date | null }));
const mockPrisma = vi.hoisted(() => ({
  user: {
    update: vi.fn(async () => ({ id: "creator-1", welcomeVideoSeenAt: row.welcomeVideoSeenAt })),
    updateMany: vi.fn(
      async (args: { where: { welcomeVideoSeenAt?: null }; data: { welcomeVideoSeenAt: Date } }) => {
        if (args.where.welcomeVideoSeenAt === null && row.welcomeVideoSeenAt !== null) {
          return { count: 0 };
        }
        row.welcomeVideoSeenAt = args.data.welcomeVideoSeenAt;
        return { count: 1 };
      },
    ),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/user/profile/route";

const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/user/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  row.welcomeVideoSeenAt = null;
  mockEditorHome.mockResolvedValue(null);
  mockRequireSession.mockResolvedValue({ userId: "creator-1", actingAsTarget: false, error: null });
});

describe("PATCH /api/user/profile · welcomeVideoSeen", () => {
  it.each(["EDITOR", "HEAD_EDITOR"])("does not stamp a fresh %s seat from a stale popup", async role => {
    mockEditorHome.mockResolvedValue("/editor");
    const res = await patch({ welcomeVideoSeen: true });
    expect(res.status).toBe(403);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
  it.each([{ roadmapCelebrated: true }, { roadmapDismissed: true }, { roadmapDismissed: false }])("refuses a stale creator roadmap display update for a current editor", async body => {
    mockEditorHome.mockResolvedValue("/editor");
    const res = await patch(body);
    expect(res.status).toBe(403);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
  it("stamps welcomeVideoSeenAt once, for the session user, only while it is null", async () => {
    const res = await patch({ welcomeVideoSeen: true });
    expect(res.status).toBe(200);
    expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "creator-1", welcomeVideoSeenAt: null },
      data: { welcomeVideoSeenAt: expect.any(Date) },
    });
    expect(row.welcomeVideoSeenAt).toBeInstanceOf(Date);
    await expect(res.json()).resolves.toMatchObject({ welcomeVideoSeenAt: expect.any(String) });
  });

  it("is idempotent: a second close (another tab) keeps the first instant", async () => {
    await patch({ welcomeVideoSeen: true });
    const first = row.welcomeVideoSeenAt;
    await new Promise((r) => setTimeout(r, 5));
    const res = await patch({ welcomeVideoSeen: true });
    expect(res.status).toBe(200);
    expect(row.welcomeVideoSeenAt).toBe(first);
  });

  it("does not stamp the creator's flag while an admin is acting as them", async () => {
    mockRequireSession.mockResolvedValue({ userId: "creator-1", actingAsTarget: true, error: null });
    const res = await patch({ welcomeVideoSeen: true });
    expect(res.status).toBe(200);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(row.welcomeVideoSeenAt).toBeNull();
  });

  it("refuses anything but literal true, and writes nothing", async () => {
    const res = await patch({ welcomeVideoSeen: false });
    expect(res.status).toBe(400);
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
  });
});
