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
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { Translator } from "@/lib/i18n/catalogue";

/**
 * The server's machine-readable refusal code to the sentence the editor reads.
 * A function, not an object literal, because the sentence now comes from the
 * catalogue and so depends on the reader's language.
 */
function joinCodeErrorMessage(
  t: Translator<"workspace">,
  code: string,
): string | undefined {
  switch (code) {
    case "invalid_code":
      return t("orgs.error.invalidCode");
    case "code_expired":
      return t("orgs.error.codeExpired");
    case "code_revoked":
      return t("orgs.error.codeRevoked");
    case "code_exhausted":
      return t("orgs.error.codeExhausted");
    case "already_member":
      return t("orgs.error.alreadyMember");
    case "cross_org_staff_conflict":
      return t("orgs.error.crossOrgConflict");
    default:
      return undefined;
  }
}

function JoinByCodeCard({
  onJoined,
}: {
  onJoined: (orgName: string) => void;
}) {
  const t = useEditorT("workspace");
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
          (data?.error && joinCodeErrorMessage(t, data.error)) ||
            data?.error ||
            t("orgs.error.joinFailed"),
        );
      } catch {
        setError(t("orgs.error.network"));
      } finally {
        setBusy(false);
      }
    },
    [code, busy, onJoined, t],
  );

  return (
    <div className="border border-[var(--hairline)] p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]">
          <KeyRound className="h-4 w-4 text-themed-dim" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h2 className="text-body font-medium text-themed">
            {t("orgs.code.title")}
          </h2>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            {t("orgs.code.subtitle")}
          </p>
        </div>
      </div>
      <form
        onSubmit={(e) => void submit(e)}
        className="mt-4 flex flex-col gap-2 sm:flex-row"
      >
        <label htmlFor="editor-join-code" className="sr-only">
          {t("orgs.code.label")}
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
          placeholder={t("orgs.code.label")}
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
          {t("orgs.code.submit")}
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
  const t = useEditorT("workspace");
  const [joinedOrgName, setJoinedOrgName] = useState<string | null>(null);
  // ⚠️ ASKED FOR WITHOUT VARS ON PURPOSE. The org name is a styled <span>, not
  // plain text, so the sentence is split on its own token and the element is
  // dropped into the seam. The translator still decides WHERE the name sits in
  // their sentence, which an English-ordered concatenation would take away.
  const [joinedBefore, joinedAfter] = t("orgs.joined").split("{name}");

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        title={t("orgs.title")}
        description={t("orgs.description")}
      />

      {joinedOrgName && (
        <div className="border border-[var(--hairline)] bg-[var(--surface)] px-4 py-3 text-body-sm text-themed">
          {joinedBefore}
          <span className="font-medium">{joinedOrgName}</span>
          {joinedAfter}
        </div>
      )}

      <JoinByCodeCard onJoined={setJoinedOrgName} />

      {/* No browse list and no empty state. See this file's docblock: an "org
          open to applications" is not a thing that exists. */}
    </div>
  );
}
