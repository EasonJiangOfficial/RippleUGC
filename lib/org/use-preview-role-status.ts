"use client";

/**
 * usePreviewRoleStatus — the ONE client read of "is an owner previewing a team
 * seat right now, and whose seat is it?".
 *
 * The `rc_preview_role` cookie is httpOnly, so nothing on the client can read
 * the previewed identity directly; GET /api/org/preview-role/status is the only
 * source. Extracted out of PreviewRoleBanner because the banner is no longer
 * the only consumer: a preview does NOT swap the session user (it only caps
 * `teamRole` — see lib/org/preview-role.ts), so every surface that greets the
 * viewer by `session.user.name` renders the OWNER's name over the previewed
 * seat's data. An org leader reported exactly that ("Good evening, Ripple" on
 * the editor workspace) as the page being wrong.
 *
 * Three components mount at once during a preview (the banner plus a workspace
 * dashboard), so the fetch is de-duplicated at module scope per `pathname`:
 * concurrent callers on the same route share one request, and a route change
 * re-polls exactly once. Deliberately not a React context — a context would
 * have to wrap the shell, and the shell is a file several other surfaces edit.
 *
 * Fails closed to "not previewing": a network or parse failure must never
 * fabricate a preview banner, and the server enforces the read-only wall
 * regardless of what this returns.
 */
import { useEffect, useState } from "react";

export interface PreviewRoleStatus {
  previewing: boolean;
  role: string | null;
  /** Display name of the previewed team member, when previewing. */
  name: string | null;
  /** The owner's own dashboard, for the Exit fallback. */
  home: string | null;
}

export const PREVIEW_ROLE_STATUS_PATH = "/api/org/preview-role/status";

const NOT_PREVIEWING: PreviewRoleStatus = {
  previewing: false,
  role: null,
  name: null,
  home: null,
};

/**
 * De-duplicates only requests that are genuinely IN FLIGHT together (the banner
 * and a workspace dashboard mount on the same tick), and clears on settle. A
 * longer-lived cache would be wrong: it would pin one route's answer for the
 * life of the tab, and it is exactly the kind of state that leaks between tests.
 */
const inflight = new Map<string, Promise<PreviewRoleStatus>>();

function load(key: string): Promise<PreviewRoleStatus> {
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = fetch(PREVIEW_ROLE_STATUS_PATH, { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return NOT_PREVIEWING;
      const data = (await res.json()) as Partial<PreviewRoleStatus>;
      return {
        previewing: data.previewing === true,
        role: typeof data.role === "string" ? data.role : null,
        name: typeof data.name === "string" ? data.name : null,
        home: typeof data.home === "string" ? data.home : null,
      };
    })
    .catch(() => NOT_PREVIEWING)
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}

/**
 * Live preview state. `NOT_PREVIEWING` until the first response resolves.
 *
 * `refreshKey` re-polls when it changes. The BANNER passes `usePathname()`,
 * because it outlives navigation and a preview can start on any route; the
 * workspace dashboards pass nothing, because a route change unmounts them and
 * a fresh mount already re-polls. Deliberately NOT calling `usePathname` inside
 * this hook: that would drag a router dependency into every consumer, and the
 * consumers that do not need it should not have to mock one.
 */
export function usePreviewRoleStatus(refreshKey = ""): PreviewRoleStatus {
  const [status, setStatus] = useState<PreviewRoleStatus>(NOT_PREVIEWING);

  useEffect(() => {
    let live = true;
    void load(refreshKey).then((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
    };
  }, [refreshKey]);

  return status;
}

/**
 * The name to greet the viewer with: the PREVIEWED member while a preview is
 * live, otherwise the signed-in user's own name, otherwise `fallback`.
 *
 * Pure so the rule is testable without a fetch. One person's work must never be
 * shown under another person's name.
 */
export function greetingNameForPreview(
  status: PreviewRoleStatus,
  sessionName: string | null | undefined,
  fallback: string,
): string {
  if (status.previewing && status.name) return status.name;
  return sessionName ?? fallback;
}
