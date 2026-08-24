/**
 * Edge-safe read-only mutation guard for the impersonation surface.
 *
 * This lives in its OWN module — separate from `impersonation.ts` — because it
 * is imported by `middleware.ts`, which runs in the **Edge runtime**.
 * `impersonation.ts` imports Prisma (and next-auth/jwt), neither of which can be
 * bundled into Edge; importing the guard from there fails `next build`. This
 * module imports only `next/server` + the (jose-only) cookie constant, so it is
 * Edge-safe.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import {
  PREVIEW_ROLE_COOKIE,
  PREVIEW_ROLE_EXIT_PATH,
} from "@/lib/org/preview-role-cookie";
import {
  STUDENT_VIEW_COOKIE,
  STUDENT_VIEW_EXIT_PATH,
} from "@/lib/community/student-view-cookie";

/** Route that must remain reachable WHILE impersonating (the exit handler). */
export const IMPERSONATION_EXIT_PATH = "/api/community/impersonate/exit";

/**
 * Body `code` on the read-only wall's 403, so a client can tell a DELIBERATE
 * preview refusal apart from a genuine write failure without string-matching the
 * human message. Exported so the (Edge-safe) producer and any consumer share one
 * literal — this module stays Edge-safe because the constant is a plain string.
 */
export const READ_ONLY_SESSION_CODE = "read_only_session";

/**
 * What the CLIENT says when it sees {@link READ_ONLY_SESSION_CODE}.
 *
 * The 403 below carries a server-flavoured sentence ("Read-only session: action
 * blocked while viewing as a member") that reads like a fault. This is the same
 * refusal in the words the viewer needs: it names the preview as the cause and
 * says what to do about it. Lives here so the code and its message cannot drift
 * apart; still a plain string, so this module stays Edge-safe.
 *
 * Rendered by components/ReadOnlyPreviewNotice.tsx, which is the ONE consumer
 * because the wall itself is ONE middleware check over every non-GET /api/*
 * request - see that file for why this is a chokepoint, not N call sites.
 */
export const READ_ONLY_PREVIEW_MESSAGE =
  "Read-only preview. Exit the preview to make changes.";

/**
 * Hard read-only boundary for the impersonation surface.
 *
 * If an impersonation cookie is present AND the request method is non-GET (and
 * the path is not the exit handler), returns a 403 NextResponse; else `null`.
 * Cookie *presence* is sufficient here (cheap, Edge-safe) — the full
 * signature/leader checks happen in `resolveImpersonation` on reads. The exit
 * route is exempt so a leader can always end the session.
 */
export function assertNotImpersonatingMutation(
  req: NextRequest,
): NextResponse | null {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }
  // Read-only whenever a View-as ("rc_impersonate"), a "Preview as a role"
  // ("rc_preview_role"), OR a "Student view" ("rc_student_view") cookie is
  // present. Presence is sufficient here (cheap, Edge-safe) — the full
  // signature/liveness checks run server-side on reads (resolveImpersonation /
  // applyPreviewRoleCap / resolveStudentView). Same hard boundary for all three.
  //
  // For Student view this wall IS the read-only guarantee: the preview unlocks
  // member READ routes, and nothing else stops a member route's own POST/PATCH
  // from running. Because the check is method-first and cookie-presence-based it
  // covers every /api path uniformly, including routes written after this one —
  // it cannot be bypassed by a route that forgets to guard itself.
  const hasCookie =
    req.cookies.has(IMPERSONATION_COOKIE) ||
    req.cookies.has(PREVIEW_ROLE_COOKIE) ||
    req.cookies.has(STUDENT_VIEW_COOKIE);
  if (!hasCookie) return null;

  const path = req.nextUrl.pathname;
  if (path === IMPERSONATION_EXIT_PATH) return null;
  // The preview-role exit handler is the one non-GET path allowed while the
  // preview cookie is present (mirrors the View-as exit exemption above).
  if (path === PREVIEW_ROLE_EXIT_PATH) return null;
  // Same exemption for the Student view exit handler — the read-only wall must
  // never be able to trap a viewer inside a preview they cannot leave.
  if (path === STUDENT_VIEW_EXIT_PATH) return null;
  // Admin "Log in as" start/exit must stay reachable even with a leftover
  // rc_impersonate cookie: presence is NOT liveness (the start route
  // validates the View-as claim server-side and blocks only a LIVE session,
  // clearing a stale cookie as it proceeds). Without this exemption a stale
  // cookie deadlocks the admin out of act-as until it ages out.
  if (path === "/api/admin/impersonate" || path === "/api/admin/impersonate/exit") {
    return null;
  }

  // The `code` is a MACHINE-READABLE tag for the same refusal the message
  // already spells out — it grants nothing. The response is still a 403 with no
  // payload, and the only client that can ever receive it is the one that sent
  // the preview cookie in the first place, i.e. the leader/admin who started the
  // preview and already knows they are in one. It exists so a UI can tell "the
  // write was refused ON PURPOSE because you are previewing" apart from "the
  // write failed", and stop reporting a designed refusal as a fault — see
  // components/community/MemberCourseView.tsx.
  return NextResponse.json(
    {
      error: "Read-only session: action blocked while viewing as a member",
      code: READ_ONLY_SESSION_CODE,
    },
    { status: 403 },
  );
}
