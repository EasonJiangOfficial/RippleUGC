"use client";

/**
 * SELF-SERVE EDITOR SIGNUP — the whole of what the owner asked for on
 * 2026-08-11: *"they should be able to just sign up to Ripple and then start
 * editing… Right now just make them the editor accounts so they can sign up and
 * then I manually approve them."*
 *
 * WHY IT IS ONE PAGE AND NOT A SECOND SIGNUP FLOW
 *   /register already creates the Ripple account, handles email verification,
 *   Google, and `?callbackUrl=`. Duplicating 380 lines of that to add one
 *   checkbox would be two auth flows to keep in step. So an editor "signs up to
 *   Ripple" through the front door and lands HERE, where applying is one button.
 *   Signed-out visitors are sent to /register with a callbackUrl back to this
 *   page, so the two-step journey is one link from the outside.
 *
 * This page owns the SESSION, the state fetch and the POST; the pixels live in
 * components/editor/BecomeEditorCard.tsx so the visual harness can render every
 * state — three of which only exist behind a session and a database row, and
 * are therefore otherwise impossible to actually LOOK AT.
 *
 * WHY /become-editor AND NOT /editor/apply
 *   middleware.ts confines the whole /editor surface to accounts that already
 *   hold an editor seat — which no applicant does, since the seat is minted at
 *   APPROVAL. Anything under /editor would have been unreachable by exactly the
 *   people it is for. Same reasoning as /enable-creator, and the same
 *   public + shell-less classification (lib/route-classification.ts).
 *
 * ✅ NO LONGER DEFERRED (owner, 2026-08-15): *"for the application there should
 * be questions right now I just click the button and it just sends it, it also
 * doesnt collect my email or anything"*. The page now carries a nine-question
 * form (components/editor/EditorApplicationForm.tsx) and the POST sends its
 * answers. The email complaint is answered by SHOWING the account address, not
 * by adding a field — see the route's docblock.
 */

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
// RippleLoader, never the retired spinner component: `animate-spin` is banned
// repo-wide and app/__tests__/boot-path-ripple-loader.test.tsx freezes that
// component's consumer allowlist, so a NEW file may not join it.
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  BecomeEditorCard,
  type ApplicationState,
} from "@/components/editor/BecomeEditorCard";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

/**
 * The fixed, self-referential auth callback target for this step.
 *
 * ⚠️ NOT EXPORTED, DELIBERATELY. A Next App Router page module may only export
 * `default` plus the framework's own fixed set (`metadata`, `generateMetadata`,
 * `dynamic`, `revalidate`, …). Any extra named export fails the generated
 * `.next/dev/types/app/**\/page.ts` constraint with TS2344 and breaks
 * `next build` — which is exactly what this constant did until now. Nothing
 * outside this file ever imported it, so a local const is the whole fix; if a
 * second consumer ever appears, move it to `lib/`, never re-export it here.
 */
const BECOME_EDITOR_PATH = "/become-editor";

/** Exactly what `GET /api/become-editor` returns. */
interface ApplicationSnapshot {
  state: ApplicationState;
  accountEmail: string | null;
  maxActiveClaims: number;
  answers: EditorApplicationAnswers | null;
}

export default function BecomeEditorPage() {
  const { status } = useSession();
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<ApplicationSnapshot | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  // Unauthenticated → the normal signup machinery, with this step preserved as
  // the destination. "Sign up to Ripple and then start editing", in that order.
  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        `/register?callbackUrl=${encodeURIComponent(BECOME_EDITOR_PATH)}`,
      );
    }
  }, [status, router]);

  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/become-editor");
        const body = (await res.json()) as Partial<ApplicationSnapshot>;
        if (!cancelled) {
          setSnapshot({
            state: body.state ?? "none",
            accountEmail: body.accountEmail ?? null,
            // The fallback matches EDITOR_MAX_ACTIVE_CLAIMS. It is only ever
            // reached by a response that failed to serialise, and a form that
            // renders "hold undefined jobs at a time" is worse than a stale 6.
            maxActiveClaims: body.maxActiveClaims ?? 6,
            answers: body.answers ?? null,
          });
        }
      } catch {
        if (!cancelled) {
          setSnapshot({
            state: "none",
            accountEmail: null,
            maxActiveClaims: 6,
            answers: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status]);

  const apply = useCallback(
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
        const body = (await res.json()) as {
          state?: ApplicationState;
          error?: string;
        };
        if (!res.ok) {
          setError(body.error || "That didn't go through. Try again.");
          // A 409 means somebody decided while this form was open. Move the card
          // to the state the SERVER reports so the person is not left editing an
          // application that no longer accepts edits — the message above says
          // why, and their answers are still on screen until they navigate.
          if (body.state) {
            setSnapshot((prev) =>
              prev ? { ...prev, state: body.state as ApplicationState } : prev,
            );
          }
          setWorking(false);
          return;
        }
        // ⚠️ Carry the answers forward locally. The pending card reads them back
        // ("what you sent"), and re-fetching just to see what we already have is
        // a round trip that can fail and blank the panel.
        setSnapshot((prev) =>
          prev ? { ...prev, state: body.state ?? "pending", answers } : prev,
        );
      } catch {
        setError("That didn't go through. Try again.");
      }
      setWorking(false);
    },
    [working],
  );

  if (status === "loading" || status === "unauthenticated" || snapshot === null) {
    return (
      <AuthShell>
        <div className="flex h-40 items-center justify-center">
          <RippleLoader variant="inline" label="Loading" size={24} />
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <BecomeEditorCard
        state={snapshot.state}
        accountEmail={snapshot.accountEmail}
        maxActiveClaims={snapshot.maxActiveClaims}
        answers={snapshot.answers}
        working={working}
        error={error}
        onApply={apply}
      />
    </AuthShell>
  );
}
