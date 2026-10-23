/**
 * __tests__/middleware-editor-notifications-exemption.test.ts
 *
 * ═══ THE DEAD CONTROL THIS PINS ════════════════════════════════════════════
 * `AppLayout` mounts `<GlobalNotificationBell />` on EVERY shell, the editor's
 * included, and `lib/notifications/surface.ts` carries a first-class `"editor"`
 * surface written on the owner's 2026-08-28 ruling that *"creators shouldnt be
 * getting notificiaonts of editor"* rows. So an editor inbox was built on
 * purpose — and `middleware.ts`'s editor-confinement block had no notifications
 * clause, so every call the bell makes came back 403 for an editor session
 * while a creator session on the same box got 200:
 *
 *   editor  GET /api/notifications?surface=editor        -> 403
 *   editor  GET /api/notifications/count?surface=editor  -> 403
 *   editor  PATCH /api/notifications/read                 -> 403
 *   creator GET /api/notifications?surface=creator       -> 200
 *
 * A bell that renders on every page and can never open is the same class of
 * dead end as the Discord link exemption beside this file — the feature is not
 * missing, it is walled off — which is why this gets a guard rather than a
 * comment. Someone tidying the confinement block must turn this red, not ship
 * the 403 back.
 *
 * ═══ WHY OPENING IT IS SAFE, PER ROUTE ═════════════════════════════════════
 * The argument has to hold route by route, not by family. All three handlers
 * key on `requireSession().userId` and every Prisma call is fenced by it:
 * the collection GET and `count` filter `{ userId, ...notificationSurfaceWhere(
 * surface) }`; `read`'s two `updateMany`s are `{ id, userId }` and
 * `{ userId, … }`. No org, no brand, no plan authority, no other user's row.
 * The untrusted `?surface=` is narrowed by `parseNotificationSurface`, which
 * falls back to `"creator"` on anything unrecognised rather than widening.
 *
 * `read` is a PATCH on purpose — marking your own row read IS the inbox
 * working — and admitting it here does NOT bypass the impersonation wall. That
 * is `lib/community/mutation-guard.ts`, a different gate, still in force.
 *
 * ═══ AND THE HALF THAT MUST NOT MOVE ═══════════════════════════════════════
 * Three paths, matched WHOLE, with the verbs named. The STILL_DENIED half below
 * is the more important half: it is what proves this is an exemption and not an
 * `/api/notifications` prefix hole.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

function reqFor(path: string, method = "GET"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};
const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

/** Exactly what the bell calls, with the verb it calls it with. */
const INBOX_ROUTES: readonly { path: string; method: string }[] = [
  { path: "/api/notifications", method: "GET" },
  { path: "/api/notifications?surface=editor", method: "GET" },
  { path: "/api/notifications/count", method: "GET" },
  { path: "/api/notifications/count?surface=editor", method: "GET" },
  { path: "/api/notifications/read", method: "PATCH" },
];

/**
 * Must STAY 403 for a confined editor/VA.
 *
 * MUTATION-SMOKE anchor: change `isOwnNotificationsSurface` to a
 * `pathname.startsWith("/api/notifications")` and the deeper-path and
 * wrong-verb entries here go green-through, turning this RED.
 */
const STILL_DENIED: readonly { path: string; method: string }[] = [
  // Nothing DEEPER than the three exact paths inherits the exemption.
  { path: "/api/notifications/read/all", method: "POST" },
  { path: "/api/notifications/count/extra", method: "GET" },
  { path: "/api/notifications/anything", method: "GET" },
  // The verbs that are NOT the inbox working. A confined editor has no reason
  // to author, delete or bulk-edit rows from the edge.
  { path: "/api/notifications", method: "POST" },
  { path: "/api/notifications", method: "DELETE" },
  { path: "/api/notifications/read", method: "GET" },
  { path: "/api/notifications/read", method: "POST" },
  { path: "/api/notifications/read", method: "DELETE" },
  { path: "/api/notifications/count", method: "POST" },
  // Regression sample: the confinement itself is untouched.
  { path: "/api/brand/team", method: "GET" },
  { path: "/api/admin/users", method: "GET" },
  { path: "/api/user/delete", method: "DELETE" },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a CONFINED editor can read and clear their OWN notifications", () => {
  for (const { path, method } of INBOX_ROUTES) {
    it(`${method} ${path} is not 403'd and not bounced to /editor`, async () => {
      mockGetToken.mockResolvedValue(EDITOR_TOKEN);
      const res = await middleware(reqFor(path, method));
      // `undefined` (fall through to the route) or an explicit NextResponse.next.
      expect(res?.status).not.toBe(403);
      // A pass-through has no Location header at all; a bounce would have one.
      expect(res?.headers.get("location") ?? "").not.toContain("/editor");
    });
  }
});

describe("the VA rail is a DIFFERENT block, and is deliberately untouched", () => {
  /**
   * ⚠️ I ASSUMED VAs SHARED THE EDITOR'S CONFINEMENT AND THEY DO NOT.
   * The editor block is `middleware.ts` ~:731-750; the VA block is a separate
   * one at ~:857-873 with its own exemption chain. This fix touches only the
   * editor's, so a VA still gets 403 on the same three paths.
   *
   * Left that way ON PURPOSE rather than widened: org-side VA rosters are a
   * different feature that stays on `main` (they are not part of V2), and an
   * edge exemption should not be opened on a rail this change has not
   * exercised. The dead bell is the same shape over there and is recorded here
   * so it is captured rather than lost — if the VA rail is ever revived, the
   * fix is the same clause in the second block plus these paths flipped from
   * this describe into INBOX_ROUTES.
   *
   * Asserted rather than written in prose so the claim cannot quietly rot.
   */
  for (const { path, method } of INBOX_ROUTES) {
    it(`${method} ${path} is still 403 for a VA (scope, not oversight)`, async () => {
      mockGetToken.mockResolvedValue(VA_TOKEN);
      const res = await middleware(reqFor(path, method));
      expect(res?.status).toBe(403);
    });
  }
});

describe("the exemption is three whole paths, not an /api/notifications prefix", () => {
  for (const { path, method } of STILL_DENIED) {
    it(`${method} ${path} stays confined for an editor`, async () => {
      mockGetToken.mockResolvedValue(EDITOR_TOKEN);
      const res = await middleware(reqFor(path, method));
      expect(res?.status, `${method} ${path} should still be 403`).toBe(403);
    });
  }
});
