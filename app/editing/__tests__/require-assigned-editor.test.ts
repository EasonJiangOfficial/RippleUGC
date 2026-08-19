/**
 * The `/editing` server guard.
 *
 * ⚠️ THE POINT OF THESE TESTS: hiding a nav row is visibility. This page has to
 * refuse a direct URL hit, server-side, BEFORE anything renders. A creator with
 * no assigned editor has nothing here and nobody to send to.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const mockGetServerSession = vi.fn();
const mockResolveActingUserId = vi.fn();
const mockResolveSendClipsAccess = vi.fn();
const mockFindUnique = vi.fn();

vi.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));
vi.mock("next-auth", () => ({ getServerSession: () => mockGetServerSession() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (args: unknown) => mockFindUnique(args) } },
}));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (id?: string) => mockResolveActingUserId(id),
}));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: (id: string) => mockResolveSendClipsAccess(id),
}));

import {
  EDITING_FALLBACK_HREF,
  requireAssignedEditor,
} from "@/app/editing/require-assigned-editor";

function access(hasAssignedEditor: boolean) {
  return {
    allowed: hasAssignedEditor,
    hasAssignedEditor,
    editorName: hasAssignedEditor ? "Sam" : null,
    label: "Send clips to Sam",
  };
}

describe("requireAssignedEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({ user: { id: "u1" } });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "u1",
      impersonating: false,
      error: null,
    });
    mockResolveSendClipsAccess.mockResolvedValue(access(true));
    mockFindUnique.mockResolvedValue({ autoEditingEnabled: true });
  });

  it("admits a creator with an assigned editor", async () => {
    await expect(requireAssignedEditor()).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("bounces a creator with NO assigned editor", async () => {
    mockResolveSendClipsAccess.mockResolvedValue(access(false));
    await expect(requireAssignedEditor()).rejects.toThrow(
      `NEXT_REDIRECT:${EDITING_FALLBACK_HREF}`,
    );
  });

  /**
   * A Pro plan is NOT the key. `canUseEditing` opens for a Pro tier with no
   * editor, and that is exactly the case that shipped an enabled button with
   * nobody to send to. This page uses the narrower visibility rule.
   */
  it("bounces even when the server says the plan allows editing", async () => {
    mockResolveSendClipsAccess.mockResolvedValue({
      allowed: true,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    });
    await expect(requireAssignedEditor()).rejects.toThrow(
      `NEXT_REDIRECT:${EDITING_FALLBACK_HREF}`,
    );
  });

  it("bounces when the creator turned auto editing off themselves", async () => {
    mockFindUnique.mockResolvedValue({ autoEditingEnabled: false });
    await expect(requireAssignedEditor()).rejects.toThrow(
      `NEXT_REDIRECT:${EDITING_FALLBACK_HREF}`,
    );
  });

  /** An unreadable preference must not silently lock a working feature. */
  it("admits when the preference row cannot be read", async () => {
    mockFindUnique.mockResolvedValue(null);
    await expect(requireAssignedEditor()).resolves.toBeUndefined();
  });

  it("sends an unauthenticated visitor to /login", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expect(requireAssignedEditor()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(mockResolveSendClipsAccess).not.toHaveBeenCalled();
  });

  it("sends a broken acting-user resolution to /login", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      impersonating: false,
      error: new Error("nope"),
    });
    await expect(requireAssignedEditor()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  /**
   * Read-only "View as": the guard asks about the CREATOR being viewed, not
   * the leader viewing them. Getting this backwards would show a leader their
   * own (absent) editor and bounce them off a creator who has one.
   */
  it("resolves access for the acted-as creator, not the leader", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-9",
      impersonating: true,
      error: null,
    });
    await requireAssignedEditor();
    expect(mockResolveSendClipsAccess).toHaveBeenCalledWith("creator-9");
  });
});
