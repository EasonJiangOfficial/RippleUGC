/**
 * `/editing` REFUSES SERVER-SIDE. Hiding a nav row is not a gate.
 *
 * Owner, 2026-08-21: *"make sure if theres no editors assigned to creators htey
 * dont see a place to submit clips for videos to be edited across all surfaces
 * and also dont see the editing page"*. A creator who types the URL, or keeps a
 * tab open from before the assignment was removed, must be bounced before a
 * byte of the page renders.
 *
 * The in-flight exception is pinned here too: bouncing a creator whose post is
 * HELD at an editor (lib/posts/editor-hold.ts) would strand it, because the
 * ways out of that hold are reached from this page.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const redirectMock = vi.hoisted(() => vi.fn());
const sessionMock = vi.hoisted(() => vi.fn());
const actingMock = vi.hoisted(() => vi.fn());
const pageAccessMock = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  redirect: (...a: unknown[]) => redirectMock(...a),
}));
vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => sessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...a: unknown[]) => actingMock(...a),
}));
vi.mock("@/lib/editor/editing-page-access", () => ({
  resolveEditingPageAccess: (...a: unknown[]) => pageAccessMock(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => userFindUnique(...a) } },
}));

import {
  requireEditingAccess,
  EDITING_FALLBACK_HREF,
} from "@/app/editing/require-editing-access";

/** What `resolveEditingPageAccess` returns for a given pair of facts. */
function access(over: Record<string, unknown> = {}) {
  return {
    visible: false,
    hasInFlightEditing: false,
    orgHasEditors: false,
    hasAssignedEditor: false,
    editorName: null,
    orgs: [],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionMock.mockResolvedValue({ user: { id: "c1" } });
  actingMock.mockResolvedValue({ actingUserId: "c1", error: null });
  userFindUnique.mockResolvedValue({ autoEditingEnabled: true });
});

describe("requireEditingAccess", () => {
  it("REDIRECTS a creator with no assigned editor, even in a staffed org, to billing", async () => {
    // The behaviour change: `orgHasEditors` used to open the page on its own.
    // Not visible = a plan that does not reach Ripple's editors and no editor
    // assigned, so it is the Lite / Free upsell the old plan lock gave
    // (owner 2026-10-21: "only availbe on max and pro plan unless assigned an
    // editor").
    pageAccessMock.mockResolvedValue(
      access({ orgHasEditors: true, orgs: [{ id: "b1", name: "Acme" }] }),
    );
    await requireEditingAccess();
    expect(redirectMock).toHaveBeenCalledWith("/billing");
  });

  it("lets an assigned creator through, untouched", async () => {
    pageAccessMock.mockResolvedValue(
      access({ visible: true, hasAssignedEditor: true, editorName: "Sam" }),
    );
    await requireEditingAccess();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("lets a creator through when a hand-off is still IN FLIGHT and the editor is gone", async () => {
    pageAccessMock.mockResolvedValue(
      access({ visible: true, hasInFlightEditing: true }),
    );
    await requireEditingAccess();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("still honours the creator's own auto-editing switch", async () => {
    pageAccessMock.mockResolvedValue(
      access({ visible: true, hasAssignedEditor: true }),
    );
    userFindUnique.mockResolvedValue({ autoEditingEnabled: false });
    await requireEditingAccess();
    expect(redirectMock).toHaveBeenCalledWith(EDITING_FALLBACK_HREF);
  });

  it("sends an unauthenticated visitor to login, never to the page", async () => {
    sessionMock.mockResolvedValue(null);
    await requireEditingAccess();
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });
});
