"use client";

/**
 * "Student view" launcher — starts a read-only, self-scoped preview of your OWN
 * community's MEMBER surface, then lands on it.
 *
 * WHY IT LIVES HERE. This used to be a row inside CreatorProgramNav's "Owner ·
 * <Org>" sidebar group. That group is gone: an owned org is already represented
 * by the community WORKSPACE nav, and a second dropdown beside it is the
 * duplication the owner objected to (*"owner view shuold Not be separate"*).
 * Deleting the group would have deleted the ONLY way to start a preview —
 * `/api/community/[communityId]/student-view` has no other caller in the app
 * ("Preview as a role" is the separate TEAM-ROLE preview on the Team settings
 * card, not the member surface) — so the affordance moved to the leader
 * dashboard header rather than being dropped.
 *
 * It resolves its own community from GET /api/creator/programs (the endpoint the
 * sidebar already calls) so no leader page has to plumb a community id. Renders
 * nothing at all until an OWNER row comes back — a viewer with no owned
 * community, or a failed fetch, simply sees no button.
 */
import { useEffect, useState } from "react";
import { GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

export function StudentViewLauncher() {
  const [communityId, setCommunityId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/creator/programs")
      .then((res) => (res.ok ? res.json() : { programs: [] }))
      .then((data) => {
        if (!active) return;
        const rows = Array.isArray(data?.programs) ? data.programs : [];
        const owned = rows.find(
          (p: { orgType?: string | null; relation?: string; relations?: string[] }) =>
            p?.orgType === COMMUNITY_ORG_TYPE &&
            (p.relations ?? [p.relation]).includes("OWNER"),
        );
        setCommunityId(typeof owned?.id === "string" ? owned.id : null);
      })
      .catch(() => {
        // Fail silent: the dashboard is not blocked on a preview button.
      });
    return () => {
      active = false;
    };
  }, []);

  if (!communityId) return null;

  const start = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const res = await fetch(`/api/community/${communityId}/student-view`, {
        method: "POST",
      });
      if (!res.ok) {
        setStarting(false);
        return;
      }
      const data = (await res.json().catch(() => null)) as { redirect?: unknown } | null;
      // A full-page assign (not a router push) so the new httpOnly cookie is in
      // play for the server render of the destination.
      window.location.assign(
        data && typeof data.redirect === "string"
          ? data.redirect
          : `/community-view/${communityId}`,
      );
    } catch {
      setStarting(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      className="border border-themed"
      onClick={() => void start()}
      isLoading={starting}
      disabled={starting}
    >
      {!starting && <GraduationCap className="h-4 w-4 mr-2" />}
      {starting ? "Opening…" : "Student view"}
    </Button>
  );
}
