"use client";

/**
 * components/editor/EditorOrgsView.tsx — the editor-initiated "apply to join
 * an org" surface (app/editor/orgs). Browses orgs that opted in
 * (`GET /api/editor/orgs`) and applies with an optional short message
 * (`POST /api/editor/orgs/[orgId]/apply`). See lib/editor/org-applications.ts
 * for the authorization seam this reuses — acceptance happens org-side
 * (components/team/EditorOrgApplicationsPanel.tsx), never here.
 *
 * V2.1 (Signal · Grid · Klein): hairline cards, mono status tags, radius 0,
 * RippleLoader for every busy state (the `animate-spin` idiom is banned
 * repo-wide).
 */
import { useCallback, useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

interface OrgDto {
  id: string;
  name: string;
  logo: string | null;
  orgType: string;
  myApplicationStatus: "PENDING" | "ACCEPTED" | "DECLINED" | null;
}

const TAG =
  "inline-flex items-center gap-1.5 rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase";

const STATUS_LABEL: Record<NonNullable<OrgDto["myApplicationStatus"]>, string> = {
  PENDING: "Application pending",
  ACCEPTED: "Application accepted",
  DECLINED: "Application declined",
};

function OrgCard({
  org,
  onApply,
}: {
  org: OrgDto;
  onApply: (orgId: string, message: string) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState(org.myApplicationStatus);

  const submit = useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await onApply(org.id, message.trim());
    setBusy(false);
    if (result.ok) {
      setStatus("PENDING");
      setOpen(false);
      return;
    }
    setError(result.error ?? "Could not send this application. Try again.");
  }, [message, onApply, org.id]);

  return (
    <div className="border border-[var(--hairline)] p-4 sm:p-5">
      {/* Stacks on narrow widths (a long org name next to a long status tag
          like "APPLICATION DECLINED" has no room to sit side-by-side under
          390px — squeezing the name via `truncate` instead of wrapping cut
          it to "The Lo…" / "North…", caught in visual verification) and
          sits in one row from `sm` up. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]">
            {org.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={org.logo} alt="" className="h-full w-full object-cover" />
            ) : (
              <Building2 className="h-4 w-4 text-themed-dim" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-body font-medium text-themed">{org.name}</p>
            <span className={cn(TAG, "text-themed-dim")}>{org.orgType}</span>
          </div>
        </div>

        {status ? (
          <span
            className={cn(
              TAG,
              "shrink-0",
              status === "DECLINED" ? "text-themed-dim" : "text-[var(--link)]",
            )}
          >
            {STATUS_LABEL[status]}
          </span>
        ) : !open ? (
          <Button size="sm" onClick={() => setOpen(true)} className="shrink-0">
            Apply
          </Button>
        ) : null}
      </div>

      {open && !status && (
        <div className="mt-4 space-y-2 border-t border-[var(--hairline)] pt-4">
          <label htmlFor={`apply-message-${org.id}`} className="text-body-sm text-themed-muted">
            A short note for {org.name} (optional)
          </label>
          <textarea
            id={`apply-message-${org.id}`}
            value={message}
            onChange={(e) => setMessage(e.target.value.slice(0, 500))}
            maxLength={500}
            rows={3}
            placeholder="Why you'd be a good fit, your availability, past editing work…"
            className="w-full resize-none border border-[var(--hairline)] bg-[var(--surface)] p-2.5 text-body-sm text-themed placeholder:text-themed-dim focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          />
          {error && <p className="text-body-sm text-[var(--color-danger)]">{error}</p>}
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => void submit()} isLoading={busy}>
              Send application
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function EditorOrgsView() {
  const [orgs, setOrgs] = useState<OrgDto[] | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async (targetPage: number, append: boolean) => {
    append ? setLoadingMore(true) : setLoading(true);
    try {
      const res = await fetch(`/api/editor/orgs?page=${targetPage}`, { cache: "no-store" });
      if (!res.ok) {
        setLoadError("Could not load orgs. Try again in a moment.");
        return;
      }
      const data = (await res.json()) as { orgs: OrgDto[]; hasMore: boolean };
      setOrgs((prev) => (append && prev ? [...prev, ...data.orgs] : data.orgs));
      setHasMore(data.hasMore);
      setPage(targetPage);
      setLoadError(null);
    } catch {
      setLoadError("Could not load orgs. Try again in a moment.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void load(1, false);
  }, [load]);

  const onApply = useCallback(async (orgId: string, message: string) => {
    try {
      const res = await fetch(`/api/editor/orgs/${orgId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: message || undefined }),
      });
      if (res.ok) return { ok: true };
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      const messages: Record<string, string> = {
        already_applied: "You've already applied to this org.",
        already_member: "You're already a member of this org.",
        org_not_found: "This org is no longer open to applications.",
      };
      return { ok: false, error: (data?.error && messages[data.error]) || data?.error };
    } catch {
      return { ok: false, error: "Network error — please try again." };
    }
  }, []);

  if (loading) {
    return (
      <div
        data-testid="editor-orgs-loading"
        className="flex min-h-[40vh] items-center justify-center"
      >
        <RippleLoader variant="inline" hideLabel label="Loading orgs" size={28} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        title="Join a team"
        description="Orgs listed here have opted in to receive applications. Apply directly — an owner or manager reviews it and, if accepted, you're added to their team the same way an invite would add you."
      />

      {loadError && (
        <div className="border border-[var(--color-danger)] px-4 py-3 text-body-sm text-[var(--color-danger)]">
          {loadError}
        </div>
      )}

      {orgs && orgs.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="No orgs are open right now"
          description="When a brand or community opts in to receiving editor applications, it will show up here."
        />
      ) : (
        <div className="flex flex-col gap-3">
          {(orgs ?? []).map((org) => (
            <OrgCard key={org.id} org={org} onApply={onApply} />
          ))}
        </div>
      )}

      {hasMore && (
        <Button
          variant="secondary"
          size="sm"
          className="self-center"
          onClick={() => void load(page + 1, true)}
          isLoading={loadingMore}
        >
          Load more
        </Button>
      )}
    </div>
  );
}
