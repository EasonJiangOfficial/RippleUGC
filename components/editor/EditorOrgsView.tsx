"use client";

/**
 * components/editor/EditorOrgsView.tsx — the editor's JOIN-BY-CODE door
 * (app/editor/orgs). `POST /api/editor/orgs/join-by-code`. Owner, 2026-08-14:
 * "theres usually a code... there should be a spot on this editor page to
 * enter the team code to join".
 *
 * ⛔ THE BROWSE-AND-APPLY HALF WAS DELETED ON 2026-08-27. Owner: *"get rid of
 * this on the join team page, there is no such thing as an open org"*. They
 * are right, and it was confirmed three independent ways:
 *   1. NOTHING WRITES THE FLAG. `User.openToEditorApplications` defaults to
 *      false and no component or page anywhere in the repo renders a control
 *      that sets it — only the brand/community settings ROUTES read it. An org
 *      had no way to opt in, so the list had no way to be non-empty.
 *   2. PRODUCTION HAS ZERO. 0 orgs with the flag true, 0 EditorOrgApplication
 *      rows, ever.
 *   3. THE CARD WOULD HAVE RENDERED BROKEN ANYWAY. This client expected
 *      `{logo, orgType, myApplicationStatus}` and `{orgs, hasMore}`;
 *      `listOrgsForEditor` returns `{orgKind, openToApplications,
 *      exclusivityNotice, application}` and no `hasMore`. Every one of those
 *      fields would have been `undefined` and "Load more" could never appear.
 *
 * So the join-by-code door is not a fallback for the list any more — it is the
 * whole page, and the only path that ever worked.
 *
 * V2.1 (Signal · Grid · Klein): hairline cards, mono status tags, radius 0,
 * RippleLoader for every busy state (the `animate-spin` idiom is banned
 * repo-wide).
 */
import { useCallback, useState } from "react";
import { KeyRound } from "lucide-react";
import { orgSeatCostsOutsideWorkCopy } from "@/lib/editor/outside-work";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";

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

export function EditorOrgsView() {
  const [joinedOrgName, setJoinedOrgName] = useState<string | null>(null);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        title="Join a team"
        description="Enter the team code your brand or community gave you to join their workspace."
      />

      {joinedOrgName && (
        <div className="border border-[var(--hairline)] bg-[var(--surface)] px-4 py-3 text-body-sm text-themed">
          You&apos;ve joined <span className="font-medium">{joinedOrgName}</span>. Your
          active workspace stays your original org unless an admin switches it.
        </div>
      )}

      <JoinByCodeCard onJoined={setJoinedOrgName} />

      {/* No browse list and no empty state. See this file's docblock: an "org
          open to applications" is not a thing that exists. */}
    </div>
  );
}
