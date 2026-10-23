/**
 * THE ROLE LEAK, END TO END (owner 2026-08-28: a CREATOR account was shown
 * "Editor withdrawal request — Ed the Editor asked to withdraw $266.50").
 *
 * These tests do NOT assert the shape of a `where` object — that would pass
 * just as happily with a filter that matches nothing. The Prisma mock here is
 * a tiny EVALUATOR for the subset of the query language the surface filter
 * uses (`OR` / `AND` / `NOT` / equals / `startsWith` / null), run over real
 * fixture rows. So a filter that hides everything, or that hides the link-less
 * notifications, fails the same way a leaking one does.
 *
 * ⛔ The withdrawal alert is a MONEY alert. "It no longer appears on the
 * creator surface" is only half the requirement — the other half, asserted
 * below, is that the owner still finds it on /admin.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

interface Row {
  id: string;
  type: string;
  title: string;
  body: string;
  linkUrl: string | null;
  read: boolean;
  createdAt: Date;
  userId: string;
}

/** The subset of Prisma's filter language the surface scoping uses. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") {
      return (cond as Record<string, unknown>[]).some((c) => matches(row, c));
    }
    if (key === "AND") {
      return (cond as Record<string, unknown>[]).every((c) => matches(row, c));
    }
    if (key === "NOT") {
      // Prisma's NOT never matches a NULL column — mirrored deliberately.
      const negated = cond as Record<string, unknown>;
      const col = Object.keys(negated)[0] as keyof Row;
      if (row[col] === null) return false;
      return !matches(row, negated);
    }
    const value = row[key as keyof Row];
    if (cond !== null && typeof cond === "object") {
      const starts = (cond as { startsWith?: string }).startsWith;
      if (typeof starts === "string") {
        return typeof value === "string" && value.startsWith(starts);
      }
      throw new Error(`unsupported filter on ${key}: ${JSON.stringify(cond)}`);
    }
    return value === cond;
  });
}

const ROWS: Row[] = [
  {
    id: "withdrawal",
    type: "EDITOR_WITHDRAWAL_REQUESTED",
    title: "Editor withdrawal request",
    body: "Ed the Editor asked to withdraw $266.50 (266.50 credits).",
    linkUrl: "/admin?tab=editors",
    read: false,
    createdAt: new Date("2026-08-28T10:00:00Z"),
    userId: "dual",
  },
  {
    id: "editor-job",
    type: "EDITOR_REQUEST_AVAILABLE",
    title: "New edit request available",
    body: "A job is in the pool.",
    linkUrl: "/editor/marketplace",
    read: false,
    createdAt: new Date("2026-08-28T09:00:00Z"),
    userId: "dual",
  },
  {
    id: "post",
    type: "POST_PUBLISHED",
    title: "Post published",
    body: "Your post went out.",
    linkUrl: "/posts/abc",
    read: false,
    createdAt: new Date("2026-08-28T08:00:00Z"),
    userId: "dual",
  },
  {
    id: "no-link",
    type: "WARMUP_REMINDER",
    title: "Warm up your accounts",
    body: "No link on this one.",
    linkUrl: null,
    read: false,
    createdAt: new Date("2026-08-28T07:00:00Z"),
    userId: "dual",
  },
];

const mockPrisma = vi.hoisted(() => ({
  notification: {
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET as getNotifications } from "@/app/api/notifications/route";
import { GET as getCount } from "@/app/api/notifications/count/route";
import { PATCH as markRead } from "@/app/api/notifications/read/route";
import { NextRequest } from "next/server";

/** Ids the API returns for `?surface=<surface>` against a fixture set. */
async function listedFor(surface: string) {
  const res = await getNotifications(
    new NextRequest(`http://localhost/api/notifications?surface=${surface}`),
  );
  return (await res.json()).map((n: { id: string }) => n.id);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "dual", error: null });
  mockPrisma.notification.findMany.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) =>
      ROWS.filter((r) => matches(r, where)),
  );
  mockPrisma.notification.count.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) =>
      ROWS.filter((r) => matches(r, where)).length,
  );
  mockPrisma.notification.updateMany.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) => ({
      count: ROWS.filter((r) => matches(r, where)).length,
    }),
  );
});

describe("a dual-hat user (creator + admin + editor)", () => {
  it("does NOT see the admin withdrawal request on the creator surface", async () => {
    const ids = await listedFor("creator");
    expect(ids).not.toContain("withdrawal");
    expect(ids).not.toContain("editor-job");
  });

  it("STILL sees the withdrawal request on the admin surface", async () => {
    expect(await listedFor("admin")).toEqual(["withdrawal"]);
  });

  it("sees the editor job on the editor surface, and nothing else", async () => {
    expect(await listedFor("editor")).toEqual(["editor-job"]);
  });

  it("keeps every creator notification — link-less ones included", async () => {
    expect(await listedFor("creator").then((i) => i.sort())).toEqual([
      "no-link",
      "post",
    ]);
  });

  it("counts unread per surface, so the badge matches the panel", async () => {
    const unread = async (surface: string) => {
      const res = await getCount(
        new NextRequest(
          `http://localhost/api/notifications/count?surface=${surface}`,
        ),
      );
      return (await res.json()).unread;
    };
    expect(await unread("creator")).toBe(2);
    expect(await unread("admin")).toBe(1);
    expect(await unread("editor")).toBe(1);
  });

  it("mark-all-read on the creator surface leaves the money alert unread", async () => {
    const res = await markRead(
      new NextRequest("http://localhost/api/notifications/read?surface=creator", {
        method: "PATCH",
        body: JSON.stringify({}),
        headers: { "Content-Type": "application/json" },
      }),
      {},
    );
    expect((await res.json()).ok).toBe(true);
    const swept = mockPrisma.notification.updateMany.mock.results[0]
      .value as Promise<{ count: number }>;
    // The two creator rows — NOT the withdrawal request or the editor job.
    expect((await swept).count).toBe(2);
  });
});

describe("a creator-only user", () => {
  const CREATOR_ONLY: Row[] = ROWS.filter(
    (r) => r.linkUrl === null || r.linkUrl.startsWith("/posts"),
  ).map((r) => ({ ...r, userId: "creator-only" }));

  it("sees exactly what they saw before the fix", async () => {
    mockRequireSession.mockResolvedValue({
      userId: "creator-only",
      error: null,
    });
    mockPrisma.notification.findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        CREATOR_ONLY.filter((r) => matches(r, where)),
    );
    const res = await getNotifications(
      new NextRequest("http://localhost/api/notifications?surface=creator"),
    );
    expect((await res.json()).map((n: { id: string }) => n.id).sort()).toEqual([
      "no-link",
      "post",
    ]);
  });
});

describe("an absent or garbage surface param", () => {
  it("reads as the creator surface — never as a staff inbox", async () => {
    const res = await getNotifications(
      new NextRequest("http://localhost/api/notifications"),
    );
    const ids = (await res.json()).map((n: { id: string }) => n.id);
    expect(ids).not.toContain("withdrawal");
    expect(await listedFor("../admin")).not.toContain("withdrawal");
  });
});
