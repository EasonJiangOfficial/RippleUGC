"use client";

/**
 * components/team/EditorOrgApplicationsPanel.tsx — an org's incoming
 * editor-join applications (the mirror of the OrgTeamCard invite-link panel,
 * but for the editor-INITIATED door). Shared verbatim by the brand and
 * community team pages, same convention as OrgTeamCard/EditorManager/VaManager
 * on those pages — `GET/POST /api/org/editor-applications*` resolve the
 * acting org from the session (`requireOrgSession`), so no orgKind prop is
 * needed here.
 */
import { useCallback, useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface ApplicationDto {
  id: string;
  status: "PENDING" | "ACCEPTED" | "DECLINED";
  message: string | null;
  createdAt: string;
  editor: { id: string; name: string | null; email: string; image: string | null };
}

const DECISION_ERRORS: Record<string, string> = {
  already_decided: "This application was already decided.",
  cross_org_staff_conflict:
    "This editor already staffs another Ripple team and can hold only one editor seat. Ask them to resolve their other seat first.",
};

export function EditorOrgApplicationsPanel() {
  const [applications, setApplications] = useState<ApplicationDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/org/editor-applications", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { applications: ApplicationDto[] };
      setApplications(data.applications);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = useCallback(
    async (id: string, decision: "accept" | "decline") => {
      setBusyId(id);
      setRowError((prev) => ({ ...prev, [id]: "" }));
      try {
        const res = await fetch(`/api/org/editor-applications/${id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision }),
        });
        if (res.ok) {
          setApplications((prev) => (prev ?? []).filter((a) => a.id !== id));
          return;
        }
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setRowError((prev) => ({
          ...prev,
          [id]: (data?.error && DECISION_ERRORS[data.error]) || "Something went wrong.",
        }));
      } catch {
        setRowError((prev) => ({ ...prev, [id]: "Network error — please try again." }));
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  if (loading) {
    return (
      <div className="flex min-h-[15vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel label="Loading applications" size={24} />
      </div>
    );
  }

  if (!applications || applications.length === 0) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <UserPlus className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        <h3 className="text-heading-3 text-themed">
          Editor applications
          <span className="ml-2 font-mono text-body-sm text-themed-dim">
            {applications.length}
          </span>
        </h3>
      </div>
      <div className="flex flex-col gap-3">
        {applications.map((app) => (
          <div key={app.id} className="border border-[var(--hairline)] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-body font-medium text-themed">
                  {app.editor.name || app.editor.email}
                </p>
                <p className="text-body-sm text-themed-muted">{app.editor.email}</p>
                {app.message && (
                  <p className="mt-2 max-w-lg text-body-sm text-themed-muted">
                    &ldquo;{app.message}&rdquo;
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void decide(app.id, "decline")}
                  isLoading={busyId === app.id}
                >
                  Decline
                </Button>
                <Button
                  size="sm"
                  onClick={() => void decide(app.id, "accept")}
                  isLoading={busyId === app.id}
                >
                  Accept
                </Button>
              </div>
            </div>
            {rowError[app.id] && (
              <p className="mt-2 text-body-sm text-[var(--color-danger)]">{rowError[app.id]}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
