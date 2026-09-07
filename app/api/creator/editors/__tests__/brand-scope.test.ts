/**
 * Cross-org enabled-then-403. The client gate resolved access UNSCOPED while
 * the server HAND_OFF scopes it to the post's own org, so a creator whose only
 * editor sits in Community B saw an ENABLED "Send clips" on a Brand A post and
 * was refused on press.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  findUnique: vi.fn(),
  roster: vi.fn(),
  access: vi.fn(),
  remainingPostsToday: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: h.findUnique } },
}));
vi.mock("@/lib/editor/creator-roster", () => ({
  getCreatorEditorRoster: h.roster,
}));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: h.access,
}));
// The route reads the day allowance as a NUMBER for the batch hand-off. It is a
// REAL `lib/plan` call with prisma reads of its own and this file's prisma stub
// carries only `user.findUnique`, so it is stubbed rather than left to crash on
// a plan it was never given. Its VALUE is not this file's subject.
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  remainingPostsToday: h.remainingPostsToday,
}));

import { GET } from "@/app/api/creator/editors/route";

beforeEach(() => {
  vi.clearAllMocks();
  h.requireSession.mockResolvedValue({ userId: "creator-1", error: null });
  h.findUnique.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: true,
    autoEditingEnabled: true,
  });
  h.roster.mockResolvedValue({ orgs: [] });
  h.remainingPostsToday.mockResolvedValue({ limit: 3, usedToday: 0, remaining: 3 });
  h.access.mockResolvedValue({
    allowed: false,
    hasAssignedEditor: false,
    editorName: null,
    label: "Upload clips to your editor",
  });
});

describe("GET /api/creator/editors — org scope", () => {
  it("scopes the gate to the brand the caller asks about", async () => {
    const res = await GET(
      new Request("https://x.test/api/creator/editors?period=30d&brandId=brand-a"),
    );
    expect(res.status).toBe(200);
    expect(h.access).toHaveBeenCalledWith("creator-1", "brand-a");
    const body = await res.json();
    expect(body.sendClips.hasAssignedEditor).toBe(false);
  });

  it("stays whole-account when no brand is named (a campaign-less post has no org)", async () => {
    await GET(new Request("https://x.test/api/creator/editors?period=30d"));
    expect(h.access).toHaveBeenCalledWith("creator-1", null);
  });
});
