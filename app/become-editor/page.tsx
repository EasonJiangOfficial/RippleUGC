"use client";

/**
 * /become-editor — SELF-SERVE EDITOR SIGNUP.
 *
 * WHY IT IS ONE PAGE AND NOT A SECOND SIGNUP FLOW
 *   /register already creates the Ripple account and handles verification,
 *   Google and `?callbackUrl=`. Duplicating that to add a questionnaire would
 *   be two auth flows to keep in step. So an editor signs up through the front
 *   door and lands HERE, where applying is one form.
 *
 * WHY /become-editor AND NOT /editor/apply
 *   middleware.ts confines the whole /editor surface to accounts that already
 *   hold an editor seat — which no applicant does, since the seat is minted at
 *   APPROVAL. Anything under /editor would have been unreachable by exactly the
 *   people it is for. Same reasoning, and the same public + shell-less
 *   classification, as /enable-creator (lib/route-classification.ts).
 *
 * This page grants NOTHING. It records an application that an admin reviews at
 * /api/admin/editors.
 *
 * ═══ IT RENDERS `BecomeEditorCard`, AND UNTIL 2026-08-31 IT DID NOT ════════
 * This file used to carry its own inline panels and its own
 * `./ApplicationForm.tsx`, a hard-coded-English fork of
 * components/editor/BecomeEditorCard + EditorApplicationForm. The fork is the
 * reason the editor application was untranslated: the shared components were
 * fully extracted into `lib/i18n/en/workspace.ts` and translated into hi, tl,
 * ur and id, and the screen an applicant actually reached rendered none of it.
 * Both the review harness and the Playwright visual suite were photographing
 * the component nobody saw.
 *
 * The fork is deleted. This page owns the session, the fetch and the POST; the
 * card owns the pixels and the copy. Do not re-fork it — a state or a field
 * this page needs goes IN the card.
 *
 * ═══ HOW SOMEBODY WITH NO ACCOUNT PICKS A LANGUAGE ═════════════════════════
 * Owner: *"Also translate the landing page... Same thing with the form. Make
 * sure that they're able to select their own language."*
 *
 * The applicant has no `User.editorLocale`, and `/api/editor/locale` is behind
 * the editor gate they by definition do not hold, so the workspace's mechanism
 * cannot work here. `EditorLocaleProvider persist={false}` is the same
 * provider, the same context and the same setter with the server round trip
 * switched off: localStorage is the store.
 *
 * That is what makes the choice SURVIVE. The submit is a `fetch` and a
 * re-render, not a navigation, so React state alone would carry it — but a
 * reload, a bounce through /register, and the first editor page they ever load
 * after approval all read the SAME `ripple.editor.locale` key the workspace
 * seeds from. So the language they pick before applying is still their
 * language on the other side of approval, until the database answers with
 * whatever their country seeded.
 *
 * ⚠️ THE COUNTRY QUESTION IS A DIFFERENT ANSWER TO A DIFFERENT QUESTION and
 * the two are deliberately not wired together. The selector sets what THIS
 * BROWSER renders now; `answers.country` seeds `User.editorLocale` at
 * approval. Making one silently rewrite the other would mean picking Urdu to
 * read the form and being told you live in Pakistan.
 */
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AuthShell } from "@/components/auth/AuthShell";
import { BecomeEditorCard } from "@/components/editor/BecomeEditorCard";
import { EditorLanguageSelect } from "@/components/editor/EditorLanguageSelect";
import {
  EditorDirection,
  EditorLocaleProvider,
  useEditorT,
} from "@/lib/i18n/useEditorLocale";
import type { MessageKey } from "@/lib/i18n/catalogue";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
import type { EditorApplicationState } from "@/lib/editor/provisioning";

/**
 * ⚠️ NOT EXPORTED, DELIBERATELY. A Next App Router page module may only export
 * `default` plus the framework's fixed set; any extra named export fails the
 * generated page-type constraint and breaks `next build`. Guarded by
 * app/__tests__/page-module-export-surface.test.ts.
 */
const BECOME_EDITOR_PATH = "/become-editor";

interface ApplicationSnapshot {
  state: EditorApplicationState;
  accountEmail: string | null;
  reviewNote: string | null;
  answers: EditorApplicationAnswers | null;
  maxActiveClaims: number;
}

/**
 * ⚠️ THE 409 IS MAPPED ON `state`, NOT ON THE ROUTE'S ENGLISH SENTENCE.
 * app/api/become-editor/route.ts returns a `state` alongside its `error`
 * exactly so this side can say the same thing in the reader's language. An API
 * does not know who is reading and its `error` strings stay English; matching
 * on the sentence would be a translation that breaks the day somebody rewords
 * the route.
 */
const CONFLICT_MESSAGE_KEYS: Partial<
  Record<EditorApplicationState, MessageKey<"workspace">>
> = {
  approved: "become.error.alreadyApproved",
  pending: "become.error.alreadyReviewed",
  rejected: "become.error.alreadyReviewed",
  revoked: "become.error.alreadyReviewed",
};

export default function BecomeEditorPage() {
  return (
    /* `persist={false}` — see the docblock. Same provider as the workspace,
       with the server round trip off because there is no account to write to.
       `EditorDirection` is what makes the Urdu form read right to left; the
       form's own portals and inputs already follow the document `dir`. */
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <BecomeEditorContent />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}

function BecomeEditorContent() {
  const { status } = useSession();
  const router = useRouter();
  const t = useEditorT("workspace");
  const [snapshot, setSnapshot] = useState<ApplicationSnapshot | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  // Unauthenticated → the normal signup machinery, with this step preserved as
  // the destination. "Sign up to Ripple, then apply to edit", in that order.
  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        `/register?callbackUrl=${encodeURIComponent(BECOME_EDITOR_PATH)}`,
      );
    }
  }, [status, router]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/become-editor");
      const body = (await res.json()) as Partial<ApplicationSnapshot>;
      setSnapshot({
        state: body.state ?? "none",
        accountEmail: body.accountEmail ?? null,
        reviewNote: body.reviewNote ?? null,
        answers: body.answers ?? null,
        // The card's own default, restated so a route that stops sending it
        // does not silently render "hold 0 jobs at a time" in the help text.
        maxActiveClaims: body.maxActiveClaims ?? 6,
      });
    } catch {
      setSnapshot({
        state: "none",
        accountEmail: null,
        reviewNote: null,
        answers: null,
        maxActiveClaims: 6,
      });
    }
  }, []);

  useEffect(() => {
    if (status !== "authenticated") return;
    void load();
  }, [status, load]);

  const submit = useCallback(
    async (answers: EditorApplicationAnswers) => {
      if (working) return;
      setWorking(true);
      setError("");
      try {
        const res = await fetch("/api/become-editor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(answers),
        });
        const body = (await res.json().catch(() => null)) as {
          error?: string;
          state?: EditorApplicationState;
        } | null;
        if (!res.ok) {
          const key = body?.state
            ? CONFLICT_MESSAGE_KEYS[body.state]
            : undefined;
          setError(key ? t(key) : t("become.error.generic"));
          return;
        }
        await load();
      } catch {
        setError(t("become.error.generic"));
      } finally {
        setWorking(false);
      }
    },
    [load, t, working],
  );

  if (status !== "authenticated" || !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <RippleLoader variant="drop" label={t("become.loading")} />
      </div>
    );
  }

  return (
    <AuthShell>
      {/* ⚠️ ABOVE THE CARD, NOT INSIDE IT, AND NOT IN A MENU. This is the first
          thing on the first screen an editor from Karachi or Jakarta ever sees
          of Ripple, and it is the one control that has to work before they can
          read anything else. `justify-end` so it reads as chrome rather than as
          the form's first question; `text-end` and not `text-right` so Urdu
          puts it on the other side with the rest of the page. */}
      <div className="mb-4 flex justify-end">
        <EditorLanguageSelect />
      </div>
      <BecomeEditorCard
        state={snapshot.state}
        accountEmail={snapshot.accountEmail}
        maxActiveClaims={snapshot.maxActiveClaims}
        answers={snapshot.answers}
        reviewNote={snapshot.reviewNote}
        working={working}
        error={error}
        onApply={submit}
      />
    </AuthShell>
  );
}
