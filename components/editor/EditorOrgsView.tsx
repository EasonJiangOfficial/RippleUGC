"use client";

/**
 * components/editor/EditorOrgsView.tsx — the editor-initiated "apply to join
 * an org" surface (app/editor/orgs). Browses orgs that opted in
 * (`GET /api/editor/orgs`) and applies with an optional short message
 * (`POST /api/editor/orgs/[orgId]/apply`). See lib/editor/org-applications.ts
 * for the authorization seam this reuses — acceptance happens org-side
 * (components/team/EditorOrgApplicationsPanel.tsx), never here.
 *
 * Also hosts the JOIN-BY-CODE door (owner, 2026-08-14: "theres usually a
 * code... there should be a spot on this editor page to enter the team code
 * to join") — `POST /api/editor/orgs/join-by-code`, for the gap the browse
 * list can't cover: no org has opted into applications, so the list (and its
 * empty state below) has nothing to show, yet a valid code still works. Sits
 * ABOVE the browse list so it renders regardless of that list's contents.
 *
 * V2.1 (Signal · Grid · Klein): hairline cards, mono status tags, radius 0,
 * RippleLoader for every busy state (the `animate-spin` idiom is banned
 * repo-wide).
 */
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Building2, KeyRound } from "lucide-react";
import { orgSeatCostsOutsideWorkCopy } from "@/lib/editor/outside-work";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

const JOIN_CODE_ERROR_MESSAGES: Record<string, string> = {
  invalid_code: "That code isn't valid. Double-check it with your team.",
  code_expired: "This code has expired — ask your team for a new one.",
  code_revoked: "This code is no longer active — ask your team for a new one.",
  code_exhausted: "This code has already reached its use limit.",
  already_member: "You're already a member of that team.",
  cross_org_staff_conflict:
    "You already have a seat on another Ripple team and can hold only one editor workspace. Ask an admin to resolve your seats first.",
};

function JoinByCodeCard({
  onJoined,
}: {
  onJoined: (orgName: string) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outsideWorkWarning, setOutsideWorkWarning] = useState<string | null>(null);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = code.trim();
      if (!trimmed || busy) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/editor/orgs/join-by-code", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: trimmed }),
        });
        const data = (await res.json().catch(() => null)) as
          | { org?: { orgName: string }; error?: string }
          | null;
        if (res.ok && data?.org) {
          setCode("");
          onJoined(data.org.orgName);
          return;
        }
        setError(
          (data?.error && JOIN_CODE_ERROR_MESSAGES[data.error]) ||
            data?.error ||
            "Could not join with that code. Try again.",
        );
      } catch {
        setError("Network error. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [code, busy, onJoined],
  );

  return (
    <div className="border border-[var(--hairline)] p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]">
          <KeyRound className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h2 className="text-body font-medium text-themed">Have a team code?</h2>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            Enter the code your brand or community gave you to join their team directly.
          </p>
        </div>
      </div>
      <form
        onSubmit={(e) => void submit(e)}
        className="mt-4 flex flex-col gap-2 sm:flex-row"
      >
        <label htmlFor="editor-join-code" className="sr-only">
          Team code
        </label>
        <input
          id="editor-join-code"
          value={code}
          onChange={(e) => {
            const next = e.target.value;
            setCode(next);
            const trimmed = next.trim();
            if (trimmed.length < 8) {
              setOutsideWorkWarning(null);
              return;
            }
            void fetch(`/api/team-invite/${encodeURIComponent(trimmed)}`)
              .then((res) => res.json().catch(() => null))
              .then((data: {
                valid?: boolean;
                role?: string;
                orgName?: string;
                editorsMayWorkOutside?: boolean;
              } | null) => {
                if (
                  data?.valid &&
                  (data.role === "EDITOR" || data.role === "HEAD_EDITOR") &&
                  data.editorsMayWorkOutside === false
                ) {
                  setOutsideWorkWarning(
                    orgSeatCostsOutsideWorkCopy(data.orgName ?? "this team"),
                  );
                } else {
                  setOutsideWorkWarning(null);
                }
              })
              .catch(() => setOutsideWorkWarning(null));
          }}
          placeholder="Team code"
          autoComplete="off"
          className="min-w-0 flex-1 border border-[var(--hairline)] bg-[var(--surface)] p-2.5 text-body-sm text-themed placeholder:text-themed-dim focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
        />
        <Button
          type="submit"
          size="sm"
          isLoading={busy}
          disabled={busy || !code.trim()}
          className="shrink-0"
        >
          Join
        </Button>
      </form>
      {outsideWorkWarning && (
        <p className="mt-2 text-body-sm text-themed">{outsideWorkWarning}</p>
      )}
      {error && <p className="mt-2 text-body-sm text-[var(--color-danger)]">{error}</p>}
    </div>
  );
}

interface OrgDto {
  id: string;
  name: string;
  logo: string | null;
  orgType: string;
  myApplicationStatus: "PENDING" | "ACCEPTED" | "DECLINED" | null;
  editorsMayWorkOutside?: boolean;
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
          {org.editorsMayWorkOutside === false && (
            <p className="flex items-start gap-2 text-body-sm text-themed">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]"
                aria-hidden="true"
              />
              {orgSeatCostsOutsideWorkCopy(org.name)}
            </p>
          )}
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
  const [joinedOrgName, setJoinedOrgName] = useState<string | null>(null);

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
      return { ok: false, error: "Network error. Please try again." };
    }
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        title="Join a team"
        description="Enter a team code to join directly, or browse orgs open to applications below."
      />

      {joinedOrgName && (
        <div className="border border-[var(--hairline)] bg-[var(--surface)] px-4 py-3 text-body-sm text-themed">
          You&apos;ve joined <span className="font-medium">{joinedOrgName}</span>. Your
          active workspace stays your original org unless an admin switches it.
        </div>
      )}

      <JoinByCodeCard onJoined={setJoinedOrgName} />

      {loading ? (
        <div
          data-testid="editor-orgs-loading"
          className="flex min-h-[30vh] items-center justify-center"
        >
          <RippleLoader variant="inline" hideLabel label="Loading orgs" size={28} />
        </div>
      ) : (
        <>
          {loadError && (
            <div className="border border-[var(--color-danger)] px-4 py-3 text-body-sm text-[var(--color-danger)]">
              {loadError}
            </div>
          )}

          {orgs && orgs.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No orgs are open right now"
              description="When a brand or community opts in to receiving editor applications, it will show up here. Already have a team code? Use the field above instead."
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
        </>
      )}
    </div>
  );
}
