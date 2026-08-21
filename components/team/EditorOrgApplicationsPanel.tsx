"use client";

/**
 * Applicant inbox for editors who asked to join this org — the PULL twin of
 * ShareableInviteLink's push. Mounted on the unified team card for both the
 * brand (/brand/team) and community (/community/team) surfaces; the org is
 * resolved server-side from the session, so this component only passes the
 * orgKind the sibling /api/org/* collections already expect.
 *
 * OWNER or MANAGER only — the route gates on requireTeamInviteManager, exactly
 * as the invite-link routes do, because accepting mints a staff seat.
 *
 * Applications only exist once the org switches "Open to editor applications"
 * on in Settings → Team. Until then this card renders its empty state and does
 * nothing, which is the correct picture: nobody can be waiting.
 *
 * MONEY-FREE: accepting grants a BrandTeamMember EDITOR seat and nothing else.
 */
import { useCallback, useEffect, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { UserPlus, Check, X } from "lucide-react";

interface EditorApplication {
  id: string;
  note: string | null;
  createdAt: string;
  editor: {
    id: string;
    name: string | null;
    email: string | null;
    image: string | null;
  };
}

export function EditorOrgApplicationsPanel({
  orgKind,
}: {
  orgKind: "brand" | "community";
}) {
  const endpoint = `/api/org/editor-applications?orgKind=${orgKind}`;
  const [applications, setApplications] = useState<EditorApplication[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        setApplications(data.applications ?? []);
      }
    } catch {
      // zero-state renders
    } finally {
      setLoaded(true);
    }
  }, [endpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, decision: "ACCEPT" | "DECLINE") => {
    setBusyId(id);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not save that decision");
        // The row may have been decided by a colleague; re-read either way.
        await load();
        return;
      }
      setApplications((rows) => rows.filter((row) => row.id !== id));
    } catch {
      setError("Network error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
        <UserPlus className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <div>
          <h2 className="text-base font-semibold text-themed">
            Editor applications
          </h2>
          <p className="text-xs text-themed-muted">
            Editors who asked to join your team. Accepting adds them as an
            Editor straight away. Turn applications on or off in Settings.
          </p>
        </div>
      </div>

      {error && (
        <p className="mb-3 text-sm text-red-500 dark:text-red-400">{error}</p>
      )}

      {applications.length === 0 ? (
        <p className="text-xs text-themed-muted">
          {loaded
            ? "No one is waiting right now."
            : "Loading applications..."}
        </p>
      ) : (
        <div className="space-y-2">
          {applications.map((application) => (
            <div
              key={application.id}
              className="flex flex-col gap-2 rounded-lg surface-secondary p-3 sm:flex-row sm:items-start"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-themed">
                  {application.editor.name ?? application.editor.email ?? "Editor"}
                </p>
                {application.editor.email && (
                  <p className="truncate text-xs text-themed-muted">
                    {application.editor.email}
                  </p>
                )}
                {application.note && (
                  <p className="mt-1 whitespace-pre-wrap text-xs text-themed-muted">
                    {application.note}
                  </p>
                )}
                <p className="mt-1 text-xs text-themed-dim">
                  Applied{" "}
                  {new Date(application.createdAt).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => decide(application.id, "ACCEPT")}
                  isLoading={busyId === application.id}
                  disabled={busyId !== null}
                >
                  <Check className="mr-1.5 h-4 w-4" />
                  Accept
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => decide(application.id, "DECLINE")}
                  disabled={busyId !== null}
                >
                  <X className="mr-1.5 h-4 w-4" />
                  Decline
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}
